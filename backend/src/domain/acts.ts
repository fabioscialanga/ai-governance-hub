/**
 * T-201 (audit-0.8.0): REGISTRO DEGLI ATTI — ogni rotta che cambia stato (POST, PATCH, PUT, DELETE), con che tipo di
 * atto compie e quale regola del punto unico (`policy.ts`) decide CHI lo può compiere.
 *
 * Perché: il registro dei campi persona copre chi RICEVE un dovere (assegnazione). T-201 ha mostrato la porta speculare:
 * chi COMPIE l'atto per conto di un dovere (verificare, approvare, decidere, chiudere, accettare). Il test
 * `test/acts.test.ts` enumera da solo le rotte (compilatore TypeScript) e fallisce se:
 * - una rotta che cambia stato non è nel registro (o una voce è scaduta);
 * - un atto `duty` non nomina la funzione del punto unico che lo decide, o il file indicato non la chiama;
 * - un atto `duty` senza funzione (`gap`) non è nell'elenco degli scoperti tenuto nel test (che può solo scendere).
 *
 * T-202 (audit-0.9.0): nessun atto `duty` resta scoperto. Il test controlla «chiama la funzione» a livello di GESTORE
 * della rotta (il gestore o le funzioni che chiama, a catena), non di file; la scansione vede ogni ricevitore
 * (`qualunque.post(...)`, `route({...})`, percorsi in costanti) e fallisce sulle forme che non sa leggere. Ogni rotta
 * che cambia stato o passa dal punto unico (`policy`) o sta tra gli atti «non per conto di un dovere» (tipi diversi da
 * `duty`), con il motivo scritto in `what`.
 *
 * Tipi di atto:
 * - `duty`: atto per conto di un dovere — verifica, approvazione, decisione, chiusura, accettazione, valutazione;
 * - `work`: esecuzione del proprio incarico (prove, bozze, documenti, dati) — la regola è nel servizio;
 * - `create`: nascita di un oggetto (chi lo crea ne è l'autore; le persone nominate passano dal registro dei campi persona);
 * - `own`: atto su di sé (notifiche, osservazione sul proprio coinvolgimento, risposta al proprio invito, dichiarazione);
 * - `admin`: amministrazione di persone e presidi (ruolo amministratore, riautenticazione recente);
 * - `settings`: impostazioni e politiche del tenant;
 * - `auth`: accesso.
 */
export type ActKind = 'duty' | 'work' | 'create' | 'own' | 'admin' | 'settings' | 'auth';
/** `fn`: funzione esportata dal punto unico (`domain/policy.ts` o `domain/audit-work.ts`); `via`: file (sotto `src/`) sulla catena dal gestore alla funzione. */
export type ActPolicy = { fn: string; via: string };
export type ActEntry = { kind: ActKind; what: string; policy?: ActPolicy; gap?: string };

const P = (fn: string, via: string): ActPolicy => ({ fn, via });
const duty = (what: string, policy: ActPolicy): ActEntry => ({ kind: 'duty', what, policy });
const gap = (what: string, where: string): ActEntry => ({ kind: 'duty', what, gap: where });
const k = (kind: Exclude<ActKind, 'duty'>, what: string, policy?: ActPolicy): ActEntry => ({ kind, what, ...(policy ? { policy } : {}) });

const VERIFY = P('assertVerification', 'actions/service.ts');
const AUDIT = P('assertDecide', 'assurance/service.ts');
const TASK = P('decideTaskAct', 'workflow/engine.ts');
const INC = P('decideIncidentAct', 'incidents/service.ts');
const OBL = P('decideIncidentAct', 'incidents/obligation-service.ts');
const VEN = (via: string) => P('decideVendorAct', via);
const M3 = (via: string) => P('decideMvp3Act', via);
const BRD = P('decideBoardReportAct', 'domain/board-report.ts');
const SH = P('decideShadowAct', 'domain/shadow-service.ts');
const COL = P('decideIntegrationAct', 'connections/service.ts');
const VAL = P('decideValueAct', 'domain/initiatives-service.ts');
const CUL = P('decideCultureAct', 'domain/culture-service.ts');

