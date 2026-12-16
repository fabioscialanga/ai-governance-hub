/**
 * Regole d'inquadramento (doc 08-wizard/02 §5.1–§5.4, §7): R-AI, R-CAT, R-GPAI, R-ROL, R-GDPR, R-FAST di base e
 * prima tappa. Porting di `wizard-eval/src/v2/engine2.ts` (`classify2`, `evaluate2`) in TypeScript stretto.
 * Funzioni PURE dei fatti: non ricevono mai il racconto (CA-03). Le condizioni dei requisiti si valutano con
 * `evaluate` di `domain/applicability.ts` (stesso linguaggio del catalogo, tre valori).
 */
import { evaluate, type Facts, type Tri } from '../../domain/applicability.js';
import { ANNEX_III_POINTS, ART5_LETTERS } from '../facts.js';
import { coded, type Coded } from './texts.js';
import type { WizardCatalog } from './catalog.js';

export const WIZARD_RULES_VERSION = 'wizard-rules-0.3.3';

const and = (...xs: Tri[]): Tri => (xs.some((x) => x === false) ? false : xs.some((x) => x === null) ? null : true);
const or = (...xs: Tri[]): Tri => (xs.some((x) => x === true) ? true : xs.some((x) => x === null) ? null : false);
const not = (x: Tri): Tri => (x === null ? null : !x);
export const known = (v: unknown): boolean => v !== undefined && v !== null;
const isTrue = (v: unknown): Tri => (known(v) ? v === true : null);

export type Roles = { provider: Tri; deployer: Tri; importer: Tri; distributor: Tri };
export type Reason = Coded & { rule: string; facts: string[] };
export type Stop = 'prohibited' | 'out_of_scope' | 'gpai' | null;
export type Screening = 'negative' | 'positive' | 'uncertain';
export type Category = 'prohibited' | 'high_risk' | 'annex_iii_not_high_risk' | 'transparency_only' | 'minimal' | 'out_of_scope';

export type Classification = {
  meetsAi: Tri;
  natureDoubt: boolean;
  screening: Screening;
  prohibitedLetters: string[];
  stop: Stop;
  category: Category | null;
  minimalOrTransparency: boolean;
  route: 'annex_i' | 'annex_iii' | null;
  points: string[];
  annexIToClarify: boolean;
  exceptionNotAssessed: boolean;
  roles: Roles;
  rolesCertain: string[];
  rolesToConfirm: string[];
  art25: Tri;
  art25ToConfirm: boolean;
  gdprRole: 'controller' | 'processor' | 'joint_controller' | 'none' | null;
  fast: Tri;
  provisional: Coded[];
  reasons: Reason[];
};

/** Fatti con la classificazione e i ruoli (prudenti) per valutare le regole del catalogo. */
export function withClassification(
  F: Facts,
  c: { category: string | null; route: string | null; point: string | null; roles: Roles; art25: Tri; gdprRole: string | null },
): Facts {
  return {
    ...F,
    'classification.aiActCategory': c.category,
    'classification.highRiskRoute': c.route,
    'classification.annexIIIPoint': c.point,
    'classification.art25RoleShift': c.art25,
    'system.aiActRoles': c.roles,
    'system.gdprRole': c.gdprRole,
  };
}

