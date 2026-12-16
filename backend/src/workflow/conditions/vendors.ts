/**
 * Condizioni del presidio Fornitori (`03-fornitori.md` §3.4). Valutano solo dati salvati sul server, mai dichiarazioni
 * del client (SEC-17). Solo import di tipo da gates.ts.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { NOT_READY } from '../../domain/account-ready.js';
import { hasQualifier } from '../../mvp3/common/access.js';
import { aiSystems } from '../../db/schema.js';
import { actions } from '../../db/schema-mvp2.js';
import {
  vendorAssessmentAnswers,
  vendorAssessments,
  vendorDocuments,
  vendorExitPlans,
  vendorOpinions,
  vendorRemediationPlans,
  vendorSlaMeasurements,
  vendorSlas,
  type OwnTest,
} from '../../db/schema-vendors.js';
import type { Evaluator, GateContext } from '../gates.js';
import { NON_WAIVABLE, relevantQuestions, type AssessmentFacts } from '../../vendors/rules.js';
import { servedSystemIds } from '../../vendors/subject.js';
import { now, romeDay } from '../../util/clock.js';
import { addMonths, today as refToday } from '../../util/dates.js';
import { fixedClock } from '../../util/clock.js';

const today = () => {
  const f = fixedClock();
  return f ? romeDay(f) : refToday();
};
const ok = (detail: string | null = null) => ({ satisfied: true, detail, evidenceId: null });
const ko = (detail: string, summary?: string) => ({ satisfied: false, detail, evidenceId: null, summary });
const sid = (ctx: GateContext) => (ctx.subject?.id ? String(ctx.subject.id) : null);

function factsOf(s: Record<string, unknown>): AssessmentFacts {
  return {
    affectsPersons: s.affectsPersons === true,
    highRisk: s.highRisk === true,
    highRiskInForce: s.highRiskInForce === true,
    personalData: s.personalData === true,
    producesThirdPartyContent: s.producesThirdPartyContent === true,
    vendorExtraEu: s.vendorExtraEu === true,
    modelIsGpai: s.modelIsGpai === true,
  };
}
async function answersOf(ctx: GateContext) {
  const id = sid(ctx);
  if (!id) return [];
  return ctx.db.select().from(vendorAssessmentAnswers).where(and(eq(vendorAssessmentAnswers.tenantId, ctx.tenantId), eq(vendorAssessmentAnswers.assessmentId, id)));
}

/** Prova su nostri casi valida: criteri fissati prima dei risultati e un risultato per ogni criterio. */
export function ownTestProblems(t: OwnTest | null | undefined): string[] {
  if (!t || !t.criteria?.length) return ['nessun criterio deciso'];
  const out: string[] = [];
  if (!t.criteriaFrozenAt) out.push('criteri non ancora bloccati');
  if (!t.resultsAt) out.push('risultati non ancora caricati');
  if (t.criteriaFrozenAt && t.resultsAt && !(new Date(t.criteriaFrozenAt).getTime() < new Date(t.resultsAt).getTime())) out.push('i criteri non sono stati fissati prima dei risultati');
  const missing = t.criteria.filter((c) => !t.results?.some((r) => r.criterion === c.key));
  if (t.resultsAt && missing.length) out.push(`manca il risultato per: ${missing.map((c) => c.metric).join(', ')}`);
  return out;
}

async function opinionsOf(ctx: GateContext) {
  const id = sid(ctx);
  if (!id || !ctx.subjectType) return [];
  return ctx.db.select().from(vendorOpinions).where(and(eq(vendorOpinions.tenantId, ctx.tenantId), eq(vendorOpinions.subjectType, ctx.subjectType), eq(vendorOpinions.subjectId, id)));
}

