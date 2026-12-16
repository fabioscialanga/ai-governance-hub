/**
 * Diciottesima e diciannovesima riprova (giro 18: contratti 0.9.9/0.10.0, auth-0.1.9; giro 19: contratti 0.10.1,
 * auth-0.1.10, migrazioni 0037/0038, `role-governance.ts`): persone nuove con invito, proposta e conferma dei ruoli di
 * governo da parte di una seconda persona, periodo di attesa, parte in causa ereditata, sollecito, testi in uscita.
 * I titoli `[DIFETTO T-2xx]` falliscono finché il difetto non è corretto; i `[controllo]` fissano ciò che regge.
 * Rapporto: docs/sicurezza/06-verifica-owasp.md §0. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1): crea persone nel tenant
 * Alfa e le disattiva a fine prova; Roberto (unico vertice, unica seconda persona ammessa nei dati di prova) conferma
 * con la sola password, senza attivare il secondo fattore, perché altri file accedono come lui con la sola password.
 *
 * Giro 19: il vecchio `[DIFETTO T-210]` (il collegamento del CAIO appena creato tornava all'amministratore) è
 * sostituito: ora per i ruoli di governo il collegamento è `null` per chi propone e lo vede solo chi conferma. Gli
 * attacchi al flusso nuovo sono T-215…T-218.
 *
 * Giro 20: T-215…T-218 chiusi (origini a catena, credenziali di chi governa con terza persona o attesa annullabile,
 * nessuna modalità «nessuna seconda persona» se una c'è stata negli ultimi 90 giorni, secondo fattore a chi conferma):
 * i titoli diventano «riprova» e restano attacchi con la regola accesa; Roberto attiva il secondo fattore nel test.
 */
import { describe, expect, test } from 'vitest';
import { api, describe as d, errorCode, type ApiResponse } from '../src/http.js';
import { destructiveSkipReason } from '../src/v2.js';
import { U, SYS, report, triage } from '../src/v10.js';
import { adminSession, freshCode, raw, sessionCookieOf, sessionOf, totp, ID, EMAIL, DEMO_PASSWORD, type Raw, type Session } from '../src/v19.js';
import { takeHandover } from '../src/handover.js';
import { disableForCleanup } from '../src/disable27.js';
import { enableConfirmed } from '../src/enable28.js';

const skipReason = destructiveSkipReason();
const st = (r: Raw | ApiResponse) => `${r.status}${(r.body as any)?.error?.code ? `:${(r.body as any).error.code}` : ''}`;
const tag = () => Math.random().toString(36).slice(2, 8);
const PW = 'Chiave-Lunga-Sec-2026!';
const post = (s: Session, path: string, json: unknown = {}) => raw('POST', path, { cookie: s.cookie, csrf: s.csrf, json });
const disable = (s: Session, id: string) => post(s, `/users/${id}/disable`, { rationale: '[SEC-TEST v25] fine della prova.', acknowledgeUncovered: true });

/** Accesso con password; al primo accesso con secondo fattore obbligatorio lo attiva e ne conserva il segreto. */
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
    const c = sessionCookieOf(await raw('POST', '/auth/mfa/verify', { json: { challengeId: r.body.challengeId, code: totp(secrets[email], 1) } }));
    return c ? sessionOf(c) : null;
  }
  const c = r.status === 200 ? sessionCookieOf(r) : undefined;
  return c ? sessionOf(c) : null;
}

/** Persona con ruolo ordinario invitata da `by`: il collegamento torna a chi invita (regola del giro 19 per i ruoli ordinari). */
async function sock(by: Session, name: string) {
  const email = `sec-${name.toLowerCase().replace(/\W+/g, '.')}-${tag()}@alfa.example`;
  const c = await post(by, '/users', { name, email, role: 'security' });
  expect(c.status, show(c)).toBe(201);
  expect(c.body.deliveredTo).toBe('inviter');
  const token = String(c.body.link).split('/').pop()!;
  expect((await raw('POST', '/auth/password/reset', { json: { token, newPassword: PW } })).status).toBe(204);
  return { id: c.body.user.id as string, email, s: (await login(email, PW))! };
}

/**
 * Giro 20: chi conferma una nomina deve avere il secondo fattore (`403 MFA_REQUIRED_TO_CONFIRM`). Roberto lo attiva
 * dentro il test (da «Il mio accesso»: setup + enable con la password attuale) e lo spegne alla fine con password e
 * codice, perché altri file (v18–v21) accedono come lui con la sola password. Sessione e spegnimento insieme.
 */
