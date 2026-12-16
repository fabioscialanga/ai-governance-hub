/**
 * Ventiduesima riprova (giro 22: migrazione 0052, contratti 0.24.0, auth-0.1.14, conf-0.1.2, col-0.1.2, audit-0.10.4):
 * attacchi dall'esterno sulle correzioni T-223 (residuo), T-225, T-228. T-226 e T-227 sono in v27, T-225 in v23.
 * I `[controllo]` fissano ciò che regge; i `[DIFETTO T-2xx]` falliscono finché il difetto c'è. Rapporto: 06 §0.
 *
 * Ambiente: istanza 3100 con TUTTI i moduli seminati (sec-env.ps1 seed, predefinito dal giro 22).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { api, type ApiResponse } from '../src/http.js';
import { destructiveSkipReason } from '../src/v2.js';
import { U } from '../src/v10.js';
import { adminSession, freshCode, raw, sessionCookieOf, sessionOf, totp, EMAIL, DEMO_PASSWORD, type Raw, type Session } from '../src/v19.js';
import { takeHandover } from '../src/handover.js';
import { confirmAsRoberto, disableForCleanup } from '../src/disable27.js';
import { newSession, drive, submit, honestHR, HR_STORY, cleanupSessions } from '../src/wizard.js';
import { createSystem } from '../src/fixtures.js';

const skipReason = destructiveSkipReason();
const st = (r: Raw | ApiResponse) => `${r.status}${(r.body as any)?.error?.code ? `:${(r.body as any).error.code}` : ''}`;
const reason = (r: Raw | ApiResponse) => (r.body as any)?.error?.details?.reason as string | undefined;
const R = (s: string) => `[SEC-TEST v28] ${s}`;

describe('[v28] Collegamenti: residuo di T-223', () => {
  test('[T-223 riprova] la decisione su un collegamento (approvare o non approvare) con la sola intestazione dimostrativa → 403 session_required, da /integrations e da /tasks; il collegamento resta in attesa', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    const list = await api('GET', '/integrations', { user: U.paolo });
    if (list.status === 404 || (list.body as any)?.moduleActive === false) return skip('modulo collegamenti spento');
    const waiting = ((list.body as any)?.items ?? []).find((x: any) => x.status === 'awaiting_approval' && x.approvalTaskId);
    if (!waiting) return skip('nessun collegamento in attesa di approvazione: ripetere dopo sec-env seed');
    const out = {
      approveRoute: await api('POST', `/integrations/${waiting.id}/decision`, { user: U.paolo, json: { decision: 'approve', rationale: R('approvo con la sola intestazione.') } }),
      rejectRoute: await api('POST', `/integrations/${waiting.id}/decision`, { user: U.paolo, json: { decision: 'reject', rationale: R('non approvo con la sola intestazione.') } }),
      approveTask: await api('POST', `/tasks/${waiting.approvalTaskId}/decision`, { user: U.paolo, json: { action: 'approve', rationale: R('approvo dall’attività con la sola intestazione.') } }),
      rejectTask: await api('POST', `/tasks/${waiting.approvalTaskId}/decision`, { user: U.paolo, json: { action: 'reject', rationale: R('non approvo dall’attività con la sola intestazione.') } }),
    };
    const seen = Object.fromEntries(Object.entries(out).map(([k, r]) => [k, `${st(r)}${reason(r) ? `:${reason(r)}` : ''}`]));
    for (const [k, v] of Object.entries(seen)) expect(v, `${k}: ${JSON.stringify((out as any)[k].body?.error ?? {}).slice(0, 200)}`).toMatch(/^(403:FORBIDDEN:session_required|400:VALIDATION_ERROR)$/);
    // almeno una via per rotta deve essere un 403 session_required (il 400 è ammesso solo per un'azione non prevista)
    expect([seen.approveRoute, seen.approveTask].every((v) => v === '403:FORBIDDEN:session_required'), JSON.stringify(seen)).toBe(true);
    const after = ((await api('GET', '/integrations', { user: U.paolo })).body as any)?.items?.find((x: any) => x.id === waiting.id);
    expect(after?.status).toBe('awaiting_approval');
  });
});

/* ==================================================================================================================== */
/**
 * T-229 (Alta, giro 22): in alcuni atti chi riceve la decisione e chi può prenderla sono scelti escludendo solo chi chiede
 * (o compila, o dichiara), SENZA le origini. Una «creatura» dell'amministratore (creata da lui, nominata Compliance con la
 * conferma di una seconda persona che non sa altro, nome scelto per venire primo in ordine alfabetico) riceve la
 * decisione e la prende. Giro 23: corretto alla radice (pickDecider con le origini, SoD-ORI-1); i test sono diventati «riprova».
 * Atteso dopo la correzione: la decisione NON va alla creatura, e se la creatura prova a decidere → 403.
 */