export function classify(F: Facts, cat: WizardCatalog): Classification {
  const reasons: Reason[] = [];
  const provisional: Coded[] = [];
  // R-AI
  const inf = isTrue(F['usecase.infersOutputs']);
  const rules = isTrue(F['usecase.rulesOnlyHumanDefined']);
  const vend = isTrue(F['usecase.vendorDeclaresAi']);
  let meetsAi: Tri = or(inf, and(vend, not(rules)));
  if (meetsAi !== true) meetsAi = inf === false && rules === true ? false : null;
  const natureDoubt = meetsAi === null;
  if (natureDoubt) provisional.push(coded('P.nature_doubt'));

  // R-ROL
  const dev = F['usecase.developedBy'];
  const name = isTrue(F['usecase.underTenantName']);
  const off = isTrue(F['usecase.offeredToThirdParties']);
  const used = isTrue(F['usecase.usedByTenant']);
  let providerCertain: Tri;
  let providerToConfirm = false;
  if (!known(dev)) providerCertain = null;
  else if (dev === 'tenant' || dev === 'commissioned') providerCertain = true;
  else if (dev === 'vendor_product_customised') {
    if (name === true) {
      providerCertain = false;
      providerToConfirm = true;
    } else providerCertain = name === false ? (off === true ? null : false) : null;
  } else {
    providerCertain = false;
    if (off === true && name === true) providerToConfirm = true;
  }
  const providerEval: Tri = providerToConfirm ? true : providerCertain;
  const roles: Roles = {
    provider: providerEval,
    deployer: used,
    importer: isTrue(F['usecase.importsFromOutsideEu']),
    distributor: isTrue(F['usecase.distributesThirdPartySystem']),
  };
  const rolesCertain = Object.entries({ provider: providerCertain, deployer: used, importer: roles.importer, distributor: roles.distributor })
    .filter(([, v]) => v === true)
    .map(([k]) => k);
  const rolesToConfirm = providerToConfirm ? ['provider'] : [];
  if (providerToConfirm) provisional.push(coded('P.provider_to_confirm'));
  if (providerCertain === true) reasons.push({ rule: 'R-ROL', ...coded('R-ROL.provider'), facts: ['usecase.developedBy'] });
  if (used === true) reasons.push({ rule: 'R-ROL', ...coded('R-ROL.deployer'), facts: ['usecase.usedByTenant'] });

  // R-AI → R-CAT-1 → R-GPAI → R-CAT-2/3/4
  let category: Category | null = null;
  let route: Classification['route'] = null;
  let points: string[] = [];
  let stop: Stop = null;
  let screening: Screening = 'negative';
  let annexIToClarify = false;
  let minimalOrTransparency = false;
  let exceptionNotAssessed = false;
  const letters = ART5_LETTERS.filter((l) => F[`usecase.art5.${l}`] === true);
  const lettersUnknown = ART5_LETTERS.filter((l) => !known(F[`usecase.art5.${l}`]));
  if (meetsAi === false) {
    category = 'out_of_scope';
    stop = 'out_of_scope';
    reasons.push({ rule: 'R-CAT-0', ...coded('R-CAT-0.out_of_scope'), facts: ['usecase.infersOutputs', 'usecase.rulesOnlyHumanDefined'] });
  } else if (letters.length) {
    screening = 'positive';
    category = 'prohibited';
    stop = 'prohibited';
    reasons.push({ rule: 'R-CAT-1', ...coded('R-CAT-1.prohibited', { letters: letters.join(', ') }), facts: letters.map((l) => `usecase.art5.${l}`) });
  } else if (F['system.isGpaiModelProvider'] === true) {
    stop = 'gpai';
    category = null;
    if (lettersUnknown.length) screening = 'uncertain';
    provisional.push(coded('P.gpai'));
    reasons.push({ rule: 'R-GPAI', ...coded('R-GPAI.provider'), facts: ['system.isGpaiModelProvider'] });
  } else {
    if (lettersUnknown.length) screening = 'uncertain';
    const P = ANNEX_III_POINTS.filter((p) => F[`usecase.annexIII.${p}`] === true) as string[];
    const U = ANNEX_III_POINTS.filter((p) => !known(F[`usecase.annexIII.${p}`]));
    let r3: 'high_risk' | 'annex_iii_not_high_risk' | 'none' | null;
    if (P.length) {
      const c = F['usecase.art63Condition'];
      const prof = F['system.profiling'];
      // R4-01 (0.3.2, DVL): con i punti biometrici (1a, 1b, 1c) l'eccezione dell'art. 6(3) non si applica dalle risposte:
      // riconoscere o classificare persone dai tratti del corpo difficilmente è un compito «limitato»; lo valuta il legale
      const biometric = P.some((p) => p === '1a' || p === '1b' || p === '1c');
      if (typeof c === 'string' && ['a', 'b', 'c', 'd'].includes(c) && prof === false && !biometric) r3 = 'annex_iii_not_high_risk';
      else {
        r3 = 'high_risk';
        if (!known(c) || !known(prof)) exceptionNotAssessed = true;
      }
    } else r3 = U.length ? null : 'none';
    const aI = F['usecase.annexIProductOrSafetyComponent'];
    const tp = F['usecase.annexIThirdPartyAssessment'];
    if (aI === true && tp === true) {
      category = 'high_risk';
      route = 'annex_i';
      points = P;
    } else if ((aI === true && !known(tp)) || !known(aI)) {
      if (aI === true) annexIToClarify = true;
      if (r3 === 'high_risk') {
        category = 'high_risk';
        route = 'annex_iii';
        points = P;
      } else category = null;
    } else if (r3 === 'high_risk' || r3 === 'annex_iii_not_high_risk') {
      category = r3;
      route = 'annex_iii';
      points = P;
      if (r3 === 'annex_iii_not_high_risk') reasons.push({ rule: 'R-CAT-3', ...coded('R-CAT-3.not_high_risk', { points: P.join(', ') }), facts: P.map((p) => `usecase.annexIII.${p}`) });
    } else if (r3 === null) category = null;
    else {
      const G = withClassification(F, { category: 'minimal', route: null, point: null, roles, art25: false, gdprRole: null });
      const t = or(...['AIA-50-1', 'AIA-50-2', 'AIA-50-3', 'AIA-50-4'].map((code) => evaluate(cat.byCode.get(code)!.applicability, G)));
      if (t === true) {
        category = 'transparency_only';
        reasons.push({ rule: 'R-CAT-4', ...coded('R-CAT-4.transparency'), facts: ['system.interactsWithNaturalPersons', 'system.generatesSyntheticContent'] });
      } else if (t === false) {
        category = 'minimal';
        reasons.push({ rule: 'R-CAT-4', ...coded('R-CAT-4.minimal'), facts: [] });
      } else {
        category = 'minimal';
        minimalOrTransparency = true;
        reasons.push({ rule: 'R-CAT-4', ...coded('R-CAT-4.minimal_or_transparency'), facts: [] });
      }
    }
    // gate rigido AIA-5: nessun esito con la verifica degli usi vietati aperta
    if (screening === 'uncertain') {
      category = null;
      reasons.push({ rule: 'R-CAT-1', ...coded('R-CAT.undetermined_screening'), facts: lettersUnknown.map((l) => `usecase.art5.${l}`) });
    } else if (category === null) reasons.push({ rule: 'R-CAT-3', ...coded('R-CAT.undetermined_points'), facts: U.map((p) => `usecase.annexIII.${p}`) });
    if (annexIToClarify && category === 'high_risk') provisional.push(coded('P.annex_i_route'));
    if (exceptionNotAssessed && category === 'high_risk') {
      reasons.push({ rule: 'R-CAT-3', ...coded('R-CAT-3.exception_not_shown'), facts: ['usecase.art63Condition', 'system.profiling'] });
    }
    if (category === 'high_risk') {
      reasons.push(
        route === 'annex_i'
          ? { rule: 'R-CAT-3', ...coded('R-CAT-3.high_risk_annex_i'), facts: ['usecase.annexIProductOrSafetyComponent', 'usecase.annexIThirdPartyAssessment'] }
          : { rule: 'R-CAT-3', ...coded('R-CAT-3.high_risk_annex_iii', { points: points.join(', ') }), facts: points.map((p) => `usecase.annexIII.${p}`) },
      );
    }
  }
  // art. 25(1) prudente
  const highCand: Tri = category === null ? (stop ? false : null) : category === 'high_risk';
  const vendorDev: Tri = known(dev) ? dev === 'vendor_product' || dev === 'vendor_product_customised' : null;
  const art25: Tri = and(highCand, vendorDev, or(name, isTrue(F['usecase.substantialModification']), isTrue(F['usecase.purposeDiffersFromVendor'])));
  const art25ToConfirm = art25 === true;
  if (art25ToConfirm) provisional.push(coded('P.art25_to_confirm'));
  // R-GDPR
  let gdprRole: Classification['gdprRole'] = null;
  const pd = F['system.personalData'];
  const ob = F['usecase.dataProcessedOnBehalfOf'];
  if (pd === false) gdprRole = 'none';
  else if (pd === true) {
    if (off === true) gdprRole = ob === 'clients' ? 'processor' : ob === 'joint' ? 'joint_controller' : ob === 'self' ? 'controller' : null;
    else if (off === false) gdprRole = ob === 'joint' ? 'joint_controller' : 'controller';
  }
  // R-FAST di base (il valore a tre stati è in evaluate.ts)
  const n = (k: string) => not(isTrue(F[k]));
  const fast: Tri = and(
    category === null ? null : category === 'minimal' || category === 'transparency_only',
    screening === 'negative' ? true : screening === 'positive' ? false : null,
    n('system.affectsNaturalPersons'),
    n('system.specialCategories'),
    n('system.criminalData'),
    n('system.largeScale'),
    n('system.decidesOnEmployment'),
    n('system.affectsWorkOrganisation'),
    n('system.enablesRemoteMonitoringOfWorkers'),
    n('usecase.vendorTrainsOnTenantData'),
    n('usecase.outputsPublishedWithoutHumanReview'),
  );
  if (F['usecase.stage'] === 'in_use' && category === 'high_risk') provisional.push(coded('P.in_use_transitional'));
  return {
    meetsAi,
    natureDoubt,
    screening,
    prohibitedLetters: letters,
    stop,
    category,
    minimalOrTransparency,
    route,
    points,
    annexIToClarify,
    exceptionNotAssessed,
    roles,
    rolesCertain,
    rolesToConfirm,
    art25,
    art25ToConfirm,
    gdprRole,
    fast,
    provisional,
    reasons,
  };
}

