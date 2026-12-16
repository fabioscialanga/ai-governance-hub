/**
 * Usi non autorizzati (contratto shadow-0.1.0): vocabolario, etichette e regole pure (gate, coerenza dell'esito, piani di
 * tutela, controllo degli identificativi nei testi). Nessun accesso al database: le scritture sono in
 * `shadow-service.ts`, le decisioni su CHI agisce nel punto unico `policy.ts` (`decideShadowAct`, `pickShadowAssignee`).
 */
import { addDays } from '../util/dates.js';

export const MODULE = 'shadow_ai';
export const FEATURE = 'shadow_cases';
/** Soglia minima di numerosità: sotto questo numero un conteggio non si mostra («meno di 5»). */
export const K = 5;
export const MONITORING_DAYS = 60;
export const REPORTS_PER_DAY = 5;
export const WRONG_CODES_PER_HOUR = 20;
export const TECHNICAL_CASES_PER_MONTH = 200;

export const DATA_KEYS = ['customer_personal_data', 'employee_data', 'special_categories', 'confidential_business', 'source_code', 'research_results', 'public_info_only', 'dont_know'] as const;
export const OUTPUT_KEYS = ['internal_drafts', 'sent_to_customers', 'decisions_on_persons', 'published', 'dont_know'] as const;
export const USERS_KEYS = ['one', '2_5', '6_20', 'over_20', 'dont_know'] as const;
export const MEASURES = ['usage_guidance', 'data_restriction', 'specific_use_block', 'technical_tool_block'] as const;
export const OUTCOMES = ['regularised', 'regularised_with_conditions', 'trial', 'authorised_alternative', 'discontinued', 'suspended', 'accepted_low_risk'] as const;
export const PLANE_KEYS = ['personalData', 'tradeSecret', 'patentability'] as const;
export type PlaneKey = (typeof PLANE_KEYS)[number];
export type Tri = 'no' | 'yes' | 'unclear';

export const CHANNEL_LABEL: Record<string, string> = { self_report: 'segnalazione con nome', anonymous_form: 'segnalazione anonima', expense_claim: 'dalle note spese', technical_detection: 'rilevazione tecnica' };
export const DATA_LABEL: Record<string, string> = {
  customer_personal_data: 'dati di clienti', employee_data: 'dati di colleghi', special_categories: 'dati sanitari o particolari', confidential_business: 'informazioni riservate',
  source_code: 'codice sorgente', research_results: 'risultati di ricerca o di progetto', public_info_only: 'solo informazioni pubbliche', dont_know: 'non si sa',
};
export const OUTPUT_LABEL: Record<string, string> = { internal_drafts: 'bozze interne', sent_to_customers: 'testi mandati a clienti', decisions_on_persons: 'decisioni su persone', published: 'contenuti pubblicati', dont_know: 'non si sa' };
export const USERS_LABEL: Record<string, string> = { one: 'una persona', '2_5': 'da 2 a 5 persone', '6_20': 'da 6 a 20 persone', over_20: 'più di 20 persone', dont_know: 'numero di persone non noto' };
export const RISK_LABEL: Record<string, string> = { high: 'alto', medium: 'medio', low: 'basso' };
export const MEASURE_LABEL: Record<string, string> = { usage_guidance: 'indicazioni d’uso', data_restriction: 'divieto di inserire certi dati', specific_use_block: 'stop a un uso preciso', technical_tool_block: 'blocco tecnico dello strumento' };
export const PLANE_LABEL: Record<string, string> = { personalData: 'Dati personali', tradeSecret: 'Segreti aziendali', patentability: 'Proprietà intellettuale e brevetti' };
export const PLANE_OUTCOME_LABEL: Record<string, string> = {
  no_breach: 'Nessuna violazione di dati personali', breach_not_notifiable: 'Violazione possibile ma non da comunicare (rischio improbabile)', breach_notifiable: 'Violazione da comunicare all’autorità entro 72 ore',
  no_exposure: 'Nessuna esposizione', exposure_contained: 'Esposizione limitata, misure prese', exposure_serious: 'Esposizione seria: servono misure urgenti',
};
export const PLANE_OUTCOMES: Record<'personal_data' | 'ip', string[]> = { personal_data: ['no_breach', 'breach_not_notifiable', 'breach_notifiable'], ip: ['no_exposure', 'exposure_contained', 'exposure_serious'] };
export const OUTCOME_LABEL: Record<string, string> = {
  regularised: 'Autorizzare lo strumento', regularised_with_conditions: 'Autorizzare con regole', trial: 'Sperimentare fino a una data', authorised_alternative: 'Indicare uno strumento già autorizzato',
  discontinued: 'Vietare lo strumento', suspended: 'Sospendere l’uso', accepted_low_risk: 'Accettare: rischio basso',
};
export const OUTCOME_HELP: Record<string, string> = {
  regularised: 'Lo strumento entra nel registro come nuovo progetto, passando dal Wizard.',
  regularised_with_conditions: 'Come sopra, con regole d’uso precise finché servono.',
  trial: 'Si prova per un periodo limitato (al massimo 6 mesi), con regole; alla scadenza si decide.',
  authorised_alternative: 'Si indica uno strumento già autorizzato che copre lo stesso bisogno.',
  discontinued: 'Lo strumento non si usa più; va detto come si copre il bisogno.',
  suspended: 'Per un uso ad alto rischio con un rischio in atto: si ferma subito.',
  accepted_low_risk: 'Solo se il rischio è basso e si usano solo informazioni pubbliche.',
};
export const STEP_LABEL: Record<string, string> = {
  source_check: 'Verifica della fonte', risk: 'Valutazione del rischio e delle tutele', containment: 'Contenimento', block_decision: 'Decisione sul blocco', need: 'Analisi del bisogno',
  resolution: 'Decisione', regularisation: 'Avvio del progetto', monitoring: 'Osservazione', closure: 'Chiusura', closed: 'Chiuso',
};
export const ROLE_LABEL: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', security: 'Security', auditor: 'auditor interno', hr: 'HR', system_owner: 'responsabile', procurement: 'Acquisti', board: 'vertice' };
export const NEED_ANSWER_LABEL: Record<string, string> = { project_started: 'Progetto avviato nel Wizard', alternative: 'Indicato uno strumento già autorizzato', not_now: 'Non per ora' };

