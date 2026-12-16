/**
 * Wizard in modalità guidata (contratto 0.6.0, W.1–W.11): tipi e chiamate.
 * Il server sceglie le schede, traduce le risposte in fatti e calcola la proposta e i testi di stato (`screen`):
 * il client li mostra e non decide nulla da solo.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiRequestPage } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { t } from '../i18n';

export type WizardStatus = 'in_corso' | 'fermata' | 'inviata' | 'in_esame' | 'rimandata' | 'confermata' | 'chiusa' | 'scaduta' | 'abbandonata';

/** Sessioni concluse: non si risponde più. */
export const CLOSED_STATUSES = ['confermata', 'chiusa', 'scaduta', 'abbandonata'];

export interface RulesCheck {
  session: { bank: string; rules: string; catalog: string };
  current: { bank: string; rules: string };
  rulesChanged: boolean;
  bankChanged: boolean;
  notice: string | null;
}
export type ScreenState = 'story' | 'card' | 'proposal' | 'prohibited' | 'submitted' | 'in_review' | 'returned' | 'confirmed' | 'closed';

export interface WizardAction {
  key: string;
  label: string;
}

export interface WizardScreen {
  state: ScreenState | string;
  headline: string;
  actor: 'user' | 'compliance' | string;
  primaryAction: WizardAction | null;
  secondaryActions: WizardAction[];
  note: string | null;
  /** 0.8.0: avviso che prevale sull'esito (possibile uso vietato letto nel racconto) */
  alert?: string | null;
  /** 0.6.2: con più usi, l'esito di ciascuno in una riga */
  lines?: { useCase: string; title: string | null; text: string }[];
}

export interface CardOption {
  key: string;
  label: string;
  exclusive: boolean;
  /** 0.8.4: quante schede in più diventano dovute scegliendo questa voce (stima del server) */
  opensQuestions?: number | null;
}

export interface CardRow {
  id: string;
  text: string;
  input: 'choice' | 'date' | 'lines';
  multiple: boolean;
  technical: boolean;
  options: CardOption[];
  /** null = sempre visibile; altrimenti visibile se le risposte precedenti corrispondono ad almeno una combinazione */
  visibleWhen: Record<string, string | null>[] | null;
}

/** 0.8.0: proposta dell'assistente per una riga della scheda, con la frase da cui l'ha presa. */
export interface CardSuggestion {
  rowId: string;
  /** voci da evidenziare (mai da spuntare) */
  keys: string[];
  /** solo per la riga a righe di testo (Q-IMP-01): usi proposti, modificabili */
  lines?: string[];
  proposals: {
    id: string; key: string; valueText: string; quote: string; messageId: string | null; source: 'model' | 'server' | string; note: string | null;
    /** 0.8.3: valore precedente in contrasto, da mostrare sotto («Prima avevi scritto: «…»») */
    previously?: { valueText: string; quote: string; messageId: string | null; text: string } | null;
  }[];
}

/** 0.8.3 (AE): dal secondo lavoro, «Per questo lavoro vale lo stesso?» con le risposte del lavoro precedente. */
export interface SameAs {
  useCase: string;
  useCaseTitle: string | null;
  question: string;
  yes: { key: string; label: string };
  no: { key: string; label: string };
  /** true: persone coinvolte e usi vietati, da mostrare per esteso */
  detail: boolean;
  answers: { rowId: string; text: string; keys: string[]; labels: string[] }[];
}

