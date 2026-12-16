/**
 * Client di «Cultura e adesione» (esperienze d'uso e risultati aggregati del questionario): contratto cul-0.1.2,
 * docs/contratto-api-cultura.md (§15 e §16: server come realizzato). I nomi delle rotte e dei campi stanno solo qui.
 * Mai l'autore di un'esperienza (salvo scelta), mai aree o ore d'invio; i risultati arrivano già sommati per area.
 * Le esperienze si mostrano come testo, mai come HTML: il server le restituisce identiche a come sono state scritte.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str } from './normalize';
import { t } from '../i18n';

export const CULTURE_MODULE = 'culture';
export const EXPERIENCES_FEATURE = 'experiences';
export const SURVEY_FEATURE = 'survey_import';

export type Outcome = 'success' | 'failure' | 'workaround';
export const OUTCOME_LABEL: Record<Outcome, string> = { success: t('È andata bene'), failure: t('È andata male'), workaround: t('Ho trovato un modo') };

export interface Experience {
  id: string; code: string | null; title: string; activity: string; whatWasDone: string; outcome: Outcome; outcomeLabel: string; advice: string;
  tool: string; publishedOn: string | null; authorName: string | null; countsInIndicator: boolean;
}
export interface MyExperience extends Experience {
  status: string; statusLabel: string; returnNote: string | null; submittedOn: string | null; canEdit: boolean; canWithdraw: boolean; version: number; whatHappensNext: string | null;
  systemId: string | null; toolName: string | null; authorVisible: boolean; writtenOnBehalf: boolean;
}
export interface CheckItem extends Experience { taskId: string | null; submittedOn: string | null; dueOn: string | null; writtenOnBehalf: boolean }
export interface ExperiencesPage {
  items: Experience[];
  nextCursor: string | null;
  summary: { headline: string; publishedInPeriod: number; failuresInPeriod: number; checksForMe: number; nextAction: { label: string; href: string } | null };
  results: { periodLabel: string; perceptions: number | null; respondents: number; invited: number; pct: number | null; scaleNote: string | null; note: string | null } | null;
  texts: { formWarning: string; showNameNote: string; why: string };
}

const s = (o: unknown, k: string) => str(o, k) ?? '';
const outcomeOf = (o: unknown): Outcome => (['success', 'failure', 'workaround'].includes(s(o, 'outcome')) ? (s(o, 'outcome') as Outcome) : 'success');

function experience(o: unknown): Experience {
  const outcome = outcomeOf(o);
  return {
    id: s(o, 'id'), code: str(o, 'code'), title: s(o, 'title'), activity: s(o, 'activity'), whatWasDone: s(o, 'whatWasDone'), outcome, outcomeLabel: str(o, 'outcomeLabel') ?? OUTCOME_LABEL[outcome],
    advice: s(o, 'advice'), tool: str(o, 'systemShortName') ?? str(o, 'systemName') ?? str(o, 'toolName') ?? '', publishedOn: str(o, 'publishedOn'), authorName: str(o, 'authorName'),
    countsInIndicator: bool(o, 'countsInIndicator') !== false,
  };
}

export function normalizeExperiences(r: unknown): ExperiencesPage {
  const sm = at(r, 'summary');
  const na = at(sm, 'nextAction');
  const rs = at(r, 'resultsSummary');
  const txt = at(r, 'texts');
  return {
    items: asArray(r, 'items').filter(isObj).map(experience),
    nextCursor: str(r, 'nextCursor') ?? (num(r, 'nextCursor') !== null ? String(num(r, 'nextCursor')) : null),
    summary: {
      headline: s(sm, 'headline'), publishedInPeriod: num(sm, 'publishedInPeriod') ?? 0, failuresInPeriod: num(sm, 'failuresInPeriod') ?? 0, checksForMe: num(sm, 'checksForMe') ?? 0,
      nextAction: isObj(na) ? { label: s(na, 'label'), href: s(na, 'href') } : null,
    },
    results: isObj(rs)
      ? { periodLabel: str(rs, 'periodLabel') ?? s(rs, 'period'), perceptions: num(rs, 'perceptions'), respondents: num(rs, 'responseRate.respondents') ?? 0, invited: num(rs, 'responseRate.invited') ?? 0, pct: num(rs, 'responseRate.pct'), scaleNote: str(rs, 'scaleNote'), note: str(rs, 'note') }
      : null,
    texts: {
      formWarning: str(txt, 'formWarning') ?? t('Non scrivere nomi di clienti o colleghi né dati riservati: prima della pubblicazione una persona controlla e, se serve, ti chiede di toglierli.'),
      showNameNote: str(txt, 'showNameNote') ?? t('Se non la selezioni, nessuno vede chi l’ha scritta: nemmeno chi la controlla.'),
      why: str(txt, 'why') ?? t('Chi usa gli strumenti ogni giorno sa cose che nessun corso insegna. Raccontare anche ciò che non ha funzionato evita che altri ripetano lo stesso errore.'),
    },
  };
}

/** Elenco delle esperienze pubblicate, a pagine (il cursore è una posizione). Filtri ammessi: strumento ed esito. */
export function useExperiences(filter: { systemId?: string; outcome?: Outcome }) {
  const { key, enabled } = useKey('experiences', filter);
  const q = useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) =>
      normalizeExperiences(await apiRequest<unknown>('/experiences', { signal, query: { ...(filter.systemId ? { systemId: filter.systemId } : {}), ...(filter.outcome ? { outcome: filter.outcome } : {}), ...(pageParam ? { cursor: pageParam } : {}) } })),
    getNextPageParam: (last) => last.nextCursor,
  });
  const first = q.data?.pages[0];
  return { ...q, data: first ? { ...first, items: q.data!.pages.flatMap((p) => p.items) } : undefined };
}

