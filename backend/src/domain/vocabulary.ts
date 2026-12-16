/**
 * Vocabolario in parole semplici (servito al frontend e al Wizard, usato nei testi del backend).
 * Le domande e "chi di solito conosce la risposta" erano nel frontend (`frontend/src/lib/vocabulary.ts`):
 * qui diventano parte del catalogo, così interfaccia, attività e registro usano le stesse parole.
 */

export type FactText = { label: string; question: string; askWho: string; /** rimando di legge, fuori dal testo (giro 18) */ reference?: string };

/** Fatti del profilo: etichetta breve (per elenchi e registro), domanda, a chi chiedere. */
/** Usi vietati in parole (la lettera va solo nel `reference`). */
const ART5_PLAIN: Record<string, string> = {
  a: 'influenzare le persone con tecniche nascoste, manipolative o ingannevoli',
  b: 'approfittare dell’età, di una disabilità o di una situazione difficile delle persone',
  c: 'dare alle persone un punteggio sul loro comportamento sociale',
  d: 'prevedere se una persona commetterà un reato solo dal suo profilo',
  e: 'creare archivi di volti raccogliendo immagini senza scegliere le persone',
  f: 'capire le emozioni di chi lavora o studia',
  g: 'dedurre dai tratti del corpo caratteristiche delicate delle persone',
  h: 'riconoscere le persone a distanza e in tempo reale in luoghi pubblici per la polizia',
  ba: 'creare o modificare immagini intime di persone riconoscibili senza il loro consenso',
  bb: 'creare materiale pedopornografico',
};
/** Aree sensibili in parole (il punto va solo nel `reference`). */
const ANNEX_III_PLAIN: Record<string, string> = {
  '1a': 'riconoscimento delle persone a distanza',
  '1b': 'classificazione delle persone dai tratti del corpo',
  '1c': 'riconoscimento delle emozioni',
  '2': 'sicurezza di reti e servizi essenziali',
  '3a': 'istruzione: ammissione e percorso di studio',
  '3b': 'istruzione: valutazione dei risultati',
  '3c': 'istruzione: livello di studio accessibile',
  '3d': 'istruzione: sorveglianza durante esami e prove',
  '4a': 'lavoro: selezione e annunci mirati',
  '4b': 'lavoro: gestione e valutazione delle persone',
  '5a': 'prestazioni e servizi pubblici essenziali',
  '5b': 'affidabilità economica delle persone',
  '5c': 'assicurazioni vita e salute',
  '5d': 'soccorso ed emergenze',
  '8a': 'amministrazione della giustizia',
  '8b': 'elezioni e voto',
};

