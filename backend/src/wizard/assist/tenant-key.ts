/**
 * Giro 33 — chiave dell'assistente del Wizard per organizzazione (contratto 0.34.0, «Assistente del Wizard: chiave»).
 *
 * Il modello da seguire sono i «Collegamenti» (connections/*): il segreto si inserisce dall'interfaccia, si conserva
 * cifrato e non torna mai indietro.
 * - Cifratura: AES-256-GCM (connections/crypto.ts) con una SOTTOCHIAVE derivata (HKDF, contesto proprio) dalla chiave
 *   della piattaforma dei collegamenti (OUTBOUND_ENCRYPTION_KEY; in sviluppo e nei test derivata come per i
 *   collegamenti). Dati aggiuntivi autenticati: versione della chiave e organizzazione — un cifrato copiato su un'altra
 *   organizzazione non si decifra. Senza chiave della piattaforma NON si salva (mai in chiaro): 409.
 * - Database: tabella `wizard_ai_tenant_keys` (0063); agh_app non legge le colonne del cifrato, le legge solo la funzione
 *   `agh_assistant_key_secret()` per l'organizzazione della sessione.
 * - La chiave in chiaro vive solo in memoria: dal corpo della PUT alla cifratura, e dalla decifratura alla chiamata al
 *   modello di un turno. Mai in una risposta, un evento, un errore, un log; nemmeno pezzi o lunghezza.
 * - Precedenza: chiave dell'organizzazione > chiave del server (ANTHROPIC_API_KEY) > nessuna (forma guidata).
 *   L'indirizzo del fornitore viene SOLO dalla configurazione del server (ANTHROPIC_BASE_URL).
 * - Nessuna chiamata di prova al fornitore al salvataggio: solo un controllo di forma.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { AppError, conflict } from '../../errors.js';
import { assertActionRate, notifySettingsChange } from '../../domain/admin-settings.js';
import { canSealPlatformSecrets, openPlatformSecret, sealPlatformSecret } from '../../connections/platform-secret.js';

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

export type KeySource = 'organization' | 'server' | 'none';
export const MAX_KEY_CHANGES_PER_HOUR = 10;
export const KEY_MAX_LENGTH = 512;


/** Motivo del rifiuto di forma (mai la chiave nel messaggio). `warning`: forma accettata ma insolita. */
export function keyShapeProblem(raw: unknown): { problem: 'empty' | 'whitespace' | 'too_long' | 'characters' | null; warning: 'unusual_prefix' | null } {
  if (typeof raw !== 'string' || raw.length === 0) return { problem: 'empty', warning: null };
  if (/\s/.test(raw)) return { problem: 'whitespace', warning: null };
  if (raw.length > KEY_MAX_LENGTH) return { problem: 'too_long', warning: null };
  // solo caratteri stampabili ASCII senza virgolette (le chiavi del fornitore sono lettere, cifre, «-» e «_»)
  if (!/^[A-Za-z0-9_\-.:+/=]+$/.test(raw)) return { problem: 'characters', warning: null };
  return { problem: null, warning: raw.startsWith('sk-ant-') ? null : 'unusual_prefix' };
}

const SHAPE_MESSAGE: Record<NonNullable<ReturnType<typeof keyShapeProblem>['problem']>, string> = {
  empty: 'Incolla la chiave dell’assistente',
  whitespace: 'La chiave non può contenere spazi o a capo: copiala di nuovo, senza spazi prima o dopo',
  too_long: 'La chiave è troppo lunga: controlla di aver copiato solo la chiave',
  characters: 'La chiave contiene caratteri non ammessi: controlla di aver copiato solo la chiave',
};

type Meta = { key_version: number; updated_by: string | null; updated_by_name: string | null; updated_at: Date; has_secret: boolean };

