/**
 * PRIMO AVVIO di un'installazione (docs/installazione.md): un'organizzazione nuova e VUOTA con i dati di base che le
 * servono per funzionare, più la prima persona come amministratore degli accessi.
 *
 * Che cosa mette nel database, in UNA transazione (con l'utente proprietario dello schema):
 * - la riga dell'organizzazione (`tenants`) con il perimetro atteso (impieghi di AI stimati; dopo lo cambia il CAIO o il
 *   vertice con `PATCH /organization`);
 * - il catalogo dei requisiti (`installCatalog`: tipi di evidenza, modelli di controllo, requisiti con le regole di
 *   applicabilità, versione del catalogo e del vocabolario dei fatti), la stessa funzione usata dal seed dimostrativo;
 * - le definizioni dei workflow (`BUILTIN_DEFINITIONS`), che il motore legge dalla tabella del tenant;
 * - i presidi scelti tra quelli che anche dall'applicazione si attivano SUBITO (mai quelli la cui attivazione chiede
 *   una seconda persona: sorveglianza umana, verifiche indipendenti, usi non autorizzati);
 * - un evento `tenant.created` (e un `module.activated` per presidio) nel registro: la catena delle impronte la calcola
 *   il trigger del database, come per ogni altra riga.
 * Poi, NELLA STESSA transazione (giro 29), la prima persona: `createAdminWith` (src/auth/create-admin.ts), che
 * controlla le credenziali, scrive `auth.admin_bootstrapped` e restituisce il collegamento d'invito (stampato UNA volta
 * dal comando, mai scritto altrove). Un'interruzione annulla tutto; un'organizzazione rimasta senza amministratore da
 * una versione precedente riceve il suo amministratore rieseguendo il comando, nessun doppione.
 * L'organizzazione nasce con il governo rigoroso degli accessi SPENTO: l'amministratore crea le persone e assegna i
 * ruoli con effetto immediato; la doppia conferma si accende dopo, dall'applicazione.
 *
 * Le impostazioni con un valore predefinito nel codice (politica degli incidenti, soglie della sorveglianza, soglia k
 * di MVP 3, assistente del Wizard, contatori) NON si scrivono: il codice usa il predefinito finché qualcuno non le
 * cambia dall'applicazione, con il suo evento.
 */
import fs from 'node:fs';
import os from 'node:os';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createDb, type Executor } from '../db/client.js';
import * as schema from '../db/schema.js';
import { auditEvents, tenantModules, tenants, workflowDefinitions } from '../db/schema.js';
import { installCatalog } from '../catalog/install.js';
import { loadTaxonomy } from '../catalog/taxonomy.js';
import { BUILTIN_DEFINITIONS } from '../workflow/definitions.js';
import { parseDefinition } from '../workflow/engine.js';
import { MODULES } from '../domain/modules.js';
import { runMigrations } from '../db/migrate.js';
import { createAdminWith } from '../auth/create-admin.js';
import { normalizeEmail } from '../auth/service.js';

/** Presidi che il primo avvio può accendere: quelli che anche dall'applicazione si attivano senza seconda persona. */
export const SETUP_MODULES = MODULES.filter((m) => !m.alwaysOn && !m.activationApproval).map((m) => m.key);
/** Presidi accesi se non si indica nulla: il Wizard, il percorso guidato per inquadrare un progetto. */
export const DEFAULT_SETUP_MODULES = ['wizard'];
export const MAX_EXPECTED_SYSTEMS = 100_000;
/**
 * Impieghi di AI attesi se chi installa non lo sa (Invio): la colonna è obbligatoria e serve solo al calcolo di quanto
 * il registro è completo. Il valore resta segnato come «predefinito, da rivedere» nella nota del perimetro.
 */
export const DEFAULT_EXPECTED_SYSTEMS = 10;

export type SetupInput = {
  organization: string;
  adminName: string;
  adminEmail: string;
  expectedSystems: number;
  /** vero se il numero è quello predefinito (chi installa non l'ha indicato) */
  expectedIsDefault?: boolean;
  modules: string[];
  /** facoltativo: primo membro del vertice creato dalla console (seconda persona per le conferme, senza origini) */
  board?: { name: string; email: string } | null;
};