export interface WizardCard {
  id: string;
  kind: 'single' | 'multi' | 'grid';
  title: string;
  why: string;
  check: string | null;
  rows: CardRow[];
  previous: Record<string, string[]> | null;
  /** 0.8.0 */
  suggestions?: CardSuggestion[];
  assistantNote?: string | null;
  /** 0.6.1: scheda già risposta riaperta (correzione o rimando) */
  reopened?: boolean;
  /** 0.6.1: solo in GET …/cards/:cardId */
  editable?: boolean;
  /** 0.8.3 Q-IMP-01: quante domande in più per ogni lavoro aggiunto, da dire PRIMA della conferma */
  extraPerUse?: { cards: number; text: string } | null;
  /** 0.8.3 Q-IMP-02: le righe scritte, quelle delicate, l'avviso del server */
  lines?: string[];
  delicateLines?: string[];
  warning?: string | null;
  /** 0.8.4: lavoro nato dall'unione di più righe: da mostrare in alto su ogni scheda */
  mergedLines?: { lines: string[]; text: string } | null;
  /** 0.8.5: sulle schede su persone e usi vietati, una domanda per ogni riga delicata del lavoro unito */
  lineChecks?: { line: string; question: string }[];
  /** 0.8.3: «vale lo stesso?» (null se il lavoro precedente non ha risposto a questa scheda) */
  sameAs?: SameAs | null;
}

export interface UnderstoodItem {
  key: string;
  label: string;
  value: unknown;
  valueText: string;
  status: 'known' | 'unknown';
  origin: 'answer' | 'deduction' | string;
  originText: string;
  cardId: string | null;
  /** 0.6.1: conta per l'esito */
  matters?: boolean;
}

export interface ToClarifyItem {
  key: string;
  label: string;
  question: string;
  askWho: string;
  /** 0.6.3: «lo chiediamo all’IT», già composto */
  askWhoText?: string;
}

export interface Understood {
  groups: { key: string; title: string; items: UnderstoodItem[] }[];
  toClarify: { key: string; title: string; items: ToClarifyItem[] };
  summary?: { total: number; matters: number };
  /** 0.6.4: «Da quello che mi hai detto finora: …» (può mancare) */
  gist?: string | null;
}

export interface Coded {
  code: string;
  text: string;
  params?: Record<string, unknown>;
  /** 0.10.0: riferimento di legge separato dal testo (si mostra solo dentro «Perché conta») */
  reference?: string | null;
  /** 0.10.0, domande d'esame: guida completa (vedi features/wizard/examQuestions.ts) */
  ifYes?: string | null;
  ifNo?: string | null;
  why?: string | null;
  examples?: { yes?: string; no?: string } | null;
  labels?: { yes?: string; no?: string } | null;
  detailRequiredOn?: string | null;
  detailLabel?: string | null;
  conditions?: string | null;
  checkWithLawyer?: boolean | null;
  toReview?: string | null;
}

export interface StageItem {
  id: string;
  label: string;
  evidence: string[];
  who: string;
  forUser: boolean;
  why?: string | null;
}

export interface LaterItem {
  code: string;
  title: string;
  reference: string;
  phase: string;
  phaseText: string;
  appliesFrom: string | null;
  appliesFromText: string | null;
  inForce: boolean;
  toConfirm: boolean;
}

export interface WizardProposal {
  category: string;
  categoryText: string;
  aiActCategory: string | null;
  route: string | null;
  points: string[];
  stop: string | null;
  screening: 'negative' | 'positive' | 'uncertain' | string;
  roles: { certain: { key: string; text: string }[]; toConfirm: { key: string; text: string }[] };
  art25ToConfirm: boolean;
  gdprRole: string | null;
  gdprRoleText: string | null;
  fastTrack: { value: 'no' | 'possibile' | 'si' | string; text: string; reasons: Coded[] };
  examRequired: Coded | null;
  definitive: false;
  storyReadNotice: string;
  provisional: Coded[];
  reasons: (Coded & { rule?: string; facts?: string[] })[];
  firstStage: { documents: StageItem[]; activities: StageItem[]; later?: LaterItem[] };
  warnings: string[];
  warningDetails?: { code: string; text: string; reference: string }[];
  frozen?: boolean;
  obligations: { applicable: number; undetermined: number; toConfirm: string[] };
  /** 0.8.0: avvisi dal racconto; quello critico prevale sull'esito */
  alerts?: { kind: string; severity: 'critical' | 'warning' | string; text: string; letters?: string[]; quotes: { text: string; messageId: string | null }[] }[];
  prevailingAlert?: string | null;
  assisted?: boolean;
  /** 0.10.0: `references` = riferimenti di legge della proposta: si mostrano solo dentro «Perché conta», identici */
  explanation: { what: string; why: string[]; whatWouldChange: string[]; references?: string[] | null; tomorrow?: string | null; tomorrowDueDate?: string | null; tomorrowEffortMinutes?: number | null };
  exam: { motives: Coded[]; questions: Coded[]; returnRule: Coded | null };
}

