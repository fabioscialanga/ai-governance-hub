/**
 * Vocabolario dei fatti del Wizard (tipi e valori ammessi). Fonte: `docs/analisi/08-wizard/profilo.schema.json`
 * 0.3.1 e `02-profilo-e-regole.md` §3. I testi in parole semplici stanno in `domain/vocabulary.ts` (FACT_TEXT).
 *
 * Le chiavi `system.*` presenti anche nel catalogo (`tassonomia.json`) mantengono il nome; le chiavi `usecase.*` e
 * `osservabile.*` sono fatti dell'impiego raccolti dal Wizard. Le chiavi `wizard.*` sono ingressi interni delle
 * deduzioni (mai mostrate né scritte dalle schede).
 */
export type WizardFactType = 'boolean' | 'enum' | 'enumArray' | 'date';
export type WizardFactDef = { key: string; type: WizardFactType; values?: string[]; internal?: boolean };

export const ANNEX_III_POINTS = ['1a', '1b', '1c', '2', '3a', '3b', '3c', '3d', '4a', '4b', '5a', '5b', '5c', '5d', '6a', '6b', '6c', '6d', '6e', '7a', '7b', '7c', '7d', '8a', '8b'] as const;
export const ART5_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'ba', 'bb'] as const;

/**
 * Etichetta di una lettera dell'art. 5(1) come la scrive il testo ufficiale italiano (Reg. UE 2024/1689 consolidato
 * con il 2026/1744): le chiavi interne `ba`/`bb` (in inglese (ba)/(bb)) si mostrano «b bis)» e «b ter)». Unica
 * funzione per tutti i testi mostrati; le chiavi dei fatti (`usecase.art5.ba`, `.bb`) non cambiano.
 */
export function art5LetterLabel(letter: string): string {
  const l = String(letter).trim().toLowerCase().replace(/[()]/g, '');
  if (l === 'ba' || l === 'b bis' || l === 'bbis') return 'b bis)';
  if (l === 'bb' || l === 'b ter' || l === 'bter') return 'b ter)';
  return letter;
}
/** Elenco di lettere dell'art. 5(1) per i testi: «a, b bis)». */
export function art5Letters(letters: readonly string[] | null | undefined): string {
  return (letters ?? []).map(art5LetterLabel).join(', ');
}

export const P1_VALUES = ['candidati', 'dipendenti', 'studenti', 'clienti', 'richiedenti', 'pazienti', 'pubblico', 'giustizia', 'altre', 'macchine', 'reti', 'nessuno', 'non_so'];
export const P2_VALUES = ['emozioni', 'attenzione', 'riconosce', 'caratteristiche', 'scelta', 'punteggio', 'segnalazione', 'proposta', 'verifica', 'testi', 'aggregato', 'non_so'];
export const P3_VALUES = [
  'lavoro_selezione', 'lavoro_gestione', 'credito', 'affitto', 'assicurazione', 'sinistri', 'istruzione_voto', 'istruzione_accesso',
  'istruzione_prove', 'prestazioni', 'soccorso', 'frode', 'commerciale', 'sicurezza', 'giustizia', 'informazione', 'non_so',
];
export const PERSONE = ['candidati', 'dipendenti', 'studenti', 'clienti', 'richiedenti', 'pazienti', 'pubblico', 'giustizia', 'altre'];
export const OFFICES = ['personale', 'clienti', 'scuola', 'sportello', 'sanita', 'tecnica', 'amministrazione', 'altro'];
export const OFFICES_ON_PEOPLE = ['personale', 'clienti', 'scuola', 'sportello', 'sanita'];

const b = (key: string, internal = false): WizardFactDef => ({ key, type: 'boolean', ...(internal ? { internal } : {}) });

