/**
 * Giro 29 (migrazione 0059, contratti 0.31.0, auth-0.1.20): il «governo rigoroso degli accessi» (meccanismo dei giri
 * 19–28) è un'OPZIONE per organizzazione, spenta in partenza. Tabella: docs/sicurezza/09-chi-da-potere-a-chi.md.
 *
 * Il seme di agh_sec accende l'opzione nelle due organizzazioni (gli altri file provano la modalità accesa). Questo file:
 * 1. SPEGNE l'opzione in Alfa con la regola rigorosa: Franco propone (202), Franco non conferma (403), Franco di Beta non
 *    vede né tocca la proposta (404), Roberto (vertice) conferma con il secondo fattore (200);
 * 2. prova l'effetto immediato di ogni strada sugli accessi (creazione con ruolo di governo, ruolo, amministrazione,
 *    nuovo collegamento, azzeramento del secondo fattore, disattivazione, riattivazione), senza proposte né codici;
 * 3. prova ciò che resta vietato (proprio account, chi non amministra, altra organizzazione);
 * 4. Beta resta accesa (nessuna fuga fra organizzazioni);
 * 5. RIACCENDE l'opzione in Alfa (un amministratore, subito, 200) — anche se un test fallisce (afterAll) — e verifica
 *    che una nomina torni a chiedere la conferma.
 *
 * Giro 30 (R28-6, critica dei test): lo spegnimento non lascia proposte aperte se un passo fallisce (try/finally);
 * gli atti a opzione spenta lasciano traccia nel registro (letto dal CAIO, Franco) e avvisano Compliance (Laura); la sola
 * intestazione dimostrativa non basta per gli atti sugli accessi; «stato a metà»: un collegamento di chi governa coniato
 * a opzione spenta non vale più dopo la riaccensione (R28-2).
 *
 * Ambiente: istanza 3100 (sec-env.ps1 seed), AGH_ALLOW_DESTRUCTIVE=1. Crea persone in Alfa e le disattiva alla fine.
 * Roberto e Franco accendono il secondo fattore per confermare e lo spengono alla fine.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { destructiveSkipReason } from '../src/v2.js';
import { adminSession, freshCode, isSession, passwordLogin, raw, sessionCookieOf, sessionOf, DEMO_PASSWORD, EMAIL, ID, type Raw, type Session } from '../src/v19.js';

const skipReason = destructiveSkipReason();
const R = (s: string) => `[SEC-TEST v30] ${s}`;
const tag = () => Math.random().toString(36).slice(2, 7);
const st = (r: Raw) => `${r.status}${r.body?.error?.code ? `:${r.body.error.code}` : ''}`;
const show = (r: Raw) => `${r.status} ${JSON.stringify(r.body ?? {}).slice(0, 300)}`;
const post = (s: Session, p: string, json: unknown = {}) => raw('POST', p, { cookie: s.cookie, csrf: s.csrf, json });
const put = (s: Session, p: string, json: unknown = {}) => raw('PUT', p, { cookie: s.cookie, csrf: s.csrf, json });
const tokenOf = (link: unknown) => String(link ?? '').split('/').pop()!;
const FRANCO = 'franco.deluca@beta.example';
const FRANCO_ID = '20000000-0000-4000-8000-000000000108';

/** Accesso con password e secondo fattore acceso dalla sessione (per confermare); `off()` lo spegne. */
async function withMfa(email: string): Promise<{ s: Session; off: () => Promise<void> } | null> {
  const s0 = await passwordLogin(email, DEMO_PASSWORD);
  if (!isSession(s0)) return null;
  const su = await raw('POST', '/auth/mfa/setup', { cookie: s0.cookie, csrf: s0.csrf, json: {} });
  const secret = su.body?.secret as string | undefined;
  if (!secret) return null;
  const en = await raw('POST', '/auth/mfa/enable', { cookie: s0.cookie, csrf: s0.csrf, json: { code: (await freshCode(secret)).code, currentPassword: DEMO_PASSWORD } });
  const c = sessionCookieOf(en);
  const s = c ? await sessionOf(c) : s0;
  return { s, off: async () => void (await raw('POST', '/auth/mfa/disable', { cookie: s.cookie, csrf: s.csrf, json: { password: DEMO_PASSWORD, code: (await freshCode(secret)).code } })) };
}

let fab: Session | null = null;
let turnedOff = false;
const created: string[] = [];
/** Esito dello spegnimento fatto in beforeAll (l'ordine dei test è casuale: lo stato di partenza lo prepara il gancio). */
let sw: Record<string, unknown> | null = null;
let swSkip: string | null = null;

async function strictOf(s: Session): Promise<boolean | undefined> {
  return (await raw('GET', '/me', { cookie: s.cookie })).body?.strictAccessGovernance;
}