export interface WizardUseCase {
  key: string;
  title: string;
  systemId: string | null;
  stop: null | 'prohibited' | 'out_of_scope' | 'gpai' | string;
  complete: boolean;
  progress: { answered: number; estimatedTotal: number; cardsAnswered: number; questions?: number; estimatedQuestions?: number };
  nextCard: WizardCard | null;
  answeredCards: { id: string; title: string }[];
  understood: Understood;
  signals: { kind: string; cardId: string; keys: string[] }[];
  proposal: WizardProposal | null;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant' | string;
  kind: 'story' | 'chat' | 'reply' | string;
  text: string | null;
  storyVersion?: number | null;
  at: string;
}

export interface AssistantProposal {
  id: string;
  useCase: string;
  key: string;
  value: unknown;
  quote: string;
  messageId: string | null;
  source: string;
  status: 'pending' | 'confirmed' | 'corrected' | 'dismissed' | string;
  /** la voce proposta, in parole (es. «persone che si candidano a un lavoro»): se manca si mostra la citazione */
  valueText?: string | null;
  cardId: string | null;
  answeredValue?: unknown;
}

/** 0.8.0: l'assistente (il modello) della sessione. Con `mode: guided` le schede funzionano come sempre. */
export interface WizardAssistant {
  mode: 'model' | 'guided' | string;
  available: boolean;
  used: boolean;
  /** codice stabile: non si mostra */
  reason: string | null;
  /** frase da mostrare, già in italiano semplice */
  notice: string | null;
  model: string | null;
  canWrite: boolean;
  messages: AssistantMessage[];
  proposals: AssistantProposal[];
  toReview: { proposalId: string; useCase: string; cardId: string; cardTitle?: string | null; key: string; quote: string; messageId: string | null }[];
  alerts: { kind: string; text: string }[];
}

export const GUIDED_ASSISTANT: WizardAssistant = { mode: 'guided', available: false, used: false, reason: null, notice: null, model: null, canWrite: false, messages: [], proposals: [], toReview: [], alerts: [] };

