import type { FastifyRequest } from 'fastify';

export type Role = 'caio' | 'system_owner' | 'compliance' | 'security' | 'procurement' | 'auditor' | 'hr' | 'board' | 'access_admin';

/** Identità autenticata. Il tenant deriva SEMPRE da qui, mai dal client. */
export type Principal = {
  userId: string;
  name: string;
  role: Role;
  tenantId: string;
  tenantName: string;
  authMethod: 'demo' | 'sso' | 'password';
};

/**
 * Punto unico di sostituzione dell'autenticazione: per passare a SSO basta fornire
 * un'altra implementazione di questa interfaccia in `auth/index.ts`.
 */
export interface AuthProvider {
  readonly method: Principal['authMethod'];
  authenticate(request: FastifyRequest): Promise<Principal | null>;
}
