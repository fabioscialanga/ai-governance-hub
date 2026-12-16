/**
 * Viste degli incidenti calcolate dal server per chi guarda: sintesi per gli elenchi, dettaglio con il «Prossimo
 * passo» (frasi di `01` §7.3), comunicazioni dovute con il conto alla rovescia. Il nome del segnalante compare solo a
 * CAIO, Compliance e responsabile dell'incidente; il racconto e l'analisi solo a chi vede l'incidente per intero.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, auditEvents, tasks, users } from '../db/schema.js';
import { actions, incidentContainments, incidents, incidentSeverityRevisions, notificationObligations } from '../db/schema-mvp2.js';
import type { Principal } from '../auth/types.js';
import { userNames } from '../domain/compliance.js';
import { describeWorkflow } from '../workflow/view.js';
import { getInstance, evaluateStep, loadDefinitionById } from '../workflow/engine.js';
import { HOUR, MINUTE, itDayLong, itDuration, itTime, now } from '../util/clock.js';
import { activeModules } from '../domain/modules.js';
import { missingOf } from '../domain/assignments.js';
import { computeSeverity, SEVERITY_LABELS } from './severity.js';
import { incidentPolicyVersion, LEVEL_LABELS, LEVELS, type Level, type Severity } from './policy.js';
import { DETECTED_BY_LABELS, FAMILY_LABELS, STATUS_LABELS, getRcaRow, incidentAccess, rcaMissing, type IncidentRow } from './service.js';
import { OBLIGATION_STATUS_LABELS, REGIME_LABELS, type ObligationRow } from './obligations.js';
import { canHandleObligation } from './obligation-service.js';
import { containedLate } from './subject.js';
import { availableFrom } from '../actions/service.js';
import { RESERVED_ACTOR_EVENTS, RESERVED_ACTOR_NAME } from '../audit/view.js';
import { INCIDENT_NEXT } from '../domain/task-texts.js';

type SystemRow = typeof aiSystems.$inferSelect;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const mins = (a: Date | null | undefined, b: Date | null | undefined) => (a && b ? Math.round((b.getTime() - a.getTime()) / MINUTE) : null);
const ROLE_LABEL: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', security: 'Security', auditor: 'Auditor', system_owner: 'responsabile d’impiego', board: 'vertice', hr: 'HR', procurement: 'Acquisti' };


/** Giro 26 (revisione UX): «Termine: oggi alle 14:00 (mancano 2 h).» oppure «Termine scaduto il 3 dicembre alle 9:00 (da 5 h).» */
const ROME_HM = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
const ROME_DM = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' });
export function triageDeadline(d: Date | null, ref: Date): string {
  if (!d) return 'Termine: appena possibile.';
  const sameDay = ROME_DM.format(d) === ROME_DM.format(ref);
  const left = d.getTime() - ref.getTime();
  if (left <= 0) return `Termine scaduto il ${ROME_DM.format(d)} alle ${ROME_HM.format(d)} (da ${itDuration(-left)}).`;
  return `Termine: ${sameDay ? 'oggi' : `il ${ROME_DM.format(d)}`} alle ${ROME_HM.format(d)} (mancano ${itDuration(left)}).`;
}

export function durations(i: IncidentRow) {
  const t = now();
  return {
    detectionMinutes: mins(i.firstEffectAt, i.detectedAt),
    containmentMinutes: mins(i.detectedAt, i.containedAt),
    closureMinutes: mins(i.firstEffectAt ?? i.detectedAt, i.closedAt),
    openMinutes: ['closed', 'not_an_incident'].includes(i.status) ? null : mins(i.detectedAt, t),
  };
}

async function openIncidentTasks(db: Executor, tenantId: string, incidentId: string) {
  return db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'incident'), eq(tasks.subjectId, incidentId), eq(tasks.status, 'open')));
}

const STEP_PHRASE: Record<string, string> = {
  triage: 'Da classificare',
  containing: 'In contenimento',
  contained: 'Comunicazioni da verificare',
  analysis: 'In analisi delle cause',
  actions: 'Azioni correttive in corso',
  closure_check: 'Verifica di chiusura',
  closed: 'Chiuso',
  not_an_incident: 'Non è un incidente',
};
const MAIN_CATEGORY: Record<string, string[]> = {
  triage: ['incident_triage'],
  containing: ['containment_confirmation', 'containment_ratification', 'incident_containment'],
  contained: ['incident_obligations'],
  analysis: ['rca_write', 'rca'],
  actions: ['incident_actions'],
  closure_check: ['incident_closure'],
};

/** Prossimo passo sintetico (elenchi): chi deve agire e entro quando. */
async function shortNextStep(db: Executor, tenantId: string, i: IncidentRow, names: Map<string, string>) {
  if (['closed', 'not_an_incident'].includes(i.status)) return { label: STEP_PHRASE[i.status], actorName: null, dueAt: null, overdue: false };
  const open = await openIncidentTasks(db, tenantId, i.id);
  const cats = MAIN_CATEGORY[i.status] ?? [];
  const rca = i.status === 'analysis' ? await getRcaRow(db, tenantId, i.id) : null;
  let task = cats.map((c) => open.find((t) => t.category === c)).find(Boolean) ?? null;
  if (i.status === 'analysis' && rca && ['submitted'].includes(rca.status)) task = open.find((t) => t.category === 'rca') ?? task;
  const actor = task?.assigneeId ? names.get(task.assigneeId) ?? null : null;
  const dueAt = task?.dueAt ?? (task?.dueDate ? new Date(`${task.dueDate}T17:00:00Z`) : null);
  return {
    label: `${STEP_PHRASE[i.status] ?? i.status}${actor ? ` · aspetta ${actor}` : ''}`,
    actorId: task?.assigneeId ?? null,
    actorName: actor,
    taskId: task?.id ?? null,
    dueAt: iso(dueAt),
    overdue: !!dueAt && dueAt.getTime() < now().getTime(),
    remainingMinutes: dueAt ? Math.round((dueAt.getTime() - now().getTime()) / MINUTE) : null,
  };
}

