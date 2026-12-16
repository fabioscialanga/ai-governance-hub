/**
 * audit-0.10.2 — sedicesima riprova.
 * T-208: il giro periodico elabora ogni oggetto nel suo punto di salvataggio; un dato anomalo (un'esclusione di
 * comunicazione senza destinatario che punta a una comunicazione inesistente) viene saltato e registrato, gli altri
 * oggetti dello stesso tenant sono elaborati, l'altro tenant non è toccato; più giri consecutivi → avviso urgente.
 * Catena delle impronte: verifica integra dopo il seed, rottura trovata al primo punto, chiusura di segmento degli
 * eventi di sicurezza che resta verificabile, rotta di sola lettura, verifica nel giro quotidiano.
 * Debito: riapertura motivata del tetto delle riduzioni (SoD-RED-3), avviso di decadenza di nuovo «non letto»,
 * segnale di insistenza una volta al giorno e al CAIO se manca il vertice.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
const j = (r: { body: any }) => JSON.stringify(r.body);
/** Chiave di aggregazione valida (64 esadecimali) per gli eventi di sicurezza di prova. */
const K = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const A = K('t208-a');
const OLD = ['t208-old1', 't208-old2', 't208-old3'].map(K);
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function withDb<T>(fn: (db: any) => Promise<T>): Promise<T> {
  const { createDb } = await import('../src/db/client.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return await fn(db);
  } finally {
    await pool.end();
  }
}
const refNow = () => new Date(`2026-11-30T${new Date().toISOString().slice(11)}`);
const nowIso = (minus = 0) => new Date(refNow().getTime() - minus).toISOString();

async function runJob(at?: Date) {
  const { runDeadlineJob } = await import('../src/jobs/deadlines.js');
  const { now } = await import('../src/util/clock.js');
  const errors: string[] = [];
  const r = await withDb((db) => runDeadlineJob(db, { at: at ?? now(), onError: (_t, e) => errors.push(String((e as Error)?.stack ?? e)) }));
  // nessun tenant fallisce per intero: l'errore resta sull'oggetto
  expect(errors).toEqual([]);
  expect(r.failed).toEqual([]);
  return r;
}

