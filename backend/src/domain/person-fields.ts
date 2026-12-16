/**
 * Registro dichiarativo dei campi persona (rimedio strutturale, audit-0.6.0 / sorv-0.3.2).
 *
 * Ogni campo che nomina una persona — nei corpi e nei parametri delle rotte (schemi zod) e nelle colonne del database
 * che puntano a `users(id)` o hanno un nome «di persona» — è elencato qui con il DOVERE che crea e la REGOLA che vi si
 * applica. Il test `test/person-fields.test.ts` scandisce da solo sorgenti e catalogo del database e fallisce se un
 * campo manca: un campo nuovo non può nascere senza regola.
 *
 * I campi che creano un dovere controllato (`operational`, `verification`, `decision`) si assegnano SOLO con
 * `assignField(db, tenant, chiave, persona, { systemId, origin })` del punto unico (`policy.ts`), che legge il dovere da
 * qui. Gli identificativi che non sono persone (impieghi, documenti, …) sono elencati a parte per nome; un nome «di
 * persona» non può stare tra loro.
 */
import type { Duty } from './policy.js';

export type PersonFieldEntry = { duty: Duty; field: string; what: string; rule: string };

/** Regole, una volta sola (il registro le richiama per codice). */
export const RULES = {
  ASSIGN: 'policy.assignable — SoD-AUD-6: un auditor non riceve doveri operativi (400 AUDITOR_NOT_ASSIGNABLE); SoD-AUD-7: chi conduce o è in squadra (anche solo invitato) di una verifica aperta, sospesa o pianificata sull’impiego no (409 AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE, con chi l’ha messo in squadra, quando e come si scioglie)',
  VERIFY: 'policy.assignable (T-196) — un auditor verifica solo azioni nate da un rilievo di una verifica indipendente (altrimenti 400 AUDITOR_NOT_ASSIGNABLE); chi è in squadra di una verifica aperta sull’impiego no (409); più SoD-4: mai il responsabile dell’azione né chi gestisce l’incidente o il fornitore d’origine (403)',
  AUDIT_LEAD: 'conduce un auditor attivo, senza coinvolgimenti con l’impiego negli ultimi 24 mesi (SoD-AUD-1, 403 INDEPENDENCE_CONFLICT); il CAIO non conduce mai',
  AUDIT_TEAM: 'compone chi conduce, prima del lavoro sul campo; mai il vertice, mai chi è in conflitto (403 INDEPENDENCE_CONFLICT); la persona riceve un invito e può rifiutare entro la partenza; la toglie il CAIO non in conflitto, altrimenti il vertice, con motivazione (SoD-AUD-9, T-198)',
  AUDIT_SUBJECT: 'persona oggetto di una valutazione d’indipendenza: valuta il CAIO non in conflitto, altrimenti il vertice (SoD-AUD-1)',
  INVOLVEMENT: 'registro dei coinvolgimenti: su di sé conta subito; su altri nasce «proposto» e conta solo con la conferma di una seconda persona ammessa; la parte verificata non propone (SoD-AUD-5)',
  SESSION: 'atto proprio: il server scrive l’utente della sessione (mai un campo del corpo)',
  SERVER: 'scelta automatica del server con le regole del presidio (mai dal corpo)',
  FILTER: 'solo filtro di lettura: non crea doveri',
  CENSUS: 'censimento di MVP 3 (chi svolge davvero un ruolo): non crea doveri né coinvolgimenti sull’impiego (non è tra le fonti di DERIVED_SOURCES); regole di MVP 3 (indipendenza dalla persona, conferme a due)',
  QUALIFIER: 'qualificatori (DPO, …): valgono dopo la conferma di una seconda persona (T-115)',
  IDENTITY: 'collegamento persona ↔ utente: proposta confermata dall’utente indicato (T-132); non crea doveri',
  MVP3_ASSESSOR: 'chi ha condotto la verifica della competenza: fatto dichiarato, con l’indipendenza dalla persona di MVP 3 (funzione unica); non è fonte di coinvolgimenti sull’impiego',
  VENDOR_ASSESSOR: 'istruisce la verifica del fornitore: CAIO o Procurement, più policy.assignable sull’impiego (SoD-AUD-7)',
  RECIPIENT: 'destinatario di avvisi o titolare di credenziali: non crea doveri',
  HANDOFF: 'traccia dei passaggi di attività per la disattivazione (T-197): scritta dal server',
} as const;

const op = (field: string, what: string): PersonFieldEntry => ({ duty: 'operational', field, what, rule: RULES.ASSIGN });
const e = (duty: Duty, field: string, what: string, rule: string): PersonFieldEntry => ({ duty, field, what, rule });