export const ACTS: Record<string, ActEntry> = {
  // ------------------------------------------------------------------ azioni
  'POST /actions': k('create', 'crea un’azione; il verificatore indicato passa dal punto unico (SoD-VER-1/2)', VERIFY),
  'PATCH /actions/:id': duty('modifica un’azione e nomina il verificatore (SoD-AUD-10 sulla verifica anticipata; SoD-VER-1/2 sul verificatore)', VERIFY),
  'POST /actions/:id/proofs': k('work', 'il responsabile (o il CAIO) allega una prova: diventa parte in causa e non verifica'),
  'POST /actions/:id/declare-done': duty('il responsabile dichiara eseguita e conferma chi verificherà (SoD-VER-1/2)', VERIFY),
  'POST /actions/:id/verify': duty('verifica l’esito: solo il nominato ancora ammesso, altrimenti chi governa (SoD-VER-1/2/3)', VERIFY),
  'POST /actions/:id/postpone': k('work', 'il responsabile chiede un rinvio; la decisione è un’attività (/tasks/:id/decision)'),
  'POST /actions/:id/accept-risk': duty('il CAIO non parte in causa accetta il rischio residuo', P('decideActionRiskAcceptance', 'actions/service.ts')),
  'POST /notifications/read-all': k('own', 'segna lette le proprie notifiche'),
  'POST /notifications/:id/read': k('own', 'segna letta una propria notifica'),
  'PUT /me/notification-preferences': k('own', 'sceglie per sé che cosa ricevere per e-mail (urgent, daily, all, none); gli avvisi di sicurezza partono sempre'),
  'POST /applications': k('create', 'registra un’applicazione del catalogo'),
  // ------------------------------------------------------------------ verifiche indipendenti
  'POST /audit/plans': k('work', 'l’auditor genera la proposta di piano'),
  'PATCH /audit/plans/:id/items/:itemId': k('work', 'l’auditor sposta una riga del piano in bozza'),
  'DELETE /audit/plans/:id/items/:itemId': k('work', 'l’auditor toglie una riga del piano in bozza'),
  'PUT /audit/plans/:id/resources': k('work', 'l’auditor indica le risorse del piano'),
  'POST /audit/plans/:id/perimeter/refresh': k('work', 'l’auditor ricalcola il perimetro del piano'),
  'POST /audit/involvements': duty('propone un coinvolgimento (SoD-AUD-5: mai la parte verificata)', AUDIT),
  'POST /audit/involvements/:id/revoke': duty('chiede la revoca di un coinvolgimento (SoD-AUD-5)', AUDIT),
  'POST /audit/involvements/:id/${decision}': duty('conferma o respinge un coinvolgimento: seconda persona non parte verificata (SoD-AUD-5)', AUDIT),
  'POST /audit/involvements/:id/observation': k('own', 'la persona interessata aggiunge la propria osservazione'),
  'POST /audit/involvements/contests': k('own', 'la persona contesta un proprio coinvolgimento dedotto'),
  'POST /audit/engagements/:id/cancel': duty('annulla una verifica: CAIO non in conflitto, altrimenti il vertice (SoD-AUD-8)', AUDIT),
  'POST /audit/engagements': k('create', 'l’auditor apre una verifica e ne è il capo (indipendenza al passo successivo)'),
  'POST /audit/engagements/:id/team': k('work', 'chi conduce invita una persona in squadra (indipendenza: SoD-AUD-1)'),
  'POST /audit/engagements/:id/team/accept': k('own', 'l’invitata accetta il proprio invito (database: solo l’invitata)'),
  'POST /audit/engagements/:id/team/decline': k('own', 'l’invitata rifiuta il proprio invito (database: solo l’invitata)'),
  'POST /audit/engagements/:id/team/:userId/remove': duty('toglie una persona dalla squadra: CAIO non in conflitto, altrimenti il vertice (SoD-AUD-9)', AUDIT),
  'POST /audit/engagements/:id/independence': k('own', 'chi è in squadra dichiara la propria indipendenza'),
  'POST /audit/engagements/:id/independence/:userId/assessment': duty('valuta i legami dichiarati (SoD-AUD-1)', P('decide', 'assurance/service.ts')),
  'PUT /audit/engagements/:id/criteria': k('work', 'la squadra scrive i criteri'),
  'POST /audit/engagements/:id/criteria/communicate': k('work', 'chi conduce comunica i criteri'),
  'PUT /audit/engagements/:id/sample': k('work', 'la squadra sceglie il campione'),
  'POST /audit/engagements/:id/evidence-requests': k('work', 'la squadra chiede prove al responsabile dell’impiego'),
  'POST /audit/engagements/:id/documents': k('work', 'la squadra carica documenti; il destinatario risponde alla propria richiesta'),
  'PUT /audit/engagements/:id/criteria/:key/outcome': duty('la squadra registra l’esito di un criterio (chi è in squadra, verifica in corso)', P('decideAuditAct', 'routes/assurance.ts')),
  'POST /audit/engagements/:id/findings': k('work', 'la squadra scrive un rilievo in bozza'),
  'DELETE /audit/findings/:id': k('work', 'la squadra ritira una bozza di rilievo', P('decideAuditAct', 'assurance/service.ts')),
  'POST /audit/engagements/:id/report': duty('chi conduce emette il rapporto', P('decideAuditAct', 'routes/assurance.ts')),
  'POST /audit/findings/:id/decision': duty('decide sul rilievo (responsabile dell’impiego) o accetta il rischio (SoD-AUD-3/4)', P('decideAuditAct', 'assurance/service.ts')),
  'POST /audit/findings/:id/pertinence': duty('valuta la non pertinenza proposta (l’auditor che ha aperto il rilievo)', P('decideAuditAct', 'assurance/service.ts')),
  // ------------------------------------------------------------------ accesso
  'POST /auth/login': k('auth', 'accesso'),
  'POST /auth/mfa/verify': k('auth', 'secondo fattore'),
  'POST /auth/mfa/setup': k('auth', 'configurazione del secondo fattore'),
  'POST /auth/mfa/enable': k('auth', 'attivazione del secondo fattore'),
  'POST /auth/mfa/disable': k('auth', 'disattivazione del proprio secondo fattore'),
  'POST /auth/logout': k('auth', 'uscita'),
  'POST /auth/reauthenticate': k('auth', 'riautenticazione recente'),
  'POST /auth/logout-everywhere': k('auth', 'chiude le proprie sessioni'),
  'POST /auth/password/forgot': k('auth', 'richiesta di reimpostazione'),
  'POST /auth/password/reset': k('auth', 'reimpostazione della password'),
  'POST /auth/password/change': k('auth', 'cambio della propria password'),
  'POST /me/email/confirm': k('auth', 'la persona conferma che l’indirizzo e-mail del proprio account è il suo (giro 24, T-231)'),
  // ------------------------------------------------------------------ evidenze
  'POST /systems/:id/evidence': k('work', 'carica un’evidenza su un impiego; chi la revisiona lo sceglie il punto unico (mai una parte in causa)', P('pickEvidenceReviewer', 'routes/evidence.ts')),
  'POST /evidence/:id/review': duty('esamina un’evidenza: chi l’ha caricata non la esamina; la parte in causa (responsabile dell’impiego) non la approva, può respingerla (T-203, SoD-RED-1)', P('decideEvidenceReview', 'routes/evidence.ts')),
  // ------------------------------------------------------------------ incidenti
  'POST /incidents': k('create', 'segnala un incidente'),
  'POST /incidents/:id/triage': duty('classifica l’incidente (il responsabile dell’impiego non classifica)', INC),
  'POST /incidents/:id/severity-revisions': duty('chiede la revisione della gravità; l’abbassamento lo decide una non parte (T-202)', INC),
  'POST /incidents/:id/not-an-incident': duty('propone «non è un incidente»; conferma una non parte (T-202)', INC),
  'POST /incidents/:id/containments': duty('dispone un contenimento (aumenta la tutela: ammesso anche alle parti)', INC),
  'POST /incidents/:id/containments/:cid/confirm': duty('conferma che il contenimento basta: non la parte in causa (T-202)', INC),
  'POST /incidents/:id/containments/:cid/lift': duty('revoca un contenimento: non il responsabile dell’impiego (T-202), anche con accettazione del rischio', INC),
  'POST /incidents/:id/contained': duty('dichiara contenuto l’incidente: non il responsabile dell’impiego (T-202)', INC),
  'POST /incidents/:id/closure-overdue': duty('decide sulla chiusura in ritardo', INC),
  'PUT /incidents/:id/rca': k('work', 'scrive l’analisi delle cause'),
  'POST /incidents/:id/rca/submit': k('work', 'invia l’analisi delle cause alla validazione'),
  'PATCH /notification-obligations/:id': duty('valuta una comunicazione dovuta e ne nomina il responsabile; «non dovuta» la conferma una non parte (T-202)', OBL),
  'POST /notification-obligations/:id/submit': duty('approva e invia una comunicazione dovuta (aumenta la tutela)', OBL),
  'POST /settings/policies/incident/proposals': k('settings', 'propone la politica incidenti'),
  // ------------------------------------------------------------------ presidi e impieghi
  'PATCH /modules/:key': k('admin', 'accende o spegne un presidio'),
  'POST /systems': k('create', 'registra un impiego'),
  'PATCH /systems/:id': k('work', 'aggiorna un impiego (il responsabile passa dal registro dei campi persona)'),
  // ------------------------------------------------------------------ sorveglianza umana
  'POST /systems/:id/decision-points': k('create', 'crea un punto decisionale'),
  'PATCH /decision-points/:id': k('work', 'aggiorna i dati del punto'),
  'PUT /decision-points/:id/design': k('work', 'salva il progetto del controllo umano (chi progetta non approva: SoD-OVS-1)'),
  'POST /decision-points/:id/assignments': k('work', 'nomina un revisore (registro dei campi persona)'),
  'PATCH /oversight-assignments/:id': k('work', 'aggiorna un incarico di revisore'),
  'PUT /decision-points/:id/assessment': duty('verifica le quattro condizioni (SoD-OVS-1)', P('oversightParties', 'oversight/service.ts')),
  'POST /decision-points/:id/recompute-approver': k('admin', 'ricalcola l’approvatore con le regole del presidio'),
  'POST /decision-points/:id/metrics': k('work', 'carica i dati mensili delle decisioni esaminate'),
  'POST /oversight/metrics/import': k('work', 'importa i dati mensili'),
  'POST /oversight/documents': k('work', 'carica un documento della sorveglianza'),
  'PUT /settings/oversight/time-data-basis': k('settings', 'base dei tempi'),
  'PUT /settings/oversight/internal-policy': k('settings', 'politica interna della sorveglianza'),
  // ------------------------------------------------------------------ attività e proposte
  'POST /proposals/:id/resolve': duty('accetta o scarta una proposta del Navigator (cambia solo lo stato della proposta)', P('decideProposalResolve', 'routes/proposals.ts')),
  'POST /tasks/:id/nudge': k('work', 'sollecita chi ha in carico un’attività: chi la aspetta o chi governa; non cambia né decide nulla (limiti nel servizio, domain/nudge.ts)'),
  'POST /reductions/reopen': duty('riapre la possibilità di proporre una riduzione oltre il tetto (fatto nuovo): chi governa non parte in causa, mai chi l’ha proposta (SoD-RED-3)', P('decideReductionReopen', 'domain/lapse.ts')),
  'POST /tasks/:id/decision': duty('decide un’attività: solo chi la ha in carico, più le regole della categoria (es. SoD-AUD-10)', TASK),
  'POST /tasks/:id/complete': duty('completa un’attività: solo chi la ha in carico', TASK),
  // ------------------------------------------------------------------ persone
  'POST /users': k('admin', 'aggiunge e invita una persona nuova (giro 18): amministratore, autenticazione recente; indirizzo già usato → stessa risposta ovunque esista'),
  'POST /users/:id/role': k('admin', 'cambia il ruolo di una persona (giro 18): amministratore, autenticazione recente, mai il proprio, mai l’ultimo CAIO; decisioni e attività ricalcolate dal punto unico (domain/role-change.ts)'),
  'POST /users/:id/admin': k('admin', 'propone di dare o togliere l’amministrazione degli accessi (giro 19, T-210): amministratore, autenticazione recente, mai il proprio; vale solo con la conferma di una seconda persona (domain/role-governance.ts)'),
  'POST /role-proposals/:id/confirm': k('admin', 'conferma una nomina o revoca di un ruolo di governo (giro 19, T-210): un altro amministratore o un membro del vertice, mai chi propone né la persona interessata (confirmersOf, anche nel database)'),
  'POST /role-proposals/:id/reject': k('admin', 'respinge (seconda persona ammessa) o annulla (chi ha proposto) una proposta di nomina (giro 19, T-210)'),
  'POST /role-proposals/:id/cancel': k('own', 'la persona interessata annulla con un clic una richiesta sulle proprie credenziali, o chi l’ha proposta la annulla (giro 20, T-218)'),
  'POST /role-proposals/:id/activation-code': k('own', 'chi ha proposto la consegna delle credenziali legge una sola volta il codice di attivazione (giro 27, T-235): metà della conoscenza divisa, mai a chi conferma'),
  'POST /users/:id/invite': k('admin', 'invita una persona'),
  'POST /users/:id/disable': k('admin', 'disattiva una persona (le attività passano con le regole del punto unico)'),
  'POST /users/:id/enable': k('admin', 'riattiva una persona (restituzione per singola attività)'),
  'POST /users/:id/mfa/reset': k('admin', 'azzera il secondo fattore di una persona'),
  // giro 29: opzione «Governo rigoroso degli accessi»
  'PUT /access-governance': k('settings', 'accende (subito, un amministratore) o propone di spegnere (conferma di una seconda persona con le regole rigorose) il governo rigoroso degli accessi'),
  'POST /access-governance/proposals/:id/confirm': k('admin', 'conferma (seconda persona ammessa, confirmersOf) o libera dopo l’attesa (chi l’ha proposta) lo spegnimento del governo rigoroso degli accessi'),
  'POST /access-governance/proposals/:id/reject': k('admin', 'respinge (seconda persona ammessa) o annulla (chi l’ha proposta) lo spegnimento del governo rigoroso degli accessi'),
  'POST /access-governance/proposals/:id/cancel': k('admin', 'chi l’ha proposta annulla la proposta di spegnere il governo rigoroso degli accessi'),
  'PATCH /organization': k('settings', 'cambia il perimetro dell’organizzazione (impieghi di AI attesi): CAIO o vertice, con motivazione, evento nel registro'),
  // ------------------------------------------------------------------ fornitori
  'POST /vendors': k('create', 'registra un fornitore'),
  'PATCH /vendors/:id': k('work', 'aggiorna un fornitore (il referente passa dal registro dei campi persona)'),
  'POST /vendors/:id/systems': k('work', 'collega un fornitore a un impiego'),
  'POST /vendors/:id/documents': k('work', 'carica un documento del fornitore'),
  'PUT /vendors/:id/exit-plan': k('work', 'scrive il piano d’uscita'),
  'POST /vendor-assessments': k('create', 'apre una verifica del fornitore (chi verifica passa dal registro dei campi persona)'),
  'PATCH /vendor-assessments/:id': duty('istruisce la verifica del fornitore; giudicare una dimensione migliore del calcolo non lo fa il responsabile dell’impiego (T-202)', VEN('vendors/core.ts')),
  'PUT /vendor-assessments/:id/answers': k('work', 'registra le risposte del fornitore'),
  'POST /vendor-assessments/:id/documents': k('work', 'carica un documento della verifica del fornitore'),
  'PUT /vendor-assessments/:id/own-test/criteria': k('work', 'scrive i criteri della prova propria'),
  'POST /vendor-assessments/:id/own-test/criteria/freeze': k('work', 'congela i criteri della prova propria'),
  'POST /vendor-assessments/:id/own-test/results': k('work', 'registra gli esiti della prova propria'),
  'POST /vendor-assessments/:id/opinions': duty('esprime il parere sulla verifica del fornitore (parere, non decisione)', VEN('vendors/core.ts')),
  'POST /contracts': k('create', 'registra un contratto'),
  'PATCH /contracts/:id': k('work', 'aggiorna un contratto'),
  'PUT /contracts/:id/clauses': k('work', 'aggiorna le clausole'),
  'PUT /contracts/:id/dpa': k('work', 'aggiorna il DPA'),
  'POST /contracts/:id/dpa/use-as-evidence': k('work', 'usa il DPA come evidenza'),
  'POST /contracts/:id/slas': k('work', 'aggiunge un livello di servizio'),
  'PUT /contracts/:id/renewal': k('work', 'avvia o aggiorna il rinnovo'),
  'POST /contracts/:id/renewal/opinions': duty('esprime il parere sul rinnovo (parere, non decisione)', VEN('vendors/core.ts')),
  'PATCH /slas/:id': k('work', 'aggiorna un livello di servizio'),
  'POST /slas/:id/measurements': k('work', 'registra una misura'),
  'POST /slas/measurements/import': k('work', 'importa misure'),
  'POST /vendor-events': k('create', 'segnala un evento del fornitore'),
  'POST /vendor-events/:id/promote': duty('promuove un problema del fornitore a incidente (aumenta la tutela)', VEN('vendors/disputes.ts')),
  'POST /vendor-disputes': k('create', 'apre una contestazione'),
  'PUT /vendor-disputes/:id': k('work', 'scrive la contestazione in bozza'),
  'POST /vendor-disputes/:id/send': k('work', 'invia la contestazione'),
  'POST /vendor-disputes/:id/reply': k('work', 'registra la risposta del fornitore'),
  'POST /vendor-disputes/:id/penalty': duty('applica la penale o ne propone la rinuncia; la rinuncia la decide una non parte (SoD-VEN-3, T-202)', VEN('vendors/disputes.ts')),
  'POST /vendor-disputes/:id/remediation-plan': k('work', 'apre il piano di rientro (referente dal registro dei campi persona)'),
  'PATCH /remediation-plans/:id': k('work', 'aggiorna il piano di rientro'),
  'POST /remediation-plans/:id/extensions': duty('concede una proroga entro i limiti fissati all’apertura (eccezione motivata: anche chi gestisce il rapporto; finite le proroghe decide una non parte)', VEN('vendors/disputes.ts')),
  // ------------------------------------------------------------------ Wizard AI Act
  'POST /wizard/sessions/:id/close': k('work', 'chiude una sessione non inviata: l’autore la propria; owner dell’impiego, Compliance o CAIO quella di un altro, con motivo registrato e avviso all’autore (libera l’impiego bloccato, T-97)'),
  'POST /wizard/sessions': k('create', 'apre una sessione del Wizard'),
  'PUT /wizard/sessions/:id/story': k('own', 'scrive il proprio racconto'),
  'POST /wizard/sessions/:id/messages': k('own', 'messaggio all’assistente'),
  'POST /wizard/sessions/:id/assistant/proposals/:proposalId/dismiss': k('own', 'scarta un suggerimento'),
  'PATCH /wizard/assistant/settings': k('settings', 'impostazioni dell’assistente'),
  'POST /wizard/sessions/:id/answers': k('own', 'risponde alle domande'),
  'POST /wizard/sessions/:id/submit': k('work', 'invia la classificazione al riesame'),
  'POST /wizard/sessions/:id/story-read': k('own', 'conferma la lettura del racconto'),
  'POST /wizard/sessions/:id/return': duty('il riesame rimanda indietro la classificazione (decisione dell’attività di riesame)', P('decideTaskAct', 'wizard/service.ts')),
  // ------------------------------------------------------------------ MVP 3: persone, ruoli, raccolte
  'PUT /mvp3/settings/k-min': k('settings', 'soglia minima di anonimato'),
  'POST /mvp3/qualifiers': k('admin', 'concede un qualificatore'),
  'POST /mvp3/qualifiers/:id/revoke': k('admin', 'revoca un qualificatore'),
  'POST /worker-data-collections': k('create', 'apre una raccolta di dati dei lavoratori'),
  'PATCH /worker-data-collections/:id': k('work', 'aggiorna la raccolta in bozza'),
  'POST /worker-data-collections/:id/sign': duty('firma la raccolta (HR o DPO, due persone diverse)', M3('mvp3/common/collections.ts')),
  'POST /worker-data-collections/:id/suspend': duty('sospende la raccolta (aumenta la tutela)', M3('mvp3/routes.ts')),
  'POST /imports': k('work', 'carica un file da importare'),
  'POST /imports/:id/apply': duty('conferma un’importazione: chi ha caricato non conferma ciò che migliora un indicatore', M3('mvp3/common/imports.ts')),
  'POST /imports/:id/discard': k('work', 'scarta un’importazione'),
  'POST /people/role-profiles': k('create', 'crea un profilo di ruolo'),
  'PATCH /people/role-profiles/:id': k('work', 'aggiorna un profilo di ruolo'),
  'POST /people/person-roles': k('create', 'registra chi svolge un ruolo (censimento)'),
  'POST /people/person-roles/:id/confirm': duty('conferma un ruolo dichiarato: non la persona interessata (T-202)', M3('mvp3/people/service.ts')),
  'POST /people/person-roles/:id/end': k('work', 'chiude un ruolo'),
  'POST /people/person-roles/:id/assessments': k('work', 'registra una valutazione di apprendimento'),
  'POST /people/person-roles/:id/participations': k('work', 'registra una partecipazione a una formazione'),
  'POST /people/persons/:id/link-user': duty('chiarisce l’identità di una persona: non chi è interessato dalla coincidenza', M3('mvp3/people/linking.ts')),
  'POST /people/persons/:id/close': k('work', 'chiude la scheda di una persona'),
  'POST /people/persons/:id/role-change': k('work', 'registra un cambio di ruolo'),
  'POST /people/qualifications': k('create', 'concede una qualifica'),
  'POST /people/qualifications/:id/review': duty('chiude il riesame di una qualificazione: non la persona interessata', M3('mvp3/people/service.ts')),
  'PUT /people/policy/draft': k('settings', 'scrive la politica di formazione in bozza'),
  'POST /people/policy/draft/submit': k('work', 'invia la politica di formazione all’approvazione (chi approva lo sceglie il punto unico: mai chi propone)', P('pickDecider', 'mvp3/people/policy.ts')),
  'POST /people/literacy-measures': k('create', 'registra una misura di alfabetizzazione'),
  'PATCH /people/literacy-measures/:id': k('work', 'aggiorna una misura di alfabetizzazione'),
  // relazione al vertice (0041): chi prepara lavora sulla bozza; revisione, decisioni e approvazione dal punto unico
  'POST /board/reports': k('create', 'chi prepara (CAIO o Compliance) crea la bozza generata dai registri', BRD),
  'PATCH /board/reports/:id': k('work', 'chi prepara cambia seduta e periodo della propria bozza (solo in preparazione)', BRD),
  'POST /board/reports/:id/regenerate': k('work', 'chi prepara aggiorna i dati della propria bozza dai registri', BRD),
  'PUT /board/reports/:id/notes': k('work', 'chi prepara scrive commenti e messaggi chiave della propria bozza', BRD),
  'POST /board/reports/:id/requests': k('work', 'chi prepara aggiunge una decisione da chiedere al vertice', BRD),
  'POST /board/requests/from-source': k('work', 'chi prepara aggiunge una decisione proposta dalla piattaforma (rinnovo, piano delle verifiche)', BRD),
  'PATCH /board/requests/:id': k('work', 'chi prepara modifica una decisione richiesta della propria bozza', BRD),
  'DELETE /board/requests/:id': k('work', 'chi prepara toglie una decisione richiesta dalla propria bozza', BRD),
  'POST /board/reports/:id/submit': k('work', 'chi prepara invia la bozza in revisione; il revisore lo sceglie il punto unico, mai chi prepara (SoD-BRD-1)', BRD),
  'POST /board/reports/:id/review': duty('il revisore scelto dal punto unico invia al vertice o rimanda indietro; mai chi prepara (SoD-BRD-1)', BRD),
  'POST /board/requests/:id/outcome': duty('chi decide per il vertice registra l’esito di una richiesta e le azioni; mai chi prepara (SoD-BRD-2)', BRD),
  'POST /board/reports/:id/approve': duty('chi decide per il vertice approva la relazione; mai chi prepara (SoD-BRD-2)', BRD),
  // ------------------------------------------------------------------ usi non autorizzati (shadow-0.1.0)
  'POST /shadow-ai/reports': k('create', 'chiunque segnala un uso o racconta un bisogno, anche senza nome; nessuna decisione (caso e attività nascono il giorno dopo)'),
  'POST /shadow-ai/reports/technical': duty('Security carica una rilevazione tecnica aggregata (solo con scheda di rilevazione attiva)', SH),
  'POST /shadow-ai/cases/:id/source-check': duty('HR e DPO, persone distinte e non chi ha caricato, firmano la verifica della fonte (SoD-SH-2)', SH),
  'PUT /shadow-ai/cases/:id/risk': duty('chi è scelto dal punto unico valuta il rischio e conferma l’area; mai il responsabile dell’area (SoD-SH-5)', SH),
  'PUT /shadow-ai/cases/:id/containment': duty('chi è scelto dal punto unico sceglie la misura; mai il responsabile dell’area (SoD-SH-5)', SH),
  'POST /shadow-ai/cases/:id/block-decision': duty('decide il blocco chi non l’ha proposto né ha valutato il rischio (SoD-SH-1/4/5)', SH),
  'POST /shadow-ai/cases/:id/planes/:plane': duty('l’assegnatario (DPO, proprietà industriale o riserva) valuta la tutela', SH),
  'PUT /shadow-ai/cases/:id/need': duty('il responsabile dell’area (o la riserva) descrive il bisogno', SH),
  'POST /shadow-ai/cases/:id/resolution': duty('decide l’esito chi non ha valutato il rischio e non è parte (SoD-SH-1/5); il custode solo rimanda', SH),
  'POST /shadow-ai/cases/:id/regularisation': duty('il responsabile dell’area (o la riserva) collega l’impiego nato dal Wizard', SH),
  'POST /shadow-ai/cases/:id/close': duty('chiude chi non ha gestito il caso (SoD-SH-3)', SH),
  'POST /shadow-ai/needs/:id/answer': duty('il CAIO risponde a un bisogno raccontato', SH),
  'PATCH /systems/:id/catalog-entry': duty('il responsabile dell’impiego (o il CAIO) propone la scheda del catalogo', SH),
  'POST /systems/:id/catalog-entry/approve': duty('Compliance, diversa da chi ha proposto, approva la scheda del catalogo', SH),
  // ------------------------------------------------------------------ cultura e adesione (cul-0.1.0, 0047)
  'POST /experiences': k('create', 'chiunque racconta un’esperienza; l’autore non è salvato (solo un’impronta per esperienza); controllo e registro nascono il giorno dopo'),
  'PUT /experiences/:id': k('own', 'l’autore rinvia il proprio racconto restituito (riconosciuto dall’impronta; 404 per chiunque altro)'),
  'POST /experiences/:id/withdraw': k('own', 'l’autore ritira la propria esperienza (riconosciuto dall’impronta; 404 per chiunque altro)'),
  'POST /experiences/:id/check': duty('controlla solo l’assegnatario scelto a caso dal punto unico, mai l’autore né chi deriva da lui (SoD-CUL-1); non modifica il testo (SoD-CUL-3)', CUL),
  'POST /culture/surveys/import': k('work', 'HR carica i risultati AGGREGATI (interruttore acceso, scheda di rilevazione attiva, soglia per area): la regola è nel servizio', CUL),
  'POST /culture/surveys/:id/replace': k('work', 'HR carica una nuova versione di risultati pubblicati; la pubblica un’altra persona (SoD-CUL-4); nessun cambio tra 1 e k−1 risposte per area', CUL),
  'POST /culture/surveys/:id/discard': k('work', 'scarta un caricamento non pubblicato: chi l’ha fatto o il CAIO', CUL),
  'POST /culture/surveys/:id/publish': duty('pubblicano il CAIO o Compliance che non hanno caricato i risultati (né la prima versione) e non derivano da chi li ha caricati (SoD-CUL-2/4)', CUL),
  'POST /culture/settings/survey-import/request': k('settings', 'il CAIO o HR chiedono di accendere il caricamento dei risultati; si accende solo con la conferma del DPO', CUL),
  'POST /culture/settings/survey-import/confirm': duty('solo il DPO designato, mai chi ha chiesto né chi deriva da lui, accende il caricamento dei risultati (vincolo anche nel database)', CUL),
  'POST /culture/settings/survey-import/disable': k('settings', 'spegnere il caricamento riduce i dati raccolti: CAIO, HR, Compliance o DPO, subito', CUL),
  // ------------------------------------------------------------------ confronto (conf-0.1.0)
  'POST /comparison/references': k('settings', 'il CAIO o Compliance impostano o alzano un riferimento (vale subito); abbassarlo nasce come decisione di un’altra persona scelta dal punto unico (comparison_reference_lowering)', P('decideComparisonAct', 'domain/comparison-service.ts')),
  'POST /comparison/references/:id/withdraw': k('settings', 'ritirare un riferimento è un abbassamento: lo decide un’altra persona (comparison_reference_lowering)', P('decideComparisonAct', 'domain/comparison-service.ts')),
  'POST /comparison/references/:id/decision': duty('decide sul nuovo riferimento solo l’assegnatario, mai chi l’ha proposto né le sue origini (SoD-CON-1)', P('decideComparisonAct', 'domain/comparison-service.ts')),
  // ------------------------------------------------------------------ iniziative e valore (ini-0.1.0, 0045)
  'POST /initiatives': k('create', 'chi può proporre (caio, compliance, Acquisti, responsabile sui propri impieghi, security, hr) crea una bozza; nessuna decisione'),
  'PATCH /initiatives/:id': k('work', 'chi ha proposto (o il CAIO) completa il caso, solo in preparazione; dopo l’approvazione il trigger del congelamento rifiuta'),
  'POST /initiatives/:id/costs': k('work', 'scrive un costo previsto (in preparazione) o sostenuto; la rettifica al ribasso la scrive un’altra persona (SoD-INI-5)', VAL),
  'PUT /initiatives/:id/zero-reasons/:category': k('work', 'chi completa il caso motiva una voce di costo a zero, solo in preparazione'),
  'POST /value/capacity-costs': k('work', 'il CAIO o Acquisti registrano il costo della capacità (costi comuni, mai ripartiti); rettifica al ribasso di un’altra persona (SoD-INI-5)', VAL),
  'POST /initiatives/:id/benefits': k('work', 'chi completa il caso dichiara un beneficio (al massimo tre), solo in preparazione'),
  'PATCH /initiatives/:id/benefits/:bid': k('work', 'chi completa il caso corregge un beneficio, solo in preparazione; se cambia che cosa si misura il valore di partenza va rilevato di nuovo'),
  'POST /initiatives/:id/benefits/:bid/baseline': duty('Compliance, il CAIO o Acquisti non parti in causa rilevano il valore di partenza (SoD-INI-2)', VAL),
  'POST /initiatives/:id/submit': k('work', 'chi ha proposto invia il caso; chi decide lo sceglie il punto unico, mai una parte in causa (SoD-INI-1)', P('pickInitiativeAssignee', 'domain/initiatives-service.ts')),
  'POST /initiatives/:id/decision': duty('solo l’assegnatario scelto dal punto unico approva, rinvia o non approva; mai una parte in causa con le origini (SoD-INI-1)', VAL),
  'POST /initiatives/:id/benefits/:bid/measurements': duty('Compliance, il CAIO o Acquisti non parti in causa registrano la misura (SoD-INI-3)', VAL),
  'POST /initiatives/:id/benefits/:bid/not-measured': duty('Compliance, il CAIO o Acquisti non parti in causa registrano che la misura manca (SoD-INI-3)', VAL),
  'POST /initiatives/:id/review': duty('solo l’assegnatario scelto dal punto unico decide il riesame; mai chi ha proposto, istruito o misurato (SoD-INI-4)', VAL),
  'PUT /value/settings': k('settings', 'il CAIO rende più severe le impostazioni del valore (mai il contrario: trigger nel database)'),
  // ------------------------------------------------------------------ collegamenti con altri sistemi (col-0.1.0, 0046)
  'POST /integrations': k('admin', 'l’amministratore degli accessi (autenticazione recente) chiede un collegamento in uscita verso la chat; parte solo dopo l’approvazione di un’altra persona', COL),
  'PUT /integrations/:id/destination': k('admin', 'l’amministratore sostituisce l’indirizzo del canale: torna da provare e da approvare, chi cambia non approva (SoD-COL-2)', COL),
  'PUT /integrations/:id/events': k('admin', 'l’amministratore cambia gli avvisi: uno in più torna da approvare (SoD-COL-2); toglierne uno riduce ciò che esce', COL),
  'POST /integrations/:id/test': k('admin', 'l’amministratore invia il messaggio di prova (testo fisso, 3 all’ora): nessuna decisione', COL),
  'POST /integrations/:id/submit': k('admin', 'l’amministratore chiede l’approvazione; chi approva lo sceglie il punto unico, mai chi ha chiesto o modificato né le sue origini (SoD-COL-1)', P('pickConnectionApprover', 'connections/service.ts')),
  'POST /integrations/:id/decision': duty('approva o non approva solo chi ha ricevuto l’attività; mai chi ha chiesto o modificato il collegamento né le sue origini (SoD-COL-1)', COL),
  'POST /integrations/:id/resume': k('admin', 'l’amministratore o il CAIO riprendono dopo una pausa tecnica: indirizzo e avvisi non cambiano, una prova riuscita è condizione', COL),
  // ------------------------------------------------------------------ giro 33: impostazioni dall'area amministrativa
  'PUT /wizard/assistant/key': k('settings', 'l’amministratore di sistema salva o sostituisce la chiave dell’assistente del Wizard (sessione vera, autenticazione recente; nessuna seconda persona: nessun potere su persone; registro e avviso ai ruoli di governo)'),
  'DELETE /wizard/assistant/key': k('settings', 'l’amministratore di sistema toglie la chiave dell’assistente: riduce l’esposizione'),
  'PUT /mail-settings': k('settings', 'l’amministratore di sistema imposta la posta in uscita dell’organizzazione (avvisi e riepiloghi; mai i collegamenti d’accesso)'),
  'DELETE /mail-settings': k('settings', 'l’amministratore di sistema toglie la posta dell’organizzazione: si torna a quella del server'),
  'POST /mail-settings/test': k('settings', 'l’amministratore di sistema prova la posta: un messaggio solo al proprio indirizzo, 3 ogni 10 minuti'),
  'POST /integrations/:id/revoke': duty('scollega l’amministratore, il CAIO o Security senza seconda persona: riduce l’esposizione (SoD-COL-4)', COL),
};

