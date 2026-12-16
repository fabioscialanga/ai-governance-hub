/**
 * Viste del Wizard per l'interfaccia: scheda da mostrare, «Quello che ho capito», proposta, stato della schermata
 * (stato in parole semplici, chi agisce, azione principale). Solo presentazione: nessuna regola qui.
 */
import { evaluate, type Facts } from '../domain/applicability.js';
import { AI_ACT_CATEGORY_TEXT, AI_ACT_ROLE_TEXT, FACT_TEXT, dateText, toWhom, valueText } from '../domain/vocabulary.js';
import type { Bank, BankCard } from './bank.js';
import type { FactRec, PlannedRow, ReplayState, WizardRun } from './engine.js';
import { art5Letters, WIZARD_FACT_MAP } from './facts.js';
import { assess, type Assessment } from './rules/classify.js';
import { addDays } from '../util/dates.js';
import { wizardCatalog } from './rules/catalog.js';
import type { WizardCatalog } from './rules/catalog.js';
import type { Proposal, ProposedCategory } from './rules/evaluate.js';

export const CATEGORY_TEXT: Record<ProposedCategory, string> = {
  ...(AI_ACT_CATEGORY_TEXT as Record<string, string>),
  'minimal|transparency_only': 'rischio minimo o solo obblighi di trasparenza',
  gpai_a_compliance: 'modello di uso generale: decide Compliance',
  da_determinare: 'Non ancora inquadrabile: valgono gli obblighi più prudenti',
} as Record<ProposedCategory, string>;
/** Frase `what` quando la categoria non si può ancora proporre (risposte «non so» decisive). */
const UNDETERMINED_WHAT = 'Non ancora inquadrabile: finché Compliance non chiarisce le risposte «non so» valgono gli obblighi più prudenti';

const ROLE_ASK: Record<string, string> = {
  procurement: 'Acquisti',
  security: 'l’IT',
  system_owner: 'il responsabile del progetto',
  compliance: 'Compliance',
};

/** Etichette delle opzioni per (fatto, valore): «in prova» per usecase.stage = pilot. */
function optionLabels(bank: Bank): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of bank.cards) {
    for (const r of c.rows) {
      if (r.list) for (const o of r.options) m.set(`${r.list}=${o.key}`, o.label);
      for (const o of r.options) {
        const set = Object.entries(o.set ?? {});
        if (set.length === 1 || (set.length > 0 && r.facts.length === 1)) {
          for (const [k, v] of set) if (typeof v === 'string' && !m.has(`${k}=${v}`)) m.set(`${k}=${v}`, o.label);
        }
      }
    }
  }
  return m;
}
const LABEL_CACHE = new WeakMap<Bank, Map<string, string>>();
function labels(bank: Bank) {
  let m = LABEL_CACHE.get(bank);
  if (!m) LABEL_CACHE.set(bank, (m = optionLabels(bank)));
  return m;
}

export function factValueText(bank: Bank, key: string, v: unknown): string {
  if (v === null || v === undefined) return 'non lo sappiamo';
  const l = labels(bank);
  if (Array.isArray(v)) return v.length ? v.map((x) => l.get(`${key}=${x}`) ?? String(x)).join('; ') : 'nessuno';
  if (typeof v === 'string') {
    if (WIZARD_FACT_MAP.get(key)?.type === 'date') return dateText(v);
    return l.get(`${key}=${v}`) ?? valueText(key, v);
  }
  return valueText(key, v);
}

// ------------------------------------------------------------------ scheda

export type CardView = {
  id: string;
  kind: 'single' | 'multi' | 'grid';
  title: string;
  why: string;
  /** giro 18 (banca 0.3.5): rimando di legge del «perché» */
  reference: string | null;
  check: string | null;
  rows: {
    id: string;
    text: string;
    input: 'choice' | 'date' | 'lines';
    multiple: boolean;
    technical: boolean;
    options: { key: string; label: string; exclusive: boolean }[];
    /** null = sempre visibile; altrimenti visibile se le risposte alle righe precedenti corrispondono a una combinazione */
    visibleWhen: Record<string, string | null>[] | null;
  }[];
  /** risposte già date (ripresa o correzione) da preselezionare */
  previous: Record<string, string[]> | null;
};

export function cardView(card: BankCard, rows: PlannedRow[], previous: Record<string, string[]> | null): CardView {
  return {
    id: card.id,
    kind: card.kind,
    title: card.title,
    why: card.why,
    reference: card.reference ?? null,
    check: card.check ?? null,
    rows: rows.map(({ row, visibleWhen }) => ({
      id: row.id,
      text: row.text,
      input: row.input,
      multiple: row.multiple,
      technical: row.technical === true,
      options: row.input === 'date' ? [{ key: 'non_so', label: 'non so', exclusive: true }] : row.options.map((o) => ({ key: o.key, label: o.label, exclusive: o.exclusive === true })),
      visibleWhen,
    })),
    previous,
  };
}