/** «Tocca a me» (0.7.0, modifica 11): attività aperta dell'incidente assegnata a me, o azione mia da fare o da verificare. */
async function myTurn(db: Executor, tenantId: string, i: IncidentRow, userId: string): Promise<boolean> {
  const t = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'incident'), eq(tasks.subjectId, i.id), eq(tasks.status, 'open'), eq(tasks.assigneeId, userId)))
    .limit(1);
  if (t.length) return true;
  const acts = await db.select().from(actions).where(and(eq(actions.tenantId, tenantId), eq(actions.originType, 'incident'), eq(actions.originId, i.id)));
  return acts.some((a) => (a.ownerId === userId && a.status === 'open') || (a.verifierId === userId && a.status === 'declared_done'));
}

export async function incidentSummary(db: Executor, p: Principal, i: IncidentRow, system: SystemRow, names: Map<string, string>, myRole: string | null) {
  return {
    id: i.id,
    code: i.code,
    title: i.title,
    systemId: system.id,
    systemCode: system.code,
    systemName: system.name,
    status: i.status,
    statusLabel: STATUS_LABELS[i.status] ?? i.status,
    severity: i.severity,
    severityLabel: i.severity ? SEVERITY_LABELS[i.severity as Severity] : null,
    family: i.family,
    familyLabel: i.family ? FAMILY_LABELS[i.family] ?? i.family : null,
    detectedAt: iso(i.detectedAt),
    containedAt: iso(i.containedAt),
    closedAt: iso(i.closedAt),
    durations: durations(i),
    escalationLevel: i.escalationLevel,
    nextStep: await shortNextStep(db, p.tenantId, i, names),
    // giro 18 (voce 6): che cosa succede dopo il passo attuale (prima lo scriveva il frontend per stato)
    whatHappensNext: INCIDENT_NEXT[i.status] ?? null,
    myRole,
    myTurn: await myTurn(db, p.tenantId, i, p.userId),
  };
}

async function obligationsOf(db: Executor, tenantId: string, incidentId: string) {
  return db
    .select()
    .from(notificationObligations)
    .where(and(eq(notificationObligations.tenantId, tenantId), eq(notificationObligations.subjectType, 'incident'), eq(notificationObligations.subjectId, incidentId)));
}

/** giro 18 (voce 7): quando sono state proposte le esclusioni in attesa (data di nascita dell'attività di decisione). */
export async function pendingTaskTimes(db: Executor, tenantId: string, list: { pendingTaskId: string | null }[]): Promise<Map<string, Date>> {
  const ids = list.map((o) => o.pendingTaskId).filter((x): x is string => !!x);
  if (!ids.length) return new Map();
  const rows = await db.select({ id: tasks.id, createdAt: tasks.createdAt }).from(tasks).where(and(eq(tasks.tenantId, tenantId), inArray(tasks.id, ids)));
  return new Map(rows.map((r) => [r.id, r.createdAt]));
}

export function obligationView(o: ObligationRow, names: Map<string, string>, p: { role: string }, pendingAt?: Map<string, Date>) {
  const t = now().getTime();
  const remaining = o.deadlineAt && ['due', 'to_assess'].includes(o.status) ? Math.round((o.deadlineAt.getTime() - t) / MINUTE) : null;
  // T-205: con un'esclusione in attesa restano possibili gli atti che proteggono (inviare, riportarla a «dovuta»)
  const open = ['due', 'to_assess'].includes(o.status);
  const can = canHandleObligation(p.role, o.regime);
  return {
    id: o.id,
    incidentId: o.subjectId,
    regime: o.regime,
    regimeLabel: REGIME_LABELS[o.regime] ?? o.regime,
    requirementCode: o.requirementCode,
    applicability: o.applicability,
    assessment: o.assessment,
    status: o.status,
    statusLabel: OBLIGATION_STATUS_LABELS[o.status] ?? o.status,
    explanation: o.explanation,
    clockStartAt: iso(o.clockStartAt),
    deadlineAt: iso(o.deadlineAt),
    deadlineKind: o.deadlineKind,
    remainingMinutes: remaining,
    overdue: remaining !== null && remaining < 0,
    recipientSuggestion: o.recipientSuggestion,
    recipient: o.recipient,
    ownerId: o.ownerId,
    ownerName: o.ownerId ? names.get(o.ownerId) ?? null : null,
    submittedAt: iso(o.submittedAt),
    channel: o.channel,
    reference: o.reference,
    factsEstablished: o.factsEstablished,
    factsProbable: o.factsProbable,
    unknowns: o.unknowns,
    notRequiredRationale: o.notRequiredRationale,
    approvedByName: o.approvedBy ? names.get(o.approvedBy) ?? null : null,
    pendingExclusion: o.pendingTaskId
      ? {
          taskId: o.pendingTaskId,
          proposedByName: o.proposedBy ? names.get(o.proposedBy) ?? null : null,
          // giro 18 (voce 7): «proposta il …»
          submittedAt: iso(pendingAt?.get(o.pendingTaskId) ?? null),
          meanwhile: 'Nel frattempo la comunicazione resta dovuta: puoi inviarla o riportarla a «dovuta».',
        }
      : null,
    allowedActions: open && can ? (o.pendingTaskId ? ['assess', 'submit'] : ['assess', 'submit', 'exclude']) : [],
  };
}