export function useMyExperiences() {
  const { key, enabled } = useKey('my-experiences');
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/me/experiences', { signal });
      return {
        retentionNote: str(r, 'retentionNote'),
        items: asArray(r, 'items').filter(isObj).map((o): MyExperience => ({
          ...experience(o), status: s(o, 'status'), statusLabel: s(o, 'statusLabel'), returnNote: str(o, 'returnNote'), submittedOn: str(o, 'submittedOn'),
          canEdit: bool(o, 'canEdit') === true, canWithdraw: bool(o, 'canWithdraw') === true, version: num(o, 'version') ?? 1, whatHappensNext: str(o, 'whatHappensNext'),
          systemId: str(o, 'systemId'), toolName: str(o, 'toolName'), authorVisible: bool(o, 'authorVisible') === true, writtenOnBehalf: bool(o, 'writtenOnBehalf') === true,
        })),
      };
    },
  });
}

/** Esperienze da controllare assegnate a chi guarda (HR, Compliance, CAIO): mai l'autore. */
export function useExperienceChecks(enabledFor: boolean) {
  const { key, enabled } = useKey('experience-checks');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFor,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/culture/experience-checks', { signal });
      return {
        guidance: str(r, 'guidance') ?? t('Verifica solo che non ci siano dati personali o riservati. Non si respinge per merito e il testo non si modifica.'),
        items: asArray(r, 'items').filter(isObj).map((o): CheckItem => ({ ...experience(o), taskId: str(o, 'taskId'), submittedOn: str(o, 'submittedOn'), dueOn: str(o, 'dueOn'), writtenOnBehalf: bool(o, 'writtenOnBehalf') === true })),
      };
    },
  });
}

export interface CultureOverview {
  headline: string; actor: string | null; nextAction: { label: string; href: string } | null;
  period: string | null; periodLabel: string | null; surveyId: string | null; surveyStatus: 'imported' | 'published' | null; surveyImportEnabled: boolean;
  canPublish: boolean; canUpload: boolean; canDiscard: boolean; canReplace: boolean;
  perceptions: { value: number | null; previous: number | null; comparable: boolean; comparableNote: string | null; scaleNote: string | null } | null;
  responseRate: { respondents: number; invited: number; pct: number | null } | null;
  byArea: { area: string; perceptions: number | null; previous: number | null; respondents: number; invited: number }[];
  byQuestion: { code: string; text: string; value: number | null; distributionPct: number[]; naPct: number | null }[] | null;
  experiences: { publishedInPeriod: number; failures: number; countingInPeriod: number; awaitingCheck: number } | null;
  signals: string[]; k: number | null; texts: { why: string | null; resultsNote: string | null };
}
export function normalizeCulture(r: unknown): CultureOverview {
  const st = at(r, 'status');
  const na = at(st, 'nextAction');
  const p = at(r, 'perceptions');
  const rr = at(r, 'responseRate');
  const ex = at(r, 'experiences');
  const bq = at(r, 'byQuestion');
  const ss = str(r, 'surveyStatus');
  return {
    headline: s(st, 'headline'), actor: str(st, 'actor'), nextAction: isObj(na) ? { label: s(na, 'label'), href: s(na, 'href') } : null,
    period: str(r, 'period'), periodLabel: str(r, 'periodLabel'), surveyId: str(r, 'surveyId'), surveyStatus: ss === 'imported' || ss === 'published' ? ss : null,
    surveyImportEnabled: bool(r, 'surveyImportEnabled') !== false,
    canPublish: bool(r, 'canPublish') === true, canUpload: bool(r, 'canUpload') === true, canDiscard: bool(r, 'canDiscard') === true, canReplace: bool(r, 'canReplace') === true,
    perceptions: isObj(p) ? { value: num(p, 'value'), previous: num(p, 'previous'), comparable: bool(p, 'comparable') === true, comparableNote: str(p, 'comparableNote'), scaleNote: str(p, 'scaleNote') } : null,
    responseRate: isObj(rr) ? { respondents: num(rr, 'respondents') ?? 0, invited: num(rr, 'invited') ?? 0, pct: num(rr, 'pct') } : null,
    byArea: asArray(r, 'byArea').filter(isObj).map((a) => ({ area: s(a, 'area'), perceptions: num(a, 'perceptions'), previous: num(a, 'previous'), respondents: num(a, 'respondents') ?? 0, invited: num(a, 'invited') ?? 0 })),
    byQuestion: Array.isArray(bq) ? bq.filter(isObj).map((q) => ({ code: s(q, 'code'), text: s(q, 'text'), value: num(q, 'value'), distributionPct: asArray(q, 'distributionPct').filter((x): x is number => typeof x === 'number'), naPct: num(q, 'naPct') })) : null,
    experiences: isObj(ex) ? { publishedInPeriod: num(ex, 'publishedInPeriod') ?? 0, failures: num(ex, 'failures') ?? 0, countingInPeriod: num(ex, 'countingInPeriod') ?? 0, awaitingCheck: num(ex, 'awaitingCheck') ?? 0 } : null,
    signals: asArray(r, 'signals').filter((x): x is string => typeof x === 'string'),
    k: num(r, 'k'),
    texts: { why: str(r, 'texts.why'), resultsNote: str(r, 'texts.resultsNote') },
  };
}
export function useCultureOverview() {
  const { key, enabled } = useKey('culture-overview');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeCulture(await apiRequest<unknown>('/culture/overview', { signal })) });
}

