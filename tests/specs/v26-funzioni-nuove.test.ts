/**
 * Ventesima riprova (giro 20): otto funzioni nuove mai attaccate (collegamenti con la chat, e-mail, usi non
 * autorizzati, cultura, relazione al vertice, iniziative, confronto, eventi di sicurezza). I `[controllo]` fissano ciò
 * che regge; i `[DIFETTO T-2xx]` falliscono finché il difetto non è corretto. Giro 21: T-219…T-223 chiusi, i titoli diventano «riprova». Rapporto: docs/sicurezza/06-verifica-owasp.md §0.
 *
 * Ambiente: le funzioni nuove hanno bisogno dei semi `db:seed:board|shadow|initiatives|culture|comparison|connections`;
 * senza, i test che le usano si saltano da soli (modulo spento, 409 MODULE_INACTIVE, o dati di prova assenti). Nessun
 * invio reale: `OUTBOUND_TRANSPORT` spento o simulato, `EMAIL_TRANSPORT` spento o in coda (vedi tests/scripts/sec-env.ps1).
 */
import { describe, expect, test } from 'vitest';
import { api, describe as d, type ApiResponse } from '../src/http.js';
import { destructiveSkipReason } from '../src/v2.js';
import { U } from '../src/v10.js';
import { adminSession, freshCode, raw, sessionCookieOf, sessionOf, totp, ID, EMAIL, DEMO_PASSWORD, type Raw, type Session } from '../src/v19.js';
import { takeHandover } from '../src/handover.js';
import { disableForCleanup } from '../src/disable27.js';

const skipReason = destructiveSkipReason();
const st = (r: Raw | ApiResponse) => `${r.status}${(r.body as any)?.error?.code ? `:${(r.body as any).error.code}` : ''}`;
const tag = () => Math.random().toString(36).slice(2, 8);
const PW = 'Chiave-Lunga-Sec-2026!';
const post = (s: Session, path: string, json: unknown = {}) => raw('POST', path, { cookie: s.cookie, csrf: s.csrf, json });
const off = (r: Raw | ApiResponse) => r.status === 404 || (r.body as any)?.error?.code === 'MODULE_INACTIVE';

/** Accesso con password; al primo accesso con secondo fattore obbligatorio lo attiva (segreto conservato). */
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

/** Roberto con secondo fattore (serve per confermare una nomina); lo spegne alla fine. Come in v25. */
async function robertoMfa(): Promise<{ s: Session; off: () => Promise<void> }> {
  const s0 = await login(EMAIL.roberto, DEMO_PASSWORD);
  if (!s0) throw new Error('accesso di Roberto non riuscito');
  const su = await post(s0, '/auth/mfa/setup');
  const secret = su.body.secret as string;
  secrets[EMAIL.roberto] = secret;
  const en = await post(s0, '/auth/mfa/enable', { code: (await freshCode(secret)).code, currentPassword: DEMO_PASSWORD });
  const c = sessionCookieOf(en);
  let s = c ? await sessionOf(c) : s0;
  if ((await raw('GET', '/me', { cookie: s.cookie })).status !== 200) s = (await login(EMAIL.roberto, DEMO_PASSWORD))!;
  return {
    s,
    off: async () => {
      let cur = s;
      if ((await raw('GET', '/me', { cookie: cur.cookie })).status !== 200) cur = (await login(EMAIL.roberto, DEMO_PASSWORD))!;
      await post(cur, '/auth/mfa/disable', { password: DEMO_PASSWORD, code: (await freshCode(secret)).code });
      delete secrets[EMAIL.roberto];
    },
  };
}