export async function obligationsView(db: Executor, p: Principal, incidentId: string) {
  const names = await userNames(db, p.tenantId);
  const list = await obligationsOf(db, p.tenantId, incidentId);
  const at = await pendingTaskTimes(db, p.tenantId, list);
  const rows = list.map((o) => obligationView(o, names, p, at));
  const rank = (o: { status: string }) => (o.status === 'to_assess' ? 0 : o.status === 'due' ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || (a.deadlineAt ?? '9').localeCompare(b.deadlineAt ?? '9'));
  return { items: rows, notice: 'I destinatari sono proposti: confermali. Le autorità competenti per settore sono da verificare con un legale.' };
}

function containmentView(c: typeof incidentContainments.$inferSelect, names: Map<string, string>) {
  return {
    id: c.id,
    level: c.level,
    levelLabel: LEVEL_LABELS[c.level as Level] ?? c.level,
    description: c.description,
    proportionalityRationale: c.proportionalityRationale,
    appliedAt: iso(c.appliedAt),
    decidedById: c.decidedBy,
    decidedByName: names.get(c.decidedBy) ?? null,
    urgent: c.urgent,
    ratifiedByName: c.ratifiedBy ? names.get(c.ratifiedBy) ?? null : null,
    ratifiedAt: iso(c.ratifiedAt),
    ratifyBy: c.urgent && !c.ratifiedBy ? iso(new Date(c.appliedAt.getTime() + 24 * HOUR)) : null,
    preservationConfirmed: c.preservationConfirmed,
    confirmedByName: c.confirmedBy ? names.get(c.confirmedBy) ?? null : null,
    confirmedAt: iso(c.confirmedAt),
    liftedAt: iso(c.liftedAt),
    liftMode: c.liftMode,
    liftRationale: c.liftRationale,
    active: !c.liftedAt,
  };
}

type NextStep = { heading: string; sentence: string; detail: string | null; primaryAction: { kind: string; label: string; taskId: string | null; actionId?: string | null } | null };