/** Campi dei corpi, delle query e dei parametri delle rotte. Chiave: `file#radice.percorso` (vedi la scansione del test). */
export const ROUTE_PERSON_FIELDS: Record<string, PersonFieldEntry> = {
  // azioni
  'routes/actions.ts#createBody.ownerId': op('ownerId', 'responsabile di un’azione'),
  'routes/actions.ts#patchBody.ownerId': op('ownerId', 'responsabile di un’azione'),
  'routes/actions.ts#createBody.verifierId': e('verification', 'verifierId', 'verificatore dell’esito di un’azione', RULES.VERIFY),
  'routes/actions.ts#patchBody.verifierId': e('verification', 'verifierId', 'verificatore dell’esito di un’azione', RULES.VERIFY),
  'routes/actions.ts#POST /actions/:id/declare-done.verifierId': e('verification', 'verifierId', 'verificatore dell’esito di un’azione', RULES.VERIFY),
  'routes/actions.ts#GET /people.ownerId': e('readonly', 'ownerId', 'filtro delle persone selezionabili', RULES.FILTER),
  // impieghi
  'routes/systems.ts#editableFields.ownerId': op('ownerId', 'responsabile dell’impiego'),
  'routes/systems.ts#listQuery.ownerId': e('readonly', 'ownerId', 'filtro dell’elenco', RULES.FILTER),
  // incidenti
  'routes/incidents.ts#triageBody.incidentManagerId': op('incidentManagerId', 'gestione dell’incidente'),
  'routes/incidents.ts#assessBody.ownerId': op('ownerId', 'invio di una comunicazione dovuta'),
  // sorveglianza umana
  'routes/oversight.ts#assignmentBody.userId': op('userId', 'incarico di revisione delle decisioni'),
  'routes/oversight.ts#designBody.suspensionHolderId': op('suspensionHolderId', 'titolare della sospensione'),
  // verifiche indipendenti
  'routes/assurance.ts#decisionBody.ownerId': op('ownerId', 'responsabile dell’azione correttiva'),
  'routes/assurance.ts#engagementBody.leadAuditorId': e('audit', 'leadAuditorId', 'chi conduce la verifica', RULES.AUDIT_LEAD),
  'routes/assurance.ts#itemBody.leadAuditorId': e('audit', 'leadAuditorId', 'chi condurrà la verifica pianificata', RULES.AUDIT_LEAD),
  'routes/assurance.ts#teamBody.userId': e('audit', 'userId', 'membro della squadra', RULES.AUDIT_TEAM),
  'routes/assurance.ts#POST /audit/engagements/:id/team/:userId/remove:userId': e('audit', 'userId', 'membro tolto dalla squadra', RULES.AUDIT_TEAM),
  'routes/assurance.ts#POST /audit/engagements/:id/independence/:userId/assessment:userId': e('audit', 'userId', 'persona di cui si valutano i legami', RULES.AUDIT_SUBJECT),
  'routes/assurance.ts#involvementBody.userId': e('attribution', 'userId', 'persona del coinvolgimento registrato', RULES.INVOLVEMENT),
  // fornitori
  'routes/vendors.ts#vendorBody.relationshipOwnerId': op('relationshipOwnerId', 'referente del fornitore'),
  'routes/vendors.ts#vendorPatch.relationshipOwnerId': op('relationshipOwnerId', 'referente del fornitore'),
  'routes/vendors.ts#planBody.internalReferentId': op('internalReferentId', 'referente interno del piano di rientro'),
  'routes/vendors.ts#planPatch.internalReferentId': op('internalReferentId', 'referente interno del piano di rientro'),
  'routes/vendors.ts#assessmentBody.assessorId': e('operational', 'assessorId', 'istruttoria della verifica del fornitore', RULES.VENDOR_ASSESSOR),
  // MVP 3
  'mvp3/routes.ts#personRoleBody.personId': e('census', 'personId', 'persona censita in un ruolo', RULES.CENSUS),
  'mvp3/routes.ts#personRoleBody.newPerson.userId': e('census', 'userId', 'utente della persona censita', RULES.CENSUS),
  'mvp3/routes.ts#assessmentBody.assessorUserId': e('attribution', 'assessorUserId', 'chi ha condotto la verifica della competenza', RULES.MVP3_ASSESSOR),
  'mvp3/routes.ts#POST /mvp3/qualifiers.userId': e('attribution', 'userId', 'persona qualificata (DPO, …)', RULES.QUALIFIER),
  'mvp3/routes.ts#POST /people/persons/:id/link-user.userId': e('attribution', 'userId', 'utente collegato alla persona', RULES.IDENTITY),
  // relazione al vertice (0041): azioni decise dal vertice, create con le regole delle azioni (createAction)
  'routes/board-report.ts#outcomeBody.actions.ownerId': op('ownerId', 'responsabile di un’azione decisa dal vertice'),
  'routes/board-report.ts#outcomeBody.actions.verifierId': e('verification', 'verifierId', 'verificatore di un’azione decisa dal vertice', RULES.VERIFY),
};

