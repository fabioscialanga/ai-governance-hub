import { and, desc, eq, inArray, isNull, ne, or, asc, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Executor, Tx } from '../db/client.js';
import { profileDeclarations, proposals, tasks } from '../db/schema.js';
import { declarationView } from '../domain/declarations.js';
import type { Principal } from '../auth/types.js';
import { notFound } from '../errors.js';
import { parse, pathId, zRationale } from '../http/validation.js';
import { userNames } from '../domain/compliance.js';
import { DECISION_ACTIONS } from '../workflow/definition-schema.js';
import { completeTask, decide, evaluateTaskGate, loadDefinitionById, REASON_CODES, type TaskRow } from '../workflow/engine.js';
import { validationError } from '../errors.js';
import { REVIEW_OUTCOMES } from '../actions/service.js';
import { canSeeTask } from '../workflow/task-visibility.js';
import { describeWorkflow } from '../workflow/view.js';
import { iso } from '../util/dates.js';
import { activeModules, moduleLabel } from '../domain/modules.js';
import { decideTaskAct, UNASSIGNED_MISSING_ROLES } from '../domain/policy.js';
import { missingOf } from '../domain/assignments.js';
import { conflict } from '../errors.js';
import type { Executor as Ex } from '../db/client.js';

async function assertModuleActive(db: Ex, tenantId: string, module: string) {
  if (!(await activeModules(db, tenantId)).has(module)) {
    throw conflict('MODULE_INACTIVE', `Il presidio "${moduleLabel(module)}" non è attivo per questa organizzazione`, { module });
  }
}
import { cleanTitle, genericTaskTitle, proposalView, taskContexts } from './format.js';
import { vendorTaskRefs } from '../vendors/subject.js';
import { withDenialAudit } from './denials.js';
import { PROPOSED_REDUCTIONS, reopenReduction } from '../domain/lapse.js';
import { MVP3_ACTION_LABELS } from '../mvp3/task-visibility.js'; // MVP3: etichette dei pulsanti
import { APPROVAL_LABELS, CUSTODIAN_ACTIONS, isCustodianTask } from '../oversight/service.js'; // MVP 2, Sorveglianza umana
import { PLAN_ACTION_LABELS } from '../assurance/service.js'; // MVP 2, Verifiche indipendenti
import '../domain/decider-missing.js'; // giro 23 (T-229): attività «manca una persona ammessa a decidere»
import { ASSURANCE_CLOSED_BY_OBJECT } from '../assurance/hooks.js';
import { BOARD_CLOSED_BY_OBJECT } from '../domain/board-report-texts.js';
import { INITIATIVE_CLOSED_BY_OBJECT } from './initiatives.js'; // iniziative e valore (0045)
import { loadWorld as loadAssuranceWorld } from '../assurance/model.js';
import { assuranceTaskFields } from '../assurance/view.js';
import { oversightTaskFields, workflowOf as oversightWorkflowOf } from '../oversight/view.js';
import { loadPoint } from '../oversight/data.js';
import { consequenceOf, REDUCTION_TEXTS, reductionOutcomeText } from '../domain/task-texts.js';
import { nudgeTask, nudgeView, NUDGE_PHRASES } from '../domain/nudge.js';
import { recentRoleNote } from '../domain/role-governance.js';
import { recordEvent } from '../audit/audit.js';

const listQuery = z
  .object({
    filter: z.enum(['todo', 'waiting', 'done']).default('todo'),
    // paginazione (T-98, SEC-68): il totale è in X-Total-Count, la pagina successiva in X-Next-Cursor
    limit: z.coerce.number().int().min(1).max(200).default(100),
    cursor: z.string().regex(/^\d{1,6}$/, 'cursore non valido').optional(),
  })
  .strict();