/** Risposte stimate in tutto («Domanda 6 di circa 14»): già date + schede oggi dovute o sempre poste. */
export function estimateTotal(run: WizardRun, state: ReplayState): number {
  const F = run.F();
  let rest = 0;
  for (const c of run.bank.cards) {
    if (state.asked.includes(c.id)) continue;
    const due = c.always || (c.when && evaluate(c.when, F) === true);
    if (!due) continue;
    rest += c.kind === 'grid' ? c.rows.filter((r) => !r.when || evaluate(r.when, F) !== false).length : 1;
  }
  return state.answersCount + Math.max(rest, state.pending ? 1 : 0);
}

// ------------------------------------------------------------------ quello che ho capito

const GROUPS: { key: string; title: string; match: (k: string) => boolean }[] = [
  { key: 'cosa', title: 'Che cosa fa', match: (k) => /^usecase\.(stage|plannedGoLive|realUsersOrExternalEffects|infersOutputs|rulesOnlyHumanDefined|vendorDeclaresAi|multipleUses|office)$/.test(k) },
  {
    key: 'persone',
    title: 'Chi lo usa e su chi ha effetto',
    match: (k) => k.startsWith('osservabile.') || /^(system\.(affectsNaturalPersons|interactsWithNaturalPersons|solelyAutomatedDecisionLegalEffects|profiling)|usecase\.(externalFacing|resultVariesByPerson))$/.test(k),
  },
  { key: 'dati', title: 'Dati', match: (k) => /^(system\.(personalData|specialCategories|criminalData|biometricInputs|largeScale)|usecase\.dataProcessedOnBehalfOf)$/.test(k) },
  {
    key: 'ruolo',
    title: 'Chi l’ha fatto e con che nome',
    match: (k) => /^(usecase\.(developedBy|usedByTenant|offeredToThirdParties|underTenantName|retrainedOnOwnData|substantialModification|purposeDiffersFromVendor|importsFromOutsideEu|distributesThirdPartySystem)|system\.isGpaiModelProvider)$/.test(k),
  },
  { key: 'aree', title: 'Aree delicate e trasparenza', match: () => true },
];

export type UnderstoodItem = {
  key: string;
  label: string;
  value: unknown;
  valueText: string;
  status: 'known' | 'unknown';
  origin: 'answer' | 'deduction';
  originText: string;
  /** scheda da riaprire con «Correggi» (null per le deduzioni) */
  cardId: string | null;
  /** 0.6.1: conta per l'esito proposto */
  matters?: boolean;
  /** giro 18: rimando di legge della voce (fuori dall'etichetta) */
  reference?: string;
};

/**
 * «Quello che ho capito». `matters`: chiavi dei fatti che contano per l'esito (ragioni, fatti decisivi, domande sulle
 * persone): quelle voci hanno `matters: true` e vengono per prime nel loro gruppo (0.6.1).
 */