/**
 * Identificativi delle rotte che NON nominano persone (impieghi, documenti, oggetti). Per nome del campo; un nome «di
 * persona» qui è vietato dal test.
 */
export const NON_PERSON_ID_FIELDS = new Set([
  'actionId', 'applicationId', 'contractId', 'controlId', 'documentId', 'documentIds', 'evidenceDocumentId', 'evidenceDocumentIds', 'incidentId',
  'originId', 'originRef', 'planItemId', 'proposalDocumentId', 'replacesSystemId', 'requestId', 'roleProfileId', 'slaId', 'slaMeasurementId',
  'systemId', 'systemIds', 'targetRoleProfileIds', 'vendorEventId', 'vendorId',
  'taskId', // audit-0.10.2: POST /reductions/reopen — una proposta (attività), non una persona
  'reportId', 'sourceId', // relazione al vertice (0041): la relazione e l'oggetto d'origine di una richiesta (contratto, piano)
  'orgUnitId', 'alternativeSystemId', // usi non autorizzati (0042): un'area dell'organizzazione e un impiego del catalogo
  'initiativeId', 'benefitId', 'correctsId', 'systemsToConsiderRetiring', // iniziative e valore (0045): un'iniziativa, un beneficio, la riga di costo rettificata, impieghi di cui valutare il ritiro
]);

