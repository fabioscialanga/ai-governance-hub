/**
 * Calcoli delle viste trasversali (Rischio e conformità, Controlli ed evidenze, Documentazione).
 * Funzioni pure sui dati che il server già restituisce (riepilogo di GET /systems e catene di
 * GET /systems/:id/compliance-chain): nessuna regola nuova, solo conteggi e ordinamenti.
 * Lo stato di ogni obbligo (complete, in_review, broken, not_due) lo decide il server.
 */
import type { ChainRow, ChainSummary, ComplianceChain, SystemControl, SystemListItem } from '../../api/types';
import { evidenceKindLabel } from '../../lib/vocabulary';
import { locale, t } from '../../i18n';

/* ---------- Da dove viene un obbligo, in parole semplici ---------- */

export type SourceKind = 'law' | 'internal' | 'platform';

/**
 * Fonte di un obbligo da mostrare all'utente. Il riferimento di legge (AI Act, GDPR…) si mostra con l'avviso «da
 * verificare con un legale»; la policy dell'organizzazione con il suo paragrafo. Gli obblighi di base della
 * piattaforma hanno nel catalogo un riferimento ai documenti di progetto (es. «Specifica §9»):
 * non dice nulla a chi usa il prodotto e non si mostra.
 */
export function requirementSource(req: ChainRow['requirement']): { kind: SourceKind; label: string } {
  const ref = (req.reference ?? '').trim();
  const fw = (req.framework ?? '').toUpperCase();
  const internalDocs = /specifica|manuale/i.test(ref);
  if (!internalDocs && (['AI_ACT', 'GDPR', 'IT_LAW', 'NIS2', 'DORA'].includes(fw) || /^(AI Act|GDPR|Reg\.|Regolamento|D\.\s?lgs|L\.\s?\d)/i.test(ref))) {
    return { kind: 'law', label: ref };
  }
  if (!internalDocs && (fw === 'INTERNAL_POLICY' || /^policy interna/i.test(ref))) return { kind: 'internal', label: ref || t('Policy interna') };
  return { kind: 'platform', label: t('Regola di base del governo dell’AI') };
}

/** «Titolo — fonte» per elenchi e frasi. */
export function requirementText(req: ChainRow['requirement']): string {
  const src = requirementSource(req);
  return src.kind === 'law' ? `${req.title} (${src.label})` : req.title;
}

/* ---------- Livelli di rischio AI Act ---------- */

export type RiskGroupKey = 'prohibited' | 'high_risk' | 'transparency' | 'minimal' | 'unclassified' | 'out_of_scope';

export const RISK_GROUPS: { key: RiskGroupKey; label: string; hint: string }[] = [
  { key: 'prohibited', label: t('Pratica vietata'), hint: t('Usi che l’AI Act non ammette: vanno fermati, non messi in regola.') },
  { key: 'high_risk', label: t('Alto rischio'), hint: t('Gli obblighi più pesanti: valutazioni, sorveglianza umana, registri, documentazione.') },
  { key: 'transparency', label: t('Obblighi di trasparenza'), hint: t('Bisogna dire alle persone che stanno usando un’AI o che un contenuto è generato.') },
  { key: 'minimal', label: t('Rischio minimo'), hint: t('Valgono gli obblighi di base (formazione, registro) e le regole interne.') },
  { key: 'unclassified', label: t('Da classificare'), hint: t('Finché la categoria non c’è, valgono gli obblighi del caso più prudente.') },
  { key: 'out_of_scope', label: t('Fuori dall’AI Act'), hint: t('Non è un sistema di AI per la legge: restano le regole interne.') },
];

export const GROUP_LABEL = Object.fromEntries(RISK_GROUPS.map((g) => [g.key, g.label])) as Record<RiskGroupKey, string>;