export type DbState = {
  dbName: string;
  dbUser: string;
  /** proprietario dello schema (o del database, se vuoto) oppure superutente */
  allowed: boolean;
  owner: string;
  /** tabelle nello schema public */
  publicTables: number;
  /** le tabelle di AI Governance Hub ci sono (migrazioni applicate) */
  migrated: boolean;
  tenantCount: number;
};

export type AdminLink = { userName: string; link: string; expiresAt: Date; role: string; originWarning: string | null };
export type SetupResult = {
  status: 'created' | 'completed' | 'exists';
  tenantId: string;
  tenantName: string;
  migrated: boolean;
  admin: AdminLink | null;
  board: AdminLink | null;
  modules: string[];
};

const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** Testo libero breve: senza caratteri di controllo, spazi in eccesso tolti. */
export function cleanText(label: string, raw: string | undefined, min: number, max: number): string {
  const v = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (CONTROL.test(raw ?? '')) throw new Error(`${label}: niente caratteri di controllo`);
  if (v.length < min) throw new Error(`${label}: almeno ${min} caratteri`);
  if (v.length > max) throw new Error(`${label}: al più ${max} caratteri`);
  return v;
}

export function cleanEmail(label: string, raw: string | undefined): string {
  const e = normalizeEmail(raw ?? '');
  if (!EMAIL.test(e) || e.length > 254) throw new Error(`${label}: indirizzo e-mail non valido`);
  return e;
}

/** Controlla tutto PRIMA di scrivere qualcosa: un errore qui non lascia mai un'organizzazione a metà. */
export function validateInput(i: SetupInput): SetupInput {
  const organization = cleanText('Nome dell’organizzazione', i.organization, 2, 200);
  const adminName = cleanText('Nome e cognome', i.adminName, 2, 200);
  const adminEmail = cleanEmail('E-mail', i.adminEmail);
  if (!Number.isInteger(i.expectedSystems) || i.expectedSystems < 1 || i.expectedSystems > MAX_EXPECTED_SYSTEMS) {
    throw new Error(`Impieghi di AI attesi: un numero intero tra 1 e ${MAX_EXPECTED_SYSTEMS} (una stima va bene)`);
  }
  const modules = [...new Set(i.modules)];
  const bad = modules.filter((m) => !SETUP_MODULES.includes(m));
  if (bad.length) {
    throw new Error(
      `Presidi non attivabili al primo avvio: ${bad.join(', ')}. Ammessi: ${SETUP_MODULES.join(', ')}. ` +
        'Sorveglianza umana, verifiche indipendenti e usi non autorizzati si attivano dall’applicazione con la conferma di una seconda persona',
    );
  }
  let board: SetupInput['board'] = null;
  if (i.board) {
    board = { name: cleanText('Nome del membro del vertice', i.board.name, 2, 200), email: cleanEmail('E-mail del membro del vertice', i.board.email) };
    if (board.email === adminEmail) throw new Error('Il membro del vertice deve avere un indirizzo e-mail diverso da quello dell’amministratore del sistema');
  }
  return { organization, adminName, adminEmail, expectedSystems: i.expectedSystems, expectedIsDefault: !!i.expectedIsDefault, modules, board };
}

/** Chi esegue il comando: utente del sistema operativo e macchina, ripuliti (come create-admin). */
function operatorInfo(): { osUser: string; host: string } {
  const clean = (v: string | undefined) => (v ?? '').replace(/[^\p{L}\p{N}._@\-]/gu, '').slice(0, 64) || 'sconosciuto';
  let user: string | undefined;
  try {
    user = os.userInfo().username;
  } catch {
    user = process.env.USERNAME ?? process.env.USER;
  }
  let host: string | undefined;
  try {
    host = os.hostname();
  } catch {
    host = undefined;
  }
  return { osUser: clean(user), host: clean(host) };
}

/**
 * Stato del database, solo lettura. «allowed»: stesso criterio di create-admin (proprietario di `auth_accounts` o
 * superutente); su un database ancora vuoto vale il proprietario del database.
 */
