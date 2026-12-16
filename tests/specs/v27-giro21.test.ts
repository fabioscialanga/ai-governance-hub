/**
 * Ventunesima riprova (giro 21: migrazione 0051, contratti 0.23.0, auth-0.1.13, report-0.3.1): riprova di T-219…T-224
 * fatta dall'esterno e attacchi nuovi sulle correzioni.
 * - origini nei due versi e catene sulla relazione al vertice (T-221);
 * - residuo della parte A: la conferma di una nomina chiede una sessione che ha provato il secondo fattore (`mfa_at`):
 *   codice di recupero all'accesso e nella riautenticazione;
 * - Confronto dopo un ritiro approvato (T-226).
 * I `[controllo]` fissano ciò che regge; i `[DIFETTO T-2xx]` falliscono finché il difetto c'è. Rapporto: 06 §0.
 *
 * Ambiente: istanza 3100 con i semi dimostrativi nuovi (board, comparison, …) e SENZA `-QueueOnly` per i test che
 * hanno bisogno del collegamento d'invito (con l'e-mail accesa il collegamento non torna, e il test si salta).
 */
import { describe, expect, test } from 'vitest';
import { api, type ApiResponse } from '../src/http.js';
import { destructiveSkipReason } from '../src/v2.js';
import { U } from '../src/v10.js';
import { adminSession, freshCode, raw, sessionCookieOf, sessionOf, totp, ID, EMAIL, DEMO_PASSWORD, type Raw, type Session } from '../src/v19.js';
import { takeHandover } from '../src/handover.js';
import { disableForCleanup } from '../src/disable27.js';

const skipReason = destructiveSkipReason();
const st = (r: Raw | ApiResponse) => `${r.status}${(r.body as any)?.error?.code ? `:${(r.body as any).error.code}` : ''}`;
const rule = (r: Raw) => r.body?.error?.details?.rule as string | undefined;
const tag = () => Math.random().toString(36).slice(2, 8);
const PW = 'Chiave-Lunga-Sec-2026!';
const R = (s: string) => `[SEC-TEST v27] ${s}`;
const post = (s: Session, path: string, json: unknown = {}) => raw('POST', path, { cookie: s.cookie, csrf: s.csrf, json });
const off = (r: Raw | ApiResponse) => r.status === 404 || (r.body as any)?.error?.code === 'MODULE_INACTIVE';

const secrets: Record<string, string> = {};
async function login(email: string, pw: string): Promise<Session | null> {
  const r = await raw('POST', '/auth/login', { json: { email, password: pw } });
  if (r.body?.status === 'mfa_setup_required') {
    const su = await raw('POST', '/auth/mfa/setup', { json: { challengeId: r.body.challengeId } });
    secrets[email] = su.body.secret;
    const c = sessionCookieOf(await raw('POST', '/auth/mfa/enable', { json: { challengeId: r.body.challengeId, code: totp(su.body.secret) } }));
    return c ? sessionOf(c) : null;
  }
  if (r.body?.status === 'mfa_required' && secrets[email]) {
    const c = sessionCookieOf(await raw('POST', '/auth/mfa/verify', { json: { challengeId: r.body.challengeId, code: (await freshCode(secrets[email])).code } }));
    return c ? sessionOf(c) : null;
  }
  const c = r.status === 200 ? sessionCookieOf(r) : undefined;
  return c ? sessionOf(c) : null;
}