export function understood(bank: Bank, facts: Map<string, FactRec>, matters: Set<string> = new Set(), opts: { complete?: boolean } = {}) {
  const groups = GROUPS.map((g) => ({ key: g.key, title: g.title, items: [] as UnderstoodItem[] }));
  const art5: [string, FactRec][] = [];
  for (const [k, r] of facts) {
    const def = WIZARD_FACT_MAP.get(k);
    if (!def || def.internal) continue;
    if (k.startsWith('usecase.art5.')) {
      art5.push([k, r]);
      continue;
    }
    // dei 25 punti dell'Allegato III si mostrano solo quelli veri o ignoti
    if (k.startsWith('usecase.annexIII.') && r.value === false) continue;
    // R4-04 (0.6.2): un fatto dedotto e ignoto (un'area non ancora chiesta) non si mostra come «non lo sai»
    if (r.askedBy === 'DED' && r.status === 'unknown') continue;
    const askWho = FACT_TEXT[k]?.askWho ?? 'Compliance';
    const item: UnderstoodItem = {
      key: k,
      label: FACT_TEXT[k]?.label ?? k,
      ...(FACT_TEXT[k]?.reference ? { reference: FACT_TEXT[k].reference } : {}),
      value: r.value,
      valueText: factValueText(bank, k, r.value),
      status: r.status,
      origin: r.askedBy === 'DED' ? 'deduction' : 'answer',
      originText: r.status === 'unknown' ? `non lo sai: lo chiediamo ${toWhom(askWho)}` : r.askedBy === 'DED' ? 'ricavato dalle tue risposte' : 'hai risposto',
      cardId: r.askedBy === 'DED' ? null : r.askedBy,
      matters: matters.has(k) || k.startsWith('osservabile.') || (k.startsWith('usecase.annexIII.') && r.value !== false),
    };
    groups.find((g) => GROUPS.find((x) => x.key === g.key)!.match(k))!.items.push(item);
  }
  const aree = groups.find((g) => g.key === 'aree')!;
  const vietati = art5.filter(([, r]) => r.value !== false);
  if (art5.length && !vietati.length) {
    const origin = art5[0][1];
    aree.items.unshift({
      key: 'usecase.art5',
      label: 'usi vietati',
      value: false,
      valueText: 'hai dichiarato che non serve a nessuno degli usi vietati',
      status: 'known',
      origin: 'answer',
      originText: 'hai risposto',
      cardId: origin.askedBy === 'DED' ? null : origin.askedBy,
      matters: true,
    });
  }
  for (const [k, r] of vietati) {
    if (r.askedBy === 'DED' && r.status === 'unknown') continue;
    aree.items.unshift({
      key: k,
      label: FACT_TEXT[k]?.label ?? k,
      ...(FACT_TEXT[k]?.reference ? { reference: FACT_TEXT[k].reference } : {}),
      value: r.value,
      valueText: r.value === true ? 'possibile' : 'non lo sappiamo',
      status: r.status,
      origin: r.askedBy === 'DED' ? 'deduction' : 'answer',
      originText: r.status === 'unknown' ? 'non lo sai: lo valuta Compliance' : r.askedBy === 'DED' ? 'ricavato dalle tue risposte' : 'hai risposto',
      cardId: r.askedBy === 'DED' ? null : r.askedBy,
      matters: true,
    });
  }
  // da chiarire: fatti ignoti della sessione e fatti che la conversazione non chiede (chi può rispondere)
  // R4-04 (0.6.2): solo ciò che è pertinente al progetto. Le risposte «non so» date dall'utente; i fatti che la
  // conversazione non chiede solo a conversazione finita e solo se servono (dati personali, fornitore, alto rischio)
  const v = (k: string) => facts.get(k)?.value;
  const personal = v('system.personalData') === true || (facts.has('system.personalData') && facts.get('system.personalData')!.status === 'unknown');
  const vendor = ['vendor_product', 'vendor_product_customised', 'commissioned'].includes(String(v('usecase.developedBy')));
  const sensitiveArea = [...facts.entries()].some(([k, r]) => (k.startsWith('usecase.annexIII.') || k === 'usecase.annexIProductOrSafetyComponent') && r.value === true);
  const PERTINENT: Record<string, () => boolean> = {
    'system.usesExternalProcessor': () => personal && vendor,
    'system.thirdCountryTransfer': () => personal && vendor,
    'usecase.existingLegalBasis': () => personal,
    'usecase.vendorTrainsOnTenantData': () => vendor,
    'usecase.vendorAlreadyAssessed': () => vendor,
    'system.logsUnderTenantControl': () => sensitiveArea && v('usecase.usedByTenant') === true,
    'system.deployerControlsInputData': () => sensitiveArea && v('usecase.usedByTenant') === true,
  };
  const toClarify = [
    ...[...facts.entries()].filter(([k, r]) => r.status === 'unknown' && r.askedBy !== 'DED' && !WIZARD_FACT_MAP.get(k)?.internal).map(([k]) => k),
    ...(opts.complete ? Object.keys(bank.deferredFacts).filter((k) => !facts.has(k) && (PERTINENT[k]?.() ?? false)) : []),
  ];
  const clarify = {
    key: 'da_chiarire',
    title: 'Da chiarire',
    items: [...new Set(toClarify)].map((k) => ({
      key: k,
      label: FACT_TEXT[k]?.label ?? k,
      question: FACT_TEXT[k]?.question ?? k,
      askWho: bank.deferredFacts[k] ? ROLE_ASK[bank.deferredFacts[k]] ?? bank.deferredFacts[k] : FACT_TEXT[k]?.askWho ?? 'Compliance',
      // 0.6.2: già con la preposizione articolata («all’IT», «ad Acquisti»)
      askWhoText: `lo chiediamo ${toWhom(bank.deferredFacts[k] ? ROLE_ASK[bank.deferredFacts[k]] ?? bank.deferredFacts[k] : FACT_TEXT[k]?.askWho ?? 'Compliance')}`,
    })),
  };
  for (const g of groups) g.items.sort((a, b) => Number(b.matters === true) - Number(a.matters === true));
  const shown = groups.filter((g) => g.items.length);
  const items = shown.flatMap((g) => g.items);
  return {
    groups: shown,
    toClarify: clarify,
    // 0.6.1: quante voci in tutto e quante contano per l'esito (da mostrare prima, le altre dietro «Mostra tutto»)
    summary: { total: items.length, matters: items.filter((i) => i.matters).length },
    // 0.6.4: «ti ho capito» — una frase costruita solo con le scelte fatte (chi, che cosa produce, a che cosa serve)
    gist: gistOf(facts),
  };
}

// ------------------------------------------------------------------ proposta