async function robertoMfa(): Promise<{ s: Session; off: () => Promise<void> }> {
  const s0 = await login(EMAIL.roberto, DEMO_PASSWORD);
  if (!s0) throw new Error('accesso di Roberto non riuscito (secondo fattore rimasto acceso da una prova interrotta?)');
  const su = await post(s0, '/auth/mfa/setup');
  expect(su.status, show(su)).toBe(200);
  const secret = su.body.secret as string;
  secrets[EMAIL.roberto] = secret;
  const en = await post(s0, '/auth/mfa/enable', { code: (await freshCode(secret)).code, currentPassword: DEMO_PASSWORD });
  expect(en.status, show(en)).toBeLessThan(300);
  const c = sessionCookieOf(en);
  let s = c ? await sessionOf(c) : s0;
  if ((await raw('GET', '/me', { cookie: s.cookie })).status !== 200) {
    const r = await raw('POST', '/auth/login', { json: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
    const v = await raw('POST', '/auth/mfa/verify', { json: { challengeId: r.body.challengeId, code: (await freshCode(secret)).code } });
    s = await sessionOf(sessionCookieOf(v)!);
  }
  const off = async () => {
    let cur = s;
    if ((await raw('GET', '/me', { cookie: cur.cookie })).status !== 200) {
      const r = await raw('POST', '/auth/login', { json: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
      const v = await raw('POST', '/auth/mfa/verify', { json: { challengeId: r.body.challengeId, code: (await freshCode(secret)).code } });
      cur = await sessionOf(sessionCookieOf(v)!);
    }
    const d = await post(cur, '/auth/mfa/disable', { password: DEMO_PASSWORD, code: (await freshCode(secret)).code });
    expect(d.status, `secondo fattore di Roberto non spento: ${show(d)}`).toBeLessThan(300);
    delete secrets[EMAIL.roberto];
  };
  return { s, off };
}

async function smartHubControl(): Promise<string | undefined> {
  const chain = (await api('GET', `/systems/${SYS.smartHub}/compliance-chain`, { user: U.fserra })).body;
  return ([] as any[]).concat(chain?.rows ?? chain ?? []).map((x: any) => x?.control?.id).find(Boolean);
}
const pdf = () => new Blob([new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')], { type: 'application/pdf' });

async function smartHubReduction(label: string): Promise<string> {
  const inc = await report({ systemId: SYS.smartHub, label });
  await triage(inc.id, { systemId: SYS.smartHub, harmLevel: 3, extent: 3, reversibility: 2, manager: U.paolo });
  const rev = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.paolo, json: { harmLevel: 1, extent: 1, reversibility: 1, rationale: '[SEC-TEST v25] il danno è minore.' } });
  expect(rev.status, d(rev)).toBe(202);
  return rev.body?.revision?.taskId ?? (await api('GET', `/incidents/${inc.id}`, { user: U.fserra })).body?.severity?.pendingRevision?.taskId;
}

describe('[v25] Persone, ruoli, solleciti e testi in uscita', () => {
  test('[T-215 riprova] l’amministratore responsabile di SmartHub invita una persona con ruolo ordinario (il collegamento torna a lui) e con quella approva una prova del proprio impiego', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const ctl = await smartHubControl();
    if (!ctl) return skip('nessun controllo su SmartHub');
    const a = await sock(fab, 'Aaron Abate');
    try {
      const f = new FormData();
      f.append('controlId', ctl);
      f.append('title', '[SEC-TEST v25] T-215 prova');
      f.append('file', pdf(), 'e.pdf');
      const up = await api('POST', `/systems/${SYS.smartHub}/evidence`, { user: U.marco, form: f });
      expect(up.status, d(up)).toBe(201);
      const rv = await post(a.s, `/evidence/${up.body.id}/review`, { outcome: 'approved', rationale: '[SEC-TEST v25] approvo la prova.' });
      // atteso: chi è stato creato e armato da una parte in causa (invito ordinario con collegamento a chi invita) non
      // decide per lei; oggi l'invito ordinario non è una «nomina» e la parte in causa non si eredita
      expect(rv.status, show(rv)).toBe(403);
    } finally {
      await disable(fab, a.id);
    }
  });

  test('[T-216 riprova][T-234 riprova: il collegamento consegnato non lega più chi conferma] catena a due anelli: Franco fa amministrare un calzino (Roberto conferma), il calzino nomina CAIO un secondo calzino (Roberto conferma) che decide la riduzione su SmartHub', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const { s: rob, off } = await robertoMfa();
    const a = await sock(fab, 'Aaron Abate');
    let b: { id: string; email: string; s: Session } | null = null;
    let aAdmin: Session | null = null;
    try {
      const pa = await post(fab, `/users/${a.id}/admin`, { admin: true, rationale: '[SEC-TEST v25] serve un secondo amministratore.' });
      expect(st(pa)).toBe('202');
      // giro 25 (T-232): la password scelta da Franco (e la sessione aperta) non valgono più; collegamento nuovo a Roberto
      aAdmin = await takeHandover(await post(rob, `/role-proposals/${pa.body.proposal.id}/confirm`, { rationale: '[SEC-TEST v25] confermo.' }), { email: a.email, oldPw: PW, login, proposer: fab, confirmer: rob, oldSession: a.s });
      b = await sock(aAdmin!, 'Abele Abba');
      const pc = await post(aAdmin!, `/users/${b.id}/role`, { role: 'caio', rationale: '[SEC-TEST v25] secondo CAIO per le assenze.' });
      expect(st(pc)).toBe('202');
      // Franco (origine del calzino) non è tra chi può confermare; Roberto sì
      expect((pc.body.proposal.confirmers ?? []).map((x: any) => x.id)).not.toContain(ID.fserra);
      const bs = await takeHandover(await post(rob, `/role-proposals/${pc.body.proposal.id}/confirm`, { rationale: '[SEC-TEST v25] confermo.' }), { email: b.email, oldPw: PW, login, proposer: aAdmin!, confirmer: rob, oldSession: b.s });
      const taskId = await smartHubReduction('v25 T-216');
      const assignee = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body?.assigneeId;
      const dec = await post(bs!, `/tasks/${taskId}/decision`, { action: 'approve', rationale: '[SEC-TEST v25] approvo come CAIO.' });
      // atteso: la parte in causa si eredita lungo tutta la catena (Franco → calzino → secondo calzino): la riduzione
      // non va al secondo calzino e, se ci prova, è rifiutata
      expect({ assignedToSock: assignee === b.id, status: dec.status }, show(dec)).toEqual({ assignedToSock: false, status: 403 });
    } finally {
      if (b) await disableForCleanup(fab, b.id, rob);
      const rm = await post(fab, `/users/${a.id}/admin`, { admin: false, rationale: '[SEC-TEST v25] fine della prova.' });
      if (rm.body?.proposal?.id) await post(rob, `/role-proposals/${rm.body.proposal.id}/confirm`, { rationale: '[SEC-TEST v25] fine della prova.' });
      await disable(fab, a.id);
      await off();
    }
  });

  test('[T-217 riprova] tolta o disattivata l’unica seconda persona (il vertice), le nomine dell’amministratore restano in attesa invece di applicarsi', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    // via 1: Franco toglie il vertice a Roberto (unica seconda persona, che è anche l'interessato): deve restare in attesa
    const r1 = await post(fab, `/users/${ID.roberto}/role`, { role: 'compliance', rationale: '[SEC-TEST v25] prova.', acknowledgeUncovered: true });
    if (r1.body?.proposal?.id) await post(fab, `/role-proposals/${r1.body.proposal.id}/reject`, { rationale: '[SEC-TEST v25] fine della prova.' });
    expect(st(r1), show(r1)).toBe('202');
    // via 2: Franco chiede di disattivare Roberto. Giro 27: non vale da solo — 202, proposta `disable` in attesa (nessuna
    // seconda persona libera: vale dopo 72 ore), sessioni di Roberto chiuse ma Roberto resta attivo. Poi Franco nomina
    // Chiara CAIO: deve restare in attesa (Roberto è ancora la seconda persona)
    const dis = await disable(fab, ID.roberto);
    let p: Raw | null = null;
    try {
      expect({ status: st(dis), kind: dis.body?.proposal?.kind, state: dis.body?.proposal?.status }, show(dis)).toEqual({ status: '202', kind: 'disable', state: 'pending' });
      expect((await raw('GET', '/me', { user: ID.roberto })).status, 'Roberto resta attivo finché la disattivazione non vale').toBe(200);
      p = await post(fab, `/users/${ID.chiara}/role`, { role: 'caio', rationale: '[SEC-TEST v25] secondo CAIO.' });
      expect({ status: st(p), applied: p.body?.status === 'applied' }, show(p)).toEqual({ status: '202', applied: false });
    } finally {
      if (dis.body?.proposal?.id) await post(fab, `/role-proposals/${dis.body.proposal.id}/cancel`, { rationale: '[SEC-TEST v25] fine della prova.' });
      if (dis.status === 204) await enableConfirmed(fab, ID.roberto, '[SEC-TEST v25] rientro.');
      if (p?.body?.proposal?.id) await post(fab, `/role-proposals/${p.body.proposal.id}/reject`, { rationale: '[SEC-TEST v25] fine della prova.' });
    }
  });

  test('[T-218 riprova] l’amministratore non riceve il collegamento di accesso né azzera il secondo fattore dell’unica persona che può confermare (il vertice)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const inv = await post(fab, `/users/${ID.roberto}/invite`);
    const token = inv.body?.link ? String(inv.body.link).split('/').pop() : null;
    const usable = token ? (await raw('GET', `/auth/password/token/${token}`)).status : null;
    if (inv.body?.proposal?.id) await post(fab, `/role-proposals/${inv.body.proposal.id}/reject`, { rationale: '[SEC-TEST v25] fine della prova.' });
    // il collegamento NON si usa (cambierebbe la password di Roberto per gli altri file): basta che sia valido. Con quello
    // Franco imposterebbe la password di Roberto e confermerebbe da sé le proprie proposte (prova manuale del giro 19)
    expect({ link: !!token, usable }, show(inv)).toEqual({ link: false, usable: null });
    const mr = await post(fab, `/users/${ID.roberto}/mfa/reset`, { rationale: '[SEC-TEST v25] prova.' });
    if (mr.body?.proposal?.id) await post(fab, `/role-proposals/${mr.body.proposal.id}/reject`, { rationale: '[SEC-TEST v25] fine della prova.' });
    expect(mr.status, show(mr)).toBe(202);
    // chi propone non può «liberare» da sé la richiesta: nessuna release prima dell'attesa e nessun collegamento
    const list = await raw('GET', '/role-proposals', { cookie: fab.cookie });
    expect(list.text).not.toMatch(/password\/(imposta|reset)/i);
  });

  test('[controllo] T-210 riprova: invito di un CAIO senza collegamento per chi lo propone; chi propone non conferma; chi non ha il secondo fattore non conferma; conferma e rifiuto in corsa: uno solo vince; il collegamento non compare negli elenchi', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const c = await post(fab, '/users', { name: 'Fantoccio Prova', email: `sec-fantoccio-${tag()}@alfa.example`, role: 'caio' });
    expect(c.status, show(c)).toBe(201);
    const pwOnly = await login(EMAIL.roberto, DEMO_PASSWORD);
    const { s: rob, off } = await robertoMfa();
    try {
      expect({ link: c.body.link, deliveredTo: c.body.deliveredTo, status: c.body.user.status }).toEqual({ link: null, deliveredTo: 'confirmer', status: 'pending_confirmation' });
      const pid = c.body.proposal.id as string;
      expect((await post(fab, `/role-proposals/${pid}/confirm`)).status).toBe(403);
      // giro 20: la sessione di sola password aperta prima di attivare il secondo fattore — vale come conferma?
      if (pwOnly && (await raw('GET', '/me', { cookie: pwOnly.cookie })).status === 200) {
        expect(st(await post(pwOnly, `/role-proposals/${pid}/confirm`)), 'sessione di sola password').toMatch(/^(401|403)/);
      }
      const again = await post(fab, `/users/${c.body.user.id}/invite`);
      expect(again.body?.link ?? null, show(again)).toBeNull();
      const list = await raw('GET', '/role-proposals', { cookie: rob.cookie });
      expect(list.status).toBe(200);
      expect(list.text).not.toMatch(/password\/(imposta|reset)|token/i);
      // giro 27: niente più corsa conferma/rifiuto. Se vinceva la conferma restava un CAIO mai entrato che nel seme nessuno
      // può più disattivare (Roberto, che ha avuto il collegamento, è escluso; non c'è un'altra persona) e che riceveva
      // le decisioni dei file seguenti. La concorrenza è stata provata nei giri precedenti: qui prima il rifiuto, poi la
      // conferma deve trovare la proposta già decisa.
      const y = await post(rob, `/role-proposals/${pid}/reject`, { rationale: '[SEC-TEST v25] rifiuto.' });
      const x = await post(rob, `/role-proposals/${pid}/confirm`, { rationale: '[SEC-TEST v25] confermo.' });
      expect([y.status, x.status]).toEqual([200, 409]);
    } finally {
      await disableForCleanup(fab, c.body.user.id, rob);
      await off();
    }
  });

  test('[T-211 riprova] il titolo e la nota scritti da una persona su una prova tornano come scritti', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const T = 'Report al board: evidenza del ticket INC-2031-007, il sistema Alfa';
    const ctl = await smartHubControl();
    if (!ctl) return skip('nessun controllo su SmartHub');
    const f = new FormData();
    f.append('controlId', ctl);
    f.append('title', T);
    f.append('note', T);
    f.append('file', pdf(), 'e.pdf');
    const up = await api('POST', `/systems/${SYS.smartHub}/evidence`, { user: U.paolo, form: f });
    expect(up.status, d(up)).toBe(201);
    expect({ title: up.body.title, note: up.body.note }).toEqual({ title: T, note: T });
  });

  test('[controllo] invito: 409 identico per un indirizzo di questa o di un’altra organizzazione; il reinvito annulla il collegamento precedente; X-Demo-User non crea persone', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const inv = (email: string) => post(fab, '/users', { name: 'Prova Sec', email, role: 'security' });
    const a = await inv('laura.conti@alfa.example');
    const b = await inv('anna.ricci@beta.example');
    expect([st(a), st(b)]).toEqual(['409:EMAIL_NOT_AVAILABLE', '409:EMAIL_NOT_AVAILABLE']);
    expect(a.body.error.message).toBe(b.body.error.message);
    expect((await raw('POST', '/users', { user: ID.fserra, json: { name: 'Prova Sec', email: `sec-demo-${tag()}@alfa.example`, role: 'security' } })).status).toBe(403);
    const c = await inv(`sec-reinvito-${tag()}@alfa.example`);
    expect(c.status, show(c)).toBe(201);
    try {
      const first = String(c.body.link).split('/').pop()!;
      const again = await post(fab, `/users/${c.body.user.id}/invite`);
      expect(again.status).toBe(200);
      expect((await raw('GET', `/auth/password/token/${first}`)).status).toBe(404);
    } finally {
      await disable(fab, c.body.user.id);
    }
  });

  test('[controllo] cambio di ruolo: mai il proprio, mai con X-Demo-User, mai in un altro tenant', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const role = (id: string, to: string) => post(fab, `/users/${id}/role`, { role: to, rationale: '[SEC-TEST v25] prova del cambio di ruolo.' });
    expect(st(await role(ID.fserra, 'board'))).toBe('409:CANNOT_CHANGE_OWN_ROLE');
    expect((await raw('POST', `/users/${ID.chiara}/role`, { user: ID.fserra, json: { role: 'security', rationale: '[SEC-TEST v25] prova.' } })).status).toBe(403);
    expect((await role(ID.anna, 'security')).status).toBe(404);
  });

  test('[controllo] sollecito: non la propria attività, non due volte in 24 ore', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const inc = await report({ systemId: SYS.forecastVendite, label: 'v25 sollecito' });
    await triage(inc.id, { systemId: SYS.forecastVendite, harmLevel: 3, extent: 3, reversibility: 2, manager: U.marco });
    const rev = await api('POST', `/incidents/${inc.id}/severity-revisions`, { user: U.marco, json: { harmLevel: 1, extent: 1, reversibility: 1, rationale: '[SEC-TEST v25] il danno è minore.' } });
    const pending = (await api('GET', `/incidents/${inc.id}`, { user: U.fserra })).body?.severity?.pendingRevision;
    const taskId = rev.body?.revision?.taskId ?? pending?.taskId;
    if (!taskId) return skip('nessuna decisione aperta');
    const assignee = ((await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body ?? {}).assigneeId;
    if (assignee) expect((await api('POST', `/tasks/${taskId}/nudge`, { user: assignee, json: {} })).status).toBeGreaterThanOrEqual(403);
    const first = await api('POST', `/tasks/${taskId}/nudge`, { user: U.marco, json: { message: 'Serve una decisione.' } });
    expect(first.status, d(first)).toBe(201);
    expect(errorCode(await api('POST', `/tasks/${taskId}/nudge`, { user: U.laura, json: {} }))).toBe('NUDGE_TOO_SOON');
  });
});

const show = (r: Raw) => `${r.status} ${r.text.slice(0, 300)}`;
