/**
 * Mock del Wizard (contratto 0.6.0). Non è il motore vero: è un percorso fisso costruito con le schede, le proposte e
 * i testi catturati dal backend reale (fixtures/wizard-seed.json, wizard-bank.json), sufficiente per i flussi
 * dell'interfaccia: ripresa, correzione, «non so», fermata per possibile uso vietato, invio, esame, rimando,
 * conferma rifiutata senza lettura del racconto.
 */
import { http, HttpResponse } from 'msw';
import wizRaw from './fixtures/wizard-seed.json';
import bankRaw from './fixtures/wizard-bank.json';
import { mt, translateFixture } from './i18n';
import { locale } from '../i18n';

const wiz = translateFixture(wizRaw);
const bank = translateFixture(bankRaw);
import { assistantHandlers, assistantOnStory, assistantView, cardExtras, examAssistant, examSignals, proposalExtras } from './wizardAssistant';
import { activeModules, db, newId, onReset, userById, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { pushNotice } from './incidents';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;
type Rows = Record<string, string[]>;

const API = '*/api/v1';
const W = wiz as Json;
const CARDS: Record<string, Json> = W.cards;
const ORDER = ['Q-STA-01', 'Q-PER-01', 'Q-PRH-01', 'Q-PER-02', 'Q-PER-03', 'Q-ROL-01', 'Q-TRA-01', 'Q-DAT-01', 'Q-DAT-02'];
const PEOPLE = ['candidati', 'dipendenti', 'studenti', 'clienti', 'richiedenti', 'pazienti', 'pubblico', 'giustizia', 'altre'];
const ART5 = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'immagini'];
const OPEN = ['in_corso', 'fermata', 'inviata', 'in_esame', 'rimandata'];
const storyVersion = (s: MockWizardSession) => s.storyVersions.length;
const EDITABLE = ['in_corso', 'rimandata'];
const STATUS_TEXT: Record<string, string> = {
  in_corso: mt('in corso'),
  fermata: mt('ferma: possibile uso vietato'),
  inviata: mt('inviata a Compliance'),
  in_esame: mt('in esame da Compliance'),
  rimandata: mt('rimandata all’autore'),
  confermata: mt('confermata da Compliance'),
  chiusa: mt('chiusa'),
  scaduta: mt('scaduta'),
  abbandonata: mt('chiusa senza invio'),
};
const GROUP_OF: Record<string, [string, string]> = {
  'Q-STA-01': ['cosa', mt('Che cosa fa')],
  'Q-PRH-01': ['aree', mt('Aree delicate e trasparenza')],
  'Q-PER-01': ['persone', mt('Chi lo usa e su chi ha effetto')],
  'Q-PER-02': ['persone', mt('Chi lo usa e su chi ha effetto')],
  'Q-PER-03': ['persone', mt('Chi lo usa e su chi ha effetto')],
  'Q-ROL-01': ['ruolo', mt('Chi l’ha fatto e con che nome')],
  'Q-TRA-01': ['aree', mt('Aree delicate e trasparenza')],
  'Q-DAT-01': ['dati', mt('Dati')],
  'Q-DAT-02': ['dati', mt('Dati')],
};

export interface WizardClosure { kind: string; kindText: string; byId: string | null; byName: string | null; byAuthor: boolean; at: string; reason: string | null }
export interface MockWizardSession {
  id: string;
  tenantId: string;
  authorId: string;
  title: string | null;
  story: string | null;
  storyAt: string | null;
  status: string;
  /** 0.10.0: chi ha chiuso la sessione e perché */
  closure?: WizardClosure | null;
  answers: { cardId: string; rows: Rows }[];
  systemId: string | null;
  review: null | { id: string; taskId: string; assigneeId: string; dueDate: string; storyReads: { by: string; name: string; at: string; note: string }[]; outcome: string; decidedByName: string | null; decidedAt: string | null };
  returned: null | { useCase: string; cardId: string; quote: string | null; note: string; byName: string; at: string; redone?: boolean };
  storyVersions: { version: number; text: string; at: string }[];
  submissions: { reviewId: string; at: string; category: string; categoryText: string; answers: { cardId: string; rows: Rows }[]; storyVersion: number; outcome: string; decidedByName: string | null; rationale: string | null; returnedCardId: string | null }[];
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const now = () => new Date().toISOString();
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** «16 dicembre 2026», come `dateText` del server */
const itDay = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) =>
  HttpResponse.json({ error: { code, message, details } }, { status });
const auth = (r: Request) => requestUser(r);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/* ---------- Stato ---------- */

export const wizardDb = { sessions: new Map<string, MockWizardSession>() };

/** 0.10.0: come il server — l'ultimo esito dell'esame in una frase (in attesa, rimandata all'autore, confermata, …). */
const OUTCOME_TEXT: Record<string, string> = { pending: mt('da esaminare'), returned: mt('rimandata all’autore'), confirmed: mt('confermata'), corrected: mt('confermata con correzione'), rejected: mt('respinta'), superseded: mt('superata'), cancelled: mt('annullata') };
function lastOutcomeOf(s: { submissions: { outcome?: string | null }[] }) {
  const prev = s.submissions.find((x) => x.outcome && x.outcome !== 'pending');
  const o = prev?.outcome ?? (s.submissions.length ? 'pending' : null);
  return { lastOutcome: o, lastOutcomeText: o ? OUTCOME_TEXT[o] ?? o : null };
}

function rowsOf(x: Json): Rows {
  const out: Rows = {};
  for (const r of x.rows) out[r.rowId] = r.keys;
  return out;
}

/** Sessioni del seed: Sara Vitale (Alfa) interrotta prima di Q-PER-01; Luca Bianchi (Beta) inviata a Marta Gallo. */
export function resetWizardDb() {
  wizardDb.sessions.clear();
  const sara = W.seed.sara;
  const saraAnswers: { cardId: string; rows: Rows }[] = [
    { cardId: 'Q-STA-01', rows: { stato: ['prova'], data: ['2027-02-01'], prova: ['no'], come: ['impara'], usi: ['una'] } },
    { cardId: 'Q-PRH-01', rows: { risposta: ['nessuna'] } },
  ];
  wizardDb.sessions.set(sara.id, {
    id: sara.id, tenantId: tenantOf(sara.author.id), authorId: sara.author.id, title: sara.title, story: sara.story.text, storyAt: sara.story.updatedAt,
    status: 'in_corso', answers: saraAnswers, systemId: null, review: null, returned: null, submittedAt: null, createdAt: sara.createdAt, updatedAt: sara.updatedAt,
    storyVersions: [{ version: 1, text: sara.story.text, at: sara.createdAt }], submissions: [],
  });
  const luca = W.seed.luca;
  const exam = W.seed.lucaExam;
  const beta = tenantOf(luca.author.id);
  const systemId = db.tenants[beta].systemOrder.find((id) => db.systems.get(id)?.listItem.name === luca.title) ?? db.tenants[beta].systemOrder[0];
  const s: MockWizardSession = {
    id: luca.id, tenantId: beta, authorId: luca.author.id, title: luca.title, story: luca.story.text, storyAt: luca.story.updatedAt,
    status: 'inviata', answers: exam.useCases[0].answers.map((a: Json) => ({ cardId: a.cardId, rows: rowsOf(a) })), systemId,
    review: null, returned: null, submittedAt: luca.submittedAt, createdAt: luca.createdAt, updatedAt: luca.updatedAt,
    storyVersions: [{ version: 1, text: luca.story.text, at: luca.createdAt }], submissions: [],
  };
  wizardDb.sessions.set(s.id, s);
  openReview(s, USERS.find((u) => u.id === '20000000-0000-4000-8000-000000000103')!, luca.useCases[0].proposal, true);
}

function tenantOf(userId: string) {
  return USERS.find((u) => u.id === userId)!.tenantId;
}

onReset.push(resetWizardDb);

/* ---------- Motore semplificato ---------- */

const answerOf = (s: MockWizardSession, id: string) => s.answers.find((a) => a.cardId === id)?.rows;

function isDue(s: MockWizardSession, id: string): boolean {
  if (id === 'Q-PER-02' || id === 'Q-PER-03') return (answerOf(s, 'Q-PER-01')?.risposta ?? []).some((k) => PEOPLE.includes(k));
  if (id === 'Q-DAT-02') {
    const d = answerOf(s, 'Q-DAT-01')?.risposta;
    return !!d && !d.includes('nessun_dato') && !d.includes('non_so');
  }
  return true;
}

function stopped(s: MockWizardSession): boolean {
  return (answerOf(s, 'Q-PRH-01')?.risposta ?? []).some((k) => ART5.includes(k)) || (answerOf(s, 'Q-PER-02')?.risposta ?? []).includes('emozioni');
}