/** Colonne del database verso `users(id)` (o dal nome «di persona»). Chiave: `tabella.colonna`. */
const C = (duty: Duty, rule: string, what = ''): PersonFieldEntry => ({ duty, field: '', what, rule });
const SESS = C('attribution', RULES.SESSION);
const SRV = C('server', RULES.SERVER);
export const COLUMN_PERSON_FIELDS: Record<string, PersonFieldEntry> = {
  // doveri controllati dal punto unico (e dalla rete di sicurezza can_assign della migrazione 0025)
  'actions.owner_id': C('operational', RULES.ASSIGN, 'responsabile di un’azione'),
  'actions.verifier_id': C('verification', RULES.VERIFY, 'verificatore dell’esito di un’azione'),
  'ai_systems.owner_id': C('operational', RULES.ASSIGN, 'responsabile dell’impiego'),
  'incidents.incident_manager_id': C('operational', RULES.ASSIGN, 'gestione dell’incidente'),
  'notification_obligations.owner_id': C('operational', RULES.ASSIGN, 'invio di una comunicazione dovuta'),
  'oversight_assignments.user_id': C('operational', RULES.ASSIGN, 'incarico di revisione delle decisioni'),
  'decision_points.suspension_holder_id': C('operational', RULES.ASSIGN, 'titolare della sospensione'),
  'vendors.relationship_owner_id': C('operational', RULES.ASSIGN, 'referente del fornitore'),
  'vendor_remediation_plans.internal_referent_id': C('operational', RULES.ASSIGN, 'referente interno del piano di rientro'),
  'vendor_assessments.assessor_id': C('operational', RULES.VENDOR_ASSESSOR, 'istruttoria della verifica del fornitore'),
  'audit_evidence_requests.assignee_id': C('operational', RULES.ASSIGN + ' (scelta del server: responsabile dell’impiego o CAIO)', 'risposta a una richiesta di prove'),
  'controls.owner_id': C('operational', RULES.ASSIGN + ' (scelta del server al momento della creazione del controllo)', 'responsabile di un controllo'),
  // lavoro di verifica
  'audit_engagements.lead_auditor_id': C('audit', RULES.AUDIT_LEAD),
  'audit_plan_items.lead_auditor_id': C('audit', RULES.AUDIT_LEAD),
  'audit_engagement_members.user_id': C('audit', RULES.AUDIT_TEAM),
  'audit_engagement_members.removed_by': C('decision', 'SoD-AUD-9: CAIO non in conflitto, altrimenti il vertice (policy.decide team.remove)'),
  'audit_independence_assessments.user_id': C('audit', RULES.AUDIT_SUBJECT),
  'audit_independence_declarations.user_id': C('attribution', RULES.SESSION + ' (la persona dichiara per sé)'),
  'audit_involvement_contests.user_id': C('attribution', RULES.SESSION + ' (la persona contesta per sé)'),
  'audit_involvements.user_id': C('attribution', RULES.INVOLVEMENT),
  'audit_engagements.cancelled_by': C('decision', 'SoD-AUD-8: CAIO non in conflitto, altrimenti il vertice (policy.decide engagement.cancel; trigger audit_can_cancel)'),
  // giro 19 (T-210): nomine dei ruoli di governo in due persone (domain/role-governance.ts)
  'role_proposals.target_user_id': C('attribution', 'persona interessata da una proposta di nomina, revoca o flag di amministratore: la propone un amministratore, vale solo con la conferma di una seconda persona (confirmersOf); non crea doveri'),
  'role_proposals.proposed_by': C('attribution', RULES.SESSION + ' (l’amministratore che propone)'),
  'role_proposals.decided_by': C('decision', 'seconda persona ammessa (confirmersOf): altro amministratore o vertice, mai chi propone né la persona interessata (CHECK nel database)'),
  // giro 29: opzione «governo rigoroso degli accessi»
  'tenants.strict_access_changed_by': C('attribution', RULES.SESSION + ' (l’amministratore che l’ha accesa, o chi ha confermato o liberato lo spegnimento); lo scrivono agh_set_strict_access (accensione) e agh_access_mode_close (spegnimento, giro 30), mai un corpo di richiesta'),
  'access_mode_proposals.proposed_by': C('attribution', RULES.SESSION + ' (l’amministratore che propone di spegnere il governo rigoroso degli accessi)'),
  'access_mode_proposals.decided_by': C('decision', 'seconda persona ammessa (confirmersOf): altro amministratore o vertice libero, mai chi propone; nulla se annullata da chi propone o liberata dopo l’attesa'),
  'role_proposals.released_to':C('attribution', 'chi ha proposto e, dopo l’attesa di 72 ore senza una terza persona, ha ricevuto il collegamento (T-218); lo scrive il server, mai un corpo di richiesta; diventa origine della persona interessata'),
  // giro 20 (T-215): origini di un account (domain/origins.ts), sola aggiunta tramite agh_record_origin
  'account_origins.user_id': C('attribution', 'account di cui si registra l’origine; scritto dal server (recordOrigin), non crea doveri'),
  'account_origins.origin_user_id': C('attribution', 'chi ha messo le mani su credenziali o ruolo dell’account (creazione, invito, reimpostazione, nomina): scritto dal server dalla sessione, fonda le esclusioni per origine (withInheritedParties)'),
  'role_appointments.user_id': C('attribution', 'nomina registrata (sola aggiunta) dopo la conferma o con il periodo di attesa; non crea doveri, fonda le parti in causa ereditate (withInheritedParties)'),
  // compiti e avvisi
  'tasks.assignee_id': C('server', RULES.SERVER + '; la persona disattivata e riattivata riprende le attività non lavorate (T-197)'),
  'tasks.assessed_by': SRV,
  'tasks.completed_by': SESS,
  'tasks.requested_by': SESS,
  'task_handoffs.from_user_id': C('server', RULES.HANDOFF),
  'duty_assignments.user_id': C('server', 'istantanea del dovere all’assegnazione (T-199): scritta solo dal trigger del database, in sola aggiunta; la deduzione dei coinvolgimenti la legge'),
  'duty_assignments.assigned_by': SESS,
  'decision_point_approvals.approved_by': C('decision', 'SoD-OVS-2: scritta solo da record_point_approval (funzione del database che controlla chi approva)'),
  'audit_engagement_members.responded_by': C('attribution', RULES.SESSION + ' (il database impone che sia la persona invitata)'),
  'task_handoffs.to_user_id': C('server', RULES.HANDOFF),
  'notifications.user_id': C('readonly', RULES.RECIPIENT),
  // invio delle e-mail (migrazione 0043): destinatario scritto dal server (avviso o collegamento della persona stessa)
  'email_outbox.user_id': C('readonly', RULES.RECIPIENT + ' (e-mail in coda d’uscita, scritta dal server dal destinatario dell’avviso o dalla persona del collegamento)'),
  'notification_preferences.user_id': C('readonly', RULES.RECIPIENT + ' (preferenze della persona stessa, scritte dalla sua sessione)'),
  'auth_accounts.user_id': C('readonly', RULES.RECIPIENT),
  'auth_accounts.email_chosen_by': C('attribution', 'chi ha scelto l’indirizzo e-mail dell’account (chi l’ha creato con POST /users): scritto dal server dalla sessione; finché la persona non conferma l’indirizzo, un collegamento per e-mail fa origine verso di lui (giro 24, T-231)'),
  'auth_challenges.user_id': C('readonly', RULES.RECIPIENT),
  'auth_recovery_codes.user_id': C('readonly', RULES.RECIPIENT),
  'auth_sessions.user_id': C('readonly', RULES.RECIPIENT),
  'auth_tokens.user_id': C('readonly', RULES.RECIPIENT),
  'auth_tokens.created_by': SESS,
  'auth_tokens.code_holder_id': C('readonly', RULES.RECIPIENT + ' (chi riceve il codice di attivazione di una consegna divisa: scritto dal server da chi ha proposto, giro 27, T-235)'),
  // MVP 3
  'persons.user_id': C('census', RULES.IDENTITY),
  'persons.possible_user_id': C('server', RULES.SERVER + ' (somiglianza del nome, solo segnalazione)'),
  'person_link_proposals.user_id': C('census', RULES.IDENTITY),
  'mvp3_user_qualifiers.user_id': C('attribution', RULES.QUALIFIER),
  'learning_assessments.assessor_user_id': C('attribution', RULES.MVP3_ASSESSOR),
  'learning_assessment_confirmations.confirmer_user_id': C('server', RULES.SERVER + ' (conferma a due di MVP 3)'),
  'role_qualifications.user_id': C('census', RULES.CENSUS),
  'oversight_contributions.user_id': SESS,
  'audit_events.actor_id': SESS,
  // persone del censimento di MVP 3 (tabella persons, non utenti): non creano doveri sugli impieghi
  'person_roles.person_id': C('census', RULES.CENSUS),
  'person_link_proposals.person_id': C('census', RULES.IDENTITY),
  'learning_assessments.person_role_id': C('census', RULES.CENSUS),
  'qualification_grant_requests.person_role_id': C('census', RULES.CENSUS),
  'qualifications.person_role_id': C('census', RULES.CENSUS),
  'training_participations.person_role_id': C('census', RULES.CENSUS),
  // registri tecnici della persona stessa (scritti dal server)
  'security_events.user_id': C('readonly', 'registro di sicurezza: la persona a cui si riferisce l’evento (scritto dal server, non assegna nulla)'),
  // usi non autorizzati (0042). Chi SEGNALA non ha colonne: la sola eccezione è `reporter_id` del canale «dalle spese»
  // (vincolo del database: valorizzata solo con channel = 'expense_claim'), segnalazione nominativa di Procurement.
  'shadow_org_units.responsible_id': C('readonly', 'responsabile dell’area nel registro delle aree: lo mantiene l’organizzazione (agh_app lo legge soltanto); fonda le parti in causa del caso (shadowParties), non assegna nulla da sé'),
  'shadow_ai_reports.reporter_id': C('attribution', RULES.SESSION + ' (solo segnalazione «dalle spese» di Procurement; mai per le anonime e le nominative, vincolo del database)'),
  'shadow_ai_cases.source_uploaded_by': C('attribution', RULES.SESSION + ' (Security che carica la rilevazione tecnica; non firma, SoD-SH-2)'),
  'shadow_ai_cases.source_hr_signed_by': C('attribution', RULES.SESSION + ' (firma HR della verifica della fonte, dal punto unico decideShadowAct)'),
  'shadow_ai_cases.source_dpo_signed_by': C('attribution', RULES.SESSION + ' (firma del DPO della verifica della fonte, dal punto unico decideShadowAct)'),
  'shadow_ai_cases.block_proposed_by': C('attribution', RULES.SESSION + ' (chi propone il blocco tecnico; non lo decide, SoD-SH-4)'),
  'shadow_ai_cases.block_decided_by': C('attribution', RULES.SESSION + ' (chi decide il blocco, scelto da pickShadowAssignee)'),
  'shadow_ai_cases.need_described_by': C('attribution', RULES.SESSION + ' (chi descrive il bisogno)'),
  'shadow_ai_cases.resolution_decided_by': C('attribution', RULES.SESSION + ' (chi decide l’esito, scelto da pickShadowAssignee; SoD-SH-1/5)'),
  'shadow_ai_cases.closed_by': C('attribution', RULES.SESSION + ' (chi chiude; SoD-SH-3)'),
  'shadow_ai_planes.assessed_by': C('attribution', RULES.SESSION + ' (chi valuta la tutela, assegnatario dell’attività)'),
  'shadow_ai_contributions.user_id': C('attribution', RULES.SESSION + ' (contributori in sola aggiunta: fondano SoD-SH-1/3)'),
  'shadow_ai_case_events.actor_id': C('attribution', RULES.SESSION + ' (vuoto per la piattaforma e per le segnalazioni)'),
  'shadow_ai_need_requests.answered_by': C('attribution', RULES.SESSION + ' (il CAIO che risponde)'),
  'shadow_ai_catalog_entries.proposed_by': C('attribution', RULES.SESSION + ' (chi propone la scheda del catalogo)'),
  'shadow_ai_catalog_entries.approved_by': C('attribution', RULES.SESSION + ' (Compliance diversa da chi propone: vincolo del database)'),
  'wizard_ai_budget_user.user_id': C('readonly', 'consumo dell’assistente della persona stessa (scritto dal server)'),
  'wizard_ai_calls.user_id': C('readonly', 'chiamate all’assistente della persona stessa (scritte dal server)'),
  // giro 18 (voce 9): solleciti — chi sollecita è l'utente della sessione; chi riceve è chi ha l'attività (scritto dal server)
  'task_nudges.from_user_id': C('attribution', RULES.SESSION + ' (chi sollecita)'),
  'task_nudges.to_user_id': C('readonly', RULES.RECIPIENT + ' (chi ha in carico l’attività sollecitata, letto dall’attività)'),
  // relazione al vertice (0041): revisore e decisore li sceglie il server (policy.pickBoardReviewer/pickBoardApprover)
  'board_reports.prepared_by': C('attribution', RULES.SESSION + ' (chi prepara la relazione)'),
  'board_reports.reviewer_id': C('server', RULES.SERVER + ' (SoD-BRD-1: CAIO se prepara Compliance e viceversa, mai chi prepara; CHECK nel database)'),
  'board_reports.approver_id': C('server', RULES.SERVER + ' (SoD-BRD-2: il vertice, altrimenti il CAIO che non ha preparato; CHECK nel database)'),
  'board_reports.approved_by': C('decision', 'SoD-BRD-2: solo il decisore indicato nella relazione, mai chi prepara (policy.decideBoardReportAct; CHECK nel database)'),
  'board_reports.returned_by': C('decision', 'SoD-BRD-1: solo il revisore indicato, mai chi prepara (policy.decideBoardReportAct; CHECK nel database)'),
  'board_report_versions.issued_by': C('decision', 'SoD-BRD-1: solo il revisore indicato, mai chi prepara (trigger agh_board_version_check)'),
  'board_decision_outcomes.decided_by': C('decision', 'SoD-BRD-2: solo il decisore indicato, mai chi prepara (trigger agh_board_outcome_check)'),
  'board_decision_requests.created_by': SESS,
  // iniziative e valore (0045): nessun corpo nomina persone; chi rileva, misura e decide lo ammette il punto unico
  'initiatives.proposed_by': C('attribution', RULES.SESSION + ' (chi propone l’iniziativa; parte in causa per SoD-INI-1…4)'),
  'initiative_costs.entered_by': C('attribution', RULES.SESSION + ' (chi scrive la riga di costo; non ne scrive la rettifica al ribasso, SoD-INI-5)'),
  'initiative_zero_reasons.entered_by': C('attribution', RULES.SESSION + ' (chi motiva una voce di costo a zero)'),
  'initiative_benefits.declared_by': C('attribution', RULES.SESSION + ' (chi dichiara il beneficio; non lo rileva né lo misura, SoD-INI-2/3; CHECK e trigger nel database)'),
  'initiative_benefits.baseline_recorded_by': C('attribution', RULES.SESSION + ' (chi rileva il valore di partenza, ammesso da policy.decideValueAct, SoD-INI-2)'),
  'initiative_benefits.edited_by': C('attribution', RULES.SESSION + ' (chi ha modificato il beneficio dopo la dichiarazione, in sola aggiunta: trigger nel database; diventa parte in causa, SoD-INI-2/3)'),
  'benefit_measurements.recorded_by': C('attribution', RULES.SESSION + ' (chi registra la misura, ammesso da policy.decideValueAct, SoD-INI-3)'),
  'value_settings.updated_by': C('attribution', RULES.SESSION + ' (il CAIO che rende più severe le impostazioni del valore)'),
  'initiative_decisions.decided_by': C('decision', 'SoD-INI-1/4: decide chi il punto unico ammette (policy.decideValueAct: mai una parte in causa con le origini, solo l’assegnatario scelto da pickInitiativeAssignee)'),
  // confronto (0049): nessun corpo nomina persone; `comparison_snapshots` non ha colonne verso users
  'comparison_references.proposed_by': C('attribution', RULES.SESSION + ' (chi imposta o propone il riferimento; parte in causa per SoD-CON-1)'),
  'comparison_references.decided_by': C('decision', 'SoD-CON-1, punto unico: solo l’assegnatario di comparison_reference_lowering, mai chi propone né le sue origini (policy.decideComparisonAct; CHECK e trigger nel database)'),
  // cultura e adesione (0047): nessun corpo nomina persone; l'autore di un'esperienza NON ha colonna (impronta HMAC per esperienza, `author_ref` testo)
  'experiences.checked_by': C('decision', 'SoD-CUL-1, punto unico: controlla solo l’assegnatario scelto a caso da policy.pickCultureChecker, mai l’autore né chi deriva da lui (policy.decideCultureAct)'),
  'culture_surveys.uploaded_by': C('attribution', RULES.SESSION + ' (HR che carica i risultati aggregati; non li pubblica, SoD-CUL-2)'),
  'culture_surveys.published_by': C('decision', 'SoD-CUL-2/4, punto unico: pubblicano CAIO o Compliance che non hanno caricato né derivano da chi ha caricato (policy.decideCultureAct; CHECK e trigger nel database)'),
  'culture_surveys.discarded_by': C('attribution', RULES.SESSION + ' (chi scarta un caricamento non pubblicato: chi l’ha fatto o il CAIO)'),
  'culture_settings.requested_by': C('attribution', RULES.SESSION + ' (CAIO o HR che chiedono di accendere il caricamento dei risultati)'),
  'culture_settings.decided_by': C('decision', 'punto unico: solo il DPO designato, mai chi ha chiesto né chi deriva da lui (policy.decideCultureAct; CHECK e trigger nel database)'),
  'culture_settings.disabled_by': C('attribution', RULES.SESSION + ' (chi spegne il caricamento dei risultati)'),
  // collegamenti con altri sistemi (0046): nessun corpo nomina persone; chi approva lo sceglie e lo ammette il punto unico
  'integration_connections.requested_by': C('attribution', RULES.SESSION + ' (l’amministratore che chiede il collegamento; parte in causa per SoD-COL-1)'),
  'integration_connections.last_change_by': C('attribution', RULES.SESSION + ' (chi ha cambiato per ultimo indirizzo o avvisi)'),
  'integration_connections.changed_by_all': C('attribution', RULES.SESSION + ' (tutti quelli che hanno chiesto o modificato, in sola aggiunta: trigger nel database; fondano SoD-COL-1)'),
  'integration_connections.revoked_by': C('attribution', RULES.SESSION + ' (chi scollega, SoD-COL-4)'),
  // giro 33: impostazioni dall'area amministrativa — chi le ha cambiate per ultimo (sempre la persona della sessione)
  'wizard_ai_tenant_keys.updated_by': C('attribution', RULES.SESSION + ' (l’amministratore di sistema che ha salvato o tolto la chiave dell’assistente)'),
  'tenant_mail_settings.updated_by': C('attribution', RULES.SESSION + ' (l’amministratore di sistema che ha impostato o tolto la posta in uscita)'),
  'integration_connections.approved_by': C('decision', 'SoD-COL-1, punto unico: solo l’assegnatario dell’attività integration_approval scelto da pickConnectionApprover, mai chi ha chiesto o modificato né le sue origini (policy.decideIntegrationAct; trigger nel database)'),
};
/** Colonne dal nome «di persona» che NON indicano una persona (verificato: non puntano a users). */
export const NON_PERSON_COLUMNS = new Set([
  'actions.replaced_by_id', // l'azione che sostituisce questa
  'person_link_proposals.user_task_id', // l'attività della proposta di collegamento
  'vendor_documents.owner_id', // l'oggetto a cui appartiene il documento (scopo + identificativo), non una persona
  'comparison_references.superseded_by', // il riferimento del confronto che sostituisce questo (0049), non una persona
]);
/** Colonne «chi ha fatto / chi ha deciso»: tutte atti propri registrati con l'utente della sessione. */
for (const k of [
  'wizard_sessions.closed_by', // giro 18: chi ha chiuso la sessione (atto proprio; per le scadenze d'ufficio resta vuoto)
  'reduction_reopenings.reopened_by', // audit-0.10.2: chi riapre il tetto (atto proprio, utente della sessione)
  'action_postponements.approved_by', 'action_postponements.requested_by', 'action_proofs.uploaded_by', 'actions.created_by', 'actions.declared_done_by', 'actions.risk_accepted_by', 'actions.verified_by',
  'audit_criterion_outcomes.assessed_by', 'audit_documents.uploaded_by', 'audit_engagement_members.added_by', 'audit_engagements.created_by', 'audit_evidence_requests.created_by', 'audit_findings.created_by',
  'audit_findings.decision_by', 'audit_independence_assessments.assessed_by', 'audit_involvements.decided_by', 'audit_involvements.recorded_by', 'audit_involvements.revocation_requested_by', 'audit_involvements.revoked_by',
  'audit_plans.approved_by', 'audit_plans.generated_by', 'decision_point_versions.approved_by', 'decision_points.approved_by', 'decision_points.designer_id', 'decision_points.proposer_id', 'decisions.decided_by',
  'evidence.reviewed_by', 'evidence.uploaded_by', 'import_batches.resolved_by', 'import_batches.uploaded_by', 'incident_containments.confirmed_by', 'incident_containments.decided_by', 'incident_containments.lifted_by',
  'incident_containments.ratified_by', 'incident_rca_versions.submitted_by', 'incident_rcas.author_id', 'incident_rcas.validated_by', 'incident_severity_revisions.authorised_by', 'incident_severity_revisions.requested_by',
  'incidents.classifier_id', 'incidents.not_incident_confirmed_by', 'incidents.not_incident_proposed_by', 'incidents.reporter_id', 'learning_assessment_annulments.annulled_by', 'learning_assessment_confirmations.decided_by',
  'learning_assessments.recorded_by', 'literacy_measures.created_by', 'mvp3_tenant_settings.updated_by', 'mvp3_user_qualifiers.confirmed_by', 'mvp3_user_qualifiers.granted_by', 'mvp3_user_qualifiers.revoked_by',
  'notification_obligations.approved_by', 'notification_obligations.proposed_by', 'oversight_assessments.assessed_by', 'oversight_assignments.created_by', 'oversight_documents.uploaded_by', 'oversight_metrics.imported_by',
  'oversight_settings.updated_by', 'oversight_time_bases.registered_by', 'person_link_proposals.proposed_by', 'person_link_proposals.second_decided_by', 'person_roles.created_by', 'persons.closed_by', 'persons.contested_by',
  'persons.created_by', 'persons.identity_cleared_by', 'profile_declarations.decided_by', 'profile_declarations.declared_by', 'proposals.resolved_by', 'qualifications.granted_by', 'qualifications.review_closed_by',
  'role_profiles.created_by', 'system_requirements.confirmed_by', 'tenant_policies.approved_by', 'tenant_policies.proposed_by', 'training_participations.created_by', 'training_policies.approved_by', 'training_policies.proposed_by',
  'vendor_assessment_answers.answered_by', 'vendor_assessments.created_by', 'vendor_contract_clauses.updated_by', 'vendor_contracts.created_by', 'vendor_disputes.created_by', 'vendor_disputes.penalty_decided_by',
  'vendor_disputes.penalty_waiver_requested_by', 'vendor_documents.uploaded_by', 'vendor_dpas.updated_by', 'vendor_events.reported_by', 'vendor_exit_plans.reviewed_by', 'vendor_opinions.author_id', 'vendor_plan_extensions.granted_by',
  'vendor_remediation_plans.created_by', 'vendor_sla_measurements.recorded_by', 'vendor_slas.created_by', 'vendor_system_links.created_by', 'vendors.created_by', 'wizard_facts.recorded_by', 'wizard_reviews.decided_by',
  'wizard_sessions.author_id', 'tenant_modules.changed_by', 'tenant_modules.pending_requested_by', 'wizard_ai_settings.updated_by', 'worker_data_collections.closed_by', 'worker_data_collections.created_by', 'worker_data_collections.dpo_signed_by', 'worker_data_collections.hr_signed_by', 'workflow_instances.started_by',
]) COLUMN_PERSON_FIELDS[k] ??= SESS;

