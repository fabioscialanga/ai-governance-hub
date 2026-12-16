/**
 * Giro 33 — «Posta in uscita» dell'organizzazione nell'area amministrativa (contratto 0.34.0). Regole comuni:
 * domain/admin-settings.ts; motore e difese: email/tenant-mail.ts.
 *
 *   GET    /mail-settings        stato senza segreti (mai la password)
 *   PUT    /mail-settings        { host, port, security, username, password?, from, replyTo? } salva o sostituisce
 *   DELETE /mail-settings        toglie (si torna alla posta del server, se c'è, altrimenti spenta)
 *   POST   /mail-settings/test   {} un messaggio di prova all'indirizzo di CHI prova (mai a un indirizzo scelto)
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import type { AuthService } from '../auth/service.js';
import { AppError, conflict } from '../errors.js';
import { assertSettingsManager, assertSettingsReader } from '../domain/admin-settings.js';
import { isSafeAddress } from '../email/config.js';
import {
  assertTestRate,
  loadTenantMailRoute,
  mailSettingsView,
  recordMailTest,
  removeMailSettings,
  sendTestMail,
  setMailSettings,
  type MailInput,
} from '../email/tenant-mail.js';

const WHAT = 'La posta in uscita dell’organizzazione';
const FIELDS = new Set(['host', 'port', 'security', 'username', 'password', 'from', 'replyTo']);
/** Una prova alla volta per organizzazione in questa copia del server. */
const testing = new Set<string>();

/** Corpo letto a mano: nessuno schema che possa riportare un valore (soprattutto la password) in un errore. */
function readBody(raw: unknown): MailInput {
  const bad = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', message, { field, reason: 'shape' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('body', 'Corpo non valido');
  const b = raw as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!FIELDS.has(k)) throw bad(k, `Campo non ammesso: ${k.slice(0, 40)}`);
  const str = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : null);
  const host = str('host');
  if (!host) throw bad('host', 'Server di posta obbligatorio');
  if (typeof b.port !== 'number' || !Number.isInteger(b.port)) throw bad('port', 'Porta: un numero intero');
  if (b.security !== 'starttls' && b.security !== 'tls') throw bad('security', 'Sicurezza: «starttls» o «tls»');
  if (b.username !== undefined && b.username !== null && typeof b.username !== 'string') throw bad('username', 'Nome utente non valido');
  if (b.password !== undefined && b.password !== null && typeof b.password !== 'string') throw bad('password', 'Password non valida');
  const from = str('from');
  if (!from) throw bad('from', 'Mittente obbligatorio');
  if (b.replyTo !== undefined && b.replyTo !== null && typeof b.replyTo !== 'string') throw bad('replyTo', 'Indirizzo per le risposte non valido');
  const username = str('username') || null;
  return {
    host: host.toLowerCase().replace(/\.$/, ''),
    port: b.port,
    security: b.security,
    username,
    // la password NON si ritaglia (gli spazi possono farne parte); assente o "" = tieni quella che c'è; null = nessuna
    ...(b.password === undefined || b.password === '' ? {} : { password: b.password as string | null }),
    from: from.toLowerCase(),
    replyTo: str('replyTo')?.toLowerCase() || null,
  };
}

export async function mailSettingsRoutes(app: FastifyInstance, deps: AppDeps, auth?: AuthService) {
  const perms = (admin: boolean, session: boolean, v: Awaited<ReturnType<typeof mailSettingsView>>) => ({
    canManage: admin && session && v.canStore,
    canRemove: admin && session && v.source === 'organization',
    canTest: admin && session && v.source === 'organization',
  });

  app.get('/mail-settings', async (req) =>
    deps.tx(req, async (db, p) => {
      const admin = await assertSettingsReader(db, p, WHAT);
      const v = await mailSettingsView(db, p.tenantId);
      return { ...v, permissions: perms(admin, !!req.authSession, v) };
    }),
  );

  app.put('/mail-settings', async (req) => {
    const input = readBody(req.body);
    return deps.tx(req, async (db, p) => {
      await assertSettingsManager(db, p, req, auth, WHAT);
      await setMailSettings(db, p, input);
      const v = await mailSettingsView(db, p.tenantId);
      return { ...v, permissions: perms(true, true, v) };
    });
  });

  app.delete('/mail-settings', async (req) =>
    deps.tx(req, async (db, p) => {
      await assertSettingsManager(db, p, req, auth, WHAT);
      const r = await removeMailSettings(db, p);
      const v = await mailSettingsView(db, p.tenantId);
      return { ...v, removed: r.removed, permissions: perms(true, true, v) };
    }),
  );

  app.post('/mail-settings/test', async (req) => {
    const b = req.body;
    if (b !== undefined && b !== null && (typeof b !== 'object' || Array.isArray(b) || Object.keys(b as object).length > 0)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corpo non valido: la prova va sempre al tuo indirizzo', { field: 'body', reason: 'shape' });
    }
    // 1) controlli e configurazione (transazione breve)
    const prep = await deps.tx(req, async (db, p) => {
      await assertSettingsManager(db, p, req, auth, WHAT);
      const route = await loadTenantMailRoute(db, p.tenantId);
      if (!route) throw conflict('MAIL_NOT_CONFIGURED', 'Prima salva la posta in uscita dell’organizzazione (con la password, se serve), poi provala', {});
      const [me] = (await db.execute(sql`select coalesce(a.email_normalized, lower(u.email)) as address from users u left join auth_accounts a on a.user_id = u.id where u.id = ${p.userId}`)).rows as { address: string | null }[];
      if (!isSafeAddress(me?.address)) throw conflict('MAIL_TEST_NO_ADDRESS', 'Il tuo account non ha un indirizzo e-mail valido a cui mandare la prova', {});
      await assertTestRate(db, p.tenantId);
      return { route, to: me!.address as string, tenantId: p.tenantId };
    });
    if (testing.has(prep.tenantId)) throw new AppError(429, 'RATE_LIMITED', 'C’è già una prova in corso per la tua organizzazione: aspetta il risultato', { max: 1 });
    testing.add(prep.tenantId);
    let result: Awaited<ReturnType<typeof sendTestMail>>;
    try {
      // 2) invio, fuori dalle transazioni
      result = await sendTestMail(prep.route, prep.to);
    } finally {
      testing.delete(prep.tenantId);
      prep.route.password = null;
    }
    // giro 35 (R34-5): il dettaglio (es. nome non risolto, indirizzo interno) solo nel log del server, mai nella risposta
    if (!result.ok) req.log.warn({ tenantId: prep.tenantId, mailTest: { code: result.detail.code } }, 'prova della posta dell’organizzazione non riuscita');
    // 3) esito (transazione breve)
    return deps.tx(req, async (db, p) => {
      await recordMailTest(db, p, result);
      const v = await mailSettingsView(db, p.tenantId);
      return { ok: result.ok, error: result.ok ? null : result.error, sentTo: prep.to, settings: { ...v, permissions: perms(true, true, v) } };
    });
  });
}
