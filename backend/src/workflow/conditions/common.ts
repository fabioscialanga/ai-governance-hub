/**
 * Condizioni comuni di MVP 2 (A.3). Valutano solo dati salvati sul server, mai dichiarazioni del client (SEC-17).
 * Solo import di tipo da gates.ts (nessun ciclo a tempo di esecuzione).
 */
import { and, eq, inArray } from 'drizzle-orm';
import { actionProofs, actions, notificationObligations } from '../../db/schema-mvp2.js';
import type { Evaluator, GateContext } from '../gates.js';
import { partiesOf, partyReasonOf } from '../../domain/policy.js';
import { now } from '../../util/clock.js';

const FIELD_LABELS: Record<string, string> = {
  art26_5Risk: 'risposta sul rischio nell’uso conforme (art. 26(5))',
  family: 'tipo di problema',
  incidentManagerId: 'responsabile dell’incidente',
  containedAt: 'data e ora del contenimento',
  severity: 'gravità',
  // MVP 2, tappa 2
  verifiabilityLevel: 'quanto possiamo verificare la soluzione',
  sentAt: 'data e ora dell’invio',
  sentChannel: 'canale dell’invio',
};

const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const ok = (detail: string | null = null) => ({ satisfied: true, detail, evidenceId: null });
const ko = (detail: string, summary?: string) => ({ satisfied: false, detail, evidenceId: null, summary });

/** Azioni dell'oggetto del percorso (registro unico), escluse quelle ritirate o superate. */
export async function subjectActions(ctx: GateContext) {
  if (!ctx.subjectType || !ctx.subject?.id) return [];
  return ctx.db
    .select()
    .from(actions)
    .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.originType, ctx.subjectType), eq(actions.originId, String(ctx.subject.id))));
}

const INACTIVE_ACTION = new Set(['withdrawn', 'not_pertinent']);
/** nomi delle comunicazioni in parole (le frasi delle condizioni arrivano a schermo) */
const REGIME_TEXT: Record<string, string> = {
  aia_art73: 'comunicazione all’autorità (AI Act art. 73)',
  aia_art26_5: 'informazione al fornitore e all’autorità (AI Act art. 26(5))',
  gdpr_art33: 'notifica al Garante privacy (GDPR art. 33)',
  gdpr_art34: 'comunicazione alle persone interessate (GDPR art. 34)',
};