export interface WizardSession {
  id: string;
  /** 0.8.0 */
  assistant: WizardAssistant;
  status: WizardStatus | string;
  statusText: string;
  mode: string;
  title: string | null;
  systemId: string | null;
  author: { id: string; name: string };
  isAuthor: boolean;
  /** 0.10.0: chi ha chiuso la sessione e perché (`expired`: scaduta, nessuno l'ha chiusa) */
  closure?: { kind: string; kindText: string | null; byId: string | null; byName: string | null; byAuthor: boolean; at: string | null; reason: string | null } | null;
  versions: { bank: string; rules: string; catalog: string };
  rulesCheck?: RulesCheck | null;
  story: { text: string | null; updatedAt: string | null };
  screen: WizardScreen;
  currentUseCase: string;
  useCases: WizardUseCase[];
  /** 0.6.3: avanzamento della sessione intera, per domande */
  progress?: { questions: number; estimatedQuestions: number; useCases: number } | null;
  review: { id: string; taskId: string; assigneeId: string | null; assigneeName: string | null; dueDate: string | null; dueDateText?: string | null; storyReadBy: { id: string; name: string; at: string }[] } | null;
  returned: { useCase: string; cardId: string; quote: string | null; note: string; byName: string | null; at: string } | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WizardSessionSummary {
  id: string;
  title: string | null;
  status: WizardStatus | string;
  statusText: string;
  systemId: string | null;
  answered: number;
  remaining: number;
  nextCardTitle: string | null;
  expiresAt?: string | null;
  questions?: number;
  questionsRemaining?: number;
  updatedAt: string;
}

export interface ExamCard {
  kind: 'routine' | 'specific';
  kindText: string;
  reasons: Coded[];
  questions: Coded[];
  noteRule: string | null;
  confirmEffect: string | null;
  /** 0.6.4: citazione del racconto obbligatoria (esiti sotto «alto rischio») */
  quoteRequired?: boolean;
}

export interface AuditReviewItem {
  reviewId: string;
  sessionId: string;
  title: string | null;
  useCase: string;
  systemId: string | null;
  authorName: string | null;
  category: string | null;
  categoryText: string | null;
  belowHighRisk: boolean;
  examKind: 'routine' | 'specific' | string;
  quoteRequired: boolean;
  outcome: string;
  outcomeText: string;
  openedAt: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionRationale: string | null;
  minutesToDecision: number | null;
  durationText: string | null;
  storyVersion: number | null;
  reads: { name: string; at: string; note: string; quote: string | null; answers: { code: string; answer: string }[]; version: number | null; sameVersion: boolean; byDecider: boolean }[];
  /** 0.6.5: segnali calcolati dal server sull'intero archivio */
  signals?: { code: string; text: string; who: string | null }[];
}

export interface WizardReviewSummary {
  sessionId: string;
  title: string | null;
  status: string;
  statusText: string;
  prohibited: boolean;
  author: { id: string; name: string };
  isAuthor: boolean;
  systemId: string | null;
  category: string | null;
  categoryText: string | null;
  examRequired: boolean;
  submissions: number;
  taskId: string | null;
  taskCategory: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  dueDateText: string | null;
  storyReadByMe: boolean;
  updatedAt: string;
  /** 0.9.8: istante dell'ultimo invio dell'esame (null se mai inviato) */
  submittedAt?: string | null;
  /** 0.10.0: ultimo esito dell'esame e la sua frase (dal server, identica) */
  lastOutcome?: string | null;
  lastOutcomeText?: string | null;
}

export interface AnswerSide {
  rowId: string;
  text: string;
  keys: string[];
  labels: string[];
}

export interface ExamChanges {
  previousReviewId: string;
  previousSubmittedAt: string | null;
  previousOutcome: string | null;
  category: { before: string | null; beforeText: string | null; after: string | null; afterText: string | null; lowered: boolean };
  answers: { cardId: string; title: string; returned: boolean; change?: 'new' | 'removed' | 'extended' | 'changed'; before: AnswerSide[] | null; after: AnswerSide[] | null }[];
  story: { changed: boolean; beforeVersion: number | null; afterVersion: number | null; beforeText: string | null; afterText: string | null };
}

export interface ExamHistoryItem {
  reviewId: string;
  submittedAt: string | null;
  submittedAtText: string | null;
  category: string | null;
  categoryText: string | null;
  outcome: string | null;
  storyVersion: number | null;
  rulesVersion: string | null;
  bankVersion: string | null;
  storyReads: { by: string; name: string; at: string; note: string; version?: number }[];
  decidedByName: string | null;
  decisionRationale: string | null;
}

export interface RelatedSession {
  sessionId: string;
  title: string | null;
  status: string;
  statusText: string;
  sameAuthor: boolean;
  sameSystem: boolean;
  stoppedAt: string;
  reason: string;
  decision: string;
}

export interface ExamAnswer {
  cardId: string;
  title: string;
  /** 0.8.3: confermata con «vale lo stesso» dal lavoro indicato / scheda del progetto ripresa dal lavoro indicato */
  copiedFrom?: string | null;
  mirroredFrom?: string | null;
  rows: { rowId: string; text: string; keys: string[]; labels: string[] }[];
}

export interface WizardExam {
  sessionId: string;
  status: WizardStatus | string;
  title: string | null;
  author: { id: string; name: string };
  canDecide: boolean;
  readOnly?: boolean;
  story: { text: string | null; updatedAt: string | null; version?: number | null; sha256?: string | null; versions?: { version: number; text: string; sha256: string; at: string; drafts?: { text: string; sha256: string; at: string }[] }[] };
  versions: { bank: string; rules: string; catalog: string };
  rulesCheck?: RulesCheck | null;
  relatedSessions?: RelatedSession[];
  /** 0.8.0: che cosa ha letto e proposto l'assistente */
  assistant?: { used: boolean; model: string | null; calls: number; messages: AssistantMessage[]; storyMessages: { id: string; storyVersion: number; at: string; text?: string | null; current?: boolean }[]; proposals: AssistantProposal[] } | null;
  useCases: {
    key: string;
    title: string;
    systemId: string | null;
    answers: ExamAnswer[];
    understood: Understood;
    signals: { kind: string; cardId?: string | null; keys?: string[]; text?: string; sessionId?: string; sessionIds?: string[]; strength?: 'project' | 'author'; severity?: 'warning' | 'info' | 'critical'; source?: 'model' | 'server'; quotes?: { text: string; messageId: string | null; storyVersion?: number | null }[] }[];
    exam?: ExamCard | null;
    history?: ExamHistoryItem[];
    changesSincePrevious?: ExamChanges | null;
    review: {
      id: string;
      taskId: string;
      outcome: string;
      proposal: WizardProposal | null;
      declaration: { id: string; status: string; fields: string[]; reasons: string[] } | null;
      storyReads: { by: string; name: string; at: string; note: string; version?: number; quote?: string | null; answers?: { code: string; answer: string }[] }[];
      storyVersion?: number | null;
      storyReadByMe: boolean;
      decidedByName: string | null;
      decidedAt: string | null;
    } | null;
  }[];
}

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Difese minime: il server è la fonte, ma un campo mancante non deve rompere la pagina. */
export function normalizeSession(raw: WizardSession): WizardSession {
  const s = raw ?? ({} as WizardSession);
  return {
    ...s,
    screen: {
      state: s.screen?.state ?? 'story',
      headline: s.screen?.headline ?? '',
      actor: s.screen?.actor ?? 'user',
      primaryAction: s.screen?.primaryAction ?? null,
      secondaryActions: arr<WizardAction>(s.screen?.secondaryActions),
      note: s.screen?.note ?? null,
    },
    story: s.story ?? { text: null, updatedAt: null },
    assistant: {
      ...GUIDED_ASSISTANT,
      ...(s.assistant ?? {}),
      messages: arr<AssistantMessage>(s.assistant?.messages),
      proposals: arr<AssistantProposal>(s.assistant?.proposals),
      toReview: arr<WizardAssistant['toReview'][number]>(s.assistant?.toReview),
      alerts: arr<WizardAssistant['alerts'][number]>(s.assistant?.alerts),
    },
    useCases: arr<WizardUseCase>(s.useCases).map((u) => ({
      ...u,
      answeredCards: arr(u.answeredCards),
      signals: arr(u.signals),
      understood: {
        groups: arr<Understood['groups'][number]>(u.understood?.groups).map((g) => ({ ...g, items: arr(g.items) })),
        toClarify: { key: 'da_chiarire', title: u.understood?.toClarify?.title ?? t('Da chiarire'), items: arr(u.understood?.toClarify?.items) },
        summary: u.understood?.summary,
        gist: u.understood?.gist ?? null,
      },
      progress: u.progress ?? { answered: 0, estimatedTotal: 0, cardsAnswered: 0 },
    })),
  };
}

export function currentUseCase(s: WizardSession): WizardUseCase | undefined {
  return s.useCases.find((u) => u.key === s.currentUseCase) ?? s.useCases.find((u) => u.nextCard) ?? s.useCases[0];
}

/* ---------- Chiamate ---------- */

export function useWizardSessions(status: 'open' | 'all' = 'open', enabled = true) {
  const { key, enabled: on } = useKey('wizard-sessions', status);
  return useQuery({
    queryKey: key,
    enabled: on && enabled,
    queryFn: ({ signal }) => apiRequest<WizardSessionSummary[]>('/wizard/sessions', { query: { status }, signal }).then((r) => arr<WizardSessionSummary>(r)),
  });
}

export function useWizardSession(id: string | undefined) {
  const { key, enabled } = useKey('wizard-session', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: ({ signal }) => apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}`, { signal }).then(normalizeSession),
  });
}

export function useWizardExam(id: string | undefined, enabled = true) {
  const { key, enabled: on } = useKey('wizard-exam', id);
  return useQuery({
    queryKey: key,
    enabled: on && enabled && !!id,
    // 0.6.5: aprire l'esame altrui scrive un evento nel registro: si carica una volta, senza ricarichi automatici
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => apiRequest<WizardExam>(`/wizard/sessions/${enc(id)}/exam`, { signal }),
  });
}

/** Ogni risposta del server è la sessione aggiornata: la si mette subito in cache (niente attese dopo il clic). */
function useSessionMutation<I>(fn: (input: I) => Promise<WizardSession>) {
  const qc = useQueryClient();
  const { key } = useKey('wizard-session');
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (input: I) => normalizeSession(await fn(input)),
    onSuccess: (s) => {
      qc.setQueryData([...key.slice(0, 1), s.id, ...key.slice(1)], s);
      void qc.invalidateQueries({ queryKey: ['wizard-sessions'] });
      if (s.status !== 'in_corso') invalidate();
    },
  });
}

export function useCreateWizardSession() {
  return useSessionMutation((input: { systemId?: string; title?: string }) =>
    apiRequest<WizardSession>('/wizard/sessions', { method: 'POST', body: input }),
  );
}

export function useSaveStory(id: string) {
  return useSessionMutation((input: { text: string; title?: string }) =>
    apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}/story`, { method: 'PUT', body: input }),
  );
}