/** Fatti ignoti che, da soli o a coppie, cambiano l'inquadramento (02 §6.2), solo tra gli ignoti della sessione. */
export function decisiveUnknowns(
  F: Facts,
  candidates: string[],
  cat: WizardCatalog,
  today: string,
  sig: (e: Assessment) => string = categorySignature,
): string[] {
  const values = (k: string): unknown[] | null => {
    const d = WIZARD_FACT_MAP.get(k);
    if (!d) return null;
    return d.type === 'boolean' ? [true, false] : d.type === 'enum' ? d.values! : null;
  };
  const keys = candidates.filter((k) => values(k) && (F[k] === undefined || F[k] === null));
  const base: string[] = [];
  const out = new Set<string>();
  for (const k of keys) {
    const s = new Set(values(k)!.map((v) => sig(assess({ ...F, [k]: v }, cat, today))));
    if (s.size > 1) out.add(k);
    else base.push(k);
  }
  const rest = base.slice(0, 12);
  for (let i = 0; i < rest.length; i++) {
    for (let j = i + 1; j < rest.length; j++) {
      const s = new Set<string>();
      for (const va of values(rest[i])!) for (const vb of values(rest[j])!) s.add(sig(assess({ ...F, [rest[i]]: va, [rest[j]]: vb }, cat, today)));
      if (s.size > 1) {
        out.add(rest[i]);
        out.add(rest[j]);
      }
    }
  }
  return [...out];
}

/**
 * Proposta per l'interfaccia. Con `ctx` (fatti e banca) la spiegazione usa le scelte dell'utente e dice che cosa fare
 * domani (0.6.2); senza, resta la spiegazione per regole (esami salvati prima della 0.6.2).
 */
export function proposalView(p: Proposal, decisive: string[], ctx?: { F: Facts; bank: Bank; today: string }) {
  const category = p.proposedCategory;
  const roles = {
    certain: p.rolesCertain.map((r) => ({ key: r, text: AI_ACT_ROLE_TEXT[r] ?? r })),
    toConfirm: p.rolesToConfirm.map((r) => ({ key: r, text: AI_ACT_ROLE_TEXT[r] ?? r })),
  };
  const roleText = roles.certain.length ? `; la vostra organizzazione è ${roles.certain.map((r) => ROLE_PLAIN[r.key] ?? r.text).join(' e ')}` : '';
  const what = category === 'da_determinare' ? `${UNDETERMINED_WHAT}${roleText}.` : `Proposta da confermare da Compliance: ${CATEGORY_TEXT[category]}${roleText}.`;
  return {
    category,
    categoryText: CATEGORY_TEXT[category],
    aiActCategory: p.category,
    route: p.route,
    points: p.points,
    stop: p.stop,
    screening: p.screening,
    roles,
    art25ToConfirm: p.art25ToConfirm,
    gdprRole: p.gdprRole,
    gdprRoleText: p.gdprRole ? valueText('gdprRole', p.gdprRole) : 'da chiarire',
    fastTrack: {
      value: p.fastTrack,
      text: p.fastTrack === 'no' ? 'percorso rapido escluso' : p.fastTrack === 'possibile' ? 'percorso rapido possibile: lo verifica Compliance' : 'percorso rapido',
      reasons: p.fastTrackReasons,
    },
    /** cancello delle persone: esame obbligatorio con il motivo (null se non scatta) */
    examRequired: p.examRequired,
    /** in modalità guidata sempre false */
    definitive: p.definitive,
    storyReadNotice: p.storyReadRequired ? 'Il racconto lo legge Compliance prima di confermare.' : null,
    provisional: p.provisional,
    reasons: p.reasons,
    firstStage: firstStageView(p),
    // 0.6.1: frasi che dicono che cosa significa per l'utente; il riferimento normativo è in warningDetails
    warnings: p.warnings.map((w) => WARNING_TEXT[w]?.text ?? w),
    warningDetails: p.warnings.map((w) => ({ code: WARNING_TEXT[w]?.code ?? w, text: WARNING_TEXT[w]?.text ?? w, reference: WARNING_TEXT[w]?.reference ?? w })),
    obligations: {
      applicable: p.requirements.filter((r) => r.status === 'applicable').length,
      undetermined: p.requirements.filter((r) => r.status === 'undetermined').length,
      toConfirm: p.requirements.filter((r) => r.toConfirm).map((r) => r.code),
    },
    explanation: ctx
      ? explainForPerson(p, ctx.F, ctx.bank, ctx.today, decisive)
      : { what, why: p.reasons.slice(0, 3).map((r) => r.text), whatWouldChange: decisive.map((k) => FACT_TEXT[k]?.question ?? k) },
    exam: p.exam,
  };
}

// ------------------------------------------------------------------ 0.6.1: avvisi, perché dei documenti, documenti più avanti

/** Ruoli dell'AI Act spiegati (il nome del regolamento tra virgolette, una volta sola). */
const ROLE_PLAIN: Record<string, string> = {
  deployer: 'chi usa il sistema sotto la propria responsabilità («utilizzatore» nel regolamento)',
  provider: 'chi fornisce il sistema, perché lo sviluppa o lo fa sviluppare («fornitore» nel regolamento)',
  importer: 'chi porta nell’Unione europea un sistema di un fornitore di fuori («importatore» nel regolamento)',
  distributor: 'chi rivende il sistema di altri («distributore» nel regolamento)',
  authorised_representative: 'chi rappresenta nell’Unione europea un fornitore di fuori («rappresentante autorizzato» nel regolamento)',
};

