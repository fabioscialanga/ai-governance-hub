import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useComplianceChain, useMe, useTasks } from '../../api/hooks';
import type { ChainRow, TaskListItem } from '../../api/types';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { useVocabulary } from '../../lib/useVocabulary';
import { mediumDate } from '../../lib/format';
import { guideFor, UPLOAD_FORMATS, UPLOAD_MAX_MB } from '../risk/docGuide';
import { canUpload } from '../risk/RiskShared';
import { requirementSource, samePerson } from '../risk/riskModel';
import { dueText, missingKind, type MissingKind } from './NextStep';
import { UploadEvidenceDialog } from './UploadEvidenceDialog';
import { t } from '../../i18n';

const ORDER: Record<MissingKind, number> = { upload: 0, renew: 0, measure: 1, question: 2, review: 3, expiring: 4 };
const KIND_LABEL: Record<MissingKind, string> = {
  upload: t('Manca il documento'),
  renew: t('Documento da rifare'),
  measure: t('Manca la misura'),
  question: t('Manca una risposta'),
  review: t('Aspetta l’approvazione'),
  expiring: t('Scade presto'),
};

function title(r: ChainRow, k: MissingKind, question: string | null): string {
  const ev = r.evidence;
  switch (k) {
    case 'upload':
      return r.gap?.missing ? t('Manca: {what}', { what: r.gap.missing }) : t('Manca il documento per «{title}»', { title: r.control?.title });
    case 'renew':
      return ev?.status === 'rejected' ? t('Il documento «{title}» è stato respinto: va rifatto', { title: ev.title }) : t('Il documento «{title}» è scaduto: va aggiornato', { title: ev?.title });
    case 'measure':
      return t('Manca la misura che garantisce: {what}', { what: `${r.requirement.title.charAt(0).toLowerCase()}${r.requirement.title.slice(1)}` });
    case 'question':
      return question ?? t('Manca un’informazione sull’impiego');
    case 'review':
      return t('Il documento «{title}» aspetta l’approvazione', { title: ev?.title });
    case 'expiring':
      return t('Il documento «{title}» scade il {date}', { title: ev?.title, date: mediumDate(ev?.validUntil) });
  }
}

interface RowProps {
  r: ChainRow;
  /** altri obblighi che dipendono dalla stessa domanda (una riga sola per domanda) */
  also?: ChainRow[];
  k: MissingKind;
  me: { name: string | null; uploader: boolean };
  canAnswer: boolean;
  onAnswer: () => void;
  onUpload: (r: ChainRow) => void;
  reviewTask: TaskListItem | null;
  ownerName: string | null;
}

