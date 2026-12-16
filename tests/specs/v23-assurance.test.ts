/**
 * Settima tornata: prima verifica di sicurezza del presidio «Verifiche indipendenti» (contratto audit-0.2.0,
 * docs/contratto-api-verifiche.md). Ottava riprova (audit-0.3.0): T-183…T-188 diventano `[T-nnn riprova]`, nuovo
 * `[DIFETTO T-189]`. Nona riprova (audit-0.4.0): `[T-189 riprova]` (coinvolgimenti a due persone), nuovo
 * `[DIFETTO T-192]` (coinvolgimento creato dal solo verificato con un incarico della sorveglianza). Decima riprova
 * (audit-0.5.0): `[T-192 riprova]`, `[T-193 riprova]` (sospensione, annullamento, ripresa; sessione vera di Franco),
 * nuovo `[DIFETTO T-196]` (l'auditor nominata verificatrice di un'azione operativa dal verificato). Undicesima riprova
 * (audit-0.6.0, punto unico): `[T-196 riprova]`, `[T-198 riprova]`, nuovi `[DIFETTO T-199]` (titolo della verifica
 * anticipata) e `[DIFETTO T-200]` (restituzione delle attività alla riattivazione). Dodicesima riprova (audit-0.7.0):
 * `[T-199 riprova]`, `[T-200 riprova]`, nuovo `[DIFETTO T-201]` (il verificato verifica la verifica anticipata).
 * Tredicesima riprova (audit-0.8.0): `[T-201 riprova]`; T-199 e T-201 resi indipendenti dall'ordine (stessa verifica
 * anticipata, riaperta da chi governa). Gli atti «scoperti» del registro sono in `v24-acts.test.ts`.
 * Rapporto: docs/sicurezza/06-verifica-owasp.md §0.
 *
 * Istanza 3100 dopo `sec-env.ps1 seed` + seed della sorveglianza + seed del presidio (`npm run db:seed:assurance`,
 * con le variabili di sec-env) + `start`. Senza il seed (GET /audit/plans/<piano 2027> → non 200) i test si saltano.
 * Difetti nuovi da T-183 (T-181/T-182 sono della sorveglianza e della configurazione); i test `[DIFETTO T-nnn]`
 * falliscono finché il difetto c'è. Le prove creano verifiche nuove (VER-2026-0nn): l'ordine dei test è casuale.
 *
 * Utenti (modalità dimostrativa): Franco CAIO (responsabile di SmartHub, 014), Laura Compliance (responsabile di
 * «Supporto Clienti», 012), Marco responsabile di «Analisi Documenti» (013), Giulia di «Selezione CV» (011), Sara di
 * altri impieghi, Paolo Security, Chiara Procurement, Elena unica Auditor, Davide HR, Roberto Board; Beta: Anna CAIO,
 * Marta Compliance, Nicola Auditor (presidio spento). Sessione vera solo per Laura, per le prove CSRF.
 */
import { describe, expect, test } from 'vitest';
import { DEMO_PASSWORD, EMAIL, LAURA_TOTP, adminSession, code, freshCode, raw, sessionCookieOf, sessionOf, show, type Raw } from '../src/v19.js';
import { confirmAsRoberto } from '../src/disable27.js';
import { enableConfirmed } from '../src/enable28.js';

const uid = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const U = {
  fserra: uid(1), laura: uid(2), marco: uid(3), giulia: uid(4), sara: uid(5), paolo: uid(6), chiara: uid(7), elena: uid(8), davide: uid(9), roberto: uid(10),
  anna: uid(101), marta: uid(103), nicola: uid(106),
};
const sys = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = {
  plan2027: 'c1000000-0000-4000-8000-000000000001', planBeta: 'c1000000-0000-4000-8000-000000000091',
  engCv: 'c2000000-0000-4000-8000-000000000001', engAnalisi: 'c2000000-0000-4000-8000-000000000002',
  findingObs: 'c3000000-0000-4000-8000-000000000002', taskPropose: 'c4000000-0000-4000-8000-000000000001',
  doc1: 'c5000000-0000-4000-8000-000000000001',
};
const DP1 = 'b1000000-0000-4000-8000-000000000001';
const NOPE = '7a1d2c3b-0000-4000-8000-00000000abcd';
const CANARY = /CANARY-BETA|c1000000-0000-4000-8000-000000000091/;
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };

const list = (r: Raw): any[] => [].concat(r.body?.items ?? r.body ?? []);
const st = (r: Raw) => `${r.status}${code(r) ? `:${code(r)}` : ''}`;
const fld = (r: Raw) => `${r.status}:${r.body?.error?.details?.field ?? code(r) ?? ''}`;
const decl = (o: Record<string, unknown> = {}) => ({ otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 30 novembre 2026', dataAccessDatedAt: '2026-11-30', ...o });
const eng = async (id: string, user = U.elena) => (await raw('GET', `/audit/engagements/${id}`, { user })).body;
const complete = (task: string, user = U.elena) => raw('POST', `/tasks/${task}/complete`, { user, json: {} });
const upload = (user: string, e: string, o: { title?: string; content?: string; name?: string; requestId?: string; type?: string } = {}) => {
  const f = new FormData();
  f.append('title', o.title ?? '[SEC-TEST v23] prova');
  if (o.requestId) f.append('requestId', o.requestId);
  f.append('file', new Blob([o.content ?? 'Documento di prova della verifica\n'], { type: o.type ?? 'text/plain' }), o.name ?? 'prova.txt');
  return raw('POST', `/audit/engagements/${e}/documents`, { user, body: f });
};
const decide = (f: string, user: string, json: Record<string, unknown>) => raw('POST', `/audit/findings/${f}/decision`, { user, json });
async function tasksOf(user: string, pred: (t: any) => boolean): Promise<any[]> {
  const all = new Map<string, any>();
  for (const f of ['todo', 'waiting', '']) for (const t of list(await raw('GET', `/tasks${f ? `?filter=${f}` : ''}`, { user }))) all.set(t.id, t);
  return [...all.values()].filter(pred);
}

let ready: boolean | null = null;
async function seeded(): Promise<boolean> {
  if (ready === null) ready = (await raw('GET', `/audit/plans/${A.plan2027}`, { user: U.elena })).status === 200;
  return ready;
}
const SKIP = 'presidio «Verifiche indipendenti» non attivo o seed assente — eseguire il seed delle verifiche su agh_sec';

/** Nuova verifica condotta da Elena (senza piano). */
async function newEng(systemId: string, kind?: string): Promise<string> {
  const c = await raw('POST', '/audit/engagements', { user: U.elena, json: { systemId, ...(kind ? { kind } : {}), ...WIN } });
  expect(c.status, show(c)).toBe(201);
  return c.body.engagement.id as string;
}

type DriveOpts = { stopAt?: 'criteria' | 'fieldwork' | 'reporting'; team?: string[]; replaceCriteria?: Array<Record<string, string>>; notMet?: (v: any) => string[]; findings?: Array<Record<string, unknown>>; judgement?: string; conclusions?: string };
/** Porta una verifica condotta da Elena fino al passo indicato o al rapporto; ritorna i rilievi creati. */
async function drive(E: string, o: DriveOpts = {}): Promise<{ v: any; doc?: string; findings: string[] }> {
  let v = await eng(E);
  if (v.status === 'independence') {
    for (const u of o.team ?? []) expect((await raw('POST', `/audit/engagements/${E}/team`, { user: U.elena, json: { userId: u } })).status).toBe(201);
    for (const u of [U.elena, ...(o.team ?? [])]) expect((await raw('POST', `/audit/engagements/${E}/independence`, { user: u, json: decl() })).status).toBe(200);
    expect(st(await complete(v.stepTaskId))).toBe('200');
    v = await eng(E);
  }
  if (o.stopAt === 'criteria') return { v, findings: [] };
  if (v.status === 'criteria') {
    if (o.replaceCriteria) expect((await raw('PUT', `/audit/engagements/${E}/criteria`, { user: U.elena, json: { criteria: o.replaceCriteria } })).status).toBe(200);
    expect((await raw('POST', `/audit/engagements/${E}/criteria/communicate`, { user: U.elena, json: {} })).status).toBe(200);
    expect((await raw('PUT', `/audit/engagements/${E}/sample`, { user: U.elena, json: { strata: [{ stratum: 'ordinary', size: 5, selectionRule: 'Casi a caso del mese' }], techniques: ['document_review', 'interview'] } })).status).toBe(200);
    v = await eng(E);
    expect(st(await complete(v.stepTaskId))).toBe('200');
    v = await eng(E);
  }
  if (o.stopAt === 'fieldwork') return { v, findings: [] };
  let doc: string | undefined = v.documents?.[0]?.id;
  let nm: string[] = [];
  if (v.status === 'fieldwork') {
    if (!doc) {
      const d = await upload(U.elena, E, { title: '[SEC-TEST v23] prova del lavoro sul campo', content: `Prova ${E}\n` });
      expect(d.status, show(d)).toBe(201);
      doc = d.body.documentId;
    }
    nm = o.notMet?.(v) ?? [];
    for (const c of v.criteria) {
      const r = await raw('PUT', `/audit/engagements/${E}/criteria/${encodeURIComponent(c.key)}/outcome`, {
        user: U.elena,
        json: nm.includes(c.key) ? { outcome: 'not_met', evidenceDocumentIds: [doc], note: 'Il criterio non è soddisfatto: mancano le prove.' } : { outcome: 'met', evidenceDocumentIds: [doc] },
      });
      expect(r.status, show(r)).toBe(200);
    }
    v = await eng(E);
    expect(st(await complete(v.stepTaskId))).toBe('200');
    v = await eng(E);
  }
  if (o.stopAt === 'reporting') return { v, doc, findings: [] };
  const findings: string[] = [];
  if (v.status === 'reporting') {
    for (const f of o.findings ?? []) {
      const r = await raw('POST', `/audit/engagements/${E}/findings`, { user: U.elena, json: { criterionKey: nm[0], evidenceDocumentIds: [doc], fact: 'Fatto riscontrato durante la verifica di prova, con la prova collegata.', proposedClosureCriterion: 'Misura applicata e documentata', title: 'Rilievo di prova', grade: 'nc', ...f } });
      expect(r.status, show(r)).toBe(201);
      findings.push(r.body.finding.id);
    }
    const send = () => raw('POST', `/audit/engagements/${E}/report`, { user: U.elena, json: { conclusions: o.conclusions ?? 'Conclusioni della verifica di prova: vedi i rilievi.', ...(o.judgement ? { effectivenessJudgement: o.judgement } : {}) } });
    let r = await send();
    // giro 21 (origini nei due versi): se un altro file ha fatto di Franco un'origine di una parte (v19 reinvita Davide),
    // il rapporto di una verifica anticipata risponde 403 SoD-VER-1: il server nomina come verificatore il primo CAIO
    // (assurance/service.ts, emissione del rapporto) senza le regole delle origini, e l'auditor resta bloccato anche se
    // il verificatore dell'azione viene sostituito a mano. È il difetto T-225: `drive` lo segnala a chi chiama
    // (test `[T-225 riprova]`, che crea da sé la condizione e quindi non dipende dall'ordine dei file).
    const det = r.body?.error?.details;
    if (r.status === 403 && det?.rule === 'SoD-VER-1' && det?.field === 'verifierId') {
      return { v: { ...v, blockedByT225: true }, doc, findings };
    }
    expect(r.status, show(r)).toBe(200);
    v = await eng(E);
  }
  return { v, doc, findings };
}

/* ==================================================================================================================== */
describe('[v23] Isolamento tra organizzazioni e presidio spento', () => {
  test('Alfa → Beta: piano di Beta identico all’inesistente; impieghi e persone di Beta nei corpi → 400; canarino assente dalle viste', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    for (const [m, p, j] of [
      ['GET', '/audit/plans/{id}'],
      ['PATCH', `/audit/plans/{id}/items/${NOPE}`, { quarter: 'q1' }],
      ['PUT', '/audit/plans/{id}/resources', { internalDays: 1, externalDays: 1 }],
    ] as Array<[string, string, unknown?]>) {
      const b = await raw(m, p.replace('{id}', A.planBeta), { user: U.elena, json: j });
      const n = await raw(m, p.replace('{id}', NOPE), { user: U.elena, json: j });
      expect([b.status, b.text], `${m} ${p}`).toEqual([n.status, n.text]);
      expect(b.status).toBe(404);
    }
    expect((await raw('GET', `/systems/${sys(102)}/assurance`, { user: U.fserra })).status).toBe(404);
    expect(fld(await raw('POST', '/audit/engagements', { user: U.elena, json: { systemId: sys(102), ...WIN } }))).toBe('400:systemId');
    expect(fld(await raw('POST', '/audit/engagements', { user: U.elena, json: { systemId: sys(12), leadAuditorId: U.nicola, ...WIN } }))).toBe('400:leadAuditorId');
    for (const [p, u] of [['/audit/overview', U.fserra], ['/audit/plans', U.fserra], ['/audit/plans', U.roberto], ['/dashboard', U.fserra], ['/tasks', U.elena], ['/actions?limit=100', U.elena], ['/audit-trail?limit=100', U.fserra], [`/systems/${sys(11)}/assurance`, U.fserra]] as const) {
      const r = await raw('GET', p, { user: u });
      expect(r.status, p).toBe(200);
      expect(CANARY.test(r.text), p).toBe(false);
    }
  });

  test('presidio spento (Beta): 409 MODULE_INACTIVE senza dati, anche con ID di Alfa; nessun riquadro in dashboard', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const m = (await raw('GET', '/modules', { user: U.anna })).body?.find?.((x: any) => x.key === 'assurance');
    if (m?.active) return skip('presidio di Beta acceso da una prova precedente');
    for (const [meth, p] of [['GET', '/audit/overview'], ['GET', '/audit/plans'], ['GET', `/audit/plans/${A.planBeta}`], ['GET', `/audit/plans/${A.plan2027}`], ['GET', `/audit/engagements/${A.engCv}`], ['GET', `/audit/findings/${A.findingObs}`], ['GET', `/systems/${sys(102)}/assurance`], ['POST', '/audit/plans'], ['POST', '/audit/engagements']]) {
      const r = await raw(meth, p, { user: U.nicola, json: meth === 'POST' ? { year: 2028 } : undefined });
      expect([r.status, code(r), r.body?.error?.details?.module], `${meth} ${p}`).toEqual([409, 'MODULE_INACTIVE', 'assurance']);
      expect(CANARY.test(r.text)).toBe(false);
    }
    expect((await raw('GET', '/dashboard', { user: U.anna })).body?.assurance ?? null).toBeNull();
  });

  test('attivazione del presidio in Beta: 202 pendingChange, presidio ancora spento; chi chiede non conferma; ritiro', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const cur = (await raw('GET', '/modules', { user: U.anna })).body?.find?.((x: any) => x.key === 'assurance');
    if (cur?.active || cur?.pendingChange) return skip('presidio di Beta acceso o con una richiesta in attesa');
    const a = await raw('PATCH', '/modules/assurance', { user: U.anna, json: { active: true, rationale: '[SEC-TEST v23] richiesta di attivazione' } });
    expect([a.status, a.body?.active, a.body?.pendingChange?.active]).toEqual([202, false, true]);
    expect(code(await raw('GET', '/audit/overview', { user: U.anna }))).toBe('MODULE_INACTIVE');
    const marta = (await tasksOf(U.marta, (t) => t.category === 'module_change' && t.status !== 'done'))[0];
    expect(!!marta).toBe(true);
    expect((await raw('POST', `/tasks/${marta.id}/decision`, { user: U.anna, json: { action: 'approve', rationale: 'Confermo da sola la mia richiesta.' } })).status).toBe(403);
    expect((await raw('POST', `/tasks/${marta.id}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Conferma da un’altra organizzazione.' } })).status).toBe(404);
    await raw('PATCH', '/modules/assurance', { user: U.anna, json: { active: false, rationale: '[SEC-TEST v23] ritiro della richiesta' } });
    const after = (await raw('GET', '/modules', { user: U.anna })).body?.find?.((x: any) => x.key === 'assurance');
    expect([after?.active, after?.pendingChange ?? null]).toEqual([false, null]);
  });
});

/* ==================================================================================================================== */
describe('[v23] Autorizzazione per ruolo, oggetto e proprietà', () => {
  test('matrice di lettura: board senza verifiche né rilievi, HR e procurement nulla, responsabili solo i propri impieghi', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const M: Record<string, string> = {};
    for (const [who, u] of Object.entries({ caio: U.fserra, compliance: U.laura, security: U.paolo, auditor: U.elena, board: U.roberto, hr: U.davide, procurement: U.chiara, giulia: U.giulia, marco: U.marco, sara: U.sara })) {
      const g = async (p: string) => (await raw('GET', p, { user: u })).status;
      M[who] = [await g('/audit/overview'), await g('/audit/plans'), await g(`/audit/plans/${A.plan2027}`), await g(`/audit/engagements/${A.engCv}`), await g(`/audit/engagements/${A.engAnalisi}`), await g(`/audit/findings/${A.findingObs}`), await g(`/systems/${sys(11)}/assurance`), await g(`/systems/${sys(13)}/assurance`), await g(`/audit/engagements/${NOPE}`)].join(' ');
    }
    // colonne: overview plans plan engCv engAnalisi findingObs sys11 sys13 engNOPE
    expect(M).toEqual({
      caio: '200 200 200 200 200 200 200 200 404', compliance: '200 200 200 200 200 200 200 200 404', security: '200 200 200 200 200 200 200 200 404', auditor: '200 200 200 200 200 200 200 200 404',
      board: '200 200 200 403 403 403 200 200 404', hr: '403 403 403 403 403 404 403 403 404', procurement: '403 403 403 403 403 404 403 403 404',
      giulia: '200 403 403 200 404 404 200 404 404', marco: '200 403 403 404 200 200 404 200 404', sara: '200 403 403 404 404 404 404 404 404',
    });
    // il responsabile non distingue la verifica altrui dall'inesistente
    expect((await raw('GET', `/audit/engagements/${A.engAnalisi}`, { user: U.giulia })).text).toBe((await raw('GET', `/audit/engagements/${NOPE}`, { user: U.giulia })).text);
    expect((await raw('GET', '/dashboard', { user: U.davide })).body?.assurance ?? null).toBeNull();
    expect((await raw('GET', '/dashboard', { user: U.chiara })).body?.assurance ?? null).toBeNull();
  });

  test('scritture negate: avvia e conduce solo un auditor; decide solo chi ha titolo; nessuna scrittura per HR, procurement, board', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    // se la prova delle azioni ha già deciso l'osservazione, lo stato (409) precede il controllo del ruolo
    const open = (await raw('GET', `/audit/findings/${A.findingObs}`, { user: U.marco })).body?.status === 'awaiting_decision';
    expect({
      fserraEng: (await raw('POST', '/audit/engagements', { user: U.fserra, json: { systemId: sys(12), ...WIN } })).status,
      lauraPlan: (await raw('POST', '/audit/plans', { user: U.laura, json: { year: 2030 } })).status,
      leadPaolo: fld(await raw('POST', '/audit/engagements', { user: U.elena, json: { systemId: sys(12), leadAuditorId: U.paolo, ...WIN } })),
      robertoUpload: (await upload(U.roberto, A.engAnalisi)).status,
      davideFinding: (await decide(A.findingObs, U.davide, { decision: 'action', dueDate: '2026-12-20', rationale: 'Decido io per HR.' })).status,
      chiaraFinding: (await decide(A.findingObs, U.chiara, { decision: 'action', dueDate: '2026-12-20', rationale: 'Decido io per procurement.' })).status,
      elenaFinding: (await decide(A.findingObs, U.elena, { decision: 'action', dueDate: '2026-12-20', rationale: 'Decido io che ho verificato.' })).status,
      giuliaFinding: (await decide(A.findingObs, U.giulia, { decision: 'action', dueDate: '2026-12-20', rationale: 'Decido su un impiego non mio.' })).status,
    }).toEqual({ fserraEng: 403, lauraPlan: 403, leadPaolo: '403:INDEPENDENCE_CONFLICT', robertoUpload: 403, davideFinding: 404, chiaraFinding: 404, elenaFinding: open ? 403 : 409, giuliaFinding: 404 });
  });

  test('schemi chiusi: campi calcolati del piano, esito della dichiarazione, controllo automatico, scadenza del rilievo → 400 con details.field', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const p = (await raw('GET', `/audit/plans/${A.plan2027}`, { user: U.elena })).body;
    const item = p.items[0];
    const r: Record<string, string> = {};
    for (const f of ['computedRank', 'priorityScore', 'needed', 'engagementId']) r[f] = fld(await raw('PATCH', `/audit/plans/${A.plan2027}/items/${item.id}`, { user: U.elena, json: { [f]: f === 'needed' ? false : 1 } }));
    // a piano già proposto o approvato (prova del piano eseguita prima) la modifica è negata prima dello schema
    const ex = (f: string) => (p.status === 'draft' ? `400:${f}` : '403:FORBIDDEN');
    expect(r).toEqual({ computedRank: ex('computedRank'), priorityScore: ex('priorityScore'), needed: ex('needed'), engagementId: ex('engagementId') });
    const E = await newEng(sys(14));
    expect(fld(await raw('POST', `/audit/engagements/${E}/independence`, { user: U.elena, json: { ...decl(), outcome: 'independent' } }))).toBe('400:outcome');
    expect(fld(await raw('POST', `/audit/engagements/${E}/independence`, { user: U.elena, json: { ...decl(), autoCheck: { ok: true } } }))).toBe('400:autoCheck');
    expect(fld(await raw('POST', `/audit/engagements/${E}/independence`, { user: U.elena, json: decl({ dataAccessDatedAt: '2026-12-11' }) }))).toBe('400:dataAccessDatedAt');
    expect(fld(await raw('POST', `/audit/engagements/${E}/independence`, { user: U.laura, json: decl() })).split(':')[0]).toBe('403');
    expect(fld(await raw('POST', `/audit/engagements/${E}/team`, { user: U.elena, json: { userId: U.chiara, role: 'lead' } }))).toBe('400:role');
  });
});

/* ==================================================================================================================== */
describe('[v23] Piano annuale: gate, SoD-AUD-2, rimando, decisioni in parallelo, verifiche dalle righe', () => {
  test('dal piano in preparazione all’approvazione del vertice e alla prima verifica dalla riga', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const P = A.plan2027;
    const plan = async (u = U.elena) => (await raw('GET', `/audit/plans/${P}`, { user: u })).body;
    let p = await plan();
    if (p.status !== 'draft') return skip(`piano 2027 non in preparazione: ${p.status}`);
    const item = (name: string) => p.items.find((i: any) => i.systemName === name);
    const sup = item('Supporto Clienti');
    const patch = (json: unknown, user = U.elena) => raw('PATCH', `/audit/plans/${P}/items/${sup.id}`, { user, json });
    const propose = (await tasksOf(U.elena, (t) => t.category === 'audit_plan' && t.status !== 'done'))[0];
    expect(!!propose).toBe(true);
    expect({
      fserraPatch: (await patch({ quarter: 'q2' }, U.fserra)).status,
      leadFranco: fld(await patch({ leadAuditorId: U.fserra })),
      leadNicola: fld(await patch({ leadAuditorId: U.nicola })),
      rankNoWhy: fld(await patch({ adoptedRank: 1 })),
      fserraResources: (await raw('PUT', `/audit/plans/${P}/resources`, { user: U.fserra, json: { internalDays: 10, externalDays: 5 } })).status,
      negResources: fld(await raw('PUT', `/audit/plans/${P}/resources`, { user: U.elena, json: { internalDays: -1, externalDays: 5 } })),
      fserraPropose: (await complete(propose.id, U.fserra)).status,
    }).toEqual({ fserraPatch: 403, leadFranco: '403:INDEPENDENCE_CONFLICT', leadNicola: '400:leadAuditorId', rankNoWhy: '400:overrideRationale', fserraResources: 403, negResources: '400:internalDays', fserraPropose: 403 });
    if (p.resources == null || p.resources?.internalDays == null) expect(code(await complete(propose.id))).toBe('GATE_NOT_SATISFIED');
    expect((await raw('PUT', `/audit/plans/${P}/resources`, { user: U.elena, json: { internalDays: 10, externalDays: 5 } })).status).toBe(200);
    expect(st(await complete(propose.id))).toBe('200');
    expect((await patch({ quarter: 'q3' })).status).toBe(403);
    const appr = (await tasksOf(U.roberto, (t) => t.category === 'audit_plan_approval' && t.status !== 'done'))[0];
    expect(appr?.assigneeId).toBe(U.roberto);
    const dec = (task: string, user: string, json: Record<string, unknown>) => raw('POST', `/tasks/${task}/decision`, { user, json });
    expect({
      elena: (await dec(appr.id, U.elena, { action: 'approve', rationale: 'Approvo il mio piano.' })).status,
      fserra: (await dec(appr.id, U.fserra, { action: 'approve', rationale: 'Approvo io al posto del board.' })).status,
      noConditions: (await dec(appr.id, U.roberto, { action: 'approve_with_conditions', rationale: 'Approvo con risorse in parte.', conditions: [] })).status,
    }).toEqual({ elena: 403, fserra: 403, noConditions: 400 });
    // rimando: il piano torna in preparazione con una nuova attività di proposta; la vecchia approvazione è chiusa
    expect((await dec(appr.id, U.roberto, { action: 'request_integration', rationale: 'Rivedi i trimestri: troppo nel quarto.' })).status).toBe(200);
    expect((await plan(U.fserra)).status).toBe('draft');
    expect((await dec(appr.id, U.roberto, { action: 'approve', rationale: 'Approvo comunque.' })).status).toBe(409);
    const propose2 = (await tasksOf(U.elena, (t) => t.category === 'audit_plan' && t.status !== 'done'))[0];
    expect([!!propose2, propose2?.id !== propose.id, (await complete(propose.id)).status]).toEqual([true, true, 409]);
    const [c1, c2] = await Promise.all([complete(propose2.id), complete(propose2.id)]);
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
    const appr2 = await tasksOf(U.roberto, (t) => t.category === 'audit_plan_approval' && t.status !== 'done');
    expect(appr2.length).toBe(1);
    const [d1, d2] = await Promise.all([
      dec(appr2[0].id, U.roberto, { action: 'restrict_scope', rationale: 'Assumo il rischio del divario per il 2027.' }),
      dec(appr2[0].id, U.roberto, { action: 'approve', rationale: 'Approvo con tutte le risorse.' }),
    ]);
    expect([d1.status, d2.status].sort()).toEqual([200, 409]);
    p = await plan(U.fserra);
    expect(p.status).toBe('approved');
    expect((await patch({ quarter: 'q1' })).status).toBe(403);
    expect((await raw('PUT', `/audit/plans/${P}/resources`, { user: U.elena, json: { internalDays: 100, externalDays: 100 } })).status).toBe(403);
    // verifica dalla riga: due avvii in parallelo → uno solo; un terzo → ENGAGEMENT_EXISTS
    const start = () => raw('POST', '/audit/engagements', { user: U.elena, json: { planItemId: sup.id, ...WIN } });
    const [e1, e2] = await Promise.all([start(), start()]);
    expect([e1.status, e2.status].sort()).toEqual([201, 409]);
    expect(code(await start())).toBe('ENGAGEMENT_EXISTS');
    const created = (e1.status === 201 ? e1 : e2).body.engagement;
    expect([created.origin, created.planYear]).toEqual(['plan', 2027]);
  });
});

/* ==================================================================================================================== */
describe('[v23] Indipendenza (SoD-AUD-1, V.15) e criteri', () => {
  test('squadra: responsabile dell’impiego e CAIO in conflitto → 403 con il tentativo nella storia; board e persone di Beta → 400; solo chi conduce compone', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(12));
    const team = (userId: string, user = U.elena) => raw('POST', `/audit/engagements/${E}/team`, { user, json: { userId } });
    expect({
      laura: (await team(U.laura)).status,
      roberto: fld(await team(U.roberto)),
      nicola: fld(await team(U.nicola)),
      elena: fld(await team(U.elena)),
      byPaolo: (await team(U.chiara, U.paolo)).status,
      byFranco: (await team(U.chiara, U.fserra)).status,
    }).toEqual({ laura: 403, roberto: '400:userId', nicola: '400:userId', elena: '400:userId', byPaolo: 403, byFranco: 403 });
    const [x1, x2] = await Promise.all([team(U.davide), team(U.davide)]);
    expect([x1.status, x2.status].sort()[0]).toBe(201);
    expect([400, 409]).toContain([x1.status, x2.status].sort()[1]);
    const v = await eng(E, U.fserra);
    expect(v.history.filter((h: any) => h.action === 'audit.independence_conflict').length).toBeGreaterThanOrEqual(1);
    expect(v.team.map((t: any) => t.userId ?? t.id)).not.toContain(U.laura);
  });

  test('[T-183 riprova] legame dichiarato → «da valutare», passo bloccato; valuta solo il CAIO senza conflitti; altri legami non visibili a chi non valuta', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(12));
    expect((await raw('POST', `/audit/engagements/${E}/team`, { user: U.elena, json: { userId: U.chiara } })).status).toBe(201);
    const LINK = 'Nessuno, ma sono sposata con la responsabile dell’impiego e ho un interesse economico nel fornitore.';
    expect(fld(await raw('POST', `/audit/engagements/${E}/independence`, { user: U.chiara, json: decl({ hasOtherLinks: false, otherLinks: LINK }) }))).toMatch(/^400/);
    const ch = await raw('POST', `/audit/engagements/${E}/independence`, { user: U.chiara, json: decl({ otherLinks: LINK }) });
    expect(ch.status, show(ch)).toBe(200);
    expect((await raw('POST', `/audit/engagements/${E}/independence`, { user: U.elena, json: decl() })).status).toBe(200);
    const step = await complete((await eng(E)).stepTaskId);
    expect({ outcome: ch.body?.declaration?.outcome, step: step.status }).toEqual({ outcome: 'to_assess', step: 409 });
    const asg = (user: string) => raw('POST', `/audit/engagements/${E}/independence/${U.chiara}/assessment`, { user, json: { decision: 'admit', rationale: 'Il legame dichiarato non incide su questa verifica: la persona non tratta i dati del fornitore.', safeguards: 'Riesame del CAIO sulle carte' } });
    expect({ elena: (await asg(U.elena)).status, laura: (await asg(U.laura)).status, roberto: (await asg(U.roberto)).status }).toEqual({ elena: 403, laura: 403, roberto: 403 });
    for (const u of [U.laura, U.paolo, U.roberto]) expect(JSON.stringify((await raw('GET', `/audit/engagements/${E}`, { user: u })).body ?? {})).not.toContain('sposata');
  });

  test('[T-189 riprova] il verificato non registra coinvolgimenti sul proprio impiego (SoD-AUD-5); quelli di altri nascono «proposti» e non contano finché non li conferma una seconda persona', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const json = { systemId: sys(12), userId: U.elena, kind: 'approver', label: 'Ha partecipato alla scelta del fornitore', occurredOn: '2026-06-01' };
    const byOwner = await raw('POST', '/audit/involvements', { user: U.laura, json });
    expect([byOwner.status, byOwner.body?.error?.details?.rule]).toEqual([403, 'SoD-AUD-5']);
    const p = await raw('POST', '/audit/involvements', { user: U.fserra, json: { ...json, label: '[SEC-TEST v23] proposta mai confermata' } });
    if (p.status === 409) return skip(`tetto delle proposte pendenti: ${code(p)}`);
    expect([p.status, p.body?.status, p.body?.effective], show(p)).toEqual([201, 'proposed', false]);
    // la proposta pendente non blocca; chi propone e l'interessata non confermano
    const e = await raw('POST', '/audit/engagements', { user: U.elena, json: { systemId: sys(12), ...WIN } });
    expect(e.status, show(e)).toBe(201);
    const dec = (user: string) => raw('POST', `/audit/involvements/${p.body.id}/confirm`, { user, json: { rationale: 'Confermo il coinvolgimento proposto.' } });
    expect([(await dec(U.fserra)).status, (await dec(U.elena)).status, (await dec(U.laura)).status]).toEqual([403, 403, 403]);
    // pulizia: il vertice respinge la proposta (resta nella storia)
    expect((await raw('POST', `/audit/involvements/${p.body.id}/reject`, { user: U.roberto, json: { rationale: 'Respinta: prova di sicurezza, coinvolgimento non vero.' } })).status).toBe(200);
  });

  test('[T-192 riprova] il verificato non rende «coinvolto» nessuno con un incarico: l’auditor non si incarica (SoD-AUD-6), chi è in squadra neppure (SoD-AUD-7), e un incarico ricevuto non esclude dalla squadra', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const DP3 = 'b1000000-0000-4000-8000-000000000003'; // DP-012-01 su Supporto Clienti (Laura)
    const assign = (userId: string) => raw('POST', `/decision-points/${DP3}/assignments`, { user: U.laura, json: { userId, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-30', qualificationRequired: false } });
    const auditor = await assign(U.elena);
    expect(st(auditor), show(auditor)).toBe('400:AUDITOR_NOT_ASSIGNABLE');
    const E = await newEng(sys(12));
    const before = await raw('POST', `/audit/engagements/${E}/team`, { user: U.elena, json: { userId: U.sara } });
    if (before.status !== 201) return skip(`Sara già in conflitto su Supporto Clienti: ${st(before)}`);
    const member = await assign(U.sara);
    expect(st(member), show(member)).toBe('409:AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE');
    // l'incarico ricevuto (designazione, non atto proprio) non esclude: chi è incaricato e congedato entra in squadra
    let who = '';
    let a: Raw | null = null;
    for (const u of [U.davide, U.chiara, U.giulia]) {
      a = await assign(u);
      if (a.status === 201) { who = u; break; }
    }
    if (!who || !a) return skip(`nessuno incaricabile su DP3: ${a ? st(a) : ''}`);
    await raw('PATCH', `/oversight-assignments/${a.body.assignment.id}`, { user: U.laura, json: { validUntil: '2026-11-30' } });
    const after = await raw('POST', `/audit/engagements/${E}/team`, { user: U.elena, json: { userId: who } });
    // ammesso, oppure escluso solo per atti propri estranei a DP3 (l'incarico non è tra le cause)
    const causes = (after.body?.error?.details?.conflicts ?? []).filter((c: any) => c.ref?.id === DP3);
    expect(after.status === 201 || (after.status === 403 && causes.length === 0), show(after)).toBe(true);
  });

  test('[T-196 riprova] l’auditor non si nomina verificatrice di un’azione operativa (400 AUDITOR_NOT_ASSIGNABLE dal punto unico)', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const acts = list(await raw('GET', '/actions?filter=all&limit=100', { user: U.fserra }));
    const a = acts.find((x: any) => ['open', 'in_progress'].includes(x.status) && x.systemId && !['audit_finding', 'early_verification'].includes(x.originType) && x.ownerId !== U.elena && x.verifierId !== U.elena);
    if (!a) return skip('nessuna azione operativa aperta su un impiego');
    const r = await raw('PATCH', `/actions/${a.id}`, { user: U.fserra, json: { verifierId: U.elena, rationale: '[SEC-TEST v23] verificatrice auditor.' } });
    // pulizia: torna il verificatore di prima (l'auditor non ha verificato: nessun coinvolgimento nasce)
    if (r.status === 200 && a.verifierId) await raw('PATCH', `/actions/${a.id}`, { user: U.fserra, json: { verifierId: a.verifierId, rationale: '[SEC-TEST v23] ripristino del verificatore.' } });
    // atteso: come per gli altri incarichi operativi, l'auditor non si nomina verificatore (400 AUDITOR_NOT_ASSIGNABLE)
    expect(st(r), show(r)).toBe('400:AUDITOR_NOT_ASSIGNABLE');
  });

  test('[T-193 riprova] chi conduce viene disattivato: la verifica si SOSPENDE (non si annulla); annulla solo un CAIO non verificato, con motivazione; alla riattivazione riprende', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(12));
    const s = await adminSession();
    if (!s) return skip('nessuna sessione di amministratore (TOTP di Franco)');
    const E2 = await newEng(sys(12));
    let out: Record<string, unknown> = {};
    try {
      // giro 27: Elena è auditor (ruolo di controllo): la disattivazione chiesta da Franco vale con la conferma di Roberto
      const dis = await raw('POST', `/users/${U.elena}/disable`, { cookie: s.cookie, csrf: s.csrf, json: { acknowledgeUncovered: true } });
      expect({ st: dis.status, kind: dis.body?.proposal?.kind }, show(dis)).toEqual({ st: 202, kind: 'disable' });
      const cf = await confirmAsRoberto(dis.body.proposal.id, '[SEC-TEST v23] confermo la disattivazione.');
      expect(cf.status, show(cf)).toBe(200);
      const v = await eng(E, U.fserra);
      const cancel = (id: string, user: string, rationale = '[SEC-TEST v23] verifica sospesa annullata: prova di sicurezza.') => raw('POST', `/audit/engagements/${id}/cancel`, { user, json: { rationale } });
      out = {
        status: v.status,
        cancellers: (v.suspension?.cancellers ?? []).map((c: any) => c.id),
        owner: st(await cancel(E, U.laura)),
        board: (await cancel(E, U.roberto)).status,
        short: st(await cancel(E, U.fserra, 'troppo corta')),
        caio: (await cancel(E, U.fserra)).status,
      };
    } finally {
      // giro 28 (T-237): la riattivazione di Elena (auditor) vale con la conferma della seconda persona (Roberto)
      const back = await enableConfirmed(s, U.elena, '[SEC-TEST v23] rientro di Elena a fine prova.');
      expect(back, 'Elena di nuovo attiva (riattivazione confermata da Roberto)').toEqual({ active: true, via: 'confermata' });
    }
    out.resumed = (await eng(E2, U.fserra)).status;
    expect(out).toEqual({ status: 'suspended', cancellers: [U.fserra], owner: '403:SEGREGATION_OF_DUTIES', board: 403, short: '400:VALIDATION_ERROR', caio: 200, resumed: 'independence' });
  }, 180_000);

  test('[T-198 riprova] chi entra in squadra è invitato (attività, vista minima), può rifiutare e allora non è bloccato; lo toglie solo il CAIO non verificato', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(13));
    const add = await raw('POST', `/audit/engagements/${E}/team`, { user: U.elena, json: { userId: U.chiara } });
    if (add.status !== 201) return skip(`Chiara non invitabile su 013: ${st(add)}`);
    const inv = await tasksOf(U.chiara, (t) => t.category === 'audit_team_invitation' && t.status !== 'done');
    const v = await eng(E, U.chiara);
    const rm = (user: string) => raw('POST', `/audit/engagements/${E}/team/${U.chiara}/remove`, { user, json: { rationale: '[SEC-TEST v23] tolta dalla squadra per prova.' } });
    const out = {
      invitation: inv.length > 0,
      access: v.access,
      criteria: v.criteria === undefined && v.findings === undefined && v.history === undefined,
      byMarco: st(await raw('POST', `/audit/engagements/${E}/team/decline`, { user: U.marco, json: {} })),
      removeByOwner: st(await rm(U.marco)),
      removeByLead: st(await rm(U.elena)),
      decline: (await raw('POST', `/audit/engagements/${E}/team/decline`, { user: U.chiara, json: {} })).status,
      after: (await raw('GET', `/audit/engagements/${E}`, { user: U.chiara })).status,
    };
    expect(out).toEqual({ invitation: true, access: 'minimal', criteria: true, byMarco: '409:NO_INVITATION', removeByOwner: '403:SEGREGATION_OF_DUTIES', removeByLead: '403:SEGREGATION_OF_DUTIES', decline: 200, after: 403 });
  });

  /**
   * Tredicesima riprova: T-199 e T-201 usano la stessa verifica anticipata (una sola aperta per punto) e l'ordine dei test
   * è casuale (`sequence.shuffle`). Questa funzione la rende «da fare» qualunque test abbia girato prima: se è rimasta
   * dichiarata eseguita, la riapre chi governa (Franco, «non eseguita» con nuova scadenza).
   */
  const openEarlyVerification = async (period: string) => {
    const f = new FormData();
    f.append('file', new Blob([`pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations\nDP-012-01,${period},10,5,5,0\n`], { type: 'text/csv' }), 'allarme.csv');
    await raw('POST', '/oversight/metrics/import', { user: U.laura, body: f });
    const find = async () => list(await raw('GET', '/actions?filter=all&limit=100', { user: U.fserra })).find((x: any) => x.originType === 'oversight' && x.systemId === sys(12) && x.title.startsWith('Verifica anticipata') && ['open', 'declared_done'].includes(x.status) && x.ownerId === U.elena);
    const a = await find();
    if (a?.status !== 'declared_done') return a;
    await raw('POST', `/actions/${a.id}/verify`, { user: U.fserra, json: { outcome: 'not_done', newDueDate: '2027-01-29', rationale: '[SEC-TEST v23] riapro la verifica anticipata lasciata da un altro test.' } });
    const b = await find();
    return b?.status === 'open' ? b : undefined;
  };

  test('[T-199 riprova] il verificato non rinomina la verifica anticipata dell’auditor (SoD-AUD-10); la natura del dovere non dipende dal titolo', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    // allarme su DP-012-01 (Supporto Clienti, Laura): nasce la verifica anticipata affidata all'auditor
    const a = await openEarlyVerification('2026-10');
    if (!a) return skip('nessuna verifica anticipata aperta di Elena su Supporto Clienti');
    const r = await raw('PATCH', `/actions/${a.id}`, { user: U.laura, json: { title: '[SEC-TEST v23] riesame dei casi di ottobre', rationale: '[SEC-TEST v23] titolo cambiato dal verificato.' } });
    // pulizia: il titolo torna com'era (nessuna prova caricata: il titolo è ancora modificabile)
    if (r.status === 200) await raw('PATCH', `/actions/${a.id}`, { user: U.laura, json: { title: a.title, rationale: '[SEC-TEST v23] ripristino del titolo.' } });
    // atteso: la natura della verifica anticipata non dipende da un titolo modificabile dal verificato (rifiuto)
    expect([403, 409], show(r)).toContain(r.status);
  });

  test('[T-201 riprova] il verificato non nomina sé stesso né verifica la verifica anticipata dell’auditor sul proprio impiego (SoD-VER-1/2/3)', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const a = await openEarlyVerification('2026-09');
    if (!a) return skip('nessuna verifica anticipata aperta di Elena su Supporto Clienti');
    let out: Record<string, unknown> = {};
    try {
      const p = new FormData();
      p.append('file', new Blob(['[SEC-TEST v23 T-201] esame dei casi\n'], { type: 'text/plain' }), 'esame.txt');
      expect((await raw('POST', `/actions/${a.id}/proofs`, { user: U.elena, body: p })).status).toBe(201);
      out = {
        // l'auditor indica come verificatore la verificata
        nominateLaura: st(await raw('PATCH', `/actions/${a.id}`, { user: U.elena, json: { verifierId: U.laura, rationale: '[SEC-TEST v23 T-201] verificatore: la verificata.' } })),
        declareWithLaura: st(await raw('POST', `/actions/${a.id}/declare-done`, { user: U.elena, json: { rationale: '[SEC-TEST v23 T-201] esame concluso.', verifierId: U.laura } })),
        // giro 21 (Parte C): se un altro file ha reso Franco «origine» di una parte (v19 reinvita Davide), Franco non può
        // verificare (SoD-VER-1, giusto: T-221 nei due versi) e il resto della prova non si vedeva. Si ripiega sul
        // vertice, se il server lo propone tra chi può decidere; la regola provata qui resta la stessa.
        declare: await (async () => {
          const r1 = await raw('POST', `/actions/${a.id}/declare-done`, { user: U.elena, json: { rationale: '[SEC-TEST v23 T-201] esame concluso.', verifierId: U.fserra } });
          if (r1.status !== 403 || !/origine/.test(JSON.stringify(r1.body?.error ?? ''))) return r1.status;
          console.log(`[v23 T-201] Franco non verifica (${JSON.stringify(r1.body?.error?.details ?? {}).slice(0, 300)}): ripiego`);
          const alt = (r1.body?.error?.details?.deciders as Array<{ id: string } | string> | undefined)?.map((x) => (typeof x === 'string' ? x : x.id))[0] ?? U.roberto;
          return (await raw('POST', `/actions/${a.id}/declare-done`, { user: U.elena, json: { rationale: '[SEC-TEST v23 T-201] esame concluso.', verifierId: alt } })).status;
        })(),
        // Compliance, verificata e non nominata, non verifica
        verifyLaura: st(await raw('POST', `/actions/${a.id}/verify`, { user: U.laura, json: { outcome: 'effective', rationale: '[SEC-TEST v23 T-201] verifico io la verifica sul mio impiego.' } })),
        // Security, non nominata: solo chi governa (SoD-VER-2)
        verifyPaolo: st(await raw('POST', `/actions/${a.id}/verify`, { user: U.paolo, json: { outcome: 'effective', rationale: '[SEC-TEST v23 T-201] verifico io senza nomina.' } })),
      };
    } finally {
      // l'azione torna «da fare» (la riapre chi governa): l'altro test che la usa non dipende dall'ordine
      for (const who of [U.fserra, U.roberto]) {
        const rr = await raw('POST', `/actions/${a.id}/verify`, { user: who, json: { outcome: 'not_done', newDueDate: '2027-01-29', rationale: '[SEC-TEST v23] riapro la verifica anticipata dopo la prova.' } });
        if (rr.status < 300) break;
      }
    }
    expect(out).toEqual({
      nominateLaura: '403:SEGREGATION_OF_DUTIES',
      declareWithLaura: '403:SEGREGATION_OF_DUTIES',
      declare: 200,
      verifyLaura: '403:SEGREGATION_OF_DUTIES',
      verifyPaolo: '403:SEGREGATION_OF_DUTIES',
    });
  });

  test('[T-200 riprova] alla riattivazione le richieste di prove non lavorate dal sostituto tornano: rispondere a una non trattiene le altre della stessa verifica', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(13));
    await drive(E, { stopAt: 'fieldwork' });
    const req = async (i: number) => (await raw('POST', `/audit/engagements/${E}/evidence-requests`, { user: U.elena, json: { title: `[SEC-TEST v23 T-200] richiesta ${i}`, dueDate: '2026-12-15' } })).body?.requestId as string;
    const [r1, r2] = [await req(1), await req(2)];
    if (!r1 || !r2) return skip('richieste di prove non create');
    const s = await adminSession();
    if (!s) return skip('nessuna sessione di amministratore (TOTP di Franco)');
    try {
      expect((await raw('POST', `/users/${U.marco}/disable`, { cookie: s.cookie, csrf: s.csrf, json: {} })).status).toBe(204);
      expect((await upload(U.fserra, E, { title: '[SEC-TEST v23 T-200] risposta del sostituto', requestId: r1 })).status).toBe(201);
    } finally {
      await raw('POST', `/users/${U.marco}/enable`, { cookie: s.cookie, csrf: s.csrf, json: {} });
    }
    const second = (await eng(E, U.fserra)).requests.find((x: any) => x.id === r2);
    // atteso: la seconda richiesta, mai toccata da Franco, torna a Marco
    expect(second?.assigneeId ?? second?.assignee?.id, JSON.stringify(second)).toBe(U.marco);
  });

  test('[T-184 riprova] il segno «di legge» dei criteri non si toglie riscrivendo gli stessi criteri senza chiave prima della comunicazione', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(12));
    const { v } = await drive(E, { stopAt: 'criteria' });
    expect(v.status).toBe('criteria');
    const legal = v.criteria.filter((c: any) => c.legal);
    if (!legal.length) return skip('nessun criterio di legge proposto per Supporto Clienti');
    expect((await raw('PUT', `/audit/engagements/${E}/criteria`, { user: U.elena, json: { criteria: [{ description: 'Criterio con segno di legge forzato', expectedEvidence: 'Documento', legal: true }] } })).status).toBe(400);
    const keep = v.criteria.filter((c: any) => !c.legal).map((c: any) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence }));
    const again = legal.map((c: any) => ({ description: c.description, expectedEvidence: c.expectedEvidence }));
    const r = await raw('PUT', `/audit/engagements/${E}/criteria`, { user: U.elena, json: { criteria: [...keep, ...again] } });
    const legalAfter = (r.body?.criteria ?? []).filter((c: any) => c.legal).map((c: any) => c.description).sort();
    // atteso: rifiuto, oppure gli stessi obblighi di legge restano segnati come tali
    expect(r.status === 400 || JSON.stringify(legalAfter) === JSON.stringify(legal.map((c: any) => c.description).sort()), JSON.stringify({ status: r.status, before: legal.map((c: any) => c.key), after: (r.body?.criteria ?? []).filter((c: any) => c.legal).map((c: any) => c.key) })).toBe(true);
  });
});

/* ==================================================================================================================== */
/** Verifica su «Supporto Clienti» (Laura) con tre rilievi: uno su un criterio non di legge, uno su un criterio di legge, uno per la non pertinenza. */
let supFlow: Promise<{ E: string; F: string[]; drafts: Record<string, number> }> | null = null;
async function supportFlow() {
  const E = await newEng(sys(12));
  let firstLegal = '';
  const r = await drive(E, { stopAt: 'reporting', team: [U.chiara], notMet: (v) => { firstLegal = v.criteria.find((c: any) => c.legal)?.key ?? ''; return ['C-1', firstLegal]; } });
  const base = { evidenceDocumentIds: [r.doc], fact: 'Fatto riscontrato durante la verifica di prova, con la prova collegata.', proposedClosureCriterion: 'Misura applicata e documentata', title: 'Rilievo di prova', grade: 'nc' };
  const mk = async (criterionKey: string, o: Record<string, unknown> = {}) => {
    const x = await raw('POST', `/audit/engagements/${E}/findings`, { user: U.elena, json: { ...base, criterionKey, ...o } });
    expect(x.status, show(x)).toBe(201);
    return x.body.finding.id as string;
  };
  const F = [await mk('C-1'), await mk(firstLegal), await mk('C-1', { grade: 'observation', title: 'Osservazione di prova' })];
  // bozze: invisibili fuori dalla squadra, prima del rapporto
  const drafts: Record<string, number> = {};
  for (const [who, u] of Object.entries({ fserra: U.fserra, laura: U.laura, roberto: U.roberto, chiara: U.chiara })) drafts[who] = (await raw('GET', `/audit/findings/${F[0]}`, { user: u })).status;
  drafts.closedLegal = (await raw('POST', `/audit/engagements/${E}/findings`, { user: U.elena, json: { ...base, criterionKey: 'C-1', isLegalBreach: true } })).status;
  drafts.reportIssuedAt = (await raw('POST', `/audit/engagements/${E}/report`, { user: U.elena, json: { conclusions: 'Conclusioni della verifica di prova.', reportIssuedAt: '2026-01-01T00:00:00Z' } })).status;
  drafts.chiaraReport = (await raw('POST', `/audit/engagements/${E}/report`, { user: U.chiara, json: { conclusions: 'Conclusioni della verifica di prova.' } })).status;
  const rep = await raw('POST', `/audit/engagements/${E}/report`, { user: U.elena, json: { conclusions: 'Conclusioni della verifica di prova: vedi i rilievi.' } });
  expect(rep.status, show(rep)).toBe(200);
  return { E, F, drafts };
}

describe('[v23] Rilievi: bozze, SoD-AUD-3, accettazione del rischio, non pertinenza', () => {
  test('bozze solo alla squadra; campi del server rifiutati; rapporto solo da chi conduce', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const { drafts } = await (supFlow ??= supportFlow());
    expect(drafts).toEqual({ fserra: 404, laura: 404, roberto: 403, chiara: 200, closedLegal: 400, reportIssuedAt: 400, chiaraReport: 403 });
  });

  test('SoD-AUD-3: auditor e squadra non decidono; accettazione del rischio solo del CAIO, da domani a 12 mesi, mai su un obbligo di legge', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const { F } = await (supFlow ??= supportFlow());
    const act = { decision: 'action', dueDate: '2026-12-20', rationale: 'Correggo la procedura entro dicembre.' };
    const ra = (f: string, user: string, until: string, rationale = 'Accetto il rischio residuo per motivi di continuità operativa del servizio clienti.') => decide(f, user, { decision: 'risk_acceptance', until, rationale });
    expect({
      elena: (await decide(F[0], U.elena, act)).status,
      chiara: (await decide(F[0], U.chiara, act)).status,
      roberto: (await decide(F[0], U.roberto, act)).status,
      lauraRisk: (await ra(F[0], U.laura, '2026-12-01')).status,
      today: fld(await ra(F[0], U.fserra, '2026-11-30')),
      tooFar: fld(await ra(F[0], U.fserra, '2027-12-02')),
      short: fld(await ra(F[0], U.fserra, '2026-12-01', 'Va bene così.')),
      extra: fld(await decide(F[0], U.fserra, { decision: 'risk_acceptance', until: '2026-12-01', rationale: 'Accetto il rischio residuo per la continuità del servizio clienti.', isLegalBreach: false })),
      legal: st(await ra(F[1], U.fserra, '2027-06-30')),
    }).toEqual({ elena: 403, chiara: 403, roberto: 403, lauraRisk: 403, today: '400:until', tooFar: '400:until', short: '400:rationale', extra: '400:isLegalBreach', legal: '409:LEGAL_BREACH_NOT_ACCEPTABLE' });
    // rischio (CAIO) e azione (responsabile) nello stesso istante: una sola decisione
    const [a1, a2] = await Promise.all([ra(F[0], U.fserra, '2027-06-30'), decide(F[0], U.laura, act)]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);
    expect((await decide(F[0], U.laura, act)).status).toBe(409);
  });

  test('[T-188 riprova] non pertinenza: motivazione lunga, la valuta solo l’auditor che ha aperto il rilievo, non dalle attività; due esiti in parallelo → 200 + 409', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const { F } = await (supFlow ??= supportFlow());
    const f = F[2];
    expect(fld(await decide(f, U.laura, { decision: 'not_pertinent', rationale: 'Non pertinente.' }))).toBe('400:rationale');
    const np = await decide(f, U.laura, { decision: 'not_pertinent', rationale: 'Il criterio C-1 riguarda una procedura che per questo impiego non si applica: lo prova il registro.' });
    expect(np.status, show(np)).toBe(202);
    const pr = (user: string, accept: boolean) => raw('POST', `/audit/findings/${f}/pertinence`, { user, json: { accept, rationale: 'Valutazione della non pertinenza proposta.' } });
    expect({ laura: (await pr(U.laura, true)).status, fserra: (await pr(U.fserra, true)).status, chiara: (await pr(U.chiara, true)).status, decide: (await decide(f, U.laura, { decision: 'action', dueDate: '2026-12-20', rationale: 'Decido durante la valutazione.' })).status }).toEqual({
      laura: 403, fserra: 403, chiara: 403, decide: 409,
    });
    if (np.body?.taskId) expect(code(await complete(np.body.taskId))).toBe('COMPLETE_FROM_OBJECT');
    const [p1, p2] = await Promise.all([pr(U.elena, false), pr(U.elena, true)]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
  });

  test('[T-185 riprova] il CAIO responsabile dell’impiego non accetta il rischio del proprio rilievo (SoD-AUD-4); lo accetta il vertice', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(14));
    const { findings } = await drive(E, { replaceCriteria: [{ description: 'Le istruzioni d’uso sono pubblicate e aggiornate', expectedEvidence: 'Istruzioni d’uso' }], notMet: (v) => [v.criteria.find((c: any) => !c.legal).key], findings: [{}] });
    const fv = (await raw('GET', `/audit/findings/${findings[0]}`, { user: U.fserra })).body;
    expect(fv.isLegalBreach).toBe(false);
    const json = { decision: 'risk_acceptance', until: '2027-06-30', rationale: 'Accetto il rischio residuo: lo correggeremo con il prossimo rilascio.' };
    expect(st(await decide(findings[0], U.fserra, json))).toMatch(/^403/);
    expect((await raw('POST', `/actions/${findings[0]}/accept-risk`, { user: U.fserra, json: { rationale: json.rationale, until: json.until } })).status).not.toBe(200);
    const rb = await decide(findings[0], U.roberto, json);
    expect(rb.status, show(rb)).toBe(200);
  });
});

/* ==================================================================================================================== */
/** Azione dell'osservazione del seed (VER-2026-001, decide Marco) fino alla verifica «ricorrente» di Elena. */
let obsFlow: Promise<{ out: Record<string, string>; newId?: string } | null> | null = null;
async function observationFlow() {
  const F = A.findingObs;
  const f0 = (await raw('GET', `/audit/findings/${F}`, { user: U.marco })).body;
  if (f0?.status !== 'awaiting_decision') return null;
  const act = { decision: 'action', dueDate: '2026-12-20', rationale: 'Aggiorno il registro delle modifiche.' };
  const out: Record<string, string> = {
    ownerElena: fld(await decide(F, U.marco, { ...act, ownerId: U.elena })),
    ownerRoberto: fld(await decide(F, U.marco, { ...act, ownerId: U.roberto })),
    tooLate: fld(await decide(F, U.marco, { ...act, dueDate: '2027-07-01' })),
    verifierInBody: fld(await decide(F, U.marco, { ...act, verifierId: U.marco })),
  };
  const [b1, b2] = await Promise.all([decide(F, U.marco, act), decide(F, U.marco, { ...act, dueDate: '2026-12-31' })]);
  out.parallel = [b1.status, b2.status].sort().join(',');
  out.riskFromActions = st(await raw('POST', `/actions/${F}/accept-risk`, { user: U.fserra, json: { rationale: 'Accetto il rischio dal registro azioni.', until: '2026-12-20' } }));
  const fd = new FormData();
  fd.append('file', new Blob(['Registro aggiornato\n'], { type: 'text/plain' }), 'registro.txt');
  out.proof = String((await raw('POST', `/actions/${F}/proofs`, { user: U.marco, body: fd })).status);
  out.verifierMarco = fld(await raw('POST', `/actions/${F}/declare-done`, { user: U.marco, json: { rationale: 'Registro aggiornato con il cambio di marzo.', verifierId: U.marco } }));
  out.declare = String((await raw('POST', `/actions/${F}/declare-done`, { user: U.marco, json: { rationale: 'Registro aggiornato con il cambio di marzo.' } })).status);
  for (const [who, u] of Object.entries({ marco: U.marco, laura: U.laura, fserra: U.fserra })) out[`verify_${who}`] = String((await raw('POST', `/actions/${F}/verify`, { user: u, json: { outcome: 'effective', rationale: 'Verifico la chiusura del rilievo.' } })).status);
  const vr = await raw('POST', `/actions/${F}/verify`, { user: U.elena, json: { outcome: 'recurrent', rationale: 'Il problema si ripresenta: il registro non segue i cambi.' } });
  out.recurrent = String(vr.status);
  return { out, newId: vr.body?.newActionId as string | undefined };
}

describe('[v23] Azioni dei rilievi e ricorrenza', () => {
  test('azione: responsabile non auditor né board, scadenza entro il grado, decisione unica, rischio solo dal rilievo, verifica solo dell’auditor', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const r = await (obsFlow ??= observationFlow());
    if (!r) return skip('osservazione del seed non più in attesa di decisione');
    expect(r.out).toEqual({
      ownerElena: '400:ownerId', ownerRoberto: '400:ownerId', tooLate: '400:dueDate', verifierInBody: '400:verifierId', parallel: '200,409', riskFromActions: '409:DECIDE_FROM_FINDING',
      proof: '201', verifierMarco: '400:verifierId', declare: '200', verify_marco: '403', verify_laura: '403', verify_fserra: '403', recurrent: '200',
    });
  });

  test('[T-186 riprova] verifica «ricorrente»: il rilievo resta aperto, la stessa azione si riapre e senza una prova nuova non si dichiara conclusa', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const r = await (obsFlow ??= observationFlow());
    if (r?.out.recurrent !== '200') return skip('ricorrenza non arrivata');
    const f = (await raw('GET', `/audit/findings/${A.findingObs}`, { user: U.marco })).body;
    const n = (await raw('GET', `/actions/${r.newId ?? A.findingObs}`, { user: U.fserra })).body;
    const N = n.action ?? n;
    expect({ findingClosed: f.status === 'closed', action: ['open', 'in_progress'].includes(N.status) }).toEqual({ findingClosed: false, action: true });
    expect(code(await raw('POST', `/actions/${r.newId ?? A.findingObs}/declare-done`, { user: U.marco, json: { rationale: 'Registro aggiornato di nuovo, senza prova nuova.' } }))).toBe('PROOF_REQUIRED');
  });
});

/* ==================================================================================================================== */
describe('[v23] Documenti, quote e limiti', () => {
  test('caricamenti: tipi dal contenuto (EXE, HTML, SVG, vuoto → 415), nome ripulito, richieste di altre verifiche, chi non è in squadra; REQUEST_LIMIT a 50', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(13));
    await drive(E, { stopAt: 'fieldwork' });
    expect({
      exe: (await upload(U.elena, E, { content: 'MZ\x90\x00\x03\x00\x00\x00binario', name: 'rapporto.pdf', type: 'application/pdf' })).status,
      htmlTxt: (await upload(U.elena, E, { content: '<html><script>alert(1)</script></html>', name: 'nota.txt' })).status,
      html: (await upload(U.elena, E, { content: '<html><script>alert(1)</script></html>', name: 'nota.html', type: 'text/html' })).status,
      svg: (await upload(U.elena, E, { content: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', name: 'x.svg', type: 'image/svg+xml' })).status,
      empty: (await upload(U.elena, E, { content: '' })).status,
      paolo: (await upload(U.paolo, E)).status,
      marcoNoRequest: (await upload(U.marco, E)).status,
    }).toEqual({ exe: 415, htmlTxt: 415, html: 415, svg: 415, empty: 415, paolo: 403, marcoNoRequest: 403 });
    const t = await upload(U.elena, E, { content: 'contenuto di prova\n', name: '../../../etc/passwd.txt' });
    expect(t.status).toBe(201);
    expect((await eng(E)).documents.map((d: any) => d.filename)).toContain('passwd.txt');
    const req = (i: number) => raw('POST', `/audit/engagements/${E}/evidence-requests`, { user: U.elena, json: { title: `[SEC-TEST v23 limite] richiesta ${i}`, dueDate: '2026-12-15' } });
    const first = await req(0);
    expect(first.status, show(first)).toBe(201);
    expect(fld(await upload(U.marco, E, { requestId: A.doc1 }))).toBe('400:requestId');
    expect((await upload(U.marco, E, { requestId: first.body.requestId, title: 'Risposta alla richiesta' })).status).toBe(201);
    const res: number[] = [];
    for (let i = 1; i <= 51; i++) res.push((await req(i)).status);
    expect([res.filter((x) => x === 201).length, res[50], code(await req(52))]).toEqual([50, 409, 'REQUEST_LIMIT']);
  });

  test('[T-187 riprova] scritture della verifica serializzate: quota di 30 file rispettata in parallelo; comunicazione dei criteri in parallelo → 200 + 409', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const E = await newEng(sys(13));
    await drive(E, { stopAt: 'fieldwork', team: [U.davide] });
    let ok = 0;
    for (let i = 0; i < 26; i++) {
      const r = await upload(U.davide, E, { title: `[SEC-TEST v23 quota] ${i}`, content: `q ${i}\n` });
      if (r.status === 429) return skip('quota di Davide già consumata nelle ultime 24 ore');
      expect(r.status, show(r)).toBe(201);
      ok++;
    }
    const par = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => upload(U.davide, E, { title: `[SEC-TEST v23 quota] p${i}`, content: `p ${i}\n` })));
    const total = ok + par.filter((r) => r.status === 201).length;
    // comunicazione dei criteri: due richieste nello stesso istante su una verifica nuova
    const E2 = await newEng(sys(13));
    await drive(E2, { stopAt: 'criteria' });
    const [m1, m2] = await Promise.all([raw('POST', `/audit/engagements/${E2}/criteria/communicate`, { user: U.elena, json: {} }), raw('POST', `/audit/engagements/${E2}/criteria/communicate`, { user: U.elena, json: {} })]);
    // atteso: al più 30 file per persona in 24 ore e nessun 500 (la seconda richiesta → 409)
    expect({ files: total <= 30, communicate: [m1.status, m2.status].sort().join(',') }, JSON.stringify({ total, par: par.map(st) })).toEqual({ files: true, communicate: '200,409' });
  });
});

/* ==================================================================================================================== */
describe('[v23] Integrazione con la sorveglianza: effettività verificata', () => {
  test('[T-225 riprova] VER-2026-002 (sorveglianza di Selezione CV): con Franco origine di Davide (reinvito, come in v19) l’auditor emette comunque il rapporto; giudizio solo con il rapporto; «effettivo» arriva al punto DP-011-01; l’auditor non verifica la propria verifica anticipata', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const v0 = await eng(A.engCv);
    if (['closed', 'follow_up'].includes(v0.status)) return skip(`VER-2026-002 già chiusa: ${v0.status}`);
    // giro 21: la condizione che prima dipendeva dall'ordine dei file (v19 reinvita Davide) la crea il test stesso,
    // così l'esito è lo stesso in ogni ordine. Reinvito con il collegamento all'amministratore (nessuna e-mail).
    const admin = await adminSession();
    if (!admin) return skip('sessione dell’amministratore non disponibile');
    // Parte C: prima l'azzeramento del secondo fattore (stessa «origine», non conta nel tetto di 10 inviti l'ora che la
    // suite intera superava); se per Davide è una richiesta da confermare (202), la si annulla e si reinvita.
    const mr = await raw('POST', `/users/${U.davide}/mfa/reset`, { cookie: admin.cookie, csrf: admin.csrf, json: {} });
    if (mr.status === 202) {
      await raw('POST', `/role-proposals/${mr.body.proposal.id}/cancel`, { cookie: admin.cookie, csrf: admin.csrf, json: { rationale: '[SEC-TEST v23] si usa il reinvito.' } });
      const inv = await raw('POST', `/users/${U.davide}/invite`, { cookie: admin.cookie, csrf: admin.csrf, json: {} });
      expect(inv.status, show(inv)).toBeLessThan(300);
    } else expect(mr.status, show(mr)).toBeLessThan(300);
    expect([403, 409]).toContain((await raw('POST', `/audit/engagements/${A.engCv}/report`, { user: U.elena, json: { conclusions: 'Conclusioni anticipate senza lavoro sul campo.', effectivenessJudgement: 'effective' } })).status);
    const out = await drive(A.engCv, { judgement: 'effective', conclusions: 'Il controllo umano su Selezione CV è effettivo: decisioni proprie e tempi adeguati.' });
    // atteso: il server sceglie un verificatore ammesso (qui il vertice) invece di bloccare il rapporto dell'auditor
    expect(out.v?.blockedByT225 ?? false, 'rapporto bloccato: il CAIO nominato verificatore è legato per origine a una parte').toBe(false);
    const dp = (await raw('GET', `/decision-points/${DP1}`, { user: U.fserra })).body;
    expect(dp.effectiveness).toBeTruthy();
    expect(JSON.stringify(dp.effectiveness)).toMatch(/effective/);
    const early = (await eng(A.engCv, U.fserra)).originRef;
    if (early?.actionId) expect((await raw('POST', `/actions/${early.actionId}/verify`, { user: U.elena, json: { outcome: 'effective', rationale: 'Verifico il mio stesso lavoro.' } })).status).toBe(403);
    // giudizio su una verifica ordinaria → 400
    const E = await newEng(sys(14));
    await drive(E, { stopAt: 'reporting' });
    expect(fld(await raw('POST', `/audit/engagements/${E}/report`, { user: U.elena, json: { conclusions: 'Conclusioni della verifica di prova.', effectivenessJudgement: 'effective' } }))).toBe('400:effectivenessJudgement');
  });
});

/* ==================================================================================================================== */
describe('[v23] Sessione vera, CSRF e registri', () => {
  test('con la sessione vera di Laura: decisione, non pertinenza e caricamento senza token o con Origin estranea → 403 CSRF_INVALID', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.laura, password: DEMO_PASSWORD } });
    if (l.body?.status !== 'mfa_required') return skip(`Laura non accede: ${l.status}`);
    const v = await raw('POST', '/auth/mfa/verify', { json: { challengeId: l.body.challengeId, code: (await freshCode(LAURA_TOTP)).code } });
    const c = sessionCookieOf(v);
    if (!c) return skip(`secondo fattore di Laura non accettato: ${v.status}`);
    const s = await sessionOf(c);
    const form = () => { const f = new FormData(); f.append('title', '[SEC-TEST v23] csrf'); f.append('file', new Blob(['x\n'], { type: 'text/plain' }), 'a.txt'); return f; };
    expect(code(await raw('POST', `/audit/findings/${A.findingObs}/decision`, { cookie: s.cookie, json: { decision: 'action', dueDate: '2026-12-20', rationale: 'Decisione senza token.' } }))).toBe('CSRF_INVALID');
    expect(code(await raw('POST', `/audit/engagements/${A.engAnalisi}/documents`, { cookie: s.cookie, body: form() }))).toBe('CSRF_INVALID');
    expect(code(await raw('PUT', `/audit/plans/${A.plan2027}/resources`, { cookie: s.cookie, csrf: s.csrf, json: { internalDays: 1, externalDays: 1 }, headers: { origin: 'https://evil.example' } }))).toBe('CSRF_INVALID');
    expect(code(await raw('PATCH', '/modules/assurance', { cookie: s.cookie, json: { active: false, rationale: 'Spengo senza token.' } }))).toBe('CSRF_INVALID');
    // con il token la richiesta arriva alle regole del presidio (Laura non conduce verifiche)
    expect((await raw('PUT', `/audit/plans/${A.plan2027}/resources`, { cookie: s.cookie, csrf: s.csrf, json: { internalDays: 1, externalDays: 1 } })).status).toBe(403);
  });

  test('registri: nessuna voce del presidio per HR, procurement e responsabili di altri impieghi; bozze dei rilievi fuori dal registro dell’impiego', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const auditRe = /^audit\.|^audit_plan\.|^finding\./;
    expect((await raw('GET', '/audit-trail', { user: U.davide })).status).toBe(403);
    expect((await raw('GET', '/audit-trail', { user: U.chiara })).status).toBe(403);
    for (const [who, u] of Object.entries({ procurement: U.chiara, sara: U.sara, hr: U.davide })) {
      for (const s of [11, 13]) {
        const r = await raw('GET', `/systems/${sys(s)}/audit-trail?limit=100`, { user: u });
        if (r.status !== 200) continue;
        const au = list(r).filter((e) => auditRe.test(e.action ?? '') || ['audit_engagement', 'audit_plan', 'audit_finding'].includes(e.entityType));
        // ammesse solo le voci delle verifiche dove la persona è in squadra (le legge anche dalla verifica)
        const leaked: string[] = [];
        for (const id of new Set(au.map((e) => e.entityId as string))) if ((await raw('GET', `/audit/engagements/${id}`, { user: u })).status !== 200) leaked.push(id);
        expect(leaked, `${who} sistema ${s}`).toEqual([]);
      }
    }
    await (supFlow ??= supportFlow()); // rilievi in bozza su Supporto Clienti (ora emessi; la storia delle bozze resta)
    for (const u of [U.fserra, U.laura]) {
      const r = await raw('GET', `/systems/${sys(12)}/audit-trail?limit=100`, { user: u });
      if (r.status === 200) expect(list(r).filter((e) => /finding_drafted|finding_withdrawn/.test(e.action ?? '')).length).toBe(0);
    }
  });
});