/**
 * T-202: CATEGORIE DI DECISIONE (attività decise con `POST /tasks/:id/decision`). Ognuna o ha la regola «parti in
 * causa» del punto unico (`reduction`: `DECISION_RULES` in `policy.ts`, applicata dal motore a ogni decisione e usata
 * per scegliere chi la riceve), o un motivo scritto per cui non riduce la tutela o ha già la sua regola di segregazione.
 * Il test fallisce se una categoria registrata nel motore non è qui, o se una `reduction` non ha la regola.
 */
/**
 * T-205: per ogni riduzione, CHE COSA VALE NEL FRATTEMPO (finché non è approvata, anche senza nessuno che possa
 * deciderla), QUALI ATTI PROTETTIVI RESTANO POSSIBILI (chiavi del registro `ACTS`: il test generato li prova uno per
 * uno con la proposta in sospeso) e che cosa succede se manca chi decide (`lapse`).
 */
export type Meanwhile = { meanwhile: string; protective: string[]; lapse: string };
export type DecisionCategory = ({ reduction: true } & Meanwhile) | { reduction: false; reason: string };
const red = (meanwhile: string, protective: string[], lapse: string): DecisionCategory => ({ reduction: true, meanwhile, protective, lapse });
const why = (reason: string): DecisionCategory => ({ reduction: false, reason });
const LAPSE_NOW = 'decade subito (termini in ore) con esito «non approvata: manca chi può decidere»; evento e avviso a CAIO e vertice';
const LAPSE_DAYS = 'decade al giro quotidiano dopo 48 ore (o prima, se la scadenza è a un giorno) con esito «non approvata: manca chi può decidere»; evento e avviso a CAIO e vertice';
export const DECISION_CATEGORIES: Record<string, DecisionCategory> = {
  severity_downgrade: red('vale la gravità più alta, con i suoi termini', ['POST /incidents/:id/severity-revisions', 'POST /incidents/:id/containments'], LAPSE_NOW),
  obligation_exclusion: red(
    'la comunicazione resta dovuta: il termine corre, i solleciti partono; inviarla chiude da sé la proposta (superata)',
    ['POST /notification-obligations/:id/submit', 'PATCH /notification-obligations/:id'],
    LAPSE_NOW,
  ),
  incident_not_incident: red('è un incidente: la classificazione prosegue e il suo termine corre', ['POST /incidents/:id/triage'], LAPSE_NOW),
  containment_ratification: red('la misura urgente resta in vigore', ['POST /incidents/:id/containments'], LAPSE_NOW),
  containment_confirmation: red('il contenimento non è confermato: il termine corre', ['POST /incidents/:id/containments'], LAPSE_NOW),
  penalty_waiver: red('la penale non è rinunciata; applicarla resta possibile e chiude la proposta (superata)', ['POST /vendor-disputes/:id/penalty'], LAPSE_DAYS),
  plan_escalation: red(
    'il piano resta oltre il termine e l’escalation aperta: nessuna proroga si concede',
    ['PUT /vendors/:id/exit-plan'],
    'non decade: non è una proposta ma la scelta obbligata (proseguire o uscire) davanti a un fornitore inadempiente; senza nessuno ammesso resta «manca chi può farlo» al CAIO e al vertice',
  ),
  action_postponement: red('vale la scadenza attuale; eseguire l’azione chiude il rinvio in attesa (superato)', ['POST /actions/:id/proofs', 'POST /actions/:id/declare-done'], LAPSE_DAYS),
  action_review: red(
    'l’azione resta da eseguire con la scadenza attuale (nessun ritiro, nessuna riformulazione); eseguirla chiude il riesame (superato)',
    ['POST /actions/:id/proofs', 'POST /actions/:id/declare-done'],
    `${LAPSE_DAYS}; l’azione torna «da fare»`,
  ),
  // conf-0.1.0: abbassare o ritirare un riferimento del confronto; alzarlo resta sempre possibile e supera la proposta
  comparison_reference_lowering: red('vale il riferimento attivo; alzarlo resta possibile e chiude la proposta (superata)', ['POST /comparison/references'], LAPSE_DAYS),
  // evidence_review non è una decisione del motore: si decide con POST /evidence/:id/review (decideEvidenceReview)
  incident_policy: why('approva la politica incidenti: chi propone non approva (nel gestore); un allentamento in modalità enterprise lo approva il vertice'),
  module_change: why('seconda approvazione per spegnere un presidio: chi chiede non approva (amministrazione, riautenticazione recente)'),
  oversight_approval: why('approva il controllo umano: SoD-OVS-2 nel punto unico (oversightParties con le origini, chooseApprover), vertice come riserva'),
  audit_plan_approval: why('approva il piano delle verifiche: decisione del vertice o del CAIO, non riduce la tutela (organizza le verifiche)'),
  pilot_expired: why('sperimentazione scaduta: avviare la messa in esercizio (che apre le verifiche dovute) o ritirare; nessuna delle due toglie una tutela'),
  replacement_confirmation: why('Compliance conferma che un impiego ne sostituisce un altro: il nuovo eredita le verifiche, il vecchio si ritira'),
  profile_declaration: why('conferma una dichiarazione sul profilo dell’impiego: chi dichiara non conferma (scelta con pickDecider, esclusi i dichiaranti)'),
  wizard_review: why('riesame della classificazione del Wizard: chi ha compilato non riesamina (esclusi gli autori, pickDecider)'),
  wizard_prohibited: why('possibile uso vietato: sospendere o respingere aumenta la tutela; rimandare all’autore non avvia l’uso'),
  qualification_grant: why('MVP 3: concessione della qualificazione con le regole di indipendenza di MVP 3 (persona e valutatori esclusi), test di MVP 3'),
  assessment_confirmation: why('MVP 3: conferma della verifica di apprendimento, non la persona valutata né chi valuta (regole di MVP 3)'),
  assessment_witness_confirmation: why('MVP 3: conferma del testimone, stesse regole della conferma della verifica'),
  qualifier_confirmation: why('MVP 3: conferma di una designazione (DPO, …): né chi propone né la persona designata (nel gestore e nella scelta)'),
  person_closure: why('MVP 3: chiusura di una persona; non chi è interessato (nel gestore)'),
  person_contest_resolution: why('MVP 3: decide sulla contestazione di un collegamento chi non è coinvolto (nel gestore)'),
  person_link_confirmation: why('MVP 3: l’utente conferma il proprio collegamento (atto su di sé)'),
  person_link_second_approval: why('MVP 3: seconda approvazione di un collegamento, persona diversa da chi l’ha proposto (nel gestore)'),
  training_policy_approval: why('MVP 3: approva la politica formativa un CAIO diverso da chi propone (SoD-Q3, scelta con pickDecider)'),
  // collegamenti con altri sistemi (col-0.1.0): decisa da POST /integrations/:id/decision o da /tasks (stesso controllo nel precheck)
  integration_approval: why('collegamenti: approva l’uscita di avvisi senza dati di persone; chi chiede o modifica non approva (SoD-COL-1, decideIntegrationAct con le origini)'),
  // iniziative e valore (ini-0.1.0): si decidono dalla scheda (POST /initiatives/:id/decision e /review), mai da /tasks
  initiative_approval: why('valore: approva o riesamina una spesa; chi propone, istruisce o misura non decide (SoD-INI-1/4, pickDecider)'),
  initiative_review: why('valore: approva o riesamina una spesa; chi propone, istruisce o misura non decide (SoD-INI-1/4, pickDecider)'),
  // cultura e adesione (cul-0.1.0): si controlla dalla pagina (POST /experiences/:id/check), mai da /tasks
  experience_check: why('cultura: pubblica un racconto dopo il controllo dei dati; chi scrive non controlla (SoD-CUL-1); non si respinge per merito'),
};