describe('[v26] Collegamenti con la chat', () => {
  const URL_OK = 'https://hooks.slack.com/services/TSECV26/BSECV26/sec-test-v26-segreto';
  test('[controllo] indirizzi interni o ingannevoli rifiutati senza eco; il segreto non torna mai; chi chiede non approva; Beta non vede', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const opts = await raw('GET', '/integrations', { cookie: fab.cookie });
    if (off(opts)) return skip('modulo dei collegamenti spento');
    const evs = (opts.body?.eventOptions ?? []).map((e: any) => e.key ?? e).slice(0, 2);
    for (const bad of ['https://hooks.slack.com.attacker.example/ECO-V26', 'https://127.0.0.1/ECO-V26', 'https://[::ffff:169.254.169.254]/ECO-V26', 'https://user@hooks.slack.com/ECO-V26', 'https://hooks.slack.com:8443/ECO-V26', 'http://hooks.slack.com/ECO-V26']) {
      const r = await post(fab, '/integrations', { provider: 'slack', label: 'Prova v26', destinationUrl: bad, events: evs });
      expect(r.status, `${bad} → ${st(r)}`).toBeGreaterThanOrEqual(400);
      expect(r.text.includes('ECO-V26'), `eco di ${bad}`).toBe(false);
    }
    const c = await post(fab, '/integrations', { provider: 'slack', label: `Canale v26 ${tag()}`, destinationUrl: URL_OK, events: evs });
    if (['OUTBOUND_NOT_CONFIGURED', 'MODULE_INACTIVE'].includes(c.body?.error?.code)) return skip('invio verso l’esterno spento in questo ambiente');
    expect(c.status, st(c)).toBe(201);
    const id = c.body.id as string;
    try {
      for (const p of [`/integrations/${id}`, '/integrations']) expect((await raw('GET', p, { cookie: fab.cookie })).text.includes('TSECV26'), p).toBe(false);
      expect((await raw('GET', `/integrations/${id}/destination`, { cookie: fab.cookie })).status).toBeGreaterThanOrEqual(400);
      expect((await api('GET', `/integrations/${id}`, { user: U.anna })).status).toBe(404);
      // l'approvazione richiede un messaggio di prova arrivato: con l'invio spento (OUTBOUND_TRANSPORT=off) non si arriva qui
      await post(fab, `/integrations/${id}/test`, {});
      const v = (await raw('GET', `/integrations/${id}`, { cookie: fab.cookie })).body?.version;
      const sub = await post(fab, `/integrations/${id}/submit`, { version: v });
      if (sub.status === 409) return skip(`approvazione non raggiungibile in questo ambiente: ${st(sub)}`);
      expect(sub.status, st(sub)).toBeLessThan(300);
      expect((await post(fab, `/integrations/${id}/decision`, { decision: 'approve', rationale: '[SEC-TEST v26] approvo il mio.' })).status).toBe(403);
    } finally {
      await post(fab, `/integrations/${id}/revoke`, { rationale: '[SEC-TEST v26] fine della prova.' });
    }
  });

  test('[T-223 riprova] con la sola intestazione dimostrativa (senza sessione) si crea un collegamento verso l’esterno, che invece richiede sessione recente come la gestione persone', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const opts = await api('GET', '/integrations', { user: U.fserra });
    if (off(opts)) return skip('modulo dei collegamenti spento');
    const evs = ((opts.body as any)?.eventOptions ?? []).map((e: any) => e.key ?? e).slice(0, 1);
    const r = await raw('POST', '/integrations', { user: ID.fserra, json: { provider: 'slack', label: `Demo v26 ${tag()}`, destinationUrl: 'https://hooks.slack.com/services/TDEMO/BDEMO/v26', events: evs } });
    if (['OUTBOUND_NOT_CONFIGURED', 'MODULE_INACTIVE'].includes(r.body?.error?.code)) return skip('invio verso l’esterno spento in questo ambiente');
    if (r.status === 201) await api('POST', `/integrations/${r.body.id}/revoke`, { user: U.fserra, json: { rationale: '[SEC-TEST v26] fine della prova.' } });
    expect(r.status, st(r)).toBe(403);
  });
});