const WARNING_TEXT: Record<string, { code: string; text: string; reference: string }> = {
  'Statuto dei lavoratori art. 4: può servire l’accordo sindacale o l’autorizzazione prima dell’uso': {
    code: 'ITA.statuto-4',
    text: 'Poiché il sistema permette di vedere che cosa fa un singolo dipendente, prima di usarlo può servire un accordo con i sindacati o l’autorizzazione dell’Ispettorato del lavoro: verificalo con Compliance e HR.',
    reference: 'Statuto dei lavoratori (l. 300/1970), art. 4',
  },
  'd.lgs. 152/1997 art. 1-bis: informazione ai lavoratori': {
    code: 'ITA.152-1bis',
    text: 'I lavoratori vanno informati per iscritto, prima dell’uso, che un sistema automatizzato interviene su decisioni o controlli che li riguardano.',
    reference: 'd.lgs. 152/1997, art. 1-bis',
  },
  'd.lgs. 179/2026 art. 41': {
    code: 'ITA.179-41',
    text: 'Le decisioni su assunzioni, turni, promozioni o licenziamenti prese con l’aiuto dell’AI richiedono garanzie per i lavoratori (trasparenza, controllo umano): verificalo con Compliance e HR prima dell’uso.',
    reference: 'd.lgs. 179/2026, art. 41',
  },
  'd.lgs. 179/2026 art. 42': {
    code: 'ITA.179-42',
    text: 'Se il sistema cambia ritmi, turni o carichi di lavoro, l’organizzazione del lavoro va discussa con le rappresentanze dei lavoratori: verificalo con HR.',
    reference: 'd.lgs. 179/2026, art. 42',
  },
  'TUB art. 124-bis': {
    code: 'ITA.tub-124bis',
    text: 'Valutare se concedere credito a un consumatore richiede una verifica del merito creditizio secondo le regole bancarie: verificalo con Compliance.',
    reference: 'Testo unico bancario (d.lgs. 385/1993), art. 124-bis',
  },
};

const STAGE_WHY: Record<string, string> = {
  'T1-SCHEDA': 'È la carta d’identità del progetto: serve a tutti per sapere che cosa fa, chi lo usa e chi ne risponde.',
  'T1-NOTA': 'Fissa per iscritto perché il progetto non è vietato, in quale categoria rientra e che ruolo avete: è la base di tutti gli altri obblighi.',
  'T1-PRIV': 'Il sistema tratta dati personali: va registrato il trattamento e indicato su quale base giuridica si basa.',
  'T1-DPIA': 'Il trattamento può presentare rischi elevati per le persone: va valutato prima di partire, con il responsabile della protezione dei dati (DPO).',
  'T1-FRIA': 'Il sistema ad alto rischio incide sui diritti delle persone: va valutato l’impatto prima dell’uso.',
  'T1-RMSQMS': 'Chi fornisce un sistema ad alto rischio deve gestirne i rischi e la qualità per tutta la vita del sistema.',
  'T1-NONAI': 'Serve a documentare perché il progetto non rientra nella definizione di sistema di AI, con una nuova verifica tra 12 mesi.',
  'T1-ART5': 'Un possibile uso vietato va esaminato e deciso da Compliance e dal CAIO prima di qualunque altro passo.',
  'T1-GPAI': 'Chi fornisce un modello di uso generale ha regole proprie: decide Compliance come procedere.',
  'T1-PRIV?': 'Non è ancora chiaro se ci sono dati personali e chi li tratta: lo chiarisce Compliance (privacy).',
  'T1-DPIA?': 'Il responsabile della protezione dei dati (DPO) verifica se serve la valutazione d’impatto sulla protezione dei dati.',
  'T1-FRIA?': 'Compliance verifica se serve la valutazione d’impatto sui diritti fondamentali.',
};

const PHASE_TEXT: Record<string, string> = {
  design: 'in progettazione',
  pre_activation: 'prima dell’avvio',
  operation: 'in esercizio',
  event_driven: 'quando accade un evento',
};

/** Prima tappa con il «perché» di ogni voce e l'elenco degli obblighi che arriveranno più avanti (0.6.1). */
function firstStageView(p: Proposal) {
  const cat = wizardCatalog();
  const first = new Set([...p.firstStage.documents, ...p.firstStage.activities].flatMap((d) => d.evidence));
  const later = p.requirements
    .filter((r) => r.status === 'applicable')
    .map((r) => ({ r, c: cat.byCode.get(r.code) }))
    .filter((x): x is { r: (typeof p.requirements)[number]; c: NonNullable<typeof x.c> } => !!x.c && !x.c.evidence.some((e) => first.has(e)))
    .map(({ r, c }) => ({
      code: r.code,
      title: c.title,
      reference: c.reference,
      phase: c.phase,
      phaseText: PHASE_TEXT[c.phase] ?? c.phase,
      appliesFrom: r.appliesFrom,
      appliesFromText: dateText(r.appliesFrom),
      inForce: r.inForce,
      toConfirm: r.toConfirm,
    }))
    .sort((a, b) => a.appliesFrom.localeCompare(b.appliesFrom) || a.code.localeCompare(b.code));
  const withWhy = <T extends { id: string }>(xs: T[]) => xs.map((d) => ({ ...d, why: STAGE_WHY[d.id] ?? null }));
  return { documents: withWhy(p.firstStage.documents), activities: withWhy(p.firstStage.activities), later };
}