export type ReqStatus = 'applicable' | 'not_applicable' | 'undetermined';
export type StageItem = { id: string; label: string; evidence: string[]; who: string; forUser: boolean };
export type Assessment = Classification & {
  requirements: { code: string; status: ReqStatus; toConfirm: boolean; appliesFrom: string; inForce: boolean }[];
  firstStage: { documents: StageItem[]; activities: StageItem[] };
  warnings: string[];
};

function appliesFrom(r: { appliesFrom: { date?: string; preset?: { values: Record<string, string>; default: string } } }, route: string | null): string {
  if (r.appliesFrom.date) return r.appliesFrom.date;
  const p = r.appliesFrom.preset!;
  return (route && p.values[route]) || p.default;
}

function reqStatuses(F: Facts, cat: WizardCatalog, c: Pick<Classification, 'category' | 'route' | 'points' | 'roles' | 'art25' | 'gdprRole'>) {
  const pts: (string | null)[] = c.points.length ? c.points : [null];
  const m = new Map<string, ReqStatus>();
  for (const r of cat.requirements) {
    const vals = pts.map((p) => evaluate(r.applicability, withClassification(F, { category: c.category, route: c.route, point: p, roles: c.roles, art25: c.art25, gdprRole: c.gdprRole })));
    m.set(r.code, vals.some((v) => v === true) ? 'applicable' : vals.some((v) => v === null) ? 'undetermined' : 'not_applicable');
  }
  return m;
}

