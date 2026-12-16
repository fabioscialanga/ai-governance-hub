/**
 * Scansione automatica dei campi che possono nominare una persona (rimedio strutturale, audit-0.6.0):
 * - ogni proprietà di uno schema zod il cui valore è un identificativo (`zUuid`, `.uuid(`), anche in array o annidata;
 * - ogni parametro di rotta (`/:xxxId`) dal nome «di persona»;
 * - (nel test) ogni colonna del database che punta a `users(id)` o che ha un nome «di persona».
 * La scansione usa il compilatore TypeScript (nessuna regola scritta a mano per file): un campo nuovo compare da solo.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** Nomi che fanno pensare a una persona: questi non possono stare tra gli identificativi «non persona». */
export const PERSONISH = /(user|owner|verifier|assignee|manager|holder|referent|assessor|auditor|person|member|approver|reviewer|lead|designer|proposer|author|reporter|classifier|confirmer|decider|signer|delegate|by$|_by|By$)/i;

export type Found = { key: string; file: string; root: string; path: string; field: string; kind: 'body' | 'param' };

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
function routeOf(n: ts.Node): string | null {
  if (!ts.isCallExpression(n)) return null;
  const ex = n.expression;
  if (!ts.isPropertyAccessExpression(ex) || !METHODS.has(ex.name.text)) return null;
  const first = n.arguments[0];
  if (!first) return null;
  const txt = ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first) ? first.text : ts.isTemplateExpression(first) ? first.getText().slice(1, -1) : null;
  if (!txt || !txt.startsWith('/')) return null;
  return `${ex.name.text.toUpperCase()} ${txt}`;
}