/** Categoria AI Act del server → gruppo della vista. «Allegato III, non alto rischio» sta con il rischio minimo. */
export function groupOf(category: string | null | undefined): RiskGroupKey {
  switch (category) {
    case 'prohibited':
      return 'prohibited';
    case 'high_risk':
      return 'high_risk';
    case 'transparency_only':
      return 'transparency';
    case 'minimal':
    case 'annex_iii_not_high_risk':
      return 'minimal';
    case 'out_of_scope':
      return 'out_of_scope';
    default:
      return 'unclassified';
  }
}

/** Peso del gruppo nell'ordinare gli scoperti: senza categoria si sta sul prudente. */
const GROUP_WEIGHT: Record<RiskGroupKey, number> = { prohibited: 5, high_risk: 4, transparency: 3, unclassified: 3, minimal: 1, out_of_scope: 0 };
const LIFECYCLE_WEIGHT: Record<string, number> = { active: 3, onboarding: 2, pilot: 2, suspended: 1, draft: 1 };

/* ---------- Conteggi per impiego ---------- */

export interface Counts {
  total: number;
  /** obblighi soddisfatti: prova approvata da una seconda persona e valida */
  satisfied: number;
  /** prova caricata, in attesa di approvazione */
  inProgress: number;
  /** in vigore e senza prova valida (esclusi quelli da chiarire) */
  uncovered: number;
  /** non si sa ancora se valgono: mancano informazioni sull'impiego */
  toClarify: number;
  /** applicabili ma non ancora in vigore */
  notDue: number;
}

export const ZERO: Counts = { total: 0, satisfied: 0, inProgress: 0, uncovered: 0, toClarify: 0, notDue: 0 };

export function countsOfRows(rows: ChainRow[]): Counts {
  const c = { ...ZERO };
  for (const r of rows) {
    c.total++;
    if (r.applicability === 'undetermined') c.toClarify++;
    else if (r.status === 'complete') c.satisfied++;
    else if (r.status === 'in_review') c.inProgress++;
    else if (r.status === 'not_due') c.notDue++;
    else c.uncovered++;
  }
  return c;
}

/** Stessi conteggi dal riepilogo di GET /systems (lo usa il quadro sintetico, senza catene). */
export function countsOfSummary(s: ChainSummary | null | undefined): Counts {
  if (!s) return { ...ZERO };
  // nel riepilogo del server gli obblighi da chiarire sono contati anche tra i `broken`
  return {
    total: s.total,
    satisfied: s.complete,
    inProgress: s.inReview,
    uncovered: Math.max(0, s.broken - s.undetermined),
    toClarify: s.undetermined,
    notDue: s.notDue,
  };
}

export function addCounts(a: Counts, b: Counts): Counts {
  return {
    total: a.total + b.total,
    satisfied: a.satisfied + b.satisfied,
    inProgress: a.inProgress + b.inProgress,
    uncovered: a.uncovered + b.uncovered,
    toClarify: a.toClarify + b.toClarify,
    notDue: a.notDue + b.notDue,
  };
}

/* ---------- Date ---------- */

export const todayIso = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** Finestra delle scadenze «vicine» (obblighi che entrano in vigore). */
export const LAW_WINDOW_DAYS = 365;
/** Finestra delle evidenze «in scadenza» (la stessa del server: 30 giorni). */
export const EXPIRING_WINDOW_DAYS = 30;

/* ---------- Impieghi con conteggi e scadenze ---------- */

export interface Deadline {
  date: string;
  kind: 'law' | 'gap' | 'expiry';
  reference: string;
  title: string;
}

export interface SystemRisk {
  system: SystemListItem;
  group: RiskGroupKey;
  counts: Counts;
  /** scadenze vicine: obblighi che entrano in vigore, termini interni, prove in scadenza */
  deadlines: Deadline[];
  /** la catena non si è potuta leggere: i conteggi vengono dal riepilogo del registro */
  fromSummary: boolean;
}

