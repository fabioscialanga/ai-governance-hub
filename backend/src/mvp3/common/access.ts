/**
 * Accesso alle funzioni di MVP 3: matrice ruolo × azione (default-deny, SEC-14), presidio attivo (CC-1), qualificatori
 * degli utenti (DPO). La matrice è separata da `auth/permissions.ts` (file di MVP 1) per non toccare file condivisi.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal, Role } from '../../auth/types.js';
import { AppError, conflict, forbidden } from '../../errors.js';
import { activeModules, moduleLabel } from '../../domain/modules.js';
import { userQualifiers } from '../schema.js';

export const MVP3_PERMISSIONS = {
  /** soglia di numerosità: solo verso l'alto */
  'settings.k_min.raise': ['caio'],
  /** designare il DPO e gli altri qualificatori */
  'qualifier.manage': ['caio'],
  'qualifier.read': ['caio', 'compliance', 'hr', 'auditor'],
  /** scheda di rilevazione: redazione (la firma ha regole proprie: HR e DPO) */
  'collection.edit': ['hr', 'compliance', 'caio'],
  'collection.read': ['caio', 'compliance', 'hr', 'auditor', 'security', 'system_owner', 'procurement', 'board'],
  'collection.suspend': ['hr', 'compliance', 'caio'],
  /** importazione da file, per tipo (vedi imports.ts) */
  'import.person_data': ['hr'],
  /** persone e competenze */
  'people.overview': ['caio', 'system_owner', 'compliance', 'security', 'auditor', 'hr', 'board'],
  'people.population.read': ['hr', 'system_owner', 'auditor'],
  'people.population.write': ['hr'],
  'people.role_profile.write': ['hr'],
  'people.role_profile.read': ['hr', 'caio', 'compliance', 'system_owner', 'auditor', 'security'],
  'people.assessment.record': ['hr', 'compliance', 'security', 'system_owner'],
  'people.qualification.review': ['hr'],
  'people.participation.record': ['hr'],
  'people.policy.propose': ['hr'],
  'people.policy.read': ['hr', 'caio', 'compliance', 'auditor', 'board', 'system_owner', 'security'],
  'people.literacy.write': ['hr'],
  'people.literacy.read': ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board'],
  'indicators.read': ['caio', 'compliance', 'auditor', 'board', 'hr'],
} as const satisfies Record<string, readonly Role[]>;

export type Mvp3Permission = keyof typeof MVP3_PERMISSIONS;

export function canMvp3(p: Principal, perm: Mvp3Permission): boolean {
  return (MVP3_PERMISSIONS[perm] as readonly Role[]).includes(p.role);
}

export function requireMvp3(p: Principal, perm: Mvp3Permission): void {
  if (!canMvp3(p, perm)) throw forbidden();
}

/** Presidio non attivo → 409 `MODULE_INACTIVE` (stesso codice di MVP 1; il progetto MVP 3 lo chiama MODULE_NOT_ACTIVE). */
export async function requireModule(db: Executor, tenantId: string, module: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has(module)) {
    throw conflict('MODULE_INACTIVE', `Il presidio "${moduleLabel(module)}" non è attivo per questa organizzazione`, { module });
  }
}

export type Qualifier = 'is_dpo' | 'is_ip_officer' | 'is_legal_counsel';

export async function hasQualifier(db: Executor, tenantId: string, userId: string, q: Qualifier): Promise<boolean> {
  const rows = await db
    .select({ id: userQualifiers.id })
    .from(userQualifiers)
    .where(
      and(
        eq(userQualifiers.tenantId, tenantId),
        eq(userQualifiers.userId, userId),
        eq(userQualifiers.qualifier, q),
        eq(userQualifiers.status, 'active'),
        isNull(userQualifiers.revokedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export const segregationError = (message: string, details: Record<string, unknown> = {}) =>
  new AppError(403, 'SEGREGATION_OF_DUTIES', message, details);