export const FACT_TEXT: Record<string, FactText> = {
  // giro 18: fatti della classificazione (la descrizione del catalogo ha il rimando di legge: va in `reference`)
  'classification.highRiskRoute': { label: 'perché è ad alto rischio', question: 'È ad alto rischio perché fa parte di un prodotto regolato o perché lavora in un’area sensibile?', askWho: 'Compliance', reference: 'AI Act, art. 6, paragrafi 1 e 2' },
  'classification.annexIIIPoint': { label: 'area sensibile', question: 'In quale area sensibile lavora il sistema?', askWho: 'Compliance', reference: 'AI Act, Allegato III' },
  'classification.art25RoleShift': { label: 'diventiamo fornitore', question: 'Diventiamo fornitore perché abbiamo modificato in modo importante il sistema o lo offriamo con il nostro nome?', askWho: 'Compliance', reference: 'AI Act, art. 25, paragrafo 1' },
  'tenant.isPublicBody': { label: 'ente pubblico', question: 'La nostra organizzazione è un ente pubblico?', askWho: 'Compliance' },
  'tenant.providesPublicServices': { label: 'servizi pubblici', question: 'Forniamo servizi pubblici?', askWho: 'Compliance' },
  'tenant.employeeCountBand': { label: 'numero di dipendenti', question: 'Quanti dipendenti ha l’organizzazione?', askWho: 'HR' },
  'system.aiActRoles': { label: 'ruolo rispetto all’AI Act', question: 'Che ruolo abbiamo rispetto all’AI Act (lo usiamo, lo forniamo, lo importiamo…)?', askWho: 'Compliance' },
  'system.gdprRole': { label: 'ruolo nel trattamento dei dati', question: 'Che ruolo abbiamo nel trattamento dei dati personali?', askWho: 'DPO o Compliance' },
  'system.interactsWithNaturalPersons': { label: 'dialoga con le persone', question: 'Il sistema dialoga direttamente con le persone?', askWho: 'il responsabile dell’impiego' },
  'system.generatesSyntheticContent': { label: 'genera contenuti', question: 'Genera testi, immagini, audio o video?', askWho: 'il responsabile dell’impiego' },
  'system.generatesDeepfake': { label: 'crea deep fake', question: 'Crea o modifica immagini, audio o video realistici di persone o fatti (deep fake)?', askWho: 'il responsabile dell’impiego' },
  'system.publishesTextPublicInterest': { label: 'pubblica testi di interesse pubblico', question: 'Pubblichiamo testi generati dall’AI per informare il pubblico su temi di interesse pubblico?', askWho: 'Comunicazione o il responsabile dell’impiego' },
  'system.emotionRecognitionOrBiometricCategorisation': { label: 'riconosce emozioni o dati biometrici', question: 'Riconosce emozioni o classifica le persone in base a dati biometrici?', askWho: 'il responsabile dell’impiego' },
  'system.affectsNaturalPersons': { label: 'decisioni che riguardano persone', question: 'Prende o aiuta a prendere decisioni che riguardano persone?', askWho: 'il responsabile dell’impiego' },
  'system.solelyAutomatedDecisionLegalEffects': { label: 'decide da solo con effetti importanti', question: 'Decide da solo, senza una persona, con effetti importanti sulle persone (per esempio un contratto o un’assunzione)?', askWho: 'il responsabile dell’impiego e il DPO' },
  'system.profiling': { label: 'profilazione delle persone', question: 'Costruisce profili delle persone (abitudini, preferenze, comportamenti)?', askWho: 'il DPO' },
  'system.usedInWorkplace': { label: 'uso sul lavoro', question: 'È usato sul lavoro con effetti sui dipendenti?', askWho: 'HR o il responsabile dell’impiego' },
  'system.deployerControlsInputData': { label: 'controllo dei dati in ingresso', question: 'Siamo noi a decidere quali dati entrano nel sistema?', askWho: 'il responsabile dell’impiego o l’IT' },
  'system.logsUnderTenantControl': { label: 'log conservati da noi', question: 'I registri di funzionamento (log) li conserviamo noi?', askWho: 'l’IT' },
  'system.personalData': { label: 'dati personali', question: 'Tratta dati personali?', askWho: 'il DPO' },
  'system.specialCategories': { label: 'dati particolarmente delicati', question: 'Tratta dati particolarmente delicati (salute, opinioni, origine, dati biometrici…)?', askWho: 'il DPO' },
  'system.criminalData': { label: 'dati su condanne o reati', question: 'Tratta dati su condanne o reati?', askWho: 'il DPO' },
  'system.largeScale': { label: 'dati su larga scala', question: 'Tratta dati di moltissime persone (larga scala)?', askWho: 'il DPO' },
  'system.systematicMonitoringPublicArea': { label: 'sorveglianza di luoghi pubblici', question: 'Sorveglia in modo sistematico luoghi aperti al pubblico?', askWho: 'il DPO' },
  'system.thirdCountryTransfer': { label: 'dati fuori dall’UE', question: 'I dati personali vanno fuori dall’Unione europea?', askWho: 'il DPO o Acquisti' },
  'system.usesExternalProcessor': { label: 'fornitore esterno che tratta dati per noi', question: 'Un fornitore esterno tratta dati personali per nostro conto?', askWho: 'Acquisti o il DPO' },
  'system.dpiaScreeningHighRisk': { label: 'screening DPIA ad alto rischio', question: 'Lo screening preliminare dice che il trattamento può essere ad alto rischio per le persone?', askWho: 'il DPO' },
  'system.isGpaiModelProvider': { label: 'forniamo un modello per finalità generali', question: 'Siamo noi a fornire il modello di AI per finalità generali (per esempio un grande modello linguistico)?', askWho: 'l’IT o il responsabile dell’impiego' },
  // ---- fatti aggiunti dal Wizard (profilo.schema.json 0.3.1, 02-profilo-e-regole.md §3)
  'system.biometricInputs': { label: 'immagini o voci di persone', question: 'Entrano nel sistema immagini, video o registrazioni della voce di persone?', askWho: 'il responsabile dell’impiego' },
  'system.enablesRemoteMonitoringOfWorkers': { label: 'controllo a distanza dei dipendenti', question: 'Permette di vedere che cosa fa un singolo dipendente, quanto lavora e come?', askWho: 'HR o il responsabile dell’impiego' },
  'system.decidesOnEmployment': { label: 'decisioni sul rapporto di lavoro', question: 'Serve a decisioni su assunzioni, turni, promozioni o licenziamenti?', askWho: 'HR' },
  'system.affectsWorkOrganisation': { label: 'cambia l’organizzazione del lavoro', question: 'Cambia ritmi, turni, compiti o carichi di lavoro?', askWho: 'HR o il responsabile dell’impiego' },
  'system.consumerCreditScoring': { label: 'merito creditizio dei consumatori', question: 'Valuta se concedere credito a consumatori?', askWho: 'il responsabile dell’impiego' },
  'usecase.stage': { label: 'stato del progetto', question: 'Il progetto è un’idea, è in prova o è già in uso?', askWho: 'il responsabile dell’impiego' },
  'usecase.plannedGoLive': { label: 'data di avvio prevista', question: 'Quando pensate di partire?', askWho: 'il responsabile dell’impiego' },
  'usecase.realUsersOrExternalEffects': { label: 'prova con persone vere', question: 'Nella prova lo usano persone vere o ha effetti su clienti o dipendenti?', askWho: 'il responsabile dell’impiego' },
  'usecase.infersOutputs': { label: 'impara dai dati', question: 'Arriva ai risultati imparando dai dati o con un modello di AI?', askWho: 'l’IT o il fornitore' },
  'usecase.rulesOnlyHumanDefined': { label: 'solo regole fisse', question: 'Funziona solo con regole fisse scritte da voi o dal fornitore?', askWho: 'l’IT o il fornitore' },
  'usecase.vendorDeclaresAi': { label: 'il fornitore lo presenta come AI', question: 'Il fornitore lo presenta come intelligenza artificiale?', askWho: 'Acquisti' },
  'usecase.multipleUses': { label: 'più usi diversi', question: 'Serve a una cosa sola o a più cose diverse?', askWho: 'il responsabile dell’impiego' },
  'usecase.annexIProductOrSafetyComponent': { label: 'prodotto regolato o sua sicurezza', question: 'È un dispositivo medico o ne fa parte, oppure comanda un prodotto certificato o ne protegge la sicurezza?', askWho: 'il fornitore o il fabbricante' },
  'usecase.annexIThirdPartyAssessment': { label: 'certificazione di un ente esterno', question: 'Quel prodotto deve essere certificato da un ente esterno?', askWho: 'il fornitore o il fabbricante' },
  'usecase.art63Condition': { label: 'il sistema prepara soltanto il lavoro di chi decide', question: 'Che cosa fa il sistema nel lavoro della persona?', askWho: 'Compliance', reference: 'AI Act, art. 6, paragrafo 3' },
  'usecase.developedBy': { label: 'chi l’ha costruito', question: 'Chi l’ha costruito?', askWho: 'il responsabile dell’impiego' },
  'usecase.underTenantName': { label: 'con il nostro nome', question: 'Gli utenti lo vedono con il nostro nome?', askWho: 'il responsabile dell’impiego' },
  'usecase.offeredToThirdParties': { label: 'offerto ad altri', question: 'Lo mettiamo a disposizione di clienti o di altre organizzazioni?', askWho: 'il responsabile dell’impiego' },
  'usecase.usedByTenant': { label: 'lo usiamo noi', question: 'Lo usiamo noi, sotto la nostra autorità?', askWho: 'il responsabile dell’impiego' },
  'usecase.substantialModification': { label: 'modificato in modo importante', question: 'L’abbiamo modificato in modo importante rispetto a come lo dà il fornitore?', askWho: 'l’IT' },
  'usecase.retrainedOnOwnData': { label: 'riaddestrato sui nostri dati', question: 'L’abbiamo riaddestrato o affinato sui nostri dati?', askWho: 'l’IT' },
  'usecase.purposeDiffersFromVendor': { label: 'scopo diverso da quello del fornitore', question: 'Lo usiamo per uno scopo diverso da quello previsto dal fornitore?', askWho: 'il responsabile dell’impiego' },
  'usecase.importsFromOutsideEu': { label: 'importato da fuori UE', question: 'Lo importiamo da fuori dall’Unione europea per rivenderlo?', askWho: 'Acquisti' },
  'usecase.distributesThirdPartySystem': { label: 'rivenduto così com’è', question: 'Lo rivendiamo così com’è?', askWho: 'Acquisti' },
  'usecase.externalFacing': { label: 'parla con persone esterne', question: 'Parla o scrive con persone esterne (clienti, cittadini)?', askWho: 'il responsabile dell’impiego' },
  'usecase.createsMedia': { label: 'crea immagini, audio o video', question: 'Crea immagini, audio o video?', askWho: 'il responsabile dell’impiego' },
  'usecase.createsText': { label: 'crea testi', question: 'Crea testi?', askWho: 'il responsabile dell’impiego' },
  'usecase.outputsPublishedWithoutHumanReview': { label: 'pubblica senza revisione', question: 'Pubblicate i testi senza che una persona li riveda?', askWho: 'Comunicazione o il responsabile dell’impiego' },
  'usecase.existingLegalBasis': { label: 'base giuridica già esistente', question: 'C’è già una base giuridica per questi dati personali?', askWho: 'Compliance (privacy)' },
  'usecase.vendorAlreadyAssessed': { label: 'fornitore già verificato', question: 'Il fornitore è già stato verificato?', askWho: 'Compliance (registro fornitori)' },
  'usecase.vendorTrainsOnTenantData': { label: 'il fornitore usa i nostri dati per addestrare', question: 'Il fornitore usa i nostri dati per addestrare i suoi modelli?', askWho: 'Acquisti (condizioni del fornitore)' },
  'usecase.dataProcessedOnBehalfOf': { label: 'per conto di chi trattiamo i dati', question: 'Trattiamo i dati per noi o per conto dei clienti?', askWho: 'Compliance (privacy)' },
  'usecase.office': { label: 'ufficio che lo usa', question: 'Quale ufficio o funzione lo usa soprattutto?', askWho: 'il responsabile dell’impiego' },
  'usecase.resultVariesByPerson': { label: 'il risultato cambia per persona', question: 'Il risultato cambia a seconda della persona a cui si riferiscono i dati?', askWho: 'il responsabile dell’impiego' },
  'osservabile.p1': { label: 'chi riguarda il risultato', question: 'Il risultato riguarda persone? Chi sono?', askWho: 'il responsabile dell’impiego' },
  'osservabile.p2': { label: 'che cosa produce sulle persone', question: 'Che cosa produce su quelle persone?', askWho: 'il responsabile dell’impiego' },
  'osservabile.p3': { label: 'a che cosa serve il risultato', question: 'A che cosa serve quel risultato?', askWho: 'il responsabile dell’impiego' },
  ...Object.fromEntries(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'ba', 'bb'].map((l) => [
      `usecase.art5.${l}`,
      {
        label: `possibile uso vietato: ${ART5_PLAIN[l]}`,
        question: `Il sistema serve a ${ART5_PLAIN[l]}?`,
        askWho: 'Compliance',
        reference: `AI Act, art. 5, paragrafo 1, lettera ${l === 'ba' ? 'b bis)' : l === 'bb' ? 'b ter)' : `${l})`}`,
      },
    ]),
  ),
  ...Object.fromEntries(
    ['1a', '1b', '1c', '2', '3a', '3b', '3c', '3d', '4a', '4b', '5a', '5b', '5c', '5d', '6a', '6b', '6c', '6d', '6e', '7a', '7b', '7c', '7d', '8a', '8b'].map((p) => [
      `usecase.annexIII.${p}`,
      {
        label: `area sensibile: ${ANNEX_III_PLAIN[p] ?? (p.startsWith('6') ? 'attività di polizia' : 'migrazione, asilo e frontiere')}`,
        question: `Il sistema rientra nell’area sensibile «${ANNEX_III_PLAIN[p] ?? (p.startsWith('6') ? 'attività di polizia' : 'migrazione, asilo e frontiere')}»?`,
        askWho: 'Compliance',
        reference: `AI Act, Allegato III, punto ${p}`,
      },
    ]),
  ),
};