/** Una riga: che cosa manca, chi lo fa, il pulsante per farlo; «Perché conta» con legge ed esempio, ripiegato. */
function MissingRow({ r, also = [], k, me, canAnswer, onAnswer, onUpload, reviewTask, ownerName }: RowProps) {
  const voc = useVocabulary();
  const facts = r.unknownFacts ?? [];
  const q = facts.length ? facts.map((f) => voc.factText(f).question).join(' ') : null;
  const askWho = [...new Set(facts.map((f) => voc.factText(f).askWho))].join(', ') || 'Compliance';
  const who = r.control?.ownerName ?? null;
  const mine = (k === 'upload' || k === 'renew' || k === 'expiring') && me.uploader && samePerson(who, me.name);
  const src = requirementSource(r.requirement);
  const g = guideFor(null, r.control?.title ?? null, r.gap?.missing ?? null);
  const due = r.gap?.dueDate ? dueText(r.gap.dueDate) : '';
  const isYou = mine || (k === 'question' && canAnswer) || (k === 'review' && !!reviewTask);

  let line: string;
  let button: ReactNode = null;
  if (k === 'question') {
    line = canAnswer
      ? `${t('Rispondi tu')}${due}; ${also.length ? t('se non lo sai, chiedi a: {who}. Dalla risposta dipende se valgono {n} obblighi.', { who: askWho, n: also.length + 1 }) : t('se non lo sai, chiedi a: {who}. Dalla risposta dipende se vale un obbligo.', { who: askWho })}`
      : ownerName
        ? t('Risponde {name} (responsabile dell’impiego) o Compliance; chi lo sa di solito: {who}. Tu non devi fare nulla.', { name: ownerName, who: askWho })
        : t('Risponde il responsabile dell’impiego o Compliance; chi lo sa di solito: {who}. Tu non devi fare nulla.', { who: askWho });
    if (canAnswer)
      button = (
        <button type="button" className="btn btn--sm btn--primary" onClick={onAnswer}>
          {t('Rispondi')}<span className="sr-only"> {t('alla domanda su {label}', { label: src.label })}</span>
        </button>
      );
  } else if (k === 'measure') {
    line = t('Prima va decisa la misura (che cosa facciamo per rispettare l’obbligo): se ne occupa Compliance. Poi servirà il documento che la prova.');
  } else if (k === 'review') {
    line = reviewTask
      ? t('Controlla il documento e approvalo o respingilo.')
      : t('Il documento c’è: aspetta l’approvazione di Compliance o del CAIO, sempre una persona diversa da chi l’ha caricato. Non è tra le tue attività: non devi fare nulla.');
    if (reviewTask)
      button = (
        <Link className="btn btn--sm btn--primary" to={`/attivita/${reviewTask.id}`}>
          {t('Apri l’approvazione')}
        </Link>
      );
  } else if (mine) {
    line =
      k === 'upload'
        ? `${t('Preparalo e caricalo')}${due}${t(': poi lo approva una seconda persona.')}`
        : k === 'renew'
          ? `${t('Carica la versione aggiornata')}${due}${t(': poi la approva una seconda persona.')}`
          : t('Prepara per tempo la versione aggiornata.');
  } else {
    line = who
      ? `${k === 'upload' ? t('Lo prepara {name}', { name: who }) : t('Lo aggiorna {name}', { name: who })}${due}. ${t('Tu non devi fare nulla: quando lo caricherà, l’approvazione arriverà a chi la deve dare.')}`
      : t('Nessuno è indicato per prepararlo: lo assegna Compliance.');
  }
  if ((k === 'upload' || k === 'renew' || k === 'expiring') && r.control && me.uploader) {
    const label = k === 'upload' ? t('Carica il documento') : t('Carica la nuova versione');
    button = (
      <button
        type="button"
        className={mine ? 'btn btn--sm btn--primary' : 'link-btn small'}
        aria-label={t('{label} per {title}', { label, title: r.control.title })}
        onClick={() => onUpload(r)}
      >
        {mine ? label : k === 'upload' ? t('Hai tu il documento? Caricalo al posto suo') : t('Hai tu il documento? Carica la nuova versione al posto suo')}
      </button>
    );
  }

  return (
    <li className={`miss miss--${k}${isYou ? ' miss--you' : ''}`}>
      <div className="miss__head">
        <span className="miss__title">{title(r, k, q)}</span>
        <span className={`miss__tag miss__tag--${k}`}>{isYou ? t('Tocca a te') : KIND_LABEL[k]}</span>
      </div>
      <p className="miss__line">{line}</p>
      {button && <div className="miss__action">{button}</div>}
      <WhyItMatters
        why={
          k === 'question'
            ? (also.length ? t('Da questa risposta dipendono questi obblighi: {list}.', { list: [r, ...also].map((x) => `${x.requirement.title.charAt(0).toLowerCase()}${x.requirement.title.slice(1)}`).join('; ') }) : t('Da questa risposta dipende un obbligo: {list}.', { list: [r, ...also].map((x) => `${x.requirement.title.charAt(0).toLowerCase()}${x.requirement.title.slice(1)}`).join('; ') }))
            : t('Serve per rispettare un obbligo: {what}. Ogni obbligo va garantito con una misura, provato con un documento e approvato da una persona diversa da chi l’ha preparato.', { what: `${r.requirement.title.charAt(0).toLowerCase()}${r.requirement.title.slice(1)}` })
        }
        example={k === 'question' || k === 'measure' ? undefined : g.contents.slice(0, 3).join('; ') + '.'}
        law={
          also.length
            ? [r, ...also].map((x) => requirementSource(x.requirement)).filter((x) => x.kind !== 'platform').map((x) => x.label).join(', ') || undefined
            : src.kind === 'law' ? src.label : src.kind === 'internal' ? t('{label} (regola della vostra organizzazione)', { label: src.label }) : undefined
        }
        checkWithLawyer={[r, ...also].some((x) => requirementSource(x.requirement).kind === 'law')}
        label={k === 'question' || k === 'measure' ? t('Perché conta') : t('Perché conta e che cosa deve contenere')}
      >
        {k !== 'question' && k !== 'measure' && (
          <p className="why__law">
            {t('Formato: {formats}, al massimo {mb} MB.', { formats: UPLOAD_FORMATS, mb: UPLOAD_MAX_MB })}
          </p>
        )}
      </WhyItMatters>
    </li>
  );
}

interface Props {
  systemId: string;
  ownerName: string | null;
  canAnswer: boolean;
  onAnswer: () => void;
  onShowFull: () => void;
}

export interface MissingItem {
  r: ChainRow;
  k: MissingKind;
  /** altri obblighi decisi dalla stessa domanda */
  also: ChainRow[];
}