/** Un valore identificativo (anche in array), non un oggetto annidato che ne contiene (quello si scandisce a parte). */
const isUuidInit = (t: string) => {
  const s = t.replace(/\s+/g, '');
  return /\bzUuid\b|\.uuid\(/.test(s) && !/^z\.unknown\(\)/.test(s) && !/^z\.(object|strictObject|array\(z\.object)/.test(s);
};

/** Tutti i campi identificativo degli schemi zod e i parametri di rotta «di persona» dei sorgenti. */
export function scanSources(): Found[] {
  const out: Found[] = [];
  for (const file of walkFiles(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('zUuid') && !text.includes('.uuid(') && !/app\.(get|post|put|patch|delete)\(/.test(text)) continue;
    const rel = path.relative(SRC, file).replace(/\\/g, '/');
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (n: ts.Node) => {
      // parametri di rotta
      const r = routeOf(n);
      if (r) {
        for (const m of r.matchAll(/:([A-Za-z]+)/g)) {
          if (m[1] !== 'id' && PERSONISH.test(m[1])) out.push({ key: `${rel}#${r}:${m[1]}`, file: rel, root: r, path: `:${m[1]}`, field: m[1], kind: 'param' });
        }
      }
      if (ts.isPropertyAssignment(n) && isUuidInit(n.initializer.getText(sf))) {
        // il campo dentro uno schema: solo dentro z.object(...)
        let inZod = false;
        const names: string[] = [];
        let root: string | null = null;
        let cur: ts.Node = n;
        let crossedFn = false;
        while (cur.parent) {
          const p: ts.Node = cur.parent;
          if (ts.isPropertyAssignment(cur) && !crossedFn) names.unshift(cur.name.getText(sf));
          if (ts.isCallExpression(p) && !crossedFn && /^z\.(object|strictObject)$/.test(p.expression.getText(sf).replace(/\s+/g, ''))) inZod = true;
          if (ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p)) crossedFn = true;
          const rr = routeOf(p);
          if (rr) {
            root = rr;
            break;
          }
          if (ts.isVariableDeclaration(p) && ts.isVariableStatement(p.parent?.parent) && ts.isSourceFile(p.parent.parent.parent)) {
            root = p.name.getText(sf);
            break;
          }
          cur = p;
        }
        // anche negli oggetti «forma» sparsi dentro z.object({...forma}): ogni proprietà con un identificativo conta
        if (inZod || root) {
          const field = names[names.length - 1];
          const pth = names.join('.');
          const rt = root ?? '?';
          out.push({ key: `${rel}#${rt}.${pth}`, file: rel, root: rt, path: pth, field, kind: 'body' });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  // un campo che compare più volte nello stesso schema conta una volta
  return [...new Map(out.map((f) => [f.key, f])).values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * T-199: ogni proprietà di uno schema zod di un file di rotte (qualunque tipo di valore), con lo schema che la contiene
 * (`file#nomeVariabile` o `file#METODO /percorso`). Serve al controllo dei campi che cambiano la classificazione.
 */
export function scanSchemaFields(relFile: string): { schema: string; field: string; locked: boolean }[] {
  const file = path.join(SRC, relFile);
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: { schema: string; field: string; locked: boolean }[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent) && ts.isCallExpression(n.parent.parent) && /^z\.(object|strictObject)$/.test(n.parent.parent.expression.getText(sf).replace(/\s+/g, ''))) {
      let cur: ts.Node = n;
      let root = '?';
      while (cur.parent) {
        const p: ts.Node = cur.parent;
        const rr = routeOf(p);
        if (rr) {
          root = rr;
          break;
        }
        if (ts.isVariableDeclaration(p)) {
          root = p.name.getText(sf);
          break;
        }
        cur = p;
      }
      out.push({ schema: `${relFile}#${root}`, field: n.name.getText(sf), locked: /^z\.unknown\(\)/.test(n.initializer.getText(sf).replace(/\s+/g, '')) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** T-201: ogni rotta che cambia stato (POST, PATCH, PUT, DELETE) dei sorgenti, con il file. */
export function scanMutatingRoutes(): { key: string; file: string }[] {
  const out: { key: string; file: string }[] = [];
  for (const file of walkFiles(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    if (!/app\.(post|patch|put|delete)\(/.test(text)) continue;
    const rel = path.relative(SRC, file).replace(/\\/g, '/');
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (n: ts.Node) => {
      const r = routeOf(n);
      if (r && !r.startsWith('GET ')) out.push({ key: r, file: rel });
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------------
 * T-202 (audit-0.9.0): scansione delle rotte più difficile da aggirare.
 * - vede `qualunque.post/put/patch/delete(...)` (non solo `app.`) e `qualunque.route({ method, url, handler })`;
 * - il percorso può stare in una costante del file; un percorso che non sa leggere (variabile, espressione, `route`
 *   senza `method`/`url` letterali) NON si salta: finisce in `unreadable` e il test fallisce;
 * - per ogni rotta tiene il gestore, così il test controlla «chiama la funzione» a livello di gestore (con le funzioni
 *   che il gestore chiama, a catena), non di file.
 * ------------------------------------------------------------------------------------------------------------------ */
export type RouteFound = { key: string; file: string; handler: ts.Node | null; handlerName: string | null };
const MUTATING = new Set(['post', 'put', 'patch', 'delete']);
const isFnLike = (n: ts.Node | undefined): n is ts.ArrowFunction | ts.FunctionExpression => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));

function fileConsts(sf: ts.SourceFile): Map<string, string> {
  const m = new Map<string, string>();
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isStringLiteral(n.initializer) || ts.isNoSubstitutionTemplateLiteral(n.initializer))) m.set(n.name.text, n.initializer.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return m;
}
/** Nomi dichiarati con un tipo Fastify nel file (parametri e variabili): una chiamata su di loro è una rotta. */
function fastifyNames(sf: ts.SourceFile): Set<string> {
  const s = new Set<string>();
  const visit = (n: ts.Node) => {
    if ((ts.isParameter(n) || ts.isVariableDeclaration(n)) && ts.isIdentifier(n.name) && n.type && /Fastify/.test(n.type.getText(sf))) s.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return s;
}
const rootName = (e: ts.Expression): string | null => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? rootName(e.expression) : null);
function literalPath(n: ts.Node | undefined, consts: Map<string, string>): string | null {
  if (!n) return null;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isTemplateExpression(n)) return n.getText().slice(1, -1);
  if (ts.isIdentifier(n)) return consts.get(n.text) ?? null;
  return null;
}

export function scanRoutesStrict(root = SRC): { routes: RouteFound[]; unreadable: string[] } {
  const routes: RouteFound[] = [];
  const unreadable: string[] = [];
  for (const file of walkFiles(root)) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(root, file).replace(/\\/g, '/');
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const consts = fileConsts(sf);
    const fastify = fastifyNames(sf);
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const method = n.expression.name.text;
        const root = rootName(n.expression.expression);
        const onFastify = !!root && fastify.has(root);
        const where = `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
        if (method === 'route' && (onFastify || (n.arguments.length === 1 && ts.isObjectLiteralExpression(n.arguments[0]) && /\b(url|handler)\b/.test(n.arguments[0].getText(sf))))) {
          const o = n.arguments[0];
          const prop = (k: string) => (o && ts.isObjectLiteralExpression(o) ? o.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf) === k) : undefined);
          const url = literalPath(prop('url')?.initializer, consts);
          const m = prop('method')?.initializer;
          const methods = m && (ts.isStringLiteral(m) ? [m.text] : ts.isArrayLiteralExpression(m) && m.elements.every(ts.isStringLiteral) ? m.elements.map((e) => (e as ts.StringLiteral).text) : null);
          if (!url || !methods) unreadable.push(`${where}: route({...}) senza method/url letterali`);
          else
            for (const mm of methods) {
              if (MUTATING.has(mm.toLowerCase())) routes.push({ key: `${mm.toUpperCase()} ${url}`, file: rel, handler: prop('handler')?.initializer ?? null, handlerName: null });
            }
        } else if (MUTATING.has(method) || method === 'get') {
          const last = n.arguments[n.arguments.length - 1];
          const routeShaped = onFastify || (n.arguments.length >= 2 && (isFnLike(last) || (ts.isIdentifier(last) && /handler|route/i.test(last.text))));
          if (routeShaped) {
            const p = literalPath(n.arguments[0], consts);
            if (!p || !p.startsWith('/')) unreadable.push(`${where}: ${method}(${n.arguments[0]?.getText(sf).slice(0, 40)}) percorso non letterale`);
            else if (method !== 'get') routes.push({ key: `${method.toUpperCase()} ${p}`, file: rel, handler: isFnLike(last) ? last : null, handlerName: last && ts.isIdentifier(last) ? last.text : null });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { routes, unreadable };
}

/* indice delle funzioni dei sorgenti, per nome (sovra-approssimato: stessi nomi in file diversi si uniscono) */
type FnDef = { name: string; file: string; body: ts.Node };
let INDEX: Map<string, FnDef[]> | null = null;
export function functionIndex(): Map<string, FnDef[]> {
  if (INDEX) return INDEX;
  const idx = new Map<string, FnDef[]>();
  const add = (name: string, file: string, body: ts.Node | undefined) => {
    if (!body) return;
    const l = idx.get(name) ?? [];
    l.push({ name, file, body });
    idx.set(name, l);
  };
  for (const file of walkFiles(SRC)) {
    const rel = path.relative(SRC, file).replace(/\\/g, '/');
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (n: ts.Node) => {
      if (ts.isFunctionDeclaration(n) && n.name) add(n.name.text, rel, n.body);
      else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && isFnLike(n.initializer)) add(n.name.text, rel, n.initializer.body);
      else if ((ts.isMethodDeclaration(n) || ts.isPropertyAssignment(n)) && ts.isIdentifier(n.name)) {
        if (ts.isMethodDeclaration(n)) add(n.name.text, rel, n.body);
        else if (isFnLike(n.initializer)) add(n.name.text, rel, n.initializer.body);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  INDEX = idx;
  return idx;
}
function calledNames(body: ts.Node): Set<string> {
  const s = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const e = n.expression;
      if (ts.isIdentifier(e)) s.add(e.text);
      else if (ts.isPropertyAccessExpression(e)) s.add(e.name.text);
      // funzioni passate per nome (es. `handlers.map(check)`)
      for (const a of n.arguments) if (ts.isIdentifier(a)) s.add(a.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return s;
}
/**
 * Il gestore (o una funzione che chiama, a catena, fino a `depth` passi) chiama `target`? Restituisce la catena
 * `gestore > funzione > … > target` o `null`. I nomi del punto unico diversi da `target` non si attraversano.
 */
export function reaches(start: { handler: ts.Node | null; handlerName: string | null }, target: string, depth = 8): string[] | null {
  const idx = functionIndex();
  const seen = new Set<ts.Node>();
  type Q = { body: ts.Node; chain: string[] };
  let frontier: Q[] = [];
  if (start.handler) frontier.push({ body: start.handler, chain: ['gestore'] });
  if (start.handlerName) for (const d of idx.get(start.handlerName) ?? []) frontier.push({ body: d.body, chain: [`${d.file}#${d.name}`] });
  for (let i = 0; i <= depth && frontier.length; i++) {
    const next: Q[] = [];
    for (const q of frontier) {
      if (seen.has(q.body)) continue;
      seen.add(q.body);
      const names = calledNames(q.body);
      if (names.has(target)) return [...q.chain, target];
      for (const nm of names) for (const d of idx.get(nm) ?? []) if (!seen.has(d.body)) next.push({ body: d.body, chain: [...q.chain, `${d.file}#${d.name}`] });
    }
    frontier = next;
  }
  return null;
}

/**
 * T-205 (criterio meccanico duty/work): stati di arrivo scritti sulla catena del gestore (profondità breve: il gestore e
 * le funzioni che chiama, fino a `depth` livelli). Ritorna gli stati trovati (`status: '<stato>'`) con la funzione.
 */
export const TERMINAL_STATES = ['closed', 'approved', 'withdrawn', 'confirmed', 'rejected', 'decided', 'not_required', 'accepted', 'lifted', 'verified', 'waived', 'ratified', 'dismissed', 'risk_accepted', 'not_an_incident', 'excluded', 'revoked', 'suspended'];
export function terminalWrites(start: { handler: ts.Node | null; handlerName: string | null }, depth = 2): string[] {
  const idx = functionIndex();
  const seen = new Set<ts.Node>();
  const out = new Set<string>();
  let frontier: { body: ts.Node; at: string }[] = [];
  if (start.handler) frontier.push({ body: start.handler, at: 'gestore' });
  if (start.handlerName) for (const d of idx.get(start.handlerName) ?? []) frontier.push({ body: d.body, at: `${d.file}#${d.name}` });
  for (let i = 0; i <= depth && frontier.length; i++) {
    const next: typeof frontier = [];
    for (const q of frontier) {
      if (seen.has(q.body)) continue;
      seen.add(q.body);
      const visit = (n: ts.Node) => {
        if (ts.isPropertyAssignment(n) && /^(status|state)$/i.test(n.name.getText()) && ts.isStringLiteralLike(n.initializer) && TERMINAL_STATES.includes(n.initializer.text)) out.add(`${q.at}: ${n.initializer.text}`);
        ts.forEachChild(n, visit);
      };
      visit(q.body);
      for (const nm of calledNames(q.body)) for (const d of idx.get(nm) ?? []) if (!seen.has(d.body) && !d.file.startsWith('seed/')) next.push({ body: d.body, at: `${d.file}#${d.name}` });
    }
    frontier = next;
  }
  return [...out].sort();
}
/** Verbi di chiusura o decisione nel percorso (ultimo segmento non parametro). */
export const DECISION_VERB = /(close|approv|withdraw|confirm|decid|decision|review|verif|accept|reject|lift|contained|resolv|sign|suspend|apply|cancel|remov|revok|ratif|dismiss|return|promot|penalt|extension|outcome|pertinence|assessment|end$|discard|freeze|results|exclu|waive)/i;
