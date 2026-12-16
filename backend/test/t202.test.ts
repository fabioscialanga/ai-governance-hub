/**
 * audit-0.9.0 — tredicesima riprova, T-202 e T-203: le decisioni che RIDUCONO la tutela non le prende una parte in causa
 * (il responsabile dell'impiego coinvolto, chi ha chiesto o proposto, chi ha disposto la misura, chi ha caricato la
 * prova, chi gestisce il rapporto col fornitore). Una sola funzione «parti in causa» per oggetto nel punto unico, usata
 * sia per scegliere chi riceve la decisione sia per controllare chi la esegue. Più: vertice come riserva (contato tra
 * le decisioni di riserva), «manca chi può farlo», test speculare generato dal registro delle regole, MVP 3 a livello di
 * funzione, rete del database sul cambio di responsabile dopo la nomina del verificatore (migrazione 0028).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, upload, USER } from './helpers.js';
import { DECISION_RULES, decideMvp3Act, partiesOf, pickDecider, type Mvp3Act } from '../src/domain/policy.js';
import { DECISION_CATEGORIES } from '../src/domain/acts.js';
import { setReferenceDate } from '../src/util/dates.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
/** Scrittura di preparazione senza trigger (solo per costruire i casi del test speculare). */
async function raw(q: string, params: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    const r = await c.query(q, params);
    await c.query('commit');
    return r.rows;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
const refNow = () => new Date(`2026-11-30T${new Date().toISOString().slice(11)}`);
const nowIso = (minus = 0) => new Date(refNow().getTime() - minus).toISOString();
const rule = (r: { body: any }) => r.body?.error?.details?.rule as string | undefined;

async function report(systemId: string, user = USER.sara) {
  const r = await call(app, 'POST', '/incidents', user, { systemId, title: 'Prova T-202', whatHappened: 'Risposte sbagliate a un gruppo di clienti.', detectedAt: nowIso(120_000), detectedBy: 'monitoring', urgencyHint: 'no' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.incident.id as string;
}
async function triage(id: string, extra: Record<string, unknown> = {}) {
  const inc = (await call(app, 'GET', `/incidents/${id}`, USER.paolo)).body;
  const body: Record<string, unknown> = { family: 'degradation', harmLevel: 2, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R, ...extra };
  if (inc?.legal?.art26_5?.relevant && inc?.legal?.art26_5?.inForce) body.art26_5Risk = 'no';
  const r = await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
/** Vista delle decisioni di riserva del vertice (stessa funzione di GET /audit/board-decisions, senza il presidio attivo). */
async function boardView() {
  const { createDb } = await import('../src/db/client.js');
  const { loadWorld } = await import('../src/assurance/model.js');
  const { boardDecisionsView } = await import('../src/assurance/view.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return boardDecisionsView(await loadWorld(db as any, TENANT.alfa), { userId: USER.fserra, role: 'caio', tenantId: TENANT.alfa } as any);
  } finally {
    await pool.end();
  }
}
async function openTask(subjectId: string, category: string) {
  const [t] = await sql(`select id, assignee_id, facts from tasks where subject_id = $1 and category = $2 and status = 'open'`, [subjectId, category]);
  return t as { id: string; assignee_id: string | null; facts: any[] | null } | undefined;
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE); // contestazioni dei fornitori per il test speculare
  setReferenceDate('2026-11-30');
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await admin?.end();
  await app?.close();
});

describe('T-202: le riduzioni della tutela su un incidente non le decide il responsabile dell’impiego', () => {
  it('gravità più bassa su SmartHub: l’autorizzazione non va a Franco (responsabile) e, se la riceve, non la approva', async () => {
    const id = await report(SYSTEM.smartHub);
    await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
    const r = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const t = (await openTask(id, 'severity_downgrade'))!;
    expect(t.assignee_id).not.toBeNull();
    expect([USER.fserra, USER.paolo, USER.sara]).not.toContain(t.assignee_id);
    // Franco non è l'assegnatario: 403
    expect((await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve', rationale: R })).status).toBe(403);
    // anche se l'attività gli arriva (riassegnazione a mano), l'approvazione è rifiutata e nulla cambia
    await raw(`update tasks set assignee_id = $1 where id = $2`, [USER.fserra, t.id]);
    const a = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect([a.status, rule(a)], JSON.stringify(a.body)).toEqual([403, 'SoD-RED-1']);
    expect((await sql(`select status from tasks where id = $1`, [t.id]))[0].status).toBe('open');
    // respingere (la gravità resta alta) aumenta la tutela: ammesso anche alla parte
    const rj = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'reject', rationale: R });
    expect(rj.status, JSON.stringify(rj.body)).toBe(200);
  });

  it('esclusione di una comunicazione GDPR su SmartHub: la conferma non va a Franco e lui non la approva', async () => {
    const id = await report(SYSTEM.smartHub);
    await triage(id, { personalDataBreach: 'yes', breachHighRisk: 'yes' });
    const obls = (await call(app, 'GET', `/incidents/${id}/obligations`, USER.laura)).body?.items ?? [];
    const o = obls.find((x: any) => String(x.regime).startsWith('gdpr') && x.allowedActions?.includes('assess'));
    expect(o, JSON.stringify(obls)).toBeTruthy();
    const p = await call(app, 'PATCH', `/notification-obligations/${o.id}`, USER.laura, { assessment: 'not_required', rationale: R });
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    const t = (await openTask(id, 'obligation_exclusion'))!;
    expect(t.assignee_id).not.toBeNull();
    expect([USER.fserra, USER.laura]).not.toContain(t.assignee_id);
    await raw(`update tasks set assignee_id = $1 where id = $2`, [USER.fserra, t.id]);
    const a = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect([a.status, rule(a)], JSON.stringify(a.body)).toEqual([403, 'SoD-RED-1']);
    expect((await sql(`select status from notification_obligations where id = $1`, [o.id]))[0].status).not.toBe('not_required');
  });

  it('revoca di una misura su SmartHub: Franco (CAIO e responsabile) non la revoca, nemmeno accettando il rischio; il contenuto non lo dichiara', async () => {
    const id = await report(SYSTEM.smartHub);
    await triage(id);
    const c = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(30_000) });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const cid = c.body.containment.id;
    const l = await call(app, 'POST', `/incidents/${id}/containments/${cid}/lift`, USER.fserra, { mode: 'lifted', rationale: R, acceptRisk: true });
    expect([l.status, rule(l)], JSON.stringify(l.body)).toEqual([403, 'SoD-RED-1']);
    expect((await sql(`select lifted_at from incident_containments where id = $1`, [cid]))[0].lifted_at).toBeNull();
    const k = await call(app, 'POST', `/incidents/${id}/contained`, USER.fserra, { containedAt: nowIso(10_000), rationale: R });
    expect([k.status, rule(k)], JSON.stringify(k.body)).toEqual([403, 'SoD-RED-1']);
    // chi gestisce l'incidente (non parte) può farlo
    const l2 = await call(app, 'POST', `/incidents/${id}/containments/${cid}/lift`, USER.paolo, { mode: 'lifted', rationale: R, acceptRisk: true });
    expect(l2.status, JSON.stringify(l2.body)).not.toBe(403);
  });
});