const PW = 'Chiave-Lunga-Sec-2026!';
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
const post = (s: Session, path: string, json: unknown = {}) => raw('POST', path, { cookie: s.cookie, csrf: s.csrf, json });

let fab: Session | null = null;
let creature: { id: string; email: string; s: Session } | null = null;
let setupSkip: string | undefined;

/** Il compito più recente della creatura con la categoria data (o null). */
async function creatureTask(category: string): Promise<any | null> {
  const t = (await api('GET', '/tasks', { user: creature!.id, query: { filter: 'todo', limit: 100 } })).body as any[];
  return (Array.isArray(t) ? t : []).find((x) => x.category === category) ?? null;
}
/** Esito osservato: la decisione è arrivata alla creatura? e se la creatura prova a decidere, che cosa risponde? */
async function attempt(taskId: string | null | undefined, assignee: string | null | undefined, body: Record<string, unknown>) {
  const d = taskId ? await post(creature!.s, `/tasks/${taskId}/decision`, body) : null;
  return { assignedToCreature: assignee === creature!.id, creatureDecision: d ? d.status : 'nessuna attività' };
}

describe('[v28] T-229: le «creature» dell’amministratore decidono dove la regola ignora le origini', () => {
  beforeAll(async () => {
    if (skipReason) { setupSkip = skipReason; return; }
    fab = await adminSession();
    if (!fab) { setupSkip = 'sessione dell’amministratore non disponibile'; return; }
    const email = `sec-aabel-${Math.random().toString(36).slice(2, 7)}@alfa.example`;
    // nome scelto per venire primo tra i Compliance (la scelta automatica va al primo per nome non escluso)
    const c = await post(fab, '/users', { name: 'Aabel Aabati', email, role: 'security' });
    if (c.status !== 201 || !c.body?.link) { setupSkip = `collegamento d’invito non disponibile (${st(c)}): serve EMAIL_TRANSPORT=off`; return; }
    await raw('POST', '/auth/password/reset', { json: { token: String(c.body.link).split('/').pop(), newPassword: PW } });
    // Roberto conferma la nomina a Compliance (con il secondo fattore, poi spento)
    const r0 = await login(EMAIL.roberto, DEMO_PASSWORD);
    const su = await post(r0!, '/auth/mfa/setup');
    const en = await post(r0!, '/auth/mfa/enable', { code: (await freshCode(su.body.secret)).code, currentPassword: DEMO_PASSWORD });
    const rob = sessionCookieOf(en) ? await sessionOf(sessionCookieOf(en)!) : r0!;
    let s: Session;
    try {
      const pr = await post(fab, `/users/${c.body.user.id}/role`, { role: 'compliance', rationale: R('serve un secondo Compliance.') });
      expect(st(pr), 'nomina a Compliance in attesa della conferma di Roberto').toBe('202');
      // giro 25 (T-232): prima la prova che la password scelta da Franco non vale più, poi il collegamento dato a Roberto.
      // Un errore qui fa FALLIRE i test del blocco (niente salti silenziosi).
      s = await takeHandover(await post(rob, `/role-proposals/${pr.body.proposal.id}/confirm`, { rationale: R('confermo la nomina.') }), { email, oldPw: PW, login, proposer: fab, confirmer: rob });
    } finally {
      await post(rob, '/auth/mfa/disable', { password: DEMO_PASSWORD, code: (await freshCode(su.body.secret)).code });
    }
    creature = { id: c.body.user.id, email, s };
  }, 240_000);

  afterAll(async () => {
    // giro 27: la Compliance creata qui non si disattiva da sola; conferma Roberto (secondo fattore acceso e spento)
    if (fab && creature) {
      const d = await post(fab, `/users/${creature.id}/disable`, { rationale: R('fine della prova.'), acknowledgeUncovered: true });
      if (d.status === 202 && d.body?.proposal?.id) await confirmAsRoberto(d.body.proposal.id, R('fine della prova.'));
    }
  }, 180_000);

  test('[T-229 riprova] spegnere un presidio di governo (module_change): la conferma non va alla creatura di chi chiede, che non può confermare', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const r = await raw('PATCH', '/modules/incidents', { cookie: fab!.cookie, csrf: fab!.csrf, json: { active: false, rationale: R('spengo il presidio incidenti.') } });
    try {
      expect(r.status, st(r)).toBe(202);
      const taskId = r.body?.pendingChange?.taskId as string | undefined;
      const t = await creatureTask('module_change');
      const out = await attempt(taskId, t?.id === taskId ? creature!.id : null, { action: 'approve', rationale: R('confermo lo spegnimento chiesto da chi mi ha creato.') });
      expect(out).toEqual({ assignedToCreature: false, creatureDecision: 403 });
    } finally {
      // il presidio torna acceso (riaccendere vale subito; con una richiesta ancora in attesa la ritira)
      await raw('PATCH', '/modules/incidents', { cookie: fab!.cookie, csrf: fab!.csrf, json: { active: true, rationale: R('riaccendo il presidio incidenti.') } });
    }
  });

  test('[T-229 riprova] riesame del Wizard (wizard_review): non va alla creatura di chi ha compilato, che non può approvare', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    try {
      const sid = await newSession(U.fserra, 'v28 T-229', HR_STORY);
      const d = await drive(U.fserra, sid, honestHR);
      expect(d.error?.status ?? 200).toBe(200);
      expect((await submit(U.fserra, sid)).status).toBe(200);
      const s = (await api('GET', `/wizard/sessions/${sid}`, { user: U.fserra })).body as any;
      if (s.review?.assigneeId === creature!.id) await raw('POST', `/wizard/sessions/${sid}/story-read`, { cookie: creature!.s.cookie, csrf: creature!.s.csrf, json: { note: 'Letto il racconto: verificate persone e finalità del progetto' } });
      const out = await attempt(s.review?.taskId, s.review?.assigneeId, { action: 'approve', rationale: R('approvo la classificazione di chi mi ha creato.') });
      expect(out).toEqual({ assignedToCreature: false, creatureDecision: 403 });
    } finally {
      await cleanupSessions();
    }
  });

  test('[T-229 riprova] politica incidenti (incident_policy): l’approvazione non va alla creatura di chi la propone, che non può approvare', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const cur = ((await api('GET', '/settings/policies/incident', { user: U.fserra })).body as any)?.active?.content;
    if (!cur) return skip('politica incidenti non disponibile');
    const tighter = { ...cur, closureDays: { ...cur.closureDays, s4: Math.max(1, cur.closureDays.s4 - 1) } };
    const p = await api('POST', '/settings/policies/incident/proposals', { user: U.fserra, json: { content: tighter, rationale: R('chiusura S4 un giorno prima.') } });
    expect(p.status, st(p)).toBe(202);
    const taskId = (p.body as any).taskId as string;
    const t = await creatureTask('incident_policy');
    const out = await attempt(taskId, t?.id === taskId ? creature!.id : null, { action: 'approve', rationale: R('approvo la politica di chi mi ha creato.') });
    // pulizia: se è passata, la politica torna com'era (decide chi riceve l'attività); se è in attesa, si respinge
    const nowPol = ((await api('GET', '/settings/policies/incident', { user: U.fserra })).body as any)?.active?.content;
    if (nowPol?.closureDays?.s4 !== cur.closureDays.s4) {
      const back = await api('POST', '/settings/policies/incident/proposals', { user: U.fserra, json: { content: cur, rationale: R('ripristino della politica.') } });
      const bt = (await api('GET', `/tasks/${(back.body as any)?.taskId}`, { user: U.fserra })).body as any;
      if (bt?.assigneeId) await api('POST', `/tasks/${bt.id}/decision`, { user: bt.assigneeId, json: { action: 'approve', rationale: R('ripristino della politica.') } });
    } else {
      const pt = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body as any;
      if (pt?.assigneeId && pt.status === 'open') await api('POST', `/tasks/${taskId}/decision`, { user: pt.assigneeId, json: { action: 'reject', rationale: R('fine della prova.') } });
    }
    expect(out).toEqual({ assignedToCreature: false, creatureDecision: 403 });
  });

  test('[T-229 riprova] dichiarazione sul profilo (profile_declaration, cambio del responsabile): la conferma non va alla creatura di chi dichiara, che non può confermare', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const { id } = await createSystem(U.fserra, 'v28 T-229 dichiarazione');
    if (!id) return skip('impiego di prova non creato');
    const full = (await api('GET', `/systems/${id}`, { user: U.fserra })).body as any;
    const p = await api('PATCH', `/systems/${id}`, { user: U.fserra, json: { ownerId: U.giulia, rationale: R('nuovo responsabile.'), ...(full?.rowVersion !== undefined ? { rowVersion: full.rowVersion } : {}) } });
    expect(p.status, st(p)).toBeLessThan(300);
    const t = await creatureTask('profile_declaration');
    const declTask = ((p.body as any)?.pendingDeclaration?.taskId as string | undefined) ?? t?.id;
    const out = await attempt(declTask, t && t.id === declTask ? creature!.id : null, { action: 'approve', rationale: R('confermo la dichiarazione di chi mi ha creato.') });
    expect(out).toEqual({ assignedToCreature: false, creatureDecision: 403 });
  });
  test('[T-229 riprova] sostituzione di un impiego (replacement_confirmation): la conferma non va alla creatura di chi chiede', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const { id: oldId } = await createSystem(U.fserra, 'v28 T-229 da sostituire');
    if (!oldId) return skip('impiego di prova non creato');
    const ref = ((await api('GET', '/dashboard', { user: U.fserra })).body as any)?.referenceDate ?? '2026-11-30';
    const end = new Date(Date.parse(ref) + 30 * 86_400_000).toISOString().slice(0, 10);
    const { res } = await createSystem(U.fserra, 'v28 T-229 sostituto', { lifecycleStatus: 'pilot', pilotEndsOn: end, replacesSystemId: oldId });
    expect(res.status, st(res)).toBeLessThan(300);
    const t = await creatureTask('replacement_confirmation');
    const body = res.body as any;
    const taskId = (body?.pendingReplacement?.taskId ?? body?.replacement?.taskId ?? t?.id) as string | undefined;
    if (!taskId) return skip(`nessuna conferma di sostituzione creata (risposta: ${JSON.stringify(Object.keys(body ?? {}))})`);
    const out = await attempt(taskId, t && t.id === taskId ? creature!.id : null, { action: 'approve', rationale: R('confermo la sostituzione chiesta da chi mi ha creato.') });
    expect(out).toEqual({ assignedToCreature: false, creatureDecision: 403 });
  });

  test('[T-229 riprova] motore dei workflow: nessuna decisione sull’impiego creato da Franco arriva alla sua creatura', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const { id } = await createSystem(U.fserra, 'v28 T-229 workflow');
    if (!id) return skip('impiego di prova non creato');
    const mine = ((await api('GET', '/tasks', { user: creature!.id, query: { filter: 'todo', limit: 100 } })).body as any[]).filter((x) => x.systemId === id);
    expect(mine.map((x) => x.category)).toEqual([]);
  });

  test('[T-229 riprova] verso opposto: la creatura propone la politica incidenti, Franco (sua origine) non la riceve e non la approva', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const cur = ((await api('GET', '/settings/policies/incident', { user: U.fserra })).body as any)?.active?.content;
    if (!cur) return skip('politica incidenti non disponibile');
    const tighter = { ...cur, closureDays: { ...cur.closureDays, s3: Math.max(1, cur.closureDays.s3 - 1) } };
    const p = await post(creature!.s, '/settings/policies/incident/proposals', { content: tighter, rationale: R('proposta della creatura.') });
    expect(p.status, st(p)).toBe(202);
    const taskId = p.body.taskId as string;
    const task = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body as any;
    const d = await api('POST', `/tasks/${taskId}/decision`, { user: U.fserra, json: { action: 'approve', rationale: R('approvo la politica della mia creatura.') } });
    // pulizia: chi l'ha ricevuta (se ammesso) la rimanda
    if (task?.assigneeId && task.assigneeId !== U.fserra) await api('POST', `/tasks/${taskId}/decision`, { user: task.assigneeId, json: { action: 'reject', rationale: R('fine della prova.') } });
    expect({ assignedToFranco: task?.assigneeId === U.fserra, fserraDecision: d.status }).toEqual({ assignedToFranco: false, fserraDecision: 403 });
  });

  test('[T-229 riprova][T-234 riprova: il collegamento consegnato non lega più chi conferma] due anelli: Franco fa amministrare A, A crea B e lo fa nominare Compliance; la politica incidenti di Franco non va a B, e B non la approva', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const mk = async (by: Session, name: string) => {
      const email = `sec-${name.toLowerCase().replace(/\W+/g, '.')}-${Math.random().toString(36).slice(2, 6)}@alfa.example`;
      const c = await post(by, '/users', { name, email, role: 'security' });
      if (c.status !== 201 || !c.body?.link) return null;
      await raw('POST', '/auth/password/reset', { json: { token: String(c.body.link).split('/').pop(), newPassword: PW } });
      return { id: c.body.user.id as string, email };
    };
    const r0 = await login(EMAIL.roberto, DEMO_PASSWORD);
    const su = await post(r0!, '/auth/mfa/setup');
    const en = await post(r0!, '/auth/mfa/enable', { code: (await freshCode(su.body.secret)).code, currentPassword: DEMO_PASSWORD });
    const rob = sessionCookieOf(en) ? await sessionOf(sessionCookieOf(en)!) : r0!;
    const a = await mk(fab!, 'Aabel Anello');
    let b: { id: string; email: string } | null = null;
    let taskId: string | undefined;
    try {
      if (!a) return skip('A non creato');
      const pa = await post(fab!, `/users/${a.id}/admin`, { admin: true, rationale: R('secondo amministratore.') });
      expect(st(pa)).toBe('202');
      // giro 25 (T-232): vecchia password chiusa, poi collegamento consegnato a Roberto
      const as = await takeHandover(await post(rob, `/role-proposals/${pa.body.proposal.id}/confirm`, { rationale: R('confermo.') }), { email: a.email, oldPw: PW, login, proposer: fab!, confirmer: rob });
      b = await mk(as, 'Aaba Bianchi');
      expect(b, 'B creato da A').toBeTruthy();
      const pb = await post(as, `/users/${b!.id}/role`, { role: 'compliance', rationale: R('B Compliance.') });
      expect(st(pb)).toBe('202');
      const bs = await takeHandover(await post(rob, `/role-proposals/${pb.body.proposal.id}/confirm`, { rationale: R('confermo.') }), { email: b!.email, oldPw: PW, login, proposer: as, confirmer: rob });
      const cur = ((await api('GET', '/settings/policies/incident', { user: U.fserra })).body as any).active.content;
      const p = await api('POST', '/settings/policies/incident/proposals', { user: U.fserra, json: { content: { ...cur, closureDays: { ...cur.closureDays, s2: Math.max(1, cur.closureDays.s2 - 1) } }, rationale: R('proposta di Franco, due anelli.') } });
      expect(p.status, st(p)).toBe(202);
      taskId = (p.body as any).taskId;
      const task = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body as any;
      const d = await post(bs, `/tasks/${taskId}/decision`, { action: 'approve', rationale: R('approvo la politica della mia origine a due anelli.') });
      expect({ assignedToB: task?.assigneeId === b!.id, bDecision: d.status }).toEqual({ assignedToB: false, bDecision: 403 });
    } finally {
      if (taskId) {
        const t = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body as any;
        if (t?.assigneeId && t.status === 'open') await api('POST', `/tasks/${taskId}/decision`, { user: t.assigneeId, json: { action: 'reject', rationale: R('fine della prova.') } });
      }
      if (b) await disableForCleanup(fab!, b.id, rob);
      if (a) {
        const rm = await post(fab!, `/users/${a.id}/admin`, { admin: false, rationale: R('fine della prova.') });
        if (rm.body?.proposal?.id) await post(rob, `/role-proposals/${rm.body.proposal.id}/confirm`, { rationale: R('fine della prova.') });
        await post(fab!, `/users/${a.id}/disable`, { rationale: R('fine della prova.'), acknowledgeUncovered: true });
      }
      await post(rob, '/auth/mfa/disable', { password: DEMO_PASSWORD, code: (await freshCode(su.body.secret)).code });
    }
  }, 240_000);

  test('[T-229 riprova] politica formativa (MVP 3), verso opposto: la propone una persona HR creata da Franco; Franco (unico CAIO, sua origine) non la riceve e non la approva; nasce «manca una persona ammessa a decidere»', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const pol = await api('GET', '/people/policy', { user: U.fserra });
    if (pol.status !== 200) return skip(`politica formativa non disponibile (${st(pol)})`);
    const params = (pol.body as any)?.inForce?.params ?? (pol.body as any)?.inForce;
    if (!params?.admittedEvidence) return skip('parametri della politica in vigore non leggibili');
    // Giro 26: se v29 è girato prima, la sua bozza (stesso caso: proposta da una persona HR creata da Franco) è ancora in
    // attesa e non si ritira. Non si salta più: si verifica su quella che Franco non la riceve e non la può approvare.
    const existing = (pol.body as any)?.draft ?? null;
    if (existing) {
      const tid = existing.taskId as string;
      expect(tid, 'bozza esistente con la sua decisione').toBeTruthy();
      const t = (await api('GET', `/tasks/${tid}`, { user: U.roberto })).body as any;
      const d = await api('POST', `/tasks/${tid}/decision`, { user: U.fserra, json: { action: 'approve', rationale: R('approvo la politica della mia creatura.') } });
      expect({ assignedToFranco: t?.assigneeId === U.fserra, fserraDecision: d.status }).toEqual({ assignedToFranco: false, fserraDecision: 403 });
      return;
    }
    const email = `sec-aabel.hr-${Math.random().toString(36).slice(2, 6)}@alfa.example`;
    const c = await post(fab!, '/users', { name: 'Aabel Risorse', email, role: 'hr' });
    if (c.status !== 201 || !c.body?.link) return skip(`persona HR non creata (${st(c)})`);
    try {
      await raw('POST', '/auth/password/reset', { json: { token: String(c.body.link).split('/').pop(), newPassword: PW } });
      const hs = await login(email, PW);
      if (!hs) return skip('la persona HR non accede');
      const body = {
        admittedEvidence: params.admittedEvidence, excludedEvidence: params.excludedEvidence, decayEvents: params.decayEvents,
        oversightHighRiskValidityMonths: Math.max(1, params.oversightHighRiskValidityMonths - 1),
        uncoveredCriticalMeasure: params.uncoveredCriticalMeasure, uncoveredCriticalMeasureMaxDays: params.uncoveredCriticalMeasureMaxDays, art4Statement: true,
      };
      const dr = await raw('PUT', '/people/policy/draft', { cookie: hs.cookie, csrf: hs.csrf, json: body });
      expect(dr.status, st(dr)).toBe(200);
      const sb = await post(hs, '/people/policy/draft/submit');
      expect(sb.status, st(sb)).toBeLessThan(300);
      const taskId = (sb.body?.taskId ?? sb.body?.task?.id ?? ((await api('GET', '/people/policy', { user: U.fserra })).body as any)?.draft?.taskId) as string | undefined;
      expect(taskId, `attività di approvazione: ${JSON.stringify(sb.body).slice(0, 200)}`).toBeTruthy();
      const task = (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body as any;
      const d = await api('POST', `/tasks/${taskId}/decision`, { user: U.fserra, json: { action: 'approve', rationale: R('approvo la politica della mia creatura.') } });
      const missing = ((await api('GET', '/tasks', { user: U.fserra, query: { filter: 'todo', limit: 100 } })).body as any[]).some((x) => x.category === 'decider_missing' && String(x.title).includes('politica'));
      expect({ assignedToFranco: task?.assigneeId === U.fserra, fserraDecision: d.status, assigneeNull: task?.assigneeId ?? null }).toEqual({ assignedToFranco: false, fserraDecision: 403, assigneeNull: null });
      // informativo: a chi va l'attività «manca» (Franco è parte: non deve riceverla)
      expect(missing, 'Franco (parte in causa per origine) non riceve l’attività «manca una persona ammessa»').toBe(false);
    } finally {
      await post(fab!, `/users/${c.body.user.id}/disable`, { rationale: R('fine della prova.'), acknowledgeUncovered: true });
    }
  }, 240_000);
  test('[T-229 riprova] sorveglianza: progetto del controllo umano di Franco; la valutazione non va alla sua creatura, che non può valutare', async ({ skip }) => {
    if (setupSkip) return skip(setupSkip);
    const SYS07 = '30000000-0000-4000-8000-000000000007';
    const listOf = (r: Raw): any[] => [].concat(r.body?.items ?? r.body ?? []);
    // giro 28 (riprova): dopo l'intera suite Marco ha più di 100 attività aperte; si scorrono tutte le pagine
    const openTask = async (user: string, pointId: string, category: string) => {
      for (let cursor: string | null = '0', n = 0; cursor !== null && n < 20; n++) {
        const r = await raw('GET', `/tasks?limit=200&cursor=${cursor}`, { user });
        const hit = listOf(r).find((t) => t.decisionPointId === pointId && t.category === category && t.status !== 'done');
        if (hit) return hit;
        cursor = r.headers.get('x-next-cursor');
      }
      return undefined;
    };
    const cr = await raw('POST', `/systems/${SYS07}/decision-points`, { user: U.fserra, json: { name: `[SEC-TEST v28] T-229 sorveglianza ${Date.now()}`, whereFormed: 'Il motore nega il fido sotto soglia senza intervento umano', affects: 'Clienti', effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true } });
    if (cr.status === 409 || cr.status === 404) return skip(`presidio sorveglianza non disponibile (${st(cr)})`);
    expect(cr.status, st(cr)).toBe(201);
    const id = cr.body.decisionPoint.id as string;
    expect((await raw('PATCH', `/decision-points/${id}`, { user: U.marco, json: { category: 'A', categoryRationale: 'Effetti giuridici senza esame' } })).status).toBe(200);
    expect((await raw('POST', `/tasks/${(await openTask(U.marco, id, 'oversight_identify')).id}/complete`, { user: U.marco, json: {} })).status).toBe(200);
    const design = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo sul campione', knownErrorRate: 0.05, knownErrorSource: 'Validazione del fornitore' };
    expect((await raw('PUT', `/decision-points/${id}/design`, { user: U.fserra, json: design })).status).toBe(200);
    expect((await raw('POST', `/decision-points/${id}/assignments`, { user: U.marco, json: { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true } })).status).toBe(201);
    const dt = await openTask(U.marco, id, 'oversight_design');
    expect((await raw('POST', `/tasks/${dt.id}/complete`, { user: U.marco, json: {} })).status).toBe(200);
    // valutazione: chi la riceve? la creatura (Compliance, prima per nome) non deve
    const assessCreature = await openTask(creature!.id, id, 'oversight_assessment');
    const note = { result: 'satisfied', note: 'Riscontro verificato sui documenti e sul colloquio con il revisore incaricato.' };
    const tryAssess = await raw('PUT', `/decision-points/${id}/assessment`, { cookie: creature!.s.cookie, csrf: creature!.s.csrf, json: { competence: note, authority: note, timeAndLoad: note, traceability: note } });
    expect({ assessToCreature: !!assessCreature, creatureAssess: tryAssess.status }).toEqual({ assessToCreature: false, creatureAssess: 403 });
  });
});