/** «Prossimo passo» per chi guarda (§7.3): titolo, frase, una sola azione principale. */
async function nextStepFor(
  db: Executor,
  p: Principal,
  i: IncidentRow,
  system: SystemRow,
  names: Map<string, string>,
  ctx: {
    open: (typeof tasks.$inferSelect)[];
    containments: (typeof incidentContainments.$inferSelect)[];
    obligations: ObligationRow[];
    acts: (typeof actions.$inferSelect)[];
    minLevel: Level;
    secondPerson: boolean;
  },
): Promise<NextStep> {
  const me = p.userId;
  const nm = (id: string | null | undefined) => (id ? names.get(id) ?? 'una persona' : 'nessuno ancora');
  const t = now();
  const taskOf = (cat: string, mine = true) => ctx.open.find((x) => x.category === cat && (!mine || x.assigneeId === me)) ?? null;
  const sev = i.severity as Severity | null;
  const mgr = i.incidentManagerId;
  const until = (d: Date | null) => (d ? `${itTime(d, t)}${d.getTime() > t.getTime() ? ` (tra ${itDuration(d.getTime() - t.getTime())})` : ' (termine superato)'}` : 'appena possibile');

  // azioni personali (responsabile o verificatore) valgono in ogni fase dopo l'analisi
  const myOpen = ctx.acts.find((a) => a.ownerId === me && a.status === 'open');
  const toVerify = ctx.acts.find((a) => a.verifierId === me && a.status === 'declared_done');

  if (i.status === 'closed') {
    return { heading: 'Incidente chiuso', sentence: `Chiuso il ${i.closedAt ? itDayLong(i.closedAt) : '—'}${i.closedAt ? `, ${itDuration(i.closedAt.getTime() - (i.firstEffectAt ?? i.detectedAt).getTime())} dopo il primo effetto` : ''}.`, detail: null, primaryAction: null };
  }
  if (i.status === 'not_an_incident') {
    return { heading: 'Non è un incidente', sentence: `Confermato da ${nm(i.notIncidentConfirmedBy)}: il caso resta registrato tra i casi dubbi.`, detail: null, primaryAction: null };
  }
  if (i.closureDueAt && i.closureDueAt.getTime() < t.getTime() && !i.closureOverdueAt && (mgr === me || p.role === 'caio')) {
    return { heading: 'Termine di chiusura superato', sentence: 'L’incidente non si chiude d’ufficio: indica il motivo e la nuova data prevista.', detail: `Il termine era ${itTime(i.closureDueAt, t)}.`, primaryAction: { kind: 'explain_closure_overdue', label: 'Indica motivo e nuova data', taskId: taskOf('incident_closure_overdue')?.id ?? null } };
  }

  // T-194: un'attività dell'incidente è di una persona disattivata e nessuno può prenderla: lo si dice, con che cosa serve
  const stuck = ctx.open.find((x) => missingOf(x.facts as { label: string; value: string; raw?: string }[]));
  if (stuck && !ctx.open.some((x) => x.assigneeId === me) && !myOpen && !toVerify) {
    const m = missingOf(stuck.facts as { label: string; value: string; raw?: string }[])!;
    return {
      heading: 'Manca chi può farlo',
      sentence: `«${stuck.title}»: ${m.value}.`,
      detail: ['caio', 'board'].includes(p.role) ? null : 'Non devi fare nulla tu: chi governa ne è informato.',
      primaryAction: null,
    };
  }

  if (i.status === 'triage') {
    const tt = ctx.open.find((x) => x.category === 'incident_triage');
    if (tt && tt.assigneeId === me) {
      return { heading: 'Tocca a te: classificare', sentence: `Va classificato entro ${until(i.triageDueAt)}. Servono tre risposte e un responsabile.`, detail: null, primaryAction: { kind: 'triage', label: 'Classifica', taskId: tt.id } };
    }
    const who = tt?.assigneeId ? `${nm(tt.assigneeId)}${(await roleOf(db, p.tenantId, tt.assigneeId)) ? ` (${await roleOf(db, p.tenantId, tt.assigneeId)})` : ''}` : 'Security o Compliance';
    if (system.ownerId === me) {
      // il responsabile del sistema sa perché non tocca a lui (segregazione: chi gestisce il sistema non classifica)
      return {
        heading: i.reporterId === me ? 'Segnalazione ricevuta' : 'Incidente da classificare sul tuo sistema',
        // giro 26 (revisione UX): termine al passato se scaduto; nessuna promessa di azioni che qui non ci sono
        sentence: `Non puoi classificarlo tu perché sei responsabile di ${system.name}. Assegnato a ${who}. ${triageDeadline(i.triageDueAt, t)}`,
        detail: null,
        primaryAction: null,
      };
    }
    if (i.reporterId === me) {
      return { heading: 'Segnalazione ricevuta', sentence: `La sta classificando ${who} entro ${i.triageDueAt ? itTime(i.triageDueAt, t) : 'breve'}. Ti scriveremo quando l’incidente sarà chiuso.`, detail: null, primaryAction: null };
    }
    return { heading: 'In attesa di classificazione', sentence: `La classifica ${who} entro ${i.triageDueAt ? itTime(i.triageDueAt, t) : 'breve'}.`, detail: system.ownerId === me ? 'Sei la persona responsabile del sistema: puoi aggiungere informazioni, la classificazione la fa un’altra persona.' : null, primaryAction: null };
  }

  if (i.status === 'containing') {
    const active = ctx.containments.filter((c) => !c.liftedAt);
    const best = active.reduce((m, c) => Math.max(m, LEVELS.indexOf(c.level as Level)), -1);
    const top = active.sort((a, b) => LEVELS.indexOf(b.level as Level) - LEVELS.indexOf(a.level as Level))[0];
    const ratify = taskOf('containment_ratification');
    if (ratify) return { heading: 'Ratifica la misura urgente', sentence: `${nm(top?.decidedBy)} ha disposto in urgenza «${LEVEL_LABELS[(top?.level ?? 'c3') as Level]}». Va ratificata entro 24 ore dall’applicazione.`, detail: null, primaryAction: { kind: 'ratify_containment', label: 'Decidi la ratifica', taskId: ratify.id } };
    const confirm = ctx.open.find((x) => x.category === 'containment_confirmation' && x.assigneeId === me);
    if (confirm && top) {
      return { heading: 'Conferma il contenimento', sentence: `${nm(top.decidedBy)} ha applicato «${LEVEL_LABELS[top.level as Level]}» alle ${itTime(top.appliedAt, t).replace(/^le /, '')}. Conferma che il danno è sotto controllo.`, detail: null, primaryAction: { kind: 'confirm_containment', label: 'Conferma', taskId: confirm.id } };
    }
    const canAct = mgr === me || p.role === 'caio' || p.role === 'security';
    if (canAct) {
      if (i.art26_5Risk === 'yes' && !active.some((c) => c.level === 'c4')) {
        return { heading: 'Sospendi l’uso e informa il fornitore', sentence: 'Hai indicato un rischio anche nell’uso conforme: l’unica misura ammessa è sospendere e informare il fornitore.', detail: null, primaryAction: { kind: 'suspend_and_inform', label: 'Sospendi e informa', taskId: null } };
      }
      if (ctx.minLevel !== 'none' && best < LEVELS.indexOf(ctx.minLevel)) {
        return { heading: 'Tocca a te: limitare il danno', sentence: `Entro ${until(i.containmentDueAt)}. Per un ${String(sev).toUpperCase()} serve almeno «${LEVEL_LABELS[ctx.minLevel]}».`, detail: null, primaryAction: { kind: 'choose_containment', label: 'Scegli la misura', taskId: null } };
      }
      if (!i.containedAt) {
        return { heading: 'Conferma che il danno è sotto controllo', sentence: `Misura in vigore: «${LEVEL_LABELS[(top?.level ?? 'none') as Level]}». Quando funziona, segna l’incidente come contenuto.`, detail: null, primaryAction: { kind: 'mark_contained', label: 'Sì, segna contenuto', taskId: null } };
      }
      if (ctx.secondPerson && top && !top.confirmedBy) {
        const c = ctx.open.find((x) => x.category === 'containment_confirmation');
        return { heading: 'In attesa della conferma', sentence: `${nm(c?.assigneeId)} deve confermare che il danno è sotto controllo.`, detail: null, primaryAction: null };
      }
    }
  }

  if (i.status === 'contained') {
    const ot = ctx.open.find((x) => x.category === 'incident_obligations');
    const toAssess = ctx.obligations.filter((o) => (o.status === 'to_assess' || (o.status === 'due' && !o.ownerId)) && !o.pendingTaskId);
    if (ot?.assigneeId === me || (canHandleRole(p.role) && toAssess.length)) {
      if (toAssess.length) {
        const o = toAssess.sort((a, b) => (a.deadlineAt?.getTime() ?? 9e15) - (b.deadlineAt?.getTime() ?? 9e15))[0];
        return { heading: 'C’è una comunicazione da valutare', sentence: `${REGIME_LABELS[o.regime]}: ${o.deadlineAt ? `entro ${itTime(o.deadlineAt, t)}` : 'senza termine fissato'}${o.deadlineKind === 'legal' ? ' (termine di legge)' : ''}.`, detail: o.explanation, primaryAction: { kind: 'assess_obligations', label: 'Valuta la comunicazione', taskId: ot?.id ?? null } };
      }
      if (ot?.assigneeId === me) return { heading: 'Verifica le comunicazioni dovute', sentence: 'Controlla che ogni comunicazione sia inviata o esclusa con motivazione e che il livello decisionale sia stato informato.', detail: null, primaryAction: { kind: 'complete_obligations', label: 'Conferma le verifiche', taskId: ot.id } };
    }
  }

  if (i.status === 'analysis') {
    const rca = await getRcaRow(db, p.tenantId, i.id);
    const author = rca?.authorId ?? mgr;
    const validatorTask = ctx.open.find((x) => x.category === 'rca');
    const missing = rcaMissing(rca, containedLate(i));
    if (author === me && (!rca || ['draft', 'returned'].includes(rca.status))) {
      if (rca?.status === 'returned') {
        return { heading: 'L’analisi è stata rimandata', sentence: `Motivo: ${rca.returnReason ? RETURN_LABEL[rca.returnReason] ?? rca.returnReason : 'altro'}. Correggila e inviala di nuovo.`, detail: rca.returnRationale, primaryAction: { kind: 'write_rca', label: 'Correggi l’analisi', taskId: taskOf('rca_write')?.id ?? null } };
      }
      return { heading: 'Tocca a te: perché è successo?', sentence: `Scrivi perché è successo e perché non ce ne siamo accorti prima. Poi ${nm(validatorTask?.assigneeId)} la convalida.`, detail: missing.length && rca ? missingSentence(missing) : null, primaryAction: { kind: 'write_rca', label: 'Scrivi l’analisi', taskId: taskOf('rca_write')?.id ?? null } };
    }
    if (validatorTask?.assigneeId === me) {
      if (!rca || rca.status !== 'submitted') {
        return { heading: `In attesa di ${nm(author)}`, sentence: `${missing.length ? missingSentence(missing) : 'L’analisi non è ancora stata inviata.'} Potrai validarla quando sarà inviata.`, detail: null, primaryAction: null };
      }
      return { heading: 'Tocca a te: validare l’analisi', sentence: `${nm(author)} l’ha inviata il ${rca.submittedAt ? itDayLong(rca.submittedAt) : '—'}. Controlla che le cause siano concrete e su cose che possiamo cambiare.`, detail: null, primaryAction: { kind: 'validate_rca', label: 'Apri la validazione', taskId: validatorTask.id } };
    }
  }

  if (toVerify) {
    const from = availableFrom(toVerify)!;
    if (from.getTime() > t.getTime()) {
      return { heading: `Da verificare dal ${itDayLong(from)}`, sentence: `${nm(toVerify.ownerId)} ha dichiarato eseguita l’azione «${toVerify.title}». Il periodo di osservazione finisce il ${itDayLong(from)}: prima non si può verificare l’effetto.`, detail: null, primaryAction: null };
    }
    return { heading: 'Tocca a te: verificare', sentence: `Il criterio era: «${toVerify.closureCriterion}». Controlla la prova e decidi.`, detail: `${toVerify.title}`, primaryAction: { kind: 'verify_action', label: 'Verifica', taskId: null, actionId: toVerify.id } };
  }
  if (myOpen) {
    return { heading: `Tocca a te: ${lowerFirst(myOpen.title)}`, sentence: `Entro il ${itDayLong(myOpen.dueDate)}. Quando hai finito allega la prova: poi un’altra persona verificherà che funzioni.`, detail: `Criterio: ${myOpen.closureCriterion}`, primaryAction: { kind: 'declare_action', label: 'Allega la prova e dichiara eseguita', taskId: null, actionId: myOpen.id } };
  }

  if (i.status === 'actions' && (mgr === me || (p.role === 'caio' && !mgr))) {
    const at = ctx.open.find((x) => x.category === 'incident_actions');
    if (i.workflowInstanceId && at) {
      const inst = await getInstance(db, p.tenantId, i.workflowInstanceId);
      const def = await loadDefinitionById(db, p.tenantId, inst.definitionId);
      const step = def.steps[inst.currentStepIndex];
      const gate = await evaluateStep(db, p.tenantId, inst, step, me);
      const unmet = gate.filter((c) => !c.satisfied);
      if (unmet.some((c) => c.key === 'causes_covered' || c.key === 'gaps_covered')) {
        return { heading: 'Crea le azioni correttive', sentence: 'Per ogni causa serve un’azione correttiva e per ogni lacuna nei controlli un’azione di rilevazione o preventiva.', detail: unmet.map((c) => c.detail).filter(Boolean).join(' '), primaryAction: { kind: 'create_actions', label: 'Crea un’azione', taskId: null } };
      }
      if (unmet.length === 0) return { heading: 'Passa alla verifica di chiusura: le azioni sono eseguite', sentence: 'Tutte le azioni hanno la prova: completa il passo e passa alla verifica di chiusura.', detail: null, primaryAction: { kind: 'complete_actions', label: 'Passa alla verifica di chiusura', taskId: at.id } };
      return { heading: 'Azioni in corso', sentence: unmet.map((c) => c.detail ?? c.label).join(' '), detail: null, primaryAction: null };
    }
  }

  if (i.status === 'closure_check') {
    const ct = ctx.open.find((x) => x.category === 'incident_closure');
    if (ct?.assigneeId === me) {
      const n = ctx.acts.filter((a) => a.status === 'closed' && a.verificationOutcome === 'effective').length;
      return { heading: 'Tocca a te: chiudere l’incidente', sentence: `Tutte e ${n} le azioni verificate efficaci sono elencate qui sotto: controlla anche che le misure siano state revocate.`, detail: null, primaryAction: { kind: 'close_incident', label: 'Chiudi l’incidente', taskId: ct.id } };
    }
    if (!ct?.assigneeId && ct) {
      return { heading: 'Serve una persona per la chiusura', sentence: ct.note ?? 'Serve una persona diversa da chi ha gestito l’incidente.', detail: null, primaryAction: null };
    }
  }

  // nessun compito per chi guarda
  const active = ctx.containments.filter((c) => !c.liftedAt && c.level !== 'none');
  const measure = active.length ? `Misura in vigore: ${LEVEL_LABELS[active[0].level as Level].toLowerCase()} (${active[0].description.slice(0, 120)}).` : 'Nessuna misura in vigore.';
  if (p.role === 'board') {
    const parts = [i.containedAt ? `contenuto in ${itDuration(i.containedAt.getTime() - i.detectedAt.getTime())}` : 'non ancora contenuto', STEP_PHRASE[i.status]?.toLowerCase()];
    const due = ctx.obligations.filter((o) => ['due', 'to_assess', 'submitted'].includes(o.status)).length;
    parts.push(due ? `${due} comunicazioni obbligatorie in gioco` : 'nessuna comunicazione obbligatoria');
    return { heading: `Incidente ${String(sev ?? '').toUpperCase()} su ${system.name}`, sentence: `${parts.join('; ')}.`.replace(/^./, (c) => c.toUpperCase()), detail: null, primaryAction: null };
  }
  if (system.ownerId === me) {
    return { heading: 'Incidente in corso sul tuo sistema', sentence: `Lo segue ${nm(mgr)}. ${measure}`, detail: null, primaryAction: null };
  }
  const shortStep = await shortNextStep(db, p.tenantId, i, names);
  return { heading: STATUS_LABELS[i.status] ?? i.status, sentence: `${mgr ? `Lo segue ${nm(mgr)}. ` : ''}${shortStep.actorName ? `Ora tocca a ${shortStep.actorName}.` : ''}`.trim() || measure, detail: null, primaryAction: null };
}

