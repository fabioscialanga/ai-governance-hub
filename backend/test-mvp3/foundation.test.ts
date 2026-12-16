/** MVP 3, tappa 0: base comune (scheda di rilevazione, soglia, DPO, indicatori, importazione, RLS, registro). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { activateRegister, addPerson, call, freshApp, RAT, roleId, S, T, U, uploadCsv, withPg } from './helpers.js';
import { withTenant, createDb } from '../src/db/client.js';
import { takeSnapshot } from '../src/mvp3/common/indicators.js';
import { MVP3_DB } from './helpers.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});

const MVP3_TABLES = [
  'mvp3_user_qualifiers',
  'mvp3_tenant_settings',
  'worker_data_collections',
  'indicator_snapshots',
  'import_batches',
  'import_rows',
  'persons',
  'role_profiles',
  'person_roles',
  'training_policies',
  'learning_assessments',
  'qualification_grant_requests',
  'qualifications',
  'training_participations',
  'literacy_measures',
];

describe('database: isolamento e permessi', () => {
  it('ogni tabella nuova ha tenant_id NOT NULL e RLS forzata', async () => {
    await withPg(true, async (c) => {
      for (const t of MVP3_TABLES) {
        const r = await c.query(`select relrowsecurity, relforcerowsecurity from pg_class where relname = $1`, [t]);
        expect(r.rows[0], t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        const col = await c.query(`select is_nullable from information_schema.columns where table_name = $1 and column_name = 'tenant_id'`, [t]);
        expect(col.rows[0]?.is_nullable, t).toBe('NO');
      }
    });
  });

  it('l\'utente applicativo senza tenant non vede righe e non cancella', async () => {
    await withPg(false, async (c) => {
      const r = await c.query('select count(*)::int as n from mvp3_user_qualifiers');
      expect(r.rows[0].n).toBe(0);
      await expect(c.query('delete from worker_data_collections')).rejects.toThrow(/permission denied/);
      await expect(c.query('delete from persons')).rejects.toThrow(/permission denied/);
      await expect(c.query('update learning_assessments set passed = true')).rejects.toThrow(/permission denied/);
    });
  });

  it('con app.tenant_id di Alfa non si scrive una riga di Beta', async () => {
    await withPg(false, async (c) => {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [T.alfa]);
      await expect(c.query(`insert into mvp3_tenant_settings (tenant_id, k_min) values ($1, 9)`, [T.beta])).rejects.toThrow(/row-level security/);
      await c.query('rollback');
    });
  });

  it('un utente di un altro tenant non entra in una riga (trigger)', async () => {
    await withPg(true, async (c) => {
      await expect(
        c.query(`insert into mvp3_user_qualifiers (tenant_id, user_id, qualifier, rationale, granted_by) values ($1, $2, 'is_dpo', 'x', $3)`, [T.alfa, U.marta, U.fserra]),
      ).rejects.toThrow(/altro tenant/);
    });
  });
});

describe('soglia minima di numerosità', () => {
  it('default 5, leggibile da tutti', async () => {
    const r = await call(app, 'GET', '/mvp3/settings', U.elena);
    expect(r.body).toMatchObject({ kMin: 5, platformMinimum: 5, canRaise: false });
  });

  it('solo il CAIO la alza; abbassarla → 409; anche il database lo impedisce', async () => {
    expect((await call(app, 'PUT', '/mvp3/settings/k-min', U.davide, { kMin: 7, rationale: RAT })).status).toBe(403);
    expect((await call(app, 'PUT', '/mvp3/settings/k-min', U.anna, { kMin: 3, rationale: RAT })).body.error.code).toBe('K_MIN_DECREASE_NOT_ALLOWED');
    const up = await call(app, 'PUT', '/mvp3/settings/k-min', U.anna, { kMin: 6, rationale: RAT });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ kMin: 6, previous: 5 });
    const down = await call(app, 'PUT', '/mvp3/settings/k-min', U.anna, { kMin: 5, rationale: RAT });
    expect(down.status).toBe(409);
    await withPg(true, async (c) => {
      await expect(c.query(`update mvp3_tenant_settings set k_min = 5 where tenant_id = $1`, [T.beta])).rejects.toThrow(/solo alzare/);
      await expect(c.query(`update mvp3_tenant_settings set k_min = 4 where tenant_id = $1`, [T.alfa])).rejects.toThrow();
    });
    // l'altro tenant non è toccato
    expect((await call(app, 'GET', '/mvp3/settings', U.fserra)).body.kMin).toBe(5);
  });
});

describe('qualificatori (DPO)', () => {
  it('solo il CAIO designa; un utente di un altro tenant → 400; elenco per tenant', async () => {
    expect((await call(app, 'POST', '/mvp3/qualifiers', U.davide, { userId: U.davide, qualifier: 'is_dpo', rationale: RAT })).status).toBe(403);
    expect((await call(app, 'POST', '/mvp3/qualifiers', U.fserra, { userId: U.marta, qualifier: 'is_dpo', rationale: RAT })).status).toBe(400);
    const list = await call(app, 'GET', '/mvp3/qualifiers', U.davide);
    expect(list.body.map((q: any) => q.userId)).toEqual([U.laura]);
    expect((await call(app, 'POST', '/mvp3/qualifiers', U.fserra, { userId: U.laura, qualifier: 'is_dpo', rationale: RAT })).body.error.code).toBe('QUALIFIER_EXISTS');
  });

  it('T-115: nessuno designa sé stesso; la designazione vale solo con la conferma di una seconda persona', async () => {
    const self = await call(app, 'POST', '/mvp3/qualifiers', U.fserra, { userId: U.fserra, qualifier: 'is_dpo', rationale: RAT });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const denied = await withPg(true, (c) => c.query(`select count(*)::int n from audit_events where action = 'security.segregation_denied' and actor_id = $1`, [U.fserra]));
    expect(denied.rows[0].n).toBeGreaterThanOrEqual(1);
    await withPg(true, async (c) => {
      await expect(c.query(`insert into mvp3_user_qualifiers (tenant_id, user_id, qualifier, rationale, granted_by) values ($1, $2, 'is_dpo', 'x', $2)`, [T.alfa, U.fserra])).rejects.toThrow(/mvp3_uq_not_self/);
      await expect(
        c.query(`insert into mvp3_user_qualifiers (tenant_id, user_id, qualifier, rationale, granted_by, status, confirmed_by, confirmed_at) values ($1, $2, 'is_legal_counsel', 'x', $3, 'active', $3, now())`, [T.alfa, U.laura, U.fserra]),
      ).rejects.toThrow(/mvp3_uq_confirmed/);
    });
    // proposta del CAIO a favore di Paolo: non vale finché il board (Roberto) non conferma
    const prop = await call(app, 'POST', '/mvp3/qualifiers', U.fserra, { userId: U.paolo, qualifier: 'is_legal_counsel', rationale: RAT });
    expect(prop.status).toBe(202);
    expect(prop.body).toMatchObject({ status: 'proposed', confirmerId: U.roberto });
    expect((await call(app, 'POST', `/tasks/${prop.body.taskId}/decision`, U.fserra, { action: 'approve', rationale: RAT })).status).toBe(403);
    const ok = await call(app, 'POST', `/tasks/${prop.body.taskId}/decision`, U.roberto, { action: 'approve', rationale: RAT });
    expect(ok.status).toBe(200);
    const list = await call(app, 'GET', '/mvp3/qualifiers', U.fserra);
    expect(list.body.find((q: any) => q.id === prop.body.id)).toMatchObject({ status: 'active', confirmedBy: U.roberto });
    // respinta: non vale
    const p2 = await call(app, 'POST', '/mvp3/qualifiers', U.fserra, { userId: U.davide, qualifier: 'is_ip_officer', rationale: RAT });
    await call(app, 'POST', `/tasks/${p2.body.taskId}/decision`, U.roberto, { action: 'reject', rationale: RAT });
    expect((await call(app, 'GET', '/mvp3/qualifiers', U.fserra)).body.find((q: any) => q.id === p2.body.id)).toBeUndefined();
    const ev = await withPg(true, (c) => c.query(`select action from audit_events where entity_id in ($1, $2) order by seq`, [prop.body.id, p2.body.id]));
    expect(ev.rows.map((r) => r.action)).toEqual(['mvp3.qualifier_proposed', 'mvp3.qualifier_granted', 'mvp3.qualifier_proposed', 'mvp3.qualifier_rejected']);
  });
});

describe('scheda di rilevazione sui lavoratori (CC-2)', () => {
  const base = {
    purpose: 'qualification_register',
    title: 'Registro',
    description: 'Descrizione in parole semplici.',
    dataItems: ['display_name', 'employment_type', 'role_profile', 'basis'],
    legalBasisNote: 'Nota del DPO',
    noticeReference: 'Informativa v1',
    statuteArt4Assessment: 'not_applicable',
    retentionMonths: 24,
  };

  it('demo: senza scheda attiva nessuna raccolta parte e la risposta spiega che cosa manca', async () => {
    const rid = await roleId(app, 'Operatore di sorveglianza');
    const r = await addPerson(app, 'Mario Rossi', rid, { systemId: S.selezioneCv, basis: 'oversight' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('WORKER_DATA_COLLECTION_MISSING');
    expect(r.body.error.details.missing.join(' ')).toMatch(/SCH-001 è in bozza/);
    expect(r.body.error.details.missing.join(' ')).toMatch(/informativa/);
    expect(r.body.error.details.missing.join(' ')).toMatch(/firma del DPO/);
    const cl = await call(app, 'GET', '/worker-data-collections/clearance?purpose=qualification_register', U.fserra);
    expect(cl.body.cleared).toBe(false);
  });

  it('campi fuori dall\'elenco chiuso → 400; l\'interessato deve sempre vedere i propri dati', async () => {
    const bad = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, dataItems: ['display_name', 'salary'] });
    expect(bad.status).toBe(400);
    const vis = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, individualVisibility: ['hr'] });
    expect(vis.status).toBe(400);
    const extra = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, approvedBy: U.davide });
    expect(extra.status).toBe(400);
    expect((await call(app, 'POST', '/worker-data-collections', U.elena, base)).status).toBe(403);
  });

  it('due firme di persone diverse: la stessa persona come HR e DPO → 403 registrato', async () => {
    // Davide (HR) designato anche DPO
    const q = await call(app, 'POST', '/mvp3/qualifiers', U.fserra, { userId: U.davide, qualifier: 'is_dpo', rationale: RAT });
    expect(q.status).toBe(202);
    // proposta non ancora confermata: Davide non firma come DPO
    const draft = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, purpose: 'hr_sync', dataItems: ['display_name'], noticeGivenOn: '2026-11-01' });
    expect((await call(app, 'POST', `/worker-data-collections/${draft.body.id}/sign`, U.davide, { as: 'dpo' })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${q.body.taskId}/decision`, U.roberto, { action: 'approve', rationale: RAT })).status).toBe(200);
    const c = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, purpose: 'skill_assessment', dataItems: ['display_name', 'competency'], noticeGivenOn: '2026-11-01' });
    expect(c.status).toBe(201);
    expect((await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.davide, { as: 'hr' })).status).toBe(200);
    const twice = await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.davide, { as: 'dpo' });
    expect(twice.status).toBe(403);
    expect(twice.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    // chi non è DPO non firma come DPO; chi non è HR non firma come HR
    expect((await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.fserra, { as: 'dpo' })).status).toBe(403);
    expect((await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.laura, { as: 'hr' })).status).toBe(403);
    await call(app, 'POST', `/mvp3/qualifiers/${q.body.id}/revoke`, U.fserra, { rationale: RAT });
    const ev = await withPg(true, (cl) => cl.query(`select count(*)::int n from audit_events where action = 'security.segregation_denied' and entity_id = $1`, [c.body.id]));
    expect(ev.rows[0].n).toBe(1);
    // il database rifiuta comunque due firme della stessa persona
    await withPg(true, async (cl) => {
      await expect(cl.query(`update worker_data_collections set dpo_signed_by = hr_signed_by, dpo_signed_hash = content_hash where id = $1`, [c.body.id])).rejects.toThrow(/wdc_signers_distinct/);
    });
  });

  it('Statuto dei lavoratori art. 4: con la verifica aperta una finalità sensibile non si firma né si attiva', async () => {
    const c = await call(app, 'POST', '/worker-data-collections', U.davide, {
      ...base,
      purpose: 'observation_on_job',
      dataItems: ['display_name', 'observation_outcome'],
      noticeGivenOn: '2026-11-01',
      statuteArt4Assessment: 'legal_review_required',
    });
    expect(c.status).toBe(201);
    expect(c.body.legalWarnings.every((w: any) => w.isObligation === false)).toBe(true);
    expect(c.body.legalWarnings.map((w: any) => w.text).join(' ')).toMatch(/art\. 4 dello Statuto/);
    const s = await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.davide, { as: 'hr' });
    expect(s.status).toBe(409);
    expect(s.body.error.code).toBe('COLLECTION_INCOMPLETE');
    await withPg(true, async (cl) => {
      await expect(
        cl.query(
          `update worker_data_collections set status='active', hr_signed_by=$2, hr_signed_hash=content_hash, dpo_signed_by=$3, dpo_signed_hash=content_hash, activated_at=now(), review_due_on='2027-11-30' where id=$1`,
          [c.body.id, U.davide, U.laura],
        ),
      ).rejects.toThrow(/wdc_statute_art4/);
    });
  });

  it('modificare una bozza firmata annulla le firme; una scheda attiva non si modifica', async () => {
    const c = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, purpose: 'benefit_measurement_on_staff', dataItems: ['org_unit'], noticeGivenOn: '2026-11-01' });
    await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.davide, { as: 'hr' });
    const p = await call(app, 'PATCH', `/worker-data-collections/${c.body.id}`, U.davide, { retentionMonths: 12 });
    expect(p.body.signatures.hr).toBeNull();
    await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.davide, { as: 'hr' });
    const act = await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.laura, { as: 'dpo' });
    expect(act.body.status).toBe('active');
    expect(act.body.reviewDueOn).toBe('2027-11-30');
    expect((await call(app, 'PATCH', `/worker-data-collections/${c.body.id}`, U.davide, { retentionMonths: 6 })).body.error.code).toBe('COLLECTION_NOT_DRAFT');
    await withPg(true, async (cl) => {
      await expect(cl.query(`update worker_data_collections set retention_months = 120 where id = $1`, [c.body.id])).rejects.toThrow(/non in bozza/);
    });
    // sospesa: non si riapre
    const sus = await call(app, 'POST', `/worker-data-collections/${c.body.id}/suspend`, U.laura, { rationale: RAT });
    expect(sus.body.status).toBe('suspended');
    await withPg(true, async (cl) => {
      await expect(cl.query(`update worker_data_collections set status = 'active' where id = $1`, [c.body.id])).rejects.toThrow(/non si riapre/);
    });
  });

  it('scheda attiva: la raccolta parte; la scheda deve prevedere i campi raccolti', async () => {
    // scheda senza il campo «impiego»: una riga legata a un impiego non si registra
    const c = await call(app, 'POST', '/worker-data-collections', U.davide, { ...base, noticeGivenOn: '2026-11-01' });
    await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.davide, { as: 'hr' });
    await call(app, 'POST', `/worker-data-collections/${c.body.id}/sign`, U.laura, { as: 'dpo' });
    const rid = await roleId(app, 'Operatore di sorveglianza');
    const r = await addPerson(app, 'Mario Rossi', rid, { systemId: S.selezioneCv, basis: 'oversight' });
    expect(r.status).toBe(409);
    expect(r.body.error.details.missing[0]).toMatch(/Impiego di AI/);
    // una nuova scheda completa sostituisce la precedente
    await activateRegister(app);
    const list = await call(app, 'GET', '/worker-data-collections', U.davide);
    const regs = list.body.filter((x: any) => x.purpose === 'qualification_register');
    expect(regs.filter((x: any) => x.status === 'active')).toHaveLength(1);
    expect(regs.find((x: any) => x.id === c.body.id).status).toBe('superseded');
    expect((await addPerson(app, 'Mario Rossi', rid, { systemId: S.selezioneCv, basis: 'oversight' })).status).toBe(201);
  });

  it('isolamento: la scheda di Alfa per Beta non esiste (404 identico)', async () => {
    const list = await call(app, 'GET', '/worker-data-collections', U.davide);
    const id = list.body[0].id;
    const a = await call(app, 'GET', `/worker-data-collections/${id}`, U.valeria);
    const b = await call(app, 'GET', `/worker-data-collections/00000000-0000-4000-8000-000000000000`, U.valeria);
    expect(a.status).toBe(404);
    expect(a.body).toEqual(b.body);
    expect((await call(app, 'POST', `/worker-data-collections/${id}/sign`, U.valeria, { as: 'hr', extra: 1 })).status).toBe(404);
    expect((await call(app, 'GET', '/worker-data-collections', U.valeria)).body).toEqual([]);
  });
});

describe('indicatori versionati: fotografie in sola aggiunta', () => {
  it('una fotografia non si riscrive né si cancella; una seconda con le stesse regole → 409', async () => {
    const { db, pool } = createDb(MVP3_DB);
    try {
      const snap = await withTenant(db, T.alfa, (tx) => takeSnapshot(tx, T.alfa, 'qualified_roles', '2026-11', '2026-11-30'));
      expect(snap.rulesVersion).toBe('qualified-roles-1.0.0');
      expect(snap.inputsHash).toMatch(/^[0-9a-f]{64}$/);
      await expect(withTenant(db, T.alfa, (tx) => takeSnapshot(tx, T.alfa, 'qualified_roles', '2026-11', '2026-11-30'))).rejects.toMatchObject({ code: 'SNAPSHOT_EXISTS' });
    } finally {
      await pool.end();
    }
    await withPg(true, async (c) => {
      await expect(c.query(`update indicator_snapshots set numerator = denominator`)).rejects.toThrow(/sola aggiunta/);
      await expect(c.query(`delete from indicator_snapshots`)).rejects.toThrow(/sola aggiunta/);
    });
    const r = await call(app, 'GET', '/mvp3/indicators/qualified_roles/snapshots', U.fserra);
    expect(r.body.items).toHaveLength(1);
    expect((await call(app, 'GET', '/mvp3/indicators/qualified_roles/snapshots', U.anna)).body.items).toHaveLength(0);
    expect((await call(app, 'GET', '/mvp3/indicators', U.fserra)).body.find((d: any) => d.key === 'qualified_roles').inScore).toBe(false);
  });
});

describe('importazione da file', () => {
  it('colonne vietate → 422 senza alcuna scrittura', async () => {
    const before = await withPg(true, (c) => c.query(`select (select count(*) from import_batches)::int b, (select count(*) from persons)::int p`));
    const r = await uploadCsv(app, U.davide, 'person_role', 'nome;tipo_rapporto;ruolo;base;Retribuzione\nAnna Neri;dipendente;Operatore di sorveglianza;sorveglianza;30000\n');
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('FORBIDDEN_FIELDS');
    expect(r.body.error.details.columns).toEqual(['Retribuzione']);
    const after = await withPg(true, (c) => c.query(`select (select count(*) from import_batches)::int b, (select count(*) from persons)::int p`));
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('colonne non previste scartate e non conservate; righe non valide in quarantena; nulla applicato fino alla conferma', async () => {
    const csv = [
      'nome,tipo_rapporto,ruolo,base,codice_impiego,note interne',
      'Bianca Verdi,dipendente,Operatore di sorveglianza,sorveglianza,011,promossa a gennaio',
      'Carlo Neri,dipendente,Mansione inventata,attività,,x',
      'Dario Blu,dipendente,Revisore delle decisioni,organigramma,,x',
      '@SUM(A1),dipendente,Revisore delle decisioni,decisione,,x',
      'Elisa Gialli,somministrato,Revisore delle decisioni,decisione,011,y',
    ].join('\n');
    const r = await uploadCsv(app, U.davide, 'person_role', csv);
    expect(r.status).toBe(201);
    expect(r.body.discardedFields).toEqual(['note interne']);
    expect(r.body.counts).toMatchObject({ rows: 5, valid: 2, quarantined: 3, applied: 0 });
    const reasons = r.body.quarantine.map((q: any) => q.reason).join(' | ');
    expect(reasons).toMatch(/ruolo sconosciuto/);
    expect(reasons).toMatch(/non per organigramma/);
    expect(reasons).toMatch(/formula/);
    // i motivi non riportano i valori
    expect(reasons).not.toMatch(/Carlo|SUM/);
    const stored = await withPg(true, (c) => c.query(`select payload::text from import_rows where batch_id = $1`, [r.body.batchId]));
    expect(stored.rows.map((x) => x.payload).join(' ')).not.toMatch(/promossa|note interne/);
    const people = await withPg(true, (c) => c.query(`select count(*)::int n from persons where display_name = 'Bianca Verdi'`));
    expect(people.rows[0].n).toBe(0);

    // chi non è HR non vede né conferma; un altro tenant non vede
    expect((await call(app, 'GET', `/imports/${r.body.batchId}`, U.fserra)).status).toBe(404);
    expect((await call(app, 'GET', `/imports/${r.body.batchId}`, U.valeria)).status).toBe(404);
    expect((await call(app, 'POST', `/imports/${r.body.batchId}/apply`, U.fserra, { rationale: RAT })).status).toBe(404);
    expect((await call(app, 'POST', `/imports/${r.body.batchId}/apply`, U.davide, { rationale: 'corta' })).status).toBe(400);

    const ap = await call(app, 'POST', `/imports/${r.body.batchId}/apply`, U.davide, { rationale: RAT });
    expect(ap.status).toBe(200);
    expect(ap.body.counts.applied).toBe(2);
    const roles = await call(app, 'GET', '/people/person-roles?systemId=' + S.selezioneCv, U.davide);
    const imported = roles.body.items.filter((i: any) => ['Bianca Verdi', 'Elisa Gialli'].includes(i.displayName));
    expect(imported).toHaveLength(2);
    expect(imported.every((i: any) => i.membership === 'pending_confirmation' && i.source === 'csv_import')).toBe(true);
    expect(imported.find((i: any) => i.displayName === 'Bianca Verdi').priorityClass).toBe(1);
    expect((await call(app, 'POST', `/imports/${r.body.batchId}/apply`, U.davide, { rationale: RAT })).body.error.code).toBe('IMPORT_ALREADY_RESOLVED');
  });

  it('file non CSV → 415; colonne obbligatorie mancanti → 422; scartare cancella i dati delle righe', async () => {
    const pdf = await uploadCsv(app, U.davide, 'person_role', '%PDF-1.4\n%%EOF\n', 'x.pdf');
    expect(pdf.status).toBe(415);
    const miss = await uploadCsv(app, U.davide, 'person_role', 'nome,ruolo\nA,B\n');
    expect(miss.status).toBe(422);
    expect(miss.body.error.code).toBe('MISSING_COLUMNS');
    const r = await uploadCsv(app, U.davide, 'person_role', 'nome,tipo_rapporto,ruolo,base\nFranco Viola,dipendente,Revisore delle decisioni,decisione\n');
    const d = await call(app, 'POST', `/imports/${r.body.batchId}/discard`, U.davide, { rationale: RAT });
    expect(d.body.state).toBe('discarded');
    const stored = await withPg(true, (c) => c.query(`select payload from import_rows where batch_id = $1`, [r.body.batchId]));
    expect(stored.rows.every((x) => x.payload === null)).toBe(true);
  });

  it('partecipazioni importate: non valgono come qualificazione', async () => {
    const roles = await call(app, 'GET', '/people/person-roles', U.davide);
    const target = roles.body.items.find((i: any) => i.displayName === 'Bianca Verdi');
    const csv = `pseudonimo;ruolo;codice_impiego;percorso;iscritto_il;frequentato;completato_il\n${target.pseudonym};Operatore di sorveglianza;011;Corso base;01/10/2026;sì;15/10/2026\nP-ZZZZZZ;Operatore di sorveglianza;011;Corso base;01/10/2026;sì;\n`;
    const r = await uploadCsv(app, U.davide, 'training_participation', csv, 'lms.csv');
    expect(r.status).toBe(201);
    expect(r.body.countsAsQualification).toBe(false);
    expect(r.body.counts).toMatchObject({ valid: 1, quarantined: 1 });
    await call(app, 'POST', `/imports/${r.body.batchId}/apply`, U.davide, { rationale: RAT });
    const after = (await call(app, 'GET', '/people/person-roles', U.davide)).body.items.find((i: any) => i.id === target.id);
    expect(after.qualification).toBeNull();
    expect(after.state).toBe('in_training');
  });

  it('tipo di importazione per un presidio spento → 409; ruolo non ammesso → 403', async () => {
    expect((await uploadCsv(app, U.valeria, 'person_role', 'nome,tipo_rapporto,ruolo,base\nA,dipendente,R,attività\n')).body.error.code).toBe('MODULE_INACTIVE');
    expect((await uploadCsv(app, U.fserra, 'person_role', 'nome,tipo_rapporto,ruolo,base\nA,dipendente,R,attività\n')).status).toBe(403);
  });
});

describe('registro degli eventi', () => {
  it('gli eventi di MVP 3 non contengono nomi di persone (solo pseudonimi)', async () => {
    const names = ['Mario Rossi', 'Bianca Verdi', 'Elisa Gialli', 'Franco Viola'];
    const r = await withPg(true, (c) =>
      c.query(`select summary, coalesce(rationale,'') r, coalesce(before::text,'') b, coalesce(after::text,'') a from audit_events where tenant_id = $1 and (entity_type in ('person','person_role','import_batch','learning_assessment','qualification','worker_data_collection'))`, [T.alfa]),
    );
    expect(r.rows.length).toBeGreaterThan(5);
    const text = r.rows.map((x) => `${x.summary} ${x.r} ${x.b} ${x.a}`).join('\n');
    for (const n of names) expect(text).not.toContain(n);
  });
});