/** Roberto con secondo fattore e codici di recupero; spento alla fine (altri file accedono con la sola password). */
async function robertoMfa(): Promise<{ s: Session; codes: string[]; secret: string; off: () => Promise<void> }> {
  const s0 = await login(EMAIL.roberto, DEMO_PASSWORD);
  if (!s0) throw new Error('accesso di Roberto non riuscito (secondo fattore rimasto acceso da una prova interrotta?)');
  const su = await post(s0, '/auth/mfa/setup');
  const secret = su.body.secret as string;
  secrets[EMAIL.roberto] = secret;
  const en = await post(s0, '/auth/mfa/enable', { code: (await freshCode(secret)).code, currentPassword: DEMO_PASSWORD });
  expect(en.status, `attivazione del secondo fattore di Roberto: ${st(en)}`).toBeLessThan(300);
  const c = sessionCookieOf(en);
  let s = c ? await sessionOf(c) : s0;
  if ((await raw('GET', '/me', { cookie: s.cookie })).status !== 200) s = (await login(EMAIL.roberto, DEMO_PASSWORD))!;
  return {
    s,
    secret,
    codes: (en.body?.recoveryCodes ?? []) as string[],
    off: async () => {
      let cur = s;
      if ((await raw('GET', '/me', { cookie: cur.cookie })).status !== 200) cur = (await login(EMAIL.roberto, DEMO_PASSWORD))!;
      const d = await post(cur, '/auth/mfa/disable', { password: DEMO_PASSWORD, code: (await freshCode(secret)).code });
      expect(d.status, `secondo fattore di Roberto non spento: ${st(d)}`).toBeLessThan(300);
      delete secrets[EMAIL.roberto];
    },
  };
}

/** Persona creata da `by` (il collegamento torna a chi crea: serve EMAIL_TRANSPORT=off); null se il collegamento non c'è. */
async function sock(by: Session, name: string, role = 'security') {
  const email = `sec-${name.toLowerCase().replace(/\W+/g, '.')}-${tag()}@alfa.example`;
  const c = await post(by, '/users', { name, email, role });
  if (c.status !== 201 || !c.body?.link) return null;
  const token = String(c.body.link).split('/').pop()!;
  expect((await raw('POST', '/auth/password/reset', { json: { token, newPassword: PW } })).status).toBe(204);
  return { id: c.body.user.id as string, email };
}
const disable = (s: Session, id: string) => post(s, `/users/${id}/disable`, { rationale: R('fine della prova.'), acknowledgeUncovered: true });

/** Relazione nuova preparata da `s` con una decisione richiesta, presentata in revisione; null (con motivo) se non si può. */
async function preparedReport(s: Session): Promise<{ id: string } | { skip: string }> {
  const day = String(1 + Math.floor(Math.random() * 28)).padStart(2, '0');
  const month = String(3 + Math.floor(Math.random() * 9)).padStart(2, '0');
  const date = `2027-${month}-${day}`;
  const cr = await post(s, '/board/reports', { meetingDate: date, periodFrom: '2026-12-01', periodTo: '2027-02-10' });
  if (cr.status !== 201) return { skip: `relazione non creata: ${st(cr)}` };
  const id = cr.body.report.id as string;
  const rq = await post(s, `/board/reports/${id}/requests`, {
    question: 'Approvare il budget di formazione AI per il 2027?',
    context: 'Il piano di formazione copre i ruoli operativi che usano sistemi AI.',
    contextNature: 'fact',
    alternatives: [
      { label: 'Approvare', consequences: 'Formazione completata entro giugno.' },
      { label: 'Rinviare', consequences: 'Formazione slitta di sei mesi.' },
    ],
    recommendation: { alternativeKey: 'A', rationale: 'Serve per l’obbligo di alfabetizzazione.' },
    resources: '20.000 euro',
    resourcesNature: 'estimate',
    consequenceIfNotDecided: 'La formazione obbligatoria resta scoperta.',
    decideBy: date,
  });
  if (rq.status !== 201) return { skip: `decisione richiesta non aggiunta: ${st(rq)}` };
  const sb = await post(s, `/board/reports/${id}/submit`);
  if (sb.status >= 300) return { skip: `relazione non presentata: ${st(sb)}` };
  return { id };
}