export function useAnswer(id: string) {
  // 0.8.3: `sameAs` («Sì, uguale») al posto di `rows`, mai insieme
  return useSessionMutation((input: { cardId: string; useCase?: string; confirmedLines?: string[] } & ({ rows: Record<string, string[]>; sameAs?: never } | { sameAs: string; rows?: never })) =>
    apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}/answers`, { method: 'POST', body: input }),
  );
}

export function useSubmitWizard(id: string) {
  return useSessionMutation(() => apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}/submit`, { method: 'POST', body: { declaration: true } }));
}

function useExamMutation<I>(id: string, fn: (input: I) => Promise<WizardExam>) {
  const qc = useQueryClient();
  const { key } = useKey('wizard-exam', id);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: (exam) => {
      qc.setQueryData(key, exam);
      invalidate();
    },
  });
}

export function useStoryRead(id: string) {
  return useExamMutation(id, (input: { note: string; quote?: string; answers?: { code: string; answer: string }[] }) =>
    apiRequest<WizardExam>(`/wizard/sessions/${enc(id)}/story-read`, { method: 'POST', body: input }),
  );
}

export function useReturnCard(id: string) {
  return useExamMutation(id, (input: { cardId: string; quote: string; note: string; useCase?: string }) =>
    apiRequest<WizardExam>(`/wizard/sessions/${enc(id)}/return`, { method: 'POST', body: input }),
  );
}