export async function inspectDatabase(adminUrl: string): Promise<DbState> {
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    const base = (
      await pool.query(
        `select current_database() as db, current_user as usr, r.rolsuper as superuser, pg_get_userbyid(d.datdba) as db_owner,
                (select count(*)::int from pg_tables where schemaname = 'public') as tables,
                to_regclass('public.auth_accounts') is not null and to_regclass('public.tenants') is not null as migrated
           from pg_roles r, pg_database d where r.rolname = current_user and d.datname = current_database()`,
      )
    ).rows[0] as { db: string; usr: string; superuser: boolean; db_owner: string; tables: number; migrated: boolean };
    let owner = base.db_owner;
    let tenantCount = 0;
    if (base.migrated) {
      owner = (await pool.query(`select pg_get_userbyid(relowner) as o from pg_class where oid = to_regclass('public.auth_accounts')`)).rows[0].o;
      tenantCount = (await pool.query('select count(*)::int as n from tenants')).rows[0].n;
    }
    return {
      dbName: base.db,
      dbUser: base.usr,
      allowed: base.superuser || base.usr === owner,
      owner,
      publicTables: base.tables,
      migrated: base.migrated,
      tenantCount,
    };
  } finally {
    await pool.end();
  }
}

export function assertOwner(s: DbState): void {
  if (!s.allowed) {
    throw new Error(
      `Credenziali del database non ammesse: serve il proprietario dello schema (${s.owner}), non l'utente «${s.dbUser}». Impostare DATABASE_ADMIN_URL con le credenziali del proprietario`,
    );
  }
}

type TenantRow = { id: string; name: string; admins: number };

async function findTenants(adminUrl: string, name: string): Promise<TenantRow[]> {
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    return (
      await pool.query(
        `select t.id, t.name,
                (select count(*)::int from auth_accounts a join users u on u.id = a.user_id
                  where a.tenant_id = t.id and a.is_admin and a.disabled_at is null and u.active) as admins
           from tenants t where lower(btrim(t.name)) = lower(btrim($1)) order by t.created_at`,
        [name],
      )
    ).rows as TenantRow[];
  } finally {
    await pool.end();
  }
}

/**
 * Crea l'organizzazione vuota con i dati di base, in una transazione. Un blocco consultivo e un secondo controllo del
 * nome dentro la transazione impediscono due organizzazioni con lo stesso nome create da due comandi insieme.
 */
export async function createOrganization(adminUrl: string, i: Pick<SetupInput, 'organization' | 'expectedSystems' | 'expectedIsDefault' | 'modules'>): Promise<{ created: boolean; tenantId: string }> {
  const { db, pool } = createDb(adminUrl);
  try {
    return await db.transaction((tx) => insertOrganization(tx, i));
  } finally {
    await pool.end();
  }
}