export const COMMON_CONDITIONS: Record<string, Evaluator> = {
  async subject_fields_present(spec, ctx) {
    const fields = (spec.params?.fields as string[]) ?? [];
    const missing = fields.filter((f) => empty(ctx.subject?.[f]));
    return missing.length === 0 ? ok() : ko(`Mancano: ${missing.map((f) => FIELD_LABELS[f] ?? f).join(', ')}.`, `manca: ${spec.label.toLowerCase()}`);
  },

  async subject_field_in(spec, ctx) {
    const field = String(spec.params?.field ?? '');
    const values = (spec.params?.values as unknown[]) ?? [];
    const v = ctx.subject?.[field];
    return values.includes(v as never) ? ok() : ko(`Valore attuale: ${v ?? 'non indicato'}.`);
  },

  /** Tutte le azioni dell'oggetto dichiarate eseguite (o chiuse), ciascuna con almeno una prova allegata. */
  async actions_declared_done(_spec, ctx) {
    const list = (await subjectActions(ctx)).filter((a) => !INACTIVE_ACTION.has(a.status) && !(a.status === 'closed' && a.verificationOutcome === 'recurrent'));
    const relevant = list.filter((a) => a.status !== 'risk_accepted');
    if (relevant.length === 0) return ko('Nessuna azione registrata: crea le azioni correttive e preventive.', 'nessuna azione');
    const proofs = await ctx.db
      .select({ actionId: actionProofs.actionId })
      .from(actionProofs)
      .where(and(eq(actionProofs.tenantId, ctx.tenantId), inArray(actionProofs.actionId, relevant.map((a) => a.id))));
    const withProof = new Set(proofs.map((p) => p.actionId));
    const missing = relevant.filter((a) => !['declared_done', 'closed'].includes(a.status) || !withProof.has(a.id));
    if (missing.length === 0) return ok(`${relevant.length} azioni dichiarate eseguite con la prova`);
    const names = ctx.names;
    return ko(
      `Da completare: ${missing.map((a) => `${a.code} «${a.title}» (${names.get(a.ownerId) ?? 'responsabile'})`).join('; ')}.`,
      missing.length === 1 ? '1 azione da completare' : `${missing.length} azioni da completare`,
    );
  },

  /** Tutte le azioni chiuse con esito «ha funzionato», verificate da chi non le ha eseguite né gestito l'oggetto. */
  async actions_verified_effective(_spec, ctx) {
    const list = (await subjectActions(ctx)).filter(
      (a) => !INACTIVE_ACTION.has(a.status) && a.status !== 'risk_accepted' && !(a.status === 'closed' && a.verificationOutcome === 'recurrent'),
    );
    if (list.length === 0) return ko('Nessuna azione registrata.', 'nessuna azione');
    const excluded = new Set<string>();
    const mgr = ctx.subject?.incidentManagerId;
    if (typeof mgr === 'string') excluded.add(mgr);
    // MVP 2, tappa 2 (SoD-VEN-4): il rientro di un fornitore non lo verifica chi gestisce il rapporto
    const rel = ctx.subject?.relationshipOwnerId;
    if (typeof rel === 'string') excluded.add(rel);
    // giro 23 (T-229): chi verifica non è parte (responsabile dell'azione, gestore, chi gestisce il rapporto) né legato per origine
    const bad: typeof list = [];
    for (const a of list) {
      const done = a.status === 'closed' && a.verificationOutcome === 'effective' && !!a.verifiedBy;
      if (!done || (await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([a.ownerId, 'è responsabile dell’azione'], ...[...excluded].map((u) => [u, 'è parte'] as const)), a.verifiedBy!))) bad.push(a);
    }
    if (bad.length === 0) return ok(`${list.length} azioni verificate efficaci`);
    return ko(
      `Non ancora verificate efficaci: ${bad.map((a) => `${a.code} (${a.status === 'declared_done' ? 'dichiarata eseguita, da verificare' : a.status === 'open' ? 'da fare' : a.status})`).join('; ')}.`,
      bad.length === 1 ? '1 azione da verificare' : `${bad.length} azioni da verificare`,
    );
  },

  /** Ogni comunicazione inviata, esclusa con motivazione, oppure da inviare nei termini con un responsabile. */
  async notification_obligations_resolved(_spec, ctx) {
    if (!ctx.subjectType || !ctx.subject?.id) return ok();
    const rows = await ctx.db
      .select()
      .from(notificationObligations)
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.subjectType, ctx.subjectType), eq(notificationObligations.subjectId, String(ctx.subject.id))));
    const t = now().getTime();
    const open = rows.filter((o) => {
      if (['submitted', 'excluded_by_profile', 'not_in_force'].includes(o.status)) return false;
      if (o.status === 'not_required') return !o.approvedBy && !o.notRequiredRationale;
      if (o.status === 'due') return !o.ownerId || (o.deadlineAt !== null && o.deadlineAt.getTime() < t);
      return true; // to_assess
    });
    if (open.length === 0) return ok(`${rows.length} comunicazioni verificate`);
    return ko(`Da sistemare: ${open.map((o) => `${REGIME_TEXT[o.regime] ?? o.regime} (${o.status === 'to_assess' ? 'da valutare' : !o.ownerId ? 'manca chi la invia' : 'termine superato'})`).join('; ')}. Le valutano Compliance o il CAIO.`, `${open.length} comunicazioni da sistemare`);
  },

  async notification_obligations_closed(_spec, ctx) {
    if (!ctx.subjectType || !ctx.subject?.id) return ok();
    const rows = await ctx.db
      .select()
      .from(notificationObligations)
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.subjectType, ctx.subjectType), eq(notificationObligations.subjectId, String(ctx.subject.id))));
    const open = rows.filter((o) => o.status === 'to_assess' || o.status === 'due');
    return open.length === 0 ? ok() : ko(`Ancora aperte: ${open.map((o) => REGIME_TEXT[o.regime] ?? o.regime).join('; ')}. Vanno inviate o escluse con motivazione da Compliance o dal CAIO.`, `${open.length} comunicazioni aperte`);
  },
};