/* ---------- 0.6.1 ---------- */

/** Una scheda già risposta, com'era in quel punto della conversazione (righe visibili e risposte correnti). */
export function useWizardCard(sessionId: string, cardId: string | null, useCase?: string) {
  const { key, enabled } = useKey('wizard-card', sessionId, cardId, useCase);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!cardId,
    staleTime: 0,
    queryFn: ({ signal }) =>
      apiRequest<WizardCard>(`/wizard/sessions/${enc(sessionId)}/cards/${enc(cardId)}`, { query: { useCase }, signal }),
  });
}

/** Chiude una sessione non inviata (stato «abbandonata»). */
export function useCloseWizardSession(id: string) {
  return useSessionMutation((rationale: string) =>
    apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}/close`, { method: 'POST', body: { rationale } }),
  );
}

/** «Esami da fare» per Compliance e CAIO, con il totale. */
export function useWizardReviews(status: 'open' | 'all' = 'open', enabled = true) {
  const { key, enabled: on } = useKey('wizard-reviews', status);
  return useQuery({
    queryKey: key,
    enabled: on && enabled,
    queryFn: async ({ signal }) => {
      const p = await apiRequestPage<WizardReviewSummary[]>('/wizard/reviews', { query: { status, limit: 50 }, signal });
      return { items: arr<WizardReviewSummary>(p.data), total: p.total ?? arr(p.data).length };
    },
  });
}


/* ---------- 0.6.4: viste dell'auditor ---------- */

export interface AuditReviewFilters {
  outcome: 'confirmed' | 'decided' | 'all';
  low: '' | 'true' | 'false';
  kind: '' | 'routine' | 'specific';
  /** 0.6.5: solo con segnali */
  flagged?: boolean;
}

/** Campione degli esami (auditor, Compliance, CAIO), a pagine. */
export function useWizardAuditReviews(f: AuditReviewFilters) {
  const { key, enabled } = useKey('wizard-audit-reviews', f);
  return useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) => {
      const p = await apiRequestPage<AuditReviewItem[]>('/wizard/audit/reviews', {
        query: { outcome: f.outcome, low: f.low || undefined, kind: f.kind || undefined, flagged: f.flagged ? 'true' : undefined, limit: 25, cursor: pageParam ?? undefined },
        signal,
      });
      return { items: arr<AuditReviewItem>(p.data), total: p.total, next: p.nextCursor };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

/** L'esame in sola lettura per l'auditor. */
export function useWizardAuditSession(id: string | undefined, enabled = true) {
  const { key, enabled: on } = useKey('wizard-audit-session', id);
  return useQuery({
    queryKey: key,
    enabled: on && enabled && !!id,
    // 0.6.5: ogni consultazione dell'auditor è registrata: una sola richiesta per apertura
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => apiRequest<WizardExam>(`/wizard/audit/sessions/${enc(id)}`, { signal }),
  });
}


/* ---------- 0.8.0: l'assistente ---------- */

/** Messaggio scritto all'assistente (precisazione o domanda). Può durare 5–30 secondi (fino a ~90). */
export function useSendMessage(id: string) {
  return useSessionMutation((text: string) => apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}/messages`, { method: 'POST', body: { text } }));
}