const PERSONAL = ['customer_personal_data', 'employee_data', 'special_categories'];
const TRADE = ['confidential_business', 'source_code'];
const PATENT = ['research_results', 'source_code'];
/** Esiti che lasciano in uso uno strumento (competenze) e che passano dal Wizard (regolarizzazione). */
export const KEEPS_TOOL = ['regularised', 'regularised_with_conditions', 'trial', 'authorised_alternative'];
export const NEEDS_PROJECT = ['regularised', 'regularised_with_conditions', 'trial'];
/** Ruoli che leggono tutti i casi (SH.2). Il vertice vede il riepilogo; gli altri i casi in cui hanno un compito. */
export const READ_ALL = ['caio', 'compliance', 'security', 'auditor', 'hr'];

export const STEP_CATEGORY: Record<string, string> = {
  source_check: 'shadow_ai_source', risk: 'shadow_ai_risk', containment: 'shadow_ai_containment', block_decision: 'shadow_ai_block', need: 'shadow_ai_need',
  resolution: 'shadow_ai_resolution', regularisation: 'shadow_ai_regularisation', closure: 'shadow_ai_closure',
};
export const STEP_DUE: Record<string, number> = { source_check: 5, risk: 7, containment: 2, block_decision: 2, need: 28, resolution: 14, regularisation: 20, closure: 10 };
export const CATEGORIES = [...Object.values(STEP_CATEGORY), 'shadow_ai_plane_personal_data', 'shadow_ai_plane_ip', 'shadow_ai_need_request', 'shadow_ai_population'];