/** Il lavoro di `createOrganization` dentro una transazione già aperta (anche quella unica del primo avvio). */
async function insertOrganization(tx: Executor, i: Pick<SetupInput, 'organization' | 'expectedSystems' | 'expectedIsDefault' | 'modules'>): Promise<{ created: boolean; tenantId: string }> {
  const taxonomy = loadTaxonomy();
  const defs = BUILTIN_DEFINITIONS.map((d) => parseDefinition(d));
  const operator = operatorInfo();
  {
    {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('agh-setup-organizzazione'))`);
      const dup = (await tx.execute(sql`select id from tenants where lower(btrim(name)) = lower(btrim(${i.organization})) limit 1`)).rows as { id: string }[];
      if (dup.length) return { created: false, tenantId: dup[0].id };
      const day = new Date().toISOString().slice(0, 10);
      const [t] = await tx
        .insert(tenants)
        .values({ name: i.organization, expectedAiSystems: i.expectedSystems, perimeterNote: i.expectedIsDefault ? `valore predefinito del primo avvio, da rivedere (${day})` : `stima indicata al primo avvio (${day})` })
        .returning({ id: tenants.id });
      await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
      await installCatalog(tx, t.id, taxonomy);
      for (const def of defs) {
        await tx.insert(workflowDefinitions).values({ tenantId: t.id, key: def.key, version: def.version, name: def.name, definition: def as unknown as Record<string, unknown> });
      }
      const who = (await tx.execute(sql`select current_user as u`)).rows[0] as { u: string };
      const event = (e: { action: string; entityType: string; entityId?: string | null; summary: string; before?: unknown; after: unknown }) =>
        tx.insert(auditEvents).values({
          tenantId: t.id,
          actorId: null,
          actorName: 'Sistema',
          actorRole: null,
          authMethod: 'cli',
          action: e.action,
          entityType: e.entityType,
          entityId: e.entityId ?? null,
          summary: e.summary,
          before: e.before ?? null,
          after: e.after,
        });
      await event({
        action: 'tenant.created',
        entityType: 'tenant',
        entityId: t.id,
        summary: `Organizzazione creata al primo avvio da riga di comando: ${i.organization} (catalogo ${taxonomy.taxonomyVersion}, ${defs.length} definizioni di workflow); eseguito da ${operator.osUser}@${operator.host}`,
        after: {
          name: i.organization,
          expectedAiSystems: i.expectedSystems,
          catalogVersion: taxonomy.taxonomyVersion,
          rulesVersion: taxonomy.rulesVersion,
          requirements: taxonomy.requirements.length,
          workflowDefinitions: defs.map((d) => `${d.key}@${d.version}`),
          modules: i.modules,
          dbUser: who.u,
          osUser: operator.osUser,
          host: operator.host,
        },
      });
      for (const key of i.modules) {
        await tx.insert(tenantModules).values({ tenantId: t.id, module: key, active: true, changedBy: null });
        const label = MODULES.find((m) => m.key === key)?.label ?? key;
        await event({
          action: 'module.activated',
          entityType: 'tenant_module',
          summary: `Presidio "${label}" attivato al primo avvio`,
          before: { module: key, active: false },
          after: { module: key, active: true, via: 'setup' },
        });
      }
      return { created: true, tenantId: t.id };
    }
  }
}

/**
 * Primo avvio completo. Non stampa nulla: chi chiama mostra i collegamenti (una volta, solo sul terminale).
 * - database vuoto → applica le migrazioni; database con tabelle estranee → si ferma;
 * - organizzazione con lo stesso nome e un amministratore attivo → `exists`, nessuna scrittura (per il recupero
 *   dell'accesso c'è `npm run auth:create-admin`, che chiude le sessioni: non lo fa questo comando di nascosto);
 * - organizzazione con lo stesso nome senza amministratore (comando interrotto) → `completed`;
 * - altrimenti → `created`.
 */
export async function runSetup(adminUrl: string, raw: SetupInput): Promise<SetupResult> {
  const input = validateInput(raw);
  let state = await inspectDatabase(adminUrl);
  assertOwner(state);
  let migrated = false;
  if (!state.migrated) {
    if (state.publicTables > 0) {
      throw new Error(
        `Il database «${state.dbName}» contiene ${state.publicTables} tabelle ma non quelle di AI Governance Hub: non lo tocco. Usa un database vuoto oppure applica le migrazioni (npm run db:migrate) se è il database giusto`,
      );
    }
    await runMigrations(adminUrl);
    migrated = true;
    state = await inspectDatabase(adminUrl);
    assertOwner(state);
  }
  let found = await findTenants(adminUrl, input.organization);
  if (found.length > 1) throw new Error(`Ci sono ${found.length} organizzazioni chiamate «${input.organization}»: usa npm run auth:create-admin -- --tenant <uuid>`);
  const base = { migrated, modules: input.modules };
  if (found.length === 1 && found[0].admins > 0) {
    return { ...base, status: 'exists', tenantId: found[0].id, tenantName: found[0].name, admin: null, board: null, modules: [] };
  }
  // giro 29: organizzazione, amministratore ed eventuale membro del vertice in UNA transazione: un'interruzione non lascia
  // un'organizzazione senza amministratore (rieseguire il comando resta comunque sicuro)
  const { pool } = createDb(adminUrl);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tx = drizzle(client, { schema });
    let status: SetupResult['status'] = 'completed';
    let tenantId = found[0]?.id;
    if (!tenantId) {
      const c = await insertOrganization(tx, input);
      tenantId = c.tenantId;
      status = c.created ? 'created' : 'completed';
      if (!c.created) {
        // creata nel frattempo da un altro comando: se ha già un amministratore non si tocca
        const [x] = (await client.query(`select t.name, count(a.user_id)::int as admins from tenants t left join auth_accounts a on a.tenant_id = t.id and a.is_admin and a.disabled_at is null where t.id = $1 group by t.name`, [tenantId])).rows as { name: string; admins: number }[];
        if (x?.admins > 0) {
          await client.query('ROLLBACK');
          return { ...base, status: 'exists', tenantId, tenantName: x.name, admin: null, board: null, modules: [] };
        }
      }
    }
    // giro 36: nel registro il primo avvio si chiama così (non «cambio diretto nel database»); se l'organizzazione
    // esisteva già senza amministratore, nel registro è un ripristino da riga di comando, come il comando di recupero
    const mode = status === 'created' ? 'setup' : 'recovery';
    const a = await createAdminWith(client, { tenant: tenantId, email: input.adminEmail, name: input.adminName, role: 'access_admin', mode });
    const admin: AdminLink = { userName: a.userName, link: a.link, expiresAt: a.expiresAt, role: a.role, originWarning: a.originWarning };
    let board: AdminLink | null = null;
    if (input.board) {
      // giro 30 (R28-5): il vertice creato dalla console NON amministra gli accessi e nasce con l'origine «stessa mano»
      // dell'amministratore creato nella stessa esecuzione: chi ha installato ha in mano entrambi i collegamenti, quindi
      // a opzione accesa il vertice non conta come seconda persona libera sulle richieste di quell'amministratore
      const b = await createAdminWith(client, { tenant: tenantId, email: input.board.email, name: input.board.name, role: 'board', admin: false, mode });
      await client.query(
        `insert into account_origins (tenant_id, user_id, origin_user_id, kind, ref) values ($1, $2, $3, 'console_same_hand', 'primo avvio dalla console')`,
        [tenantId, b.userId, a.userId],
      );
      board = { userName: b.userName, link: b.link, expiresAt: b.expiresAt, role: b.role, originWarning: b.originWarning };
    }
    await client.query('COMMIT');
    return { ...base, status, tenantId, tenantName: a.tenantName, admin, board, modules: status === 'created' ? input.modules : [] };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

// ------------------------------------------------------------------ dati dimostrativi (solo sviluppo)

/** Testo esatto da scrivere per azzerare un database che contiene dati. */
export const resetPhrase = (dbName: string) => `AZZERA ${dbName}`;

function dirHasFiles(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * Serve la conferma scritta? Sì se il database ha tabelle (che non siano quelle di AI Governance Hub appena migrate
 * e senza organizzazioni) oppure se la cartella dei file caricati non è vuota: il seed cancella entrambi.
 */
export function resetNeedsConfirmation(s: DbState, storageDir: string): boolean {
  const dbEmpty = s.publicTables === 0 || (s.migrated && s.tenantCount === 0);
  return !dbEmpty || dirHasFiles(storageDir);
}

export function assertResetConfirmed(s: DbState, storageDir: string, given: string | undefined): void {
  if (!resetNeedsConfirmation(s, storageDir)) return;
  const want = resetPhrase(s.dbName);
  if ((given ?? '').trim() !== want) {
    throw new Error(
      `Il database «${s.dbName}» contiene dati (${s.tenantCount} organizzazioni, ${s.publicTables} tabelle) o la cartella ${storageDir} contiene file: i dati dimostrativi li CANCELLANO. ` +
        `Per procedere scrivi esattamente «${want}» (oppure --conferma-azzeramento "${want}")`,
    );
  }
}

/**
 * Dati dimostrativi (due organizzazioni inventate, utenti con password nota): solo con NODE_ENV=development|test, come
 * `npm run db:seed`, e mai su un database con dati senza la conferma scritta.
 */
export async function runDemo(adminUrl: string, storageDir: string, confirmation: string | undefined): Promise<string[]> {
  const { assertDevelopmentEnv } = await import('../config.js');
  assertDevelopmentEnv('I dati dimostrativi (azzerano il database)');
  const state = await inspectDatabase(adminUrl);
  assertOwner(state);
  assertResetConfirmed(state, storageDir, confirmation);
  const { resetAndSeed } = await import('../seed/run.js');
  const { upgradeVendors } = await import('../seed/vendors-demo.js');
  await resetAndSeed(adminUrl, storageDir);
  return upgradeVendors(adminUrl, storageDir);
}