/**
 * T-205: CRITERIO MECCANICO duty/work. Una rotta che chiude, approva, ritira, conferma o decide (verbo nel percorso,
 * oppure uno stato di arrivo scritto dalla catena del gestore) non può essere `work` (né altro tipo non `duty`) senza
 * un motivo scritto qui. Il test `acts.test.ts` ricava l'elenco da solo e fallisce su una rotta nuova non motivata o
 * su una voce che non emerge più.
 */
export const NOT_DUTY_REVIEWED: Record<string, string> = {
  'POST /me/email/confirm': 'la persona conferma il PROPRIO indirizzo e-mail (giro 24, T-231): atto sul proprio account, nessun dovere né persona diversa',
  'POST /users/:id/role': 'amministrazione delle persone (giro 18): l’amministratore cambia il ruolo con riautenticazione; non decide un dovere — le decisioni in sospeso le risceglie il punto unico (domain/role-change.ts, pickTaskDecider)',
  'POST /role-proposals/:id/confirm': 'conferma in due persone di una nomina (giro 19, T-210): la regola di chi conferma è nel punto unico delle nomine (domain/role-governance.ts, confirmersOf), non in quello dei doveri',
  'POST /role-proposals/:id/reject': 'esito in due persone di una nomina (giro 19, T-210): stessa regola della conferma (confirmersOf) o annullamento da chi ha proposto',
  'POST /access-governance/proposals/:id/confirm': 'conferma in due persone dello spegnimento del governo rigoroso degli accessi (giro 29): chi conferma lo decide il punto unico delle nomine (confirmersOf) e il database (agh_access_mode_close, giro 30), non quello dei doveri',
  'POST /access-governance/proposals/:id/reject': 'esito in due persone dello spegnimento del governo rigoroso degli accessi (giro 29): stessa regola della conferma (confirmersOf)',
  'POST /access-governance/proposals/:id/cancel': 'chi ha proposto lo spegnimento del governo rigoroso degli accessi annulla la PROPRIA proposta (giro 29): nessun dovere né persona diversa',
  'POST /role-proposals/:id/cancel': 'annullamento di una richiesta sulle proprie credenziali (giro 20, T-218): la persona interessata o chi l’ha proposta; nessun dovere deciso',
  'POST /mvp3/qualifiers/:id/revoke': 'amministrazione delle designazioni (DPO, …): la revoca è un atto dell’amministratore con riautenticazione',
  'POST /imports/:id/discard': 'scarta un proprio file caricato e non applicato: nessun dato cambia',
  'POST /people/person-roles/:id/end': 'registra un fatto dell’anagrafica (fine del ruolo); le qualifiche collegate si ricalcolano, nessuna decisione su un dovere',
  'POST /people/person-roles/:id/assessments': 'registra una valutazione; la conferma è una decisione separata (assessment_confirmation) di una seconda persona',
  'POST /people/persons/:id/close': 'chiede la chiusura di una scheda: la decisione è un’attività separata (person_closure)',
  'POST /audit/engagements': 'crea la verifica; lo stato «chiuso» è del passo di avvio del percorso, non una decisione',
  'POST /audit/engagements/:id/team': 'invito in squadra; lo stato «chiuso» è del passo del percorso',
  'POST /audit/engagements/:id/team/accept': 'atto su di sé (accettare il proprio invito)',
  'DELETE /audit/findings/:id': 'ritira una BOZZA di rilievo prima della comunicazione, regola del punto unico (decideAuditAct)',
  'POST /auth/mfa/verify': 'accesso',
  'POST /systems/:id/decision-points': 'crea il punto di controllo; lo stato «chiuso» è del passo del percorso',
  'PUT /decision-points/:id/design': 'scrive il progetto («design» contiene «sign»); l’approvazione è una decisione separata',
  'POST /decision-points/:id/assignments': 'nomina un revisore («assignments» contiene «sign»), dal registro dei campi persona',
  'POST /decision-points/:id/recompute-approver': 'amministrazione: ricalcola chi approva con il punto unico',
  'POST /systems': 'crea un impiego; «ritirata» è la dichiarazione precedente superata da una nuova',
  'PATCH /systems/:id': 'aggiorna un impiego; «ritirata» è la dichiarazione precedente superata da una nuova (la conferma è profile_declaration)',
  'POST /vendor-assessments/:id/own-test/criteria/freeze': 'congela i criteri PRIMA degli esiti: aumenta la tutela (gli esiti non possono più spostare i criteri)',
  'POST /vendor-assessments/:id/own-test/results': 'gli esiti si misurano sui criteri congelati prima: non cambiano giudizi né dimensioni, il giudizio della verifica è una decisione separata. Residuo: i criteri li scrive il responsabile stesso (PUT …/criteria)',
  'POST /vendor-disputes/:id/send': 'invia la contestazione al fornitore («send» finisce in «end»): aumenta la tutela',
  'POST /wizard/sessions/:id/close': 'chiude una sessione NON inviata (nessuna classificazione cambia): l’autore la propria; owner dell’impiego, Compliance o CAIO quella di un altro con motivo registrato e avviso all’autore; gli stati trovati sono della schermata',
  'POST /wizard/sessions': 'crea una sessione; gli stati sono della schermata',
  'PUT /wizard/sessions/:id/story': 'atto su di sé; gli stati sono della schermata',
  'POST /wizard/sessions/:id/messages': 'atto su di sé; gli stati sono della schermata',
  'POST /wizard/sessions/:id/assistant/proposals/:proposalId/dismiss': 'scarta una proposta dell’assistente nella propria sessione',
  'POST /wizard/sessions/:id/answers': 'atto su di sé; gli stati sono della schermata',
  'POST /wizard/sessions/:id/submit': 'invia al riesame (la decisione è wizard_review di un’altra persona)',
  'POST /comparison/references/:id/withdraw': 'propone il ritiro di un riferimento del confronto: è un abbassamento, deciso da un’altra persona (comparison_reference_lowering, punto unico)',
  'POST /experiences/:id/withdraw': 'l’autore ritira la propria esperienza (atto su di sé): nessun dovere deciso, la tutela non si riduce',
  'POST /culture/surveys/:id/discard': 'scarta un caricamento non pubblicato: nessun dato pubblicato cambia',
};