const conditionItem = z.union([
  z.string().trim().min(1).max(500),
  z
    .object({
      text: z.string().trim().max(500).optional(),
      label: z.string().trim().max(500).optional(),
      key: z.string().max(100).optional(),
      satisfied: z.boolean().optional(),
    })
    .strict(),
]);
const decisionBody = z
  .object({
    action: z.enum(DECISION_ACTIONS),
    rationale: zRationale,
    conditions: z.array(conditionItem).max(20).optional(),
    // MVP 2 (0.7.0, AC.6): campi additivi facoltativi, validati per categoria dell'attività
    reasonCode: z.string().trim().min(1).max(60).optional(),
    outcome: z.enum(['reformulate', 'resource', 'withdraw']).optional(),
    newDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    newTitle: z.string().trim().min(5).max(200).optional(),
    newClosureCriterion: z.string().trim().min(10).max(2000).optional(),
    newExpectedEvidence: z.string().trim().min(5).max(500).optional(),
  })
  .strict();

/** Attività che sono il promemoria di un oggetto: si chiudono dall'oggetto (incidente, azione), non con «completa». */
const CLOSED_BY_OBJECT: Record<string, string> = {
  // giro 28 (T-239): si chiude da sola quando la persona entra con il collegamento e il codice (o è sostituita da una nuova consegna)
  credentials_handover: 'Questa attività si chiude da sola quando la persona imposta la password con il collegamento nuovo e il codice di attivazione. Per farlo: «Persone e accessi» › la persona › «Nuovo collegamento» (lo chiede un amministratore; se è legato alla persona e c’è un amministratore libero, lo chiede quest’ultimo); conferma una seconda persona, che riceve il collegamento, mentre chi chiede legge il codice. Se nell’organizzazione non c’è nessun amministratore attivo, chi gestisce il server usa la console (auth:create-admin)',
  rca_write: 'Questa attività si chiude inviando l’analisi delle cause dalla pagina dell’incidente',
  action_todo: 'Questa attività si chiude allegando la prova e dichiarando eseguita l’azione',
  action_verification: 'Questa attività si chiude verificando l’azione',
  incident_closure_overdue: 'Questa attività si chiude indicando il motivo e la nuova data prevista sulla pagina dell’incidente',
  // MVP 2, tappa 2: si chiudono dalle pagine del presidio Fornitori
  vendor_new_use: 'Questa attività si chiude avviando la verifica del fornitore per l’impiego',
  // MVP 2, Sorveglianza umana: il promemoria dei dati si chiude caricando i dati del mese
  oversight_metrics: 'Questa attività si chiude da sola quando carichi i dati del periodo',
  // MVP 2, Verifiche indipendenti: rapporto, prove chieste, decisioni sui rilievi e non pertinenza si chiudono dall'oggetto
  ...ASSURANCE_CLOSED_BY_OBJECT,
  // Relazione al vertice (0041): preparazione, revisione e seduta si chiudono dalla relazione
  ...BOARD_CLOSED_BY_OBJECT,
  // Iniziative e valore (0045): decisioni, rilevazioni e misure si fanno dalla scheda dell'iniziativa
  ...INITIATIVE_CLOSED_BY_OBJECT,
};
const LABELS_BY_CATEGORY: Record<string, Record<string, string>> = {
  incident_not_incident: { approve: 'Confermo: non è un incidente', reject: 'È un incidente: prosegui' },
  severity_downgrade: { approve: 'Autorizza la gravità più bassa', reject: 'Mantieni la gravità' },
  containment_confirmation: { approve: 'Confermo: il danno è sotto controllo', request_integration: 'Serve una misura diversa' },
  containment_ratification: { approve: 'Ratifica', restrict_scope: 'Sostituisci con una misura più leggera', reject: 'Revoca' },
  obligation_exclusion: { approve: 'Confermo: non è dovuta', reject: 'È dovuta' },
  action_postponement: { approve: 'Concedi il rinvio', reject: 'Respingi il rinvio' },
  action_review: { approve: 'Decidi il riesame' },
  incident_policy: { approve: 'Approva la politica', reject: 'Respingi' },
  // MVP 2, tappa 2
  penalty_waiver: { approve: 'Approva la rinuncia alla penale', reject: 'Respingi: la penale va decisa' },
  plan_escalation: { approve: 'Prosegui il rientro', reject: 'Avvia l’uscita' },
  // MVP 2, Sorveglianza umana
  oversight_approval: APPROVAL_LABELS,
  // MVP 2, Verifiche indipendenti
  audit_plan_approval: PLAN_ACTION_LABELS,
};
const completeBody = z.object({ rationale: z.string().trim().max(5000).optional() }).strict();