export type TaskText = { title: string; why: string; label: string };
export const TASK_TEXT: Record<string, TaskText> = {
  shadow_ai_source: { title: 'Verificare che la rilevazione tecnica sia legittima', why: 'Tocca a te perché la verifica della fonte la firmano due persone diverse: una di HR e il DPO.', label: 'Verifica la fonte' },
  shadow_ai_risk: { title: 'Valutare il rischio e le tutele', why: 'Tocca a te perché valuti i rischi per l’organizzazione e non sei responsabile dell’area segnalata.', label: 'Valuta il rischio' },
  shadow_ai_containment: { title: 'Scegliere come contenere il rischio', why: 'Tocca a te perché le misure di contenimento le applica Security (o Compliance) e non sei responsabile dell’area segnalata.', label: 'Scegli la misura' },
  shadow_ai_block: { title: 'Decidere il blocco tecnico dello strumento', why: 'Tocca a te perché bloccare uno strumento lo decide il CAIO, non chi lo propone.', label: 'Apri la decisione' },
  shadow_ai_plane_personal_data: { title: 'Valutare se c’è una violazione di dati personali (entro 4 ore)', why: 'Tocca a te perché sei il DPO designato.', label: 'Valuta i dati personali' },
  shadow_ai_plane_ip: { title: 'Valutare l’esposizione di segreti o risultati brevettabili (entro 4 ore)', why: 'Tocca a te perché sei la funzione proprietà industriale.', label: 'Valuta segreti e brevetti' },
  shadow_ai_need: { title: 'Descrivere di che cosa c’è bisogno', why: 'Tocca a te perché sei responsabile dell’area: chi conosce il lavoro sa che cosa serve.', label: 'Descrivi il bisogno' },
  shadow_ai_resolution: { title: 'Decidere come coprire il bisogno', why: 'Tocca a te perché l’esito lo decide il CAIO, che non ha valutato il rischio.', label: 'Apri la decisione' },
  shadow_ai_regularisation: { title: 'Avviare il progetto per lo strumento autorizzato', why: 'Tocca a te perché sei responsabile dell’area.', label: 'Avvia il progetto' },
  shadow_ai_closure: { title: 'Verificare che l’uso non si sia ripresentato e chiudere', why: 'Tocca a te perché chiude una persona che non ha gestito il caso.', label: 'Chiudi il caso' },
  shadow_ai_need_request: { title: 'Rispondere a un bisogno raccontato', why: 'Tocca a te perché i nuovi strumenti li decide il CAIO.', label: 'Rispondi' },
  shadow_ai_population: { title: 'Indicare chi va formato sull’uso dello strumento', why: 'Tocca a te perché la popolazione da formare la indica HR.', label: 'Apri l’attività' },
};

/** Forma del caso letta dal database (camelCase), usata da regole, servizio e viste. */
export type RiskData = {
  dataInvolved: string[];
  outputsUsedFor: string[];
  vendorLocation: 'eu' | 'non_eu' | 'unknown' | null;
  specificRisk: 'high' | 'medium' | 'low' | null;
  noMarginChecks: { prohibitedPractice: Tri | null; highRiskWithRiskInUse: Tri | null };
  protectionPlanes: Partial<Record<PlaneKey, Tri | null>>;
  savedOn: string | null;
};
export type ContainmentData = { measure: string | null; note: string | null; blockCondition: string | null; blockRationale: string | null; alternativeSystemId: string | null; savedOn: string | null; blockStatus: 'proposed' | 'approved' | 'rejected' | null; blockOn: string | null; blockDecisionRationale: string | null };
export type NeedData = { activity: string | null; frequency: string | null; expectedBenefit: string | null; hrConsulted: boolean; describedOn: string | null };
export type ResolutionData = { outcome: string; rationale: string; conditions: string[]; alternativeSystemId: string | null; trialEndsOn: string | null; needCoveredHow: string | null; decidedOn: string; reserveReason: string | null };
export type SourceData = { hr?: { on: string; outcome: 'cleared' | 'not_cleared'; rationale: string } | null; dpo?: { on: string; outcome: 'cleared' | 'not_cleared'; rationale: string } | null };

export const emptyRisk = (data: string[] = [], outputs: string[] = []): RiskData => ({
  dataInvolved: data.filter((d) => d !== 'dont_know'),
  outputsUsedFor: outputs.filter((d) => d !== 'dont_know'),
  vendorLocation: null,
  specificRisk: null,
  noMarginChecks: { prohibitedPractice: null, highRiskWithRiskInUse: null },
  protectionPlanes: {},
  savedOn: null,
});
export const emptyContainment = (): ContainmentData => ({ measure: null, note: null, blockCondition: null, blockRationale: null, alternativeSystemId: null, savedOn: null, blockStatus: null, blockOn: null, blockDecisionRationale: null });
export const emptyNeed = (): NeedData => ({ activity: null, frequency: null, expectedBenefit: null, hrConsulted: false, describedOn: null });