/** Clona un'attività esistente del tenant con i campi indicati (superutente, trigger sospesi per la sola copia). */
async function cloneTask(tenantId: string, patch: Record<string, unknown>): Promise<string> {
  const id = crypto.randomUUID();
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    await c.query(
      `insert into tasks select (jsonb_populate_record(null::tasks, to_jsonb(t) || $2::jsonb)).* from tasks t where t.tenant_id = $1 order by t.created_at limit 1`,
      [tenantId, JSON.stringify({ id, ...patch })],
    );
    await c.query('commit');
    return id;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
}, 180_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('T-208: un oggetto anomalo non ferma il giro', () => {
  let bad: string;
  let good: string;
  const created = new Date(refNow().getTime() - 3 * 86_400_000).toISOString();

  it('dato anomalo saltato e registrato; gli altri oggetti dello stesso tenant elaborati; l’altro tenant non toccato', async () => {
    // l'anomalia: esclusione di una comunicazione senza destinatario che punta a una comunicazione che non esiste
    bad = await cloneTask(TENANT.alfa, {
      category: 'obligation_exclusion', kind: 'decision', status: 'open', outcome: null, assignee_id: null, escalation: null,
      resolves_condition: `obligation:${crypto.randomUUID()}`, subject_type: null, subject_id: null, workflow_instance_id: null,
      evidence_id: null, created_at: created, updated_at: created, title: 'Esclusione anomala (prova T-208)',
    });
    // un oggetto sano nello stesso tenant: attività in ritardo con la regola predefinita (sollecito «due»)
    good = await cloneTask(TENANT.alfa, {
      status: 'open', outcome: null, escalation: 'default', escalation_level: 0, assignee_id: USER.laura,
      due_date: '2026-11-20', due_at: null, workflow_instance_id: null, resolves_condition: null, created_at: created, updated_at: created,
      title: 'Attività sana in ritardo (prova T-208)',
    });
    const betaEventsBefore = Number((await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'job.item_failed'`, [TENANT.beta]))[0].n);

    await runJob();

    // l'oggetto sano è stato elaborato
    expect((await sql(`select count(*)::int as n from deadline_events where tenant_id = $1 and dedupe_key = $2`, [TENANT.alfa, `task:${good}:rule:due`]))[0].n).toBe(1);
    expect((await sql(`select count(*)::int as n from audit_events where action = 'task.overdue' and entity_id = $1`, [good]))[0].n).toBe(1);
    // e così le sezioni che vengono DOPO quella dell'errore (verifica della catena del giorno)
    expect((await sql(`select count(*)::int as n from event_chain_checks where tenant_id = $1`, [TENANT.alfa]))[0].n).toBeGreaterThanOrEqual(2);
    // l'anomalia è rimasta com'era, registrata
    expect((await sql(`select status::text from tasks where id = $1`, [bad]))[0].status).toBe('open');
    const f = await sql(`select job, entity_type, entity_id, category, message, consecutive, resolved_at from job_item_failures where tenant_id = $1`, [TENANT.alfa]);
    expect(f.length, JSON.stringify(f)).toBe(1);
    expect(f[0]).toMatchObject({ job: 'lapses.sweep', entity_type: 'task', entity_id: bad, category: 'obligation_exclusion', consecutive: 1, resolved_at: null });
    expect(f[0].message.length).toBeLessThanOrEqual(200);
    expect(f[0].message).not.toMatch(/select|insert|update|\$\d/i);
    const ev = await sql(`select after from audit_events where tenant_id = $1 and action = 'job.item_failed'`, [TENANT.alfa]);
    expect(ev.length).toBe(1);
    expect(ev[0].after).toMatchObject({ job: 'lapses.sweep', entityType: 'task', entityId: bad, consecutive: 1 });
    // avviso al CAIO, non urgente al primo giro
    const n = await sql(`select title, urgent from notifications where tenant_id = $1 and event = 'job.items_failed' and user_id = $2`, [TENANT.alfa, USER.fserra]);
    expect(n.length).toBe(1);
    expect(n[0].title).toMatch(/^1 scadenza non elaborata/);
    // audit-0.10.3: il titolo dice che cosa non è stato elaborato, in parole
    expect(n[0].title).toContain('decadenza delle proposte senza chi decide: attività «Esclusione anomala (prova T-208)»');
    expect(n[0].urgent).toBe(false);
    // l'altro tenant: nessun errore, nessun evento, nessun avviso, ma il suo giro è avvenuto
    expect((await sql(`select count(*)::int as n from job_item_failures where tenant_id = $1`, [TENANT.beta]))[0].n).toBe(0);
    expect(Number((await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'job.item_failed'`, [TENANT.beta]))[0].n)).toBe(betaEventsBefore);
    expect((await sql(`select count(*)::int as n from notifications where tenant_id = $1 and event = 'job.items_failed'`, [TENANT.beta]))[0].n).toBe(0);
    expect((await sql(`select count(*)::int as n from event_chain_checks where tenant_id = $1`, [TENANT.beta]))[0].n).toBeGreaterThanOrEqual(2);
  });

  it('riepilogo interrogabile: CAIO sì, altri ruoli no; l’altro tenant non vede nulla', async () => {
    const r = await call(app, 'GET', '/jobs/failures', USER.fserra);
    expect(r.status, j(r)).toBe(200);
    expect(r.body).toMatchObject({ open: 1, persistent: 0 });
    expect(r.body.items[0]).toMatchObject({ job: 'lapses.sweep', entityType: 'task', entityId: bad, consecutive: 1, open: true, persistent: false });
    for (const u of [USER.sara, USER.laura, USER.elena]) expect((await call(app, 'GET', '/jobs/failures', u)).status).toBe(403);
    const beta = await call(app, 'GET', '/jobs/failures', USER.anna);
    expect(beta.status).toBe(200);
    expect(beta.body).toMatchObject({ open: 0, items: [] });
  });

  it('più giri consecutivi: il contatore sale, un evento al giorno, al terzo l’avviso diventa urgente', async () => {
    await runJob();
    let f = (await sql(`select consecutive from job_item_failures where tenant_id = $1 and resolved_at is null`, [TENANT.alfa]))[0];
    expect(f.consecutive).toBe(2);
    expect((await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'job.item_failed'`, [TENANT.alfa]))[0].n).toBe(1);
    await runJob();
    f = (await sql(`select consecutive from job_item_failures where tenant_id = $1 and resolved_at is null`, [TENANT.alfa]))[0];
    expect(f.consecutive).toBe(3);
    expect((await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'job.item_failed'`, [TENANT.alfa]))[0].n).toBe(2);
    const urgent = await sql(`select title from notifications where tenant_id = $1 and event = 'job.items_failed' and urgent and user_id = $2`, [TENANT.alfa, USER.fserra]);
    expect(urgent.length).toBe(1);
    expect(urgent[0].title).toMatch(/da più giri/);
    const r = await call(app, 'GET', '/jobs/failures', USER.fserra);
    expect(r.body).toMatchObject({ open: 1, persistent: 1 });
  });

  it('un errore dentro una sezione mensile: la sezione si salta e si registra, il resto del giro prosegue', async () => {
    const { __deadlineTestHooks } = await import('../src/jobs/deadlines.js');
    __deadlineTestHooks.failSection = 'oversight.monthly';
    try {
      await runJob();
    } finally {
      __deadlineTestHooks.failSection = null;
    }
    const f = await sql(`select job, entity_type, category, message from job_item_failures where tenant_id = $1 and resolved_at is null and job = 'oversight.monthly'`, [TENANT.alfa]);
    expect(f.length).toBe(1);
    expect(f[0]).toMatchObject({ entity_type: 'tenant', category: 'monthly', message: 'errore simulato nella sezione' });
    // l'anomalia di prima resta registrata nello stesso giro (le sezioni dopo quella mensile sono state elaborate)
    expect((await sql(`select consecutive from job_item_failures where tenant_id = $1 and resolved_at is null and job = 'lapses.sweep'`, [TENANT.alfa]))[0].consecutive).toBe(4);
    const t = (await sql(`select title from notifications where tenant_id = $1 and event = 'job.items_failed' and urgent and user_id = $2`, [TENANT.alfa, USER.fserra]))[0].title;
    expect(t).toContain('controlli mensili della sorveglianza umana');
    const r = await call(app, 'GET', '/jobs/failures', USER.fserra);
    expect(r.body.items.find((x: any) => x.job === 'oversight.monthly').jobText).toBe('controlli mensili della sorveglianza umana');
  });

  it('dato corretto → al giro dopo l’oggetto risulta risolto', async () => {
    await sql(`update tasks set status = 'cancelled' where id = $1`, [bad]);
    await runJob();
    const f = await sql(`select resolved_at from job_item_failures where tenant_id = $1`, [TENANT.alfa]);
    expect(f.length).toBe(2);
    for (const x of f) expect(x.resolved_at).not.toBeNull();
    const r = await call(app, 'GET', '/jobs/failures', USER.fserra);
    expect(r.body).toMatchObject({ open: 0, persistent: 0 });
    expect(r.body.items[0]).toMatchObject({ open: false });
  });
});