// ------------------------------------------------------------------ 0.6.2: spiegazione con le parole di chi risponde (R4-06)

/** Che cosa considera ad alto rischio ciascun punto dell'Allegato III, in parole semplici (DVL). */
const POINT_TEXT: Record<string, string> = {
  '1a': 'riconoscono le persone a distanza confrontando volto, voce o altri tratti con un archivio',
  '1b': 'classificano le persone in base a tratti del corpo',
  '1c': 'riconoscono emozioni o stati d’animo delle persone',
  '2': 'intervengono sulla sicurezza di reti essenziali (energia, acqua, gas, traffico, reti digitali)',
  '3a': 'decidono l’ammissione o il percorso di studio',
  '3b': 'valutano i risultati di chi studia',
  '3c': 'decidono il livello di istruzione a cui una persona può accedere',
  '3d': 'sorvegliano i comportamenti durante esami e prove',
  '4a': 'selezionano o valutano chi si candida a un lavoro, o mostrano annunci a persone scelte',
  '4b': 'valutano il lavoro delle persone o decidono compiti, premi, promozioni o licenziamenti',
  '5a': 'decidono chi riceve, perde o deve restituire una prestazione o un servizio pubblico',
  '5b': 'valutano l’affidabilità economica delle persone, per esempio per un prestito',
  '5c': 'decidono il prezzo o l’accettazione di un’assicurazione vita o salute',
  '5d': 'decidono la priorità di cura o di soccorso',
  '6a': 'sono usati da polizia, frontiere o asilo sulle persone',
  '6b': 'sono usati da polizia, frontiere o asilo sulle persone',
  '6c': 'sono usati da polizia, frontiere o asilo sulle persone',
  '6d': 'sono usati da polizia, frontiere o asilo sulle persone',
  '6e': 'sono usati da polizia, frontiere o asilo sulle persone',
  '7a': 'sono usati da polizia, frontiere o asilo sulle persone',
  '7b': 'sono usati da polizia, frontiere o asilo sulle persone',
  '7c': 'sono usati da polizia, frontiere o asilo sulle persone',
  '7d': 'sono usati da polizia, frontiere o asilo sulle persone',
  '8a': 'aiutano un giudice a ricostruire fatti o applicare norme',
  '8b': 'possono influenzare elezioni o il voto',
};

const list = (bank: Bank, key: string, v: unknown): string | null => {
  if (!Array.isArray(v) || !v.length) return null;
  const xs = v.filter((x) => x !== 'non_so' && x !== 'nessuno').map((x) => factValueText(bank, key, [x]));
  return xs.length ? xs.join('; ') : null;
};

/** Il primo passo che tocca all'utente, come azione con un verbo e il tempo indicativo (0.6.4). */
const FIRST_ACTION: Record<string, { text: string; effort: string; minutes: number }> = {
  'T1-SCHEDA': { text: 'rileggi la bozza già pronta della scheda del progetto e correggi ciò che non torna', effort: 'circa 15 minuti', minutes: 15 },
  'T1-DPIA': { text: 'fissa con il responsabile della protezione dei dati (DPO) un incontro per avviare la valutazione d’impatto sulla protezione dei dati', effort: 'un incontro di circa un’ora', minutes: 60 },
  'T1-RMSQMS': { text: 'chiedi al team di sviluppo di avviare il sistema di gestione dei rischi e della qualità', effort: 'circa 30 minuti per organizzarlo', minutes: 30 },
};