export interface CultureSettings { surveyImportOn: boolean; statusText: string; pending: boolean; canRequest: boolean; canDisable: boolean; mode: string | null }
export function useCultureSettings(enabledFor: boolean) {
  const { key, enabled } = useKey('culture-settings');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFor,
    queryFn: async ({ signal }): Promise<CultureSettings> => {
      const r = await apiRequest<unknown>('/culture/settings', { signal });
      return {
        surveyImportOn: bool(r, 'surveyImport.enabled') === true, statusText: s(at(r, 'surveyImport'), 'statusText'), pending: isObj(at(r, 'surveyImport.pending')),
        canRequest: bool(r, 'surveyImport.canRequest') === true, canDisable: bool(r, 'surveyImport.canDisable') === true, mode: str(r, 'mode'),
      };
    },
  });
}

export function useQuestionLibrary(enabledFor: boolean) {
  const { key, enabled } = useKey('culture-qlib');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFor,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/culture/question-library', { signal });
      return {
        version: s(r, 'version'), scale: asArray(r, 'scale').filter((x): x is string => typeof x === 'string'), naLabel: str(r, 'naLabel'),
        questions: asArray(r, 'questions').filter(isObj).map((q) => ({ code: s(q, 'code'), text: s(q, 'text') })),
        columns: asArray(at(r, 'fileTemplate'), 'columns').filter((x): x is string => typeof x === 'string'),
        notes: asArray(at(r, 'fileTemplate'), 'notes').filter((x): x is string => typeof x === 'string'),
      };
    },
  });
}

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of ['experiences', 'my-experiences', 'experience-checks', 'culture-overview', 'culture-settings', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
      all();
    },
  });
}

export interface ExperienceInput {
  title: string; activity: string; whatWasDone: string; outcome: Outcome; advice: string; systemId?: string; toolName?: string;
  authorVisible: boolean; writtenOnBehalf: boolean; noConfidentialDeclared: boolean;
}
export function useSubmitExperience() {
  return useWrite(async (v: ExperienceInput) => {
    const r = await apiRequest<unknown>('/experiences', { method: 'POST', body: v });
    return { whatHappensNext: str(r, 'whatHappensNext') };
  });
}
export function useEditExperience(id: string) {
  return useWrite((v: ExperienceInput & { version: number }) => apiRequest<unknown>(`/experiences/${enc(id)}`, { method: 'PUT', body: v }));
}
export function useWithdrawExperience(id: string) {
  return useWrite(() => apiRequest<unknown>(`/experiences/${enc(id)}/withdraw`, { method: 'POST', body: {} }));
}
/** Il controllo non tocca il testo (SoD-CUL-3): solo «pubblica» o «restituisci» con una nota. */
export function useCheckExperience(id: string) {
  return useWrite(async (v: { decision: 'publish' | 'return'; note?: string }) => {
    const r = await apiRequest<unknown>(`/experiences/${enc(id)}/check`, { method: 'POST', body: v });
    return { whatHappensNext: str(r, 'whatHappensNext') };
  });
}
export function usePublishSurvey(id: string) {
  return useWrite(() => apiRequest<unknown>(`/culture/surveys/${enc(id)}/publish`, { method: 'POST', body: {} }));
}
export function useDiscardSurvey(id: string) {
  return useWrite((v: { rationale: string }) => apiRequest<unknown>(`/culture/surveys/${enc(id)}/discard`, { method: 'POST', body: v }));
}
/** Caricamento dei risultati già sommati per area (CSV): il file non si conserva, si tengono solo gli aggregati. */
export function useImportSurvey() {
  return useWrite(async (v: { period: string; questionSetVersion: string; file: File }) => {
    const fd = new FormData();
    fd.append('period', v.period);
    fd.append('questionSetVersion', v.questionSetVersion);
    fd.append('file', v.file);
    const r = await apiRequest<unknown>('/culture/surveys/import', { method: 'POST', body: fd });
    return { whatHappensNext: str(r, 'whatHappensNext'), preview: str(r, 'preview.text'), ignored: asArray(at(r, 'preview'), 'ignoredColumns').filter((x): x is string => typeof x === 'string') };
  });
}