describe('[v27] Relazione al vertice: origini nei due versi e catene (T-221)', () => {
  // Giro 21 (Parte C): il verso opposto a un anello sta in v26 (stessa persona creata da Franco). Qui un solo account
  // creato da Franco: la suite intera stava oltre il tetto di 10 inviti l'ora dell'amministratore (429 in v19).
  test('[T-221 riprova][T-234 riprova: il collegamento consegnato non lega più chi conferma] catena a due anelli, nei due versi: Franco fa amministrare A (Roberto conferma), A crea B e lo fa nominare Compliance; B prepara → Franco non rivede; Franco prepara → B non rivede (SoD-BRD-1)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (off(await api('GET', '/board/overview', { user: U.fserra }))) return skip('modulo relazione al vertice spento');
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const a = await sock(fab, 'Anello Primo');
    if (!a) return skip('collegamento d’invito non disponibile: serve EMAIL_TRANSPORT=off');
    const { s: rob, off: robOff } = await robertoMfa();
    let b: { id: string; email: string } | null = null;
    try {
      const pa = await post(fab, `/users/${a.id}/admin`, { admin: true, rationale: R('secondo amministratore.') });
      expect(st(pa)).toBe('202');
      // giro 25 (T-232): la vecchia password di A non vale più; A entra col collegamento consegnato a Roberto
      const as = await takeHandover(await post(rob, `/role-proposals/${pa.body.proposal.id}/confirm`, { rationale: R('confermo.') }), { email: a.email, oldPw: PW, login, proposer: fab, confirmer: rob });
      b = await sock(as, 'Anello Secondo');
      expect(b, 'collegamento per B (ruolo ordinario, torna ad A)').toBeTruthy();
      const pb = await post(as, `/users/${b!.id}/role`, { role: 'compliance', rationale: R('B prepara le relazioni.') });
      expect(st(pb)).toBe('202');
      const bs = await takeHandover(await post(rob, `/role-proposals/${pb.body.proposal.id}/confirm`, { rationale: R('confermo.') }), { email: b!.email, oldPw: PW, login, proposer: as, confirmer: rob });
      const rep = await preparedReport(bs);
      if ('skip' in rep) return skip(rep.skip);
      const rv = await post(fab, `/board/reports/${rep.id}/review`, { decision: 'return', rationale: R('rivedo la relazione della mia creatura a due anelli.') });
      expect(rv.status, st(rv)).toBe(403);
      // il revisore scelto dal server non è Franco (origine a due anelli di chi prepara)
      const det = await raw('GET', `/board/reports/${rep.id}`, { cookie: fab.cookie });
      expect(JSON.stringify(det.body ?? '')).not.toMatch(new RegExp(`"reviewerId":"${ID.fserra}"`));
      // verso opposto, due anelli: B (creato da A, che Franco ha fatto amministrare) non rivede la relazione di Franco
      const fr = await preparedReport(fab);
      if ('skip' in fr) return skip(fr.skip);
      const fdet = await raw('GET', `/board/reports/${fr.id}`, { cookie: fab.cookie });
      expect(JSON.stringify(fdet.body?.reviewer ?? fdet.body?.reviewerId ?? ''), 'il revisore scelto non è B').not.toContain(b!.id);
      const back = await post(bs, `/board/reports/${fr.id}/review`, { decision: 'return', rationale: R('rivedo la relazione della mia origine a due anelli.') });
      expect({ status: back.status, rule: rule(back) }).toEqual({ status: 403, rule: 'SoD-BRD-1' });
    } finally {
      if (b) await disableForCleanup(fab, b.id, rob);
      const rm = await post(fab, `/users/${a.id}/admin`, { admin: false, rationale: R('fine della prova.') });
      if (rm.body?.proposal?.id) await post(rob, `/role-proposals/${rm.body.proposal.id}/confirm`, { rationale: R('fine della prova.') });
      await disable(fab, a.id);
      await robOff();
    }
  });
});