const RETURN_LABEL: Record<string, string> = {
  generic_cause: 'causa troppo generica',
  missing_detection_analysis: 'manca perché non ce ne siamo accorti',
  cause_not_actionable: 'causa su cui non possiamo agire',
  insufficient_evidence: 'mancano prove',
  other: 'altro',
};
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const canHandleRole = (r: string) => r === 'caio' || r === 'compliance';
function missingSentence(m: string[]): string {
  const second = m.includes('detectionText') || m.includes('detectionGaps');
  const first = m.includes('causeText') || m.includes('rootCauses');
  if (first && second) return 'Mancano entrambe le parti dell’analisi.';
  if (second) return 'Manca la seconda metà dell’analisi: perché i controlli non l’hanno rilevato prima.';
  if (first) return 'Manca la prima metà dell’analisi: perché è successo.';
  return 'Manca la spiegazione del contenimento arrivato oltre il termine.';
}
async function roleOf(db: Executor, tenantId: string, userId: string): Promise<string | null> {
  const [u] = await db.select({ role: users.role }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
  return u ? ROLE_LABEL[u.role] ?? null : null;
}

/** Possibili duplicati (frazionamento): stesso impiego e famiglia, aperti entro 7 giorni. La piattaforma propone, non accorpa. */
async function related(db: Executor, tenantId: string, i: IncidentRow) {
  const rows = await db.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.systemId, i.systemId)));
  return rows
    .filter((r) => r.id !== i.id && !['closed', 'not_an_incident'].includes(r.status) && Math.abs(r.detectedAt.getTime() - i.detectedAt.getTime()) <= 7 * 24 * HOUR && (!i.family || !r.family || r.family === i.family))
    .map((r) => ({ id: r.id, code: r.code, title: r.title, status: r.status }));
}

