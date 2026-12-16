/**
 * Fase 19 — verifica di sicurezza secondo OWASP (Top 10:2025, ASVS 5.0.0, WSTG 4.2, API Security Top 10:2023,
 * Top 10 LLM). Rapporto: `docs/sicurezza/06-verifica-owasp.md`; minacce T-154… in `01-threat-model.md` §25.
 *
 * Istanza: ambiente dedicato 3100 (`tests/scripts/sec-env.ps1 reset`), modalità dimostrativa accesa, subito dopo
 * l'azzeramento del seed. Per non bloccare l'intera suite con il limite per indirizzo (T-154) l'istanza va avviata
 * con `AUTH_IP_MAX_FAILURES=100000`; il test di T-154 si esegue a parte con il valore predefinito e
 * `AGH_V19_IP_LOCKOUT=1` (vedi il rapporto, §7).
 *
 * Riprova delle correzioni (stesso giorno): i test `[T-156 riprova]` e `[T-157 riprova]` sostituiscono i due test
 * `[DIFETTO]` di prima, che chiedevano un comportamento non sicuro (T-156: un 200 durante il blocco sarebbe un oracolo
 * della password) o controllavano il caso sbagliato (T-157: sessioni dopo un'attivazione rifiutata). I difetti nuovi
 * della riprova (T-165…) sono in `v20-retest-owasp.test.ts`.
 *
 * I test `[DIFETTO T-xxx]` falliscono finché il difetto c'è. I test che richiedono un account «fresco» (contatori dei
 * tentativi azzerati) si saltano da soli se l'account è già bloccato: ripetere dopo `sec-env.ps1 reset`.
 */
import { describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { enableConfirmed } from '../src/enable28.js';
import { config } from '../src/config.js';
import { moduleStates, setModuleConfirmed } from '../src/v2.js';
import {
  DEMO_PASSWORD,
  EMAIL,
  ID,
  LAURA_TOTP,
  TEMP_PASSWORD,
  adminSession,
  alfaVendors,
  betaVendor,
  freshCode,
  code,
  isSession,
  passwordLogin,
  raw,
  sessionCookieOf,
  sessionOf,
  show,
  tally,
  totp,
  uploadVendorDoc,
  wrongCodes,
} from '../src/v19.js';

const MAX_FAILURES = Number(process.env.AGH_AUTH_MAX_FAILURES ?? 5);
const demoMode = async () => (await raw('GET', '/auth/config')).body?.demoMode === true;
const randomEmail = () => `v19-${randomUUID().slice(0, 12)}@nessuno.example`;

/* ==================================================================================================================== */
describe('[v19] A07 Autenticazione — enumerazione, blocchi, concorrenza', () => {
  test('stessa risposta (401 INVALID_CREDENTIALS, nessun cookie) per e-mail inesistente, account invitato senza password e account disattivato con password errata', async ({ skip }) => {
    const rs = [
      await raw('POST', '/auth/login', { json: { email: randomEmail(), password: 'Una-password-sbagliata-1' } }),
      await raw('POST', '/auth/login', { json: { email: EMAIL.sara, password: `Sbagliata-${randomUUID()}` } }),
      await raw('POST', '/auth/login', { json: { email: EMAIL.giulia, password: `Sbagliata-${randomUUID()}` } }),
    ];
    if (rs.some((r) => r.status === 429)) return skip("account già bloccato da esecuzioni precedenti — ripetere dopo sec-env reset");
    for (const r of rs) {
      expect(r.status, show(r)).toBe(401);
      expect(r.body).toEqual(rs[0].body);
      expect(r.headers.getSetCookie()).toHaveLength(0);
    }
  });

  test('e-mail con maiuscole e spazi è lo stesso account (nessun account parallelo); caratteri Unicode simili non entrano', async () => {
    const ok = await raw('POST', '/auth/login', { json: { email: `  ${EMAIL.chiara.toUpperCase()} `, password: DEMO_PASSWORD } });
    expect(ok.status, show(ok)).toBe(200);
    const full = await raw('POST', '/auth/login', { json: { email: EMAIL.chiara.replace('c', '\uff43'), password: DEMO_PASSWORD } });
    expect(full.status, show(full)).toBe(401);
    const zw = await raw('POST', '/auth/login', { json: { email: EMAIL.chiara + '\u200b', password: DEMO_PASSWORD } });
    expect(zw.status, show(zw)).toBe(401);
  });

  test('X-Forwarded-For non cambia l’indirizzo usato dai limiti (trustProxy spento)', async () => {
    const email = randomEmail();
    const rs = [];
    for (let i = 0; i < MAX_FAILURES; i++) {
      rs.push(await raw('POST', '/auth/login', { json: { email, password: `Sbagliata-${i}-xx` }, headers: { 'x-forwarded-for': `198.51.100.${i + 1}` } }));
    }
    expect(rs.at(-1)!.status, show(rs.at(-1)!)).toBe(429);
  });

  test('[DIFETTO T-155] tentativi di password in parallelo: il server ne valuta più del limite (5) prima di bloccare', async () => {
    const email = randomEmail();
    const burst = await Promise.all(
      Array.from({ length: 16 }, (_, i) => raw('POST', '/auth/login', { json: { email, password: `Sbagliata-parallela-${i}` } })),
    );
    const evaluated = burst.filter((r) => r.status === 401).length;
    // con un contatore atomico al più MAX_FAILURES-1 risposte 401, poi solo 429
    expect(evaluated, `password valutate nella raffica: ${JSON.stringify(tally(burst))}`).toBeLessThanOrEqual(MAX_FAILURES - 1);
  });

  test('[DIFETTO T-155] codici TOTP in parallelo sulla stessa sfida: valutati più del limite', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.laura, password: DEMO_PASSWORD } });
    if (l.status !== 200 || l.body?.status !== 'mfa_required') return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const ch = l.body.challengeId;
    const burst = await Promise.all(wrongCodes(LAURA_TOTP, 20).map((c) => raw('POST', '/auth/mfa/verify', { json: { challengeId: ch, code: c } })));
    if (burst.every((r) => r.status === 429)) return skip("già bloccato da un'esecuzione precedente — ripetere dopo sec-env reset");
    const evaluated = burst.filter((r) => code(r) === 'INVALID_CODE').length;
    expect(evaluated, `codici valutati nella raffica: ${JSON.stringify(tally(burst))}`).toBeLessThanOrEqual(MAX_FAILURES - 1);
  });

  // Riprova T-156 (testo corretto dopo la correzione): un 200 alla password giusta durante il blocco, SENZA altro
  // segnale, sarebbe un oracolo per chi forza la password (il blocco non servirebbe più). Comportamento sicuro atteso:
  // il titolare con il cookie del dispositivo riconosciuto entra; senza cookie password giusta e sbagliata ricevono la
  // stessa risposta 429; un cookie inventato o alterato non vale.
  test('[T-156 riprova] blocco mirato: il titolare con il cookie del dispositivo entra; senza cookie resta bloccato e nessun oracolo', async ({ skip }) => {
    const first = await raw('POST', '/auth/login', { json: { email: EMAIL.elena, password: DEMO_PASSWORD } });
    if (first.status === 429) return skip('già bloccato da un’esecuzione precedente — ripetere dopo sec-env reset');
    expect(first.status, show(first)).toBe(200);
    const deviceSet = first.headers.getSetCookie().find((c) => /^(__Host-)?agh_device=/.test(c));
    expect(deviceSet, 'cookie di dispositivo dopo un accesso riuscito').toBeTruthy();
    expect(deviceSet!).toMatch(/HttpOnly/i);
    expect(deviceSet!).toMatch(/SameSite=Strict/i);
    const device = deviceSet!.split(';')[0];
    // l'estraneo blocca l'account
    for (let i = 0; i < MAX_FAILURES; i++) await raw('POST', '/auth/login', { json: { email: EMAIL.elena, password: `Sbagliata-blocco-${i}` } });
    // senza cookie: stessa risposta per password giusta e sbagliata (nessun oracolo)
    const rightNoCookie = await raw('POST', '/auth/login', { json: { email: EMAIL.elena, password: DEMO_PASSWORD } });
    const wrongNoCookie = await raw('POST', '/auth/login', { json: { email: EMAIL.elena, password: 'Sbagliata-blocco-x' } });
    expect(rightNoCookie.status, show(rightNoCookie)).toBe(429);
    expect(wrongNoCookie.status, show(wrongNoCookie)).toBe(429);
    expect(code(rightNoCookie)).toBe(code(wrongNoCookie));
    expect(rightNoCookie.headers.getSetCookie()).toHaveLength(0);
    // cookie inventato o alterato: nessun effetto
    const name = device.split('=')[0];
    const forged = `${name}=v1.${'A'.repeat(22)}.${'B'.repeat(43)}`;
    const tampered = device.slice(0, -1) + (device.endsWith('A') ? 'B' : 'A');
    for (const c of [forged, tampered]) {
      const r = await raw('POST', '/auth/login', { cookie: c, json: { email: EMAIL.elena, password: DEMO_PASSWORD } });
      expect(r.status, `cookie non valido: ${show(r)}`).toBe(429);
    }
    // con il cookie del dispositivo riconosciuto: il titolare entra nonostante il blocco
    const owner = await raw('POST', '/auth/login', { cookie: device, json: { email: EMAIL.elena, password: DEMO_PASSWORD } });
    expect(owner.status, show(owner)).toBe(200);
    expect(sessionCookieOf(owner)).toBeTruthy();
  });

  // Riprova T-154 (con il limite per indirizzo predefinito: AGH_V19_IP_LOCKOUT=1). Dopo la correzione l'indirizzo
  // non blocca: rallenta. Chi ha la password giusta entra, con un ritardo.
  test.runIf(process.env.AGH_V19_IP_LOCKOUT === '1')(
    '[T-154 riprova][IP-PREDEFINITO] 52 accessi falliti con e-mail inventate dallo stesso indirizzo: gli altri utenti entrano (rallentati, non bloccati)',
    async () => {
      // fino a 52 errori; ci si ferma appena il rallentamento è attivo (un'altra prova può avere già superato il limite)
      for (let i = 0; i < 52; i++) {
        const r = await raw('POST', '/auth/login', { json: { email: randomEmail(), password: `Sbagliata-ip-${i}` } });
        if (r.ms > 900) break;
      }
      const victim = await raw('POST', '/auth/login', { json: { email: EMAIL.chiara, password: DEMO_PASSWORD } });
      expect(victim.status, show(victim)).toBe(200);
      expect(victim.ms, 'rallentamento per indirizzo applicato').toBeGreaterThan(900);
    },
  );
});

