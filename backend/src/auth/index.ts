import type { AppConfig } from '../config.js';
import { isDemoAuthEnabled } from '../config.js';
import type { Db } from '../db/client.js';
import { DemoHeaderAuthProvider } from './demo-provider.js';
import type { AuthProvider, Principal } from './types.js';

/**
 * UNICO punto in cui si sceglie il meccanismo di autenticazione.
 * Per l'SSO (MVP 2): implementare `AuthProvider` (validazione token OIDC → utente → tenant sul server)
 * e restituirlo qui. Il resto del codice usa solo `request.principal`.
 */
export function createAuthProvider(cfg: AppConfig, db: Db): AuthProvider {
  if (isDemoAuthEnabled(cfg)) return new DemoHeaderAuthProvider(db);
  // Nessun provider configurato: ogni richiesta autenticata risponde 401 (fail closed).
  return { method: 'sso', authenticate: async (): Promise<Principal | null> => null };
}

export type { Principal, AuthProvider } from './types.js';