/** Una riga sola per domanda: la stessa risposta può decidere più obblighi. */
function groupMissing(list: { r: ChainRow; k: MissingKind }[]): MissingItem[] {
  const out: MissingItem[] = [];
  const byQuestion = new Map<string, MissingItem>();
  for (const x of list) {
    const qk = x.k === 'question' ? (x.r.unknownFacts ?? []).slice().sort().join('|') : '';
    const seen = qk ? byQuestion.get(qk) : undefined;
    if (seen) seen.also.push(x.r);
    else {
      const g: MissingItem = { ...x, also: [] };
      out.push(g);
      if (qk) byQuestion.set(qk, g);
    }
  }
  return out;
}

/** Le cose da fare sull'impiego (righe raggruppate), nell'ordine in cui conviene farle. */
export function missingItems(rows: ChainRow[]): MissingItem[] {
  return groupMissing(missingRows(rows));
}

/** Righe degli obblighi che chiedono qualcosa, nell'ordine in cui conviene farle. */
export function missingRows(rows: ChainRow[]): { r: ChainRow; k: MissingKind }[] {
  return rows
    .map((r) => ({ r, k: missingKind(r) }))
    .filter((x): x is { r: ChainRow; k: MissingKind } => x.k !== null)
    .sort((a, b) => ORDER[a.k] - ORDER[b.k]);
}

/**
 * «Che cosa manca e come sistemarlo»: la griglia obbligo → misura → prova → approvazione letta per chi non è esperto.
 * Una riga per cosa da fare, con chi la fa e il pulsante per farla; la griglia completa resta in «Prove e documenti».
 */
export function MissingList({ systemId, ownerName, canAnswer, onAnswer, onShowFull }: Props) {
  const chain = useComplianceChain(systemId);
  const me = useMe();
  const tasks = useTasks('todo');
  const [uploadRow, setUploadRow] = useState<ChainRow | null>(null);
  if (chain.isPending) return <Loading label={t('Caricamento di che cosa manca…')} lines={4} />;
  if (chain.isError) return <ErrorState error={chain.error} onRetry={() => void chain.refetch()} />;
  const items = missingRows(chain.data.rows);
  const meInfo = { name: me.data?.name ?? null, uploader: canUpload(me.data?.role) };
  const mineFirst = [...items].sort((a, b) => {
    const you = (x: typeof a) => Number((x.k === 'question' && canAnswer) || ((x.k === 'upload' || x.k === 'renew') && meInfo.uploader && samePerson(x.r.control?.ownerName, meInfo.name)));
    return you(b) - you(a);
  });
  const grouped = groupMissing(mineFirst);
  const reviewTaskFor = (r: ChainRow) =>
    r.evidence
      ? (tasks.data ?? []).find((x) => x.kind === 'review' && x.systemId === systemId && x.title.includes(r.evidence!.title)) ?? null
      : null;

  return (
    <div className="chain">
      <h2 className="card__title">{t('Che cosa manca e come sistemarlo')}</h2>
      <p className="small muted" style={{ margin: 0 }}>
        {t('Prima le cose che toccano a te. Ogni riga dice chi la fa e, se tocca a te, il pulsante per farla.')}
      </p>
      {chain.data.applicability?.provisional && (
        <p className="small muted" style={{ margin: 0 }}>
          {t('L’elenco può ancora cambiare: la categoria AI Act di questo impiego non è ancora confermata.')}
        </p>
      )}
      {items.length === 0 ? (
        <EmptyState title={t('Non manca niente.')}>
          {t('Per ogni obbligo in vigore c’è un documento approvato e non ci sono domande aperte. L’elenco completo è in «Prove e documenti».')}
        </EmptyState>
      ) : (
        <ul className="miss-list" aria-label={t('Che cosa manca')}>
          {grouped.map(({ r, k, also }) => (
            <MissingRow
              key={r.requirement.id}
              r={r}
              also={also}
              k={k}
              me={meInfo}
              canAnswer={canAnswer}
              onAnswer={onAnswer}
              onUpload={setUploadRow}
              reviewTask={k === 'review' ? reviewTaskFor(r) : null}
              ownerName={ownerName}
            />
          ))}
        </ul>
      )}
      <p className="small" style={{ margin: 0 }}>
        {t('Ti serve il quadro completo obbligo per obbligo (misura, documento, approvazione)?')}{' '}
        <button type="button" className="link-btn" onClick={onShowFull}>
          {t('Apri la vista completa')}
        </button>
      </p>
      {uploadRow?.control && (
        <UploadEvidenceDialog
          systemId={systemId}
          control={uploadRow.control}
          requirement={`${uploadRow.requirement.reference} · ${uploadRow.requirement.title}`}
          onClose={() => setUploadRow(null)}
        />
      )}
    </div>
  );
}