/** Voce del registro per chiave di rotta (lancia se manca: errore di programmazione, il test lo trova prima). */
export function personField(key: string): PersonFieldEntry {
  const f = ROUTE_PERSON_FIELDS[key];
  if (!f) throw new Error(`Campo persona non registrato: ${key} (aggiungilo a src/domain/person-fields.ts con il dovere e la regola)`);
  return f;
}

/* ------------------------------------------------------------------ T-199: campi che cambiano la classificazione */

/**
 * Campi che decidono CHE COSA è un oggetto (e quindi chi è coinvolto, chi è in conflitto, chi può fare che cosa).
 * Regola: nessuno di questi si modifica dopo la creazione; li scrive il server. Nessuna regola legge titoli o testo
 * libero. Il test `person-fields.test.ts` fallisce se uno di questi è modificabile: un UPDATE sul database deve essere
 * respinto da un trigger, e il nome del campo non può comparire in un corpo di richiesta delle rotte dell'oggetto
 * (`routes`) fuori dalle eccezioni elencate in `bodies`: `create` (schema di creazione), `locked` (schema di modifica
 * dove è accettato solo per rispondere 409 «bloccato»), `filter` (filtro di una lista in lettura).
 */
export type ClassifyingField = { column: string; body: string; what: string; routes: string; bodies: Record<string, 'create' | 'locked' | 'filter'> };
export const CLASSIFYING_FIELDS: ClassifyingField[] = [
  { column: 'actions.duty_kind', body: 'dutyKind', routes: 'routes/actions.ts', what: 'natura del dovere: lavoro operativo, azione di un rilievo, verifica anticipata (lavoro dell’auditor)', bodies: {} },
  {
    column: 'actions.origin_type',
    body: 'originType',
    routes: 'routes/actions.ts',
    what: 'origine dell’azione (incidente, rilievo, sorveglianza, altro): decide chi verifica e chi è parte verificata',
    bodies: { 'routes/actions.ts#createBody': 'create', 'routes/actions.ts#patchBody': 'locked' },
  },
  { column: 'actions.origin_id', body: 'originId', routes: 'routes/actions.ts', what: 'oggetto d’origine dell’azione', bodies: { 'routes/actions.ts#createBody': 'create', 'routes/actions.ts#patchBody': 'locked', 'routes/actions.ts#listQuery': 'filter' } },
  { column: 'actions.system_id', body: 'systemId', routes: 'routes/actions.ts', what: 'impiego a cui appartiene l’azione (decide le parti verificate)', bodies: { 'routes/actions.ts#listQuery': 'filter', 'routes/actions.ts#peopleQuery': 'filter' } },
  { column: 'tasks.category', body: 'category', routes: 'routes/tasks.ts', what: 'categoria dell’attività (decide chi la vede e come si restituisce)', bodies: {} },
  { column: 'tasks.resolves_condition', body: 'resolvesCondition', routes: 'routes/tasks.ts', what: 'condizione che l’attività risolve (prefissi scritti dal server)', bodies: {} },
  { column: 'tasks.subject_id', body: 'subjectId', routes: 'routes/tasks.ts', what: 'oggetto dell’attività', bodies: {} },
  { column: 'tasks.system_id', body: 'systemId', routes: 'routes/tasks.ts', what: 'impiego dell’attività', bodies: {} },
];
