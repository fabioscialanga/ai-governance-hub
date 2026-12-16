/**
 * audit-0.7.0 / sorv-0.3.3 / auth-0.1.8 — undicesima riprova.
 * - T-199: la verifica anticipata è classificata da una colonna tipizzata e immutabile (`actions.duty_kind`), mai dal
 *   titolo; la parte verificata non modifica il lavoro dell'auditor (SoD-AUD-10); la deduzione dei coinvolgimenti legge
 *   l'istantanea dei doveri all'assegnazione; test di invarianza generati dal registro.
 * - T-200: alla riattivazione «lavorata» si giudica per singola attività (richiesta, rilievo…), non per oggetto.
 * - Residui del database: approvazione registrata da una funzione che controlla chi approva; passaggi di mano in sola
 *   aggiunta (solo chiusura); risposta all'invito legata all'invitato; SoD-AUD-7 nel database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { setReferenceDate } from '../src/util/dates.js';
import { CLASSIFYING_FIELDS, COLUMN_PERSON_FIELDS } from '../src/domain/person-fields.js';
import { scanSchemaFields } from './person-fields-scan.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const setActive = (ids: string[], active: boolean) => sql(`update users set active = $2 where id = any($1::uuid[])`, [ids, active]);
async function inTx<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const { createDb } = await import('../src/db/client.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return await db.transaction(async (tx) => fn(tx));
  } finally {
    await pool.end();
  }
}
const ACTOR = (userId: string, role: string) => ({ userId, tenantId: TENANT.alfa, role, name: 'Amministratore' }) as any;
async function disable(ids: string[]) {
  await setActive(ids, false);
  const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAssignmentsAfterDisable(tx, ACTOR(USER.laura, 'compliance')));
}
async function reactivate(id: string) {
  await setActive([id], true);
  const { recomputeAfterReactivation } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAfterReactivation(tx, ACTOR(USER.laura, 'compliance'), id));
}
async function world() {
  const { loadWorld } = await import('../src/assurance/model.js');
  return inTx((tx) => loadWorld(tx, TENANT.alfa));
}
async function uploadDoc(engagementId: string, user: string, title: string, requestId?: string) {
  const mp = multipart({ title, ...(requestId ? { requestId } : {}) }, { name: 'risposta.txt', content: Buffer.from('Risposta di prova (fittizia).\n') });
  const res = await app.inject({ method: 'POST', url: `/api/v1/audit/engagements/${engagementId}/documents`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function uploadProof(actionId: string, user: string) {
  const mp = multipart({ note: 'Campione esaminato (prova)' }, { name: 'rapporto.pdf', content: MIN_PDF, type: 'application/pdf' });
  const res = await app.inject({ method: 'POST', url: `/api/v1/actions/${actionId}/proofs`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
/** Una verifica al passo «Criteri» (indipendenza dichiarata da chi conduce): si possono chiedere prove. */
async function engAtCriteria(systemId: string) {
  const r = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId, ...WIN });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const E = r.body.engagement.id as string;
  const d = await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.elena, { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna di prova', dataAccessDatedAt: '2026-12-01' });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const [t] = await sql(`select id from tasks where status = 'open' and subject_id = $1 and category = 'audit_step_independence'`, [E]);
  expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.elena, {})).status).toBe(200);
  return E;
}
async function requests(E: string, n: number) {
  const out: { id: string; taskId: string }[] = [];
  for (let i = 1; i <= n; i++) {
    const r = await call(app, 'POST', `/audit/engagements/${E}/evidence-requests`, USER.elena, { title: `Richiesta di prova n. ${i}`, dueDate: '2026-12-15' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    out.push({ id: r.body.requestId, taskId: r.body.taskId });
  }
  return out;
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-12-03');
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

/* ------------------------------------------------------------------ T-199 */

async function earlyAction() {
  const [a] = await sql(
    `select a.id, a.code, a.title, a.owner_id, a.system_id, a.origin_id, s.owner_id as sys_owner from actions a join ai_systems s on s.id = a.system_id
     where a.tenant_id = $1 and a.duty_kind = 'early_verification' and a.status = 'open' order by a.code limit 1`,
    [TENANT.alfa],
  );
  expect(a, 'serve una verifica anticipata aperta nel seed').toBeTruthy();
  return a as { id: string; code: string; title: string; owner_id: string; system_id: string; origin_id: string; sys_owner: string };
}

describe('T-199 la verifica anticipata non dipende dal titolo', () => {
  it('scenario esatto: la parte verificata rinomina la verifica anticipata → 403 SoD-AUD-10; nulla cambia', async () => {
    const a = await earlyAction();
    expect(a.owner_id).toBe(USER.elena);
    const r = await call(app, 'PATCH', `/actions/${a.id}`, a.sys_owner, { title: 'Riesame dei casi di ottobre', rationale: R });
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([403, 'SEGREGATION_OF_DUTIES']);
    expect(r.body.error.details.rule).toBe('SoD-AUD-10');
    expect((await sql(`select title, duty_kind from actions where id = $1`, [a.id]))[0]).toEqual({ title: a.title, duty_kind: 'early_verification' });
    // la vista lo dice subito: niente «modifica» per la parte verificata; sì per chi conduce; la natura è esposta
    const vLaura = (await call(app, 'GET', `/actions/${a.id}`, a.sys_owner)).body;
    const vElena = (await call(app, 'GET', `/actions/${a.id}`, USER.elena)).body;
    expect(vLaura.dutyKind ?? vElena.dutyKind).toBe('early_verification');
    if (vLaura.allowedActions) expect(vLaura.allowedActions).not.toContain('edit');
    expect(vElena.allowedActions).toContain('edit');
  });

  it('il database rifiuta di cambiare la natura del dovere, l’origine, l’oggetto d’origine o l’impiego', async () => {
    const a = await earlyAction();
    for (const q of [
      `update actions set duty_kind = 'operational' where id = $1`,
      `update actions set origin_type = 'other' where id = $1`,
      `update actions set origin_id = gen_random_uuid() where id = $1`,
      `update actions set system_id = (select id from ai_systems where id <> (select system_id from actions where id = $1) limit 1) where id = $1`,
    ]) {
      await expect(sql(q, [a.id]), q).rejects.toThrow(/T-199/);
    }
    // e il server non accetta dutyKind nei corpi
    const p = await call(app, 'PATCH', `/actions/${a.id}`, USER.elena, { dutyKind: 'operational', rationale: R });
    expect(p.status).toBe(400);
  });

  it('chi conduce modifica il proprio lavoro (titolo); la natura resta e la verifica anticipata non sparisce né si duplica', async () => {
    const a = await earlyAction();
    const r = await call(app, 'PATCH', `/actions/${a.id}`, USER.elena, { title: 'Riesame del campione di ottobre (verifica)', rationale: R });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await sql(`select duty_kind from actions where id = $1`, [a.id]))[0].duty_kind).toBe('early_verification');
    const v = (await call(app, 'GET', `/decision-points/${a.origin_id}`, USER.fserra)).body;
    expect(v.earlyVerification ?? v.point?.earlyVerification, JSON.stringify(v).slice(0, 400)).toMatchObject({ actionId: a.id });
    expect((await sql(`select count(*)::int as n from actions where origin_id = $1 and duty_kind = 'early_verification' and status <> 'withdrawn'`, [a.origin_id]))[0].n).toBe(1);
    // un nuovo allarme sullo stesso punto non ne crea un'altra (la riconosce dalla colonna, non dal titolo)
    const { earlyVerificationOf } = await import('../src/oversight/service.js');
    const found = await inTx((tx) => earlyVerificationOf(tx, TENANT.alfa, a.origin_id));
    expect(found?.id).toBe(a.id);
    await call(app, 'PATCH', `/actions/${a.id}`, USER.elena, { title: a.title, rationale: R });
  });

  it('la rete del database non legge il titolo: un’azione operativa intitolata «Verifica anticipata» non ammette l’auditor', async () => {
    const [o] = await sql(`select id from actions where tenant_id = $1 and duty_kind = 'operational' and status = 'open' and system_id is not null order by code limit 1`, [TENANT.alfa]);
    await sql(`update actions set title = 'Verifica anticipata: travestimento' where id = $1`, [o.id]);
    await expect(sql(`update actions set verifier_id = $1 where id = $2`, [USER.elena, o.id])).rejects.toThrow(/SoD-AUD-6/);
    const p = await call(app, 'PATCH', `/actions/${o.id}`, USER.fserra, { verifierId: USER.elena, rationale: R });
    expect([p.status, code(p)]).toEqual([400, 'AUDITOR_NOT_ASSIGNABLE']);
  });

  it('il rinvio e il riesame del lavoro dell’auditor li decide chi governa, mai la parte verificata', async () => {
    const a = await earlyAction();
    const r = await call(app, 'POST', `/actions/${a.id}/postpone`, USER.elena, { newDueDate: '2027-02-15', rationale: R });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and category = 'action_postponement' and subject_id = $1`, [a.id]);
    expect(t.assignee_id).not.toBe(a.sys_owner);
    const w = await world();
    const { verifiedPartiesOf } = await import('../src/assurance/model.js');
    expect(verifiedPartiesOf(w, a.system_id).has(t.assignee_id)).toBe(false);
    // anche se l'attività finisse alla parte verificata, la decisione è respinta
    await sql(`update tasks set assignee_id = $1 where id = $2`, [a.sys_owner, t.id]);
    const d = await call(app, 'POST', `/tasks/${t.id}/decision`, a.sys_owner, { action: 'approve', rationale: R });
    expect(d.status, JSON.stringify(d.body)).toBe(403);
    await sql(`update tasks set assignee_id = $1 where id = $2`, [t.assignee_id, t.id]);
    expect((await call(app, 'POST', `/tasks/${t.id}/decision`, t.assignee_id, { action: 'reject', rationale: R })).status).toBe(200);
  });
});

describe('T-199 invarianza generata dal registro: modificare i campi non cambia chi è coinvolto né chi può fare che cosa', () => {
  // campi modificabili delle azioni: quelli dello schema di modifica che non sono bloccati, né campi persona, né classificanti
  const camel = (s: string) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
  const classifying = new Set(CLASSIFYING_FIELDS.filter((c) => c.column.startsWith('actions.')).map((c) => c.body));
  const personBodies = new Set(Object.keys(COLUMN_PERSON_FIELDS).filter((k) => k.startsWith('actions.')).map((k) => camel(k.split('.')[1])));
  const modifiable = scanSchemaFields('routes/actions.ts')
    .filter((f) => f.schema === 'routes/actions.ts#patchBody' && !f.locked && f.field !== 'rationale' && !classifying.has(f.field) && !personBodies.has(f.field))
    .map((f) => f.field);
  const VALUES: Record<string, string> = { title: 'Riesame dei casi di ottobre', description: 'Descrizione cambiata dalla parte verificata' };

  it('il registro elenca i campi modificabili (controllo del generatore)', () => {
    expect(modifiable.sort()).toEqual(['description', 'title']);
    for (const f of modifiable) expect(VALUES[f], `valore di prova per ${f}`).toBeTruthy();
  });

  it('verifica anticipata: la parte verificata prova ogni campo (403); anche se il valore cambiasse, l’atto dell’auditor non diventa un coinvolgimento', async () => {
    const a = await earlyAction();
    const { involvementsOf, verifiedPartiesOf } = await import('../src/assurance/model.js');
    const { decideAssignment } = await import('../src/domain/policy.js');
    const snap = async () => {
      const w = await world();
      return {
        elena: involvementsOf(w, USER.elena, a.system_id).map((c) => c.key),
        parties: [...verifiedPartiesOf(w, a.system_id)].sort(),
        canLead: (await inTx((tx) => decideAssignment(tx, TENANT.alfa, USER.elena, 'verification', { systemId: a.system_id, field: 'audit_engagements.lead_auditor_id', what: 'prova' }))).allowed,
      };
    };
    const before = await snap();
    for (const f of [...modifiable, 'ownerId', 'verifierId']) {
      const value = f === 'ownerId' ? a.sys_owner : f === 'verifierId' ? USER.paolo : VALUES[f];
      const r = await call(app, 'PATCH', `/actions/${a.id}`, a.sys_owner, { [f]: value, rationale: R });
      expect([r.status, r.body?.error?.details?.rule], `${f}: ${JSON.stringify(r.body)}`).toEqual([403, 'SoD-AUD-10']);
    }
    // simulazione: i campi modificabili cambiano comunque (per qualunque via) — titolo senza il prefisso
    const [orig] = await sql(`select title, description from actions where id = $1`, [a.id]);
    for (const f of modifiable) await sql(`update actions set ${f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)} = $1 where id = $2`, [VALUES[f], a.id]);
    // l'auditor lavora: carica la prova
    const up = await uploadProof(a.id, USER.elena);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const after = await snap();
    expect(after).toEqual(before);
    expect(after.elena.filter((k) => k.includes(a.id))).toEqual([]);
    await sql(`update actions set title = $1, description = $2 where id = $3`, [orig.title, orig.description, a.id]);
  });

  it('controllo positivo: la prova su un’azione operativa resta un atto proprio (coinvolgimento dedotto)', async () => {
    const [o] = await sql(`select a.id, a.owner_id, a.system_id from actions a join users u on u.id = a.owner_id where a.tenant_id = $1 and a.duty_kind = 'operational' and a.status = 'open' and a.system_id is not null and u.role <> 'auditor' order by a.code limit 1`, [TENANT.alfa]);
    const up = await uploadProof(o.id, o.owner_id);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const { involvementsOf } = await import('../src/assurance/model.js');
    expect(involvementsOf(await world(), o.owner_id, o.system_id).some((c) => c.key === `action_execution:${o.id}`)).toBe(true);
  });

  it('l’istantanea dei doveri è registrata all’assegnazione e non si riscrive', async () => {
    const a = await earlyAction();
    const rows = await sql(`select field, user_id, duty_kind from duty_assignments where object_id = $1`, [a.id]);
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'owner_id', user_id: USER.elena, duty_kind: 'early_verification' })]));
    await expect(sql(`update duty_assignments set duty_kind = 'operational' where object_id = $1`, [a.id])).rejects.toThrow();
    await expect(sql(`delete from duty_assignments where object_id = $1`, [a.id])).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ T-200 */

describe('T-200 restituzione per singola attività', () => {
  it('scenario grande: 50 richieste al sostituto, ne risponde una → le altre 49 tornano; il sostituto non resta parte verificata', async () => {
    const E = await engAtCriteria(SYSTEM.forecastVendite);
    const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
    const owner = s.owner_id as string;
    const rs = await requests(E, 50);
    expect(new Set((await sql(`select assignee_id from tasks where id = any($1::uuid[])`, [rs.map((r) => r.taskId)])).map((x) => x.assignee_id))).toEqual(new Set([owner]));
    try {
      await disable([owner]);
      const subs = new Set((await sql(`select assignee_id from tasks where id = any($1::uuid[])`, [rs.map((r) => r.taskId)])).map((x) => x.assignee_id));
      expect(subs.size).toBe(1);
      const sub = [...subs][0] as string;
      expect(sub).not.toBe(owner);
      const up = await uploadDoc(E, sub, 'Risposta del sostituto', rs[0].id);
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const out = await reactivate(owner);
      expect(out.tasks).toBeGreaterThanOrEqual(49);
      const t = await sql(`select id, assignee_id, status from tasks where id = any($1::uuid[])`, [rs.map((r) => r.taskId)]);
      expect(t.filter((x) => x.assignee_id === owner && x.status === 'open').length).toBe(49);
      const q = await sql(`select id, assignee_id, status from audit_evidence_requests where id = any($1::uuid[])`, [rs.map((r) => r.id)]);
      expect(q.filter((x) => x.assignee_id === owner && x.status === 'open').length).toBe(49);
      expect(q.find((x) => x.id === rs[0].id)).toMatchObject({ assignee_id: sub });
      const view = (await call(app, 'GET', `/audit/engagements/${E}`, USER.elena)).body;
      expect(view.requests.find((x: any) => x.id === rs[1].id).assigneeId).toBe(owner);
      const hs = await sql(`select status from task_handoffs where task_id = any($1::uuid[])`, [rs.map((r) => r.taskId)]);
      expect(hs.filter((h) => h.status === 'returned').length).toBe(49);
      expect(hs.filter((h) => h.status === 'kept').length).toBe(1);
      // il sostituto, che ha risposto solo in sostituzione, non resta parte verificata
      const { verifiedPartiesOf } = await import('../src/assurance/model.js');
      expect(verifiedPartiesOf(await world(), SYSTEM.forecastVendite).has(sub)).toBe(false);
    } finally {
      await setActive([owner], true);
    }
  });

  it('il sostituto a sua volta disattivato: la richiesta torna alla prima persona (catena chiusa)', async () => {
    const E = await engAtCriteria(SYSTEM.forecastVendite);
    const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
    const owner = s.owner_id as string;
    const [r1] = await requests(E, 1);
    const caios = (await sql(`select id from users where tenant_id = $1 and role = 'caio' and active order by name`, [TENANT.alfa])).map((x) => x.id as string);
    try {
      await disable([owner]);
      const sub1 = (await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]))[0].assignee_id as string;
      await disable([sub1]);
      const sub2 = (await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]))[0].assignee_id as string;
      const chain = sub2 !== sub1;
      await reactivate(owner);
      const [t] = await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]);
      expect(t.assignee_id, JSON.stringify({ owner, sub1, sub2, caios })).toBe(owner);
      const open = await sql(`select count(*)::int as n from task_handoffs where task_id = $1 and status = 'open'`, [r1.taskId]);
      expect(open[0].n).toBe(0);
      if (chain) expect((await sql(`select status from task_handoffs where task_id = $1 and from_user_id = $2`, [r1.taskId, sub1]))[0].status).toBe('kept');
      await reactivate(sub1);
      expect((await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]))[0].assignee_id).toBe(owner);
    } finally {
      await setActive([owner, ...caios], true);
    }
  });

  it('doppia disattivazione: un solo passaggio aperto per attività, una sola restituzione, nessun doppione', async () => {
    const E = await engAtCriteria(SYSTEM.forecastVendite);
    const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
    const owner = s.owner_id as string;
    const [r1] = await requests(E, 1);
    try {
      await disable([owner]);
      await disable([owner]);
      expect((await sql(`select count(*)::int as n from task_handoffs where task_id = $1`, [r1.taskId]))[0].n).toBe(1);
      await reactivate(owner);
      await reactivate(owner);
      expect((await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]))[0].assignee_id).toBe(owner);
      expect((await sql(`select count(*)::int as n from tasks where status = 'open' and category = 'audit_evidence_request' and id = $1`, [r1.taskId]))[0].n).toBe(1);
      expect((await sql(`select status from task_handoffs where task_id = $1`, [r1.taskId])).map((h) => h.status)).toEqual(['returned']);
    } finally {
      await setActive([owner], true);
    }
  });

  it('chi nel frattempo non è più ammesso (non risponde più dell’impiego, o è entrato in conflitto) non riceve l’attività', async () => {
    const E = await engAtCriteria(SYSTEM.forecastVendite);
    const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
    const owner = s.owner_id as string;
    const [r1] = await requests(E, 1);
    try {
      await disable([owner]);
      const sub = (await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]))[0].assignee_id as string;
      // nel frattempo entra in squadra della verifica (conflitto: non risponde alle richieste della verifica in cui è)
      await sql(`insert into audit_engagement_members (tenant_id, engagement_id, user_id, role, added_by, added_at, acceptance) values ($1, $2, $3, 'member', $4, now(), 'accepted')`, [TENANT.alfa, E, owner, USER.elena]);
      await reactivate(owner);
      expect((await sql(`select assignee_id from tasks where id = $1`, [r1.taskId]))[0].assignee_id).toBe(sub);
      expect((await sql(`select status, resolution_note from task_handoffs where task_id = $1`, [r1.taskId]))[0]).toMatchObject({ status: 'kept', resolution_note: expect.stringMatching(/Non torna/) });
    } finally {
      await setActive([owner], true);
      await sql(`update ai_systems set owner_id = $1 where id = $2`, [owner, SYSTEM.forecastVendite]).catch(() => undefined);
    }
  });

  it('responsabile e verificatore di un’azione dei rilievi tornano se il sostituto non ci ha lavorato', async () => {
    // un rilievo in attesa di decisione nel seed: lo decide il responsabile dell'impiego (nasce l'azione)
    const [f] = await sql(`select a.id, a.owner_id from actions a where a.tenant_id = $1 and a.duty_kind = 'audit_finding' and a.status = 'awaiting_decision' order by a.code limit 1`, [TENANT.alfa]);
    expect(f, 'serve un rilievo in attesa di decisione nel seed').toBeTruthy();
    const d = await call(app, 'POST', `/audit/findings/${f.id}/decision`, f.owner_id, { decision: 'action', ownerId: f.owner_id, dueDate: '2027-01-31', rationale: R });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const [a] = await sql(`select id, owner_id, verifier_id, system_id from actions where id = $1`, [f.id]);
    expect(a.verifier_id).toBeTruthy();
    const field = async (name: 'owner_id' | 'verifier_id', who: string) => {
      try {
        await disable([who]);
        const [m] = await sql(`select ${name} as v from actions where id = $1`, [a.id]);
        const open = (await sql(`select count(*)::int as n from task_handoffs where task_id is null and subject_ref = $1 and field = $2 and status = 'open'`, [a.id, name]))[0].n;
        if (m.v === who) return { moved: false, open };
        await reactivate(who);
        return { moved: true, open, back: (await sql(`select ${name} as v from actions where id = $1`, [a.id]))[0].v === who, status: (await sql(`select status from task_handoffs where task_id is null and subject_ref = $1 and field = $2 order by created_at desc limit 1`, [a.id, name]))[0]?.status ?? null };
      } finally {
        await setActive([who], true);
      }
    };
    expect(await field('owner_id', a.owner_id)).toEqual({ moved: true, open: 1, back: true, status: 'returned' });
    const other = (await sql(`select count(*)::int as n from users where tenant_id = $1 and role = 'auditor' and active and id <> $2`, [TENANT.alfa, a.verifier_id]))[0].n;
    const v = await field('verifier_id', a.verifier_id);
    if (other > 0) expect(v).toEqual({ moved: true, open: 1, back: true, status: 'returned' });
    // nessun altro auditor nel tenant: il campo resta vuoto (nessun passaggio da restituire) e torna con il ricalcolo
    else expect(v).toMatchObject({ moved: true, open: 0, back: true });
    // il sostituto che ci ha lavorato la trattiene: un suo atto sull'azione
    try {
      await disable([a.owner_id]);
      const [m] = await sql(`select owner_id from actions where id = $1`, [a.id]);
      await sql(`insert into audit_events (tenant_id, actor_id, action, entity_type, entity_id, summary) values ($1, $2, 'action.proof_added', 'action', $3, 'Il sostituto ha caricato una prova')`, [TENANT.alfa, m.owner_id, a.id]);
      await reactivate(a.owner_id);
      expect((await sql(`select owner_id from actions where id = $1`, [a.id]))[0].owner_id).toBe(m.owner_id);
    } finally {
      await setActive([a.owner_id], true);
    }
  });

  it('progettazione del controllo umano: torna al responsabile dell’impiego se ancora ammesso e non lavorata', async () => {
    const [t] = await sql(`select t.id, t.assignee_id from tasks t join users u on u.id = t.assignee_id where t.tenant_id = $1 and t.status = 'open' and t.category in ('oversight_design', 'oversight_identify') and u.role <> 'caio' order by t.created_at limit 1`, [TENANT.alfa]);
    expect(t, 'serve un’attività di progettazione aperta nel seed').toBeTruthy();
    try {
      await disable([t.assignee_id]);
      expect((await sql(`select assignee_id from tasks where id = $1`, [t.id]))[0].assignee_id).not.toBe(t.assignee_id);
      await reactivate(t.assignee_id);
      expect((await sql(`select assignee_id from tasks where id = $1`, [t.id]))[0].assignee_id).toBe(t.assignee_id);
    } finally {
      await setActive([t.assignee_id], true);
    }
  });
});

/* ------------------------------------------------------------------ residui del database */

describe('residui del database (provati come agh_app)', () => {
  let appPool: pg.Pool;
  beforeAll(() => {
    appPool = new pg.Pool({ connectionString: TEST_DB, max: 1 });
  });
  afterAll(async () => {
    await appPool?.end();
  });
  /** Una transazione come agh_app con la persona e il tenant della sessione impostati. */
  async function asApp(userId: string | null, q: string, params: unknown[] = [], extra = '') {
    const c = await appPool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      if (userId) await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
      if (extra) await c.query(extra);
      const r = await c.query(q, params);
      await c.query('commit');
      return r.rows;
    } catch (e) {
      await c.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  it('la versione del punto non avanza senza un’approvazione registrata dalla funzione; un’approvazione inventata è respinta', async () => {
    const [p] = await sql(`select id, version, system_id from decision_points where tenant_id = $1 order by code limit 1`, [TENANT.alfa]);
    await expect(asApp(USER.fserra, `update decision_points set version = version + 1, step = null, status = 'approved' where id = $1`, [p.id])).rejects.toThrow();
    await expect(asApp(USER.fserra, `insert into decision_point_approvals (tenant_id, decision_point_id, version, task_id, approved_by) values ($1, $2, $3, gen_random_uuid(), $4)`, [TENANT.alfa, p.id, p.version + 1, USER.fserra])).rejects.toThrow();
    // la funzione rifiuta un'attività che non è un'approvazione completata dalla persona
    const [t] = await sql(`select id from tasks where tenant_id = $1 and category <> 'oversight_approval' limit 1`, [TENANT.alfa]);
    await expect(asApp(USER.fserra, `select record_point_approval($1, $2, $3, $4, 'approve', $5)`, [TENANT.alfa, p.id, t.id, USER.fserra, p.version + 1])).rejects.toThrow();
    expect((await sql(`select version from decision_points where id = $1`, [p.id]))[0].version).toBe(p.version);
  });

  it('i passaggi di mano sono in sola aggiunta: si chiudono soltanto (mai riaperti, riscritti o cancellati)', async () => {
    const [h] = await sql(`select id, status from task_handoffs where tenant_id = $1 and status <> 'open' limit 1`, [TENANT.alfa]);
    expect(h, 'serve un passaggio già chiuso (dai test sopra)').toBeTruthy();
    await expect(asApp(USER.fserra, `update task_handoffs set status = 'open', resolved_at = null where id = $1`, [h.id])).rejects.toThrow();
    await expect(asApp(USER.fserra, `update task_handoffs set to_user_id = $2 where id = $1`, [h.id, USER.fserra])).rejects.toThrow();
    await expect(asApp(USER.fserra, `delete from task_handoffs where id = $1`, [h.id])).rejects.toThrow();
  });

  it('la risposta all’invito la dà solo l’invitato (app.user_id), non altri per lui', async () => {
    const r = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.risposteHr, ...WIN });
    const E = r.body.engagement.id as string;
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.chiara })).status).toBe(201);
    await expect(asApp(USER.elena, `update audit_engagement_members set acceptance = 'declined' where engagement_id = $1 and user_id = $2`, [E, USER.chiara])).rejects.toThrow();
    await expect(asApp(null, `update audit_engagement_members set acceptance = 'accepted' where engagement_id = $1 and user_id = $2`, [E, USER.chiara])).rejects.toThrow();
    const ok = await call(app, 'POST', `/audit/engagements/${E}/team/decline`, USER.chiara, { note: 'Non disponibile.' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await sql(`select acceptance, responded_by from audit_engagement_members where engagement_id = $1 and user_id = $2`, [E, USER.chiara]))[0]).toEqual({ acceptance: 'declined', responded_by: USER.chiara });
  });

  it('SoD-AUD-7 nel database: un membro di squadra non diventa verificatore per SQL; il ricalcolo automatico è distinto dal segno', async () => {
    const r = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.forecastVendite, ...WIN });
    const E = r.body.engagement.id as string;
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.paolo })).status).toBe(201);
    const [o] = await sql(`select id from actions where tenant_id = $1 and duty_kind = 'operational' and status = 'open' and system_id = $2 and owner_id <> $3 limit 1`, [TENANT.alfa, SYSTEM.forecastVendite, USER.paolo]);
    if (!o) return;
    await expect(asApp(USER.fserra, `update actions set verifier_id = $1 where id = $2`, [USER.paolo, o.id])).rejects.toThrow(/SoD-AUD-7/);
    // con il segno del ricalcolo automatico il database non blocca (la regola resta nel punto unico del server)
    const rows = await asApp(null, `update actions set verifier_id = $1 where id = $2 returning id`, [USER.paolo, o.id], `select set_config('app.auto_assign', 'on', true)`).catch((e) => e as Error);
    expect(Array.isArray(rows), String(rows)).toBe(true);
  });
});