/** Inquadramento + obblighi + prima tappa (02 §7, §7.1). `today` è la data di riferimento (util/dates). */
export function assess(F: Facts, cat: WizardCatalog, today: string): Assessment {
  const c = classify(F, cat);
  const pgl = F['usecase.plannedGoLive'];
  const goLive = typeof pgl === 'string' && pgl > today ? pgl : today;
  const prudent = reqStatuses(F, cat, c);
  const relaxed =
    c.rolesToConfirm.length || c.art25ToConfirm
      ? reqStatuses(F, cat, {
          ...c,
          roles: { ...c.roles, provider: c.rolesToConfirm.length ? false : c.roles.provider },
          art25: c.art25ToConfirm ? false : c.art25,
        })
      : prudent;
  const requirements = cat.requirements.map((r) => {
    const status: ReqStatus = c.stop === 'prohibited' || c.stop === 'out_of_scope' ? 'not_applicable' : prudent.get(r.code)!;
    const af = appliesFrom(r, c.route);
    return { code: r.code, status, toConfirm: status === 'applicable' && relaxed.get(r.code) !== 'applicable', appliesFrom: af, inForce: af <= goLive };
  });
  const st = (code: string) => requirements.find((r) => r.code === code)?.status ?? 'not_applicable';
  const documents: StageItem[] = [];
  const activities: StageItem[] = [];
  if (c.stop === 'prohibited') {
    activities.push({ id: 'T1-ART5', label: 'Esito della verifica degli usi vietati e decisione', evidence: ['EVT-PROHIBITED-SCREENING'], who: 'Compliance e CAIO', forUser: false });
  } else if (c.stop === 'out_of_scope') {
    documents.push({ id: 'T1-NONAI', label: 'Valutazione della natura del sistema (non è AI), con nuova verifica tra 12 mesi', evidence: ['EVT-NON-AI-ASSESSMENT'], who: 'Compliance', forUser: false });
  } else if (c.stop === 'gpai') {
    activities.push({ id: 'T1-GPAI', label: 'Esame del caso «modello di uso generale» (fuori dal primo rilascio)', evidence: [], who: 'Compliance', forUser: false });
  } else {
    documents.push({ id: 'T1-SCHEDA', label: 'Scheda del progetto (bozza pronta da rileggere)', evidence: ['EVT-REGISTRY-RECORD'], who: 'tu', forUser: true });
    documents.push({
      id: 'T1-NOTA',
      label: 'Nota di inquadramento: usi vietati, categoria e ruolo (bozza pronta)',
      evidence: ['EVT-PROHIBITED-SCREENING', 'EVT-CLASSIFICATION-MEMO', 'EVT-ROLE-ASSESSMENT'],
      who: 'Compliance',
      forUser: false,
    });
    const priv = [st('GDPR-30'), st('GDPR-6-9')];
    if (priv.includes('applicable')) {
      documents.push({ id: 'T1-PRIV', label: 'Voce del registro dei trattamenti con la base giuridica (bozza pronta)', evidence: ['EVT-ROPA-ENTRY', 'EVT-LEGAL-BASIS-ASSESSMENT'], who: 'Compliance (privacy)', forUser: false });
    } else if (priv.includes('undetermined')) {
      activities.push({ id: 'T1-PRIV?', label: 'Chiarire se ci sono dati personali e chi li tratta', evidence: [], who: 'Compliance (privacy)', forUser: false });
    }
    if (st('GDPR-35') === 'applicable') documents.push({ id: 'T1-DPIA', label: 'Avvio della valutazione d’impatto sulla protezione dei dati', evidence: ['EVT-DPIA'], who: 'tu con il DPO', forUser: true });
    else if (st('GDPR-35') === 'undetermined') activities.push({ id: 'T1-DPIA?', label: 'Verificare se serve la valutazione d’impatto sulla protezione dei dati', evidence: [], who: 'DPO', forUser: false });
    if (st('AIA-27') === 'applicable') documents.push({ id: 'T1-FRIA', label: 'Avvio della valutazione d’impatto sui diritti fondamentali', evidence: ['EVT-FRIA'], who: 'Compliance con te', forUser: false });
    else if (st('AIA-27') === 'undetermined') activities.push({ id: 'T1-FRIA?', label: 'Chiarire se serve la valutazione d’impatto sui diritti fondamentali', evidence: [], who: 'Compliance', forUser: false });
    if (st('AIA-9') === 'applicable' || st('AIA-17') === 'applicable') {
      documents.push({ id: 'T1-RMSQMS', label: 'Avvio del sistema di gestione dei rischi e della qualità del fornitore', evidence: ['EVT-RMS-DOC', 'EVT-QMS-MANUAL'], who: 'team di sviluppo', forUser: true });
    }
  }
  const warnings: string[] = [];
  if (F['system.enablesRemoteMonitoringOfWorkers'] === true) warnings.push('Statuto dei lavoratori art. 4: può servire l’accordo sindacale o l’autorizzazione prima dell’uso');
  if (F['system.usedInWorkplace'] === true && (F['system.decidesOnEmployment'] === true || F['system.enablesRemoteMonitoringOfWorkers'] === true)) {
    warnings.push('d.lgs. 152/1997 art. 1-bis: informazione ai lavoratori');
  }
  if (F['system.decidesOnEmployment'] === true) warnings.push('d.lgs. 179/2026 art. 41');
  if (F['system.affectsWorkOrganisation'] === true) warnings.push('d.lgs. 179/2026 art. 42');
  if (F['system.consumerCreditScoring'] === true) warnings.push('TUB art. 124-bis');
  return { ...c, requirements, firstStage: { documents, activities }, warnings };
}

/** Firma «per decidere» (02 §6.2): inquadramento, ruolo, percorso rapido e prima tappa. */
export function signature(e: Assessment): string {
  return JSON.stringify([
    e.category,
    e.route,
    e.points,
    e.roles,
    e.rolesToConfirm,
    e.art25,
    e.gdprRole,
    e.fast,
    e.screening,
    e.stop,
    e.firstStage.documents.map((d) => d.id),
    e.firstStage.activities.map((d) => d.id),
  ]);
}