export function deadlinesOf(rows: ChainRow[], today: string): Deadline[] {
  const lawLimit = addDaysIso(today, LAW_WINDOW_DAYS);
  const out: Deadline[] = [];
  for (const r of rows) {
    const base = { reference: requirementText(r.requirement), title: r.requirement.title };
    if (r.status === 'not_due' && r.appliesFrom && r.appliesFrom > today && r.appliesFrom <= lawLimit) out.push({ ...base, date: r.appliesFrom, kind: 'law' });
    if (r.gap?.dueDate && r.status === 'broken') out.push({ ...base, date: r.gap.dueDate, kind: 'gap' });
    if (r.evidence?.validity === 'expiring' && r.evidence.validUntil) out.push({ ...base, date: r.evidence.validUntil, kind: 'expiry' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function systemRisks(systems: SystemListItem[], chains: Map<string, ComplianceChain>, today: string): SystemRisk[] {
  return systems.map((s) => {
    const chain = chains.get(s.id);
    return {
      system: s,
      group: groupOf(s.aiActCategory),
      counts: chain ? countsOfRows(chain.rows) : countsOfSummary(s.compliance),
      deadlines: chain ? deadlinesOf(chain.rows, today) : [],
      fromSummary: !chain,
    };
  });
}

export interface GroupSummary {
  key: RiskGroupKey;
  label: string;
  hint: string;
  systems: SystemRisk[];
  counts: Counts;
  /** impieghi del gruppo con almeno un obbligo scoperto */
  withUncovered: number;
}

/** Impieghi raggruppati per livello AI Act, nell'ordine di gravità; i gruppi vuoti non compaiono. */
export function groupRisks(items: SystemRisk[]): GroupSummary[] {
  return RISK_GROUPS.map((g) => {
    const list = items
      .filter((i) => i.group === g.key)
      .sort((a, b) => b.counts.uncovered - a.counts.uncovered || b.counts.toClarify - a.counts.toClarify || a.system.code.localeCompare(b.system.code));
    return {
      ...g,
      systems: list,
      counts: list.reduce((acc, i) => addCounts(acc, i.counts), { ...ZERO }),
      withUncovered: list.filter((i) => i.counts.uncovered > 0).length,
    };
  }).filter((g) => g.systems.length > 0);
}

/* ---------- Scoperti e prossimo passo ---------- */

export type GapKind = 'undetermined' | 'no_control' | 'no_evidence' | 'rejected' | 'expired';

export interface Gap {
  system: SystemListItem;
  group: RiskGroupKey;
  row: ChainRow;
  kind: GapKind;
  severity: number;
  /** il prossimo passo, in una frase */
  nextStep: string;
  /** chi lo deve fare (nome della persona o funzione) */
  who: string | null;
}

export function gapKind(r: ChainRow): GapKind | null {
  if (r.applicability === 'undetermined') return 'undetermined';
  if (r.status !== 'broken') return null;
  if (!r.control) return 'no_control';
  if (!r.evidence) return 'no_evidence';
  if (r.evidence.status === 'rejected') return 'rejected';
  if (r.evidence.validity === 'expired') return 'expired';
  return 'no_evidence';
}

function nextStepOf(r: ChainRow, kind: GapKind, systemOwner: string | null): { nextStep: string; who: string | null } {
  switch (kind) {
    case 'undetermined':
      return { nextStep: t('Rispondere alle domande sull’impiego: da lì si capisce se l’obbligo vale.'), who: systemOwner ?? 'Compliance' };
    case 'no_control':
      return { nextStep: t('Stabilire la misura che garantisce l’obbligo e chi la segue.'), who: 'Compliance' };
    case 'rejected':
      return { nextStep: t('Caricare una nuova versione di «{title}»: la precedente è stata respinta.', { title: r.evidence?.title ?? t('documento') }), who: r.control?.ownerName ?? systemOwner };
    case 'expired':
      return { nextStep: r.evidence?.validUntil ? t('Rinnovare «{title}», scaduto il {date}.', { title: r.evidence?.title ?? t('documento'), date: itDate(r.evidence.validUntil) }) : t('Rinnovare «{title}», scaduto.', { title: r.evidence?.title ?? t('documento') }), who: r.control?.ownerName ?? systemOwner };
    default:
      return { nextStep: r.gap?.missing ? t('Caricare «{doc}».', { doc: r.gap.missing }) : t('Caricare il documento che lo prova.'), who: r.control?.ownerName ?? systemOwner };
  }
}

function itDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${Number(d)}/${Number(m)}/${y}`;
}

export function gapsOf(systems: SystemListItem[], chains: Map<string, ComplianceChain>, today: string): Gap[] {
  const out: Gap[] = [];
  for (const s of systems) {
    const chain = chains.get(s.id);
    if (!chain) continue;
    const group = groupOf(s.aiActCategory);
    for (const r of chain.rows) {
      const kind = gapKind(r);
      if (!kind) continue;
      const fw = (r.requirement.framework ?? r.requirement.code ?? '').toUpperCase();
      const overdue = !!r.gap?.dueDate && r.gap.dueDate < today;
      const severity =
        GROUP_WEIGHT[group] * 10 +
        (LIFECYCLE_WEIGHT[s.status] ?? 1) * 2 +
        (fw.startsWith('AIA') || fw.startsWith('EU_AI') ? 3 : fw.startsWith('GDPR') ? 2 : 0) +
        (overdue ? 4 : 0) +
        (kind === 'undetermined' ? -1 : 0);
      out.push({ system: s, group, row: r, kind, severity, ...nextStepOf(r, kind, s.ownerName) });
    }
  }
  return out.sort((a, b) => b.severity - a.severity || a.system.code.localeCompare(b.system.code) || a.row.requirement.title.localeCompare(b.row.requirement.title));
}

/* ---------- Matrice obblighi × impieghi ---------- */

export type CellState = 'ok' | 'review' | 'missing' | 'ask' | 'later';

export const CELL_LABEL: Record<CellState, string> = {
  ok: t('Soddisfatto'),
  review: t('In corso'),
  missing: t('Scoperto'),
  ask: t('Da chiarire'),
  later: t('Non ancora in vigore'),
};

export function cellOf(r: ChainRow): CellState {
  if (r.applicability === 'undetermined') return 'ask';
  if (r.status === 'complete') return 'ok';
  if (r.status === 'in_review') return 'review';
  if (r.status === 'not_due') return 'later';
  return 'missing';
}

export interface MatrixRow {
  key: string;
  reference: string;
  title: string;
  cells: { system: SystemListItem; state: CellState; appliesFrom: string | null }[];
  missing: number;
  open: number;
}

/** Una riga per obbligo, con lo stato in ciascun impiego dove vale (gli obblighi non applicabili non compaiono). */
export function matrixOf(systems: SystemListItem[], chains: Map<string, ComplianceChain>): MatrixRow[] {
  const m = new Map<string, MatrixRow>();
  for (const s of systems) {
    for (const r of chains.get(s.id)?.rows ?? []) {
      const key = r.requirement.code ?? r.requirement.reference;
      let row = m.get(key);
      if (!row) {
        row = { key, reference: requirementSource(r.requirement).kind === 'law' ? requirementSource(r.requirement).label : '', title: r.requirement.title, cells: [], missing: 0, open: 0 };
        m.set(key, row);
      }
      const state = cellOf(r);
      row.cells.push({ system: s, state, appliesFrom: r.appliesFrom ?? null });
      if (state === 'missing') row.missing++;
      if (state === 'missing' || state === 'ask' || state === 'review') row.open++;
    }
  }
  return [...m.values()].sort((a, b) => b.missing - a.missing || b.open - a.open || a.title.localeCompare(b.title, locale()));
}

/** Prossime entrate in vigore per tutto il portafoglio, raggruppate per data e obbligo. */
export function upcomingLaw(systems: SystemListItem[], chains: Map<string, ComplianceChain>, today: string) {
  const limit = addDaysIso(today, LAW_WINDOW_DAYS);
  const m = new Map<string, { date: string; reference: string; title: string; systems: SystemListItem[] }>();
  for (const s of systems) {
    for (const r of chains.get(s.id)?.rows ?? []) {
      if (r.status !== 'not_due' || !r.appliesFrom || r.appliesFrom <= today || r.appliesFrom > limit) continue;
      const k = `${r.appliesFrom}|${r.requirement.code ?? r.requirement.reference}`;
      const e = m.get(k) ?? { date: r.appliesFrom, reference: requirementSource(r.requirement).kind === 'law' ? requirementSource(r.requirement).label : '', title: r.requirement.title, systems: [] };
      e.systems.push(s);
      m.set(k, e);
    }
  }
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, locale()));
}

/* ---------- Controlli ed evidenze ---------- */

export type EvidenceIssue = 'no_evidence' | 'expired' | 'expiring' | 'awaiting' | 'no_control';

export interface EvidenceItem {
  system: SystemListItem;
  row: ChainRow;
  issue: EvidenceIssue;
  /** chi deve muoversi: chi segue il controllo (caricare) o chi decide (approvare) */
  who: string | null;
  /** data utile: scadenza, termine o «in attesa dal» */
  date: string | null;
}

export const ISSUE_ORDER: EvidenceIssue[] = ['no_evidence', 'expired', 'awaiting', 'expiring', 'no_control'];

/**
 * Catena requisito → controllo → evidenza → decisione su tutti gli impieghi: che cosa si è fermato e dove.
 * Gli obblighi da chiarire e quelli non ancora in vigore non sono anelli rotti della catena: restano fuori.
 */
export function evidenceItems(systems: SystemListItem[], chains: Map<string, ComplianceChain>, today: string): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  const soon = addDaysIso(today, EXPIRING_WINDOW_DAYS);
  for (const s of systems) {
    for (const r of chains.get(s.id)?.rows ?? []) {
      if (r.applicability === 'undetermined') continue;
      const owner = r.control?.ownerName ?? s.ownerName;
      const ev = r.evidence;
      if (!r.control) {
        if (r.status === 'broken') out.push({ system: s, row: r, issue: 'no_control', who: 'Compliance', date: r.gap?.dueDate ?? null });
        continue;
      }
      if (!ev) {
        if (r.status === 'broken') out.push({ system: s, row: r, issue: 'no_evidence', who: owner, date: r.gap?.dueDate ?? null });
        continue;
      }
      if (ev.status === 'rejected' || ev.validity === 'expired') {
        out.push({ system: s, row: r, issue: 'expired', who: owner, date: ev.validUntil ?? null });
        continue;
      }
      if (ev.status === 'submitted' || r.decision?.status === 'in_review') {
        out.push({ system: s, row: r, issue: 'awaiting', who: r.decision?.approverName ?? null, date: r.decision?.date ?? ev.date ?? null });
        continue;
      }
      if (ev.validity === 'expiring' || (ev.validUntil && ev.validUntil >= today && ev.validUntil <= soon)) {
        out.push({ system: s, row: r, issue: 'expiring', who: owner, date: ev.validUntil ?? null });
      }
    }
  }
  return out.sort((a, b) => ISSUE_ORDER.indexOf(a.issue) - ISSUE_ORDER.indexOf(b.issue) || String(a.date ?? '9999').localeCompare(String(b.date ?? '9999')) || a.system.code.localeCompare(b.system.code));
}

export interface PersonLoad {
  name: string;
  upload: number;
  renew: number;
  decide: number;
  define: number;
}

/** Chi deve fare cosa: per ogni persona (o funzione) quante prove deve caricare, rinnovare o approvare. */
export function whoDoesWhat(items: EvidenceItem[]): PersonLoad[] {
  const m = new Map<string, PersonLoad>();
  for (const i of items) {
    const name = i.who ?? t('Non assegnato');
    const p = m.get(name) ?? { name, upload: 0, renew: 0, decide: 0, define: 0 };
    if (i.issue === 'no_evidence') p.upload++;
    else if (i.issue === 'expired' || i.issue === 'expiring') p.renew++;
    else if (i.issue === 'awaiting') p.decide++;
    else p.define++;
    m.set(name, p);
  }
  const total = (p: PersonLoad) => p.upload + p.renew + p.decide + p.define;
  return [...m.values()].sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name, locale()));
}

/* ---------- Documentazione ---------- */

export type DocState = 'missing' | 'old' | 'review' | 'present' | 'later';

export const DOC_STATE_LABEL: Record<DocState, string> = {
  missing: t('Manca'),
  old: t('Da aggiornare'),
  review: t('Da approvare'),
  present: t('C’è'),
  later: t('Servirà più avanti'),
};

/** Famiglie di documenti, per leggere l'elenco senza conoscere i codici del catalogo. */
export const DOC_FAMILY: Record<string, string> = {
  'EVT-INSTRUCTIONS-FOR-USE': t('Documentazione tecnica e istruzioni'),
  'EVT-TEST-REPORT': t('Documentazione tecnica e istruzioni'),
  'EVT-LOG-RETENTION': t('Documentazione tecnica e istruzioni'),
  'EVT-MONITORING-REPORT': t('Documentazione tecnica e istruzioni'),
  'EVT-CONTENT-MARKING-TEST': t('Documentazione tecnica e istruzioni'),
  'EVT-UI-NOTICE': t('Informative e procedure'),
  'EVT-FRIA': t('Valutazioni d’impatto e del rischio'),
  'EVT-DPIA': t('Valutazioni d’impatto e del rischio'),
  'EVT-RISK-ASSESSMENT': t('Valutazioni d’impatto e del rischio'),
  'EVT-SECURITY-ASSESSMENT': t('Valutazioni d’impatto e del rischio'),
  'EVT-CLASSIFICATION-MEMO': t('Valutazioni d’impatto e del rischio'),
  'EVT-ROLE-ASSESSMENT': t('Valutazioni d’impatto e del rischio'),
  'EVT-PROHIBITED-SCREENING': t('Valutazioni d’impatto e del rischio'),
  'EVT-LEGAL-BASIS-ASSESSMENT': t('Valutazioni d’impatto e del rischio'),
  'EVT-REGISTRY-RECORD': t('Registri'),
  'EVT-ROPA-ENTRY': t('Registri'),
  'EVT-OVERSIGHT-LOG': t('Registri'),
  'EVT-OVERSIGHT-ASSIGNMENT': t('Registri'),
  'EVT-DPA': t('Contratti con i fornitori'),
  'EVT-PRIVACY-NOTICE': t('Informative e procedure'),
  'EVT-AFFECTED-PERSON-NOTICE': t('Informative e procedure'),
  'EVT-EXPLANATION-PROCEDURE': t('Informative e procedure'),
  'EVT-BREACH-PROCEDURE': t('Informative e procedure'),
  'EVT-PRIVACY-BY-DESIGN': t('Informative e procedure'),
  'EVT-INPUT-DATA-CHECK': t('Informative e procedure'),
  'EVT-LITERACY-PLAN': t('Formazione'),
};
export const OTHER_FAMILY = t('Altri documenti');

export interface RequiredDoc {
  key: string;
  /** nome del documento in parole (dal tipo atteso dal controllo, altrimenti dal titolo del controllo) */
  name: string;
  family: string;
  state: DocState;
  /** tipo di documento del catalogo (EVT-…) */
  kind: string | null;
  /** obblighi che il documento prova, con la fonte in parole semplici */
  obligations: { title: string; source: { kind: SourceKind; label: string } }[];
  /** controllo a cui si carica il documento (null = nessuna misura ancora stabilita) */
  control: { id: string; title: string } | null;
  controlTitle: string | null;
  /** che cosa si aspetta il controllo (descrizione del server, se c'è) */
  expected: string | null;
  /** chi deve approvare il documento caricato (dalla decisione in corso, se nota) */
  approverName: string | null;
  /** chi lo deve produrre */
  who: string | null;
  evidence: ChainRow['evidence'];
  /** da quando servirà (documenti non ancora dovuti) */
  appliesFrom: string | null;
  dueDate: string | null;
}

const DOC_RANK: Record<DocState, number> = { missing: 0, old: 1, review: 2, later: 3, present: 4 };

function docState(r: ChainRow): DocState {
  const ev = r.evidence;
  if (!ev) return r.status === 'not_due' ? 'later' : 'missing';
  if (ev.status === 'rejected') return 'missing';
  if (ev.validity === 'expired' || ev.validity === 'expiring') return 'old';
  if (ev.status === 'submitted' || r.status === 'in_review') return 'review';
  return 'present';
}

/**
 * Documenti richiesti da un impiego: uno per controllo (più obblighi possono chiedere lo stesso documento).
 * Valgono solo gli obblighi applicabili: quelli da chiarire non chiedono ancora nulla.
 */
export function requiredDocs(chain: ComplianceChain | undefined, controls: SystemControl[] | undefined, systemOwner: string | null): RequiredDoc[] {
  if (!chain) return [];
  const byControl = new Map((controls ?? []).map((c) => [c.id, c]));
  const m = new Map<string, RequiredDoc>();
  for (const r of chain.rows) {
    if (r.applicability === 'undetermined') continue;
    const key = r.control?.id ?? `req:${r.requirement.code ?? r.requirement.reference}`;
    const kind = r.control ? byControl.get(r.control.id)?.evidenceKind ?? null : null;
    const label = evidenceKindLabel(kind);
    const state = docState(r);
    const cur = m.get(key);
    if (cur) {
      if (!cur.obligations.some((o) => o.title === r.requirement.title)) cur.obligations.push({ title: r.requirement.title, source: requirementSource(r.requirement) });
      if (DOC_RANK[state] < DOC_RANK[cur.state]) cur.state = state;
      continue;
    }
    m.set(key, {
      key,
      name: label ? label.charAt(0).toUpperCase() + label.slice(1) : r.control?.title ?? r.gap?.missing ?? r.requirement.title,
      family: (kind && DOC_FAMILY[kind]) || OTHER_FAMILY,
      state,
      kind,
      obligations: [{ title: r.requirement.title, source: requirementSource(r.requirement) }],
      control: r.control ? { id: r.control.id, title: r.control.title } : null,
      controlTitle: r.control?.title ?? null,
      expected: r.gap?.missing && r.gap.missing !== r.requirement.title ? r.gap.missing : null,
      approverName: r.decision?.status === 'in_review' ? r.decision.approverName ?? null : null,
      who: r.control?.ownerName ?? (r.control ? systemOwner : 'Compliance'),
      evidence: r.evidence,
      appliesFrom: r.status === 'not_due' ? r.appliesFrom ?? null : null,
      dueDate: r.gap?.dueDate ?? (r.control ? byControl.get(r.control.id)?.dueDate ?? null : null),
    });
  }
  return [...m.values()].sort((a, b) => DOC_RANK[a.state] - DOC_RANK[b.state] || a.name.localeCompare(b.name, locale()));
}

export function docCounts(docs: RequiredDoc[]) {
  return {
    missing: docs.filter((d) => d.state === 'missing').length,
    old: docs.filter((d) => d.state === 'old').length,
    review: docs.filter((d) => d.state === 'review').length,
    present: docs.filter((d) => d.state === 'present').length,
    later: docs.filter((d) => d.state === 'later').length,
  };
}

/* ---------- Attività pertinenti ---------- */

/** Categorie di attività che riguardano classificazione, obblighi, prove e documenti. */
export const RISK_TASK_CATEGORIES = new Set(['classification', 'fria_approval', 'risk_acceptance', 'profile_declaration', 'evidence', 'evidence_review', 'documents', 'dpia_screening']);
export const EVIDENCE_TASK_CATEGORIES = new Set(['evidence', 'evidence_review', 'documents']);
export const RISK_TASK_MODULES = new Set(['classification', 'evidence']);

/** Stesso nome di persona (le catene portano i nomi, non gli identificativi). */
export const samePerson = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLocaleLowerCase('it') === b.trim().toLocaleLowerCase('it');