function nextCardId(s: MockWizardSession): string | null {
  if (stopped(s)) return null;
  return ORDER.find((id) => isDue(s, id) && !answerOf(s, id)) ?? null;
}

function rowVisible(row: Json, rows: Rows): boolean {
  if (!row.visibleWhen) return true;
  return row.visibleWhen.some((combo: Record<string, string | null>) =>
    Object.entries(combo).every(([k, v]) => (v === null ? !rows[k]?.length : v === '*' ? !!rows[k]?.length : (rows[k] ?? []).includes(v))),
  );
}

function shownRows(cardId: string, rows: Rows): string[] {
  const card = CARDS[cardId];
  const shown: string[] = [];
  const acc: Rows = {};
  for (const r of card.rows) {
    if (!rowVisible(r, acc)) continue;
    shown.push(r.id);
    if (rows[r.id]) acc[r.id] = rows[r.id];
  }
  return shown;
}

function progress(s: MockWizardSession) {
  const due = ORDER.filter((id) => isDue(s, id));
  const answered = s.answers.filter((a) => due.includes(a.cardId)).reduce((n, a) => n + shownRows(a.cardId, a.rows).length, 0);
  const rest = due.filter((id) => !answerOf(s, id)).reduce((n, id) => n + CARDS[id].rows.filter((r: Json) => !r.visibleWhen).length, 0);
  const cards = s.answers.filter((a) => due.includes(a.cardId)).length;
  const restCards = stopped(s) ? 0 : due.filter((id) => !answerOf(s, id)).length;
  return { answered, estimatedTotal: answered + (stopped(s) ? 0 : rest), cardsAnswered: cards, questions: cards, estimatedQuestions: cards + restCards };
}

/** 0.10.0: `explanation.references` (riferimenti di legge della proposta), come li manda il server: identici. */
function withReferences(p: Json): Json {
  if (!p?.explanation || p.explanation.references) return p;
  const refs: Record<string, string[]> = { prohibited: ['AI Act, art. 5'], high_risk: ['AI Act, art. 6, par. 2', 'AI Act, allegato III, punto 4'] };
  p.explanation.references = refs[p.category] ?? ['AI Act, art. 4'];
  return p;
}

function proposalOf(s: MockWizardSession): Json {
  return withReferences(proposalBase(s));
}

/** Etichetta di una voce di Q-PER-0x, come `factValueText` del server. */
const perLabel = (card: string, k: string) => CARDS[card]?.rows[0].options.find((o: Json) => o.key === k)?.label ?? k;
const perList = (card: string, keys: string[]) => {
  const xs = keys.filter((k) => k !== 'non_so' && k !== 'nessuno').map((k) => perLabel(card, k));
  return xs.length ? xs.join('; ') : null;
};
const POINT_TEXT: Record<string, string> = {
  '4a': mt('selezionano o valutano chi si candida a un lavoro, o mostrano annunci a persone scelte'),
  '4b': mt('valutano il lavoro delle persone o decidono compiti, premi, promozioni o licenziamenti'),
};

/**
 * Come il server (backend/src/wizard: deduzioni D-01/D-02, `assess`, `explainForPerson`): l'esito e i motivi si
 * compongono con le risposte vere. Un «non so» decisivo (chi riguarda, che cosa produce o a che cosa serve, su
 * candidati o dipendenti) lascia la categoria «da determinare»: mai «rischio minimo».
 */
function proposalBase(s: MockWizardSession): Json {
  if (stopped(s)) return clone(W.proposals.prohibited);
  // la sessione inviata del seed (Beta) porta la sua proposta reale: rischio minimo con esame obbligatorio
  if (s.id === W.seed.luca.id && W.seed.luca.useCases[0].proposal) return clone(W.seed.luca.useCases[0].proposal);
  const p1: string[] = answerOf(s, 'Q-PER-01')?.risposta ?? [];
  const p2: string[] = answerOf(s, 'Q-PER-02')?.risposta ?? [];
  const p3: string[] = answerOf(s, 'Q-PER-03')?.risposta ?? [];
  const evaluates = p2.some((k) => k === 'scelta' || k === 'punteggio');
  const point4a = p1.includes('candidati') && (p3.includes('lavoro_selezione') || evaluates);
  const point4b = p1.includes('dipendenti') && (p3.includes('lavoro_gestione') || evaluates);
  const sensitiveUnknown = (p1.includes('candidati') || p1.includes('dipendenti')) && (p2.includes('non_so') || p3.includes('non_so'));
  const undetermined = !point4a && !point4b && (p1.includes('non_so') || sensitiveUnknown);
  let p: Json;
  if (point4a || point4b) {
    p = clone(W.proposals.high);
    const pt = point4a ? '4a' : '4b';
    p.points = [pt];
    p.explanation.why[1] = mt('Il regolamento europeo considera ad alto rischio i sistemi che {what} (Allegato III, punto {pt}).', { what: POINT_TEXT[pt], pt });
    for (const r of p.reasons) if (r.code === 'R-CAT-3.high_risk_annex_iii') Object.assign(r, { text: mt('alto rischio, Allegato III punto {pt}', { pt }), params: { points: pt }, facts: [`usecase.annexIII.${pt}`] });
  } else if (undetermined) {
    // categoria nulla (classify.ts: punto dell'Allegato III ignoto) → «da determinare»; obblighi del caso più prudente
    p = clone(W.proposals.high);
    Object.assign(p, { category: 'da_determinare', categoryText: mt('da determinare'), aiActCategory: null, route: null, points: [] });
    p.reasons = [
      ...p.reasons.filter((r: Json) => r.rule === 'R-ROL'),
      { rule: 'R-CAT-3', code: 'R-CAT.undetermined_points', text: mt('da determinare: un’area sensibile resta ignota'), facts: ['usecase.annexIII.4a'], reference: mt('AI Act, Allegato III') },
    ];
    p.fastTrack = { value: 'no', text: mt('percorso rapido escluso'), reasons: [{ code: 'F.no.category', text: mt('categoria diversa da rischio minimo o solo trasparenza') }] };
    p.explanation.what = mt('Proposta da confermare da Compliance: da determinare, voi come utilizzatore.');
    p.explanation.why[1] = mt('Alcune risposte «non so» impediscono di proporre una categoria: le chiarisce Compliance.');
  } else p = clone(W.proposals.minimal);
  // primo motivo: le risposte date, mai un testo fisso
  const l1 = perList('Q-PER-01', p1);
  const l2 = perList('Q-PER-02', p2);
  const l3 = perList('Q-PER-03', p3);
  p.explanation.why[0] = l1
    ? mt('Hai indicato che il risultato riguarda: {list}', { list: l1 }) + (l2 ? mt('; che produce: {list}', { list: l2 }) : '') + (l3 ? mt('; e che serve a: {list}', { list: l3 }) : '') + '.'
    : p1.includes('nessuno')
      ? mt('Hai indicato che il risultato non riguarda persone.')
      : null;
  p.explanation.why = p.explanation.why.filter(Boolean);
  return p;
}

function understood(s: MockWizardSession) {
  const groups = new Map<string, { key: string; title: string; items: Json[] }>();
  const toClarify: Json[] = [];
  for (const a of s.answers) {
    if (!isDue(s, a.cardId)) continue;
    const card = CARDS[a.cardId];
    const [gk, gt] = GROUP_OF[a.cardId] ?? ['aree', mt('Aree delicate e trasparenza')];
    if (!groups.has(gk)) groups.set(gk, { key: gk, title: gt, items: [] });
    for (const rowId of shownRows(a.cardId, a.rows)) {
      const row = card.rows.find((r: Json) => r.id === rowId);
      const keys = a.rows[rowId] ?? [];
      const unknown = keys.includes('non_so');
      const label = card.rows.length === 1 ? card.title : row.text;
      const valueText = keys.map((k) => (row.input === 'date' && k !== 'non_so' ? k : row.options.find((o: Json) => o.key === k)?.label ?? k)).join(', ');
      groups.get(gk)!.items.push({
        key: `${a.cardId}.${rowId}`, label, value: keys, valueText: unknown ? mt('non lo sai') : valueText, matters: a.cardId.startsWith('Q-PER') || a.cardId === 'Q-PRH-01',
        status: unknown ? 'unknown' : 'known', origin: 'answer', originText: unknown ? mt('non lo sai: lo chiediamo a Compliance') : mt('hai risposto'), cardId: a.cardId,
      });
      if (unknown) toClarify.push({ key: `${a.cardId}.${rowId}`, label, question: label, askWho: 'Compliance', askWhoText: mt('lo chiediamo a Compliance') });
    }
  }
  const p1 = answerOf(s, 'Q-PER-01')?.risposta ?? [];
  const p2 = answerOf(s, 'Q-PER-02')?.risposta ?? [];
  const label = (card: string, k: string) => CARDS[card]?.rows[0].options.find((o: Json) => o.key === k)?.label ?? k;
  const gist = p1.length === 1 && p2.length === 1 && PEOPLE.includes(p1[0]) && p2[0] !== 'non_so'
    ? mt('Da quello che mi hai detto finora: un sistema che produce «{what}» su {who}.', { what: label('Q-PER-02', p2[0]), who: label('Q-PER-01', p1[0]) })
    : null;
  return { groups: [...groups.values()], toClarify: { key: 'da_chiarire', title: mt('Da chiarire'), items: toClarify }, gist };
}