/** Spiegazione dell'esito costruita con le scelte dell'utente: che cosa proponiamo, perché, che cosa fare domani. */
export function explainForPerson(p: Proposal, F: Facts, bank: Bank, today: string, decisive: string[]) {
  const cat = p.proposedCategory;
  const why: string[] = [];
  const references: string[] = [];
  const p1 = list(bank, 'osservabile.p1', F['osservabile.p1']);
  const p2 = list(bank, 'osservabile.p2', F['osservabile.p2']);
  const p3 = list(bank, 'osservabile.p3', F['osservabile.p3']);
  if (cat === 'out_of_scope') why.push('Hai indicato che arriva ai risultati solo con regole fisse scritte da voi o dal fornitore.');
  else if (p1) why.push(`Hai indicato che il risultato riguarda: ${p1}${p2 ? `; che produce: ${p2}` : ''}${p3 ? `; e che serve a: ${p3}` : ''}.`);
  else if (Array.isArray(F['osservabile.p1']) && (F['osservabile.p1'] as string[]).includes('nessuno')) why.push('Hai indicato che il risultato non riguarda persone.');
  if (cat === 'prohibited') {
    why.push('Potrebbe rientrare in un uso vietato dal regolamento europeo sull’AI. Lo decide Compliance.');
    references.push(`AI Act, art. 5, paragrafo 1, lettera ${art5Letters(p.prohibitedLetters)}`);
  }
  else if (cat === 'high_risk' && p.route === 'annex_i') {
    why.push('Il regolamento europeo considera ad alto rischio i sistemi che fanno parte di un prodotto regolato (per esempio un dispositivo medico) o ne proteggono la sicurezza.');
    references.push('AI Act, art. 6, paragrafo 1, e Allegato I');
  }
  else if (cat === 'high_risk' && p.points.length) {
    why.push(`Il regolamento europeo considera ad alto rischio i sistemi che ${POINT_TEXT[p.points[0]] ?? 'rientrano nelle aree sensibili'}.`);
    references.push(`AI Act, Allegato III, punto ${p.points.join(', ')}`);
  }
  else if (cat === 'annex_iii_not_high_risk') {
    why.push('L’area è sensibile, ma hai indicato che il sistema non decide e non valuta le persone: è un’eccezione che Compliance deve verificare.');
    references.push(`AI Act, Allegato III, punto ${p.points.join(', ')}; art. 6, paragrafo 3`);
  }
  else if (cat === 'transparency_only') why.push('Il sistema parla con persone o crea contenuti: chi lo usa o li legge deve sapere che sono fatti da un’AI.');
  else if (cat === 'minimal' || cat === 'minimal|transparency_only') why.push('Dalle tue risposte non risulta un’area sensibile del regolamento europeo.');
  else if (cat === 'da_determinare') why.push('Alcune risposte «non so» impediscono di proporre una categoria: le chiarisce Compliance.');
  if (cat !== 'prohibited' && cat !== 'out_of_scope') {
    if (F['usecase.developedBy'] === 'tenant' || F['usecase.developedBy'] === 'commissioned') why.push('Lo costruite voi (o lo fate costruire per voi): avete anche gli obblighi di chi fornisce il sistema.');
    else if (F['usecase.usedByTenant'] === true) why.push('Lo usate voi: avete gli obblighi di chi utilizza il sistema.');
  }
  const due = dateText(addDays(today, 7));
  const mine = p.firstStage.documents.find((d) => d.forUser);
  const action = mine ? FIRST_ACTION[mine.id] : undefined;
  const tomorrow =
    cat === 'prohibited'
      ? `Primo passo: non avviare l’uso. Compliance ti contatta entro il ${dateText(addDays(today, 2))}.`
      : cat === 'out_of_scope'
        ? `Primo passo: per te non c’è niente da preparare. Compliance conferma che non è un sistema di AI entro il ${due} dall’invio.`
        : mine
          ? `Primo passo: ${action ? `${action.text} (${action.effort})` : `prepara «${mine.label}»`}. Dopo l’invio Compliance risponde entro il ${due}.`
          : `Primo passo: manda la proposta a Compliance, che risponde entro il ${due}.`;
  return {
    what:
      cat === 'prohibited'
        ? 'Possibile uso vietato: decide Compliance. Meglio non avviarlo finché non decide.'
        : cat === 'out_of_scope'
          ? 'Sembra che non sia un sistema di intelligenza artificiale: lo conferma Compliance.'
          : cat === 'da_determinare'
            ? `${UNDETERMINED_WHAT}${p.rolesCertain.length ? `; la vostra organizzazione è ${p.rolesCertain.map((r) => ROLE_PLAIN[r] ?? AI_ACT_ROLE_TEXT[r] ?? r).join(' e ')}` : ''}.`
            : `Proposta da confermare da Compliance: ${CATEGORY_TEXT[cat]}${p.rolesCertain.length ? `; la vostra organizzazione è ${p.rolesCertain.map((r) => ROLE_PLAIN[r] ?? AI_ACT_ROLE_TEXT[r] ?? r).join(' e ')}` : ''}.`,
    why: why.slice(0, 3),
    /** giro 18: i rimandi di legge della spiegazione, fuori dal testo */
    references,
    whatWouldChange: decisive.map((k) => FACT_TEXT[k]?.question ?? k),
    tomorrow,
    tomorrowDueDate: addDays(today, cat === 'prohibited' ? 2 : 7),
    // 0.6.4: tempo indicativo del primo passo che tocca all'utente (null se non c'è niente da preparare)
    tomorrowEffortMinutes: cat === 'prohibited' || cat === 'out_of_scope' ? null : action?.minutes ?? null,
  };
}

/** Firma «di categoria» per «che cosa cambierebbe»: solo ciò che cambia categoria, percorso, punti, ruoli (R4-06). */
export function categorySignature(e: Assessment): string {
  return JSON.stringify([e.category, e.route, e.points, e.rolesCertain, e.rolesToConfirm, e.screening, e.stop]);
}

/** Schede (domande) stimate in tutto per un impiego: già poste + schede oggi dovute o sempre poste (R4-08). */
export function estimateCards(run: WizardRun, state: ReplayState): number {
  const F = run.F();
  let rest = 0;
  for (const c of run.bank.cards) {
    if (state.asked.includes(c.id)) continue;
    if (c.always || (c.when && evaluate(c.when, F) === true)) rest++;
  }
  return state.asked.length + Math.max(rest, state.pending ? 1 : 0);
}

