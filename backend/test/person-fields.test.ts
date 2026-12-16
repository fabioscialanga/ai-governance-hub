/**
 * audit-0.6.0 — rimedio strutturale: il registro dichiarativo dei campi persona (`src/domain/person-fields.ts`).
 * Il test ENUMERA DA SOLO (non da una lista scritta a mano) i campi che possono nominare una persona:
 * - ogni proprietà identificativa degli schemi zod dei sorgenti e ogni parametro di rotta «di persona» (compilatore TS);
 * - ogni colonna del database che punta a `users(id)` o che ha un nome «di persona» (catalogo di PostgreSQL).
 * Fallisce se uno manca nel registro (con dovere e regola), se una voce del registro è scaduta, o se un nome «di
 * persona» è stato messo tra gli identificativi che non lo sono.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { scanSources, scanSchemaFields, PERSONISH } from './person-fields-scan.js';
import { CLASSIFYING_FIELDS, COLUMN_PERSON_FIELDS, NON_PERSON_COLUMNS, NON_PERSON_ID_FIELDS, ROUTE_PERSON_FIELDS, RULES, personField } from '../src/domain/person-fields.js';
import { DUTY_LABEL } from '../src/domain/policy.js';
import { DERIVED_SOURCES } from '../src/assurance/rules.js';
import { TEST_ADMIN_DB } from './helpers.js';
import { runMigrations } from '../src/db/migrate.js';

let admin: pg.Pool;
beforeAll(async () => {
  await runMigrations(TEST_ADMIN_DB);
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 1 });
});
afterAll(async () => {
  await admin?.end();
});

describe('registro dei campi persona: campi del corpo delle richieste e parametri di rotta', () => {
  const found = scanSources();

  it('la scansione trova i campi persona noti (controllo della scansione stessa)', () => {
    const keys = found.map((f) => f.key);
    for (const k of ['routes/actions.ts#patchBody.verifierId', 'routes/actions.ts#POST /actions/:id/declare-done.verifierId', 'routes/oversight.ts#assignmentBody.userId', 'routes/assurance.ts#teamBody.userId']) {
      expect(keys, k).toContain(k);
    }
    expect(found.length).toBeGreaterThan(40);
  });

  it('ogni campo che nomina una persona è nel registro, con dovere e regola', () => {
    const missing = found.filter((f) => PERSONISH.test(f.field) && !ROUTE_PERSON_FIELDS[f.key]).map((f) => f.key);
    expect(missing, 'campi persona non registrati in src/domain/person-fields.ts').toEqual([]);
    for (const [k, v] of Object.entries(ROUTE_PERSON_FIELDS)) {
      expect(DUTY_LABEL[v.duty], `${k}: dovere sconosciuto`).toBeTruthy();
      expect(v.rule.length, `${k}: regola vuota`).toBeGreaterThan(10);
      expect(personField(k)).toBe(v);
    }
  });

  it('ogni altro identificativo è dichiarato «non persona» (un campo nuovo non passa in silenzio)', () => {
    const unknown = found.filter((f) => !PERSONISH.test(f.field) && !ROUTE_PERSON_FIELDS[f.key] && !NON_PERSON_ID_FIELDS.has(f.field)).map((f) => f.key);
    expect(unknown, 'identificativi né persona né «non persona»: aggiungili al registro').toEqual([]);
  });

  it('un nome «di persona» non può essere messo tra gli identificativi «non persona»', () => {
    expect([...NON_PERSON_ID_FIELDS].filter((n) => PERSONISH.test(n))).toEqual([]);
  });

  it('nessuna voce scaduta: ogni chiave del registro esiste ancora nei sorgenti', () => {
    const keys = new Set(found.map((f) => f.key));
    expect(Object.keys(ROUTE_PERSON_FIELDS).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('i campi che creano un dovere operativo, di verifica o di decisione passano dal punto unico', () => {
    const duties = Object.entries(ROUTE_PERSON_FIELDS).filter(([, v]) => ['operational', 'verification'].includes(v.duty));
    expect(duties.length).toBeGreaterThan(10);
    for (const [k, v] of duties) expect([RULES.ASSIGN, RULES.VERIFY, RULES.VENDOR_ASSESSOR], k).toContain(v.rule);
  });
});

describe('registro dei campi persona: colonne del database', () => {
  it('ogni colonna verso users(id), e ogni colonna uuid dal nome «di persona», è nel registro', async () => {
    const fk = (
      await admin.query(`
        select distinct cl.relname as t, a.attname as c
        from pg_constraint k
        join pg_class cl on cl.oid = k.conrelid
        join pg_namespace n on n.oid = cl.relnamespace and n.nspname = 'public'
        join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any(k.conkey)
        where k.contype = 'f' and k.confrelid = 'public.users'::regclass`)
    ).rows as { t: string; c: string }[];
    const named = (
      await admin.query(`
        select table_name as t, column_name as c from information_schema.columns
        where table_schema = 'public' and data_type = 'uuid' and table_name not like '\\_\\_%'`)
    ).rows as { t: string; c: string }[];
    const cols = new Set([...fk.map((r) => `${r.t}.${r.c}`), ...named.filter((r) => r.c !== 'id' && PERSONISH.test(r.c.replace(/_id$/, '').replace(/_/g, ''))).map((r) => `${r.t}.${r.c}`)]);
    expect(fk.length).toBeGreaterThan(50);
    // le eccezioni «nome di persona ma non persona» non possono puntare a users(id)
    expect(fk.map((r) => `${r.t}.${r.c}`).filter((k) => NON_PERSON_COLUMNS.has(k))).toEqual([]);
    const missing = [...cols].filter((k) => !COLUMN_PERSON_FIELDS[k] && !NON_PERSON_COLUMNS.has(k)).sort();
    expect(missing, 'colonne persona non registrate in src/domain/person-fields.ts').toEqual([]);
  });

  it('nessuna voce scaduta: ogni colonna del registro esiste', async () => {
    const all = new Set(((await admin.query(`select table_name || '.' || column_name as k from information_schema.columns where table_schema = 'public'`)).rows as { k: string }[]).map((r) => r.k));
    expect(Object.keys(COLUMN_PERSON_FIELDS).filter((k) => !all.has(k))).toEqual([]);
  });

  it('le colonne che assegnano un dovere hanno la rete di sicurezza del database (can_assign)', async () => {
    const trg = (
      await admin.query(`select c.relname as t, t.tgname as n, pg_get_triggerdef(t.oid) as d from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and pg_get_triggerdef(t.oid) like '%mvp2_can_assign_guard%'`)
    ).rows as { t: string; n: string; d: string }[];
    const guarded = new Set(trg.map((r) => `${r.t}.${/mvp2_can_assign_guard\('([a-z_]+)'/.exec(r.d)?.[1]}`));
    const duty = Object.entries(COLUMN_PERSON_FIELDS).filter(([, v]) => ['operational', 'verification'].includes(v.duty) && v.rule !== RULES.VENDOR_ASSESSOR).map(([k]) => k);
    // controls.owner_id: scelta del server alla creazione del controllo (nessun campo del corpo lo imposta)
    expect(duty.filter((k) => !guarded.has(k) && k !== 'controls.owner_id')).toEqual([]);
  });

  it('i coinvolgimenti dedotti nascono solo da atti propri: nessuna fonte è una nomina fatta da altri', () => {
    const sources = DERIVED_SOURCES.map((s) => s.source);
    for (const s of ['action_verification', 'oversight_assessment']) expect(sources).toContain(s);
    // le nomine (responsabile di un'azione, revisore, titolare della sospensione, censimento di MVP 3) non sono fonti
    for (const s of ['action_owner', 'oversight_assignment', 'suspension_holder', 'person_role', 'mvp3_assessor']) expect(sources).not.toContain(s);
  });
});

describe('T-199 campi che cambiano la classificazione: nessuno è modificabile', () => {
  it('il registro non è vuoto e ogni voce dice che cosa decide', () => {
    expect(CLASSIFYING_FIELDS.map((c) => c.column)).toEqual(expect.arrayContaining(['actions.duty_kind', 'actions.origin_type']));
    for (const c of CLASSIFYING_FIELDS) expect(c.what.length, c.column).toBeGreaterThan(10);
  });

  it('nessun corpo di richiesta delle rotte dell’oggetto li accetta, fuori dalla creazione, dai campi bloccati (409) e dai filtri', () => {
    const bad: string[] = [];
    for (const c of CLASSIFYING_FIELDS) {
      for (const f of scanSchemaFields(c.routes).filter((x) => x.field === c.body)) {
        const allowed = c.bodies[f.schema];
        if (!allowed) bad.push(`${f.schema}.${f.field}`);
        else if (allowed === 'locked' && !f.locked) bad.push(`${f.schema}.${f.field} (dovrebbe essere bloccato)`);
        else if (allowed === 'create' && !/create/i.test(f.schema)) bad.push(`${f.schema}.${f.field} (non è uno schema di creazione)`);
        else if (allowed === 'filter' && !/(list|query)/i.test(f.schema)) bad.push(`${f.schema}.${f.field} (non è un filtro)`);
      }
      // le eccezioni dichiarate esistono ancora
      for (const k of Object.keys(c.bodies)) expect(scanSchemaFields(c.routes).some((x) => x.schema === k && x.field === c.body), `${c.column}: eccezione scaduta ${k}`).toBe(true);
    }
    expect(bad, 'campi classificanti accettati in un corpo di richiesta: toglili o dichiarali nel registro').toEqual([]);
  });

  it('il database rifiuta la modifica di ogni campo classificante (trigger BEFORE UPDATE che lo confronta)', async () => {
    const missing: string[] = [];
    for (const c of CLASSIFYING_FIELDS) {
      const [table, col] = c.column.split('.');
      const { rows } = await admin.query(
        `select count(*)::int as n from pg_trigger t join pg_proc p on p.oid = t.tgfoid
         where t.tgrelid = $1::regclass and not t.tgisinternal and (t.tgtype & 16) <> 0 and (t.tgtype & 2) <> 0
           and p.prosrc ilike $2`,
        [table, `%NEW.${col} IS DISTINCT FROM OLD.${col}%`],
      );
      if (!rows[0].n) missing.push(c.column);
    }
    expect(missing, 'campi classificanti senza blocco nel database').toEqual([]);
  });
});