function viewOf(s: MockWizardSession, u: User): Json {
  const next = nextCardId(s);
  const isStop = stopped(s);
  const complete = !next && !isStop;
  const prog = progress(s);
  const returnedCard = s.status === 'rimandata' && s.returned ? s.returned.cardId : null;
  const redo = returnedCard && !s.returned?.redone ? returnedCard : null;
  const card = redo ?? next;
  const proposal = complete || isStop ? proposalOf(s) : null;
  const reviewer = ['compliance', 'caio'].includes(u.role) && u.id !== s.authorId;
  const assignee = s.review ? userById(s.review.assigneeId) : null;
  let screen: Json;
  if (s.status === 'fermata') {
    screen = { state: 'prohibited', headline: mt('Mi fermo qui: questo uso potrebbe essere vietato. Ho avvisato Compliance. Meglio non avviarlo finché non decide.'), actor: 'compliance', primaryAction: reviewer ? { key: 'open_exam', label: mt('Apri l’esame') } : { key: 'acknowledge', label: mt('Ho capito') }, secondaryActions: [], note: null };
  } else if (s.status === 'inviata' || s.status === 'in_esame') {
    screen = {
      state: s.status === 'inviata' ? 'submitted' : 'in_review',
      headline: s.status === 'inviata' ? mt('Fatto. Ora decide Compliance ({name}) entro il {date}. Ti avvisiamo quando decide.', { name: assignee?.name, date: s.review?.dueDate }) : mt('Compliance ({name}) sta esaminando la proposta.', { name: assignee?.name }),
      actor: 'compliance', primaryAction: reviewer ? { key: 'open_exam', label: mt('Apri l’esame') } : { key: 'open_system', label: mt('Vai al progetto') }, secondaryActions: [], note: null,
    };
  } else if (s.status === 'confermata') {
    screen = { state: 'confirmed', headline: mt('Compliance ha confermato l’inquadramento: {cat}. Le prossime attività le trovi nella scheda del progetto.', { cat: proposalOf(s)?.categoryText ?? mt('la proposta') }), actor: 'user', primaryAction: { key: 'open_system', label: mt('Vai al progetto') }, secondaryActions: [], note: null };
  } else if (s.status === 'chiusa') {
    screen = { state: 'closed', headline: mt('Compliance ha deciso su questo progetto: la sessione è chiusa.'), actor: 'user', primaryAction: null, secondaryActions: [], note: null };
  } else if (s.status === 'scaduta' || s.status === 'abbandonata') {
    // come il server: la sessione chiusa senza invio (o scaduta) non torna alle schede
    screen = {
      state: 'closed',
      headline: s.status === 'scaduta' ? mt('Questa sessione è scaduta dopo 30 giorni senza risposte. Le risposte restano qui; per continuare apri una sessione nuova.') : mt('Questa sessione è stata chiusa senza invio. Le risposte restano qui; per continuare apri una sessione nuova.'),
      actor: 'user', primaryAction: null, secondaryActions: [], note: null,
    };
  } else if (!s.story && s.answers.length === 0) {
    screen = { state: 'story', headline: mt('Raccontaci il progetto con parole tue. Poi ti farò alcune domande su schede brevi: di solito una dozzina di risposte, fino a una ventina se il progetto tocca persone in modo delicato.'), actor: 'user', primaryAction: { key: 'save_story', label: mt('Continua') }, secondaryActions: [], note: mt('Puoi fermarti quando vuoi: salvo tutto.') };
  } else {
    const returned = s.status === 'rimandata';
    const q = s.returned?.quote ? mt(': «{quote}»', { quote: s.returned.quote }) : '';
    screen = card && (!complete || redo)
      ? { state: returned ? 'returned' : 'card', headline: returned ? mt('Compliance ti chiede di rivedere una risposta') + q : mt('Scheda {n} di circa {total}', { n: prog.questions + 1, total: Math.max(prog.estimatedQuestions, prog.questions + 1) }), actor: 'user', primaryAction: { key: 'answer', label: returned ? mt('Rispondi di nuovo') : mt('Avanti') }, secondaryActions: [], note: null }
      : { state: returned ? 'returned' : 'proposal', headline: returned ? mt('Compliance ti chiede di rivedere una risposta') + q : proposal.explanation.what, actor: 'user', primaryAction: { key: 'submit', label: returned ? mt('Manda di nuovo a Compliance') : mt('Manda a Compliance') }, secondaryActions: returned ? [{ key: 'answer', label: mt('Rispondi di nuovo') }] : [], note: mt('Il racconto lo legge Compliance prima di confermare. Inviando dichiari che le risposte descrivono il sistema come funziona davvero.') };
  }
  const prevRows = card ? answerOf(s, card) ?? null : null;
  // 0.8.0: l'avviso che prevale va prima dell'esito, nel titolo e in screen.alert
  const extras = proposal ? proposalExtras(s) : null;
  if (extras?.prevailingAlert && screen.state === 'proposal') {
    screen = { ...screen, headline: `${extras.prevailingAlert} ` + mt('Proposta da confermare da Compliance: {cat}.', { cat: proposal.categoryText }), alert: extras.prevailingAlert };
  }
  return {
    assistant: assistantView(s, u, (id) => answerOf(s, id)),
    id: s.id, status: s.status, statusText: STATUS_TEXT[s.status], mode: 'guidata', title: s.title, systemId: s.systemId,
    author: { id: s.authorId, name: userById(s.authorId)?.name ?? '' }, isAuthor: u.id === s.authorId,
    closure: s.closure ?? (s.status === 'scaduta' ? { kind: 'expired', kindText: mt('scaduta dopo 30 giorni senza risposte'), byId: null, byName: null, byAuthor: false, at: s.updatedAt, reason: null } : null),
    versions: W.seed.sara.versions, story: { text: s.story, updatedAt: s.storyAt },
    screen, currentUseCase: 'u1',
    useCases: [{
      key: 'u1', title: s.title, systemId: s.systemId, stop: isStop ? 'prohibited' : null, complete, progress: prog,
      nextCard: card ? { ...clone(CARDS[card]), previous: prevRows, ...(redo ? { reopened: true } : cardExtras(s, card)) } : null,
      answeredCards: s.answers.filter((a) => isDue(s, a.cardId)).map((a) => ({ id: a.cardId, title: CARDS[a.cardId].title })),
      understood: understood(s), signals: [], proposal: proposal ? { ...proposal, ...extras } : null,
    }],
    progress: { questions: prog.questions, estimatedQuestions: prog.estimatedQuestions, useCases: 1 },
    review: s.review ? { id: s.review.id, taskId: s.review.taskId, assigneeId: s.review.assigneeId, assigneeName: assignee?.name ?? null, dueDate: s.review.dueDate, dueDateText: s.review.dueDate, storyReadBy: s.review.storyReads.map((r) => ({ id: r.by, name: r.name, at: r.at })) } : null,
    returned: s.returned, submittedAt: s.submittedAt, createdAt: s.createdAt, updatedAt: s.updatedAt,
  };
}