// ------------------------------------------------------------------ 0.6.4: «ti ho capito»

type People = { plain: string; dat: string; gen: string };
const GIST_PEOPLE: Record<string, People> = {
  candidati: { plain: 'i candidati', dat: 'ai candidati', gen: 'dei candidati' },
  dipendenti: { plain: 'i dipendenti', dat: 'ai dipendenti', gen: 'dei dipendenti' },
  studenti: { plain: 'gli studenti', dat: 'agli studenti', gen: 'degli studenti' },
  clienti: { plain: 'i clienti', dat: 'ai clienti', gen: 'dei clienti' },
  richiedenti: { plain: 'chi chiede una prestazione o un servizio', dat: 'a chi chiede una prestazione o un servizio', gen: 'di chi chiede una prestazione o un servizio' },
  pazienti: { plain: 'i pazienti', dat: 'ai pazienti', gen: 'dei pazienti' },
  pubblico: { plain: 'le persone presenti in un luogo', dat: 'alle persone presenti in un luogo', gen: 'delle persone presenti in un luogo' },
  giustizia: { plain: 'le persone coinvolte in attività di polizia o giustizia', dat: 'alle persone coinvolte in attività di polizia o giustizia', gen: 'delle persone coinvolte in attività di polizia o giustizia' },
  altre: { plain: 'altre persone', dat: 'ad altre persone', gen: 'di altre persone' },
};
const GIST_RESULT: Record<string, (w: People) => string> = {
  emozioni: (w) => `riconosce le emozioni ${w.gen}`,
  attenzione: (w) => `misura l’attenzione ${w.gen}`,
  riconosce: (w) => `riconosce ${w.plain} da volto, voce o altri tratti`,
  caratteristiche: (w) => `deduce caratteristiche ${w.gen} da volto o voce`,
  scelta: (w) => `sceglie tra ${w.plain}`,
  punteggio: (w) => `dà un punteggio ${w.dat}`,
  segnalazione: (w) => `segnala ${w.plain} da controllare`,
  proposta: (w) => `suggerisce che cosa fare con ${w.plain}`,
  verifica: (w) => `verifica l’identità ${w.gen}`,
  testi: (w) => `scrive o risponde ${w.dat}`,
  aggregato: () => 'produce solo statistiche anonime, nulla sul singolo',
};
const GIST_PURPOSE: Record<string, string> = {
  lavoro_selezione: 'per decidere chi chiamare a colloquio o assumere',
  lavoro_gestione: 'per decidere compiti, turni, premi o valutazioni',
  credito: 'per decidere un prestito o un altro credito',
  affitto: 'per valutare l’affidabilità economica',
  assicurazione: 'per il prezzo o l’accettazione di un’assicurazione vita o salute',
  sinistri: 'per rimborsi o sinistri',
  istruzione_voto: 'per un voto o il superamento di una prova',
  istruzione_accesso: 'per l’ammissione o il percorso di studio',
  istruzione_prove: 'per segnalare comportamenti durante esami o prove',
  prestazioni: 'per decidere chi riceve un aiuto o un servizio pubblico',
  soccorso: 'per decidere la priorità di cura o di soccorso',
  frode: 'per i controlli contro le frodi',
  commerciale: 'per offerte, prezzi o servizi commerciali',
  sicurezza: 'per la sicurezza delle persone',
  giustizia: 'in un procedimento di polizia, giustizia, frontiera o asilo',
  informazione: 'solo per informare',
};

/**
 * Frase di sintesi con le sole scelte dell'utente: c'è solo quando le persone e il risultato sono indicati (non «non
 * so»), e si limita alle combinazioni che si possono dire senza aggiungere nulla. Non legge il racconto.
 */
export function gistOf(facts: Map<string, FactRec>): string | null {
  const arr = (k: string) => {
    const v = facts.get(k)?.value;
    return Array.isArray(v) ? (v as string[]).filter((x) => x !== 'non_so') : [];
  };
  const who = arr('osservabile.p1').filter((x) => GIST_PEOPLE[x]);
  const what = arr('osservabile.p2').filter((x) => GIST_RESULT[x]);
  if (!who.length || !what.length || who.length > 2 || what.length > 2) return null;
  const join = (xs: string[]) => xs.join(' e ');
  const w: People = {
    plain: join(who.map((x) => GIST_PEOPLE[x].plain)),
    dat: join(who.map((x) => GIST_PEOPLE[x].dat)),
    gen: join(who.map((x) => GIST_PEOPLE[x].gen)),
  };
  const purposes = arr('osservabile.p3').filter((x) => GIST_PURPOSE[x]);
  const purpose = purposes.length === 1 ? ` ${GIST_PURPOSE[purposes[0]]}` : '';
  return `Da quello che ci hai detto finora: un sistema che ${join(what.map((x) => GIST_RESULT[x](w)))}${purpose}.`;
}