async function systemOwnersOfSubject(ctx: GateContext): Promise<{ systemId: string; ownerId: string | null; name: string }[]> {
  const s = ctx.subject;
  if (!s) return [];
  const ids = Array.isArray(s.servedSystemIds) ? (s.servedSystemIds as string[]) : typeof s.systemId === 'string' ? [s.systemId] : [];
  if (!ids.length) return [];
  const rows = await ctx.db.select({ id: aiSystems.id, ownerId: aiSystems.ownerId, name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), inArray(aiSystems.id, ids)));
  return rows.map((r) => ({ systemId: r.id, ownerId: r.ownerId, name: r.name }));
}

/**
 * Giro 27 (residuo `vendors.ts:133`): chi ha scritto un parere «del DPO» è ancora oggi il DPO designato (qualifica
 * attiva), attivo, e non aspetta il collegamento di consegna (credenziali azzerate)? Stessa regola di `pickDecider`.
 */
export async function dpoStillEntitled(ctx: Pick<GateContext, 'db' | 'tenantId'>, userId: string): Promise<boolean> {
  const r = (await ctx.db.execute(sql`
    select 1 from users u left join auth_accounts a on a.user_id = u.id
    where u.tenant_id = ${ctx.tenantId} and u.id = ${userId} and u.active and not ${NOT_READY} and a.disabled_at is null`)) as unknown as { rows: unknown[] };
  if (!r.rows.length) return false;
  return hasQualifier(ctx.db, ctx.tenantId, userId, 'is_dpo');
}

