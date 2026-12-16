/**
 * Identità delle persone (docs/analisi/10-mvp3/10-identita-delle-persone.md): identità → verifica → conferma → concessione;
 * indipendenza calcolata sullo stato attuale (anche alla lettura, senza scrivere); identità stabile (si chiude la persona,
 * non si ricollega). Comprende i casi dei giri di sicurezza T-113, T-117, T-127, T-132, T-134, T-135, T-138, T-141, T-142.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { activateRegister, call, freshApp, RAT, roleId, S, U, withPg } from './helpers.js';
import { nameTokens, sameName, similarName, tokensMatch } from '../src/mvp3/people/identity.js';

let app: FastifyInstance;
let REVIEWER: string;
let OVERSIGHT: string;

beforeAll(async () => {
  app = await freshApp();
  await activateRegister(app);
  REVIEWER = await roleId(app, 'Revisore delle decisioni');
  OVERSIGHT = await roleId(app, 'Operatore di sorveglianza');
});
afterAll(async () => {
  await app?.close();
});

const dec = (task: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${task}/decision`, user, { action, rationale: RAT });
const body = (assessorUserId: string) => ({
  method: 'practical',
  assessedOn: '2026-11-25',
  passed: true,
  evidenceKind: 'internal_documented_test',
  documentReference: 'Verbale della prova pratica n. 15',
  assessorUserId,
});
const assess = (pr: string, user: string, assessor: string) => call(app, 'POST', `/people/person-roles/${pr}/assessments`, user, body(assessor));
async function row(displayName: string, opts: { user?: string; systemId?: string; role?: string; basis?: string; userId?: string } = {}) {
  const r = await call(app, 'POST', '/people/person-roles', opts.user ?? U.davide, {
    newPerson: { displayName, employmentType: 'employee', ...(opts.userId ? { userId: opts.userId } : {}) },
    roleProfileId: opts.role ?? REVIEWER,
    systemId: opts.systemId ?? S.risposteHr,
    basis: opts.basis ?? 'decision',
    rationale: RAT,
  });
  if (r.status !== 201) return { status: r.status, body: r.body, id: '', personId: '' };
  const personId = r.body.personId ?? (await call(app, 'GET', '/people/person-roles?limit=100', U.davide)).body.items.find((i: any) => i.id === r.body.id).personId;
  return { status: 201, body: r.body, id: r.body.id as string, personId: personId as string };
}
const link = (personId: string, userId: string | null, extra: Record<string, unknown> = {}, user = U.davide) =>
  call(app, 'POST', `/people/persons/${personId}/link-user`, user, { userId, rationale: RAT, ...extra });
const rowOf = async (id: string) => (await call(app, 'GET', '/people/person-roles?limit=100&includeEnded=true', U.davide)).body.items.find((i: any) => i.id === id);

/** Percorso completo fino alla concessione, con conferma (verificatore o testimone) se richiesta. */
async function grantFor(prId: string, recorder: string, assessor: string) {
  const a = await assess(prId, recorder, assessor);
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  if (a.body.confirmationTaskId) {
    const t = await call(app, 'GET', `/tasks/${a.body.confirmationTaskId}`, U.davide);
    expect((await dec(a.body.confirmationTaskId, t.body.assigneeId)).status).toBe(200);
  }
  const gc = await call(app, 'GET', `/people/person-roles/${prId}/grant-conditions`, U.davide);
  const g = await call(app, 'GET', `/tasks/${gc.body.taskId}`, U.davide);
  const d = await dec(gc.body.taskId, g.body.assigneeId);
  return { a, grantTaskId: gc.body.taskId, decision: d };
}