async function loadMeta(db: Tx, tenantId: string): Promise<Meta | null> {
  // `has_secret` dalla funzione (agh_app non legge le colonne del cifrato)
  const [m] = rows<Omit<Meta, 'has_secret'>>(
    await db.execute(sql`select k.key_version, k.updated_by, u.name as updated_by_name, k.updated_at from wizard_ai_tenant_keys k left join users u on u.id = k.updated_by where k.tenant_id = ${tenantId}`),
  );
  if (!m) return null;
  const s = rows<{ key_version: number }>(await db.execute(sql`select key_version from agh_assistant_key_secret()`));
  return { ...m, has_secret: s.length > 0 };
}

async function tableReady(db: Tx): Promise<boolean> {
  const [r] = rows<{ ok: boolean }>(await db.execute(sql`select to_regclass('public.wizard_ai_tenant_keys') is not null and to_regprocedure('public.agh_assistant_key_secret()') is not null as ok`));
  return !!r?.ok;
}

/** Chiave dell'organizzazione decifrata (solo in memoria) o il motivo per cui non c'è. */
export async function readTenantKey(db: Tx, tenantId: string): Promise<{ key: string | null; unreadable: boolean }> {
  if (!(await tableReady(db))) return { key: null, unreadable: false };
  const [s] = rows<{ ciphertext: Buffer; nonce: Buffer; key_version: number }>(await db.execute(sql`select ciphertext, nonce, key_version from agh_assistant_key_secret()`));
  if (!s) return { key: null, unreadable: false };
  const key = openPlatformSecret('assistant-key', tenantId, { ciphertext: s.ciphertext, nonce: s.nonce }, s.key_version);
  return key ? { key, unreadable: false } : { key: null, unreadable: true };
}

/**
 * Quale chiave userebbe il Wizard per questa organizzazione. `apiKey` è in chiaro: SOLO per costruire il client del
 * modello del turno, mai altrove. Non dice nulla dell'interruttore WIZARD_AI né delle impostazioni del CAIO.
 */
export async function resolveAssistantKey(db: Tx, tenantId: string): Promise<{ source: KeySource; apiKey: string | null; organizationKeyUnreadable: boolean }> {
  const t = await readTenantKey(db, tenantId);
  if (t.key) return { source: 'organization', apiKey: t.key, organizationKeyUnreadable: false };
  const server = process.env.ANTHROPIC_API_KEY;
  if (server) return { source: 'server', apiKey: server, organizationKeyUnreadable: t.unreadable };
  return { source: 'none', apiKey: null, organizationKeyUnreadable: t.unreadable };
}

/** Vista per l'interfaccia: MAI la chiave, sue parti o la lunghezza. */
export async function tenantKeyView(db: Tx, tenantId: string) {
  const ready = await tableReady(db);
  const meta = ready ? await loadMeta(db, tenantId) : null;
  const r = await resolveAssistantKey(db, tenantId);
  return {
    source: r.source,
    organizationKey: !!meta?.has_secret,
    organizationKeyUnreadable: r.organizationKeyUnreadable,
    serverKey: !!process.env.ANTHROPIC_API_KEY,
    canStore: ready && canSealPlatformSecrets(),
    updatedAt: meta ? new Date(meta.updated_at).toISOString() : null,
    updatedBy: meta?.updated_by ? { id: meta.updated_by, name: meta.updated_by_name } : null,
  };
}