export type Cond = { key: string; label: string; satisfied: boolean; detail: string | null };
export const unmetOf = (conds: Cond[]) => conds.filter((x) => !x.satisfied).map(({ key, label, detail }) => ({ key, label, detail }));
const isText = (v: unknown, min: number, max: number) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;

export const relevantPlanes = (data: string[]): PlaneKey[] => [
  ...(data.some((d) => PERSONAL.includes(d)) ? (['personalData'] as const) : []),
  ...(data.some((d) => TRADE.includes(d)) ? (['tradeSecret'] as const) : []),
  ...(data.some((d) => PATENT.includes(d)) ? (['patentability'] as const) : []),
];

export function riskConditions(orgUnitConfirmed: boolean, r: RiskData): Cond[] {
  const unknown = [
    !r.dataInvolved.length || r.dataInvolved.includes('dont_know') ? 'dati coinvolti' : null,
    !r.outputsUsedFor.length || r.outputsUsedFor.includes('dont_know') ? 'uso dei risultati' : null,
    !r.vendorLocation || r.vendorLocation === 'unknown' ? 'dove ha sede il fornitore' : null,
    !r.specificRisk ? 'livello di rischio' : null,
  ].filter(Boolean);
  const nm = r.noMarginChecks;
  const planes = relevantPlanes(r.dataInvolved).filter((p) => !r.protectionPlanes[p]);
  return [
    { key: 'area_confirmed', label: 'Area confermata', satisfied: orgUnitConfirmed, detail: orgUnitConfirmed ? null : 'Conferma o correggi l’area indicata da chi ha segnalato.' },
    { key: 'data_known', label: 'Dati, uso dei risultati, fornitore e rischio valutati (nessun «non so»)', satisfied: unknown.length === 0, detail: unknown.length ? `Manca: ${unknown.join(', ')}.` : null },
    { key: 'no_margin', label: 'Escluse pratiche vietate e uso ad alto rischio con rischio in atto', satisfied: !!nm.prohibitedPractice && !!nm.highRiskWithRiskInUse, detail: nm.prohibitedPractice && nm.highRiskWithRiskInUse ? null : 'Rispondi alle due domande «senza margine».' },
    { key: 'planes_set', label: 'Tutele valutate per i dati coinvolti', satisfied: planes.length === 0, detail: planes.length ? `Indica: ${planes.map((p) => PLANE_LABEL[p].toLowerCase()).join(', ')}.` : null },
  ];
}

/** Perché il blocco tecnico NON è ammesso (frase pronta), o null se lo è. */
export function blockRefusal(o: { sourceNotCleared: boolean; blockCondition?: string | null; blockRationale?: string | null; alternativeInCatalog: boolean }): string | null {
  if (o.sourceNotCleared) return 'La rilevazione tecnica non è utilizzabile: si possono applicare solo misure d’uso, non il blocco.';
  if (o.blockCondition === 'risk_not_tolerable') return isText(o.blockRationale, 50, 2000) ? null : 'Spiega in almeno 50 caratteri perché il rischio non può aspettare che il bisogno sia coperto.';
  if (o.blockCondition === 'alternative_available') return o.alternativeInCatalog ? null : 'Indica lo strumento autorizzato che le persone possono usare al posto di questo.';
  return 'Bloccare lo strumento è ammesso solo se il rischio non può aspettare la soluzione del bisogno, oppure se un’alternativa autorizzata è già disponibile. Altrimenti scegli una misura d’uso.';
}

export function needConditions(n: NeedData): Cond[] {
  const ok = isText(n.activity, 20, 1000) && isText(n.frequency, 2, 200) && isText(n.expectedBenefit, 5, 1000);
  return [{ key: 'need_described', label: 'Bisogno descritto: attività, frequenza, beneficio atteso', satisfied: ok, detail: ok ? null : 'Descrivi l’attività (almeno 20 caratteri), quanto spesso si fa e che cosa migliora.' }];
}

