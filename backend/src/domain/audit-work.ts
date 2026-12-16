/**
 * T-199 (audit-0.7.0): il lavoro affidato all'auditor (verifica anticipata) non lo tocca la parte verificata.
 * Modificano un'azione con `dutyKind = 'early_verification'` (titolo, descrizione, responsabile, verificatore,
 * scadenza tramite rinvio o riesame, riformulazione) solo l'auditor che la conduce, oppure chi governa: un CAIO attivo
 * che non sia parte verificata dell'impiego, altrimenti un membro del vertice nelle stesse condizioni (SoD-AUD-10).
 * La regola passa dal punto unico (`decide`). La classificazione è la colonna tipizzata `duty_kind`, mai il titolo.
 */
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { AppError } from '../errors.js';

type AuditWork = { id: string; code: string; ownerId: string; systemId: string | null };

export async function assertAuditWorkEditable(db: Executor, tenantId: string, actor: Pick<Principal, 'userId' | 'role' | 'name'>, a: AuditWork) {
  const { decide } = await import('./policy.js');
  const { loadWorld } = await import('../assurance/model.js');
  const w = await loadWorld(db, tenantId);
  const d = decide(w, actor, 'audit_work.edit', { action: a });
  if (!d.allowed) throw new AppError(d.status ?? 403, d.code ?? 'SEGREGATION_OF_DUTIES', d.reason, { ...d.details, rule: d.rule });
}

/**
 * Chi decide su un lavoro di verifica quando non è l'auditor che lo conduce (rinvio, riesame): le persone che governano
 * (CAIO non parte verificata, altrimenti il vertice), escluso l'auditor stesso. Ordinate per nome, come `pickOther`.
 */
export async function auditWorkDeciders(db: Executor, tenantId: string, a: AuditWork): Promise<string[]> {
  const { governing } = await import('./policy.js');
  const { loadWorld, verifiedPartiesOf } = await import('../assurance/model.js');
  const w = await loadWorld(db, tenantId);
  const parties = a.systemId ? verifiedPartiesOf(w, a.systemId) : new Set<string>();
  return governing(w.users, (u) => !parties.has(u.id) && u.id !== a.ownerId)
    .slice()
    .sort((x, y) => x.name.localeCompare(y.name))
    .map((u) => u.id);
}
