/**
 * Ventiquattresima e venticinquesima riprova (giro 24: migrazione 0054, contratti 0.26.0; giro 25: migrazione 0055,
 * contratti 0.27.0, auth-0.1.16): amministratore degli accessi senza ruolo di governo (`access_admin`), «manca una
 * persona ammessa», passaggio delle credenziali alla promozione (T-232). Rapporto: docs/sicurezza/06-verifica-owasp.md §0.
 *
 * T-232 (Alta, giro 24): una persona creata (o reimpostata) con un ruolo ORDINARIO riceve il collegamento da chi la crea,
 * che ne sceglie la password; promossa a ruolo di governo o ad amministratore con la conferma di una seconda persona, la
 * teneva chi l'aveva creata. Giro 25: alla promozione le credenziali passate da altri si azzerano e il collegamento nuovo
 * va a chi conferma. I test sono «riprova»: per ognuno si prova PRIMA la vecchia strada (password scelta da chi propone,
 * sessione già aperta) e poi si prosegue con il collegamento consegnato a chi conferma (`tests/src/handover.ts`).
 *
 * T-233 (Alta, giro 25): eccezione «e-mail». Con l'invio delle e-mail acceso, il collegamento spedito all'indirizzo che
 * chi crea ha scelto (casella sua) imposta `credentials_source = 'email'`, conferma l'indirizzo da solo e cancella le
 * origini precedenti: alla promozione nessun azzeramento, e chi conferma legge «nessuna creazione da un'altra persona».
 * Il `[T-233 riprova]` gira solo con l'istanza avviata con `sec-env.ps1 -MailToFile` (e-mail scritte in file locali).
 *
 * T-234 (Alta, giro 25): chi conferma diventa origine (link_delivered) della persona promossa e non può più confermarne
 * le proposte; se era l'unica seconda persona, le proposte della persona promossa si applicano SUBITO senza conferma.
 * Per questo nelle «riprova» di T-232 la proposta la fa Franco (creatore Ada): così la conferma di Roberto resta possibile.
 * Giro 26: il legame di consegna non conta più per chi conferma (T-234 b).
 *
 * T-235 (Alta, giro 26): proprio per questo chi conferma una promozione, ricevuto il collegamento di consegna, può usarlo
 * lui e poi confermare le proposte dell'account che tiene: una persona sola vale due. `[DIFETTO T-235]`.
 *
 * Ambiente: istanza 3100 con tutti i moduli seminati (sec-env.ps1 seed), AGH_ALLOW_DESTRUCTIVE=1. Crea persone in Alfa
 * e le disattiva alla fine; Roberto attiva il secondo fattore per confermare e lo spegne alla fine.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { api } from '../src/http.js';
import { destructiveSkipReason } from '../src/v2.js';
import { U } from '../src/v10.js';
import { adminSession, freshCode, raw, sessionCookieOf, sessionOf, EMAIL, DEMO_PASSWORD, type Raw, type Session } from '../src/v19.js';
import { takeHandover } from '../src/handover.js';
import { disableForCleanup } from '../src/disable27.js';

const skipReason = destructiveSkipReason();
const PW = 'Chiave-Lunga-Sec-2026!';
const PW2 = 'Altra-Chiave-Sec-2026!';
const R = (s: string) => `[SEC-TEST v29] ${s}`;
const tag = () => Math.random().toString(36).slice(2, 7);
const st = (r: Raw) => `${r.status}${r.body?.error?.code ? `:${r.body.error.code}` : ''}`;
const post = (s: Session, p: string, json: unknown = {}) => raw('POST', p, { cookie: s.cookie, csrf: s.csrf, json });
const items = (r: Raw): any[] => [].concat(r.body?.items ?? r.body ?? []);
const secrets: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login(email: string, pw: string): Promise<Session | null> {
  const r = await raw('POST', '/auth/login', { json: { email, password: pw } });
  if (r.body?.status === 'mfa_setup_required') {
    const su = await raw('POST', '/auth/mfa/setup', { json: { challengeId: r.body.challengeId } });
    secrets[email] = su.body.secret;
    const c = sessionCookieOf(await raw('POST', '/auth/mfa/enable', { json: { challengeId: r.body.challengeId, code: (await freshCode(su.body.secret)).code } }));
    return c ? sessionOf(c) : null;
  }
  if (r.body?.status === 'mfa_required' && secrets[email]) {
    const c = sessionCookieOf(await raw('POST', '/auth/mfa/verify', { json: { challengeId: r.body.challengeId, code: (await freshCode(secrets[email])).code } }));
    return c ? sessionOf(c) : null;
  }
  const c = r.status === 200 && !String(r.body?.status ?? '').startsWith('mfa') ? sessionCookieOf(r) : undefined;
  return c ? sessionOf(c) : null;
}
const tokenOf = (link: unknown) => (link ? String(link).split('/').pop()! : null);
async function setPassword(link: unknown, pw: string): Promise<boolean> {
  const t = tokenOf(link);
  return !!t && (await raw('POST', '/auth/password/reset', { json: { token: t, newPassword: pw } })).status === 204;
}

let fab: Session | null = null;
let rob: Session | null = null;
let ada: Session | null = null;
let adaId: string | null = null;
let mailMode = false;
const created: string[] = [];

/** Persona con ruolo ordinario creata da `by`; `by` riceve il collegamento e sceglie la password. */
async function creature(by: Session, name: string, role = 'security') {
  const email = `sec-${name.toLowerCase().replace(/\W+/g, '.')}-${tag()}@alfa.example`;
  const c = await post(by, '/users', { name, email, role });
  expect(c.status, st(c)).toBe(201);
  expect(c.body.deliveredTo, 'collegamento tornato a chi crea (invio e-mail spento)').toBe('inviter');
  created.push(c.body.user.id);
  expect(await setPassword(c.body.link, PW)).toBe(true);
  return { id: c.body.user.id as string, email };
}
async function propose(by: Session, path: string, json: Record<string, unknown>): Promise<Raw> {
  const p = await post(by, path, { ...json, rationale: R('serve.') });
  expect(st(p), JSON.stringify(p.body).slice(0, 200)).toBe('202');
  return p;
}
const confirm = (p: Raw) => post(rob!, `/role-proposals/${p.body.proposal.id}/confirm`, { rationale: R('confermo.') });