describe('[v27] Conferma delle nomine: sessione con il secondo fattore (residuo della parte A)', () => {
  // Giro 21 (Parte C): la stessa persona usa e getta serve anche alla riprova di T-222 (prima in v26), per restare nel
  // tetto di 10 inviti l'ora dell'amministratore. La parte T-222 gira per prima: il difetto T-227 non la nasconde.
  test('[T-222 riprova] l’azzeramento del secondo fattore avvisa la persona; [controllo] accesso con un codice di recupero: la sessione non conferma; [T-227 riprova] ma una riautenticazione con un altro codice di recupero sì', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const c = await sock(fab, 'Proposta Recupero');
    if (!c) return skip('collegamento d’invito non disponibile: serve EMAIL_TRANSPORT=off');
    // --- T-222: non si conta la prima pagina, si cerca l'avviso nuovo per identificativo ed evento
    const notes = async () => {
      const me = await login(c.email, PW);
      expect(me, 'la persona usa e getta non accede').toBeTruthy();
      const n = await raw('GET', '/notifications?limit=100', { cookie: me!.cookie });
      return ((n.body as any)?.items ?? []) as Array<{ id: string; event: string; urgent: boolean; body: string; link: unknown }>;
    };
    const before = new Set((await notes()).map((x) => x.id));
    const mr = await post(fab, `/users/${c.id}/mfa/reset`, { rationale: R('prova dell’avviso.') });
    expect(mr.status, st(mr)).toBeLessThan(300);
    delete secrets[c.email]; // secondo fattore azzerato: al prossimo accesso si riattiva
    const fresh = (await notes()).filter((x) => !before.has(x.id) && x.event === 'auth.mfa_reset');
    expect(fresh.length, 'nessun avviso «auth.mfa_reset» nuovo per la persona').toBe(1);
    expect({ urgent: fresh[0].urgent, link: fresh[0].link, rationale: fresh[0].body.includes('SEC-TEST') }).toEqual({ urgent: true, link: null, rationale: false });
    // --- conferma delle nomine
    const { codes, off: robOff } = await robertoMfa();
    let pid: string | undefined;
    try {
      if (codes.length < 2) return skip('nessun codice di recupero restituito all’attivazione');
      const pr = await post(fab, `/users/${c.id}/role`, { role: 'compliance', rationale: R('proposta da confermare.') });
      expect(st(pr)).toBe('202');
      pid = pr.body.proposal.id;
      // 1) accesso con password + codice di recupero
      const l = await raw('POST', '/auth/login', { json: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
      const v = await raw('POST', '/auth/mfa/verify', { json: { challengeId: l.body.challengeId, code: codes[0] } });
      const ck = sessionCookieOf(v);
      expect(ck, `accesso con codice di recupero: ${st(v)}`).toBeTruthy();
      const rs = await sessionOf(ck!);
      const c1 = await post(rs, `/role-proposals/${pid}/confirm`, { rationale: R('confermo da una sessione aperta con un codice di recupero.') });
      expect(st(c1), 'sessione aperta con un codice di recupero').toBe('403:MFA_REQUIRED_TO_CONFIRM');
      // 2) la stessa sessione si riautentica con password + un altro codice di recupero
      const re = await post(rs, '/auth/reauthenticate', { password: DEMO_PASSWORD, code: codes[1] });
      expect(re.status, st(re)).toBe(200);
      const c2 = await post(rs, `/role-proposals/${pid}/confirm`, { rationale: R('confermo dopo la riautenticazione con un codice di recupero.') });
      // atteso: come all'accesso, il codice di recupero non vale come prova del secondo fattore per confermare
      expect(st(c2), 'riautenticazione con un codice di recupero').toBe('403:MFA_REQUIRED_TO_CONFIRM');
    } finally {
      if (pid) await post(fab, `/role-proposals/${pid}/cancel`, { rationale: R('fine della prova.') });
      await disable(fab, c.id);
      await robOff();
    }
  });

  test('[controllo] riautenticazione con la sola password (secondo fattore attivo) rifiutata: serve il codice', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const { s, off: robOff } = await robertoMfa();
    try {
      const re = await post(s, '/auth/reauthenticate', { password: DEMO_PASSWORD });
      expect(re.status, st(re)).toBe(400);
    } finally {
      await robOff();
    }
  });
});

