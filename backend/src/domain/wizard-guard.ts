/**
 * Esame del Wizard come unica via (T-93, SEC-W18). Finché per un impiego c'è un esame del Wizard aperto
 * (sessione inviata o in esame), categoria, ruolo e fatti dell'impiego si fissano SOLO con quell'esame, che
 * richiede la lettura del racconto da parte di chi conferma. Le altre vie (PATCH della scheda, conferma di una
 * dichiarazione dalla sua attività, effetti di un workflow come l'approvazione dell'onboarding) rispondono
 * 409 `WIZARD_REVIEW_OPEN`.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks, wizardReviews, wizardSessions } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError } from '../errors.js';

export async function openWizardReview(db: Executor, tenantId: string, systemId: string) {
  const [r] = await db
    .select({ id: wizardReviews.id, sessionId: wizardReviews.sessionId, taskId: wizardReviews.taskId })
    .from(wizardReviews)
    .where(and(eq(wizardReviews.tenantId, tenantId), eq(wizardReviews.systemId, systemId), eq(wizardReviews.outcome, 'pending')));
  return r ?? null;
}

export async function assertNoOpenWizardReview(db: Executor, tenantId: string, systemId: string, what: string): Promise<void> {
  const r = await openWizardReview(db, tenantId, systemId);
  if (r) {
    throw new AppError(
      409,
      'WIZARD_REVIEW_OPEN',
      `L’impiego ha un esame del Wizard aperto: ${what} si decide con l’esame (dopo la lettura del racconto), oppure dopo averlo chiuso`,
      { sessionId: r.sessionId, taskId: r.taskId },
    );
  }
}

/**
 * T-100: un impiego che esce dallo stato attivo (sospeso, ritirato) non lascia un esame del Wizard aperto su di sé.
 * Gli esami aperti sono annullati in modo esplicito (esito `cancelled`), con l'attività d'esame annullata, la
 * sessione chiusa e un evento nel registro.
 */
export async function cancelOpenWizardReviews(
  db: Executor,
  actor: Principal | null,
  tenantId: string,
  systemId: string,
  reason: string,
): Promise<number> {
  const open = await db
    .select()
    .from(wizardReviews)
    .where(and(eq(wizardReviews.tenantId, tenantId), eq(wizardReviews.systemId, systemId), eq(wizardReviews.outcome, 'pending')));
  for (const r of open) {
    await db
      .update(wizardReviews)
      .set({ outcome: 'cancelled', decidedBy: actor?.userId ?? null, decidedAt: new Date(), decisionRationale: reason })
      .where(and(eq(wizardReviews.tenantId, tenantId), eq(wizardReviews.id, r.id)));
    if (r.taskId) {
      await db
        .update(tasks)
        .set({ status: 'cancelled', outcome: 'wizard_review_cancelled', completedAt: new Date() })
        .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, r.taskId), eq(tasks.status, 'open')));
    }
    await db
      .update(wizardSessions)
      .set({ status: 'chiusa', closedKind: 'review_cancelled', closedBy: actor?.userId ?? null, closedAt: new Date(), closedReason: reason, updatedAt: new Date() })
      .where(and(eq(wizardSessions.tenantId, tenantId), eq(wizardSessions.id, r.sessionId), inArray(wizardSessions.status, ['inviata', 'in_esame', 'fermata'])));
    await recordEvent(db, actor, tenantId, {
      action: 'wizard.review_cancelled',
      entityType: 'wizard_session',
      entityId: r.sessionId,
      systemId,
      summary: `Esame del Wizard annullato: ${reason}`,
      before: { outcome: 'pending' },
      after: { outcome: 'cancelled', reviewId: r.id },
    });
  }
  return open.length;
}

const CATEGORY_RANK: Record<string, number> = {
  out_of_scope: 0,
  minimal: 1,
  transparency_only: 2,
  annex_iii_not_high_risk: 3,
  high_risk: 4,
  prohibited: 5,
};

/**
 * T-101, SEC-W25 (scelta di progetto, rivedibile dal proprietario del prodotto): se la classificazione o i fatti
 * dell'impiego vengono da un esame del Wizard confermato, ABBASSARLI o RINVIARE obblighi richiede un nuovo esame
 * (sessione di aggiornamento sullo stesso impiego, con la lettura del racconto). Alzarli resta possibile per la via
 * ordinaria. `reduces`: la modifica toglie o rinvia obblighi; `categoryFrom/To`: la categoria richiesta.
 */
export async function assertNoLoweringAfterWizardExam(
  db: Executor,
  tenantId: string,
  systemId: string,
  change: { reduces: boolean; categoryFrom?: unknown; categoryTo?: unknown },
): Promise<void> {
  const lowered =
    change.categoryTo !== undefined &&
    (CATEGORY_RANK[String(change.categoryTo)] ?? -1) < (CATEGORY_RANK[String(change.categoryFrom)] ?? -1);
  if (!change.reduces && !lowered) return;
  const [r] = await db
    .select({ id: wizardReviews.id, sessionId: wizardReviews.sessionId })
    .from(wizardReviews)
    .where(and(eq(wizardReviews.tenantId, tenantId), eq(wizardReviews.systemId, systemId), inArray(wizardReviews.outcome, ['confirmed', 'confirmed_with_correction'])))
    .limit(1);
  if (!r) return;
  throw new AppError(
    409,
    'WIZARD_REEXAM_REQUIRED',
    'La classificazione e i fatti di questo impiego vengono da un esame del Wizard: per abbassarli o rinviare obblighi serve un nuovo esame (aggiorna l’impiego con il Wizard, Compliance rilegge il racconto). Alzarli resta possibile.',
    { reviewId: r.id, sessionId: r.sessionId, systemId },
  );
}