describe('debito: riduzioni (tetto, riapertura, insistenza, decadenze)', () => {
  async function report(systemId: string, user = USER.paolo) {
    const r = await call(app, 'POST', '/incidents', user, { systemId, title: 'Prova T-208', whatHappened: 'Risposte sbagliate a un gruppo di clienti.', detectedAt: nowIso(120_000), detectedBy: 'monitoring', urgencyHint: 'no' });
    expect(r.status, j(r)).toBe(201);
    return r.body.incident.id as string;
  }
  async function triage(id: string, extra: Record<string, unknown> = {}) {
    const inc = (await call(app, 'GET', `/incidents/${id}`, USER.paolo)).body;
    const body: Record<string, unknown> = { family: 'degradation', harmLevel: 3, extent: 3, reversibility: 2, seriousIncidentCandidate: 'no', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R, ...extra };
    if (inc?.legal?.art26_5?.relevant && inc?.legal?.art26_5?.inForce) body.art26_5Risk = 'no';
    const r = await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, body);
    expect(r.status, j(r)).toBe(200);
  }
  const revise = (id: string) => call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
  async function capped(id: string) {
    let last = '';
    for (let i = 0; i < 3; i++) {
      const r = await revise(id);
      expect(r.status, j(r)).toBe(202);
      const [t] = await sql(`select id, assignee_id from tasks where id = $1`, [r.body.taskId]);
      const d = await call(app, 'POST', `/tasks/${t.id}/decision`, t.assignee_id, { action: 'reject', rationale: R });
      expect(d.status, j(d)).toBe(200);
      last = t.id;
    }
    return last;
  }
  const insistence = (id: string) => sql(`select after from audit_events where action = 'decision.reduction_insistence' and after->>'key' = $1`, [`subject:${id}`]);

  let incA: string;
  let lastTask: string;
  it('insistenza: un solo evento al giorno per oggetto anche con più richieste respinte', async () => {
    incA = await report(SYSTEM.forecastVendite);
    await triage(incA);
    lastTask = await capped(incA);
    for (let i = 0; i < 3; i++) {
      const r = await revise(incA);
      expect([r.status, r.body.error?.code], j(r)).toEqual([409, 'REDUCTION_REPEAT_LIMIT']);
      expect(r.body.error.details?.lastTaskId).toBe(lastTask);
    }
    const ev = await insistence(incA);
    expect(ev.length).toBe(1);
    expect(ev[0].after.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('riapertura del tetto: mai il proponente (SoD-RED-3), motivazione ≥ 20 caratteri, poi si può riproporre', async () => {
    // il proponente (qui Security) non riapre: riapre solo chi governa
    const self = await call(app, 'POST', '/reductions/reopen', USER.paolo, { taskId: lastTask, rationale: R });
    expect(self.status, j(self)).toBe(403);
    // e anche chi governa, se ha proposto lui la riduzione, non la riapre (SoD-RED-3): regola provata sulla funzione
    const { decideReductionReopen } = await import('../src/domain/policy.js');
    const [t] = await sql(`select id, category, subject_type, subject_id, resolves_condition, assessed_by, requested_by, system_id from tasks where id = $1`, [lastTask]);
    const like = { id: t.id, category: t.category, subjectType: t.subject_type, subjectId: t.subject_id, resolvesCondition: t.resolves_condition, assessedBy: t.assessed_by, requestedBy: t.requested_by, systemId: t.system_id };
    const d = await withDb((db) => decideReductionReopen(db, TENANT.alfa, like, { userId: USER.fserra, role: 'caio' }, [USER.fserra]));
    expect(d).toMatchObject({ allowed: false, code: 'SEGREGATION_OF_DUTIES', rule: 'SoD-RED-3' });
    // il vertice, con un CAIO libero, non riapre
    expect((await call(app, 'POST', '/reductions/reopen', USER.roberto, { taskId: lastTask, rationale: R })).status).toBe(403);
    const short = await call(app, 'POST', '/reductions/reopen', USER.fserra, { taskId: lastTask, rationale: 'troppo breve davvero' .slice(0, 15) });
    expect(short.status, j(short)).toBe(400);
    const other = await call(app, 'POST', '/reductions/reopen', USER.laura, { taskId: lastTask, rationale: R });
    expect(other.status, j(other)).toBe(403);
    const ok = await call(app, 'POST', '/reductions/reopen', USER.fserra, { taskId: lastTask, rationale: R });
    expect(ok.status, j(ok)).toBe(200);
    expect(ok.body).toMatchObject({ category: 'severity_downgrade' });
    expect((await sql(`select count(*)::int as n from audit_events where action = 'decision.reduction_reopened' and actor_id = $1`, [USER.fserra]))[0].n).toBe(1);
    // il conteggio riparte: la proposta successiva è ammessa
    const again = await revise(incA);
    expect(again.status, j(again)).toBe(202);
    // audit-0.10.3: una riapertura per oggetto nella finestra; oltre → 409 con la data e segnale d'insistenza
    const twice = await call(app, 'POST', '/reductions/reopen', USER.fserra, { taskId: lastTask, rationale: R });
    expect([twice.status, twice.body.error?.code], j(twice)).toEqual([409, 'REOPEN_LIMIT']);
    expect(Date.parse(twice.body.error.details.reopenableAt)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    const twice2 = await call(app, 'POST', '/reductions/reopen', USER.fserra, { taskId: lastTask, rationale: R });
    expect(twice2.status).toBe(409);
    const ins = await sql(`select after from audit_events where action = 'decision.reduction_insistence' and after->>'key' = $1 and after->>'via' = 'reopen'`, [`subject:${incA}`]);
    expect(ins.length).toBe(1);
    expect((await sql(`select count(*)::int as n from reduction_reopenings where reduction_key = $1`, [`subject:${incA}`]))[0].n).toBe(1);
    // e la riapertura non si modifica né si cancella
    await expect(admin.query(`delete from reduction_reopenings`)).rejects.toThrow(/sola aggiunta/);
    // giro 19: il tetto vale nella finestra (REPEAT_WINDOW_DAYS); passata la finestra si riapre di nuovo, una volta
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query(`alter table reduction_reopenings disable trigger reduction_reopenings_append_only`);
      await c.query(`update reduction_reopenings set created_at = created_at - interval '31 days' where reduction_key = $1`, [`subject:${incA}`]);
      await c.query(`alter table reduction_reopenings enable trigger reduction_reopenings_append_only`);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
    const later = await call(app, 'POST', '/reductions/reopen', USER.fserra, { taskId: lastTask, rationale: R });
    expect(later.status, j(later)).toBe(200);
    const later2 = await call(app, 'POST', '/reductions/reopen', USER.fserra, { taskId: lastTask, rationale: R });
    expect([later2.status, later2.body.error?.code], j(later2)).toEqual([409, 'REOPEN_LIMIT']);
  });

  it('senza vertice attivo: il segnale di insistenza va al CAIO', async () => {
    await sql(`update users set active = false where tenant_id = $1 and role = 'board'`, [TENANT.alfa]);
    try {
      const id = await report(SYSTEM.forecastVendite);
      await triage(id);
      await capped(id);
      const before = Number((await sql(`select count(*)::int as n from notifications where event = 'decision.reduction_insistence' and user_id = $1`, [USER.fserra]))[0].n);
      const r = await revise(id);
      expect([r.status, r.body.error?.code], j(r)).toEqual([409, 'REDUCTION_REPEAT_LIMIT']);
      expect((await insistence(id)).length).toBe(1);
      const after = Number((await sql(`select count(*)::int as n from notifications where event = 'decision.reduction_insistence' and user_id = $1`, [USER.fserra]))[0].n);
      expect(after - before).toBe(1);
    } finally {
      await sql(`update users set active = true where tenant_id = $1 and role = 'board'`, [TENANT.alfa]);
    }
  });

  it('avviso di decadenza accorpato: quando il contatore sale torna «non letto»', async () => {
    const { lapseNoDecider } = await import('../src/domain/lapse.js');
    await import('../src/incidents/service.js');
    const lapse = (taskId: string) =>
      withDb((db) => db.transaction(async (tx: any) => {
        const { tasks } = await import('../src/db/schema.js');
        const { eq } = await import('drizzle-orm');
        const [t] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
        return lapseNoDecider({ db: tx, tenantId: TENANT.alfa, actor: null }, t, 'prova');
      }));
    const id = await report(SYSTEM.forecastVendite);
    const p = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: R });
    expect(p.status, j(p)).toBe(202);
    expect(await lapse(p.body.taskId)).toBe(true);
    const like = `lapse:incident_not_incident:%`;
    await sql(`update notifications set read_at = now() where event = 'decision.lapsed_no_decider' and user_id = $1 and dedupe_key like $2`, [USER.fserra, like]);
    const p2 = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: R });
    expect(p2.status, j(p2)).toBe(202);
    expect(await lapse(p2.body.taskId)).toBe(true);
    const rows = await sql(`select title, read_at from notifications where event = 'decision.lapsed_no_decider' and user_id = $1 and dedupe_key like $2 and title like '%(2 volte)%'`, [USER.fserra, like]);
    expect(rows.length).toBe(1);
    expect(rows[0].read_at).toBeNull();
  });
});

