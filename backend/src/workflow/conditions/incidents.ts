/**
 * Condizioni degli incidenti (`01` §3.3). Leggono i dati salvati: testi dell'analisi, misure, eventi di registro.
 * Correzione del difetto dimostrativo: l'analisi delle cause non si soddisfa con due caselle sì/no, ma con i testi.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { auditEvents } from '../../db/schema.js';
import { incidentContainments, incidentRcas, notificationObligations } from '../../db/schema-mvp2.js';
import type { Evaluator, GateContext } from '../gates.js';
import { partiesOf, partyReasonOf } from '../../domain/policy.js';
import { incidentPolicyVersion, LEVEL_LABELS, LEVELS, type Level, type Severity } from '../../incidents/policy.js';
import { now, HOUR, itTime } from '../../util/clock.js';
import { subjectActions } from './common.js';

const ok = (detail: string | null = null) => ({ satisfied: true, detail, evidenceId: null });
const ko = (detail: string, summary?: string) => ({ satisfied: false, detail, evidenceId: null, summary });
const rank = (l: string) => LEVELS.indexOf(l as Level);

async function containments(ctx: GateContext) {
  if (!ctx.subject?.id) return [];
  return ctx.db
    .select()
    .from(incidentContainments)
    .where(and(eq(incidentContainments.tenantId, ctx.tenantId), eq(incidentContainments.incidentId, String(ctx.subject.id))));
}
async function rcaOf(ctx: GateContext) {
  if (!ctx.subject?.id) return null;
  const [r] = await ctx.db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, ctx.tenantId), eq(incidentRcas.incidentId, String(ctx.subject.id))));
  return r ?? null;
}
async function policyOf(ctx: GateContext) {
  return incidentPolicyVersion(ctx.db, ctx.tenantId, Number(ctx.subject?.policyVersion ?? 0));
}

export const INCIDENT_CONDITIONS: Record<string, Evaluator> = {
  async incident_severity_assigned(_spec, ctx) {
    const s = ctx.subject ?? {};
    const missing = ['harmLevel', 'extent', 'reversibility'].filter((f) => s[f] === null || s[f] === undefined);
    if (missing.length || !s.severity) return ko('Rispondi alle tre domande: danno, persone coinvolte, rimediabilità.', 'gravità non calcolata');
    return ok(`Gravità ${String(s.severity).toUpperCase()}`);
  },

  async incident_legal_questions_answered(_spec, ctx) {
    const s = ctx.subject ?? {};
    const missing: string[] = [];
    if (!s.seriousIncidentCandidate) missing.push('«possibile incidente grave AI Act?»');
    if (!s.personalDataBreach) missing.push('«violazione di dati personali?»');
    if (s.personalDataBreach === 'yes' && !s.breachHighRisk) missing.push('«rischio elevato per le persone?»');
    return missing.length ? ko(`Mancano le risposte a ${missing.join(', ')}.`) : ok();
  },

  async incident_classifier_not_system_owner(_spec, ctx) {
    const c = ctx.subject?.classifierId;
    if (!c) return ko('La classificazione non è ancora stata fatta.');
    if (ctx.system?.ownerId && (await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([ctx.system.ownerId, 'è responsabile del sistema']), String(c)))) return ko('Ha classificato il responsabile del sistema: deve farlo un’altra persona.');
    return ok();
  },

  /** Art. 26(5): uso sospeso (C4 non revocata) e informazione al fornitore registrata. */
  async incident_art26_5_respected(_spec, ctx) {
    const list = await containments(ctx);
    const suspended = list.some((c) => c.level === 'c4' && !c.liftedAt);
    const [ob] = ctx.subject?.id
      ? await ctx.db
          .select()
          .from(notificationObligations)
          .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.subjectType, 'incident'), eq(notificationObligations.subjectId, String(ctx.subject.id)), eq(notificationObligations.regime, 'aia_art26_5')))
      : [];
    const missing: string[] = [];
    if (!suspended) missing.push('sospendere l’uso (misura «Uso sospeso»)');
    if (ob?.status !== 'submitted') missing.push('registrare l’informazione al fornitore e all’autorità');
    return missing.length ? ko(`Manca: ${missing.join(' e ')}.`) : ok();
  },

  async incident_containment_min_level(_spec, ctx) {
    const sev = ctx.subject?.severity as Severity | null;
    if (!sev) return ko('Gravità non ancora calcolata.');
    const p = await policyOf(ctx);
    const min = p.minContainmentLevel[sev];
    if (min === 'none') return ok('Per questa gravità non serve una misura minima');
    const active = (await containments(ctx)).filter((c) => !c.liftedAt);
    const best = active.reduce((m, c) => Math.max(m, rank(c.level)), -1);
    return best >= rank(min)
      ? ok(`Misura in vigore: ${LEVEL_LABELS[LEVELS[best]]}`)
      : ko(`Per un ${sev.toUpperCase()} serve almeno «${LEVEL_LABELS[min]}».`, 'misura sotto il minimo');
  },

  async incident_containment_confirmed(_spec, ctx) {
    const sev = ctx.subject?.severity as Severity | null;
    if (sev) {
      const p = await policyOf(ctx);
      if (!p.containmentSecondPerson[sev]) return { ...ok('Non richiesta dalla politica per questa gravità'), notRequired: true };
    }
    const active = (await containments(ctx)).filter((c) => !c.liftedAt && c.level !== 'none');
    if (active.length === 0) return ko('Nessuna misura in vigore da confermare.');
    const top = active.sort((a, b) => rank(b.level) - rank(a.level))[0];
    return top.confirmedBy && top.confirmedBy !== top.decidedBy
      ? ok(`Confermata da ${ctx.names.get(top.confirmedBy) ?? 'una seconda persona'}`)
      : ko(`La misura «${LEVEL_LABELS[top.level as Level]}» va confermata da una persona diversa da chi l’ha disposta.`, 'conferma mancante');
  },

  async incident_containment_ratified(_spec, ctx) {
    const pending = (await containments(ctx)).filter((c) => c.urgent && !c.ratifiedBy && !c.liftedAt);
    if (pending.length === 0) return ok();
    const t = now().getTime();
    const late = pending.filter((c) => c.appliedAt.getTime() + 24 * HOUR < t);
    if (late.length) return ko('Una misura disposta in urgenza non è stata ratificata dal CAIO entro 24 ore.', 'ratifica scaduta');
    const by = new Date(Math.min(...pending.map((c) => c.appliedAt.getTime() + 24 * HOUR)));
    return ok(`Da ratificare dal CAIO entro ${itTime(by)}`);
  },

  /** Il livello decisionale richiesto dalla gravità è stato informato (eventi di registro). */
  async incident_escalation_done(_spec, ctx) {
    const sev = ctx.subject?.severity as Severity | null;
    if (!sev || !ctx.subject?.id) return ko('Gravità non ancora calcolata.');
    const needed = sev === 's1' ? ['incident.escalated', 'incident.board_information'] : sev === 's2' ? ['incident.escalated'] : ['incident.triaged'];
    const rows = await ctx.db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(and(eq(auditEvents.tenantId, ctx.tenantId), eq(auditEvents.entityId, String(ctx.subject.id)), inArray(auditEvents.action, needed)));
    const done = new Set(rows.map((r) => r.action));
    const missing = needed.filter((n) => !done.has(n));
    const LABEL: Record<string, string> = { 'incident.escalated': 'il CAIO', 'incident.board_information': 'il board', 'incident.triaged': 'il responsabile del sistema' };
    return missing.length ? ko(`Da informare: ${missing.map((m) => LABEL[m]).join(' e ')}.`) : ok(`Informati: ${needed.map((m) => LABEL[m]).join(' e ')}`);
  },

  async rca_part_written(spec, ctx) {
    const part = spec.params?.part === 'detection' ? 'detection' : 'cause';
    const min = Number(spec.params?.minChars ?? 80);
    const r = await rcaOf(ctx);
    if (part === 'cause') {
      const len = (r?.causeText ?? '').trim().length;
      const actionable = (r?.rootCauses ?? []).filter((c) => c.canAct).length;
      const miss: string[] = [];
      if (len < min) miss.push(len === 0 ? 'il testo «perché è successo» è vuoto' : `il testo «perché è successo» è troppo breve (${len} caratteri su almeno ${min})`);
      if (actionable === 0) miss.push('serve almeno una causa su cui possiamo agire');
      return miss.length ? ko(`Manca la prima parte: ${miss.join('; ')}.`, 'perché è successo') : ok();
    }
    const len = (r?.detectionText ?? '').trim().length;
    const gaps = (r?.detectionGaps ?? []).length;
    const miss: string[] = [];
    if (len < min) miss.push(len === 0 ? 'il testo «perché non ce ne siamo accorti prima» è vuoto' : `il testo «perché non ce ne siamo accorti prima» è troppo breve (${len} caratteri su almeno ${min})`);
    if (gaps === 0) miss.push('serve almeno una lacuna nei controlli');
    return miss.length ? ko(`Manca la seconda parte: ${miss.join('; ')}.`, 'perché non ce ne siamo accorti') : ok();
  },

  async rca_late_containment_explained(_spec, ctx) {
    const r = await rcaOf(ctx);
    return (r?.lateContainmentCause ?? '').trim().length >= 10 ? ok() : ko('Spiega perché il contenimento è arrivato oltre il termine.');
  },

  async rca_submitted(_spec, ctx) {
    const r = await rcaOf(ctx);
    if (r && (r.status === 'submitted' || r.status === 'validated')) return ok(`Versione ${r.version} inviata`);
    const author = r ? ctx.names.get(r.authorId) : null;
    return ko(
      r?.status === 'returned' ? `Analisi rimandata all’autore${author ? ` (${author})` : ''}: va corretta e inviata di nuovo.` : `Analisi non ancora inviata per la validazione${author ? ` da ${author}` : ''}.`,
      'analisi non inviata',
    );
  },

  /** Per ogni causa (su cui possiamo agire) o lacuna, almeno un'azione del tipo indicato. */
  async rca_items_covered_by_actions(spec, ctx) {
    const part = spec.params?.part === 'detection' ? 'detection' : 'cause';
    const kinds = (spec.params?.kinds as string[]) ?? [];
    const r = await rcaOf(ctx);
    const items = part === 'cause' ? (r?.rootCauses ?? []).filter((c) => c.canAct) : r?.detectionGaps ?? [];
    if (items.length === 0) return ko('L’analisi validata non ha voci da coprire.');
    const acts = (await subjectActions(ctx)).filter((a) => a.status !== 'withdrawn');
    const covered = (id: string) =>
      acts.some((a) => a.addressesRef === id && kinds.includes(a.kind)) ||
      (spec.params?.acceptRiskBy ? acts.some((a) => a.addressesRef === id && a.status === 'risk_accepted') : false);
    const missing = items.filter((i) => !covered(i.id));
    if (missing.length === 0) return ok(`${items.length} ${part === 'cause' ? 'cause' : 'lacune'} coperte`);
    return ko(
      `${part === 'cause' ? 'Cause' : 'Lacune'} senza azione: ${missing.map((m) => `«${m.text.slice(0, 80)}»`).join('; ')}.`,
      `${missing.length} ${part === 'cause' ? 'cause' : 'lacune'} senza azione`,
    );
  },

  async incident_containment_resolved(_spec, ctx) {
    const open = (await containments(ctx)).filter((c) => c.level !== 'none' && (!c.liftedAt || !c.liftMode));
    return open.length === 0
      ? ok()
      : ko(`Misure ancora in vigore senza decisione: ${open.map((c) => LEVEL_LABELS[c.level as Level]).join(', ')}. Revocale o rendile permanenti.`, 'misure da revocare');
  },
};