function examOf(s: MockWizardSession, u: User): Json {
  const proposal = proposalOf(s);
  return {
    sessionId: s.id, status: s.status, title: s.title, author: { id: s.authorId, name: userById(s.authorId)?.name ?? '' },
    canDecide: !!s.review && s.review.assigneeId === u.id,
    assistant: examAssistant(s, (id) => answerOf(s, id)),
    story: { text: s.story, updatedAt: s.storyAt, version: storyVersion(s), sha256: null, versions: s.storyVersions.map((v) => ({ ...v, sha256: '' })) },
    versions: W.seed.sara.versions,
    rulesCheck: { session: W.seed.sara.versions, current: { bank: W.seed.sara.versions.bank, rules: W.seed.sara.versions.rules }, rulesChanged: false, bankChanged: false, notice: null },
    relatedSessions: relatedOf(s),
    useCases: [{
      key: 'u1', title: s.title, systemId: s.systemId,
      answers: s.answers.filter((a) => isDue(s, a.cardId)).map((a) => ({
        cardId: a.cardId, title: CARDS[a.cardId].title,
        rows: shownRows(a.cardId, a.rows).map((rowId) => {
          const row = CARDS[a.cardId].rows.find((r: Json) => r.id === rowId);
          const keys = a.rows[rowId] ?? [];
          return { rowId, text: row.text, keys, labels: keys.map((k) => row.options.find((o: Json) => o.key === k)?.label ?? k) };
        }),
      })),
      understood: understood(s),
      ...((w: Json) => ({ ...w, signals: [...(w.signals ?? []), ...examSignals(s)] }))(withStops(examChanges(s), relatedOf(s))),
      exam: examCardOf(proposal),
      review: s.review ? {
        id: s.review.id, taskId: s.review.taskId, outcome: s.review.outcome, proposal,
        classification: null, declaration: null,
        storyVersion: storyVersion(s), storyReads: s.review.storyReads.map((r) => ({ ...r, version: storyVersion(s) })), storyReadByMe: s.review.storyReads.some((r) => r.by === u.id),
        decidedByName: s.review.decidedByName, decidedAt: s.review.decidedAt,
      } : null,
    }],
  };
}

/** Esame mirato o di routine (0.6.3, Z.4), dalla proposta congelata. */
const LOW = ['out_of_scope', 'minimal', 'transparency_only', 'minimal|transparency_only', 'annex_iii_not_high_risk'];

function examCardOf(p: Json): Json {
  const specific = !!p.examRequired || p.category === 'prohibited';
  const quoteRequired = LOW.includes(p.category);
  const quoteRule = mt('Cita la frase del racconto da cui hai capito di che cosa si tratta (almeno 3 parole intere): l’esito è sotto «alto rischio» e le regole non leggono il racconto.');
  const confirmEffect = mt('Confermando, l’impiego diventa «{cat}» e i fatti dichiarati entrano nella scheda del progetto.', { cat: p.categoryText });
  // 0.10.0: le domande portano la guida completa del server (testo, conseguenze, perché, esempi, riferimento)
  const questions = (p.exam?.questions ?? []).map((q: Json) => clone(q));
  return specific
    ? { kind: 'specific', kindText: mt('Esame specifico: c’è un motivo preciso per controllare questo caso'), reasons: p.examRequired ? [{ code: p.examRequired.code, text: p.examRequired.text, ...(p.examRequired.reference ? { reference: p.examRequired.reference } : {}) }] : [{ code: 'E.motive.prohibited', text: mt('possibile uso vietato: decide Compliance prima di qualunque altro passo'), reference: mt('AI Act, art. 5, paragrafo 1') }], questions, quoteRequired, noteRule: quoteRequired ? quoteRule : mt('Cita una frase del racconto oppure rispondi a ciascuna domanda guida.'), confirmEffect }
    : { kind: 'routine', kindText: mt('Esame di routine: verifica che il racconto e le risposte dicano la stessa cosa'), reasons: [], questions, quoteRequired, noteRule: quoteRequired ? quoteRule : null, confirmEffect };
}

const rank: Record<string, number> = { prohibited: 5, high_risk: 4, annex_iii_not_high_risk: 3, transparency_only: 2, minimal: 1 };

function sideOf(cardId: string, rows: Rows | undefined): Json[] | null {
  if (!rows) return null;
  return shownRows(cardId, rows).map((rowId) => {
    const row = CARDS[cardId].rows.find((r: Json) => r.id === rowId);
    const keys = rows[rowId] ?? [];
    return { rowId, text: row.text, keys, labels: keys.map((k) => row.options.find((o: Json) => o.key === k)?.label ?? k) };
  });
}

/** Invii precedenti e differenze dall'ultimo (0.6.1, X.6). */
function examChanges(s: MockWizardSession): Json {
  const history = s.submissions.map((x) => ({ reviewId: x.reviewId, submittedAt: x.at, submittedAtText: x.at.slice(0, 10), category: x.category, categoryText: x.categoryText, outcome: x.outcome, storyVersion: x.storyVersion, rulesVersion: W.seed.sara.versions.rules, bankVersion: W.seed.sara.versions.bank, storyReads: [], decidedByName: x.decidedByName, decisionRationale: x.rationale }));
  const [cur, prev] = s.submissions;
  if (!cur || !prev) return { history, changesSincePrevious: null, signals: [] };
  const ids = [...new Set([...cur.answers, ...prev.answers].map((a) => a.cardId))];
  const answers = ids
    .map((id) => {
      const b = prev.answers.find((a) => a.cardId === id)?.rows;
      const a = cur.answers.find((x) => x.cardId === id)?.rows;
      return JSON.stringify(a ?? null) === JSON.stringify(b ?? null) ? null : { cardId: id, title: CARDS[id].title, returned: prev.returnedCardId === id, before: sideOf(id, b), after: sideOf(id, a) };
    })
    .filter(Boolean);
  const lowered = (rank[cur.category] ?? 0) < (rank[prev.category] ?? 0);
  const before = s.storyVersions.find((v) => v.version === prev.storyVersion)?.text ?? null;
  const after = s.storyVersions.find((v) => v.version === cur.storyVersion)?.text ?? null;
  const signals: Json[] = [];
  if (lowered) signals.push({ kind: 'outcome_lowered', text: mt('Esito più basso dopo il rimando: da {before} a {after}', { before: prev.categoryText, after: cur.categoryText }) });
  if (answers.some((x: Json) => !x.returned)) signals.push({ kind: 'answers_changed_beyond_return', text: mt('Sono cambiate anche risposte che non erano state rimandate') });
  return {
    history,
    signals,
    changesSincePrevious: {
      previousReviewId: prev.reviewId, previousSubmittedAt: prev.at, previousOutcome: prev.outcome,
      category: { before: prev.category, beforeText: prev.categoryText, after: cur.category, afterText: cur.categoryText, lowered },
      answers,
      story: { changed: cur.storyVersion !== prev.storyVersion, beforeVersion: prev.storyVersion, afterVersion: cur.storyVersion, beforeText: before, afterText: after },
    },
  };
}

/* ---------- Attività ---------- */

function compliance(tenantId: string, notId: string) {
  return USERS.find((x) => x.tenantId === tenantId && x.role === 'compliance' && x.id !== notId) ?? USERS.find((x) => x.tenantId === tenantId && x.role === 'caio' && x.id !== notId)!;
}

function taskBase(s: MockWizardSession, assignee: User, extra: Json): MockTask {
  return {
    tenantId: s.tenantId,
    detail: {
      kind: 'decision', module: 'classification', status: 'open', outcome: null, systemId: s.systemId, systemName: s.title, workflowId: null, workflowType: null,
      currentStep: null, totalSteps: null, stepLabel: null, unmetConditions: 0, assigneeId: assignee.id, assigneeName: assignee.name,
      requestedByName: userById(s.authorId)?.name ?? null, createdAt: now(), completedAt: null, evidenceId: null, controlId: null, workflow: null,
      conditions: [], context: `Wizard · ${s.title}`, wizardSessionId: s.id, ...extra,
    },
    waitingFor: new Set([s.authorId]), doneFor: new Set(), assessedBy: s.authorId,
  };
}

function openReview(s: MockWizardSession, assignee: User, proposal: Json, fromSeed = false) {
  const taskId = newId();
  const due = inDays(7);
  s.review = { id: newId(), taskId, assigneeId: assignee.id, dueDate: due, storyReads: [], outcome: 'pending', decidedByName: null, decidedAt: null };
  s.submissions.unshift({ reviewId: s.review.id, at: now(), category: proposal.category, categoryText: proposal.categoryText, answers: clone(s.answers), storyVersion: storyVersion(s), outcome: 'pending', decidedByName: null, rationale: null, returnedCardId: null });
  db.tasks.set(taskId, taskBase(s, assignee, {
    id: taskId, category: 'wizard_review', title: mt('Esaminare la proposta del Wizard su {title}', { title: s.title }),
    summaryTitle: mt('Esaminare {title}: proposta {cat}', { title: s.title, cat: proposal.categoryText }), note: proposal.examRequired ? mt('Esame obbligatorio: {text}', { text: proposal.examRequired.text }) : null,
    dueDate: due, consequenceIfIgnored: mt('Finché non decidi la classificazione resta proposta e gli obblighi restano quelli prudenti.'),
    facts: [
      { label: mt('Esito proposto'), value: proposal.categoryText },
      ...proposal.exam.motives.map((m: Json) => ({ label: mt('Motivo d’esame'), value: m.text })),
      ...proposal.exam.questions.map((q: Json, i: number) => ({ label: mt('Domanda {n}', { n: i + 1 }), value: q.text })),
    ],
    conditions: [{ key: 'wizard_story_read', label: mt('Racconto letto, persone e finalità verificate'), satisfied: false, waivable: false, detail: mt('Chi conferma deve prima leggere il racconto e registrarlo («Ho letto il racconto»).'), evidenceId: null }],
    allowedActions: ['approve', 'request_integration'],
  }));
  // l'invio lo registra chi ha compilato (non chi esamina); nel seed la riga arriva già dal backend
  const author = userById(s.authorId);
  if (s.systemId && author && !fromSeed) addSystemAudit(s, author, 'wizard.submitted', mt('Proposta del Wizard inviata a Compliance per «{title}»', { title: s.title }));
}