describe('confronto dei nomi (aiuto, non difesa)', () => {
  it('ordine, maiuscole, accenti, punteggiatura, omoglifi, refusi e diminutivi', () => {
    for (const v of ['Moretti Giulia', 'MORETTI Giulia', 'Moretti, Giulia', 'Morettì Giùlia', 'Moretti-Giulia']) expect(sameName(v, 'Giulia Moretti'), v).toBe(true);
    expect(nameTokens('Moretti, Giulia')).toEqual(['giulia', 'moretti']);
    for (const v of ['G. Moretti', 'Moretti', 'Giulia Maria Moretti']) expect(similarName(v, 'Giulia Moretti'), v).toBe(true);
    for (const v of ['Paolo Grecco', 'Paolino Greco', 'Pablo Greco', 'Paolo Grеco', 'Рaolo Greco']) expect(similarName(v, 'Paolo Greco'), v).toBe(true);
    expect(tokensMatch('grecco', 'greco')).toBe(true);
    for (const v of ['G. M.', 'Laura Conti', 'Giulia Rossi Bianchi']) expect(similarName(v, 'Giulia Moretti'), v).toBe(false);
    expect(similarName('Mario Rossi', 'Marco Rinaldi')).toBe(false);
  });
});

describe('1. identità prima di tutto', () => {
  it('nessuna verifica di una persona da chiarire: il server dice che cosa manca e chi lo fa', async () => {
    const r = await row('Ottavio Neri');
    const a = await assess(r.id, U.laura, U.laura);
    expect(a.status).toBe(409);
    expect(a.body.error).toMatchObject({ code: 'IDENTITY_NOT_RESOLVED', details: { identity: 'unresolved', who: 'hr', next: 'link_or_declare' } });
    expect(a.body.error.message).toMatch(/HR chiarisce chi è la persona/);
    expect((await rowOf(r.id))).toMatchObject({ identity: 'unresolved', nextStep: 'resolve_identity' });
    // anche nel database
    await withPg(true, async (c) => {
      const coll = await c.query(`select id from worker_data_collections where status = 'active' and purpose = 'qualification_register' limit 1`);
      await expect(
        c.query(
          `insert into learning_assessments (tenant_id, person_role_id, method, method_allowed, assessed_on, passed, assessor_user_id, evidence_kind, document_reference, collection_id, recorded_by)
           select pr.tenant_id, pr.id, 'practical', true, '2026-11-20', true, $2, 'internal_documented_test', 'x', $3, $2 from person_roles pr where pr.id = $1`,
          [r.id, U.laura, coll.rows[0].id],
        ),
      ).rejects.toThrow(/identità della persona non chiarita/);
    });
  });

  it('collegamento in attesa di conferma: la verifica aspetta l\'utente indicato', async () => {
    const r = await row('Nadia Corti');
    const prop = await link(r.personId, U.chiara, { confirmMismatch: true });
    expect(prop.status).toBe(202);
    expect((await rowOf(r.id)).nextStep).toBe('await_link_confirmation');
    const a = await assess(r.id, U.laura, U.laura);
    expect(a.body.error).toMatchObject({ code: 'IDENTITY_NOT_RESOLVED', details: { identity: 'pending_link', who: 'linked_user' } });
    expect((await call(app, 'GET', '/me/qualifications', U.chiara)).body.person).toBeNull();
    expect((await dec(prop.body.userTaskId, U.chiara)).status).toBe(200);
    expect((await call(app, 'GET', '/me/qualifications', U.chiara)).body.person.displayName).toBe('Nadia Corti');
    // persona collegata, verifica condotta e registrata da Laura: nessuna conferma, concessione diretta
    const { a: a2, decision } = await grantFor(r.id, U.laura, U.laura);
    expect(a2.body).toMatchObject({ confirmation: 'not_required', grantTaskId: expect.any(String) });
    expect(decision.status).toBe(200);
  });

  it('dichiarata non utente: chi conduce e registra da sé ha bisogno di un testimone; la sequenza arriva alla concessione', async () => {
    const r = await row('Bruno Testa');
    expect((await link(r.personId, null)).body.identity).toBe('declared');
    const a = await assess(r.id, U.paolo, U.paolo);
    expect(a.body).toMatchObject({ confirmation: 'pending', confirmationKind: 'witness' });
    expect((await rowOf(r.id))).toMatchObject({ state: 'in_assessment', nextStep: 'await_confirmation' });
    expect([403, 404]).toContain((await dec(a.body.confirmationTaskId, U.paolo)).status);
    const w = await call(app, 'GET', `/tasks/${a.body.confirmationTaskId}`, U.davide);
    expect(w.body.assigneeId).not.toBe(U.paolo);
    expect((await dec(a.body.confirmationTaskId, w.body.assigneeId)).status).toBe(200);
    expect((await rowOf(r.id)).nextStep).toBe('grant');
    const gc = await call(app, 'GET', `/people/person-roles/${r.id}/grant-conditions`, U.davide);
    const t = await call(app, 'GET', `/tasks/${gc.body.taskId}`, U.davide);
    const f = Object.fromEntries(t.body.facts.map((x: any) => [x.label, x.value]));
    expect(f).toMatchObject({ 'Condotta da': 'Paolo Greco', 'Registrata da': 'Paolo Greco' });
    expect(f['Identità']).toMatch(/Dichiarata non utente/);
    expect((await dec(gc.body.taskId, t.body.assigneeId)).status).toBe(200);
    expect((await rowOf(r.id)).qualification.status).toBe('valid');
  });

  it('dopo un rifiuto della conferma la riga non dice «in verifica» né offre la concessione', async () => {
    const r = await row('Ilaria Ponti');
    await link(r.personId, null);
    const a = await assess(r.id, U.davide, U.elena);
    expect((await dec(a.body.confirmationTaskId, U.elena, 'reject')).status).toBe(200);
    expect(await rowOf(r.id)).toMatchObject({ state: 'identified', nextStep: 'record_assessment' });
  });
});

