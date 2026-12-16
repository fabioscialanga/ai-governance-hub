/**
 * audit-0.8.0 (T-201) e audit-0.9.0 (T-202) — registro degli atti (`src/domain/acts.ts`). Il test enumera DA SOLO le rotte
 * che cambiano stato (compilatore TypeScript, qualunque ricevitore, `route({...})`, percorsi in costanti; una forma che
 * non sa leggere fa fallire il test) e fallisce se:
 * - una rotta manca dal registro o una voce è scaduta;
 * - un atto per conto di un dovere non passa dal punto unico: il GESTORE della rotta (o una funzione che chiama, a
 *   catena) deve chiamare la funzione indicata, passando dal file indicato;
 * - un atto non `duty` non ha il motivo scritto (l'elenco «non per conto di un dovere», rivisto nel rapporto);
 * - una funzione che sceglie una persona (`pick…`, `choose…`) fuori dal punto unico non passa da `pickDecider`;
 * - una categoria di decisione del motore non è nel registro delle decisioni, o una `reduction` non ha la regola.
 * Gli atti scoperti sono ZERO (l'elenco T-201 è chiuso).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { reaches, scanMutatingRoutes, scanRoutesStrict, SRC, functionIndex, terminalWrites, DECISION_VERB } from './person-fields-scan.js';
import { ACTS, DECISION_CATEGORIES, NOT_DUTY_REVIEWED } from '../src/domain/acts.js';
import * as policy from '../src/domain/policy.js';
import * as auditWork from '../src/domain/audit-work.js';
import { REDUCTION_CATEGORIES } from '../src/domain/reductions.js';

/** Atti per conto di un dovere il cui controllo non passa dal punto unico: nessuno (T-202). */
const UNCOVERED: string[] = [];