/* ==================================================================================================================== */
describe('[v19] A07 Secondo fattore e codici di recupero', () => {
  test('prima del secondo fattore nessun cookie; la sfida di verifica non vale per attivare un altro fattore', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.laura, password: DEMO_PASSWORD } });
    if (l.status === 429) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    expect(l.body.status).toBe('mfa_required');
    expect(l.headers.getSetCookie()).toHaveLength(0);
    expect((await raw('POST', '/auth/mfa/setup', { json: { challengeId: l.body.challengeId } })).status).toBe(410);
    expect((await raw('POST', '/auth/mfa/enable', { json: { challengeId: l.body.challengeId, code: '123456' } })).status).toBe(410);
    expect((await raw('POST', '/auth/mfa/verify', { json: { challengeId: 'A'.repeat(43), code: '123456' } })).status).toBe(410);
  });

  test('TOTP: codice già usato e codice di due passi fa rifiutati; sfida non riusabile; codice di recupero monouso', async ({ skip }) => {
    const s = await adminSession();
    if (!s) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
    expect(l.body?.status, show(l)).toBe('mfa_required');
    const ch = l.body.challengeId;
    const { rememberedAdminSecret } = await import('../src/v19.js');
    const secret = rememberedAdminSecret()!;
    const old = await raw('POST', '/auth/mfa/verify', { json: { challengeId: ch, code: totp(secret, -2) } });
    expect(code(old), show(old)).toBe('INVALID_CODE');
    const fresh = await freshCode(secret);
    const ok = await raw('POST', '/auth/mfa/verify', { json: { challengeId: ch, code: fresh.code } });
    expect(ok.status, show(ok)).toBe(200);
    const reuse = await raw('POST', '/auth/mfa/verify', { json: { challengeId: ch, code: fresh.code } });
    expect(reuse.status, show(reuse)).toBe(410);
    // stesso codice su una sfida nuova: rifiutato (passo già consumato)
    const l2 = await raw('POST', '/auth/login', { json: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
    const again = await raw('POST', '/auth/mfa/verify', { json: { challengeId: l2.body.challengeId, code: fresh.code } });
    expect(again.status, show(again)).toBe(401);
  });

  // Riprova T-157 (testo corretto): la prima versione controllava le altre sessioni dopo un'attivazione RIFIUTATA
  // (400), quando i fattori non cambiano e non c'è motivo di chiuderle. Comportamento sicuro atteso: senza password
  // o con la password sbagliata l'attivazione è rifiutata; dopo un'attivazione RIUSCITA tutte le altre sessioni
  // (e la vecchia sessione corrente) sono chiuse e resta solo quella nuova.
  test('[T-157 riprova] attivazione del secondo fattore dalla sessione: serve la password attuale; se riesce, le altre sessioni si chiudono', async ({ skip }) => {
    // Paolo: password provvisoria (le rotte /auth/* restano ammesse), secondo fattore non obbligatorio
    const a = await passwordLogin(EMAIL.paolo, TEMP_PASSWORD);
    const b = await passwordLogin(EMAIL.paolo, TEMP_PASSWORD);
    if (!isSession(a) || !isSession(b)) return skip('già con secondo fattore — ripetere dopo sec-env reset');
    const setup = await raw('POST', '/auth/mfa/setup', { cookie: a.cookie, csrf: a.csrf, json: {} });
    expect(setup.status, show(setup)).toBe(200);
    const secret = setup.body.secret as string;
    const noPassword = await raw('POST', '/auth/mfa/enable', { cookie: a.cookie, csrf: a.csrf, json: { code: totp(secret) } });
    expect(noPassword.status, show(noPassword)).toBe(400);
    const wrongPassword = await raw('POST', '/auth/mfa/enable', { cookie: a.cookie, csrf: a.csrf, json: { code: totp(secret), currentPassword: 'Non-e-la-password-1' } });
    expect(code(wrongPassword), show(wrongPassword)).toBe('INVALID_CURRENT_PASSWORD');
    // dopo i rifiuti i fattori non sono cambiati: l'altra sessione è ancora aperta (corretto)
    expect((await raw('GET', '/auth/session', { cookie: b.cookie })).status).toBe(200);
    const ok = await raw('POST', '/auth/mfa/enable', { cookie: a.cookie, csrf: a.csrf, json: { code: (await freshCode(secret)).code, currentPassword: TEMP_PASSWORD } });
    expect(ok.status, show(ok)).toBe(200);
    expect(ok.body.recoveryCodes?.length).toBeGreaterThan(0);
    const fresh = sessionCookieOf(ok);
    expect(fresh, 'nuova sessione dopo il cambio dei fattori').toBeTruthy();
    expect({
      otherSession: (await raw('GET', '/auth/session', { cookie: b.cookie })).status,
      oldCurrentSession: (await raw('GET', '/auth/session', { cookie: a.cookie })).status,
      newSession: (await raw('GET', '/auth/session', { cookie: fresh! })).status,
    }).toEqual({ otherSession: 401, oldCurrentSession: 401, newSession: 200 });
  });

  test('[DIFETTO T-158] l’amministratore azzera il PROPRIO secondo fattore (obbligatorio per il suo ruolo) senza password né codice', async ({ skip }) => {
    const s = await adminSession();
    if (!s) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    expect(s.body.mfa.required).toBe(true);
    const viaDisable = await raw('POST', '/auth/mfa/disable', { cookie: s.cookie, csrf: s.csrf, json: { password: DEMO_PASSWORD, code: '000000' } });
    expect(code(viaDisable), show(viaDisable)).toBe('MFA_REQUIRED');
    const self = await raw('POST', `/users/${ID.fserra}/mfa/reset`, { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(self.status, `azzeramento del proprio secondo fattore: ${show(self)}`).not.toBe(204);
  });
});

/* ==================================================================================================================== */
describe('[v19] A07/ASVS V7 Sessione', () => {
  test('cookie piantato prima dell’accesso ignorato (nuovo identificativo); un nuovo accesso chiude la sessione precedente del browser', async () => {
    const planted = `agh_session=${'A'.repeat(43)}`;
    const l = await raw('POST', '/auth/login', { cookie: planted, json: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
    expect(l.status, show(l)).toBe(200);
    const c = sessionCookieOf(l)!;
    expect(c).not.toBe(planted);
    const again = await raw('POST', '/auth/login', { cookie: c, json: { email: EMAIL.chiara, password: DEMO_PASSWORD } });
    expect(again.status).toBe(200);
    expect((await raw('GET', '/me', { cookie: c })).status).toBe(401);
  });

  test('due cookie di sessione diversi nella stessa richiesta (cookie tossing) → nessuna identità', async () => {
    const a = await passwordLogin(EMAIL.roberto);
    const b = await passwordLogin(EMAIL.chiara);
    if (!isSession(a) || !isSession(b)) throw new Error('accesso non riuscito');
    const r = await raw('GET', '/me', { headers: { cookie: `${a.cookie}; ${b.cookie}` } });
    expect(r.status, show(r)).toBe(401);
  });

  test('cookie + X-Demo-User: vale il cookie (nessuna identità mista); con la sola sessione l’header non cambia utente', async () => {
    const a = await passwordLogin(EMAIL.roberto);
    if (!isSession(a)) throw new Error('accesso non riuscito');
    const me = await raw('GET', '/me', { cookie: a.cookie, user: ID.fserra });
    if (await demoMode()) {
      expect(me.status, show(me)).toBe(200);
      expect(me.body.id).toBe(ID.roberto);
      expect(me.body.authMethod).toBe('password');
    } else expect(me.status).toBe(401);
  });

  test('invito → password scelta → sessioni; cambio password chiude le altre; collegamento non riusabile; invito di un altro tenant → 404', async ({ skip }) => {
    const admin = await adminSession();
    if (!admin) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const cross = await raw('POST', `/users/${ID.luca}/invite`, { cookie: admin.cookie, csrf: admin.csrf, json: {} });
    expect(cross.status, show(cross)).toBe(404);
    const inv = await raw('POST', `/users/${ID.davide}/invite`, { cookie: admin.cookie, csrf: admin.csrf, json: {} });
    expect(inv.status, show(inv)).toBe(200);
    const token = String(inv.body.link).split('/').pop()!;
    expect(token.length).toBeGreaterThanOrEqual(43);
    const pw = `Cavallo-Batteria-${randomUUID().slice(0, 8)}`;
    expect((await raw('POST', '/auth/password/reset', { json: { token, newPassword: pw } })).status).toBe(204);
    expect((await raw('POST', '/auth/password/reset', { json: { token, newPassword: pw + 'x' } })).status).toBe(404);
    const d1 = await passwordLogin(EMAIL.davide, pw);
    const d2 = await passwordLogin(EMAIL.davide, pw);
    if (!isSession(d1) || !isSession(d2)) throw new Error('accesso di Davide non riuscito');
    const ch = await raw('POST', '/auth/password/change', { cookie: d1.cookie, csrf: d1.csrf, json: { currentPassword: pw, newPassword: pw + '-Bis' } });
    expect(ch.status, show(ch)).toBe(204);
    expect((await raw('GET', '/me', { cookie: d1.cookie })).status).toBe(401);
    expect((await raw('GET', '/me', { cookie: d2.cookie })).status).toBe(401);
    const nc = sessionCookieOf(ch)!;
    expect((await raw('GET', '/me', { cookie: nc })).status).toBe(200);
    // disattivazione: la sessione si chiude subito
    expect((await raw('POST', `/users/${ID.davide}/disable`, { cookie: admin.cookie, csrf: admin.csrf, json: {} })).status).toBe(204);
    expect((await raw('GET', '/me', { cookie: nc })).status).toBe(401);
    // giro 28 (T-237): se Davide governa (ruolo dato da un file precedente) la riattivazione vale con la conferma di Roberto
    expect((await enableConfirmed(admin, ID.davide, '[SEC-TEST v19] rientro di Davide.')).active, 'Davide di nuovo attivo').toBe(true);
  });
});

/* ==================================================================================================================== */
describe('[v19] CSRF e origine (ASVS V3.5, cheat sheet CSRF)', () => {
  const probe = async (s: { cookie: string }, o: { csrf?: string; headers?: Record<string, string> }) =>
    raw('POST', '/auth/password/change', { cookie: s.cookie, csrf: o.csrf, headers: o.headers, json: { currentPassword: 'non-questa-password', newPassword: 'Nuova-Password-Lunga-99' } });

  test('senza token, con il token di un’altra sessione, con Origin estranea/null o Sec-Fetch-Site cross-site/same-site → 403 CSRF_INVALID', async () => {
    const a = await passwordLogin(EMAIL.roberto);
    const b = await passwordLogin(EMAIL.chiara);
    if (!isSession(a) || !isSession(b)) throw new Error('accesso non riuscito');
    const cases = [
      await probe(a, {}),
      await probe(a, { csrf: b.csrf }),
      await probe(a, { csrf: a.csrf, headers: { origin: 'https://evil.example' } }),
      await probe(a, { csrf: a.csrf, headers: { origin: 'null' } }),
      await probe(a, { csrf: a.csrf, headers: { 'sec-fetch-site': 'cross-site' } }),
      await probe(a, { csrf: a.csrf, headers: { 'sec-fetch-site': 'same-site' } }),
    ];
    for (const r of cases) expect(code(r), show(r)).toBe('CSRF_INVALID');
    const control = await probe(a, { csrf: a.csrf });
    expect(code(control), show(control)).toBe('INVALID_CURRENT_PASSWORD');
  });

  test('tipi di contenuto da form (text/plain, urlencoded) e metodi alternativi non passano', async () => {
    const a = await passwordLogin(EMAIL.roberto);
    if (!isSession(a)) throw new Error('accesso non riuscito');
    const tp = await raw('POST', '/auth/logout', { cookie: a.cookie, body: '{}', headers: { 'content-type': 'text/plain' } });
    expect(tp.status, show(tp)).toBe(403);
    const form = await raw('POST', '/auth/logout', { cookie: a.cookie, body: 'a=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect([403, 415]).toContain(form.status);
    expect((await raw('GET', '/auth/logout', { cookie: a.cookie, headers: { 'x-http-method-override': 'POST' } })).status).toBe(404);
    expect((await raw('GET', '/me', { cookie: a.cookie })).status).toBe(200);
  });

  test('login da un’altra origine → 403 (login CSRF)', async () => {
    const r = await raw('POST', '/auth/login', { json: { email: EMAIL.chiara, password: DEMO_PASSWORD }, headers: { origin: 'https://evil.example' } });
    expect(code(r), show(r)).toBe('CSRF_INVALID');
  });

  test('CORS: nessuna origine estranea ammessa, mai credenziali', async () => {
    const pre = await raw('OPTIONS', '/me', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-csrf-token,content-type' } });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    expect(pre.headers.get('access-control-allow-credentials')).toBeNull();
  });
});

/* ==================================================================================================================== */
describe('[v19] A01/API1 Autorizzazione per oggetto', () => {
  test('[DIFETTO T-159] il responsabile di un impiego scarica per ID l’allegato di una segnalazione su un impiego non suo (nascosto in elenco e storia)', async ({ skip }) => {
    if (!(await demoMode())) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const V = await alfaVendors();
    const up = await uploadVendorDoc(V.shared, ID.chiara, { purpose: 'event' });
    expect(up.status, show(up)).toBe(201);
    const docId = up.body.documentId;
    const ev = await raw('POST', '/vendor-events', {
      user: ID.chiara,
      json: { vendorId: V.shared, systemId: ID.sysLaura, occurredAt: '2026-11-29T10:00:00.000Z', what: '[SEC-TEST v19] disservizio con dati personali', changeWithoutNotice: false, personalDataInvolved: 'yes', documentIds: [docId] },
    });
    expect(ev.status, show(ev)).toBe(201);
    const list = await raw('GET', `/vendors/${V.shared}/documents`, { user: ID.marco });
    expect(list.status).toBe(200);
    expect(list.body.some((d: any) => d.id === docId)).toBe(false);
    const dl = await raw('GET', `/vendor-documents/${docId}/file`, { user: ID.marco });
    expect(dl.status, `download dell'allegato altrui: ${dl.status}`).toBe(404);
  });

  test('documentIds nelle segnalazioni: documento di un altro fornitore o inesistente → 400 documentIds', async ({ skip }) => {
    if (!(await demoMode())) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const V = await alfaVendors();
    const other = await uploadVendorDoc(V.other, ID.chiara, { purpose: 'event' });
    expect(other.status, show(other)).toBe(201);
    for (const docId of [other.body.documentId, randomUUID()]) {
      const r = await raw('POST', '/vendor-events', {
        user: ID.chiara,
        json: { vendorId: V.shared, systemId: ID.sysLaura, occurredAt: '2026-11-29T10:00:00.000Z', what: '[SEC-TEST v19] allegato estraneo', changeWithoutNotice: false, personalDataInvolved: 'no', documentIds: [docId] },
      });
      expect(r.status, show(r)).toBe(400);
      expect(r.body.error.details.field).toBe('documentIds');
    }
  });

  test('fornitori 0.9.2 da un altro tenant (presidio attivo anche lì): storia, documenti, file, dettaglio → 404', async ({ skip }) => {
    if (!(await demoMode())) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    if (!(await moduleStates(ID.anna)).vendors) await setModuleConfirmed(ID.anna, 'vendors', true);
    const V = await alfaVendors();
    const vendorBeta = await betaVendor();
    const up = await uploadVendorDoc(V.shared, ID.chiara);
    expect(up.status).toBe(201);
    for (const p of [`/vendors/${V.shared}/history`, `/vendors/${V.shared}/documents`, `/vendors/${V.shared}`, `/vendor-documents/${up.body.documentId}/file`]) {
      const r = await raw('GET', p, { user: ID.anna });
      expect(r.status, `${p}: ${show(r)}`).toBe(404);
    }
    const beta = await uploadVendorDoc(vendorBeta, ID.irene);
    expect(beta.status, show(beta)).toBe(201);
    expect((await raw('GET', `/vendor-documents/${beta.body.documentId}/file`, { user: ID.chiara })).status).toBe(404);
  });

  test('scansione BOLA: oggetti di Alfa letti con il CAIO e l’auditor di Beta → mai 200', async ({ skip }) => {
    if (!(await demoMode())) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const ids: string[] = [];
    const listOf = async (p: string) => {
      const r = await raw('GET', p, { user: ID.fserra });
      const arr = Array.isArray(r.body) ? r.body : r.body?.items ?? r.body?.tasks ?? [];
      return arr.slice(0, 3).map((x: any) => x.id ?? x.taskId).filter(Boolean) as string[];
    };
    for (const id of await listOf('/systems')) ids.push(`/systems/${id}`, `/systems/${id}/audit-trail`);
    for (const id of await listOf('/tasks')) ids.push(`/tasks/${id}`);
    for (const id of await listOf('/incidents?status=all')) ids.push(`/incidents/${id}`);
    for (const id of await listOf('/actions?filter=all')) ids.push(`/actions/${id}`);
    for (const id of await listOf('/vendors')) ids.push(`/vendors/${id}`, `/vendors/${id}/history`, `/vendors/${id}/documents`);
    expect(ids.length).toBeGreaterThan(5);
    const leaks: string[] = [];
    for (const p of ids) for (const u of [ID.anna, ID.nicola]) {
      const r = await raw('GET', p, { user: u });
      if (r.status === 200) leaks.push(`${u.slice(-3)} ${p}`);
    }
    expect(leaks).toEqual([]);
  });

  test('amministrazione degli accessi: utente demo, non amministratore e amministratore di un altro tenant non agiscono', async () => {
    if (await demoMode()) expect((await raw('POST', `/users/${ID.chiara}/disable`, { user: ID.fserra, json: {} })).status).toBe(403);
    const chiara = await passwordLogin(EMAIL.chiara);
    if (!isSession(chiara)) throw new Error('accesso non riuscito');
    for (const p of [`/users/${ID.roberto}/invite`, `/users/${ID.roberto}/disable`, `/users/${ID.roberto}/mfa/reset`]) {
      const r = await raw('POST', p, { cookie: chiara.cookie, csrf: chiara.csrf, json: {} });
      expect(r.status, `${p}: ${show(r)}`).toBe(403);
    }
  });
});

/* ==================================================================================================================== */
describe('[v19] A02/A05/A10 Configurazione, errori, intestazioni', () => {
  test('[DIFETTO T-160] senza NODE_ENV la configurazione si apre: modalità dimostrativa accesa e cookie non Secure (fail-open)', async () => {
    // import diretto del modulo di configurazione del backend, SENZA leggere backend/.env
    process.env.DOTENV_CONFIG_PATH = 'C:/nonexistent-agh-v19/.env';
    const keys = ['NODE_ENV', 'AUTH_MODE', 'AUTH_DEMO_MODE', 'AUTH_MFA_ENCRYPTION_KEY', 'AUTH_COOKIE_SECURE', 'HOST'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      const configPath = new URL('../../backend/src/config.ts', import.meta.url).href;
      const cfgMod: any = await import(/* @vite-ignore */ configPath);
      for (const k of keys) delete process.env[k];
      const noEnv = cfgMod.loadConfig();
      process.env.NODE_ENV = 'staging';
      process.env.AUTH_MFA_ENCRYPTION_KEY = 'a'.repeat(64);
      const staging = cfgMod.loadConfig();
      expect({ demoWithoutNodeEnv: cfgMod.isDemoAuthEnabled(noEnv), secureCookieInStaging: staging.auth.cookieSecure }).toEqual({ demoWithoutNodeEnv: false, secureCookieInStaging: true });
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  test('[DIFETTO T-161] JSON annidato 100000 livelli (200 KB) → 500 (stack overflow nel controllo dei caratteri di controllo) invece di 400', async () => {
    const r = await raw('POST', '/auth/login', { body: '['.repeat(100_000) + ']'.repeat(100_000), headers: { 'content-type': 'application/json' } });
    expect(r.status, show(r)).toBe(400);
  });

  test('__proto__ e JSON malformato → 400 senza dettagli interni; nessuna traccia dello stack', async () => {
    for (const body of ['{"__proto__":{"isAdmin":true},"email":"a@b.c","password":"x"}', '{rotto', '{"constructor":{"prototype":{"x":1}}}']) {
      const r = await raw('POST', '/auth/login', { body, headers: { 'content-type': 'application/json' } });
      expect(r.status, show(r)).toBe(400);
      expect(r.text).not.toMatch(/at \w+ \(|node_modules|\.ts:\d+/);
    }
  });

  test('intestazioni delle risposte API: nosniff, no-store, frame DENY, no-referrer, nessun X-Powered-By', async () => {
    const r = await raw('GET', '/auth/config');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('x-powered-by')).toBeNull();
  });

  test('endpoint di debug o documentazione non esposti', async () => {
    const root = config.baseUrl.replace(/\/api\/v1$/, '');
    for (const p of ['/docs', '/documentation', '/openapi.json', '/swagger', '/metrics', '/debug', '/.env', '/status']) {
      const r = await fetch(root + p);
      expect(r.status, p).toBe(404);
    }
  });

  test('modalità dimostrativa spenta: X-Demo-User → 401 ovunque e /demo-users assente (solo se l’istanza è senza demo)', async ({ skip }) => {
    if (await demoMode()) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    expect((await raw('GET', '/demo-users')).status).toBe(404);
    for (const p of ['/me', '/auth/config', '/systems']) expect((await raw('GET', p, { user: ID.fserra })).status).toBe(401);
  });
});

/* ==================================================================================================================== */
describe('[v19] A05/ASVS V5 File', () => {
  test('nome file con percorso, virgolette e a capo: Content-Disposition ripulita, nessuna intestazione iniettata; polyglot PDF/HTML servito come allegato nosniff', async ({ skip }) => {
    if (!(await demoMode())) return skip("prerequisito assente (modalità dimostrativa o sessione amministratore) — ripetere dopo sec-env reset");
    const V = await alfaVendors();
    const tricky = await uploadVendorDoc(V.shared, ID.chiara, {}, { name: '..\\..\\evil".pdf\r\nX-Injected: 1' });
    expect(tricky.status, show(tricky)).toBe(201);
    const t = await raw('GET', `/vendor-documents/${tricky.body.documentId}/file`, { user: ID.chiara });
    expect(t.headers.get('x-injected')).toBeNull();
    expect(t.headers.get('content-disposition')).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"$/);
    const poly = await uploadVendorDoc(V.shared, ID.chiara, {}, { name: 'poly.pdf', content: '%PDF-1.4\n<html><script>alert(document.domain)</script></html>\n%%EOF' });
    if (poly.status === 201) {
      const p = await raw('GET', `/vendor-documents/${poly.body.documentId}/file`, { user: ID.chiara });
      expect(p.headers.get('content-type')).toBe('application/pdf');
      expect(p.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(p.headers.get('x-content-type-options')).toBe('nosniff');
    }
    const html = await uploadVendorDoc(V.shared, ID.chiara, {}, { name: 'a.html', content: '<html><script>alert(1)</script></html>', type: 'text/html' });
    expect(html.status).toBe(415);
  });
});

void sessionOf;