/** «Non è così»: la persona scarta una proposta dell'assistente (resta visibile a Compliance). */
export function useDismissProposal(id: string) {
  return useSessionMutation((input: { proposalId: string; note?: string }) =>
    apiRequest<WizardSession>(`/wizard/sessions/${enc(id)}/assistant/proposals/${enc(input.proposalId)}/dismiss`, { method: 'POST', body: input.note ? { note: input.note } : {} }),
  );
}

export interface AssistantSettings {
  enabled: boolean;
  serverAvailable: boolean;
  serverReason: string | null;
  model: string | null;
  fallbackModel: string | null;
  /** 0.8.2: `usdPerson`/`callsPerson` = quota giornaliera di ciascuna persona */
  caps: { usdSession: number; callsSession: number; usdDay: number; callsDay: number; usdPerson?: number; callsPerson?: number };
  defaults: { usdSession: number; callsSession: number; usdDay: number; callsDay: number; usdPerson?: number; callsPerson?: number };
  custom: boolean;
  usageToday: { calls: number; usd: number };
}

export function useAssistantSettings(enabled = true) {
  const { key, enabled: on } = useKey('wizard-assistant-settings');
  return useQuery({ queryKey: key, enabled: on && enabled, retry: false, queryFn: ({ signal }) => apiRequest<AssistantSettings>('/wizard/assistant/settings', { signal }) });
}

export function usePatchAssistantSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { enabled?: boolean; maxUsdSession?: number | null; maxCallsSession?: number | null; maxUsdDay?: number | null; maxCallsDay?: number | null; maxUsdPersonDay?: number | null; maxCallsPersonDay?: number | null }) =>
      apiRequest<AssistantSettings>('/wizard/assistant/settings', { method: 'PATCH', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['wizard-assistant-settings'] }),
  });
}
