/**
 * Esito proposto del Wizard (doc 08-wizard/02 §5.6, §5.9, §5.10, §5.12): cancello delle persone (R-PER),
 * Allegato I prudente (R-ANX-I), percorso rapido a tre valori (R-FAST), esito MAI definitivo in modalità guidata,
 * scheda d'esame per Compliance. Porting di `wizard-eval/src/v31/engine31.ts`.
 * Funzioni pure dei fatti: il racconto non entra mai (CA-03).
 */
import type { Facts } from '../../domain/applicability.js';
import { FACT_TEXT } from '../../domain/vocabulary.js';
import { OFFICES_ON_PEOPLE, PERSONE } from '../facts.js';
import { assess, known, type Assessment } from './classify.js';
import { coded, type Coded } from './texts.js';
import type { WizardCatalog } from './catalog.js';

export type Mode = 'guidata' | 'assistita';
export type FastTrack = 'no' | 'possibile' | 'si';
export type ProposedCategory = NonNullable<Assessment['category']> | 'minimal|transparency_only' | 'gpai_a_compliance' | 'da_determinare';
export type ExamCard = { motives: Coded[]; questions: Coded[]; returnRule: Coded };
export type Proposal = Assessment & {
  /** categoria proposta come nel riferimento (`catOf3`) */
  proposedCategory: ProposedCategory;
  /** motivo del cancello delle persone, se scatta su un esito minimo (null = non scatta) */
  examRequired: Coded | null;
  /** esito proposto senza riserve: in modalità guidata SEMPRE falso */
  definitive: boolean;
  /** nessuna categoria: «da determinare» */
  blocked: boolean;
  fastTrack: FastTrack;
  fastTrackReasons: Coded[];
  /** in modalità guidata Compliance legge il racconto prima di confermare (imposto dal server) */
  storyReadRequired: boolean;
  exam: ExamCard;
};

const OFFICE_LABEL: Record<string, string> = {
  personale: 'personale o risorse umane',
  clienti: 'clienti, vendite, crediti o assicurazioni',
  scuola: 'scuola o formazione',
  sportello: 'servizi sociali, sportello al pubblico, ente pubblico',
  sanita: 'sanità o soccorso',
  tecnica: 'produzione, logistica, tecnica o IT',
  amministrazione: 'amministrazione, legale, direzione o comunicazione',
  altro: 'altro',
};
const MINOR = ['minimal', 'transparency_only', 'minimal|transparency_only'];
/** Persone in contesti delicati (lavoro, istruzione, prestazioni, cure): R4-02 */
const SENSITIVE_PEOPLE = ['candidati', 'dipendenti', 'studenti', 'richiedenti', 'pazienti'];
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export function proposedCategoryOf(e: Assessment): ProposedCategory {
  if (e.stop === 'gpai') return 'gpai_a_compliance';
  if (e.category === null) return 'da_determinare';
  if (e.minimalOrTransparency) return 'minimal|transparency_only';
  return e.category;
}

/** R-PER: il sistema produce un risultato su persone identificabili che le riguarda? */
export function peopleGate(F: Facts): Coded | null {
  const p1 = known(F['osservabile.p1']) ? list(F['osservabile.p1']) : null;
  const p2 = known(F['osservabile.p2']) ? list(F['osservabile.p2']) : null;
  if (!p1) return coded('G.no_answer');
  if (p1.includes('non_so')) return coded('G.unknown_people');
  if (!p1.some((x) => PERSONE.includes(x))) {
    if (p1.includes('nessuno') && F['usecase.resultVariesByPerson'] === true) return coded('G.varies_by_person');
    const office = F['usecase.office'];
    if (p1.includes('nessuno') && typeof office === 'string' && OFFICES_ON_PEOPLE.includes(office)) return coded('G.office_on_people', { office: OFFICE_LABEL[office] });
    return null;
  }
  // R4-02 (0.3.2): per candidati, dipendenti, studenti, richiedenti e pazienti solo le statistiche anonime escludono il
  // cancello: anche un testo (es. il riassunto di un CV) può servire a sceglierli o valutarli
  const sensitive = p1.some((x) => SENSITIVE_PEOPLE.includes(x));
  const neutral = sensitive ? ['aggregato'] : ['testi', 'verifica', 'aggregato'];
  if (p2 && p2.length && p2.every((x) => neutral.includes(x))) return null;
  if (sensitive && p2 && p2.length && p2.every((x) => ['testi', 'verifica', 'aggregato'].includes(x))) {
    return coded('G.texts_on_sensitive', { people: p1.filter((x) => SENSITIVE_PEOPLE.includes(x)).join(', ') });
  }
  return coded('G.people', { people: p1.filter((x) => PERSONE.includes(x)).join(', '), results: p2 ? p2.filter((x) => x !== 'non_so').join(', ') : '' });
}