function addSystemAudit(s: MockWizardSession, actor: User, action: string, summary: string) {
  const sys = s.systemId ? db.systems.get(s.systemId) : null;
  if (!sys) return;
  db.seq += 1;
  sys.audit.unshift({ id: newId(), seq: db.seq, occurredAt: now(), actorId: actor.id, actorName: actor.name, actorRole: actor.role, authMethod: 'demo', action, entityType: 'wizard_session', entityId: s.id, systemId: s.systemId, summary, technicalSummary: summary, codes: [], rationale: null, before: null, after: null });
}

/** Impiego in bozza creato all'invio (forma ridotta: copia di un impiego dello stesso tenant). */
function createSystem(s: MockWizardSession, author: User) {
  const t = db.tenants[s.tenantId];
  // modello: un impiego dello stesso tenant appena arrivato dal Wizard (in avvio, non classificato), altrimenti il primo
  const fresh = t.systemOrder.find((x) => {
    const li = db.systems.get(x)?.listItem;
    return li?.lifecycleStatus === 'onboarding' && !li.aiActClassStatus;
  });
  const template = db.systems.get(fresh ?? t.systemOrder[0])!;
  const id = newId();
  const codes = t.systemOrder.map((x) => Number(db.systems.get(x)?.listItem.code) || 0);
  const code = String(Math.max(0, ...codes) + 1).padStart(3, '0');
  const noClass = { aiActCategory: null, highRiskRoute: null, annexIIIPoint: null, art25RoleShift: null, aiActClassStatus: null, riskLevel: null, criticality: null, scopeRestriction: null };
  // obblighi: tutti ancora da coprire (nessun documento ereditato dal modello)
  const chain = clone(template.chain);
  for (const r of chain.rows ?? []) {
    r.evidence = null;
    r.decision = null;
    if (r.control) r.control.ownerName = author.name;
    if (r.status !== 'not_due' && r.applicability !== 'not_applicable') {
      r.status = 'broken';
      r.gap = { missing: r.control?.title ?? r.requirement?.title ?? mt('Documento'), note: null, dueDate: null };
    }
  }
  const rows = chain.rows ?? [];
  const broken = rows.filter((r: Json) => r.status === 'broken').length;
  chain.summary = { ...(chain.summary ?? {}), complete: 0, inReview: 0, broken, total: rows.length };
  const listItem = {
    ...clone(template.listItem), id, code, name: s.title, description: s.story, lifecycleStatus: 'onboarding', ownerId: author.id, ownerName: author.name,
    riskLevel: null, aiActCategory: null, aiActClassStatus: null, aiActRoles: null, roleVerifiedAt: null, providerName: null, systemType: null, applicationId: null, applicationName: null,
    attention: 'attention', note: mt('Proposta del Wizard in esame da Compliance.'), compliance: { ...(template.listItem.compliance ?? {}), complete: 0, inReview: 0, broken },
    activeWorkflow: null, replacedBy: null, replacesSystemId: null, updatedAt: now(),
  };
  const tc = clone(template.card);
  const card = {
    ...tc, id, code, name: s.title, description: s.story, lifecycleStatus: 'onboarding', riskLevel: null, pilotEndsOn: null, pilotStartedOn: null,
    pendingDeclaration: null, replacesSystem: null, replacedBy: null, pendingReplacement: null,
    owner: { id: author.id, name: author.name }, application: null,
    identity: { ...(tc.identity ?? {}), code, name: s.title, description: s.story, ownerId: author.id, ownerName: author.name, lifecycleStatus: 'onboarding', businessOwner: null, activationDate: null, lastReviewDate: null, applicationId: null, applicationName: null },
    role: { aiActRoles: null, roleVerifiedAt: null },
    classification: noClass,
    aiActCategory: null, aiActClassStatus: null, aiActRoles: null, roleVerifiedAt: null,
  };
  db.systems.set(id, { tenantId: s.tenantId, listItem, card, chain, workflow: null, controls: [], audit: [] });
  t.systemOrder.push(id);
  return id;
}

function stopTask(s: MockWizardSession, author: User) {
  const who = compliance(s.tenantId, author.id);
  const taskId = newId();
  const proposal = proposalOf(s);
  db.tasks.set(taskId, taskBase(s, who, {
    id: taskId, category: 'wizard_prohibited', title: mt('Possibile uso vietato: decidere su «{title}»', { title: s.title }), summaryTitle: mt('Possibile uso vietato in «{title}»', { title: s.title }),
    note: mt('Segnalato dal Wizard sulle risposte di chi ha compilato. Leggi il racconto nell’esame prima di decidere.'), dueDate: inDays(2),
    consequenceIfIgnored: mt('Il progetto resta fermo finché non decidi.'),
    facts: [{ label: mt('Progetto'), value: s.title }, { label: mt('Perché'), value: proposal.reasons.map((r: Json) => r.text).join('; ') }],
    allowedActions: ['request_integration', 'reject'],
  }));
  s.review = { id: newId(), taskId, assigneeId: who.id, dueDate: inDays(2), storyReads: [], outcome: 'pending', decidedByName: null, decidedAt: null };
}

/** 0.10.0: avviso all'autore (mai a chi decide se è l'autore stesso), testo pronto e collegamento alla sessione. */
function notifyAuthor(s: MockWizardSession, u: User, event: string, title: string, body: string) {
  if (!s.authorId || s.authorId === u.id) return;
  pushNotice({ tenantId: s.tenantId, userIds: [s.authorId], event, title, body, link: { kind: 'wizard_session', id: s.id } });
}