describe('catena delle impronte', () => {
  it('dopo il seed e il lavoro dei test la catena di ogni organizzazione è integra (credenziali dell’applicazione)', async () => {
    const { runVerify } = await import('../src/audit/chain-cli.js');
    const res = await runVerify(TEST_DB, { tenant: 'all' });
    expect(res.length).toBeGreaterThanOrEqual(4);
    for (const c of res) expect(c, JSON.stringify(c)).toMatchObject({ ok: true, brokenAtSeq: null });
    const a = res.find((c) => c.table === 'audit_events' && c.chainKey === TENANT.alfa)!;
    expect(a.rowsChecked).toBeGreaterThan(10);
    expect(a.headHash).toMatch(/^[0-9a-f]{64}$/);
    // intervallo parziale
    const part = await runVerify(TEST_DB, { tenant: TENANT.alfa, table: 'audit_events', from: 3, to: 8 });
    expect(part[0]).toMatchObject({ ok: true, rowsChecked: 6 });
    // la catena senza organizzazione
    const none = await runVerify(TEST_DB, { tenant: '-' });
    expect(none[0].ok).toBe(true);
  });

  it('ogni riga è legata alla precedente; l’inserimento con impronta falsa è ricalcolato; modifica e cancellazione vietate', async () => {
    const rows = await sql(`select chain_seq, prev_hash, hash from audit_events where tenant_id = $1 order by chain_seq limit 3`, [TENANT.alfa]);
    expect(rows[0].prev_hash).toBeNull();
    expect(rows[1].prev_hash).toBe(rows[0].hash);
    expect(rows[2].prev_hash).toBe(rows[1].hash);
    await expect(admin.query(`update audit_events set summary = 'x' where tenant_id = $1 and chain_seq = 2`, [TENANT.alfa])).rejects.toThrow(/append-only/);
    await expect(admin.query(`delete from audit_events where tenant_id = $1 and chain_seq = 2`, [TENANT.alfa])).rejects.toThrow(/append-only/);
    // eventi di sicurezza: si aggiorna solo il contatore; nessuna cancellazione fuori dalla chiusura di segmento
    await admin.query(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip) values ('${A}', now(), 'auth.prova', $1, '198.51.100.1')`, [TENANT.alfa]);
    await admin.query(`update security_events set count = count + 1, last_at = now() where agg_key = '${A}'`);
    await expect(admin.query(`update security_events set kind = 'auth.altro' where agg_key = '${A}'`)).rejects.toThrow();
    await expect(admin.query(`delete from security_events where agg_key = '${A}'`)).rejects.toThrow();
    const app_ = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    try {
      await expect(app_.query(`delete from security_events`)).rejects.toThrow(/permission denied|permesso/i);
    } finally {
      await app_.end();
    }
  });

  /** Superutente: inserisce righe «vecchie» spegnendo per la sola transazione il controllo degli istanti (0032). */
  async function insertOld(rows: { key: string; first: string; last: string; tenant: string | null }[]) {
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query('alter table security_events disable trigger security_events_fresh');
      for (const r of rows) {
        await c.query(`insert into security_events (agg_key, bucket_start, first_at, last_at, kind, tenant_id, source_ip) values ($1, $2, $2, $3, 'auth.prova', $4, '198.51.100.2')`, [r.key, r.first, r.last, r.tenant]);
      }
      await c.query('alter table security_events enable trigger security_events_fresh');
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }

  it('chiusura di segmento degli eventi di sicurezza: àncora parlante, la catena resta verificabile; agh_app solo con la soglia del database', async () => {
    const old = new Date(Date.now() - 120 * 86_400_000).toISOString();
    await insertOld(OLD.map((key) => ({ key, first: old, last: old, tenant: TENANT.beta })));
    await admin.query(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip) values ('${K('t208-new')}', now(), 'auth.prova', $1, '198.51.100.3')`, [TENANT.beta]);
    const app_ = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    try {
      // T-209: la chiusura con una soglia scelta da chi chiama non è più dell'applicazione
      await expect(app_.query(`select security_events_close_segment(now() - interval '90 days')`)).rejects.toThrow(/permission denied|permesso/i);
      const n = (await app_.query(`select security_events_retention_purge() as n`)).rows[0].n;
      expect(n).toBeGreaterThanOrEqual(3);
    } finally {
      await app_.end();
    }
    await expect(admin.query(`select security_events_close_segment(now() - interval '10 days')`)).rejects.toThrow(/30 giorni/);
    expect((await sql(`select count(*)::int as n from security_events where agg_key = any($1)`, [OLD]))[0].n).toBe(0);
    const anchors = await sql(`select chain_key, from_seq, through_seq, deleted_count, oldest_at, newest_at, cutoff from event_chain_anchors where chain_table = 'security_events' and chain_key = $1`, [TENANT.beta]);
    expect(anchors.length).toBe(1);
    expect(anchors[0].deleted_count).toBeGreaterThanOrEqual(3);
    expect(Number(anchors[0].through_seq) - Number(anchors[0].from_seq) + 1).toBe(anchors[0].deleted_count);
    expect(new Date(anchors[0].newest_at).getTime()).toBeLessThan(new Date(anchors[0].cutoff).getTime());
    const { runVerify } = await import('../src/audit/chain-cli.js');
    const res = await runVerify(TEST_DB, { tenant: TENANT.beta, table: 'security_events' });
    expect(res[0], JSON.stringify(res[0])).toMatchObject({ ok: true });
    // un nuovo evento si lega alla riga rimasta
    await admin.query(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip) values ('${K('t208-new2')}', now(), 'auth.prova', $1, '198.51.100.4')`, [TENANT.beta]);
    expect((await runVerify(TEST_DB, { tenant: TENANT.beta, table: 'security_events' }))[0].ok).toBe(true);
  });

  it('T-209: con le credenziali dell’applicazione gli eventi di oggi non si retrodatano né si cancellano', async () => {
    const app_ = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    const key = K('t209-today');
    try {
      await app_.query(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip, user_agent) values ($1, now(), 'auth.prova', $2, '198.51.100.9', 'ua')`, [key, TENANT.alfa]);
      const deny = (q: string) => expect(app_.query(q, [key])).rejects.toThrow(/security_events/);
      await deny(`update security_events set last_at = '2000-01-01' where agg_key = $1`);
      await deny(`update security_events set last_at = now() + interval '1 day' where agg_key = $1`);
      await deny(`update security_events set first_at = '2000-01-01' where agg_key = $1`);
      await deny(`update security_events set user_agent = 'altro' where agg_key = $1`);
      await deny(`update security_events set subject_hash = repeat('a', 64) where agg_key = $1`);
      await deny(`update security_events set count = count + 100 where agg_key = $1`);
      await deny(`update security_events set count = 0 where agg_key = $1`);
      // l'aggiornamento normale resta possibile
      await app_.query(`update security_events set count = count + 1, last_at = now() where agg_key = $1`, [key]);
      // un evento nuovo non nasce «vecchio»
      await expect(app_.query(`insert into security_events (agg_key, bucket_start, first_at, last_at, kind, tenant_id, source_ip) values ($1, now(), '2000-01-01', '2000-01-01', 'auth.prova', $2, '198.51.100.9')`, [K('t209-old'), TENANT.alfa])).rejects.toThrow(/security_events/);
      await expect(app_.query(`select security_events_close_segment(now() - interval '31 days')`)).rejects.toThrow(/permission denied|permesso/i);
      await expect(app_.query(`update security_retention_settings set retention_days = 30`)).rejects.toThrow(/permission denied|permesso/i);
      await app_.query(`select security_events_retention_purge()`);
    } finally {
      await app_.end();
    }
    expect((await sql(`select count::int from security_events where agg_key = $1`, [key]))[0].count).toBe(2);
    // una riga nata prima della soglia ma ancora in uso (ultimo istante recente) non è vecchia
    const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
    await insertOld([{ key: K('t209-mixed'), first: old, last: new Date().toISOString(), tenant: null }]);
    await admin.query(`select security_events_close_segment(now() - interval '90 days')`);
    expect((await sql(`select count(*)::int as n from security_events where agg_key = $1`, [K('t209-mixed')]))[0].n).toBe(1);
    const { runVerify } = await import('../src/audit/chain-cli.js');
    for (const c of await runVerify(TEST_DB, { tenant: 'all' })) expect(c.ok, JSON.stringify(c)).toBe(true);
  });

  it('rotta di sola lettura: impronta di testa ed esito dell’ultima verifica; documento esportabile', async () => {
    const r = await call(app, 'GET', '/audit-chain', USER.elena);
    expect(r.status, j(r)).toBe(200);
    const a = r.body.chains.find((c: any) => c.table === 'audit_events');
    expect(a.headHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.lastCheck).toMatchObject({ ok: true });
    expect(r.body.limit).toMatch(/riscrivere/);
    expect((await call(app, 'GET', '/audit-chain', USER.fserra)).status).toBe(200);
    for (const u of [USER.laura, USER.sara, USER.roberto]) expect((await call(app, 'GET', '/audit-chain', u)).status).toBe(403);
    const h = await call(app, 'GET', '/audit-chain/head', USER.fserra);
    expect(h.status).toBe(200);
    expect(h.headers['content-disposition']).toMatch(/attachment/);
    expect(h.body).toMatchObject({ format: 'agh-chain-head/1', tenantId: TENANT.alfa });
    const { runHead } = await import('../src/audit/chain-cli.js');
    const doc = await runHead(TEST_DB, TENANT.alfa);
    expect(doc.chains.find((c) => c.table === 'audit_events')!.hash).toBe(a.headHash);
  });

  it('manomissione (superutente, guardiani spenti): la verifica trova il primo punto di rottura; il giro quotidiano avvisa', async () => {
    const [mid] = await sql(`select chain_seq from audit_events where tenant_id = $1 order by chain_seq offset 4 limit 1`, [TENANT.alfa]);
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query(`alter table audit_events disable trigger audit_events_no_update`);
      await c.query(`update audit_events set summary = summary || ' (alterato)' where tenant_id = $1 and chain_seq = $2`, [TENANT.alfa, mid.chain_seq]);
      await c.query(`alter table audit_events enable trigger audit_events_no_update`);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
    const { runVerify } = await import('../src/audit/chain-cli.js');
    const [res] = await runVerify(TEST_DB, { tenant: TENANT.alfa, table: 'audit_events' });
    expect(res).toMatchObject({ ok: false, brokenAtSeq: Number(mid.chain_seq) });
    // prima del punto di rottura l'intervallo è integro
    expect((await runVerify(TEST_DB, { tenant: TENANT.alfa, table: 'audit_events', from: 1, to: Number(mid.chain_seq) - 1 }))[0].ok).toBe(true);
    // il giro del giorno dopo verifica e avvisa (urgente) CAIO e auditor; l'altro tenant resta integro
    const { now } = await import('../src/util/clock.js');
    await runJob(new Date(now().getTime() + 86_400_000));
    expect((await sql(`select after from audit_events where tenant_id = $1 and action = 'audit.chain_broken'`, [TENANT.alfa]))[0]?.after).toMatchObject({ table: 'audit_events', brokenAtSeq: Number(mid.chain_seq) });
    for (const u of [USER.fserra, USER.elena]) {
      expect((await sql(`select urgent from notifications where event = 'audit.chain_broken' and user_id = $1`, [u]))[0]?.urgent).toBe(true);
    }
    expect((await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'audit.chain_broken'`, [TENANT.beta]))[0].n).toBe(0);
    const r = await call(app, 'GET', '/audit-chain', USER.elena);
    expect(r.body.chains.find((x: any) => x.table === 'audit_events').lastCheck).toMatchObject({ ok: false, brokenAtSeq: Number(mid.chain_seq) });
  });
});

describe('piccoli dati per il frontend (audit-0.10.2)', () => {
  it('submittedAt negli esami; assigneeId nel dettaglio; descrizione breve delle contestazioni aperte', async () => {
    // submittedAt negli esami: provato in wizard-v6 (serve una sessione inviata)
    const [t] = await sql(`select id, assignee_id from tasks where tenant_id = $1 and status = 'open' and assignee_id = $2 limit 1`, [TENANT.alfa, USER.laura]);
    const d = await call(app, 'GET', `/tasks/${t.id}`, USER.laura);
    expect(d.body.assigneeId).toBe(USER.laura);
    const { upgradeVendors } = await import('../src/seed/vendors-demo.js');
    const { TEST_STORAGE } = await import('./helpers.js');
    await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
    const [disp] = await sql(`select vendor_id, fact from vendor_disputes where tenant_id = $1 and status not in ('closed','escalated') and fact is not null limit 1`, [TENANT.alfa]);
    const v = await call(app, 'GET', `/vendors/${disp.vendor_id}`, USER.fserra);
    expect(v.status, j(v)).toBe(200);
    const od = v.body.openDisputes.find((x: any) => x.summary);
    expect(od.summary.length).toBeLessThanOrEqual(120);
    expect(disp.fact.startsWith(od.summary.replace(/…$/, ''))).toBe(true);
  });
});

describe('debito: revisione delle evidenze con una sola regola (SoD-RED-2)', () => {
  it('assegnata a mano a chi la regola non ammette: approvare → 403 SoD-RED-2, respingere sì; Security è ammessa dalla regola', async () => {
    const { upload, MIN_PDF } = await import('./helpers.js');
    const { DECISION_RULES } = await import('../src/domain/policy.js');
    const roles = await withDb((db) => DECISION_RULES.evidence_review.roles(db, TENANT.alfa, { category: 'evidence_review', subjectType: null, subjectId: null, resolvesCondition: null, assessedBy: null, requestedBy: null, systemId: null, evidenceId: null } as any));
    expect([...roles].sort()).toEqual(['caio', 'compliance', 'security']);
    const [sys] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.smartHub]);
    const [c] = await sql(`select c.id from controls c where c.system_id = $1 and not exists (select 1 from evidence e where e.control_id = c.id and e.uploaded_by = any($2::uuid[])) order by c.id limit 1`, [SYSTEM.smartHub, [USER.paolo, USER.laura]]);
    const [other] = await sql(`select id from users where tenant_id = $1 and active and role = 'system_owner' and id <> $2 order by id limit 1`, [TENANT.alfa, sys.owner_id]);
    const up = await upload(app, SYSTEM.smartHub, USER.laura, { controlId: c.id, title: 'Prova SoD-RED-2' }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' });
    expect(up.status, j(up)).toBe(201);
    // assegnazione a mano fuori dalla regola (superutente: il trigger can_assign la rifiuterebbe all'applicazione)
    const cl = await admin.connect();
    try {
      await cl.query('begin');
      await cl.query(`set local session_replication_role = replica`);
      await cl.query(`update tasks set assignee_id = $1 where evidence_id = $2 and category = 'evidence_review' and status = 'open'`, [other.id, up.body.id]);
      await cl.query('commit');
    } finally {
      cl.release();
    }
    const a = await call(app, 'POST', `/evidence/${up.body.id}/review`, other.id, { outcome: 'approved', rationale: R });
    expect([a.status, a.body.error?.details?.rule], j(a)).toEqual([403, 'SoD-RED-2']);
    expect((await sql(`select status from evidence where id = $1`, [up.body.id]))[0].status).toBe('submitted');
    // Security (ammessa dalla regola e dalla rotta) approva
    const s = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.paolo, { outcome: 'approved', rationale: R });
    expect(s.status, j(s)).toBe(200);
  });
});

describe('audit-0.10.3: limiti della sessione del database', () => {
  it('il server imposta statement_timeout, lock_timeout e idle_in_transaction_session_timeout; in produzione mai senza limite', async () => {
    const { loadConfig, productionProblems } = await import('../src/config.js');
    const cfg = loadConfig({ nodeEnv: 'test' });
    expect(cfg.dbTimeouts).toEqual({ statementMs: 30_000, lockMs: 10_000, idleInTxMs: 60_000 });
    const probs = productionProblems({ ...cfg, dbTimeouts: { statementMs: 0, lockMs: 0, idleInTxMs: 0 } });
    for (const k of ['DB_STATEMENT_TIMEOUT_MS', 'DB_LOCK_TIMEOUT_MS', 'DB_IDLE_IN_TX_TIMEOUT_MS']) expect(probs.join(' | ')).toContain(k);
    const { createDb } = await import('../src/db/client.js');
    const { pool } = createDb(TEST_DB, { statementMs: 1500, lockMs: 700, idleInTxMs: 1200 });
    try {
      expect((await pool.query('show statement_timeout')).rows[0].statement_timeout).toBe('1500ms');
      expect((await pool.query('show lock_timeout')).rows[0].lock_timeout).toBe('700ms');
      await expect(pool.query('select pg_sleep(3)')).rejects.toThrow(/statement timeout/);
      // una transazione ferma si chiude da sola e libera i lock (anche quello della catena del registro)
      const c = await pool.connect();
      c.on('error', () => {});
      try {
        await c.query('begin');
        await c.query(`select pg_advisory_xact_lock(hashtextextended('agh-chain:audit:' || $1::text, 0))`, [TENANT.beta]);
        await new Promise((r) => setTimeout(r, 2000));
        await expect(c.query('select 1')).rejects.toThrow();
      } finally {
        c.release(true);
      }
      // il lock è libero: un evento del tenant si scrive subito
      const t0 = Date.now();
      await admin.query(`select pg_advisory_xact_lock(hashtextextended('agh-chain:audit:' || $1::text, 0))`, [TENANT.beta]);
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      await pool.end();
    }
  });
});