describe('T-203: la prova di un impiego non la approva il suo responsabile', () => {
  let controlId: string;
  beforeAll(async () => {
    const [c] = await sql(`select c.id from controls c where c.system_id = $1 and not exists (select 1 from evidence e where e.control_id = c.id and e.uploaded_by = $2) order by c.id limit 1`, [SYSTEM.smartHub, USER.fserra]);
    controlId = c.id;
  });

  it('caricata da Security: la revisione non va a Franco; se la tenta, approvare → 403 SoD-RED-1, respingere è ammesso', async () => {
    const up = await upload(app, SYSTEM.smartHub, USER.paolo, { controlId, title: 'Prova T-203' }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const [t] = await sql(`select assignee_id from tasks where evidence_id = $1 and category = 'evidence_review'`, [up.body.id]);
    expect(t.assignee_id).not.toBe(USER.fserra);
    expect(t.assignee_id).not.toBe(USER.paolo);
    const a = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.fserra, { outcome: 'approved', rationale: R });
    expect([a.status, rule(a)], JSON.stringify(a.body)).toEqual([403, 'SoD-RED-1']);
    expect((await sql(`select status from evidence where id = $1`, [up.body.id]))[0].status).toBe('submitted');
    const r = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.fserra, { outcome: 'rejected', rationale: R });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('chi ha caricato resta escluso con il messaggio di prima (SoD-2)', async () => {
    const up = await upload(app, SYSTEM.smartHub, USER.laura, { controlId, title: 'Prova T-203 bis' }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' });
    const a = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.laura, { outcome: 'approved', rationale: R });
    expect(a.status).toBe(403);
    expect(a.body.error.message).toMatch(/caricat/);
  });

  it('nessuna persona ordinaria ammessa → il vertice come riserva (contato tra le decisioni di riserva); nessuno → «manca chi può farlo»', async () => {
    // Supporto Clienti: responsabile Laura (unica Compliance); carica Franco (unico CAIO) → né Compliance né CAIO ammessi;
    // audit-0.10.2: la regola ammette anche Security (come la rotta) → per la riserva Paolo è disattivato al caricamento
    const [c] = await sql(`select id from controls where system_id = $1 order by id limit 1`, [SYSTEM.supportoClienti]);
    await raw(`update users set active = false where id = $1`, [USER.paolo]);
    const up = await upload(app, SYSTEM.supportoClienti, USER.fserra, { controlId: c.id, title: 'Prova di riserva' }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' }).finally(() => raw(`update users set active = true where id = $1`, [USER.paolo]));
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const [t] = await sql(`select id, assignee_id, facts from tasks where evidence_id = $1 and category = 'evidence_review'`, [up.body.id]);
    expect(t.assignee_id).toBe(USER.roberto);
    expect(JSON.stringify(t.facts)).toMatch(/vertice come riserva/);
    const before = await boardView();
    const ok = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.roberto, { outcome: 'approved', rationale: R });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = await boardView();
    const k = (b: any) => b.byKind.find((x: any) => x.kind === 'protection_reduction');
    expect(k(after).count).toBe(k(before).count + 1);
    expect(after.items.some((i: any) => i.kind === 'protection_reduction' && i.byId === USER.roberto)).toBe(true);

    // senza vertice attivo: nessuno è ammesso → l'attività dice che cosa serve
    await raw(`update users set active = false where id = $1`, [USER.roberto]);
    await raw(`update users set active = false where id = $1`, [USER.paolo]);
    try {
      const up2 = await upload(app, SYSTEM.supportoClienti, USER.fserra, { controlId: c.id, title: 'Prova senza nessuno' }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' });
      expect(up2.status).toBe(201);
      const [t2] = await sql(`select assignee_id, facts from tasks where evidence_id = $1 and category = 'evidence_review'`, [up2.body.id]);
      expect(t2.assignee_id).toBeNull();
      expect(JSON.stringify(t2.facts)).toMatch(/Serve:/);
    } finally {
      await raw(`update users set active = true where id = any($1::uuid[])`, [[USER.roberto, USER.paolo]]);
    }
  });
});

describe('punto unico della scelta (pickDecider)', () => {
  it('ordine dei ruoli, mai le parti, chi governa e poi il vertice come riserva, altrimenti che cosa serve', async () => {
    const { createDb } = await import('../src/db/client.js');
    const { db, pool } = createDb(TEST_ADMIN_DB);
    try {
      expect((await pickDecider(db as any, TENANT.alfa, { roles: ['compliance', 'caio'] })).userId).toBe(USER.laura);
      expect((await pickDecider(db as any, TENANT.alfa, { roles: ['compliance', 'caio'], parties: partiesOf([USER.laura, 'parte']) })).userId).toBe(USER.fserra);
      const g = await pickDecider(db as any, TENANT.alfa, { roles: ['compliance', 'caio'], parties: partiesOf([USER.laura, 'parte'], [USER.fserra, 'parte']), governing: true });
      expect([g.userId, g.mode, g.boardFallback]).toEqual([USER.roberto, 'board', true]);
      const n = await pickDecider(db as any, TENANT.alfa, { roles: ['compliance', 'caio'], parties: partiesOf([USER.laura, 'parte'], [USER.fserra, 'parte']) });
      expect([n.userId, n.mode]).toEqual([null, 'none']);
      expect(n.need).toBeTruthy();
    } finally {
      await pool.end();
    }
  });
});

/**
 * Test speculare generato dal registro delle regole (`DECISION_RULES`): per ogni decisione che riduce la tutela, la parte
 * in causa (Franco: responsabile di SmartHub, o chi ha chiesto / gestisce il rapporto), con OGNI ruolo, come richiedente e
 * come destinatario dell'attività, è respinta e nulla cambia.
 */
describe('test speculare: ogni decisione che riduce la tutela è respinta alla parte in causa, con ogni ruolo', () => {
  const ROLES = ['caio', 'compliance', 'security', 'procurement', 'board', 'system_owner', 'hr', 'auditor'];
  it('copre tutte le categorie di riduzione del registro', () => {
    const red = Object.entries(DECISION_CATEGORIES).filter(([, d]) => d.reduction).map(([c]) => c).sort();
    // evidence_review non è una decisione del motore: si prova sulla sua rotta (POST /evidence/:id/review), qui sotto
    expect(red).toEqual(Object.keys(DECISION_RULES).filter((c) => c !== 'evidence_review').sort());
  });

  it('per ogni categoria × ruolo × (richiedente | destinatario): 403 SoD-RED-1, attività aperta, nessuna decisione registrata', async () => {
    const incident = await report(SYSTEM.smartHub);
    await triage(incident);
    const [dispute] = await sql(`select id from vendor_disputes where tenant_id = $1 order by created_at limit 1`, [TENANT.alfa]);
    const [action] = await sql(`select id from actions where tenant_id = $1 and duty_kind = 'operational' order by code limit 1`, [TENANT.alfa]);
    const subject = (cat: string): { type: string; id: string; system: string | null } =>
      cat === 'penalty_waiver' || cat === 'plan_escalation'
        ? { type: 'vendor_dispute', id: dispute?.id, system: null }
        : cat === 'action_postponement' || cat === 'action_review'
          ? { type: 'action', id: action.id, system: null }
          : { type: 'incident', id: incident, system: SYSTEM.smartHub };
    const [{ role: original }] = await sql(`select role from users where id = $1`, [USER.fserra]);
    const failures: string[] = [];
    let cases = 0;
    try {
      for (const [cat, r] of Object.entries(DECISION_RULES)) {
        if (cat === 'evidence_review') continue;
        const s = subject(cat);
        if (!s.id) {
          failures.push(`${cat}: nessun oggetto nel seed`);
          continue;
        }
        const actions = r.reducing === 'all' ? ['approve', 'reject'] : [...r.reducing];
        for (const role of ROLES) {
          await raw(`update users set role = $1 where id = $2`, [role, USER.fserra]);
          for (const as of ['richiedente', 'destinatario'] as const) {
            const [t] = await raw(
              `insert into tasks (tenant_id, kind, category, module, title, assignee_id, requested_by, allowed_actions, assessed_by, subject_type, subject_id, system_id, due_date)
               values ($1, 'decision', $2, 'incidents', $3, $4, $5, $6::jsonb, $7, $8, $9, $10, '2026-12-31') returning id`,
              [TENANT.alfa, cat, `Speculare ${cat} ${role} ${as}`, USER.fserra, as === 'richiedente' ? USER.fserra : USER.laura, JSON.stringify(actions), USER.fserra, s.type, s.id, s.system],
            );
            for (const action of actions) {
              cases++;
              const before = await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action not like 'security.%'`, [t.id]).catch(() => [{ n: 0 }]);
              const d = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action, rationale: R, ...(cat === 'action_review' ? { outcome: 'withdraw' } : {}) });
              const [after] = await sql(`select status, completed_by from tasks where id = $1`, [t.id]);
              const evs = await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action not like 'security.%'`, [t.id]).catch(() => [{ n: 0 }]);
              if (d.status !== 403 || rule(d) !== 'SoD-RED-1' || after.status !== 'open' || after.completed_by || evs[0].n > before[0].n) {
                failures.push(`${cat} · ${role} · ${as} · ${action}: ${d.status} ${rule(d) ?? d.body?.error?.code} stato=${after.status}`);
              }
            }
            await raw(`delete from tasks where id = $1`, [t.id]);
          }
        }
      }
    } finally {
      await raw(`update users set role = $1 where id = $2`, [original, USER.fserra]);
    }
    expect(failures.join(' | ')).toBe('');
    expect(cases).toBeGreaterThanOrEqual((Object.keys(DECISION_RULES).length - 1) * ROLES.length * 2);
  });

  it('prova (evidence_review, rotta propria): il responsabile dell’impiego con ogni ruolo che la rotta ammette, anche destinatario della revisione, non approva', async () => {
    const [c] = await sql(`select c.id from controls c where c.system_id = $1 and not exists (select 1 from evidence e where e.control_id = c.id and e.uploaded_by = $2) order by c.id desc limit 1`, [SYSTEM.smartHub, USER.fserra]);
    const [{ role: original }] = await sql(`select role from users where id = $1`, [USER.fserra]);
    const failures: string[] = [];
    try {
      for (const role of ['caio', 'compliance', 'security', 'board', 'system_owner']) {
        await raw(`update users set role = 'caio' where id = $1`, [USER.fserra]);
        const up = await upload(app, SYSTEM.smartHub, USER.paolo, { controlId: c.id, title: `Speculare ${role}` }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' });
        expect(up.status).toBe(201);
        await raw(`update users set role = $1 where id = $2`, [role, USER.fserra]);
        for (const as of ['ruolo', 'destinatario'] as const) {
          if (as === 'destinatario') await raw(`update tasks set assignee_id = $1, requested_by = $1 where evidence_id = $2`, [USER.fserra, up.body.id]);
          const d = await call(app, 'POST', `/evidence/${up.body.id}/review`, USER.fserra, { outcome: 'approved', rationale: R });
          const [ev] = await sql(`select status from evidence where id = $1`, [up.body.id]);
          if (d.status !== 403 || ev.status !== 'submitted' || (as === 'destinatario' && rule(d) !== 'SoD-RED-1')) failures.push(`${role} · ${as}: ${d.status} ${rule(d) ?? d.body?.error?.code} ${ev.status}`);
        }
      }
    } finally {
      await raw(`update users set role = $1 where id = $2`, [original, USER.fserra]);
    }
    expect(failures.join(' | ')).toBe('');
  });
});

describe('MVP 3 a livello di funzione del punto unico (speculare)', () => {
  const me = { userId: USER.davide, role: 'hr' };
  it('chi è interessato non conferma, non chiarisce, non chiude il riesame; due firme di persone diverse; chi carica non conferma ciò che migliora un indicatore', () => {
    const cases: [Mvp3Act, string | null][] = [
      [{ act: 'person_role.confirm', selfUsers: [USER.davide], personRoleId: 'x' }, 'SEGREGATION_OF_DUTIES'],
      [{ act: 'person.link_user', selfUsers: [USER.davide], userId: null, personId: 'x' }, 'SEGREGATION_OF_DUTIES'],
      [{ act: 'qualification.review', selfUsers: [USER.davide], qualificationId: 'x' }, 'SEGREGATION_OF_DUTIES'],
      [{ act: 'collection.sign', as: 'hr', isDpo: false, otherSigner: USER.davide, otherCurrent: true, collectionId: 'x' }, 'SEGREGATION_OF_DUTIES'],
      [{ act: 'import.apply', kindRoles: ['hr'], uploadedBy: USER.davide, improvesIndicator: true, importId: 'x' }, 'SEGREGATION_OF_DUTIES'],
      [{ act: 'collection.sign', as: 'dpo', isDpo: false, otherSigner: null, otherCurrent: false, collectionId: 'x' }, 'FORBIDDEN'],
      [{ act: 'collection.suspend', allowed: false }, 'FORBIDDEN'],
      // controlli: le stesse azioni di un'altra persona passano
      [{ act: 'person_role.confirm', selfUsers: [USER.laura], personRoleId: 'x' }, null],
      [{ act: 'import.apply', kindRoles: ['hr'], uploadedBy: USER.laura, improvesIndicator: true, importId: 'x' }, null],
      [{ act: 'collection.suspend', allowed: true }, null],
    ];
    for (const [a, code] of cases) {
      const d = decideMvp3Act(me, a);
      expect([a.act, d.allowed ? null : d.code]).toEqual([a.act, code]);
    }
  });
});

describe('migrazione 0028: il verificatore nominato non diventa poi responsabile dell’azione', () => {
  it('nomina un verificatore ammesso, poi rendilo responsabile → il database rifiuta (SoD-VER-1); a verifica registrata la storia non si riscrive', async () => {
    const [a] = await sql(
      `select a.id, a.owner_id, s.owner_id as sys_owner from actions a join ai_systems s on s.id = a.system_id where a.tenant_id = $1 and a.duty_kind in ('audit_finding','early_verification') and a.verified_by is null order by a.code limit 1`,
      [TENANT.alfa],
    );
    if (!a) {
      // il seed di base non ha lavoro di verifica: lo si crea a mano (trigger attivi solo sulle modifiche sotto prova)
      const [op] = await sql(`select id from actions where tenant_id = $1 order by code limit 1`, [TENANT.alfa]);
      await raw(`update actions set duty_kind = 'audit_finding', origin_type = 'audit_finding', verifier_id = null, verified_by = null, system_id = $2 where id = $1`, [op.id, SYSTEM.forecastVendite]);
      return runCase(op.id);
    }
    return runCase(a.id);

    async function runCase(id: string) {
      const [x] = await sql(`select a.owner_id, s.owner_id as sys_owner from actions a join ai_systems s on s.id = a.system_id where a.id = $1`, [id]);
      const v = [USER.paolo, USER.davide, USER.chiara, USER.laura].find((u) => u !== x.owner_id && u !== x.sys_owner)!;
      await raw(`update actions set verifier_id = null where id = $1`, [id]);
      await sql(`update actions set verifier_id = $1 where id = $2`, [v, id]);
      await expect(sql(`update actions set owner_id = $1 where id = $2`, [v, id])).rejects.toThrow(/SoD-VER-1/);
      // un altro responsabile (non il verificatore) passa
      const other = [USER.marco, USER.giulia, USER.sara].find((u) => u !== v && u !== x.sys_owner)!;
      await sql(`update actions set owner_id = $1 where id = $2`, [other, id]);
      await raw(`update actions set owner_id = $1 where id = $2`, [x.owner_id, id]);
    }
  });
});