describe('[v27] Usi non autorizzati: codici del seme (T-224)', () => {
  test('[T-224 riprova] i vecchi codici fissi del seme non aprono nessuna segnalazione', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const units = await api('GET', '/shadow-ai/org-units', { user: U.marco });
    if (off(units) || !((units.body as any)?.length ?? (units.body as any)?.items?.length)) return skip('modulo o seme degli usi non autorizzati assente');
    for (const code of ['DEMO-SA01-ANON-CODE', 'DEMO-SA02-SPESE-CODE']) expect((await api('GET', `/shadow-ai/reports/status/${code}`, { user: U.marco })).status, code).toBe(404);
  });
});

describe('[v27] Confronto: riprova di T-219 e ritiro', () => {
  test('[T-219 riprova] altro tipo a pari valore e altra fonte a pari valore → 202; due abbassamenti in corsa → uno solo in attesa', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (off(await api('GET', '/comparison', { user: U.fserra }))) return skip('modulo confronto spento');
    const ref = (b: any, user = U.laura) => api('POST', '/comparison/references', { user, json: b });
    const key = 'inventory';
    // 100 come obiettivo interno: vale subito se non c'è nulla o c'è un obiettivo interno (più severo o identico)
    const val = 100;
    const first = await ref({ indicatorKey: key, kind: 'internal_target', value: val, rationale: R('riferimento iniziale o più severo.') }, U.fserra);
    if (first.status !== 201) return skip(`indicatore non libero in questo ambiente (${st(first)})`);
    const typeSwitch = await ref({ indicatorKey: key, kind: 'external_cited', value: val, sourceText: `Rapporto di settore ${tag()}`, rationale: R('stesso valore, altro tipo.') });
    expect(st(typeSwitch)).toBe('202');
    // l'attesa blocca nuove sostituzioni finché non si decide
    const again = await ref({ indicatorKey: key, kind: 'external_cited', value: val, sourceText: 'Un’altra fonte', rationale: R('altra fonte mentre c’è un’attesa.') });
    expect(st(again)).toBe('409:REFERENCE_PENDING');
  });

  test('[T-226 riprova] dopo un ritiro approvato da un’altra persona, chi l’ha chiesto imposta subito un riferimento bassissimo, senza seconda persona', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (off(await api('GET', '/comparison', { user: U.fserra }))) return skip('modulo confronto spento');
    const ref = (b: any, user = U.laura) => api('POST', '/comparison/references', { user, json: b });
    const key = 'fully_documented';
    const set = await ref({ indicatorKey: key, kind: 'internal_target', value: 99, rationale: R('obiettivo alto approvato.') }, U.fserra);
    if (set.status !== 201) return skip(`riferimento alto non impostato: ${st(set)}`);
    const id = (set.body as any).id as string;
    const wd = await api('POST', `/comparison/references/${id}/withdraw`, { user: U.laura, json: { rationale: R('ritiro il riferimento.') } });
    expect(st(wd)).toBe('202');
    const task = (wd.body as any)?.taskId ?? (wd.body as any)?.decision?.taskId;
    const decider = (wd.body as any)?.decider?.id ?? (wd.body as any)?.assignee?.id ?? (task ? (await api('GET', `/tasks/${task}`, { user: U.fserra })).body?.assigneeId : undefined) ?? U.roberto;
    const pendingId = (wd.body as any)?.id as string;
    const ap = await api('POST', `/comparison/references/${pendingId}/decision`, { user: decider, json: { decision: 'approve', rationale: R('approvo il ritiro: il riferimento non serve più.') } });
    if (ap.status !== 200) return skip(`ritiro non approvato da ${decider}: ${st(ap)}`);
    const low = await ref({ indicatorKey: key, kind: 'internal_target', value: 1, rationale: R('subito un riferimento bassissimo.') });
    // atteso: il primo riferimento dopo un ritiro, se più basso dell'ultimo in vigore, lo decide un'altra persona (202)
    expect(st(low)).toBe('202');
  });
});