describe('registro degli atti: ogni rotta che cambia stato è registrata con la regola che decide chi la compie', () => {
  const { routes, unreadable } = scanRoutesStrict();

  it('la scansione trova le rotte note e non salta forme che non sa leggere', () => {
    const keys = routes.map((r) => r.key);
    for (const k of ['POST /actions/:id/verify', 'POST /tasks/:id/decision', 'POST /audit/engagements/:id/cancel', 'PATCH /actions/:id', 'POST /evidence/:id/review']) expect(keys).toContain(k);
    expect(routes.length).toBeGreaterThan(140);
    expect(unreadable, 'registrazioni di rotte che la scansione non sa leggere: usa un percorso letterale (o una costante del file)').toEqual([]);
    // la scansione stretta vede almeno tutto ciò che vedeva la precedente (solo `app.`)
    const strict = new Set(keys);
    expect(scanMutatingRoutes().filter((r) => !strict.has(r.key)).map((r) => r.key)).toEqual([]);
    expect(routes.filter((r) => !r.handler && !r.handlerName).map((r) => `${r.file}: ${r.key}`), 'rotte senza gestore leggibile').toEqual([]);
  });

  it('la scansione vede anche altri ricevitori, route({...}) e percorsi in costanti; fallisce sui percorsi non leggibili', () => {
    // controllo della scansione su sorgenti di prova in una cartella temporanea (mai in src/: i server in sviluppo la osservano)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-scan-'));
    const tmp = path.join(dir, '__scan_probe__.ts');
    fs.writeFileSync(
      tmp,
      [
        "import type { FastifyInstance } from 'fastify';",
        "const PATH = '/probe/const';",
        'export async function probe(server: FastifyInstance, dyn: string) {',
        "  server.post('/probe/other-receiver', async () => ({}));",
        '  server.patch(PATH, async () => ({}));',
        "  server.route({ method: 'DELETE', url: '/probe/route', handler: async () => ({}) });",
        "  server.route({ method: ['POST', 'GET'], url: '/probe/route-many', handler: async () => ({}) });",
        '  server.put(dyn, async () => ({}));',
        '  server.route({ method: dyn as any, url: dyn, handler: async () => ({}) });',
        '}',
      ].join('\n'),
    );
    try {
      const r = scanRoutesStrict(dir);
      const keys = r.routes.filter((x) => x.file === '__scan_probe__.ts').map((x) => x.key).sort();
      expect(keys).toEqual(['DELETE /probe/route', 'PATCH /probe/const', 'POST /probe/other-receiver', 'POST /probe/route-many']);
      expect(r.unreadable.filter((u) => u.startsWith('__scan_probe__.ts')).length).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ogni rotta è nel registro, nessuna voce è scaduta', () => {
    const keys = new Set(routes.map((r) => r.key));
    expect(routes.filter((r) => !ACTS[r.key]).map((r) => `${r.file}: ${r.key}`), 'rotte non registrate in src/domain/acts.ts').toEqual([]);
    expect(Object.keys(ACTS).filter((k) => !keys.has(k)), 'voci scadute').toEqual([]);
  });

  it('ogni atto che nomina una funzione del punto unico la chiama DAL GESTORE della rotta (a catena), passando dal file indicato', () => {
    const bad: string[] = [];
    for (const [key, e] of Object.entries(ACTS)) {
      if (!e.policy) continue;
      const fn = (policy as Record<string, unknown>)[e.policy.fn] ?? (auditWork as Record<string, unknown>)[e.policy.fn];
      if (typeof fn !== 'function') bad.push(`${key}: ${e.policy.fn} non è una funzione del punto unico`);
      for (const r of routes.filter((x) => x.key === key)) {
        const chain = reaches(r, e.policy.fn);
        if (!chain) bad.push(`${key} (${r.file}): il gestore non chiama ${e.policy.fn}`);
        else if (!(r.file === e.policy.via || chain.some((c) => c.startsWith(`${e.policy!.via}#`)))) bad.push(`${key}: la catena ${chain.join(' > ')} non passa da ${e.policy.via}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('controllo della catena: una rotta che non decide nulla non «raggiunge» il punto unico', () => {
    const r = routes.find((x) => x.key === 'POST /notifications/read-all')!;
    expect(reaches(r, 'decideIncidentAct')).toBeNull();
    expect(reaches(r, 'decideTaskAct')).toBeNull();
  });

  it('ogni atto per conto di un dovere passa dal punto unico (zero scoperti); gli altri hanno il motivo scritto', () => {
    const duties = Object.entries(ACTS).filter(([, e]) => e.kind === 'duty');
    expect(duties.filter(([, e]) => !e.policy).map(([k]) => k).sort(), 'atti per conto di un dovere senza punto unico').toEqual(UNCOVERED);
    for (const [k, e] of Object.entries(ACTS)) expect(e.what.length, k).toBeGreaterThan(4);
    // l'elenco «non per conto di un dovere» (tipi diversi da duty) ha un motivo per ogni voce
    const notDuty = Object.entries(ACTS).filter(([, e]) => e.kind !== 'duty');
    expect(notDuty.length).toBeGreaterThan(50);
  });

  it('nessuna funzione che sceglie una persona fuori dal punto unico sceglie da sola: passa da pickDecider', () => {
    const idx = functionIndex();
    const bad: string[] = [];
    let n = 0;
    for (const [name, defs] of idx) {
      if (!/^(pick|choose)[A-Z]/.test(name)) continue;
      for (const d of defs) {
        if (d.file === 'domain/policy.ts') continue;
        n++;
        if (!reaches({ handler: d.body, handlerName: null }, 'pickDecider', 3) && !reaches({ handler: d.body, handlerName: null }, 'pickTaskDecider', 3) && !reaches({ handler: d.body, handlerName: null }, 'pickEvidenceReviewer', 3) && !reaches({ handler: d.body, handlerName: null }, 'verificationPool', 3)) bad.push(`${d.file}#${name}`);
      }
    }
    expect(n).toBeGreaterThanOrEqual(8);
    expect(bad, 'funzioni che scelgono una persona senza il punto unico').toEqual([]);
  });

  it('nessuna scelta «a mano» di chi decide: niente select sugli utenti per ruolo seguita da .find/[0] nei servizi che creano attività di decisione', () => {
    // euristica: una query sugli utenti filtrata per ruolo e una creazione di attività di decisione nella stessa funzione
    const bad: string[] = [];
    for (const [name, defs] of functionIndex()) {
      for (const d of defs) {
        if (d.file === 'domain/policy.ts' || d.file.startsWith('seed/')) continue;
        const txt = d.body.getText();
        if (/from\(users\)[\s\S]{0,300}eq\(users\.role|inArray\(users\.role/.test(txt) && /kind:\s*'decision'|kind:\s*'review'/.test(txt) && /\.find\(|\[0\]/.test(txt)) bad.push(`${d.file}#${name}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('ogni categoria di decisione del motore è nel registro delle decisioni; le riduzioni hanno la regola nel punto unico', () => {
    const cats = new Set<string>();
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts')) {
          const sf = ts.createSourceFile(p, fs.readFileSync(p, 'utf8'), ts.ScriptTarget.Latest, true);
          const v = (n: ts.Node) => {
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'registerStandaloneHandler') {
              const a = n.arguments[0];
              if (a && ts.isStringLiteral(a)) cats.add(a.text);
              else cats.add(`?${path.relative(SRC, p)}`);
            }
            ts.forEachChild(n, v);
          };
          v(sf);
        }
      }
    };
    walk(SRC);
    expect(cats.size).toBeGreaterThanOrEqual(27);
    expect([...cats].filter((c) => !DECISION_CATEGORIES[c]), 'categorie non registrate in DECISION_CATEGORIES').toEqual([]);
    expect(Object.keys(DECISION_CATEGORIES).filter((c) => !cats.has(c)), 'voci scadute').toEqual([]);
    for (const [c, d] of Object.entries(DECISION_CATEGORIES)) {
      if (d.reduction) expect(policy.DECISION_RULES[c], `${c}: manca la regola in DECISION_RULES`).toBeTruthy();
      else expect(d.reason.length, c).toBeGreaterThan(20);
    }
    // ogni regola di riduzione è contata tra le decisioni di riserva del vertice
    for (const c of Object.keys(policy.DECISION_RULES)) expect(REDUCTION_CATEGORIES as readonly string[]).toContain(c);
  });
});

/**
 * T-204: il buco della scansione. `pickOther` passava da `pickDecider` (e il test «le funzioni pick… passano dal punto
 * unico» era verde) ma con parti scelte a mano ({responsabile dell'azione}), non con le parti della decisione. Regola:
 * ogni attività di una categoria di RIDUZIONE creata nel codice (letterale con `category` e `title`) sta in una
 * funzione che sceglie il destinatario con le parti della decisione: `pickTaskDecider` (o `pickEvidenceReviewer`), mai con
 * `pickDecider` e parti fatte a mano. La vecchia `postponeAction` (via `pickOther`) raggiungeva solo `pickDecider`: per questa regola non passa.
 */
function reductionTaskCreations(root: string): { at: string; ok: boolean }[] {
  const cats = new Set<string>(REDUCTION_CATEGORIES as readonly string[]);
  const out: { at: string; ok: boolean }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) {
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (rel === 'domain/policy.ts' || rel.startsWith('seed/') || rel === 'domain/reductions.ts' || rel === 'domain/acts.ts') continue;
        const sf = ts.createSourceFile(p, fs.readFileSync(p, 'utf8'), ts.ScriptTarget.Latest, true);
        const v = (n: ts.Node) => {
          if (ts.isObjectLiteralExpression(n)) {
            const props = new Map(n.properties.filter(ts.isPropertyAssignment).map((x) => [x.name.getText(), x.initializer] as const));
            const c = props.get('category');
            if (c && ts.isStringLiteralLike(c) && cats.has(c.text) && props.has('title')) {
              let f: ts.Node | undefined = n.parent;
              while (f && !ts.isFunctionLike(f)) f = f.parent;
              const body = f ?? sf;
              const ok = ['pickTaskDecider', 'pickEvidenceReviewer'].some((t) => reaches({ handler: body, handlerName: null }, t, 2));
              const name = f && 'name' in f && f.name ? (f.name as ts.Node).getText() : '(anonima)';
              out.push({ at: `${rel}#${name}:${c.text}`, ok });
            }
          }
          ts.forEachChild(n, v);
        };
        v(sf);
      }
    }
  };
  walk(root);
  return out;
}

describe('T-204/T-205: scelta con le parti della decisione, criterio meccanico, registro «che cosa vale nel frattempo»', () => {
  const { routes } = scanRoutesStrict();

  it('ogni attività di riduzione creata nel codice sceglie il destinatario con le parti della decisione (pickTaskDecider)', () => {
    const found = reductionTaskCreations(SRC);
    expect(found.length).toBeGreaterThanOrEqual(9);
    expect(found.filter((f) => !f.ok).map((f) => f.at), 'attività di riduzione con un destinatario scelto fuori dalle parti della decisione').toEqual([]);
    // tutte le categorie di riduzione create dal codice sono viste (evidence_review compresa)
    const seen = new Set(found.map((f) => f.at.split(':').pop()));
    for (const c of ['severity_downgrade', 'obligation_exclusion', 'incident_not_incident', 'containment_ratification', 'containment_confirmation', 'evidence_review', 'penalty_waiver', 'plan_escalation', 'action_postponement', 'action_review']) expect(seen, c).toContain(c);
  });

  it('controllo negativo: una scelta con pickDecider e parti fatte a mano (come pickOther) è trovata', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-t204-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'probe.ts'),
        `export async function probe(db: any) {
  const pick = await pickDecider(db, 't', { roles: ['caio'], parties: new Set(['x']) });
  return { category: 'action_review', title: 'Riesame', assigneeId: pick.userId };
}
`,
      );
      const f = reductionTaskCreations(dir);
      expect(f.map((x) => [x.at, x.ok])).toEqual([['probe.ts#probe:action_review', false]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('criterio meccanico: una rotta che chiude, approva, ritira, conferma o decide non è «work» senza un motivo rivisto', () => {
    const surfaced: string[] = [];
    for (const r of routes) {
      const e = ACTS[r.key];
      if (!e || e.kind === 'duty') continue;
      const last = r.key.split(' ')[1].split('/').filter((x) => x && !x.startsWith(':')).slice(1).join('/');
      if (DECISION_VERB.test(last) || terminalWrites(r).length) surfaced.push(r.key);
    }
    expect(surfaced.filter((k) => !NOT_DUTY_REVIEWED[k]), 'rotte che chiudono o decidono registrate come non-duty senza motivo rivisto').toEqual([]);
    expect(Object.keys(NOT_DUTY_REVIEWED).filter((k) => !surfaced.includes(k)), 'voci rivedute che non emergono più').toEqual([]);
    for (const [k, why] of Object.entries(NOT_DUTY_REVIEWED)) expect(why.length, k).toBeGreaterThan(5);
  });

  it('registro: ogni riduzione dice che cosa vale nel frattempo, quali atti protettivi restano (rotte vere) e come decade', async () => {
    await Promise.all([import('../src/incidents/service.js'), import('../src/incidents/obligation-service.js'), import('../src/actions/service.js'), import('../src/vendors/disputes.js'), import('../src/domain/comparison-service.js')]);
    const { lapseRegistered } = await import('../src/domain/lapse.js');
    const lapses = new Set(lapseRegistered());
    const keys = new Set(routes.map((r) => r.key));
    for (const [c, d] of Object.entries(DECISION_CATEGORIES)) {
      if (!d.reduction) continue;
      expect(d.meanwhile.length, c).toBeGreaterThan(10);
      expect(d.protective.length, c).toBeGreaterThan(0);
      for (const k of d.protective) expect(keys.has(k) && !!ACTS[k], `${c}: ${k} non è una rotta registrata`).toBe(true);
      // decade chi è una proposta; l'escalation del piano è una scelta obbligata (motivo scritto)
      if (c === 'plan_escalation') expect(d.lapse).toMatch(/non decade/);
      else expect(lapses.has(c), `${c}: manca la decadenza senza nessuno che decida`).toBe(true);
    }
  });
});

/** Tutti i file .ts di una cartella (ricorsivo), già letti come AST. */
function sources(root: string): { rel: string; sf: ts.SourceFile; text: string }[] {
  const out: { rel: string; sf: ts.SourceFile; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) {
        const text = fs.readFileSync(p, 'utf8');
        out.push({ rel: path.relative(root, p).split(path.sep).join('/'), sf: ts.createSourceFile(p, text, ts.ScriptTarget.Latest, true), text });
      }
    }
  };
  walk(root);
  return out;
}
function calls(sf: ts.SourceFile, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const v = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) out.push(n);
    ts.forEachChild(n, v);
  };
  v(sf);
  return out;
}

describe('T-206: una sola regola per chi decide (scelta iniziale, riassegnazione, ritorno, riserva)', () => {
  const files = sources(SRC);
  const cats = Object.keys(policy.DECISION_RULES);

  it('nessun elenco di ruoli a parte: DECISION_REASSIGN_ROLES non esiste, nessuna tabella categoria → ruoli fuori da DECISION_RULES', () => {
    expect(files.filter((f) => /DECISION_REASSIGN_ROLES/.test(f.text)).map((f) => f.rel)).toEqual([]);
    expect('DECISION_REASSIGN_ROLES' in policy).toBe(false);
    // tabella parallela: un oggetto con almeno due chiavi che sono categorie di decisione e valori elenco di ruoli
    const parallel: string[] = [];
    for (const f of files) {
      const v = (n: ts.Node) => {
        if (ts.isObjectLiteralExpression(n)) {
          const hits = n.properties.filter(
            (p) => ts.isPropertyAssignment(p) && cats.includes(p.name.getText(f.sf).replace(/['"]/g, '')) && ts.isArrayLiteralExpression(p.initializer),
          );
          if (hits.length >= 2) parallel.push(`${f.rel}:${f.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
        }
        ts.forEachChild(n, v);
      };
      v(f.sf);
    }
    expect(parallel, 'tabelle categoria → ruoli fuori dal punto unico').toEqual([]);
  });

  it('ogni chiamata a pickTaskDecider passa solo (db, tenant, attività): i ruoli li dà la regola, mai il chiamante', () => {
    const bad: string[] = [];
    let n = 0;
    for (const f of files) for (const c of calls(f.sf, 'pickTaskDecider')) {
      n++;
      if (c.arguments.length !== 3) bad.push(`${f.rel}:${f.sf.getLineAndCharacterOfPosition(c.getStart()).line + 1}`);
    }
    expect(n).toBeGreaterThanOrEqual(10);
    expect(bad).toEqual([]);
    expect(policy.pickTaskDecider.length).toBe(3);
  });

  it('riassegnazione, ritorno, decadenza e giro quotidiano non scelgono con pickDecider: usano pickTaskDecider/admittedDecider', () => {
    const scoped = files.filter((f) => f.rel === 'domain/assignments.ts' || f.rel === 'domain/lapse.ts' || f.rel.startsWith('jobs/'));
    expect(scoped.length).toBeGreaterThanOrEqual(3);
    expect(scoped.filter((f) => calls(f.sf, 'pickDecider').length).map((f) => f.rel)).toEqual([]);
    const asg = files.find((f) => f.rel === 'domain/assignments.ts')!;
    for (const fn of ['restoreFlaggedTasks', 'reassignDecisionTasks', 'decisionHandoffCheck']) {
      const decl = asg.sf.statements.find((s) => (ts.isFunctionDeclaration(s) && s.name?.text === fn) || (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText(asg.sf) === fn)));
      expect(decl, fn).toBeTruthy();
      expect(/pickTaskDecider|admittedDecider/.test(decl!.getText(asg.sf)), `${fn} usa la regola unica`).toBe(true);
    }
  });

  it('nel punto unico la riserva (governing) parte solo da pickTaskDecider e pickEvidenceReviewer, con i ruoli della regola', () => {
    const pol = files.find((f) => f.rel === 'domain/policy.ts')!;
    const owners = calls(pol.sf, 'pickDecider')
      .filter((c) => /governing:\s*true/.test(c.getText(pol.sf)))
      .map((c) => {
        let p: ts.Node | undefined = c.parent;
        while (p && !ts.isFunctionDeclaration(p)) p = p.parent;
        return (p as ts.FunctionDeclaration | undefined)?.name?.text;
      });
    expect(owners.sort()).toEqual(['pickEvidenceReviewer', 'pickTaskDecider']);
    // fuori dal punto unico nessuno chiede la riserva di chi governa
    expect(files.filter((f) => f.rel !== 'domain/policy.ts' && calls(f.sf, 'pickDecider').some((c) => /governing:\s*true/.test(c.getText(f.sf)))).map((f) => f.rel)).toEqual([]);
  });

  it('ogni attività di riduzione creata nel codice fissa alla nascita i ruoli della regola (deciderRoles)', () => {
    const creators = new Set(reductionTaskCreations(SRC).map((f) => f.at.split('#')[0]));
    expect(creators.size).toBeGreaterThanOrEqual(5);
    for (const rel of creators) {
      const f = files.find((x) => x.rel === rel || x.rel.endsWith(`/${rel}`) || rel.endsWith(x.rel));
      expect(f, rel).toBeTruthy();
      // scritto qui, o passando la scelta (`pick`) al creatore comune degli incidenti, che lo scrive
      const viaCreator = calls(f!.sf, 'createDecisionTask').length > 0 && calls(f!.sf, 'createDecisionTask').every((c) => /\bpick\b/.test(c.getText(f!.sf)));
      expect(/deciderRoles:/.test(f!.text) || viaCreator, `${rel}: manca deciderRoles alla creazione`).toBe(true);
    }
    const inc = files.find((x) => x.rel === 'incidents/service.ts')!;
    const creator = inc.sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'createDecisionTask');
    expect(creator && /deciderRoles:/.test(creator.getText(inc.sf))).toBe(true);
  });
});