export const WIZARD_FACTS: WizardFactDef[] = [
  // natura del sistema e stato
  { key: 'usecase.stage', type: 'enum', values: ['idea', 'pilot', 'in_use'] },
  { key: 'usecase.plannedGoLive', type: 'date' },
  b('usecase.realUsersOrExternalEffects'),
  b('usecase.infersOutputs'),
  b('usecase.rulesOnlyHumanDefined'),
  b('usecase.vendorDeclaresAi'),
  b('usecase.multipleUses'),
  b('usecase.art5Screened', true),
  // usi vietati
  ...ART5_LETTERS.map((l) => b(`usecase.art5.${l}`)),
  // alto rischio
  b('usecase.annexIProductOrSafetyComponent'),
  b('usecase.annexIThirdPartyAssessment'),
  ...ANNEX_III_POINTS.map((p) => b(`usecase.annexIII.${p}`)),
  { key: 'usecase.art63Condition', type: 'enum', values: ['a', 'b', 'c', 'd', 'none'] },
  // ruolo
  { key: 'usecase.developedBy', type: 'enum', values: ['tenant', 'commissioned', 'vendor_product', 'vendor_product_customised'] },
  b('usecase.underTenantName'),
  b('usecase.offeredToThirdParties'),
  b('usecase.usedByTenant'),
  b('usecase.substantialModification'),
  b('usecase.retrainedOnOwnData'),
  b('usecase.purposeDiffersFromVendor'),
  b('usecase.importsFromOutsideEu'),
  b('usecase.distributesThirdPartySystem'),
  // trasparenza, persone, percorso rapido
  b('usecase.externalFacing'),
  b('usecase.createsMedia'),
  b('usecase.createsText'),
  b('usecase.outputsPublishedWithoutHumanReview'),
  b('usecase.existingLegalBasis'),
  b('usecase.vendorAlreadyAssessed'),
  b('usecase.vendorTrainsOnTenantData'),
  { key: 'usecase.dataProcessedOnBehalfOf', type: 'enum', values: ['self', 'clients', 'joint'] },
  { key: 'usecase.office', type: 'enum', values: OFFICES },
  b('usecase.resultVariesByPerson'),
  // osservabili (domande sulle persone)
  { key: 'osservabile.p1', type: 'enumArray', values: P1_VALUES },
  { key: 'osservabile.p2', type: 'enumArray', values: P2_VALUES },
  { key: 'osservabile.p3', type: 'enumArray', values: P3_VALUES },
  // fatti del catalogo e nuovi fatti system.*
  b('system.interactsWithNaturalPersons'),
  b('system.generatesSyntheticContent'),
  b('system.generatesDeepfake'),
  b('system.publishesTextPublicInterest'),
  b('system.emotionRecognitionOrBiometricCategorisation'),
  b('system.affectsNaturalPersons'),
  b('system.solelyAutomatedDecisionLegalEffects'),
  b('system.profiling'),
  b('system.usedInWorkplace'),
  b('system.deployerControlsInputData'),
  b('system.logsUnderTenantControl'),
  b('system.personalData'),
  b('system.specialCategories'),
  b('system.criminalData'),
  b('system.largeScale'),
  b('system.systematicMonitoringPublicArea'),
  b('system.thirdCountryTransfer'),
  b('system.usesExternalProcessor'),
  b('system.isGpaiModelProvider'),
  b('system.dpiaScreeningHighRisk'),
  b('system.biometricInputs'),
  b('system.enablesRemoteMonitoringOfWorkers'),
  b('system.decidesOnEmployment'),
  b('system.affectsWorkOrganisation'),
  b('system.consumerCreditScoring'),
  // ingressi interni delle deduzioni
  b('wizard.p2Unknown', true),
  b('wizard.p3Unknown', true),
];

export const WIZARD_FACT_MAP = new Map(WIZARD_FACTS.map((f) => [f.key, f]));

/** Fatti del tenant letti dalle impostazioni (mai chiesti nel Wizard). */
export const TENANT_FACT_KEYS = ['tenant.isPublicBody', 'tenant.providesPublicServices', 'tenant.employeeCountBand'];

/** Valore ammesso per il tipo del fatto? (null = ignoto, sempre ammesso) */
export function validFactValue(key: string, v: unknown): boolean {
  const f = WIZARD_FACT_MAP.get(key);
  if (!f) return false;
  if (v === null) return true;
  switch (f.type) {
    case 'boolean':
      return typeof v === 'boolean';
    case 'enum':
      return typeof v === 'string' && (f.values ?? []).includes(v);
    case 'enumArray':
      return Array.isArray(v) && v.every((x) => (f.values ?? []).includes(String(x)));
    case 'date':
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
  }
}