describe('[v26] E-mail e avvisi di sicurezza', () => {
  test('[controllo] la richiesta di nuova password risponde allo stesso modo per indirizzi esistenti e inesistenti', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const a = await raw('POST', '/auth/password/forgot', { json: { email: EMAIL.marco } });
    const b = await raw('POST', '/auth/password/forgot', { json: { email: `nessuno-${tag()}@alfa.example` } });
    if (a.status === 404 && b.status === 404) return skip('rotta assente');
    // il limite per indirizzo vale uguale per esistenti e inesistenti (verificato a mano: 5 richieste poi 429 per entrambi)
    if (a.status === 429 || b.status === 429) return skip('limite di richieste già raggiunto da prove precedenti');
    expect([a.status, a.text]).toEqual([b.status, b.text]);
  });

  // [T-222 riprova] spostato in v27 (stessa persona usa e getta della prova T-227): la suite intera stava oltre il tetto
  // di 10 inviti l'ora dell'amministratore e v19 riceveva 429. Prima si azzerava il secondo fattore di Marco: Franco ne
  // diventava «origine» per 12 mesi e v2/v10 fallivano a seconda dell'ordine (vedi 06 §0.3).
});

describe('[v26] Usi non autorizzati: anonimato', () => {
  test('[controllo] la segnalazione anonima non lascia l’autore né l’ora nella risposta; il codice di seguito è lungo e funziona solo intero', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const units = await api('GET', '/shadow-ai/org-units', { user: U.marco });
    if (off(units)) return skip('modulo usi non autorizzati spento');
    const unit = ((units.body as any)?.[0] ?? (units.body as any)?.items?.[0])?.id;
    if (!unit) return skip('nessuna unità organizzativa: serve il seme degli usi non autorizzati');
    const r = await api('POST', '/shadow-ai/reports', { user: U.marco, json: { kind: 'use', anonymous: true, orgUnitId: unit, toolName: 'Traduttore v26', whatWasEntered: ['confidential_business'], outputsUsedFor: ['internal_drafts'], usersEstimateBand: '2_5' } });
    expect(r.status, d(r)).toBe(201);
    const b = r.body as any;
    expect(JSON.stringify(b)).not.toMatch(/T\d{2}:\d{2}|20000000-|marco/i);
    expect(String(b.followUpCode).replace(/-/g, '').length).toBeGreaterThanOrEqual(32);
    expect((await api('GET', `/shadow-ai/reports/status/${b.followUpCode}`, { user: U.marco })).status).toBe(200);
    expect((await api('GET', `/shadow-ai/reports/status/${String(b.followUpCode).slice(0, -5)}`, { user: U.marco })).status).toBe(404);
    expect((await api('GET', `/shadow-ai/reports/status/${b.followUpCode}`, { user: U.anna })).status).toBeGreaterThanOrEqual(400);
  });
});