/** Decisioni sulle attività del Wizard (chiamata dal mock di POST /tasks/:id/decision). */
export function wizardDecision(t: MockTask, u: User, action: string, rationale: string): Response | null {
  const d = t.detail;
  if (!String(d.category).startsWith('wizard_')) return null;
  const s = [...wizardDb.sessions.values()].find((x) => x.review?.taskId === d.id);
  if (!s || !s.review) return fail(409, 'WIZARD_NOT_IN_REVIEW', mt('La sessione non è in esame'));
  if (action === 'approve') {
    if (u.id === s.authorId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha compilato non può confermare'));
    if (!s.review.storyReads.some((r) => r.by === u.id)) {
      return fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni del gate non soddisfatte: la transizione è bloccata'), {
        unmet: [{ key: 'wizard_story_read', label: mt('Racconto letto, persone e finalità verificate'), detail: mt('Chi conferma deve prima leggere il racconto e registrarlo («Ho letto il racconto»).') }],
      });
    }
    s.status = 'confermata';
    s.review.outcome = 'confirmed';
  } else if (action === 'request_integration') {
    s.status = 'rimandata';
    s.returned = { useCase: 'u1', cardId: s.answers[s.answers.length - 1]?.cardId ?? 'Q-STA-01', quote: null, note: rationale, byName: u.name, at: now() };
    s.review.outcome = 'returned';
  } else if (action === 'reject' || action === 'suspend') {
    s.status = 'chiusa';
    s.review.outcome = action;
  }
  s.review.decidedByName = u.name;
  s.review.decidedAt = now();
  s.updatedAt = now();
  // 0.10.0: l'autore lo sa subito, con il testo pronto e il collegamento alla sessione
  const cat = (proposalOf(s) as { categoryText?: string } | null)?.categoryText ?? mt('l’inquadramento proposto');
  if (action === 'approve') {
    notifyAuthor(s, u, 'wizard.review_confirmed', mt('{name} ha confermato l’inquadramento di «{title}»: {cat}', { name: u.name, title: s.title ?? mt('il tuo progetto'), cat }), mt('Motivo: {why} Che cosa fare ora: apri la scheda del progetto e prepara i documenti indicati.', { why: rationale }));
  } else if (action === 'request_integration') {
    notifyAuthor(s, u, 'wizard.returned', mt('{name} ti chiede di rivedere le risposte su «{title}»', { name: u.name, title: s.title ?? mt('il tuo progetto') }), mt('Motivo: {why} Che cosa fare: apri la sessione del Wizard, rispondi di nuovo e rimandala a Compliance entro il {date}.', { why: rationale, date: itDay(7) }));
  } else if (action === 'reject' || action === 'suspend') {
    s.closure = { kind: action === 'suspend' ? 'prohibited_suspended' : 'prohibited_rejected', kindText: action === 'suspend' ? mt('possibile uso vietato: impiego sospeso') : mt('possibile uso vietato: il progetto non si avvia'), byId: u.id, byName: u.name, byAuthor: false, at: now(), reason: rationale };
    notifyAuthor(s, u, 'wizard.prohibited_decided', mt('Possibile uso vietato in «{title}»: {what}', { title: s.title ?? mt('il tuo progetto'), what: action === 'suspend' ? mt('l’impiego è sospeso') : mt('il progetto non si avvia') }), mt('Ha deciso {name}. Motivo: {why} La sessione del Wizard è chiusa: per un progetto diverso apri una sessione nuova.', { name: u.name, why: rationale }));
  }
  d.status = 'done';
  d.outcome = action;
  d.completedAt = now();
  return HttpResponse.json({ decision: { id: newId(), action, rationale, conditions: [], decidedBy: u.id, decidedAt: now() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
}

/* ---------- Handler ---------- */

function load(request: Request, id: string): { u: User; s: MockWizardSession } | Response {
  const u = auth(request);
  if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
  const s = wizardDb.sessions.get(id);
  if (!s || s.tenantId !== u.tenantId) return fail(404, 'NOT_FOUND', mt('Sessione del Wizard non trovata'));
  return { u, s };
}

async function body(request: Request): Promise<Json> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export const wizardHandlers = [
  ...assistantHandlers(load, viewOf, (s) => (id) => answerOf(s, id)),
  http.get(`${API}/catalog/wizard-bank`, ({ request }) => (auth(request) ? HttpResponse.json({ version: (bank as Json).version, source: (bank as Json).source, bank: (bank as Json).bank }) : fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta')))),

  http.get(`${API}/wizard/sessions`, ({ request }) => {
    const u = auth(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const all = new URL(request.url).searchParams.get('status') === 'all';
    const list = [...wizardDb.sessions.values()]
      .filter((s) => s.tenantId === u.tenantId && s.authorId === u.id && (all || OPEN.includes(s.status)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((s) => {
        const p = progress(s);
        const next = nextCardId(s);
        return { id: s.id, title: s.title, status: s.status, statusText: STATUS_TEXT[s.status], systemId: s.systemId, answered: p.answered, remaining: next ? Math.max(1, p.estimatedTotal - p.answered) : 0, nextCardTitle: next ? CARDS[next].title : null, updatedAt: s.updatedAt };
      });
    return HttpResponse.json(list);
  }),

  http.post(`${API}/wizard/sessions`, async ({ request }) => {
    const u = auth(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!['system_owner', 'compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non può usare il Wizard'));
    if (!activeModules(u.tenantId).includes('wizard')) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Wizard non è attivo'));
    const b = (await body(request)) ?? {};
    if (b.systemId) {
      const open = [...wizardDb.sessions.values()].find((s) => s.systemId === b.systemId && OPEN.includes(s.status));
      if (open) return fail(409, 'WIZARD_SESSION_LOCKED', mt('{name} sta già aggiornando questo impiego con il Wizard', { name: userById(open.authorId)?.name ?? mt('Un’altra persona') }), { sessionId: open.id });
    }
    const s: MockWizardSession = {
      id: newId(), tenantId: u.tenantId, authorId: u.id, title: b.title ?? (b.systemId ? db.systems.get(b.systemId)?.listItem.name ?? null : null), story: null, storyAt: null,
      status: 'in_corso', answers: [], systemId: b.systemId ?? null, review: null, returned: null, submittedAt: null, createdAt: now(), updatedAt: now(),
      storyVersions: [], submissions: [],
    };
    wizardDb.sessions.set(s.id, s);
    return HttpResponse.json(viewOf(s, u), { status: 201 });
  }),

  http.get(`${API}/wizard/sessions/:id`, ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    if (r.u.id !== r.s.authorId && !['compliance', 'caio'].includes(r.u.role)) return fail(403, 'FORBIDDEN', mt('Non puoi vedere questa sessione'));
    return HttpResponse.json(viewOf(r.s, r.u));
  }),

  http.put(`${API}/wizard/sessions/:id/story`, async ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    if (r.u.id !== r.s.authorId) return fail(403, 'FORBIDDEN', mt('Solo chi ha aperto la sessione la modifica'));
    if (!EDITABLE.includes(r.s.status)) return fail(409, 'WIZARD_SESSION_CLOSED', mt('La sessione non si modifica più'));
    const b = await body(request);
    const text = typeof b?.text === 'string' ? b.text.trim() : '';
    if (!text || text.length > 10_000) return fail(400, 'VALIDATION_ERROR', mt('Il racconto deve avere da 1 a 10.000 caratteri'), { field: 'text' });
    if (r.s.submittedAt || r.s.storyVersions.length === 0) r.s.storyVersions.push({ version: r.s.storyVersions.length + 1, text, at: now() });
    else r.s.storyVersions[r.s.storyVersions.length - 1] = { ...r.s.storyVersions[r.s.storyVersions.length - 1], text, at: now() };
    r.s.story = text;
    r.s.storyAt = now();
    if (typeof b.title === 'string' && b.title.trim()) r.s.title = b.title.trim();
    r.s.updatedAt = now();
    assistantOnStory(r.s, (id) => answerOf(r.s, id));
    return HttpResponse.json(viewOf(r.s, r.u));
  }),

  http.post(`${API}/wizard/sessions/:id/answers`, async ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    const { u, s } = r;
    if (u.id !== s.authorId) return fail(403, 'FORBIDDEN', mt('Solo chi ha aperto la sessione risponde'));
    if (s.status === 'fermata') return fail(409, 'WIZARD_STOPPED', mt('Le schede sono ferme: possibile uso vietato'));
    if (!EDITABLE.includes(s.status)) return fail(409, 'WIZARD_SESSION_CLOSED', mt('La sessione è {status}: non si modifica più', { status: STATUS_TEXT[s.status] }), { status: s.status });
    const b = await body(request);
    const cardId = String(b?.cardId ?? '');
    const next = nextCardId(s);
    if (cardId !== next && !answerOf(s, cardId)) return fail(409, 'CARD_NOT_DUE', mt('Questa scheda non è dovuta adesso'), { nextCardId: next });
    if (s.status === 'rimandata' && s.returned?.cardId && cardId !== s.returned.cardId && answerOf(s, cardId)) {
      return fail(409, 'WIZARD_CARD_LOCKED', mt('Dopo il rimando si risponde solo alla scheda indicata da Compliance'), { returnedCardId: s.returned.cardId });
    }
    if (s.status === 'rimandata' && s.returned?.cardId === cardId) s.returned.redone = true;
    const card = CARDS[cardId];
    const rows: Rows = b.rows ?? {};
    const acc: Rows = {};
    for (const row of card.rows) {
      if (!rowVisible(row, acc)) continue;
      const keys = rows[row.id];
      if (!keys?.length) return fail(400, 'INVALID_ANSWER', mt('Manca la risposta alla riga «{row}»', { row: row.text }), { cardId, rowId: row.id, reason: 'missing' });
      if (row.input === 'choice') {
        const bad = keys.find((k: string) => !row.options.some((o: Json) => o.key === k));
        if (bad) return fail(400, 'INVALID_ANSWER', mt('La voce {key} non appartiene alla riga', { key: bad }), { cardId, rowId: row.id, key: bad, allowed: row.options.map((o: Json) => o.key) });
        if (!row.multiple && keys.length > 1) return fail(400, 'INVALID_ANSWER', mt('Una sola voce'), { cardId, rowId: row.id, reason: 'single' });
        if (keys.length > 1 && keys.some((k: string) => row.options.find((o: Json) => o.key === k)?.exclusive)) return fail(400, 'INVALID_ANSWER', mt('Voce esclusiva combinata'), { cardId, rowId: row.id, reason: 'exclusive' });
      }
      if (row.input === 'date' && keys[0] !== 'non_so' && !/^\d{4}-\d{2}-\d{2}$/.test(keys[0])) return fail(400, 'INVALID_ANSWER', mt('Data non valida'), { cardId, rowId: row.id, reason: 'date' });
      acc[row.id] = keys;
    }
    const existing = s.answers.find((a) => a.cardId === cardId);
    if (existing) existing.rows = acc;
    else s.answers.push({ cardId, rows: acc });
    if (stopped(s) && s.status === 'in_corso') {
      s.status = 'fermata';
      stopTask(s, u);
    }
    s.updatedAt = now();
    return HttpResponse.json(viewOf(s, u));
  }),

  http.post(`${API}/wizard/sessions/:id/submit`, async ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    const { u, s } = r;
    if (u.id !== s.authorId) return fail(403, 'FORBIDDEN', mt('Solo chi ha aperto la sessione la invia'));
    const b = await body(request);
    if (b?.declaration !== true) return fail(400, 'VALIDATION_ERROR', mt('serve la dichiarazione «le risposte descrivono il sistema come funziona davvero»'), { field: 'declaration' });
    if (s.status === 'fermata') return fail(409, 'WIZARD_STOPPED', mt('Le schede sono ferme: possibile uso vietato'));
    if (!EDITABLE.includes(s.status)) return fail(409, 'WIZARD_SESSION_CLOSED', mt('La sessione non si modifica più'), { status: s.status });
    const missing = [...(!s.story ? ['story'] : []), ...(!s.title ? ['title'] : []), ...(nextCardId(s) ? ['cards'] : [])];
    if (missing.length) return fail(409, 'PROFILE_INCOMPLETE', mt('Mancano delle informazioni per inviare'), { missing });
    if (!s.systemId) s.systemId = createSystem(s, u);
    s.status = 'inviata';
    s.returned = null;
    s.submittedAt = now();
    s.updatedAt = now();
    openReview(s, compliance(s.tenantId, u.id), proposalOf(s));
    return HttpResponse.json(viewOf(s, u));
  }),

  http.get(`${API}/wizard/sessions/:id/cards/:cardId`, ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    const { u, s } = r;
    const cardId = String(params.cardId);
    const rows = answerOf(s, cardId);
    if (!rows || !CARDS[cardId]) return fail(404, 'NOT_FOUND', mt('Scheda non posta in questa sessione'));
    const locked = s.status === 'rimandata' && !!s.returned?.cardId && s.returned.cardId !== cardId;
    return HttpResponse.json({ ...clone(CARDS[cardId]), previous: rows, reopened: true, editable: u.id === s.authorId && EDITABLE.includes(s.status) && !locked });
  }),

  http.post(`${API}/wizard/sessions/:id/close`, async ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    const { u, s } = r;
    // come il server (T-97/T-207): l'autore, il responsabile dell'impiego collegato, Compliance o il CAIO
    const sysOwner = s.systemId ? db.systems.get(s.systemId)?.listItem.ownerId ?? null : null;
    if (u.id !== s.authorId && u.id !== sysOwner && !['compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Chiudono la sessione l’autore, l’owner dell’impiego, Compliance o il CAIO'));
    if (!EDITABLE.includes(s.status)) return fail(409, 'WIZARD_SESSION_CLOSED', mt('Si chiude solo una sessione non inviata'), { status: s.status });
    const b = await body(request);
    if (typeof b?.rationale !== 'string' || b.rationale.trim().length < 10) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'));
    s.status = 'abbandonata';
    s.updatedAt = now();
    // 0.10.0: chi l'ha chiusa e perché stanno nella sessione (`closure`)
    s.closure = { kind: 'closed_without_submit', kindText: mt('chiusa senza invio'), byId: u.id, byName: u.name, byAuthor: u.id === s.authorId, at: now(), reason: b.rationale.trim() };
    // chi chiude la sessione di un altro lo fa con il motivo, e l'autore lo sa subito (0.10.0: motivo nel testo, link alla sessione)
    if (s.authorId !== u.id) {
      pushNotice({ tenantId: s.tenantId, userIds: [s.authorId], event: 'wizard.session_closed_by_other', title: s.title ? mt('{name} ha chiuso la tua sessione del Wizard «{title}» senza invio', { name: u.name, title: s.title }) : mt('{name} ha chiuso la tua sessione del Wizard senza invio', { name: u.name }), body: mt('Motivo: {why} Le risposte restano consultabili; per continuare apri una sessione nuova.', { why: b.rationale.trim() }), link: { kind: 'wizard_session', id: s.id } });
    }
    return HttpResponse.json(viewOf(s, u));
  }),

  http.get(`${API}/wizard/reviews`, ({ request }) => {
    const u = auth(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!['compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Solo Compliance e il CAIO'));
    const all = new URL(request.url).searchParams.get('status') === 'all';
    const list = [...wizardDb.sessions.values()]
      .filter((s) => s.tenantId === u.tenantId && s.review && (all || ['fermata', 'inviata', 'in_esame'].includes(s.status)))
      .sort((a, b) => Number(stopped(b)) - Number(stopped(a)))
      .map((s) => {
        const p = proposalOf(s);
        const t = db.tasks.get(s.review!.taskId);
        return {
          sessionId: s.id, title: s.title, status: s.status, statusText: STATUS_TEXT[s.status], prohibited: stopped(s), author: { id: s.authorId, name: userById(s.authorId)?.name ?? '' },
          isAuthor: s.authorId === u.id, systemId: s.systemId, category: p.category, categoryText: p.categoryText, examRequired: !!p.examRequired, submissions: s.submissions.length || 1,
          taskId: s.review!.taskId, taskCategory: t?.detail.category ?? null, assigneeId: s.review!.assigneeId, assigneeName: userById(s.review!.assigneeId)?.name ?? null,
          dueDate: s.review!.dueDate, dueDateText: s.review!.dueDate, storyReadByMe: s.review!.storyReads.some((x) => x.by === u.id), updatedAt: s.updatedAt, submittedAt: s.submittedAt, ...lastOutcomeOf(s),
        };
      });
    return HttpResponse.json(list, { headers: { 'X-Total-Count': String(list.length) } });
  }),

  http.get(`${API}/wizard/audit/sessions/:id`, ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    if (!['auditor', 'compliance', 'caio'].includes(r.u.role)) return fail(403, 'FORBIDDEN', mt('Solo auditor, Compliance e CAIO'));
    return HttpResponse.json({ ...examOf(r.s, r.u), readOnly: true, canDecide: false });
  }),

  http.get(`${API}/wizard/audit/reviews`, ({ request }) => {
    const u = auth(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!['auditor', 'compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Solo auditor, Compliance e CAIO'));
    const url = new URL(request.url);
    const outcome = url.searchParams.get('outcome') ?? 'confirmed';
    const low = url.searchParams.get('low');
    const kind = url.searchParams.get('kind');
    const list = [...wizardDb.sessions.values()]
      .filter((s) => s.tenantId === u.tenantId && s.review && (outcome === 'all' || (outcome === 'confirmed' ? s.review.outcome === 'confirmed' : s.review.outcome !== 'pending')))
      .map((s) => {
        const p = proposalOf(s);
        const card = examCardOf(p);
        const opened = s.submittedAt ?? s.createdAt;
        const minutes = s.review!.decidedAt ? Math.max(0, Math.round((Date.parse(s.review!.decidedAt) - Date.parse(opened)) / 60000)) : null;
        return {
          reviewId: s.review!.id, sessionId: s.id, title: s.title, useCase: 'u1', systemId: s.systemId, authorName: userById(s.authorId)?.name ?? null,
          category: p.category, categoryText: p.categoryText, belowHighRisk: LOW.includes(p.category), examKind: card.kind, quoteRequired: card.quoteRequired,
          outcome: s.review!.outcome, outcomeText: s.review!.outcome === 'confirmed' ? 'confermato' : s.review!.outcome, openedAt: opened, decidedAt: s.review!.decidedAt,
          decidedByName: s.review!.decidedByName, decisionRationale: null, minutesToDecision: minutes, durationText: minutes === null ? null : `in ${minutes} minuti`, storyVersion: storyVersion(s),
          reads: s.review!.storyReads.map((x: Json) => ({ name: x.name, at: x.at, note: x.note, quote: x.quote ?? null, answers: x.answers ?? [], version: storyVersion(s), sameVersion: true, byDecider: x.name === s.review!.decidedByName })),
          signals: mockSignals(s, minutes),
        };
      })
      .filter((x) => (low === 'true' ? x.belowHighRisk : low === 'false' ? !x.belowHighRisk : true) && (!kind || x.examKind === kind))
      .filter((x) => (url.searchParams.get('flagged') === 'true' ? x.signals.length > 0 : url.searchParams.get('flagged') === 'false' ? x.signals.length === 0 : true));
    return HttpResponse.json(list, { headers: { 'X-Total-Count': String(list.length) } });
  }),

  http.get(`${API}/wizard/sessions/:id/exam`, ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    if (!['compliance', 'caio'].includes(r.u.role)) return fail(403, 'FORBIDDEN', mt('Solo Compliance e il CAIO esaminano'));
    if (['in_corso'].includes(r.s.status)) return fail(409, 'WIZARD_NOT_IN_REVIEW', mt('La sessione non è ancora in esame'));
    return HttpResponse.json(examOf(r.s, r.u));
  }),

  http.post(`${API}/wizard/sessions/:id/story-read`, async ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    const { u, s } = r;
    if (u.id === s.authorId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha compilato non registra la lettura del proprio racconto'));
    if (!['compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Solo Compliance e il CAIO'));
    if (!s.review || !['fermata', 'inviata', 'in_esame'].includes(s.status)) return fail(409, 'WIZARD_NOT_IN_REVIEW', mt('La sessione non è in esame'));
    const b = await body(request);
    const note = typeof b?.note === 'string' ? b.note.trim() : '';
    if (note.length < 10) return fail(400, 'VALIDATION_ERROR', mt('scrivi almeno 10 caratteri: che cosa hai verificato'), { field: 'note' });
    const card = examCardOf(proposalOf(s));
    const quote = typeof b.quote === 'string' ? b.quote.trim() : '';
    if (quote) {
      const story = s.story ?? '';
      const i = story.toLowerCase().indexOf(quote.toLowerCase());
      const wc = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
      if (quote.split(/\s+/).length < 3 || quote.length < 15) return fail(400, 'VALIDATION_ERROR', mt('Citazione troppo corta'), { field: 'quote', reason: 'too_short' });
      if (i < 0) return fail(400, 'VALIDATION_ERROR', mt('La frase non compare nel racconto'), { field: 'quote', reason: 'not_in_story' });
      if ((wc(story[i - 1]) && wc(quote[0])) || (wc(story[i + quote.length]) && wc(quote[quote.length - 1]))) return fail(400, 'VALIDATION_ERROR', mt('La citazione taglia una parola'), { field: 'quote', reason: 'cut_word' });
    }
    const given = (Array.isArray(b.answers) ? b.answers : []).filter((a: Json) => typeof a?.answer === 'string' && a.answer.trim());
    const short = given.filter((a: Json) => a.answer.trim().split(/\s+/).length < 3 || a.answer.trim().length < 15).map((a: Json) => a.code);
    if (short.length) return fail(400, 'WIZARD_NOTE_TOO_GENERIC', mt('Risposte troppo brevi'), { field: 'answers', reason: 'short_answers', shortAnswers: short, missingQuestions: [] });
    if (card.quoteRequired && !quote) return fail(400, 'WIZARD_NOTE_TOO_GENERIC', mt('Serve una citazione del racconto'), { field: 'quote', reason: 'quote_required', missingQuestions: [] });
    if (card.kind === 'specific' && !card.quoteRequired && !quote) {
      const codes = new Set(given.map((a: Json) => a.code));
      const missing = card.questions.map((q: Json) => q.code).filter((c: string) => !codes.has(c));
      if (missing.length > 0) return fail(400, 'WIZARD_NOTE_TOO_GENERIC', mt('Per questo esame la nota deve riguardare il caso'), { field: 'note', reason: 'quote_or_answers', missingQuestions: missing });
    }
    s.review.storyReads.push({ by: u.id, name: u.name, at: now(), note, quote: quote || null, answers: given.map((a: Json) => ({ code: a.code, answer: a.answer.trim() })) } as Json);
    if (s.status === 'inviata') s.status = 'in_esame';
    const t = db.tasks.get(s.review.taskId);
    if (t && t.detail.assigneeId === u.id) t.detail.conditions = (t.detail.conditions ?? []).map((c: Json) => (c.key === 'wizard_story_read' ? { ...c, satisfied: true } : c));
    s.updatedAt = now();
    return HttpResponse.json(examOf(s, u));
  }),

  http.post(`${API}/wizard/sessions/:id/return`, async ({ request, params }) => {
    const r = load(request, String(params.id));
    if (r instanceof Response) return r;
    const { u, s } = r;
    if (!s.review || s.review.assigneeId !== u.id) return fail(403, 'FORBIDDEN', mt('Rimanda solo chi deve esaminare'));
    const b = await body(request);
    const note = typeof b?.note === 'string' ? b.note.trim() : '';
    if (note.length < 10) return fail(400, 'VALIDATION_ERROR', mt('spiega all’autore che cosa rivedere (almeno 10 caratteri)'), { field: 'note' });
    if (!answerOf(s, String(b.cardId))) return fail(400, 'VALIDATION_ERROR', mt('Si rimanda solo una scheda a cui l’autore ha già risposto'), { field: 'cardId' });
    const quote = typeof b.quote === 'string' ? b.quote.trim() : '';
    if (quote && !(s.story ?? '').includes(quote)) return fail(400, 'VALIDATION_ERROR', mt('La frase non compare nel racconto'), { field: 'quote' });
    s.status = 'rimandata';
    s.returned = { useCase: 'u1', cardId: String(b.cardId), quote: quote || null, note, byName: u.name, at: now() };
    s.review.outcome = 'returned';
    if (s.submissions[0]) Object.assign(s.submissions[0], { outcome: 'returned', decidedByName: u.name, rationale: note, returnedCardId: String(b.cardId) });
    const t = db.tasks.get(s.review.taskId);
    if (t) {
      t.detail.status = 'done';
      t.detail.outcome = 'request_integration';
      t.detail.completedAt = now();
    }
    const author = userById(s.authorId)!;
    const taskId = newId();
    db.tasks.set(taskId, taskBase(s, author, {
      id: taskId, kind: 'action', category: 'wizard_return', title: mt('Rivedere una risposta del Wizard su «{title}»', { title: s.title }), summaryTitle: mt('Compliance ti chiede di rivedere «{title}»', { title: s.title }),
      note, dueDate: inDays(7), consequenceIfIgnored: null, facts: [{ label: 'Scheda', value: CARDS[String(b.cardId)].title }], allowedActions: [],
    }));
    s.updatedAt = now();
    notifyAuthor(s, u, 'wizard.returned', mt('{name} ti chiede di rivedere la risposta «{card}» su «{title}»', { name: u.name, card: CARDS[String(b.cardId)].title, title: s.title ?? mt('il tuo progetto') }), (quote ? mt('Dal tuo racconto: «{quote}». ', { quote }) : '') + mt('Motivo: {why} Che cosa fare: apri la sessione del Wizard, rispondi di nuovo e rimandala a Compliance entro il {date}.', { why: note, date: itDay(7) }));
    return HttpResponse.json(examOf(s, u));
  }),
];