export async function incidentDetail(db: Executor, p: Principal, i: IncidentRow, system: SystemRow) {
  const access = await incidentAccess(db, p, i, system);
  const names = await userNames(db, p.tenantId);
  const policy = await incidentPolicyVersion(db, p.tenantId, i.policyVersion);
  const containments = await db.select().from(incidentContainments).where(and(eq(incidentContainments.tenantId, p.tenantId), eq(incidentContainments.incidentId, i.id)));
  containments.sort((a, b) => a.appliedAt.getTime() - b.appliedAt.getTime());
  const obligations = await obligationsOf(db, p.tenantId, i.id);
  const acts = await db.select().from(actions).where(and(eq(actions.tenantId, p.tenantId), eq(actions.originType, 'incident'), eq(actions.originId, i.id)));
  const open = await openIncidentTasks(db, p.tenantId, i.id);
  const rca = await getRcaRow(db, p.tenantId, i.id);
  const sev = i.severity as Severity | null;
  const dims = i.harmLevel ? { harmLevel: i.harmLevel, extent: i.extent!, reversibility: i.reversibility! } : null;
  const explanation = dims ? computeSeverity(dims, { seriousIncidentCandidate: i.seriousIncidentCandidate, personalDataBreach: i.personalDataBreach, art26_5Risk: i.art26_5Risk }).explanation : null;
  const t = now().getTime();
  const dueObl = obligations.filter((o) => ['due', 'to_assess'].includes(o.status));
  const moduleOn = (await activeModules(db, p.tenantId)).has('incidents');
  let workflow = null;
  if (i.workflowInstanceId) {
    const inst = await getInstance(db, p.tenantId, i.workflowInstanceId);
    const def = await loadDefinitionById(db, p.tenantId, inst.definitionId);
    const v = await describeWorkflow(db, p.tenantId, inst, p.userId);
    workflow = { id: v.id, version: def.version, currentStep: v.currentStep, totalSteps: v.totalSteps, stepKey: def.steps[inst.currentStepIndex].key, stepLabel: v.stepLabel, status: v.status, steps: v.steps };
  }
  const minLevel = sev ? policy.minContainmentLevel[sev] : 'none';
  const personal = await nextStepFor(db, p, i, system, names, { open, containments, obligations, acts, minLevel, secondPerson: sev ? policy.containmentSecondPerson[sev] : false });
  // 0.7.0, modifica 10: chi deve agire e entro quando, dal server (stessa fonte della sintesi negli elenchi)
  const who = await shortNextStep(db, p.tenantId, i, names);
  const nextStep = { ...personal, actorId: who.actorId, actorName: who.actorName, dueAt: who.dueAt, overdue: who.overdue, remainingMinutes: who.remainingMinutes };
  const closedLike = ['closed', 'not_an_incident'].includes(i.status);
  const isMgr = i.incidentManagerId === p.userId;
  const canTriage = ['security', 'compliance', 'caio'].includes(p.role) && system.ownerId !== p.userId;
  const canContain = isMgr || p.role === 'caio' || p.role === 'security';
  const allowed: string[] = [];
  if (moduleOn && !closedLike) {
    if (i.status === 'triage' && canTriage) allowed.push('triage', 'not_an_incident');
    if (sev && ['containing', 'contained', 'analysis', 'actions', 'closure_check'].includes(i.status) && (canTriage || isMgr || i.classifierId === p.userId)) allowed.push('revise_severity');
    if (['containing', 'contained', 'analysis', 'actions'].includes(i.status) && canContain) allowed.push('add_containment');
    if (containments.some((c) => !c.liftedAt && !c.confirmedBy && c.decidedBy !== p.userId) && ['caio', 'security'].includes(p.role)) allowed.push('confirm_containment');
    if (containments.some((c) => !c.liftedAt && c.level !== 'none') && canContain && (rca?.status === 'validated' || p.role === 'caio')) allowed.push('lift_containment');
    if (i.status === 'containing' && !i.containedAt && canContain) allowed.push('mark_contained');
    const author = rca?.authorId ?? null;
    if (i.status === 'analysis' && (!rca || ['draft', 'returned'].includes(rca.status)) && (author ? author === p.userId : isMgr || p.role === 'security')) allowed.push('edit_rca', 'submit_rca');
    if ((['actions', 'closure_check'].includes(i.status) || (i.status === 'analysis' && rca?.status === 'validated')) && (isMgr || p.role === 'caio')) allowed.push('create_action');
    if (i.closureDueAt && i.closureDueAt.getTime() < t && (isMgr || p.role === 'caio')) allowed.push('explain_closure_overdue');
  }
  const full = access.full;
  const [pendingRev] = await db
    .select()
    .from(incidentSeverityRevisions)
    .where(and(eq(incidentSeverityRevisions.tenantId, p.tenantId), eq(incidentSeverityRevisions.incidentId, i.id), eq(incidentSeverityRevisions.status, 'pending_authorisation')))
    .orderBy(desc(incidentSeverityRevisions.createdAt))
    .limit(1);
  const [pendingTask] = pendingRev?.taskId ? await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, pendingRev.taskId), eq(tasks.status, 'open'))) : [];
  return {
    id: i.id,
    code: i.code,
    title: i.title,
    whatHappened: full ? i.whatHappened : null,
    status: i.status,
    statusLabel: STATUS_LABELS[i.status] ?? i.status,
    family: i.family,
    familyLabel: i.family ? FAMILY_LABELS[i.family] ?? i.family : null,
    detectedBy: i.detectedBy,
    detectedByLabel: DETECTED_BY_LABELS[i.detectedBy] ?? i.detectedBy,
    urgencyHint: i.urgencyHint,
    system: { id: system.id, code: system.code, name: system.name, ownerId: system.ownerId, ownerName: system.ownerId ? names.get(system.ownerId) ?? null : null, lifecycleStatus: system.lifecycleStatus, aiActCategory: system.aiActCategory },
    severity: {
      value: sev,
      label: sev ? SEVERITY_LABELS[sev] : null,
      dims,
      explanation,
      atTriage: i.severityAtTriage,
      atTriageLabel: i.severityAtTriage ? SEVERITY_LABELS[i.severityAtTriage as Severity] : null,
      // giro 18 (voce 20): revisione della gravità in attesa di autorizzazione, dal server (non più dalla cronologia)
      pendingRevision: pendingRev
        ? {
            revisionId: pendingRev.id,
            from: pendingRev.fromSeverity,
            fromLabel: SEVERITY_LABELS[pendingRev.fromSeverity as Severity] ?? pendingRev.fromSeverity,
            to: pendingRev.toSeverity,
            toLabel: SEVERITY_LABELS[pendingRev.toSeverity as Severity] ?? pendingRev.toSeverity,
            requestedById: pendingRev.requestedBy,
            requestedByName: names.get(pendingRev.requestedBy) ?? null,
            submittedAt: iso(pendingRev.createdAt),
            rationale: full ? pendingRev.rationale : null,
            taskId: pendingRev.taskId,
            deciderName: pendingTask?.assigneeId ? names.get(pendingTask.assigneeId) ?? null : null,
            dueAt: iso(pendingTask?.dueAt ?? null),
            meanwhile: `Nel frattempo vale la gravità attuale${sev ? ` (${SEVERITY_LABELS[sev]})` : ''} con i suoi termini.`,
          }
        : null,
    },
    legal: {
      seriousIncidentCandidate: i.seriousIncidentCandidate,
      personalDataBreach: i.personalDataBreach,
      breachHighRisk: i.breachHighRisk,
      art26_5: { relevant: i.art26_5Relevant, inForce: i.art26_5InForce, inForceFrom: i.art26_5InForceFrom, risk: i.art26_5Risk },
    },
    times: {
      firstEffectAt: iso(i.firstEffectAt),
      firstEffectEstimated: i.firstEffectEstimated,
      detectedAt: iso(i.detectedAt),
      becameAwareAt: iso(i.becameAwareAt),
      reportedAt: iso(i.reportedAt),
      triagedAt: iso(i.triagedAt),
      containedAt: iso(i.containedAt),
      closedAt: iso(i.closedAt),
      triageDueAt: iso(i.triageDueAt),
      containmentDueAt: iso(i.containmentDueAt),
      closureDueAt: iso(i.closureDueAt),
      containedLate: containedLate(i),
    },
    durations: durations(i),
    people: {
      reporterName: access.seeReporter ? names.get(i.reporterId) ?? null : null,
      classifierId: i.classifierId,
      classifierName: i.classifierId ? names.get(i.classifierId) ?? null : null,
      incidentManagerId: i.incidentManagerId,
      incidentManagerName: i.incidentManagerId ? names.get(i.incidentManagerId) ?? null : null,
    },
    escalationLevel: i.escalationLevel,
    policyVersion: i.policyVersion,
    vendorInvolved: i.vendorInvolved,
    containments: containments.map((c) => containmentView(c, names)),
    minContainmentLevel: minLevel,
    minContainmentLevelLabel: LEVEL_LABELS[minLevel],
    obligationsSummary: {
      toAssess: obligations.filter((o) => o.status === 'to_assess').length,
      due: obligations.filter((o) => o.status === 'due').length,
      overdue: dueObl.filter((o) => o.deadlineAt && o.deadlineAt.getTime() < t).length,
      nextDeadlineAt: iso(dueObl.map((o) => o.deadlineAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0]),
    },
    rca: rca ? { status: rca.status, version: rca.version, authorName: names.get(rca.authorId) ?? null } : null,
    actionsSummary: {
      total: acts.length,
      open: acts.filter((a) => a.status === 'open').length,
      declaredDone: acts.filter((a) => a.status === 'declared_done').length,
      closed: acts.filter((a) => a.status === 'closed').length,
      other: acts.filter((a) => !['open', 'declared_done', 'closed'].includes(a.status)).length,
    },
    related: await related(db, p.tenantId, i),
    closureOverdue: i.closureOverdueAt ? { reason: i.closureOverdueReason, expectedDate: i.closureOverdueExpectedDate, at: iso(i.closureOverdueAt) } : null,
    workflow,
    nextStep,
    myTurn: await myTurn(db, p.tenantId, i, p.userId),
    allowedActions: allowed,
    readOnly: !moduleOn || closedLike,
  };
}