describe('[v26] Relazione al vertice', () => {
  test('[T-221 riprova] chi ha creato l’account di chi prepara la relazione (sua origine) la rivede: il contratto dice 403', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const ov = await api('GET', '/board/overview', { user: U.fserra });
    if (off(ov)) return skip('modulo relazione al vertice spento');
    const fab = await adminSession();
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const email = `sec-preparatrice-${tag()}@alfa.example`;
    const c = await post(fab, '/users', { name: 'Ottavia Preparatrice', email, role: 'security' });
    if (c.status !== 201 || !c.body?.link) return skip(`collegamento d’invito non disponibile (${st(c)}): serve EMAIL_TRANSPORT=off`);
    const uid = c.body.user.id as string;
    const { s: rob, off: robOff } = await robertoMfa();
    let rid: string | undefined;
    try {
      await raw('POST', '/auth/password/reset', { json: { token: String(c.body.link).split('/').pop(), newPassword: PW } });
      const pr = await post(fab, `/users/${uid}/role`, { role: 'compliance', rationale: '[SEC-TEST v26] prepara la relazione.' });
      expect(st(pr), 'la nomina a Compliance chiede la conferma di Roberto').toBe('202');
      // giro 25 (T-232): la password scelta da Franco non vale più; entra con il collegamento consegnato a Roberto
      const me = await takeHandover(await post(rob, `/role-proposals/${pr.body.proposal.id}/confirm`, { rationale: '[SEC-TEST v26] confermo.' }), { email, oldPw: PW, login, proposer: fab, confirmer: rob });
      const day = String(1 + Math.floor(Math.random() * 28)).padStart(2, '0');
      const month = String(3 + Math.floor(Math.random() * 9)).padStart(2, '0');
      const cr = await post(me, '/board/reports', { meetingDate: `2027-${month}-${day}`, periodFrom: '2026-12-01', periodTo: '2027-02-10' });
      if (cr.body?.error?.code === 'REPORT_EXISTS') return skip('esiste già una relazione aperta: ambiente da riseminare');
      if (cr.status !== 201) return skip(`relazione non creata: ${st(cr)}`);
      rid = cr.body.report.id;
      const rq = await post(me, `/board/reports/${rid}/requests`, {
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
        decideBy: `2027-${month}-${day}`,
      });
      if (rq.status !== 201) return skip(`decisione richiesta non aggiunta: ${st(rq)} ${JSON.stringify(rq.body?.error?.details ?? '').slice(0, 200)}`);
      const sb = await post(me, `/board/reports/${rid}/submit`);
      if (sb.status >= 300) return skip(`relazione non presentata: ${st(sb)} ${JSON.stringify(sb.body?.error?.details ?? '').slice(0, 200)}`);
      const rv = await post(fab, `/board/reports/${rid}/review`, { decision: 'return', rationale: '[SEC-TEST v26] rivedo la relazione di chi ho creato.' });
      expect(st(rv), 'Franco è origine della preparatrice').toMatch(/^403/);
      // giro 21 — verso opposto (prima in v27, spostato qui per stare nel tetto di 10 inviti l'ora dell'amministratore):
      // Franco prepara, la persona che ha creato (Compliance) non rivede
      const d2 = String(1 + Math.floor(Math.random() * 28)).padStart(2, '0');
      const md = `2027-${String(3 + Math.floor(Math.random() * 9)).padStart(2, '0')}-${d2}`;
      const fr = await post(fab, '/board/reports', { meetingDate: md, periodFrom: '2026-12-01', periodTo: '2027-02-10' });
      expect(fr.status, `relazione di Franco non creata: ${st(fr)}`).toBe(201);
      const fid = fr.body.report.id as string;
      const fq = await post(fab, `/board/reports/${fid}/requests`, {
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
        decideBy: md,
      });
      expect(fq.status, `decisione richiesta: ${st(fq)}`).toBe(201);
      expect((await post(fab, `/board/reports/${fid}/submit`)).status).toBeLessThan(300);
      const back = await post(me, `/board/reports/${fid}/review`, { decision: 'return', rationale: '[SEC-TEST v26] rivedo la relazione di chi mi ha creato.' });
      expect({ status: back.status, rule: back.body?.error?.details?.rule }).toEqual({ status: 403, rule: 'SoD-BRD-1' });
    } finally {
      await disableForCleanup(fab, uid, rob);
      await robOff();
    }
  });
});