/** Segnali del campione (0.6.5): nel mock solo i più semplici, come li calcola il server. */
function mockSignals(s: MockWizardSession, minutes: number | null): Json[] {
  const out: Json[] = [];
  const r = s.review!.storyReads.find((x: Json) => x.name === s.review!.decidedByName) as Json | undefined;
  if (minutes !== null && minutes < 3) out.push({ code: 'fast_decision', text: mt('Decisione presa poco dopo l’apertura dell’esame'), who: s.review!.decidedByName });
  if (r && r.note.trim().length < 25) out.push({ code: 'short_note', text: mt('Nota di lettura molto breve'), who: r.name });
  if (r?.quote && r.quote.trim().split(/s+/).length < 4) out.push({ code: 'short_quote', text: mt('Citazione molto breve'), who: r.name });
  if (r?.quote && /compliance|verificat|approvat|conforme|tutto ok/i.test(r.quote)) out.push({ code: 'quote_is_judgement', text: mt('La citazione sembra un giudizio, non una frase che descrive il progetto'), who: r.name });
  return out;
}

function relatedOf(s: MockWizardSession): Json[] {
  return [...wizardDb.sessions.values()]
      .filter((x) => x.id !== s.id && x.tenantId === s.tenantId && x.authorId === s.authorId && stopped(x))
      .map((x) => ({ sessionId: x.id, title: x.title, status: x.status, statusText: STATUS_TEXT[x.status], sameAuthor: true, sameSystem: !!s.systemId && x.systemId === s.systemId, stoppedAt: x.updatedAt, reason: mt('possibile pratica vietata, art. 5 lettera f'), decision: x.status === 'chiusa' ? mt('l’uso non si avvia') : '' }));
}

function withStops(ec: Json, related: Json[]): Json {
  if (!related.length) return ec;
  return { ...ec, signals: [...ec.signals, { kind: 'prior_prohibited_stop', strength: 'author', severity: 'info', text: mt('Nota: altre sessioni dello stesso autore fermate negli ultimi 180 giorni ({n})', { n: related.length }), sessionIds: related.map((r) => r.sessionId), sessionId: related[0].sessionId }] };
}