/** Eventi di sollecito ed escalation, con il loro tipo esplicito (0.7.0, modifica 12). */
export const DEADLINE_EVENT_KINDS: Record<string, 'reminder' | 'overdue' | 'escalation'> = {
  'obligation.deadline_warning': 'reminder',
  'task.overdue': 'overdue',
  'obligation.overdue': 'overdue',
  'incident.closure_overdue': 'overdue',
  'incident.containment_overdue': 'overdue',
  'incident.ratification_overdue': 'overdue',
  'task.escalated': 'escalation',
  'incident.escalated': 'escalation',
  'incident.auto_escalated': 'escalation',
};

export async function incidentTimeline(db: Executor, tenantId: string, i: IncidentRow, seeReporter = false) {
  const conts = await db.select({ id: incidentContainments.id }).from(incidentContainments).where(and(eq(incidentContainments.tenantId, tenantId), eq(incidentContainments.incidentId, i.id)));
  const obls = await obligationsOf(db, tenantId, i.id);
  const acts = await db.select({ id: actions.id }).from(actions).where(and(eq(actions.tenantId, tenantId), eq(actions.originType, 'incident'), eq(actions.originId, i.id)));
  // anche le attività dell'incidente: i loro ritardi ed escalation (task.overdue, task.escalated) sono parte della storia
  const tks = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'incident'), eq(tasks.subjectId, i.id)));
  const ids = [i.id, ...conts.map((c) => c.id), ...obls.map((o) => o.id), ...acts.map((a) => a.id), ...tks.map((t) => t.id), ...(i.workflowInstanceId ? [i.workflowInstanceId] : [])];
  const rows = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), inArray(auditEvents.entityId, ids)));
  rows.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.seq - b.seq);
  return {
    // T-106: l'autore della segnalazione resta riservato a chi può vedere il segnalante
    items: rows.map((r) => ({ occurredAt: r.occurredAt.toISOString(), actorName: RESERVED_ACTOR_EVENTS.has(r.action) && !seeReporter ? RESERVED_ACTOR_NAME : r.actorName, action: r.action, kind: DEADLINE_EVENT_KINDS[r.action] ?? null, summary: r.summary })),
  };
}