export function propose(F: Facts, cat: WizardCatalog, today: string, mode: Mode = 'guidata'): Proposal {
  let G = F;
  const extra: Coded[] = [];
  // R-ANX-I prudente
  if (F['usecase.annexIProductOrSafetyComponent'] === true && !known(F['usecase.annexIThirdPartyAssessment'])) {
    G = { ...F, 'usecase.annexIThirdPartyAssessment': true };
    extra.push(coded('P.annex_i_certification_unknown'));
  } else if (list(F['osservabile.p1']).some((x) => x === 'macchine' || x === 'pazienti') && !known(F['usecase.annexIProductOrSafetyComponent'])) {
    G = { ...F, 'usecase.annexIProductOrSafetyComponent': true, 'usecase.annexIThirdPartyAssessment': true };
    extra.push(coded('P.annex_i_role_unknown'));
  }
  const e = assess(G, cat, today);
  e.provisional.push(...extra);
  const proposedCategory = proposedCategoryOf(e);
  const gate = peopleGate(F);
  const examRequired =
    proposedCategory === 'annex_iii_not_high_risk'
      ? coded('G.exception_6_3', { points: e.points.join(', ') })
      : gate && MINOR.includes(proposedCategory)
        ? gate
        : null;
  if (examRequired) e.provisional.push(coded('P.minimal_exam', { reason: examRequired.text }));
  const blocked = proposedCategory === 'da_determinare';
  // R-FAST v3: no | possibile | si
  const no: Coded[] = [];
  const maybe: Coded[] = [];
  const t = (k: string) => F[k] === true;
  const u = (k: string) => !known(F[k]);
  const label = (k: string) => FACT_TEXT[k]?.label ?? k;
  if (e.stop === 'out_of_scope') no.push(coded('F.no.not_ai'));
  else if (blocked || !['minimal', 'transparency_only'].includes(e.category ?? '') || e.stop) no.push(coded('F.no.category'));
  if (e.screening !== 'negative') no.push(coded('F.no.screening'));
  if (F['usecase.stage'] === 'in_use' && e.stop !== 'out_of_scope') no.push(coded('F.no.in_use'));
  if (F['usecase.stage'] === 'pilot' && F['usecase.realUsersOrExternalEffects'] === true) maybe.push(coded('F.maybe.pilot_real_users'));
  if (t('usecase.externalFacing') && e.stop !== 'out_of_scope') no.push(coded('F.no.external'));
  if (gate && e.stop !== 'out_of_scope') no.push(coded('F.no.people'));
  for (const k of e.stop === 'out_of_scope' ? [] : [
    'system.affectsNaturalPersons',
    'system.specialCategories',
    'system.criminalData',
    'system.largeScale',
    'system.decidesOnEmployment',
    'system.affectsWorkOrganisation',
    'system.enablesRemoteMonitoringOfWorkers',
    'usecase.vendorTrainsOnTenantData',
    'usecase.outputsPublishedWithoutHumanReview',
  ]) {
    if (t(k)) no.push({ ...coded('F.no.fact', { fact: label(k) }), params: { fact: k } });
  }
  if (u('usecase.stage')) maybe.push(coded('F.maybe.stage_unknown'));
  if (t('system.interactsWithNaturalPersons') && u('usecase.externalFacing')) maybe.push(coded('F.maybe.external_unknown'));
  for (const k of ['system.specialCategories', 'system.criminalData', 'system.largeScale']) {
    if (F['system.personalData'] !== false && u(k)) maybe.push({ ...coded('F.maybe.fact_unknown', { fact: label(k) }), params: { fact: k } });
  }
  if (F['system.personalData'] !== false && F['usecase.existingLegalBasis'] !== true) maybe.push(coded('F.maybe.legal_basis'));
  if (F['usecase.vendorAlreadyAssessed'] !== true && F['usecase.developedBy'] !== 'tenant') maybe.push(coded('F.maybe.vendor_assessed'));
  if (u('usecase.vendorTrainsOnTenantData')) maybe.push(coded('F.maybe.vendor_training'));
  if (mode === 'guidata') maybe.push(coded('F.maybe.guided'));
  const fastTrack: FastTrack = no.length ? 'no' : maybe.length ? 'possibile' : 'si';
  const p2 = list(F['osservabile.p2']);
  if (F['usecase.art5.f'] === true && (p2.includes('emozioni') || p2.includes('attenzione'))) e.provisional.push(coded('P.art5f_exception'));
  if (mode === 'guidata') e.provisional.push(coded('P.guided_mode'));
  // R3-03: in modalità guidata nessun esito è definitivo
  const definitive =
    mode === 'assistita' && !blocked && !examRequired && !e.natureDoubt && !e.annexIToClarify && e.screening === 'negative' && !extra.length;
  return {
    ...e,
    proposedCategory,
    examRequired,
    definitive,
    blocked,
    fastTrack,
    fastTrackReasons: fastTrack === 'no' ? no : maybe,
    storyReadRequired: mode === 'guidata',
    exam: examCard(F, examRequired, mode, { category: proposedCategory, points: e.points, letters: e.prohibitedLetters }),
  };
}