/** Salva o sostituisce la chiave dell'organizzazione (chi può lo decide la rotta). */
export async function setTenantKey(db: Tx, p: Principal, apiKey: string): Promise<{ warning: 'unusual_prefix' | null }> {
  const shape = keyShapeProblem(apiKey);
  if (shape.problem) throw new AppError(400, 'VALIDATION_ERROR', SHAPE_MESSAGE[shape.problem], { field: 'apiKey', reason: shape.problem });
  if (!(await tableReady(db))) throw conflict('WIZARD_ASSISTANT_NOT_INSTALLED', 'L’assistente non è installato su questo server: servono le migrazioni del database');
  if (!canSealPlatformSecrets()) {
    throw conflict('ASSISTANT_KEY_STORAGE_NOT_CONFIGURED', 'Questa installazione non ha la chiave di cifratura dei segreti (OUTBOUND_ENCRYPTION_KEY): la chiave non è stata salvata. Chiedi a chi gestisce il server di aggiungerla, oppure di mettere la chiave dell’assistente nel file .env del server', {});
  }
  // un cambio alla volta per organizzazione
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'agh-assistant-key:' + p.tenantId}))`);
  await assertActionRate(db, p.tenantId, ['assistant.key_set', 'assistant.key_removed'], MAX_KEY_CHANGES_PER_HOUR, 60, 'Cambi della chiave dell’assistente');
  const before = await loadMeta(db, p.tenantId);
  const sealed = sealPlatformSecret('assistant-key', p.tenantId, apiKey);
  if (!sealed) throw conflict('ASSISTANT_KEY_STORAGE_NOT_CONFIGURED', 'Questa installazione non ha la chiave di cifratura dei segreti: la chiave non è stata salvata', {});
  if (before) {
    await db.execute(sql`update wizard_ai_tenant_keys set secret_ciphertext = ${sealed.ciphertext}, secret_nonce = ${sealed.nonce}, key_version = ${sealed.keyVersion}, updated_by = ${p.userId}, updated_at = now() where tenant_id = ${p.tenantId}`);
  } else {
    await db.execute(sql`insert into wizard_ai_tenant_keys (tenant_id, secret_ciphertext, secret_nonce, key_version, updated_by, updated_at) values (${p.tenantId}, ${sealed.ciphertext}, ${sealed.nonce}, ${sealed.keyVersion}, ${p.userId}, now())`);
  }
  const replaced = !!before?.has_secret;
  const who = p.name ?? 'una persona';
  await recordEvent(db, p, p.tenantId, {
    action: 'assistant.key_set',
    entityType: 'tenant',
    entityId: p.tenantId,
    systemId: null,
    summary: `${replaced ? 'Chiave dell’assistente del Wizard sostituita' : 'Chiave dell’assistente del Wizard inserita'} da ${who}`.slice(0, 1000),
    before: { organizationKey: replaced },
    after: { organizationKey: true },
  });
  await notifySettingsChange(
    db,
    p,
    'assistant.key_changed',
    replaced ? 'Chiave dell’assistente del Wizard sostituita' : 'Chiave dell’assistente del Wizard inserita',
    `Da ${who}. Da ora il Wizard usa la chiave dell’organizzazione: i racconti letti dall’assistente vanno al fornitore del modello con questa chiave. Se non te lo aspettavi, parlane con chi amministra gli accessi.`,
  );
  return { warning: shape.warning };
}

/** Toglie la chiave dell'organizzazione: si torna alla chiave del server, se c'è, altrimenti alla forma guidata. */
export async function removeTenantKey(db: Tx, p: Principal): Promise<{ removed: boolean }> {
  if (!(await tableReady(db))) throw conflict('WIZARD_ASSISTANT_NOT_INSTALLED', 'L’assistente non è installato su questo server: servono le migrazioni del database');
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'agh-assistant-key:' + p.tenantId}))`);
  const before = await loadMeta(db, p.tenantId);
  if (!before?.has_secret) return { removed: false };
  await assertActionRate(db, p.tenantId, ['assistant.key_set', 'assistant.key_removed'], MAX_KEY_CHANGES_PER_HOUR, 60, 'Cambi della chiave dell’assistente');
  await db.execute(sql`update wizard_ai_tenant_keys set secret_ciphertext = null, secret_nonce = null, updated_by = ${p.userId}, updated_at = now() where tenant_id = ${p.tenantId}`);
  const who = p.name ?? 'una persona';
  await recordEvent(db, p, p.tenantId, {
    action: 'assistant.key_removed',
    entityType: 'tenant',
    entityId: p.tenantId,
    systemId: null,
    summary: `Chiave dell’assistente del Wizard tolta da ${who}`.slice(0, 1000),
    before: { organizationKey: true },
    after: { organizationKey: false },
  });
  await notifySettingsChange(db, p, 'assistant.key_changed', 'Chiave dell’assistente del Wizard tolta', `Da ${who}. Il Wizard usa la chiave del server, se c’è; altrimenti funziona con le domande guidate.`);
  return { removed: true };
}