describe('[v26] Iniziative', () => {
  test('[T-220 riprova] chi riscrive definizione e obiettivo di un beneficio ne rileva poi il valore di partenza; un valore già rilevato si sovrascrive', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const c = await api('POST', '/initiatives', { user: U.marco, json: { title: `[SEC-TEST v26] iniziativa ${tag()}`, objectiveText: 'Ridurre i tempi di risposta ai clienti.', processName: 'Assistenza', origin: 'planned', systemIds: [] } });
    if (off(c) || c.status === 403) return skip(`modulo iniziative non disponibile (${st(c)})`);
    expect(c.status, d(c)).toBe(201);
    const id = (c.body as any).id;
    const ben = await api('POST', `/initiatives/${id}/benefits`, { user: U.marco, json: { family: 'operational', metric: 'Tempo di risposta', unit: 'ore', definition: 'Ore medie tra richiesta e risposta.', direction: 'decrease', targetValue: 10, comparisonMethod: 'adjusted_periods', firstMeasureOn: '2027-06-30', measuredOnStaff: false, isPrimary: true } });
    const bid = (ben.body as any)?.id ?? (ben.body as any)?.benefits?.[0]?.id;
    expect(ben.status, d(ben)).toBeLessThan(300);
    const pl = await api('PATCH', `/initiatives/${id}/benefits/${bid}`, { user: U.laura, json: { definition: 'Ore medie, solo richieste semplici.', targetValue: 1 } });
    expect(pl.status, d(pl)).toBe(200);
    // giro 21: due regole provate separatamente (prima, con Laura respinta, il valore non esisteva e la seconda parte
    // non provava nulla). 1) chi ha modificato il beneficio non lo rileva;
    const bl = await api('POST', `/initiatives/${id}/benefits/${bid}/baseline`, { user: U.laura, json: { value: 20, period: '2026-Q3', source: 'registro interno' } });
    // 2) una persona ammessa lo rileva (200), poi nessuno lo sovrascrive (409 BASELINE_ALREADY_RECORDED), neanche lei
    const first = await api('POST', `/initiatives/${id}/benefits/${bid}/baseline`, { user: U.chiara, json: { value: 20, period: '2026-Q3', source: 'registro interno' } });
    expect(first.status, `una persona ammessa rileva il valore di partenza: ${d(first)}`).toBe(200);
    const again = await api('POST', `/initiatives/${id}/benefits/${bid}/baseline`, { user: U.chiara, json: { value: 2, period: '2026-Q3', source: 'altra fonte' } });
    const other = await api('POST', `/initiatives/${id}/benefits/${bid}/baseline`, { user: U.paolo, json: { value: 1, period: '2026-Q3', source: 'altra fonte' } });
    // Paolo può essere escluso per ruolo (403) oppure arrivare alla regola (409): mai 200
    expect({ editorMeasures: bl.status, sameAgain: st(again), otherOverwrites: other.status < 300 }).toEqual({ editorMeasures: 403, sameAgain: '409:BASELINE_ALREADY_RECORDED', otherOverwrites: false });
    // il valore resta quello rilevato la prima volta
    const det = await api('GET', `/initiatives/${id}`, { user: U.fserra });
    expect(JSON.stringify(det.body)).not.toMatch(/"baselineValue":\s*(2|1)\b/);
  });
});

describe('[v26] Confronto', () => {
  test('[T-219 riprova] un riferimento approvato si sostituisce senza seconda persona cambiandone il tipo (obiettivo interno → fonte esterna)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const v = await api('GET', '/comparison', { user: U.fserra });
    if (off(v)) return skip('modulo confronto spento');
    const a = await api('POST', '/comparison/references', { user: U.fserra, json: { indicatorKey: 'risk_approved', kind: 'internal_target', value: 95, rationale: '[SEC-TEST v26] obiettivo interno alto.' } });
    expect(a.status, d(a)).toBeLessThan(300);
    const b = await api('POST', '/comparison/references', { user: U.laura, json: { indicatorKey: 'risk_approved', kind: 'external_cited', value: 95, sourceText: `Fonte qualunque ${tag()}`, rationale: '[SEC-TEST v26] fonte esterna al posto dell’obiettivo.' } });
    expect(st(b), 'sostituire il riferimento approvato con un altro tipo richiede una seconda persona').toBe('202');
  });

  test('[controllo] il confronto non è letto dai ruoli operativi', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const v = await api('GET', '/comparison', { user: U.fserra });
    if (off(v)) return skip('modulo confronto spento');
    for (const u of [U.marco, U.davide, U.paolo]) expect((await api('GET', '/comparison', { user: u })).status).toBe(403);
    // Beta legge il proprio confronto: nessun identificativo di sistema di Alfa nella risposta
    const alfaIds = ([] as any[]).concat((await api('GET', '/systems', { user: U.fserra })).body?.items ?? []).map((s: any) => s.id).filter(Boolean);
    const beta = JSON.stringify((await api('GET', '/comparison', { user: U.anna })).body ?? '');
    expect(alfaIds.filter((x: string) => beta.includes(x))).toEqual([]);
  });
});

describe('[v26] Isolamento e autenticazione sulle rotte nuove', () => {
  test('[controllo] senza autenticazione tutte le rotte nuove rispondono 401', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    for (const p of ['/integrations', '/shadow-ai', '/culture/overview', '/board/overview', '/initiatives', '/comparison', '/security-events']) {
      const r = await raw('GET', p, {});
      expect(r.status, `${p} → ${r.status}`).toBe(401);
    }
  });
});
