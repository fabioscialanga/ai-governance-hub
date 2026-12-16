import { eq, and } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { users, tenants } from '../db/schema.js';
import { UUID_RE } from '../http/validation.js';
import type { AuthProvider, Principal, Role } from './types.js';

/**
 * Autenticazione provvisoria tramite header `X-Demo-User: <userId>` (solo sviluppo).
 * Valori multipli, vuoti, non UUID, sconosciuti o di utenti disattivati → nessuna identità (401).
 */
export class DemoHeaderAuthProvider implements AuthProvider {
  readonly method = 'demo' as const;
  constructor(private readonly db: Db) {}

  async authenticate(request: FastifyRequest): Promise<Principal | null> {
    const raw = request.headers['x-demo-user'];
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!UUID_RE.test(value)) return null;
    const rows = await this.db
      .select({
        userId: users.id,
        name: users.name,
        role: users.role,
        tenantId: users.tenantId,
        tenantName: tenants.name,
      })
      .from(users)
      .innerJoin(tenants, eq(tenants.id, users.tenantId))
      .where(and(eq(users.id, value.toLowerCase()), eq(users.active, true)))
      .limit(1);
    const u = rows[0];
    if (!u) return null;
    // Nota (giro 19): `auth_accounts.disabled_at` NON si controlla qui di proposito. In modalità dimostrativa chiunque è
    // chiunque per definizione, e nel seed Giulia Moretti è sia l'account di accesso «disattivato» sia la persona demo
    // del Wizard. La difesa vera è che la modalità dimostrativa sia spenta fuori dallo sviluppo (T-160).
    return { ...u, role: u.role as Role, authMethod: 'demo' };
  }
}