export const VENDOR_CONDITIONS: Record<string, Evaluator> = {
  async vendor_answers_complete(_spec, ctx) {
    if (!ctx.subject) return ko('Verifica non trovata.');
    const qs = relevantQuestions(factsOf(ctx.subject));
    const given = new Set((await answersOf(ctx)).map((a) => a.questionKey));
    const missing = qs.filter((q) => !given.has(q.key));
    return missing.length === 0
      ? ok(`${qs.length} domande con risposta`)
      : ko(`Mancano le risposte a: ${missing.map((q) => `«${q.text}»`).join('; ')}. Anche «nessuna risposta» del fornitore va registrata.`, missing.length === 1 ? '1 risposta mancante' : `${missing.length} risposte mancanti`);
  },

  async vendor_own_test_valid(_spec, ctx) {
    const problems = ownTestProblems(ctx.subject?.ownTest as OwnTest | null);
    return problems.length === 0 ? ok('Prova su nostri casi con criteri fissati prima dei risultati') : ko(`Prova su nostri casi: ${problems.join('; ')}.`, 'prova su nostri casi incompleta');
  },

  async vendor_legal_documents_provided(_spec, ctx) {
    if (!ctx.subject) return ko('Verifica non trovata.');
    const due = relevantQuestions(factsOf(ctx.subject)).filter((q) => q.legallyDue);
    if (due.length === 0) return ok('Nessun documento dovuto per legge per questo impiego');
    const answers = new Map((await answersOf(ctx)).map((a) => [a.questionKey, a]));
    const bad = due.filter((q) => {
      const a = answers.get(q.key);
      return !a || a.answer === 'no' || a.answer === 'no_answer';
    });
    return bad.length === 0
      ? ok('Documenti dovuti per legge consegnati')
      : ko(`Documenti dovuti per legge non consegnati: ${bad.map((q) => `«${q.text}»`).join('; ')}. È un accertamento negativo, non una trattativa.`, 'documento dovuto per legge mancante');
  },

  async vendor_verifiability_not_none(_spec, ctx) {
    const v = ctx.subject?.verifiabilityLevel;
    if (!v) return ko('Non è ancora indicato quanto possiamo verificare la soluzione.', 'verificabilità non indicata');
    return v === 'none' ? ko('La soluzione non è verificabile in nessuna forma: per un impiego che incide su persone non può essere giudicata adeguata.', 'soluzione non verificabile') : ok();
  },

  async vendor_no_inadequate_dimension(_spec, ctx) {
    const d = (ctx.subject?.dimensionResults ?? {}) as Record<string, { value: string }>;
    const bad = Object.entries(d).filter(([, v]) => v?.value === 'inadequate').map(([k]) => k);
    return bad.length === 0 ? ok() : ko(`Dimensioni giudicate inadeguate: ${bad.join(', ')}.`, `${bad.length} dimensioni inadeguate`);
  },

  /** Parere registrato dal ruolo indicato (`dpo: true` = utente designato DPO; `all: true` = da tutti i responsabili degli impieghi serviti). */
  async opinion_present(spec, ctx) {
    const role = String(spec.params?.role ?? '');
    const list = await opinionsOf(ctx);
    if (role === 'system_owner' && spec.params?.all === true) {
      const owners = (await systemOwnersOfSubject(ctx)).filter((o) => o.ownerId);
      if (owners.length === 0) return ok('Nessun impiego servito con un responsabile');
      const missing = owners.filter((o) => !list.some((x) => x.role === 'system_owner' && x.authorId === o.ownerId && (!x.systemId || x.systemId === o.systemId)));
      return missing.length === 0
        ? ok(`${owners.length} pareri dei responsabili degli impieghi`)
        : ko(`Mancano i pareri di: ${missing.map((o) => `${ctx.names.get(o.ownerId!) ?? 'responsabile'} (${o.name})`).join('; ')}.`, `${missing.length} pareri mancanti`);
    }
    if (spec.params?.dpo === true) {
      // giro 27: il parere vale come «del DPO» solo se chi l'ha scritto è OGGI il DPO designato, attivo e non in attesa
      // del collegamento (punto unico `dpoStillEntitled`): un parere scritto con credenziali poi azzerate o da chi non è
      // più DPO non attribuisce il potere di sbloccare la decisione
      let found: (typeof list)[number] | undefined;
      for (const x of list.filter((y) => y.role === 'compliance' && y.isDpo)) if (await dpoStillEntitled(ctx, x.authorId)) { found = x; break; }
      if (found) return ok(`Parere del DPO di ${ctx.names.get(found.authorId) ?? 'DPO'}`);
      return ko('Manca il parere del DPO (un utente di Compliance designato DPO).', 'parere DPO mancante');
    }
    const found = list.find((x) => x.role === role);
    return found ? ok(`Parere di ${ctx.names.get(found.authorId) ?? role}`) : ko(`Manca il parere di ${role === 'security' ? 'Security' : role}.`, `parere ${role === 'security' ? 'Security' : role} mancante`);
  },

  async dispute_five_elements(_spec, ctx) {
    const s = ctx.subject;
    if (!s) return ko('Contestazione non trovata.');
    const missing: string[] = [];
    if (!s.fact || String(s.fact).trim().length < 10) missing.push('fatto');
    if (!Array.isArray(s.evidenceDocumentIds) || s.evidenceDocumentIds.length === 0) missing.push('prove');
    if (!s.clauseRef) missing.push('clausola');
    if (!s.effect || String(s.effect).trim().length < 5) missing.push('effetto');
    if (!Array.isArray(s.requests) || s.requests.length === 0) missing.push('richiesta');
    if (!s.requestDueDate) missing.push('termine della richiesta');
    return missing.length === 0 ? ok('Fatto, prove, clausola, effetto e richiesta compilati') : ko(`Mancano: ${missing.join(', ')}.`, `mancano ${missing.length} elementi`);
  },

  async dispute_own_evidence(_spec, ctx) {
    const ids = (ctx.subject?.evidenceDocumentIds as string[] | undefined) ?? [];
    if (!ids.length) return ko('Nessuna prova allegata.', 'nessuna prova');
    const docs = await ctx.db.select({ id: vendorDocuments.id, provenance: vendorDocuments.provenance }).from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, ctx.tenantId), inArray(vendorDocuments.id, ids)));
    const own = docs.filter((d) => d.provenance === 'own' || d.provenance === 'mixed');
    return own.length ? ok(`${own.length} prove con fonte propria o mista`) : ko('Le prove vengono solo dal rendiconto del fornitore: serve almeno una prova nostra (es. la misura della nostra sonda).', 'solo prove del fornitore');
  },

  async dispute_sent_in_time(_spec, ctx) {
    const s = ctx.subject;
    if (!s?.sentAt) return ko('Contestazione non ancora inviata.');
    const due = s.contestDeadlineAt as Date | null;
    const sent = s.sentAt as Date;
    return due && sent.getTime() > due.getTime() ? ko(`Inviata il ${romeDay(sent)}, oltre il termine contrattuale del ${s.contestDeadline}: il diritto potrebbe essere perso.`, 'inviata oltre il termine') : ok('Inviata entro il termine');
  },

  async dispute_reply_or_expired(_spec, ctx) {
    const s = ctx.subject;
    if (s?.vendorReplyAt) return ok('Risposta del fornitore registrata');
    const due = s?.requestDueDateAt as Date | null;
    if (due && now().getTime() > due.getTime()) return ok('Termine di risposta scaduto senza risposta');
    return ko(`In attesa della risposta del fornitore${s?.requestDueDate ? ` (termine ${s.requestDueDate})` : ''}.`, 'risposta attesa');
  },

  async dispute_penalty_decided(_spec, ctx) {
    const s = ctx.subject;
    const d = s?.penaltyDecision;
    if (d === 'applied') return ok('Penale applicata');
    // T-143: «non prevista» vale solo se la contestazione non chiede la penale
    if (d === 'not_provided') return s?.penaltyProvided ? ko('La contestazione chiede la penale: «non prevista» non vale; serve applicarla o la rinuncia approvata dal CAIO.', 'penale da decidere') : ok('Penale non prevista');
    if (d === 'waived' && s?.penaltyWaiverStatus === 'approved') return ok('Rinuncia alla penale approvata dal CAIO');
    if (s?.penaltyWaiverStatus === 'pending') return ko('Rinuncia alla penale proposta: in attesa della decisione del CAIO.', 'rinuncia alla penale da decidere');
    return ko('Penale non ancora decisa: applicarla o proporre la rinuncia (decide il CAIO).', 'penale da decidere');
  },

  async remediation_plan_terms_locked(_spec, ctx) {
    const id = sid(ctx);
    if (!id) return ko('Contestazione non trovata.');
    const [plan] = await ctx.db.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, ctx.tenantId), eq(vendorRemediationPlans.disputeId, id)));
    if (!plan) return ko('Piano di rientro non ancora aperto.', 'piano di rientro da aprire');
    const acts = await ctx.db.select({ id: actions.id }).from(actions).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.originType, 'vendor_dispute'), eq(actions.originId, id)));
    return acts.length ? ok(`Piano aperto: termine finale ${plan.finalDueDate}, al massimo ${plan.maxExtensions} proroghe`) : ko('Il piano non ha azioni.', 'piano senza azioni');
  },

  async renewal_sla_history(_spec, ctx) {
    const s = ctx.subject;
    const id = sid(ctx);
    if (!s || !id) return ko('Contratto non trovato.');
    const slas = (await ctx.db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, ctx.tenantId), eq(vendorSlas.contractId, id), eq(vendorSlas.active, true)))).filter(
      (x) => x.window && x.window !== 'event',
    );
    if (slas.length === 0) return ko('Il contratto non ha livelli di servizio periodici da misurare.', 'nessun livello misurato');
    // 6 mesi, o tutta la durata del contratto se più breve
    const start = String(s.startDate);
    const months = Math.max(1, (Number(today().slice(0, 4)) - Number(start.slice(0, 4))) * 12 + (Number(today().slice(5, 7)) - Number(start.slice(5, 7))));
    const required = Math.min(6, months);
    const ms = await ctx.db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, ctx.tenantId), inArray(vendorSlaMeasurements.slaId, slas.map((x) => x.id))));
    const short = slas
      .map((x) => ({ sla: x, n: new Set(ms.filter((m) => m.slaId === x.id && m.ownValue !== null).map((m) => m.period)).size }))
      .filter((x) => x.n < required);
    return short.length === 0
      ? ok(`Nostre misure per almeno ${required} mesi su ogni livello`)
      : ko(`Storico con nostre misure insufficiente: ${short.map((x) => `«${x.sla.metric}» ${x.n} mesi su ${required}`).join('; ')}.`, 'storico delle misure insufficiente');
  },

  async renewal_alternatives(_spec, ctx) {
    const s = ctx.subject;
    if (!s) return ko('Contratto non trovato.');
    const [plan] = await ctx.db.select().from(vendorExitPlans).where(and(eq(vendorExitPlans.tenantId, ctx.tenantId), eq(vendorExitPlans.vendorId, String(s.vendorId))));
    if (plan && plan.alternatives.length) return ok(`${plan.alternatives.length} alternative valutate`);
    const why = (s.renewalProposal as { noAlternativesRationale?: string | null } | null)?.noAlternativesRationale;
    return why ? ok('Assenza di alternative motivata') : ko('Nessuna alternativa valutata e nessuna motivazione dell’assenza.', 'alternative non valutate');
  },

  async exit_plan_recent(_spec, ctx) {
    const s = ctx.subject;
    const vendorId = s?.vendorId ? String(s.vendorId) : null;
    if (!vendorId) return ko('Fornitore non trovato.');
    const [plan] = await ctx.db.select().from(vendorExitPlans).where(and(eq(vendorExitPlans.tenantId, ctx.tenantId), eq(vendorExitPlans.vendorId, vendorId)));
    if (!plan) return ko('Piano d’uscita non ancora compilato.', 'piano d’uscita mancante');
    return plan.reviewedAt >= addMonths(today(), -12) ? ok(`Piano d’uscita riesaminato il ${plan.reviewedAt}`) : ko(`Piano d’uscita riesaminato il ${plan.reviewedAt}: più di 12 mesi fa.`, 'piano d’uscita da riesaminare');
  },

  async renewal_non_waivable_checked(_spec, ctx) {
    const nw = ((ctx.subject?.renewalProposal as { nonWaivable?: Record<string, string> } | null)?.nonWaivable ?? {}) as Record<string, string>;
    const missing = NON_WAIVABLE.filter((r) => nw[r.key] !== 'present' && nw[r.key] !== 'absent');
    return missing.length === 0 ? ok('Verificati sulla proposta i cinque requisiti non cedibili') : ko(`Da verificare sulla proposta: ${missing.map((r) => r.label.toLowerCase()).join('; ')}.`, `${missing.length} requisiti da verificare`);
  },

  async renewal_non_waivable_present(_spec, ctx) {
    const nw = ((ctx.subject?.renewalProposal as { nonWaivable?: Record<string, string> } | null)?.nonWaivable ?? {}) as Record<string, string>;
    const absent = NON_WAIVABLE.filter((r) => nw[r.key] !== 'present');
    return absent.length === 0
      ? ok('I cinque requisiti non cedibili sono nella proposta')
      : ko(`Assenti dalla proposta: ${absent.map((r) => r.label.toLowerCase()).join('; ')}. Si può rinunciare solo con «Rinnova a condizioni», nominando il requisito.`, `${absent.length} requisiti non cedibili assenti`);
  },

  async renewal_assessments_current(_spec, ctx) {
    const s = ctx.subject;
    if (!s?.vendorId) return ko('Contratto non trovato.');
    const sys = await servedSystemIds(ctx.db, ctx.tenantId, String(s.vendorId));
    if (!sys.length) return ok('Nessun impiego servito');
    const rows = await ctx.db
      .select()
      .from(vendorAssessments)
      .where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.vendorId, String(s.vendorId)), eq(vendorAssessments.status, 'decided')));
    const names = new Map((await ctx.db.select({ id: aiSystems.id, name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), inArray(aiSystems.id, sys)))).map((r) => [r.id, r.name]));
    const t = today();
    const missing = sys.filter((x) => !rows.some((a) => a.systemId === x && a.validUntil && a.validUntil >= t));
    return missing.length === 0
      ? ok(`Verifica aggiornata per ${sys.length} impieghi`)
      : ko(`Verifica mancante o scaduta per: ${missing.map((x) => names.get(x) ?? x).join(', ')}.`, `${missing.length} verifiche da aggiornare`);
  },
};