describe('2. indipendenza dalla persona (funzione unica)', () => {
  it('chi è o potrebbe essere la persona non verifica, non registra, non conferma, non concede (nomi simili, owner, chi l\'ha inserita)', async () => {
    for (const name of ['Paolo Grecco', 'Paolino Greco', 'GRECO Paolo', 'Paolo Grеco']) {
      const r = await row(name);
      await link(r.personId, null);
      expect((await assess(r.id, U.paolo, U.paolo)).status, name).toBe(403);
      expect((await assess(r.id, U.davide, U.paolo)).status, name).toBe(403);
    }
    // l'owner dell'impiego non verifica una persona non collegata, con qualunque nome
    const o = await row('Anna Bianchi', { role: OVERSIGHT, systemId: S.selezioneCv, basis: 'oversight' });
    await link(o.personId, null);
    expect((await assess(o.id, U.davide, U.giulia)).status).toBe(403);
    // chi ha inserito la persona non ne conduce la verifica
    const c = await row('Lino Ferri');
    await link(c.personId, null, {}, U.davide);
    const self = await assess(c.id, U.davide, U.davide);
    expect(self.status).toBe(403);
    expect(self.body.error.message).toBe('Non puoi condurre la verifica di una persona che hai inserito tu: la conduce un’altra persona.');
    // HR non dichiara non utente una persona dal nome simile al proprio
    const d = await row('D. Ruggiero', { user: U.fserra });
    expect((await link(d.personId, null)).status).toBe(403);
  });

  it('T-141: «No, non sono io» stacca subito l’utente ma la riga resta nel denominatore, scoperta, finché decide una seconda persona', async () => {
    const r = await row('Elena Marchi');
    const l = await link(r.personId, U.elena);
    expect(l.body).toMatchObject({ identity: 'linked', mode: 'immediate' });
    expect((await grantFor(r.id, U.davide, U.paolo)).decision.status).toBe(200);
    expect((await call(app, 'GET', '/me/qualifications', U.elena)).body.items).toHaveLength(1);
    // Elena contesta: non vede più nulla, la qualificazione è revocata, la riga NON esce
    expect((await dec(l.body.noticeTaskId, U.elena, 'reject')).status).toBe(200);
    expect((await call(app, 'GET', '/me/qualifications', U.elena)).body.person).toBeNull();
    const after = await rowOf(r.id);
    expect(after).toMatchObject({ identity: 'contested', state: 'identified', endedOn: null, nextStep: 'resolve_contest' });
    expect(after.qualification.status).toBe('revoked');
    const db0 = await withPg(true, (c) => c.query(`select ended_on, end_reason, state from person_roles where id = $1`, [r.id]));
    expect(db0.rows[0]).toMatchObject({ ended_on: null, end_reason: null, state: 'identified' }); // nel denominatore, scoperta
    // nessuna azione di una sola persona interessata la fa uscire: né HR né Elena
    expect((await call(app, 'POST', `/people/persons/${r.personId}/close`, U.davide, { rationale: RAT })).body.error.code).toBe('CONTEST_PENDING');
    expect((await link(r.personId, U.paolo, { confirmMismatch: true })).body.error.code).toBe('CONTEST_PENDING');
    expect((await assess(r.id, U.davide, U.laura)).body.error).toMatchObject({ code: 'IDENTITY_NOT_RESOLVED', details: { identity: 'contested', next: 'resolve_contest' } });
    // decide una seconda persona: HR che ha collegato (coinvolto) no → l'altra persona HR (giro 23: Teresa, nel seme);
    // contestazione anomala (il nome coincide)
    const t = await withPg(true, (c) => c.query(`select id, assignee_id, facts, allowed_actions from tasks where category = 'person_contest_resolution' and resolves_condition = $1`, ['person:' + r.personId]));
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0].assignee_id).toBe(U.teresa);
    expect(t.rows[0].facts.map((f: any) => f.label)).toContain('Anomalia');
    const tv = await call(app, 'GET', `/tasks/${t.rows[0].id}`, U.teresa);
    expect(tv.body.actionLabels).toMatchObject({ approve: 'Il ruolo non è più occupato: chiudi la persona' });
    expect([403, 404]).toContain((await dec(t.rows[0].id, U.elena)).status);
    expect([403, 404]).toContain((await dec(t.rows[0].id, U.davide)).status);
    expect((await dec(t.rows[0].id, U.teresa, 'request_integration')).status).toBe(200);
    expect(await rowOf(r.id)).toMatchObject({ identity: 'unresolved', nextStep: 'resolve_identity', endedOn: null });
    // chi ha contestato non si ricollega: il ciclo non si riapre
    expect((await link(r.personId, U.elena)).body.error.code).toBe('CONTESTED_BY_USER');
  });

  it('T-141: contestazione ripetuta su una persona reinserita → segnalata; la seconda persona chiude; HR ritrova la persona chiusa con il motivo', async () => {
    const r = await row('Elena  Marchi');
    if (r.status !== 201) return expect.fail(JSON.stringify(r.body));
    const l = await link(r.personId, U.elena);
    expect(l.body).toMatchObject({ identity: 'linked', mode: 'immediate' });
    expect((await dec(l.body.noticeTaskId, U.elena, 'reject')).status).toBe(200);
    const ev = await withPg(true, (c) => c.query(`select after from audit_events where action = 'person.link_contested' and entity_id = $1`, [r.personId]));
    expect(ev.rows[0].after).toMatchObject({ repeated: true, anomalous: true });
    const t = await withPg(true, (c) => c.query(`select id, assignee_id from tasks where category = 'person_contest_resolution' and resolves_condition = $1`, ['person:' + r.personId]));
    expect((await dec(t.rows[0].id, t.rows[0].assignee_id, 'approve')).status).toBe(200);
    expect(await rowOf(r.id)).toMatchObject({ identity: 'closed', state: 'ended' });
    const closed = await call(app, 'GET', '/people/persons/closed', U.davide);
    expect(closed.status).toBe(200);
    const mine = closed.body.items.find((i: any) => i.personId === r.personId);
    expect(mine).toMatchObject({ displayName: 'Elena  Marchi', closedReason: 'identity_contested', closedReasonText: expect.stringMatching(/non è più occupato/) });
    expect(mine.roles).toHaveLength(1);
    const aud = await call(app, 'GET', '/people/persons/closed', U.elena);
    expect(aud.status).toBe(200);
    expect(aud.body.items.find((i: any) => i.personId === r.personId).displayName).toBeUndefined();
    expect((await call(app, 'GET', '/people/persons/closed', U.paolo)).status).toBe(403);
  });

  it('T-142: alla lettura l’indipendenza persa si CALCOLA (nessuna scrittura, letture concorrenti); la scrive una volta sola l’orologio delle scadenze', async () => {
    const r = await row('Remo Galli', { role: OVERSIGHT, systemId: S.analisiDocumenti, basis: 'oversight' });
    await link(r.personId, null);
    const g = await grantFor(r.id, U.laura, U.laura);
    expect(g.decision.status).toBe(200);
    // l'impiego cambia owner: ora l'owner è chi ha condotto la verifica (persona non collegata)
    await withPg(true, (c) => c.query(`update ai_systems set owner_id = $1 where id = $2`, [U.laura, S.analisiDocumenti]));
    const reads = await Promise.all([rowOf(r.id), rowOf(r.id), rowOf(r.id), rowOf(r.id), call(app, 'GET', '/people/overview', U.davide), rowOf(r.id)]);
    const q = reads[0].qualification;
    expect(q).toMatchObject({ status: 'under_review', reviewTrigger: 'independence_lost', reviewReason: expect.stringMatching(/owner dell’impiego/) });
    const count = () =>
      withPg(true, async (c) => ({
        ev: (await c.query(`select count(*)::int n from audit_events where action = 'qualification.independence_lost' and entity_id = $1`, [q.id])).rows[0].n,
        tasks: (await c.query(`select count(*)::int n from tasks t join qualification_review_openings o on o.task_id = t.id where o.qualification_id = $1`, [q.id])).rows[0].n,
        openings: (await c.query(`select count(*)::int n from qualification_review_openings where qualification_id = $1`, [q.id])).rows[0].n,
        status: (await c.query(`select status from qualifications where id = $1`, [q.id])).rows[0].status,
      }));
    expect(await count()).toEqual({ ev: 0, tasks: 0, openings: 0, status: 'valid' }); // le letture non scrivono
    // due passaggi concorrenti (transazioni distinte, senza lock consultivo) + il giro dell'orologio: un evento, un'attività
    const { createDb, withTenant } = await import('../src/db/client.js');
    const { applyIndependenceLoss } = await import('../src/mvp3/people/independence.js');
    const { runDeadlineJob } = await import('../src/jobs/deadlines.js');
    const { db, pool } = createDb(process.env.MVP3_DATABASE_URL ?? 'postgres://agh_app:agh_app_dev@127.0.0.1:5433/agh_mvp3');
    try {
      const n = await Promise.all([1, 2, 3].map(() => withTenant(db, '10000000-0000-4000-8000-000000000001', (tx) => applyIndependenceLoss(tx, '10000000-0000-4000-8000-000000000001'))));
      expect(n.reduce((s, x) => s + x, 0)).toBe(1);
      await runDeadlineJob(db, { tenantId: '10000000-0000-4000-8000-000000000001' });
    } finally {
      await pool.end();
    }
    expect(await count()).toEqual({ ev: 1, tasks: 1, openings: 1, status: 'under_review' });
    const t = await withPg(true, (c) => c.query(`select t.assignee_id from tasks t join qualification_review_openings o on o.task_id = t.id where o.qualification_id = $1`, [q.id]));
    expect(t.rows[0].assignee_id).not.toBe(U.laura);
    // la motivazione precisa arriva nella riga, in parole semplici
    expect((await rowOf(r.id)).qualification.reviewReason).toMatch(/owner dell’impiego/);
    expect((await call(app, 'POST', `/people/qualifications/${q.id}/review`, U.davide, { outcome: 'confirmed', rationale: RAT })).body.error.code).toBe('INDEPENDENCE_LOST');
    await withPg(true, (c) => c.query(`update ai_systems set owner_id = $1 where id = $2`, [U.marco, S.analisiDocumenti]));
  });

  it('T-142: la chiusura di un riesame registra prima l’indipendenza persa calcolata (nessun «confermato» possibile)', async () => {
    const r = await row('Gino Fabbri', { role: OVERSIGHT, systemId: S.analisiDocumenti, basis: 'oversight' });
    await link(r.personId, null);
    expect((await grantFor(r.id, U.laura, U.laura)).decision.status).toBe(200);
    await withPg(true, (c) => c.query(`update ai_systems set owner_id = $1 where id = $2`, [U.laura, S.analisiDocumenti]));
    const q = (await rowOf(r.id)).qualification;
    const res = await call(app, 'POST', `/people/qualifications/${q.id}/review`, U.davide, { outcome: 'reassess', rationale: RAT });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ev = await withPg(true, (c) => c.query(`select count(*)::int n from audit_events where action = 'qualification.independence_lost' and entity_id = $1`, [q.id]));
    expect(ev.rows[0].n).toBe(1);
    await withPg(true, (c) => c.query(`update ai_systems set owner_id = $1 where id = $2`, [U.marco, S.analisiDocumenti]));
  });
});
describe('3. identità stabile', () => {
  it('collegata o dichiarata non cambia; nome diverso → proposta da confermare; chiusura con qualificazioni vive → seconda persona', async () => {
    const r = await row('Paolo Greco');
    expect((await link(r.personId, U.elena)).body.error.code).toBe('LINK_NAME_MISMATCH');
    const prop = await link(r.personId, U.elena, { confirmMismatch: true });
    expect(prop.status).toBe(202);
    expect(prop.body.secondTaskId).toBeTruthy(); // Paolo ha un nome simile: serve anche una seconda persona
    expect((await dec(prop.body.userTaskId, U.elena, 'reject')).status).toBe(200);
    expect((await call(app, 'GET', `/tasks/${prop.body.secondTaskId}`, U.fserra)).body.status).toBe('cancelled');
    expect((await link(r.personId, U.paolo)).body).toMatchObject({ identity: 'linked' });
    expect((await link(r.personId, null)).body.error.code).toBe('PERSON_ALREADY_LINKED');
    // dichiarata: non si collega più
    const d = await row('Tullio Sarti');
    await link(d.personId, null);
    expect((await link(d.personId, U.sara, { confirmMismatch: true })).body.error.code).toBe('IDENTITY_ALREADY_CLEARED');
    // chiusura per identità sbagliata: con una qualificazione viva serve una seconda persona
    expect((await grantFor(d.id, U.laura, U.laura)).decision.status).toBe(200);
    const close = await call(app, 'POST', `/people/persons/${d.personId}/close`, U.davide, { rationale: RAT });
    expect(close.status).toBe(202);
    const t = await call(app, 'GET', `/tasks/${close.body.taskId}`, U.fserra);
    expect([U.fserra, U.laura]).toContain(t.body.assigneeId);
    expect((await dec(close.body.taskId, t.body.assigneeId)).status).toBe(200);
    expect(await rowOf(d.id)).toMatchObject({ identity: 'closed', state: 'ended' });
    // nel database: una persona chiusa non si riapre, un collegamento non cambia
    await withPg(true, async (c) => {
      await expect(c.query(`update persons set status = 'active', left_on = null where id = $1`, [d.personId])).rejects.toThrow(/non si riapre/);
      await expect(c.query(`update persons set user_id = $2 where id = $1`, [r.personId, U.elena])).rejects.toThrow(/non cambia/);
    });
  });

  it('varianti: creazione con utente dal nome diverso, utente già collegato, proposta a sé stessi', async () => {
    expect((await row('Mirko Sala', { userId: U.marco })).body.error.code).toBe('LINK_NAME_MISMATCH');
    const a = await row('Tea Rossi');
    expect((await link(a.personId, U.paolo, { confirmMismatch: true })).body.error.code).toBe('PERSON_EXISTS');
    expect((await link(a.personId, U.davide, { confirmMismatch: true })).status).toBe(403);
  });
});