export const AI_ACT_CATEGORY_TEXT: Record<string, string> = {
  prohibited: 'pratica vietata',
  high_risk: 'alto rischio',
  annex_iii_not_high_risk: 'uso sensibile, ma non ad alto rischio',
  transparency_only: 'solo obblighi di trasparenza',
  minimal: 'rischio minimo',
  out_of_scope: 'fuori dall’AI Act',
};
export const AI_ACT_ROLE_TEXT: Record<string, string> = {
  deployer: 'utilizzatore',
  provider: 'fornitore',
  importer: 'importatore',
  distributor: 'distributore',
  authorised_representative: 'rappresentante autorizzato',
};
const ENUM_TEXT: Record<string, string> = {
  controller: 'titolare (decidiamo noi come e perché)',
  joint_controller: 'contitolare con altri',
  processor: 'responsabile per conto di altri',
  none: 'nessun dato personale',
  high: 'alto',
  medium: 'medio',
  low: 'basso',
  annex_i: 'Allegato I (prodotti regolati)',
  annex_iii: 'Allegato III (usi sensibili)',
  lt_10: 'meno di 10',
  '10_49': 'da 10 a 49',
  '50_249': 'da 50 a 249',
  gte_250: '250 o più',
};

/** Campi della scheda con un nome leggibile (usati in attività, dichiarazioni e registro). */
const COLUMN_TEXT: Record<string, string> = {
  name: 'nome',
  shortName: 'nome breve',
  description: 'descrizione',
  ownerId: 'responsabile dell’impiego',
  applicationId: 'applicativo',
  businessOwner: 'referente di business',
  purpose: 'finalità',
  process: 'processo',
  intendedUsers: 'utenti previsti',
  estimatedUsers: 'numero di utenti',
  impactedPersons: 'persone coinvolte',
  supportedDecisions: 'decisioni supportate',
  autonomyLevel: 'livello di autonomia',
  systemType: 'tipo di sistema',
  providerName: 'fornitore',
  modelName: 'modello',
  modelVersion: 'versione del modello',
  endpoint: 'indirizzo del servizio',
  usesRag: 'uso di documenti aziendali (RAG)',
  usesAgents: 'uso di agenti',
  hosting: 'dove gira',
  dependencies: 'dipendenze',
  dataCategories: 'categorie di dati',
  dataSources: 'fonti dei dati',
  personalData: 'dati personali',
  specialCategories: 'dati particolarmente delicati',
  legalBasis: 'base giuridica',
  retention: 'conservazione',
  dataLocation: 'dove stanno i dati',
  transfers: 'trasferimenti',
  criticality: 'criticità',
  aiActRoles: 'ruolo rispetto all’AI Act',
  aiActCategory: 'categoria AI Act',
  aiActClassStatus: 'stato della classificazione',
  highRiskRoute: 'motivo dell’alto rischio',
  annexIIIPoint: 'punto dell’Allegato III',
  art25RoleShift: 'diventati fornitori (art. 25)',
  riskLevel: 'rischio organizzativo',
  pilotEndsOn: 'fine della sperimentazione',
  pilotStartedOn: 'inizio della sperimentazione',
  lifecycleStatus: 'stato dell’impiego',
  roleVerifiedAt: 'verifica del ruolo',
  scopeRestriction: 'limitazioni d’uso',
  activationDate: 'data di attivazione',
  lastReviewDate: 'data dell’ultimo riesame',
  replacesSystemId: 'impiego sostituito',
};
const PROFILE_COLUMN: Record<string, string> = { personalData: 'system.personalData', specialCategories: 'system.specialCategories', aiActRoles: 'system.aiActRoles' };