/** Spegne l'opzione in Alfa con la regola rigorosa (Franco propone, Roberto conferma) e annota che cosa è successo. */
async function turnOff(rationale: string): Promise<Record<string, unknown> | string> {
  const s = (await adminSession()) ?? fab!;
  const before = await strictOf(s);
  const p = await put(s, '/access-governance', { strict: false, rationale: R(rationale) });
  if (p.status !== 202) return `proposta di spegnimento: ${show(p)}`;
  const pid = p.body.proposal.id as string;
  let done = false;
  try {
  const out: Record<string, unknown> = {
    before,
    proposal: st(p),
    kind: p.body.proposal.kind,
    robertoCanConfirm: (p.body.proposal.confirmers ?? []).some((c: any) => c.id === ID.roberto),
    stillOn: await strictOf(s),
    selfConfirm: st(await post(s, `/access-governance/proposals/${pid}/confirm`, { rationale: R('da solo') })).slice(0, 3),
  };
  const fr = await withMfa(FRANCO);
  if (fr) {
    try {
      const g = await raw('GET', '/access-governance', { cookie: fr.s.cookie });
      out.franco = { strict: g.body?.strictAccessGovernance, pending: g.body?.pendingOff ?? null };
      out.francoConfirm = st(await post(fr.s, `/access-governance/proposals/${pid}/confirm`, { rationale: R('altra organizzazione') }));
      out.francoReject = st(await post(fr.s, `/access-governance/proposals/${pid}/reject`, { rationale: R('altra organizzazione') }));
    } finally {
      await fr.off();
    }
  }
  const rob = await withMfa(EMAIL.roberto);
  if (!rob) return 'Roberto non accede: ripetere dopo sec-env seed';
  try {
    const view = await raw('GET', '/access-governance', { cookie: rob.s.cookie });
    out.robertoView = { canConfirm: view.body?.pendingOff?.canConfirm, canCancel: view.body?.pendingOff?.canCancel };
    const cf = await post(rob.s, `/access-governance/proposals/${pid}/confirm`, { rationale: R('confermo lo spegnimento') });
    out.confirm = st(cf);
    out.after = { strict: cf.body?.strictAccessGovernance, status: cf.body?.proposal?.status, lapsed: typeof cf.body?.proposalsLapsed };
    if (cf.status === 200) turnedOff = done = true;
  } finally {
    await rob.off();
  }
  out.alfaNow = await strictOf(s);
  out.betaNow = (await raw('GET', '/me', { user: ID.anna })).body?.strictAccessGovernance;
  return out;
  } finally {
    // giro 30 (R28-6): se lo spegnimento non è andato a buon fine la proposta non resta aperta
    if (!done) await post((await adminSession()) ?? s, `/access-governance/proposals/${pid}/cancel`, { rationale: R('spegnimento non completato: annullata') });
  }
}

/** Avvisi di una persona (intestazione dimostrativa, sola lettura). */
async function notesOf(userId: string): Promise<{ id: string; event: string; title: string }[]> {
  return ((await raw('GET', '/notifications?limit=100', { user: userId })).body?.items ?? []) as { id: string; event: string; title: string }[];
}

beforeAll(async () => {
  if (skipReason) return;
  fab = await adminSession();
  if (!fab) return void (swSkip = 'sessione dell’amministratore non disponibile');
  const r = await turnOff('prova della modalità spenta');
  if (typeof r === 'string') swSkip = r;
  else sw = r;
}, 240_000);

afterAll(async () => {
  if (!fab) return;
  const s = (await adminSession()) ?? fab;
  for (const id of created) await post(s, `/users/${id}/disable`, { acknowledgeUncovered: true });
  // l'opzione torna accesa in ogni caso: gli altri file provano la modalità accesa
  if (turnedOff) await put(s, '/access-governance', { strict: true });
}, 120_000);

