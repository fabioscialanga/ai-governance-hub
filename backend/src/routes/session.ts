import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import { tenants, users } from '../db/schema.js';
import { AppError, forbidden, unauthenticated } from '../errors.js';
import { recordEvent } from '../audit/audit.js';
import { activeModules } from '../domain/modules.js';
import { tenantModeOf } from '../workflow/engine.js';
import { isStrictAccess } from '../domain/strict-access.js';

export async function sessionRoutes(app: FastifyInstance, deps: AppDeps, opts: { demoUsers: boolean }) {
  app.get('/me', async (req) => {
    const p = req.principal;
    if (!p) throw unauthenticated();
    const modules = await deps.tx(req, (db) => activeModules(db, p.tenantId));
    const governanceMode = await deps.tx(req, (db) => tenantModeOf(db, p.tenantId));
    // giro 29: «Governo rigoroso degli accessi» (proposte e conferme in due persone sugli accessi), spento in partenza
    const strictAccessGovernance = await deps.tx(req, (db) => isStrictAccess(db, p.tenantId));
    // giro 24 (T-231): indirizzo confermato dalla persona (null con l'accesso dimostrativo, che non ha un account)
    const emailConfirmed = req.authSession
      ? await deps.tx(req, async (db) => !!((await db.execute(sql`select email_confirmed_at from auth_accounts where user_id = ${p.userId}`)).rows[0] as { email_confirmed_at: Date | null } | undefined)?.email_confirmed_at)
      : null;
    return {
      id: p.userId,
      name: p.name,
      role: p.role,
      tenantId: p.tenantId,
      tenantName: p.tenantName,
      authMethod: p.authMethod,
      activeModules: [...modules].sort(),
      // MVP 2 (0.7.0)
      governanceMode,
      emailConfirmed,
      strictAccessGovernance,
    };
  });

  /**
   * giro 24 (T-231): la persona conferma che l'indirizzo e-mail del suo account è il suo. Prima della conferma un
   * collegamento d'invito o di reimpostazione spedito per e-mail conta come origine verso chi ha scelto l'indirizzo.
   * Solo con un accesso vero (e-mail e password); idempotente.
   */
  app.post('/me/email/confirm', async (req) => {
    const p = req.principal;
    if (!p) throw unauthenticated();
    if (!req.authSession) throw forbidden('L’indirizzo e-mail si conferma con un accesso con e-mail e password');
    return deps.tx(req, async (db) => {
      // giro 25 (punto 4): conta solo se la password viene da un collegamento spedito a quell'indirizzo o da quello nuovo
      // dopo l'azzeramento; una sessione nata da un collegamento tornato a un'altra persona non conferma nulla
      const [acc] = (await db.execute(sql`select credentials_source, email_confirmed_at from auth_accounts where user_id = ${p.userId}`)).rows as { credentials_source: string | null; email_confirmed_at: Date | null }[];
      // giro 26 (T-233): conferma solo una sessione nata da credenziali che nessun altro conosce (collegamento di consegna
      // o e-mail a un indirizzo già confermato). Un collegamento arrivato a un indirizzo scelto da un altro non basta
      if (!acc?.email_confirmed_at && acc?.credentials_source !== 'email_confirmed' && acc?.credentials_source !== 'handover') {
        throw new AppError(409, 'EMAIL_NOT_CONFIRMABLE', 'Non puoi confermare l’indirizzo da questo accesso: la tua password viene da un collegamento che è passato da un’altra persona, o è arrivato a un indirizzo scelto da un’altra persona. L’indirizzo si conferma dopo un collegamento consegnato di persona da chi conferma una tua nomina', { credentialsSource: acc?.credentials_source ?? null });
      }
      const r = (await db.execute(sql`update auth_accounts set email_confirmed_at = now(), updated_at = now() where user_id = ${p.userId} and email_confirmed_at is null returning email_normalized`)).rows as { email_normalized: string }[];
      if (r.length) {
        await recordEvent(db, p, p.tenantId, { action: 'auth.email_confirmed', entityType: 'user', entityId: p.userId, summary: `${p.name} ha confermato che l’indirizzo e-mail dell’account è il suo` });
      }
      return { emailConfirmed: true, alreadyConfirmed: r.length === 0 };
    });
  });

  // Solo in sviluppo: elenco degli utenti demo per il selettore in UI. Altrove la rotta non esiste (404).
  if (opts.demoUsers) {
    app.get('/demo-users', async () => {
      const rows = await deps.db
        .select({
          id: users.id,
          name: users.name,
          role: users.role,
          jobTitle: users.jobTitle,
          tenantId: users.tenantId,
          tenantName: tenants.name,
        })
        .from(users)
        .innerJoin(tenants, eq(tenants.id, users.tenantId))
        .where(eq(users.active, true))
        .orderBy(asc(tenants.name), asc(users.role), asc(users.name));
      return rows;
    });
  }
}
