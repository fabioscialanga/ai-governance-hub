import { forbidden } from '../errors.js';
import type { Principal, Role } from './types.js';

/**
 * Matrice ruolo × azione, centralizzata e default-deny (SEC-14).
 * Le decisioni sui task non sono qui: le può prendere solo l'assegnatario (con segregazione).
 */
export const PERMISSIONS = {
  'system.create': ['caio', 'system_owner', 'compliance'],
  'system.update': ['caio', 'system_owner', 'compliance'], // system_owner: solo sui propri sistemi
  'evidence.upload': ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr'],
  'evidence.review': ['caio', 'compliance', 'security'],
  'proposal.resolve': ['caio', 'system_owner', 'compliance'],
  'module.manage': ['caio'],
  'audit.read_tenant': ['caio', 'auditor'],
  'application.create': ['caio', 'system_owner', 'compliance'],
  /** aprire una sessione del Wizard (W4 da decidere: per ora come la creazione di un impiego) */
  'wizard.use': ['caio', 'system_owner', 'compliance'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(p: Principal, perm: Permission): boolean {
  return (PERMISSIONS[perm] as readonly Role[]).includes(p.role);
}

export function requirePermission(p: Principal, perm: Permission): void {
  if (!can(p, perm)) throw forbidden();
}