describe('[v30] governo rigoroso degli accessi: un’opzione per organizzazione', () => {
  test('spegnerla vuole una seconda persona libera; chi propone non conferma; un’altra organizzazione non vede la proposta', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!sw) return skip(swSkip ?? 'spegnimento non eseguito');
    expect(sw).toMatchObject({
      before: true,
      proposal: '202',
      kind: 'strict_off',
      robertoCanConfirm: true,
      stillOn: true,
      selfConfirm: '403',
      robertoView: { canConfirm: true, canCancel: false },
      confirm: '200',
      after: { strict: false, status: 'confirmed', lapsed: 'number' },
      alfaNow: false,
      betaNow: true,
    });
    if (sw.franco) expect({ franco: sw.franco, c: String(sw.francoConfirm).slice(0, 3), r: String(sw.francoReject).slice(0, 3) }).toEqual({ franco: { strict: true, pending: null }, c: '404', r: '404' });
  });

  test('spenta: ogni strada sugli accessi ha effetto immediato, senza proposte né codici di attivazione', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab || !turnedOff) return skip(swSkip ?? 'opzione non spenta');
    const s = (await adminSession())!;
    const seen = new Set((await notesOf(ID.laura)).map((n) => n.id));
    // creazione con ruolo di governo: 201, persona attiva, collegamento a chi crea, il solo collegamento basta
    const email = `sec-v30-${tag()}@alfa.example`;
    const c = await post(s, '/users', { name: 'Vera Trenta', email, role: 'compliance' });
    expect(st(c), show(c)).toBe('201');
    const id = c.body?.user?.id as string;
    if (id) created.push(id);
    expect({ status: c.body?.user?.status, proposal: c.body?.proposal ?? null, link: !!c.body?.link, ow: c.body?.originWarning ?? null }).toEqual({ status: 'invited', proposal: null, link: true, ow: null });
    const info = await raw('GET', `/auth/password/token/${tokenOf(c.body.link)}`);
    expect(info.body?.activationCode ?? null, 'nessun codice di attivazione').toBeNull();
    const pw = `Ruscello-Lento-${tag()}-77`;
    expect(st(await raw('POST', '/auth/password/reset', { json: { token: tokenOf(c.body.link), newPassword: pw } }))).toBe('204');
    // ruolo: 200 applied direct, nessun azzeramento (la persona entra con la sua password)
    const r1 = await post(s, `/users/${id}/role`, { role: 'auditor', rationale: R('nuovo ruolo con effetto immediato') });
    expect({ st: st(r1), status: r1.body?.status, direct: r1.body?.direct, to: r1.body?.to }, show(r1)).toEqual({ st: '200', status: 'applied', direct: true, to: 'auditor' });
    expect(isSession(await passwordLogin(email, pw)), 'credenziali invariate dopo il cambio di ruolo').toBe(true);
    // amministrazione: dare e togliere, 200
    const a1 = await post(s, `/users/${id}/admin`, { admin: true, rationale: R('amministrazione con effetto immediato') });
    expect({ st: st(a1), status: a1.body?.status, direct: a1.body?.direct }, show(a1)).toEqual({ st: '200', status: 'applied', direct: true });
    const a2 = await post(s, `/users/${id}/admin`, { admin: false, rationale: R('tolgo l’amministrazione') });
    expect({ st: st(a2), status: a2.body?.status }, show(a2)).toEqual({ st: '200', status: 'applied' });
    // nuovo collegamento a chi governa: 200 con il collegamento, nessuna proposta
    const inv = await post(s, `/users/${id}/invite`);
    expect({ st: st(inv), link: !!inv.body?.link, pending: inv.body?.status === 'pending_confirmation' }, show(inv)).toEqual({ st: '200', link: true, pending: false });
    // azzeramento del secondo fattore, disattivazione, riattivazione: 204
    expect(st(await post(s, `/users/${id}/mfa/reset`))).toBe('204');
    expect(st(await post(s, `/users/${id}/disable`, { acknowledgeUncovered: true }))).toBe('204');
    expect((await raw('GET', '/me', { user: id })).status, 'disattivata: non entra più').not.toBe(200);
    expect(st(await post(s, `/users/${id}/enable`))).toBe('204');
    // nessuna proposta sugli accessi è nata in tutto questo
    const props = await raw('GET', '/role-proposals?status=pending', { cookie: s.cookie });
    expect(((props.body?.items ?? props.body ?? []) as any[]).filter((p) => p.targetUserId === id || p.target?.id === id)).toEqual([]);
    // giro 30 (R28-6/R28-4): gli atti a opzione spenta sono nel registro (letto dal CAIO, Franco) e Compliance è avvisata
    const trail = ((await raw('GET', '/audit-trail?limit=100', { user: ID.fserra })).body?.items ?? []) as { action: string; summary: string }[];
    const mine = trail.filter((e) => String(e.summary ?? '').includes('Vera Trenta'));
    const acts = new Set(mine.map((e) => e.action));
    expect({ appointed: acts.has('role.appointed'), disabled: acts.has('auth.user_disabled'), enabled: acts.has('auth.user_enabled') }, JSON.stringify([...acts])).toEqual({ appointed: true, disabled: true, enabled: true });
    expect(mine.some((e) => e.action === 'role.appointed' && /effetto immediato/.test(e.summary)), 'nomina diretta dichiarata nel registro').toBe(true);
    const fresh = (await notesOf(ID.laura)).filter((n) => !seen.has(n.id)).map((n) => n.event);
    expect({ appointed: fresh.includes('role.appointed'), disabled: fresh.includes('user.governance_disabled') }, JSON.stringify(fresh)).toEqual({ appointed: true, disabled: true });
  }, 180_000);

  test('spenta: restano vietati il proprio account, chi non amministra e l’altra organizzazione', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab || !turnedOff) return skip(swSkip ?? 'opzione non spenta');
    const s = (await adminSession())!;
    expect(st(await post(s, `/users/${ID.fserra}/role`, { role: 'board', rationale: R('a me stesso') }))).toBe('409:CANNOT_CHANGE_OWN_ROLE');
    expect(st(await post(s, `/users/${ID.fserra}/admin`, { admin: false, rationale: R('a me stesso') }))).toBe('409:CANNOT_CHANGE_OWN_ROLE');
    expect(st(await post(s, `/users/${ID.fserra}/disable`))).toBe('409:CANNOT_DISABLE_SELF');
    expect(st(await post(s, `/users/${ID.fserra}/mfa/reset`))).toBe('409:CANNOT_RESET_SELF');
    expect(st(await post(s, `/users/${ID.fserra}/enable`))).toBe('409:CANNOT_ENABLE_SELF');
    // un'altra organizzazione: Franco (Beta) non esiste per Alfa
    expect(st(await post(s, `/users/${FRANCO_ID}/disable`))).toMatch(/^404/);
    expect(st(await post(s, `/users/${FRANCO_ID}/role`, { role: 'security', rationale: R('altra organizzazione') }))).toMatch(/^404/);
    // la sola intestazione dimostrativa non basta per gli atti sugli accessi (né per chi amministra né per Compliance)
    for (const u of [ID.fserra, ID.laura]) {
      const d = await raw('POST', '/users', { user: u, json: { name: 'Solo Intestazione', email: `sec-v30-hdr-${tag()}@alfa.example`, role: 'caio' } });
      expect(st(d), `sola intestazione (${u}): ${show(d)}`).toMatch(/^40[13]/);
      expect(st(await raw('PUT', '/access-governance', { user: u, json: { strict: true } }))).toMatch(/^40[13]/);
    }
    // chi non amministra non crea persone né cambia l'opzione
    const rob = await passwordLogin(EMAIL.roberto, DEMO_PASSWORD);
    if (isSession(rob)) {
      expect(st(await post(rob, '/users', { name: 'Nessuno Mai', email: `sec-v30-no-${tag()}@alfa.example`, role: 'caio' }))).toMatch(/^403/);
      expect(st(await put(rob, '/access-governance', { strict: true }))).toMatch(/^403/);
    }
  }, 120_000);

  test('riaccenderla: un amministratore, subito (200); le nomine tornano a chiedere la conferma; poi si rispegne con la conferma', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab || !turnedOff) return skip(swSkip ?? 'opzione non spenta');
    const s = (await adminSession())!;
    // «stato a metà» (R28-2): un collegamento di chi governa coniato a opzione spenta...
    const half = await post(s, '/users', { name: 'Zeno Trenta', email: `sec-v30-half-${tag()}@alfa.example`, role: 'compliance' });
    expect(st(half), show(half)).toBe('201');
    if (half.body?.user?.id) created.push(half.body.user.id);
    const on = await put(s, '/access-governance', { strict: true });
    expect({ st: st(on), status: on.body?.status, strict: on.body?.strictAccessGovernance }, show(on)).toEqual({ st: '200', status: 'applied', strict: true });
    turnedOff = false;
    expect(await strictOf(s)).toBe(true);
    // ...non vale più dopo la riaccensione: la persona riparte da una consegna regolare
    const halfReset = await raw('POST', '/auth/password/reset', { json: { token: tokenOf(half.body?.link), newPassword: `Ruscello-Lento-${tag()}-78` } });
    expect(st(halfReset), `collegamento coniato a opzione spenta: ${show(halfReset)}`).not.toBe('204');
    // accesa: una persona nuova con ruolo di governo torna una proposta in attesa (persona non ancora attiva)
    const c = await post(s, '/users', { name: 'Ugo Trenta', email: `sec-v30-on-${tag()}@alfa.example`, role: 'caio' });
    expect({ st: st(c), status: c.body?.user?.status, proposal: c.body?.proposal?.status }, show(c)).toEqual({ st: '201', status: 'pending_confirmation', proposal: 'pending' });
    if (c.body?.user?.id) created.push(c.body.user.id);
    if (c.body?.proposal?.id) await post(s, `/role-proposals/${c.body.proposal.id}/cancel`, { rationale: R('fine della prova') });
    // si rispegne con la stessa regola (gli altri test di questo file, in ordine casuale, la trovano spenta)
    const again = await turnOff('di nuovo spenta per gli altri test del file');
    expect(typeof again === 'string' ? again : { confirm: again.confirm, alfaNow: again.alfaNow }).toEqual({ confirm: '200', alfaNow: false });
  }, 240_000);
});