const plural = (n: number) => (n === 1 ? '1 condizione non soddisfatta' : `${n} condizioni non soddisfatte`);

async function loadTaskOr404(db: Executor, tenantId: string, rawId: unknown): Promise<TaskRow> {
  const id = pathId(rawId, 'Attività');
  const [t] = await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, id)));
  if (!t) throw notFound('Attività');
  return t;
}

async function taskItems(db: Tx, p: Principal, list: TaskRow[]) {
  const ctx = await taskContexts(db, p.tenantId, list);
  const names = await userNames(db, p.tenantId);
  // 0.9.2: fornitore e contesto leggibile per le attività del presidio Fornitori
  const vrefs = await vendorTaskRefs(db, p.tenantId, list);
  // MVP 2, Verifiche indipendenti: piano e verifiche dei passi (non sono workflow a definizioni)
  const auWorld = list.some((t) => t.module === 'assurance') ? await loadAssuranceWorld(db, p.tenantId) : null;
  const out = [];
  for (const t of list) {
    const c = ctx.get(t.id)!;
    const vref = vrefs.get(t.id);
    // MVP 2, Sorveglianza umana: il percorso del punto decisionale (4 passi) non è un workflow a definizioni
    const ov = oversightTaskFields(t) ?? (t.module === 'assurance' ? assuranceTaskFields(auWorld, t) : null);
    const au = t.module === 'assurance' ? assuranceTaskFields(auWorld, t) : null;
    let unmet = 0;
    if (t.kind === 'decision' && t.status === 'open') {
      const g = await evaluateTaskGate(db, p.tenantId, t, p.userId);
      unmet = g.conditions.filter((x) => !x.satisfied).length;
    }
    out.push({
      id: t.id,
      kind: t.kind,
      category: t.category,
      // 0.6.1: sessione del Wizard dell'attività (esame, possibile uso vietato, avviso, rimando), anche senza impiego collegato
      wizardSessionId: t.category.startsWith('wizard') && t.resolvesCondition?.startsWith('wizard:') ? t.resolvesCondition.slice(7) : null,
      module: t.module,
      // segnalazione del frontend: mai segnaposto vuoti nei titoli composti (vale un titolo generico)
      title: cleanTitle(t.title) ?? genericTaskTitle(t),
      summaryTitle: t.summaryTitle ? cleanTitle(t.summaryTitle) ?? genericTaskTitle(t) : null,
      context: vref?.context ?? c.context,
      note: t.note ?? (unmet ? plural(unmet) : null),
      // giro 18 (voce 6): che cosa succede se resta ferma, anche per le attività che non sono decisioni
      consequenceIfIgnored: t.status === 'open' ? consequenceOf(t) : null,
      dueDate: t.dueDate,
      status: t.status,
      outcome: t.outcome,
      systemId: t.systemId,
      systemName: c.systemName,
      workflowId: ov?.workflowId ?? t.workflowInstanceId,
      workflowType: ov?.workflowType ?? c.workflowType,
      currentStep: ov?.currentStep ?? (c.stepIndex !== null ? c.stepIndex + 1 : null),
      totalSteps: ov?.totalSteps ?? c.totalSteps,
      stepLabel: ov?.stepLabel ?? c.stepLabel,
      unmetConditions: unmet,
      assigneeId: t.assigneeId,
      assigneeName: t.assigneeId ? names.get(t.assigneeId) ?? null : null,
      // T-194: «manca chi può farlo» (persona disattivata, nessuno ammesso al suo posto) e che cosa serve
      assigneeMissing: (() => {
        const m = t.status === 'open' ? missingOf(t.facts) : null;
        return m ? { reason: m.value.split('. Serve: ')[0], need: m.value.split('Serve: ')[1] ?? null } : null;
      })(),
      requestedByName: t.requestedBy ? names.get(t.requestedBy) ?? null : null,
      createdAt: iso(t.createdAt),
      // giro 18 (voce 7): per le proposte di riduzione della tutela, quando sono state proposte («proposta il …»)
      submittedAt: (PROPOSED_REDUCTIONS as readonly string[]).includes(t.category) ? iso(t.createdAt) : null,
      // giro 18 (voce 12): riduzione della tutela in sospeso: che cosa vale nel frattempo, che cosa resta se decade, esito in parole
      reduction: REDUCTION_TEXTS[t.category] ? { ...REDUCTION_TEXTS[t.category], outcomeText: reductionOutcomeText(t.category, t.outcome) } : null,
      completedAt: iso(t.completedAt),
      // MVP 2 (0.7.0): scadenza come istante e oggetto dell'attività
      dueAt: iso(t.dueAt),
      incidentId: t.subjectType === 'incident' ? t.subjectId : null,
      actionId: t.subjectType === 'action' ? t.subjectId : null,
      obligationId: t.resolvesCondition?.startsWith('obligation:') ? t.resolvesCondition.slice(11) : null,
      // MVP 2, tappa 2 (0.9.0): oggetto dell'attività nel presidio Fornitori
      // 0.9.2: valorizzato anche per verifica, contestazione e contratto (fornitore dell'oggetto)
      vendorId: vref?.vendorId ?? (t.subjectType === 'vendor' ? t.subjectId : null),
      vendorAssessmentId: t.subjectType === 'vendor_assessment' ? t.subjectId : null,
      vendorDisputeId: t.subjectType === 'vendor_dispute' ? t.subjectId : null,
      contractId: t.subjectType === 'contract' ? t.subjectId : null,
      // usi non autorizzati (shadow-0.1.0, SH.7): caso o bisogno raccontato dell'attività
      shadowCaseId: t.subjectType === 'shadow_ai_case' ? t.subjectId : null,
      shadowNeedId: t.subjectType === 'shadow_ai_need' ? t.subjectId : null,
      // iniziative e valore (ini-0.1.0): l'iniziativa dell'attività (la scheda dove si fa il lavoro)
      initiativeId: t.subjectType === 'initiative' ? t.subjectId : null,
      // MVP 2, Sorveglianza umana (S.7)
      decisionPointId: (ov as { decisionPointId?: string | null } | null)?.decisionPointId ?? null,
      // MVP 2, Verifiche indipendenti (V.8)
      auditPlanId: au?.auditPlanId ?? null,
      auditEngagementId: au?.auditEngagementId ?? null,
      auditFindingId: au?.auditFindingId ?? null,
      // Relazione al vertice (0041)
      boardReportId: t.subjectType === 'board_report' ? t.subjectId : null,
    });
  }
  return out;
}