/** R3-06: scheda d'esame per Compliance. Motivi e al massimo 4 domande puntuali, scelte dalle voci date. */
export function examCard(
  F: Facts,
  gate: Coded | null,
  mode: Mode,
  outcome: { category?: string; points?: string[]; letters?: string[] } = {},
): ExamCard {
  const p1 = list(F['osservabile.p1']);
  const p2 = list(F['osservabile.p2']);
  const p3 = list(F['osservabile.p3']);
  const motives: Coded[] = [];
  if (gate) motives.push(gate);
  if (mode === 'guidata') motives.push(coded('E.motive.guided'));
  const q: Coded[] = [];
  const add = (code: string) => {
    if (q.length < 4 && !q.some((x) => x.code === code)) q.push(coded(code));
  };
  // R4-10: per un possibile uso vietato le domande riguardano l'uso vietato, non le aree dell'Allegato III
  if (outcome.category === 'prohibited') {
    add('E.q.art5_check');
    add('E.q.art5_exception');
    // art. 5(1) b bis) e b ter): nota per Compliance sulle condizioni del par. 1 bis e sull'esclusione del par. 1 ter
    if ((outcome.letters ?? []).some((l) => l === 'ba' || l === 'bb')) add('E.q.art5_bis_conditions');
    return { motives: [coded('E.motive.prohibited', { letters: (outcome.letters ?? []).join(', ') }), ...motives.filter((m) => m.code !== 'E.motive.guided')], questions: q, returnRule: coded('E.return_rule') };
  }
  // R4-01: l'eccezione dell'art. 6(3) va verificata e documentata
  if (outcome.category === 'annex_iii_not_high_risk') add('E.q.exception_6_3');
  // R4-02: testi o verifiche su persone in contesti delicati
  if (gate?.code === 'G.texts_on_sensitive') add('E.q.texts_on_sensitive');
  if (p1.includes('nessuno')) add('E.q.no_people');
  if (p1.includes('altre')) add('E.q.other_people');
  if (p1.includes('richiedenti') || p3.includes('prestazioni') || (p3.includes('frode') && (F['usecase.office'] === 'sportello' || F['tenant.isPublicBody'] === true))) add('E.q.public_benefit');
  if (p1.includes('pazienti')) add('E.q.medical_device');
  if ((p1.includes('clienti') || p1.includes('altre')) && (p3.includes('commerciale') || p3.includes('frode')) && p2.some((x) => ['scelta', 'punteggio', 'segnalazione'].includes(x))) add('E.q.creditworthiness');
  if ((p1.includes('altre') || p1.includes('clienti')) && F['usecase.office'] === 'personale') add('E.q.job_ads');
  if (p1.some((x) => ['dipendenti', 'studenti', 'candidati'].includes(x)) && p2.some((x) => ['punteggio', 'segnalazione', 'scelta', 'proposta'].includes(x))) add('E.q.emotions');
  if ((p1.includes('clienti') || p1.includes('pubblico')) && p3.includes('commerciale')) add('E.q.manipulation');
  if (gate) add('E.q.decides');
  return { motives, questions: q, returnRule: coded('E.return_rule') };
}
