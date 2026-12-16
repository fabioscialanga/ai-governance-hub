/**
 * Verifiche indipendenti: job idempotenti (V.13 punto 5), dentro il giro delle scadenze (jobs/deadlines.ts, H).
 * - escalation al CAIO dei rilievi senza decisione oltre il termine (una volta per rilievo e per termine);
 * - accettazione del rischio scaduta: il rilievo torna «da decidere», con una nuova attività al responsabile.
 */
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { actions } from '../db/schema-mvp2.js';
import { auditFindings } from '../db/schema-assurance.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { romeDay } from '../util/clock.js';
import type { Fire } from '../jobs/deadlines.js';
import { activeUsers, deciderFor, engagementOf, loadWorld, overdueDecision, sysName } from './model.js';
import { businessDaysFrom, fmtDay, GRADE_LABEL, lower } from './rules.js';
import { makeTask } from './service.js';

export async function runAssuranceDeadlines(tx: Tx, tenantId: string, at: Date, fire: Fire): Promise<number> {
  const ctx = { db: tx, tenantId, actor: null };
  const w = await loadWorld(tx, tenantId);
  const today = romeDay(at);
  w.today = today;
  let n = 0;
  const caio = activeUsers(w).filter((u) => u.role === 'caio').map((u) => u.id);

  for (const f of w.findings) {
    if (!overdueDecision(w, f)) continue;
    const a = w.actionById.get(f.id)!;
    const e = engagementOf(w, f);
    const done = await fire(`audit_finding:${f.id}:decision_overdue:${f.decisionDueDate}`, 'audit_finding_overdue', 'action', f.id, async () => {
      await tx.update(auditFindings).set({ escalatedAt: at }).where(and(eq(auditFindings.tenantId, tenantId), eq(auditFindings.id, f.id)));
      if (caio.length) {
        await enqueueNotification(tx, tenantId, { userIds: caio, event: 'audit.finding_overdue', title: `Rilievo «${a.title}» senza decisione oltre il termine (${sysName(w, e.systemId)})`, urgent: true, link: { kind: 'action', id: a.id } });
      }
      await recordEvent(tx, null, tenantId, {
        action: 'finding.decision_overdue',
        entityType: 'action',
        entityId: a.id,
        systemId: e.systemId,
        summary: `${a.code}: nessuna decisione entro il ${fmtDay(f.decisionDueDate)}; il CAIO ne è informato`,
        after: { decisionDueDate: f.decisionDueDate },
      });
    });
    if (done) n += 1;
  }

  for (const f of w.findings) {
    const a = w.actionById.get(f.id);
    if (!a || f.decisionKind !== 'risk_acceptance' || a.status !== 'risk_accepted' || !f.decisionUntil || f.decisionUntil >= today) continue;
    const e = engagementOf(w, f);
    const done = await fire(`audit_finding:${f.id}:risk_expired:${f.decisionUntil}`, 'audit_risk_expired', 'action', f.id, async () => {
      const decider = deciderFor(w, e.systemId) ?? a.ownerId;
      const due = businessDaysFrom(today, 15);
      await tx.update(actions).set({ status: 'awaiting_decision', ownerId: decider, dueDate: due, updatedAt: at, rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, tenantId), eq(actions.id, a.id)));
      const t = await makeTask(ctx, {
        category: 'audit_finding_decision',
        title: `Decidere di nuovo sul rilievo: ${lower(f.title)}`,
        summaryTitle: 'Un rilievo aspetta la tua decisione',
        assigneeId: decider,
        dueDate: due,
        systemId: e.systemId,
        systemName: sysName(w, e.systemId),
        subjectType: 'audit_finding',
        subjectId: f.id,
        engagementId: e.id,
        allowedActions: [],
        consequence: 'Oltre il termine il rilievo compare in rosso e il CAIO ne è informato.',
        note: `L’accettazione del rischio è scaduta il ${fmtDay(f.decisionUntil)}.`,
        facts: [{ label: 'Grado', value: GRADE_LABEL[f.grade] }],
      });
      await tx
        .update(auditFindings)
        .set({ decisionKind: null, decisionBy: null, decisionAt: null, decisionRationale: null, decisionUntil: null, decisionDueDate: due, decisionTaskId: t.id, escalatedAt: null, updatedAt: at })
        .where(and(eq(auditFindings.tenantId, tenantId), eq(auditFindings.id, f.id)));
      await recordEvent(tx, null, tenantId, {
        action: 'finding.risk_acceptance_expired',
        entityType: 'action',
        entityId: a.id,
        systemId: e.systemId,
        summary: `${a.code}: accettazione del rischio scaduta il ${fmtDay(f.decisionUntil)}, il rilievo torna da decidere entro il ${fmtDay(due)}`,
        before: { status: 'risk_accepted' },
        after: { status: 'awaiting_decision', decisionDueDate: due },
      });
    });
    if (done) n += 1;
  }
  return n;
}