export function outcomesFor(r: RiskData, publishedAlternatives: number) {
  const prohibited = r.noMarginChecks.prohibitedPractice === 'yes';
  const highRisk = r.noMarginChecks.highRiskWithRiskInUse === 'yes';
  return OUTCOMES.map((value) => {
    let reason: string | null = null;
    if (prohibited && value !== 'discontinued') reason = 'Lo strumento è usato per una pratica vietata: si può solo vietarlo.';
    else if (highRisk && !['suspended', 'discontinued'].includes(value)) reason = 'Uso ad alto rischio con un rischio in atto: si può solo sospendere o vietare.';
    else if (value === 'suspended' && !highRisk) reason = 'La sospensione serve solo per un uso ad alto rischio con un rischio in atto.';
    else if (value === 'accepted_low_risk' && !(r.specificRisk === 'low' && r.dataInvolved.length > 0 && r.dataInvolved.every((d) => d === 'public_info_only'))) reason = 'Solo con rischio basso e solo informazioni pubbliche.';
    else if (value === 'authorised_alternative' && !publishedAlternatives) reason = 'Non c’è ancora uno strumento autorizzato nel catalogo.';
    return { value, label: OUTCOME_LABEL[value], help: OUTCOME_HELP[value], allowed: !reason, reason };
  });
}

export type ResolutionInput = { outcome?: string; conditions?: string[]; alternativeSystemId?: string | null; trialEndsOn?: string | null; needCoveredHow?: string | null };
export function resolutionConditions(o: { need: NeedData; risk: RiskData; openPlanes: string[]; publishedAlternatives: string[]; today: string }, b: ResolutionInput | null): Cond[] {
  const out: Cond[] = [
    ...needConditions(o.need),
    {
      key: 'planes_assessed',
      label: 'Tutele valutate da DPO e proprietà industriale',
      satisfied: o.openPlanes.length === 0,
      detail: o.openPlanes.length ? `In attesa: ${o.openPlanes.map((p) => (p === 'personal_data' ? 'dati personali (DPO)' : 'segreti e brevetti')).join(', ')}.` : null,
    },
  ];
  if (b) {
    const opt = outcomesFor(o.risk, o.publishedAlternatives.length).find((x) => x.value === b.outcome);
    let detail: string | null = !opt ? 'Scegli un esito.' : opt.reason;
    if (!detail && b.outcome === 'authorised_alternative' && !(b.alternativeSystemId && o.publishedAlternatives.includes(b.alternativeSystemId))) detail = 'Indica lo strumento autorizzato da usare al posto di questo.';
    if (!detail && (b.outcome === 'regularised_with_conditions' || b.outcome === 'trial') && !(b.conditions ?? []).some((x) => isText(x, 3, 500))) detail = 'Scrivi almeno una regola d’uso.';
    if (!detail && b.outcome === 'trial') {
      const max = addDays(o.today, 183);
      if (!b.trialEndsOn || b.trialEndsOn <= o.today || b.trialEndsOn > max) detail = 'La sperimentazione finisce tra domani e 6 mesi: indica la data.';
    }
    if (!detail && b.outcome === 'discontinued' && !isText(b.needCoveredHow, 20, 1000)) detail = 'Spiega come si copre il bisogno senza lo strumento (almeno 20 caratteri).';
    out.push({ key: 'outcome_consistent', label: 'Esito coerente con rischio e dati coinvolti', satisfied: !detail, detail });
  }
  return out;
}

/* ---- identificativi di persona nei testi (SH.12 punto 5) */
const ID_PATTERNS: RegExp[] = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/, // e-mail
  /(?:\+|\b)\d[\d\s.-]{7,}\d\b/, // telefono
  /\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/i, // codice fiscale
  /\bmatr(?:icola|\.)?\s*[:n°#]*\s*\w*\d/i, // matricola
];
export const normText = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Il campo (nome) che contiene un identificativo di persona, o null. `names`: nomi delle persone dell'organizzazione. */
export function personalIdentifierField(fields: Record<string, unknown>, names: string[]): string | null {
  const people = names.map((n) => normText(n).split(' ').filter(Boolean)).filter((p) => p.length >= 2);
  for (const [field, v] of Object.entries(fields)) {
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x !== 'string' || !x.trim()) continue;
      if (ID_PATTERNS.some((re) => re.test(x))) return field;
      const t = ` ${normText(x)} `;
      for (const parts of people) if (t.includes(` ${parts.join(' ')} `) || t.includes(` ${[...parts].reverse().join(' ')} `)) return field;
    }
  }
  return null;
}
/** Chiave dello strumento per riconoscere «stesso strumento × stessa area». */
export const toolKeyOf = (name: string) => normText(name).slice(0, 120);