function normalizeConditions(items: z.infer<typeof conditionItem>[] | undefined): string[] {
  return (items ?? [])
    .map((c) => (typeof c === 'string' ? c : (c.text ?? c.label ?? '').trim()))
    .filter((s) => s.length > 0);
}

export async function taskRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/tasks', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const { filter, limit, cursor } = parse(listQuery, req.query);
      const base = eq(tasks.tenantId, p.tenantId);
      let where;
      // giro 24 (T-230): «manca una persona ammessa» senza destinatario compare tra le cose da fare di ogni ruolo di governo
      const mine = UNASSIGNED_MISSING_ROLES.includes(p.role) ? or(eq(tasks.assigneeId, p.userId), and(isNull(tasks.assigneeId), inArray(tasks.category, ['decider_missing', 'credentials_handover']))) : eq(tasks.assigneeId, p.userId);
      if (filter === 'todo') where = and(base, eq(tasks.status, 'open'), mine);
      else if (filter === 'waiting')
        where = and(base, eq(tasks.status, 'open'), eq(tasks.requestedBy, p.userId), or(isNull(tasks.assigneeId), ne(tasks.assigneeId, p.userId)));
      else
        where = and(base, inArray(tasks.status, ['done', 'cancelled']), or(eq(tasks.assigneeId, p.userId), eq(tasks.completedBy, p.userId)));
      // le attività dei presidi non attivi non compaiono
      const modules = [...(await activeModules(db, p.tenantId))];
      const scoped = and(where, inArray(tasks.module, modules));
      const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(tasks).where(scoped);
      const offset = cursor ? Number(cursor) : 0;
      // prima ciò che richiede una decisione, poi per scadenza: nessuna decisione finisce in fondo a un elenco lungo
      const order =
        filter === 'done'
          ? [desc(tasks.completedAt), asc(tasks.id)]
          : [sql`case when ${tasks.kind} = 'decision' then 0 else 1 end`, sql`${tasks.dueDate} asc nulls last`, asc(tasks.createdAt), asc(tasks.id)];
      const rows = await db.select().from(tasks).where(scoped).orderBy(...order).limit(limit).offset(offset);
      reply.header('X-Total-Count', String(total));
      if (offset + rows.length < total) reply.header('X-Next-Cursor', String(offset + rows.length));
      return taskItems(db, p, rows);
    }),
  );

  app.get('/tasks/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const t = await loadTaskOr404(db, p.tenantId, (req.params as any).id);
      // T-107: un'attività di un oggetto non visibile (incidente nascosto, azione altrui…) non esiste per chi chiede
      if (!(await canSeeTask(db, p, t))) throw notFound('Attività');
      const [item] = await taskItems(db, p, [t]);
      const gate = await evaluateTaskGate(db, p.tenantId, t, p.userId);
      let workflow = null;
      if (gate.inst) {
        const v = await describeWorkflow(db, p.tenantId, gate.inst, p.userId);
        workflow = {
          id: v.id,
          type: v.type,
          name: v.name,
          status: v.status,
          startedAt: v.startedAt,
          startedByName: v.startedByName,
          currentStep: v.currentStep,
          totalSteps: v.totalSteps,
          steps: v.steps,
          blockers: v.blockers,
        };
      } else if (t.module === 'assurance') {
        workflow = (assuranceTaskFields(await loadAssuranceWorld(db, p.tenantId), t)?.workflow ?? null) as typeof workflow;
      } else if (t.subjectType === 'decision_point' && t.subjectId) {
        const point = await loadPoint(db, p.tenantId, t.subjectId);
        workflow = point ? (oversightWorkflowOf(point, await userNames(db, p.tenantId)) as typeof workflow) : null;
      }
      const moduleActive = (await activeModules(db, p.tenantId)).has(t.module);
      let allowedActions: string[] = [];
      if (t.status === 'open' && moduleActive) {
        if (t.kind === 'decision') {
          if (t.assigneeId === p.userId) {
            const declared = gate.step ? Object.keys(gate.step.actions ?? {}) : t.allowedActions ?? [];
            allowedActions = DECISION_ACTIONS.filter((a) => declared.includes(a));
            // T-180: approvazione custodita dal CAIO (manca una persona ammessa): solo «rimanda alla progettazione»
            if (isCustodianTask(t)) allowedActions = allowedActions.filter((a) => CUSTODIAN_ACTIONS.includes(a));
          }
        } else if (t.kind === 'action' && !CLOSED_BY_OBJECT[t.category]) {
          const def = gate.inst ? await loadDefinitionById(db, p.tenantId, gate.inst.definitionId) : null;
          const step = def?.steps.find((s) => s.key === t.stepKey);
          const can = decideTaskAct(t, p, 'complete', step?.allowedRoles ?? []).allowed;
          if (can) allowedActions = ['complete'];
        }
      }
      // MVP 2 (0.7.0): etichette dei pulsanti, motivi codificati, esiti del riesame
      const stepDef = gate.step;
      const actionLabels = (stepDef?.actionLabels as Record<string, string> | undefined) ?? LABELS_BY_CATEGORY[t.category] ?? MVP3_ACTION_LABELS[t.category] ?? {};
      const reasonCodes = stepDef?.requireReasonCodeOn?.length ? REASON_CODES[t.category] ?? [] : [];
      const outcomes = t.category === 'action_review' ? REVIEW_OUTCOMES : [];
      // con il presidio Navigator spento le proposte non compaiono nemmeno nel dettaglio (T-73)
      const props = (await activeModules(db, p.tenantId)).has('navigator')
        ? await db
            .select()
            .from(proposals)
            .where(and(eq(proposals.tenantId, p.tenantId), eq(proposals.taskId, t.id)))
        : [];
      const conditions = gate.conditions.map((c) => ({
        key: c.key,
        label: c.label,
        satisfied: c.satisfied,
        waivable: c.waivable,
        detail: c.detail,
        evidenceId: c.evidenceId,
      }));
      return {
        ...item,
        consequenceIfIgnored: consequenceOf(t),
        // giro 18 (voce 9): sollecito (quando, quante volte, se chi guarda può sollecitare e da quando)
        ...(await nudgeView(db, p, t)),
        // giro 19 (T-210): chi ha l'attività ha il ruolo da poco → «ha questo ruolo dal …, nominato da …»
        assigneeRoleNote: t.assigneeId ? (await recentRoleNote(db, p.tenantId, t.assigneeId))?.text ?? null : null,
        facts: t.facts,
        evidenceId: t.evidenceId,
        controlId: t.controlId,
        workflow,
        conditions,
        gateSatisfied: conditions.every((c) => c.satisfied),
        moduleActive,
        allowedActions,
        actionLabels,
        reasonCodes,
        outcomes,
        escalationLevel: t.escalationLevel,
        proposals: props.map(proposalView),
        // dichiarazione da verificare, con campi, valori e obblighi in parole semplici
        declaration:
          t.category === 'profile_declaration'
            ? await declarationView(
                db,
                p.tenantId,
                (await db
                  .select()
                  .from(profileDeclarations)
                  .where(and(eq(profileDeclarations.tenantId, p.tenantId), eq(profileDeclarations.taskId, t.id))))[0] ?? null,
              )
            : null,
      };
    }),
  );

  /**
   * giro 18 (voce 9): sollecita chi ha in carico l'attività. Chi aspetta (chi l'ha chiesta o proposta, il responsabile
   * dell'impiego) o chi governa (CAIO, Compliance); limiti per attività, per persona e giornaliero (domain/nudge.ts).
   */
  app.post('/tasks/:id/nudge', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const t = await loadTaskOr404(db, p.tenantId, (req.params as any).id);
      if (!(await canSeeTask(db, p, t))) throw notFound('Attività');
      // giro 19 (T-213): niente messaggio libero — solo una delle frasi predefinite (per chiave o per testo identico)
      const body = parse(z.object({ messageKey: z.enum(Object.keys(NUDGE_PHRASES) as [string, ...string[]]).optional(), message: z.string().trim().max(300).optional() }).strict(), req.body ?? {});
      const key = body.messageKey ?? (body.message ? Object.entries(NUDGE_PHRASES).find(([, v]) => v === body.message)?.[0] : undefined);
      if (body.message && !key) throw validationError('Il sollecito usa una delle frasi predefinite (messageKey): il messaggio libero non è ammesso', { field: 'message', allowed: NUDGE_PHRASES });
      const r = await nudgeTask(db, p, t, key ?? null);
      reply.status(201);
      return r;
    }),
  );

  /**
   * audit-0.10.2: via d'uscita motivata dal tetto delle riduzioni ripetute (T-207). `taskId`: una delle proposte non
   * approvate (es. `details.lastTaskId` del 409 REDUCTION_REPEAT_LIMIT). Chi governa, mai chi ha proposto (SoD-RED-3).
   */
  app.post('/reductions/reopen', async (req) =>
    withDenialAudit(deps, req, { type: 'tenant', id: '00000000-0000-0000-0000-000000000000' }, () =>
      deps.tx(req, async (db, p) => {
        const body = parse(z.object({ taskId: z.string().uuid(), rationale: zRationale.pipe(z.string().min(20, 'Motivazione di almeno 20 caratteri: qual è il fatto nuovo')) }).strict(), req.body);
        const t = await loadTaskOr404(db, p.tenantId, body.taskId);
        if (!(await canSeeTask(db, p, t))) throw notFound('Attività');
        return reopenReduction({ db, tenantId: p.tenantId, actor: p }, body.taskId, body.rationale);
      }),
    ),
  );

  app.post('/tasks/:id/decision', async (req) => {
    const taskId = pathId((req.params as any).id, 'Attività');
    return withDenialAudit(deps, req, { type: 'task', id: taskId }, () =>
      deps.tx(req, async (db, p) => {
        const t = await loadTaskOr404(db, p.tenantId, taskId);
        if (!(await canSeeTask(db, p, t))) throw notFound('Attività');
        const body = parse(decisionBody, req.body);
        // giro 19 (corsa tra cambio di ruolo e decisione): la riga di chi decide si blocca in condivisione PRIMA
        // dell'attività (stesso ordine del cambio di ruolo: prima la persona, poi le attività). Se il ruolo è cambiato
        // dopo l'apertura della richiesta, si decide di nuovo con il ruolo nuovo: 409 ROLE_CHANGED, niente con il vecchio.
        const [me] = (await db.execute(sql`select role::text as role, active from users where tenant_id = ${p.tenantId} and id = ${p.userId} for share`)).rows as { role: string; active: boolean }[];
        if (!me?.active || me.role !== p.role) throw conflict('ROLE_CHANGED', 'Il tuo ruolo è cambiato mentre decidevi: ricarica la pagina; la decisione non è stata registrata');
        await assertModuleActive(db, p.tenantId, t.module);
        // esito del riesame: obbligatorio con `approve` sul riesame di un'azione, vietato altrove
        const isReview = t.category === 'action_review';
        if (isReview && body.action === 'approve' && !body.outcome) throw validationError('Indica l’esito del riesame: riformulare, dotare di risorse o ritirare', { field: 'outcome' });
        if (!isReview && (body.outcome || body.newTitle || body.newClosureCriterion || body.newExpectedEvidence || body.newDueDate)) {
          throw validationError('Campi del riesame non previsti per questa decisione', { field: 'outcome' });
        }
        const out = await decide({ db, tenantId: p.tenantId, actor: p }, taskId, {
          action: body.action,
          rationale: body.rationale,
          conditions: normalizeConditions(body.conditions),
          reasonCode: body.reasonCode,
          outcome: body.outcome,
          extra: { newDueDate: body.newDueDate, newTitle: body.newTitle, newClosureCriterion: body.newClosureCriterion, newExpectedEvidence: body.newExpectedEvidence },
        });
        // giro 19 (T-210, regola 4): chi decide con un ruolo avuto da meno di ROLE_RECENT_DAYS giorni → annotazione visibile
        const note = await recentRoleNote(db, p.tenantId, p.userId);
        if (note) {
          await recordEvent(db, p, p.tenantId, {
            action: 'task.decided_by_recent_appointee',
            entityType: 'task',
            entityId: taskId,
            systemId: t.systemId,
            summary: `«${t.title}»: decisione presa da chi ha il ruolo da poco. ${note.text}`.slice(0, 1000),
            rationale: null,
            before: null,
            after: { roleSince: note.since, appointedBy: note.byNames, action: body.action },
          });
          return { ...(out as object), deciderRoleNote: note.text };
        }
        return out;
      }),
    );
  });

  app.post('/tasks/:id/complete', async (req) =>
    deps.tx(req, async (db, p) => {
      const t = await loadTaskOr404(db, p.tenantId, (req.params as any).id);
      // T-107: un'attività di un oggetto non visibile (incidente nascosto, azione altrui…) non esiste per chi chiede
      if (!(await canSeeTask(db, p, t))) throw notFound('Attività');
      const body = parse(completeBody, req.body);
      await assertModuleActive(db, p.tenantId, t.module);
      if (CLOSED_BY_OBJECT[t.category] && t.status === 'open') throw conflict('COMPLETE_FROM_OBJECT', CLOSED_BY_OBJECT[t.category]);
      return completeTask({ db, tenantId: p.tenantId, actor: p }, t.id, body.rationale?.length ? body.rationale : null);
    }),
  );
}