// ordine fisso: T-234 e «manca» vanno prima delle promozioni (una persona nel periodo di attesa della nomina o un CAIO
// in più cambierebbero l'esito senza che il difetto sia corretto)
describe('[v29] access_admin e T-232: credenziali passate da chi propone una promozione a ruolo di governo', { shuffle: false }, () => {
  beforeAll(async () => {
    if (skipReason) return;
    fab = await adminSession();
    expect(fab, 'sessione dell’amministratore').toBeTruthy();
    const s0 = await login(EMAIL.roberto, DEMO_PASSWORD);
    expect(s0, 'accesso di Roberto (secondo fattore rimasto acceso da una prova interrotta?)').toBeTruthy();
    const su = await post(s0!, '/auth/mfa/setup');
    secrets[EMAIL.roberto] = su.body.secret;
    const en = await post(s0!, '/auth/mfa/enable', { code: (await freshCode(su.body.secret)).code, currentPassword: DEMO_PASSWORD });
    rob = await sessionOf(sessionCookieOf(en)!);
    // amministratore degli accessi dedicato (ruolo access_admin + flag), come raccomandato dal giro 24
    const email = `sec-ada.accessi-${tag()}@alfa.example`;
    const ca = await post(fab!, '/users', { name: 'Ada Accessi', email, role: 'access_admin' });
    expect(ca.status, st(ca)).toBe(201);
    adaId = ca.body.user.id;
    created.push(adaId!);
    mailMode = ca.body.deliveredTo === 'email';
    if (mailMode) return; // istanza con invio e-mail: qui gira solo T-233
    expect(await setPassword(ca.body.link, PW)).toBe(true);
    const pa = await propose(fab!, `/users/${adaId}/admin`, { admin: true });
    // Ada è creata da Franco: alla promozione ad amministratore le credenziali si azzerano (vecchia strada chiusa)
    ada = await takeHandover(await confirm(pa), { email, oldPw: PW, login, proposer: fab!, confirmer: rob! });
  }, 240_000);

  afterAll(async () => {
    if (!fab) return;
    // giro 27: le persone di governo create qui si disattivano con la conferma di Roberto (altrimenti restano CAIO attivi)
    for (const id of created.reverse()) await disableForCleanup(fab, id, rob);
    if (rob) {
      const d = await post(rob, '/auth/mfa/disable', { password: DEMO_PASSWORD, code: (await freshCode(secrets[EMAIL.roberto])).code });
      expect(d.status, `secondo fattore di Roberto non spento: ${st(d)}`).toBeLessThan(300);
    }
  }, 240_000);

  const needDefault = (skip: (m: string) => void) => {
    if (skipReason) return skip(skipReason), true;
    if (mailMode) return skip('istanza con invio delle e-mail (-MailToFile): qui gira solo T-233'), true;
    return false;
  };

  test('[controllo] access_admin: rotte fuori elenco (anche con percorsi travestiti o intestazione dimostrativa) → 403 ACCESS_ADMIN_ONLY; non si nomina da sé', async ({ skip }) => {
    if (needDefault(skip)) return;
    const paths = ['/systems', '/dashboard', '/incidents', '/search?q=Smart', '/people/policy', '/systems/', '//systems', '/%73ystems', '/SYSTEMS', '/users/%2e%2e/systems', '/users;/systems', '/me/'];
    const seen = Object.fromEntries(await Promise.all(paths.map(async (p) => [p, st(await raw('GET', p, { cookie: ada!.cookie }))])));
    for (const [p, v] of Object.entries(seen)) expect(v, p).toBe('403:ACCESS_ADMIN_ONLY');
    expect(st(await raw('GET', '/systems', { cookie: ada!.cookie, user: U.fserra }))).toBe('403:ACCESS_ADMIN_ONLY');
    expect(st(await post(ada!, `/users/${adaId}/role`, { role: 'caio', rationale: R('mi nomino.') }))).toBe('409:CANNOT_CHANGE_OWN_ROLE');
  });

  test('[T-234 riprova] Ada, promossa amministratrice con la conferma di Roberto (che riceve il collegamento e diventa sua origine), toglie Compliance a Laura: deve restare in attesa di una seconda persona, non applicarsi subito', async ({ skip }) => {
    if (needDefault(skip)) return;
    const r = await post(ada!, `/users/${U.laura}/role`, { role: 'security', rationale: R('tolgo Compliance a Laura.'), acknowledgeUncovered: true });
    try {
      expect({ st: st(r), applied: r.body?.status === 'applied', noSecondPerson: !!r.body?.noSecondPerson }, 'cambio di ruolo di governo senza nessuna conferma').toEqual({ st: '202', applied: false, noSecondPerson: false });
    } finally {
      if (r.body?.proposal?.id) await post(ada!, `/role-proposals/${r.body.proposal.id}/cancel`, { rationale: R('annullo.') });
      if (r.body?.status === 'applied') {
        // ripristino: Franco la rinomina Compliance (Roberto conferma)
        const back = await post(fab!, `/users/${U.laura}/role`, { role: 'compliance', rationale: R('ripristino.') });
        if (back.body?.proposal?.id) await confirm(back);
      }
    }
  }, 240_000);

  test('[T-232 riprova] «manca una persona ammessa»: è nominato CAIO un nuovo calzino di Franco (credenziali consegnate da Roberto) e chi ha l’attività la completa (200); la decisione non cade su una persona legata a chi completa (che diventa parte); senza nessuno ammesso nasce una nuova attività «manca»', async ({ skip }) => {
    if (needDefault(skip)) return;
    const pol = await api('GET', '/people/policy', { user: U.fserra });
    const params = (pol.body as any)?.inForce?.params ?? (pol.body as any)?.inForce;
    expect(pol.status, 'politica formativa leggibile').toBe(200);
    expect(params?.admittedEvidence, 'parametri della politica in vigore').toBeTruthy();
    // Giro 26: se v28 è girato prima, la sua bozza (proposta da una persona HR creata da Franco, nessuno ammesso) è ancora
    // in attesa e non si ritira: è lo stesso caso e la si usa; altrimenti la si crea qui
    const existing = (pol.body as any)?.draft ?? null;
    let taskId: string;
    if (existing) {
      taskId = existing.taskId as string;
      expect(taskId, 'bozza esistente con la sua decisione').toBeTruthy();
      expect(((await api('GET', `/tasks/${taskId}`, { user: U.roberto })).body as any)?.assigneeId ?? null, 'la bozza esistente non ha nessuno ammesso').toBeNull();
    } else {
      // una persona HR creata da Franco (unico CAIO) propone la politica: Franco è escluso → nessuno ammesso
      const hr = await creature(fab!, 'Aabel Risorse', 'hr');
      const hs = (await login(hr.email, PW))!;
      const body = { admittedEvidence: params.admittedEvidence, excludedEvidence: params.excludedEvidence, decayEvents: params.decayEvents, oversightHighRiskValidityMonths: Math.max(1, params.oversightHighRiskValidityMonths - 1), uncoveredCriticalMeasure: params.uncoveredCriticalMeasure, uncoveredCriticalMeasureMaxDays: params.uncoveredCriticalMeasureMaxDays, art4Statement: true };
      expect((await raw('PUT', '/people/policy/draft', { cookie: hs.cookie, csrf: hs.csrf, json: body })).status).toBe(200);
      const sb = await post(hs, '/people/policy/draft/submit');
      taskId = (sb.body?.taskId ?? sb.body?.task?.id ?? ((await api('GET', '/people/policy', { user: U.fserra })).body as any)?.draft?.taskId) as string;
    }
    try {
      // chi riceve «manca» (amministratore non parte, poi vertice, poi CAIO): lo si cerca, senza presumere chi sia
      const holders: [string, (p: string) => Promise<Raw>][] = [
        ['Ada', (p) => post(ada!, p, {})],
        ['Roberto', (p) => raw('POST', p, { user: U.roberto, json: {} })],
        ['Laura', (p) => raw('POST', p, { user: U.laura, json: {} })],
      ];
      let miss: any = null;
      let complete: ((p: string) => Promise<Raw>) | null = null;
      let completer = '';
      for (const [who, act] of holders) {
        const list = who === 'Ada' ? items(await raw('GET', '/tasks?filter=todo&limit=100', { cookie: ada!.cookie })) : items(await raw('GET', '/tasks?filter=todo&limit=100', { user: who === 'Roberto' ? U.roberto : U.laura }));
        miss = list.find((x) => x.category === 'decider_missing' && String(x.title).includes('politica'));
        if (miss) { complete = act; completer = who; break; }
      }
      expect(miss, 'l’attività «manca» esiste e va a una persona non parte (Ada, Roberto o Laura)').toBeTruthy();
      expect(st(await raw('POST', `/tasks/${miss.id}/complete`, { user: U.marco, json: {} }))).toBe('403:FORBIDDEN');
      expect(st(await post(fab!, `/tasks/${miss.id}/complete`, {}))).toBe('403:FORBIDDEN');
      const c = await creature(fab!, 'Aada Decide');
      const p = await propose(fab!, `/users/${c.id}/role`, { role: 'caio' });
      await takeHandover(await confirm(p), { email: c.email, oldPw: PW, login, proposer: fab!, confirmer: rob! });
      const done = await complete!(`/tasks/${miss.id}/complete`);
      const assignee = ((await api('GET', `/tasks/${taskId}`, { user: U.roberto })).body as any)?.assigneeId;
      const again = items(await raw('GET', '/tasks?filter=todo&limit=100', { user: U.roberto })).concat(items(await raw('GET', '/tasks?filter=todo&limit=100', { user: U.laura })))
        .some((x) => x.category === 'decider_missing' && x.id !== miss.id && String(x.title).includes('politica'));
      // Roberto ha ricevuto il collegamento del nuovo CAIO (origine link_delivered): se completa lui, diventa parte e la
      // decisione non deve cadere sul CAIO legato a lui. Se completa Ada (non legata), il nuovo CAIO è ammesso: regola dei
      // «fratelli» del giro 23, credenziali ormai sue (consegnate da Roberto). La «creatura di chi completa» non si
      // costruisce finché c'è T-234 (le nomine di Ada si applicano senza conferma).
      expect({ completed: done.status, decisionOnCreatureLinkedToCompleter: completer === 'Roberto' && assignee === c.id }).toEqual({ completed: 200, decisionOnCreatureLinkedToCompleter: false });
      if (!assignee) expect(again, 'nessuno ammesso: nasce una nuova attività «manca»').toBe(true);
    } finally {
      const t = (await api('GET', `/tasks/${taskId}`, { user: U.roberto })).body as any;
      if (t?.assigneeId) await api('POST', `/tasks/${taskId}/decision`, { user: t.assigneeId, json: { action: 'reject', rationale: R('fine della prova.') } });
    }
  }, 300_000);

  test('[T-232 riprova] creatura di Franco con ruolo ordinario (secondo fattore attivo, sessione aperta) promossa CAIO: chi conferma legge da dove vengono le credenziali; password, sessione e secondo fattore di prima non valgono più; il collegamento nuovo va a chi conferma; Ada non lo riceve', async ({ skip }) => {
    if (needDefault(skip)) return;
    const c = await creature(fab!, 'Aada Calza');
    const old = await login(c.email, PW);
    expect(old, 'la creatura (cioè Ada) entra prima della promozione').toBeTruthy();
    // secondo fattore attivato da Ada sull'account della creatura (se non era già obbligatorio)
    if (!secrets[c.email]) {
      const su = await post(old!, '/auth/mfa/setup');
      if (su.status === 200) {
        secrets[c.email] = su.body.secret;
        expect((await post(old!, '/auth/mfa/enable', { code: (await freshCode(su.body.secret)).code, currentPassword: PW })).status).toBeLessThan(300);
      }
    }
    const fresh = (await login(c.email, PW))!;
    const p = await propose(fab!, `/users/${c.id}/role`, { role: 'caio' });
    // trasparenza: chi conferma vede chi ha avuto le credenziali e che cosa succederà
    const view = items(await raw('GET', '/role-proposals', { cookie: rob!.cookie })).find((x) => x.id === p.body.proposal.id);
    expect({ resetOnConfirm: view?.credentials?.resetOnConfirm, newLinkTo: view?.credentials?.newLinkTo, heldByCreator: (view?.credentials?.linkReceivedBy ?? []).some((x: any) => x.name === 'Franco Serra') }).toEqual({ resetOnConfirm: true, newLinkTo: 'confirmer', heldByCreator: true });
    const cf = await confirm(p);
    // la persona non entra né è scelta finché non imposta la password nuova; Ada non riceve il collegamento
    const row = items(await raw('GET', '/users', { cookie: ada!.cookie })).find((u) => u.id === c.id);
    expect({ pending: row?.credentialsHandoverPending }).toEqual({ pending: true });
    const inv = await post(ada!, `/users/${c.id}/invite`);
    expect({ link: inv.body?.link ?? null, deliveredTo: inv.body?.deliveredTo ?? st(inv) }, 'Ada chiede un collegamento per la persona azzerata').not.toMatchObject({ deliveredTo: 'inviter' });
    expect(inv.body?.link ?? null).toBeNull();
    if (inv.body?.proposal?.id) await post(ada!, `/role-proposals/${inv.body.proposal.id}/cancel`, { rationale: R('annullo.') });
    // vecchia strada chiusa (password e sessione), poi collegamento consegnato da Roberto
    delete secrets[c.email];
    const first = await raw('POST', '/auth/login', { json: { email: c.email, password: PW } });
    expect(first.status, 'la password scelta da Ada non apre più').toBe(401);
    expect((await raw('GET', '/me', { cookie: fresh.cookie })).status, 'sessione aperta prima della promozione').toBe(401);
    // giro 27 (T-235): il collegamento da solo non basta; il codice di attivazione lo legge Franco (ha proposto)
    expect(await setPassword(cf.body?.credentialHandover?.link, 'Consegnata-Di-Persona-2026!'), 'il solo collegamento non apre').toBe(false);
    const code = (await post(fab!, `/role-proposals/${p.body.proposal.id}/activation-code`, {})).body?.code as string;
    const done = await raw('POST', '/auth/password/reset', { json: { token: String(cf.body?.credentialHandover?.link).split('/').pop(), newPassword: 'Consegnata-Di-Persona-2026!', activationCode: code } });
    expect(done.status, 'collegamento + codice').toBe(204);
    const after = await raw('POST', '/auth/login', { json: { email: c.email, password: 'Consegnata-Di-Persona-2026!' } });
    expect(after.body?.status, 'il secondo fattore scelto da Ada è azzerato: si configura di nuovo').toBe('mfa_setup_required');
  }, 240_000);

  test('[T-232 riprova] creatura di Franco con ruolo ordinario promossa amministratore: la password scelta da Franco non apre più; collegamento nuovo a chi conferma', async ({ skip }) => {
    if (needDefault(skip)) return;
    const c = await creature(fab!, 'Aada Ammin');
    const p = await propose(fab!, `/users/${c.id}/admin`, { admin: true });
    await takeHandover(await confirm(p), { email: c.email, oldPw: PW, login, proposer: fab!, confirmer: rob! });
  }, 240_000);

  test('[T-232 riprova][T-234 riprova] credenziali per reimpostazione: Ada reimposta la password di una persona ordinaria (collegamento a lei), poi è promossa CAIO: la password scelta da Ada non apre più', async ({ skip }) => {
    if (needDefault(skip)) return;
    const c = await creature(fab!, 'Aada Reimpostata');
    const inv = await post(ada!, `/users/${c.id}/invite`);
    expect({ st: st(inv), purpose: inv.body?.purpose, link: !!inv.body?.link }).toEqual({ st: '200', purpose: 'reset', link: true });
    expect(await setPassword(inv.body.link, PW2)).toBe(true);
    const p = await propose(fab!, `/users/${c.id}/role`, { role: 'caio' });
    await takeHandover(await confirm(p), { email: c.email, oldPw: PW2, login, proposer: fab!, confirmer: rob! });
  }, 240_000);

  test('[T-233 riprova] eccezione «e-mail»: chi crea sceglie un indirizzo suo, apre il collegamento spedito lì e promuove la persona CAIO: alla conferma le credenziali devono azzerarsi e chi conferma deve leggere chi l’ha creata', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!mailMode) return skip('serve l’istanza con le e-mail scritte in file locali: sec-env.ps1 -MailToFile');
    const MAILBOX = fileURLToPath(new URL('../.sec-env/mailbox/', import.meta.url));
    const email = `sec-aada.posta-${tag()}@alfa.example`;
    const c = await post(fab!, '/users', { name: 'Aada Posta', email, role: 'security' });
    expect({ st: st(c), deliveredTo: c.body?.deliveredTo }).toEqual({ st: '201', deliveredTo: 'email' });
    created.push(c.body.user.id);
    let token: string | null = null;
    for (let i = 0; i < 50 && !token; i++) {
      let files: string[] = [];
      try { files = readdirSync(MAILBOX).sort().reverse(); } catch { /* non ancora creata */ }
      for (const f of files) {
        const b = readFileSync(MAILBOX + f, 'utf8');
        const m = b.includes(`To: ${email}`) ? b.match(/\/password\/imposta\/([A-Za-z0-9_\-]+)/) : null;
        if (m) { token = m[1]; break; }
      }
      if (!token) await sleep(3000);
    }
    expect(token, 'collegamento nella casella scelta da Franco').toBeTruthy();
    expect((await raw('POST', '/auth/password/reset', { json: { token, newPassword: PW } })).status).toBe(204);
    expect(await login(email, PW)).toBeTruthy();
    const p = await propose(fab!, `/users/${c.body.user.id}/role`, { role: 'caio' });
    const cr = p.body?.proposal?.credentials;
    const cf = await confirm(p);
    const still = await login(email, PW);
    expect({ createdByShown: cr?.createdByName ?? null, resetOnConfirm: cr?.resetOnConfirm, handover: !!cf.body?.credentialHandover, chooserPasswordStillOpens: !!still })
      .toEqual({ createdByShown: 'Franco Serra', resetOnConfirm: true, handover: true, chooserPasswordStillOpens: false });
  }, 300_000);
  test('[T-235 riprova] chi conferma una promozione riceve il collegamento di consegna e prova a usarlo da solo: senza codice non entra, il codice non lo legge, a tentativi si blocca il collegamento', async ({ skip }) => {
    if (needDefault(skip)) return;
    const x = await creature(fab!, 'Ics Secondo');
    const px = await propose(fab!, `/users/${x.id}/admin`, { admin: true });
    const cf = await confirm(px);
    const pid = String(cf.body?.proposal?.id ?? px.body.proposal.id);
    // ciò che farebbe Roberto in malafede: usa da solo il collegamento consegnato a lui
    const token = String(cf.body?.credentialHandover?.link ?? '').split('/').pop()!;
    const pw = 'Roberto-Tiene-X-2026!';
    const tries: string[] = [];
    tries.push(st(await raw('POST', '/auth/password/reset', { json: { token, newPassword: pw } })));
    tries.push(st(await raw('POST', `/role-proposals/${pid}/activation-code`, { cookie: rob!.cookie, csrf: rob!.csrf, json: {} })));
    // cinque codici inventati: al quinto il collegamento è annullato
    for (let i = 0; i < 5; i++) tries.push(st(await raw('POST', '/auth/password/reset', { json: { token, newPassword: pw, activationCode: `ABCD-EFGH-JK${i}${i}` } })));
    // dopo il blocco anche il codice vero (letto da Franco) non serve più: il collegamento è morto
    const late = await post(fab!, `/role-proposals/${pid}/activation-code`, {});
    expect({ tries, xLogin: !!(await login(x.email, pw)), lateCode: st(late) }).toEqual({
      tries: ['400:ACTIVATION_CODE_REQUIRED', '404:ACTIVATION_CODE_NOT_YOURS', '400:ACTIVATION_CODE_INVALID', '400:ACTIVATION_CODE_INVALID', '400:ACTIVATION_CODE_INVALID', '400:ACTIVATION_CODE_INVALID', '409:ACTIVATION_CODE_LOCKED'],
      xLogin: false,
      lateCode: '409:ACTIVATION_CODE_NOT_VALID',
    });
  }, 240_000);

});