/** Chiave del fatto del catalogo per un campo di dichiarazione (`profile.x`, `personalData`…), se è un fatto. */
export function factKeyOf(field: string): string | null {
  if (field.startsWith('profile.')) return `system.${field.slice(8)}`;
  if (field.startsWith('system.') || field.startsWith('tenant.')) return field;
  return PROFILE_COLUMN[field] ?? null;
}

/** Il nome è un campo della scheda o un fatto del catalogo con un'etichetta? */
export function knownField(field: string): boolean {
  const fk = factKeyOf(field);
  return !!COLUMN_TEXT[field] || !!(fk && FACT_TEXT[fk]);
}

/** Etichetta breve di un campo o di un fatto. */
export function fieldLabel(field: string): string {
  const fk = factKeyOf(field);
  if (fk && FACT_TEXT[fk]) return FACT_TEXT[fk].label;
  return COLUMN_TEXT[field] ?? field;
}

/** Domanda in parole semplici per un campo dichiarativo (fatti) o il suo nome. */
export function fieldQuestion(field: string): string {
  const fk = factKeyOf(field);
  if (fk && FACT_TEXT[fk]) return FACT_TEXT[fk].question;
  const label = COLUMN_TEXT[field] ?? field;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Valore in parole semplici. `names` risolve gli id delle persone. */
export function valueText(field: string, v: unknown, names?: (id: string) => string | null | undefined): string {
  if (v === null || v === undefined) return 'non lo sappiamo';
  if (typeof v === 'boolean') return v ? 'sì' : 'no';
  if (Array.isArray(v)) {
    if (!v.length) return 'nessuno';
    const roles = field === 'aiActRoles' || field === 'profile.aiActRoles' || field === 'system.aiActRoles';
    return v.map((x) => (roles ? AI_ACT_ROLE_TEXT[String(x)] ?? String(x) : String(x))).join(', ');
  }
  if (field === 'aiActCategory') return AI_ACT_CATEGORY_TEXT[String(v)] ?? String(v);
  if (field === 'ownerId') return names?.(String(v)) ?? 'un’altra persona';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return dateText(String(v));
  const k = String(v);
  return ENUM_TEXT[k] ?? AI_ACT_ROLE_TEXT[k] ?? AI_ACT_CATEGORY_TEXT[k] ?? k;
}

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
export function dateText(d: string): string {
  const [y, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
}

/** Azioni di decisione in parole semplici. */
export const DECISION_ACTION_TEXT: Record<string, string> = {
  approve: 'Approvato',
  approve_with_conditions: 'Approvato con condizioni',
  request_integration: 'Chiesta un’integrazione',
  restrict_scope: 'Uso limitato',
  suspend: 'Sospeso',
  reject: 'Respinto',
};

/** Nomi di workflow di genere femminile (accordo del participio nei riepiloghi: «Modifica rilevante completata»). */
const FEMININE_NAMES = new Set(['Modifica rilevante', 'Modifica rilevante dell’impiego']);
/** Participio accordato al nome del workflow: participle('Modifica rilevante', 'completato') → 'completata'. */
export function participle(name: string, masculine: string): string {
  return FEMININE_NAMES.has(name) ? masculine.replace(/o$/, 'a') : masculine;
}

/** Tipi di documento (EVT-…) in parole semplici. */
export const EVIDENCE_KIND_TEXT: Record<string, string> = {
  'EVT-CLASSIFICATION-MEMO': 'nota di classificazione',
  'EVT-REGISTRY-RECORD': 'scheda di registro',
  'EVT-LITERACY-PLAN': 'piano di formazione sull’AI',
  'EVT-OVERSIGHT-LOG': 'registro degli interventi di sorveglianza',
  'EVT-TEST-REPORT': 'report dei test',
  'EVT-PROHIBITED-SCREENING': 'verifica delle pratiche vietate',
  'EVT-RISK-ASSESSMENT': 'valutazione del rischio',
  'EVT-ROLE-ASSESSMENT': 'verifica del ruolo AI Act',
  'EVT-LEGAL-BASIS-ASSESSMENT': 'verifica della base giuridica',
  'EVT-BREACH-PROCEDURE': 'procedura per le violazioni di dati',
  'EVT-DPA': 'accordo sul trattamento dati (DPA)',
  'EVT-PRIVACY-NOTICE': 'informativa privacy',
  'EVT-PRIVACY-BY-DESIGN': 'misure di privacy fin dalla progettazione',
  'EVT-ROPA-ENTRY': 'voce del registro dei trattamenti',
  'EVT-SECURITY-ASSESSMENT': 'valutazione di sicurezza',
  'EVT-AFFECTED-PERSON-NOTICE': 'avviso alle persone interessate',
  'EVT-INPUT-DATA-CHECK': 'verifica dei dati in ingresso',
  'EVT-EXPLANATION-PROCEDURE': 'procedura per spiegare le decisioni',
  'EVT-FRIA': 'valutazione d’impatto sui diritti fondamentali (FRIA)',
  'EVT-DPIA': 'valutazione d’impatto privacy (DPIA)',
  'EVT-OVERSIGHT-ASSIGNMENT': 'nomina dei supervisori',
  'EVT-LOG-RETENTION': 'conservazione dei log',
  'EVT-MONITORING-REPORT': 'report di monitoraggio',
  'EVT-INSTRUCTIONS-FOR-USE': 'istruzioni per l’uso',
  'EVT-UI-NOTICE': 'avviso nell’interfaccia',
  'EVT-CONTENT-MARKING-TEST': 'prova della marcatura dei contenuti',
};

/** Obbligo in forma leggibile: titolo e riferimento, con il codice a parte. */
export type ObligationText = { code: string; title: string; reference: string };
export function obligationLine(o: ObligationText): string {
  return `${o.title} (${o.reference})`;
}

/**
 * «a» con l’articolo: «a» + «l’IT» → «all’IT», «il responsabile» → «al responsabile», «Acquisti» → «ad Acquisti»,
 * «Compliance» → «a Compliance». Per i testi composti con «lo chiediamo a …» (R4-07).
 */
export function toWhom(who: string): string {
  const w = who.trim();
  const m = /^(il|lo|la|i|gli|le|l’|l')\s*(.*)$/i.exec(w);
  if (m) {
    const art = m[1].toLowerCase();
    const map: Record<string, string> = { il: 'al ', lo: 'allo ', la: 'alla ', i: 'ai ', gli: 'agli ', le: 'alle ', 'l’': 'all’', "l'": 'all’' };
    return `${map[art]}${m[2]}`;
  }
  return /^[aA]/.test(w) ? `ad ${w}` : `a ${w}`;
}
