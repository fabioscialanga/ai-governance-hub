import { useState, type ReactNode } from 'react';
import { useComplianceChain } from '../../api/hooks';
import type { ChainRow } from '../../api/types';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { longDate, mediumDate, VALIDITY_LABEL } from '../../lib/format';
import { UploadEvidenceDialog } from './UploadEvidenceDialog';
import { useVocabulary } from '../../lib/useVocabulary';
import { requirementSource } from '../risk/riskModel';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const DECISION: Record<string, string> = {
  approved: t('Approvata'),
  in_review: t('In verifica'),
  rejected: t('Respinta'),
};

type CellKind = 'ok' | 'approved' | 'review' | 'missing' | 'blocked' | 'expired';

function ChainCell({ kind, children, connector = true }: { kind: CellKind; children: ReactNode; connector?: boolean }) {
  return (
    <div className={`chain-cell chain-cell--${kind}`}>
      {connector && <span aria-hidden="true" className="chain-cell__link" />}
      {children}
    </div>
  );
}

function evidenceSub(ev: NonNullable<ChainRow['evidence']>) {
  const parts: string[] = [];
  if (ev.date) parts.push(mediumDate(ev.date));
  if (ev.status === 'submitted') parts.push(t('caricato, da verificare'));
  else if (ev.status === 'rejected') parts.push(t('respinto'));
  else if (ev.validity) parts.push(VALIDITY_LABEL[ev.validity] ?? ev.validity);
  if (ev.validity === 'expiring' && ev.validUntil) parts.push(t('fino al {date}', { date: mediumDate(ev.validUntil) }));
  return parts.join(' · ');
}

function Row({ row, onUpload }: { row: ChainRow; onUpload: (row: ChainRow) => void }) {
  const broken = row.status === 'broken';
  const statusText = broken ? t('manca la prova') : row.status === 'in_review' ? t('prova in verifica') : t('in regola');
  const ev = row.evidence;
  const gap = row.gap ?? null;
  const evKind: CellKind = !ev ? 'missing' : ev.validity === 'expired' || ev.status === 'rejected' ? 'expired' : 'ok';
  const decisionKind: CellKind =
    row.decision?.status === 'approved' ? 'approved' : row.decision?.status === 'rejected' ? 'expired' : row.decision ? 'review' : 'blocked';

  return (
    <tr className={`chain-row chain-row--${row.status}`}>
      <th scope="row">
        <ChainCell kind="ok" connector={false}>
          <div className="chain-cell__title">{requirementSource(row.requirement).label}</div>
          <div className="chain-cell__sub">{row.requirement.title}</div>
          <span className="sr-only">: {statusText}</span>
          {broken && (
            <span className="chain-flag" aria-hidden="true">{t('Manca la prova')}</span>
          )}
        </ChainCell>
      </th>
      <td>
        {row.control ? (
          <ChainCell kind="ok">
            <div className="chain-cell__title">{row.control.title}</div>
            <div className="chain-cell__sub">{t('Responsabile: {name}', { name: row.control.ownerName ?? t('nessuno') })}</div>
          </ChainCell>
        ) : (
          <ChainCell kind="missing">
            <div className="chain-cell__title">{t('Manca: nessuna misura')}</div>
            <div className="chain-cell__sub">{t('L’obbligo non è ancora coperto')}</div>
          </ChainCell>
        )}
      </td>
      <td>
        {ev ? (
          <ChainCell kind={evKind}>
            <div className="chain-cell__title">{ev.title}</div>
            <div className="chain-cell__sub">{evidenceSub(ev)}</div>
            {ev.note && <div className="chain-cell__sub">{ev.note}</div>}
            {row.control && (
              <button
                type="button"
                className="link-btn small chain-cell__action"
                aria-label={t('Carica una nuova versione del documento per {title}', { title: row.control.title })}
                onClick={() => onUpload(row)}
              >
                {t('Carica nuova versione')}
              </button>
            )}
          </ChainCell>
        ) : (
          <ChainCell kind={row.control ? 'missing' : 'blocked'}>
            <div className="chain-cell__title">
              {t('Manca: {what}', { what: gap?.missing ?? (row.control ? t('documento non caricato') : t('serve prima una misura')) })}
            </div>
            <div className="chain-cell__sub">
              {gap ? gap.note ?? (gap.dueDate ? t('Scadenza {date}', { date: mediumDate(gap.dueDate) }) : '') : row.control ? t('Per «{title}»', { title: row.control.title }) : ''}
            </div>
            {gap?.note && gap.dueDate && <div className="chain-cell__sub">{t('Scadenza {date}', { date: mediumDate(gap.dueDate) })}</div>}
            {row.control && (
              <button
                type="button"
                className="btn btn--sm btn--outline-blue chain-cell__action"
                aria-label={t('Carica il documento per {title}', { title: row.control.title })}
                onClick={() => onUpload(row)}
              >
                {t('Carica il documento')}
              </button>
            )}
          </ChainCell>
        )}
      </td>
      <td>
        {row.decision && ev ? (
          <ChainCell kind={decisionKind}>
            <div className="chain-cell__title">{DECISION[row.decision.status] ?? row.decision.status}</div>
            <div className="chain-cell__sub">
              {[
                row.decision.approverName,
                row.decision.status === 'in_review'
                  ? row.decision.date
                    ? t('dal {date}', { date: mediumDate(row.decision.date).replace(/ \d{4}$/, '') })
                    : null
                  : mediumDate(row.decision.date),
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </ChainCell>
        ) : (
          <ChainCell kind="blocked">
            <div className="chain-cell__title">{t('Non ancora approvabile')}</div>
            <div className="chain-cell__sub">{ev ? t('Nessuna approvazione registrata') : t('Serve prima il documento')}</div>
          </ChainCell>
        )}
      </td>
    </tr>
  );
}

interface PanelProps {
  systemId: string;
  /** l'utente può rispondere alle domande sull'impiego (PATCH profile) */
  canAnswer: boolean;
  onAnswer: () => void;
}

/** Obbligo "da chiarire": presentato come domanda, non come errore. */
function OpenQuestion({ row, canAnswer, onAnswer }: { row: ChainRow; canAnswer: boolean; onAnswer: () => void }) {
  const voc = useVocabulary();
  const facts = row.unknownFacts ?? [];
  return (
    <li className="question-card">
      <div className="question-card__q">
        {facts.length > 0 ? facts.map((k) => voc.factText(k).question).join(' ') : t('Manca un’informazione sull’impiego.')}
      </div>
      <div className="small">
        {tx('Da questa risposta dipende se vale <b>{label}</b> — {title}.', { b: (c) => <strong>{c}</strong>, label: requirementSource(row.requirement).label, title: row.requirement.title })}
      </div>
      <div className="small muted">
        {t('A chi chiederlo: {who}', { who: [...new Set(facts.map((k) => voc.factText(k).askWho))].join(', ') || 'Compliance' })}
        {row.gap?.dueDate ? ` · ${t('da chiarire entro il {date}', { date: mediumDate(row.gap.dueDate) })}` : ''}
      </div>
      {canAnswer && (
        <button type="button" className="btn btn--sm btn--outline-blue" onClick={onAnswer}>
          {t('Rispondi')}<span className="sr-only"> {t('alla domanda su {label}', { label: requirementSource(row.requirement).label })}</span>
        </button>
      )}
    </li>
  );
}

export function ComplianceChainPanel({ systemId, canAnswer, onAnswer }: PanelProps) {
  const { data, isPending, isError, error, refetch } = useComplianceChain(systemId);
  const [uploadRow, setUploadRow] = useState<ChainRow | null>(null);

  if (isPending) return <Loading label={t('Caricamento di obblighi e prove…')} lines={6} />;
  if (isError) return <ErrorState error={error} onRetry={() => void refetch()} />;

  const { summary, rows, applicability } = data;
  const undetermined = rows.filter((r) => r.applicability === 'undetermined');
  const toFix = rows.filter((r) => r.status === 'broken' && r.applicability !== 'undetermined');
  const inReview = rows.filter((r) => r.status === 'in_review');
  const notDue = rows.filter((r) => r.status === 'not_due').sort((a, b) => String(a.appliesFrom).localeCompare(String(b.appliesFrom)));
  const ok = rows.filter((r) => r.status === 'complete');
  const inForce = summary.total - summary.notDue;

  const table = (list: ChainRow[], caption: string) => (
    <div className="scroll-x" tabIndex={0} role="region" aria-label={t('{caption}, tabella scorrevole in orizzontale', { caption })}>
      <table className="chain-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t('Cosa chiede la norma')}</th>
            <th scope="col">{t('Come lo garantiamo')}</th>
            <th scope="col">{t('La prova')}</th>
            <th scope="col">{t('Chi l’ha approvata')}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <Row key={r.requirement.id} row={r} onUpload={setUploadRow} />
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="chain">
      <div className="chain__head">
        <h2 className="card__title">{t('Obblighi e prove')}</h2>
        <span className="chain__summary">
          {t('{n} in vigore: {ok} in regola · {review} in verifica ·', { n: inForce, ok: summary.complete, review: summary.inReview })}{' '}
          <strong className={toFix.length > 0 ? 'chain__broken' : undefined}>{t('{n} da sistemare', { n: toFix.length })}</strong>
          {summary.undetermined > 0 && <> · {t('{n} da chiarire', { n: summary.undetermined })}</>}
          {summary.notDue > 0 && <> · {t('più {n} non ancora in vigore', { n: summary.notDue })}</>}
        </span>
      </div>
      <p className="section-intro">
        {t('Gli obblighi vengono dal catalogo delle norme, in base alla categoria AI Act, al nostro ruolo e alle risposte sull’impiego. Ognuno va rispettato con una misura, dimostrato con un documento e approvato da una persona diversa da chi l’ha preparato.')}
      </p>
      {applicability?.provisional && (
        <p className="small muted" style={{ margin: 0 }}>
          {t('Elenco provvisorio: la categoria AI Act non è ancora confermata, quindi gli obblighi potrebbero cambiare.')}
        </p>
      )}

      {rows.length === 0 ? (
        <EmptyState title={t('Nessun obbligo individuato per ora.')}>
          {t('Gli obblighi si calcolano quando l’impiego ha categoria AI Act e ruolo.')}
        </EmptyState>
      ) : (
        <>
          {toFix.length > 0 ? (
            <section aria-labelledby="fix-h" className="chain">
              <h3 id="fix-h" className="chain-group-title">{t('Da sistemare ({n})', { n: toFix.length })}</h3>
              {table(toFix, t('Obblighi senza prova'))}
            </section>
          ) : (
            <div className="notice" role="status">
              <strong>{t('Niente da sistemare:')}</strong> {t('per ogni obbligo in vigore c’è già un documento.')}
            </div>
          )}
          {undetermined.length > 0 && (
            <section aria-labelledby="und-h" className="chain">
              <h3 id="und-h" className="chain-group-title">{t('Da chiarire ({n})', { n: undetermined.length })}</h3>
              <p className="small muted" style={{ margin: 0 }}>
                {t('Non sappiamo ancora se questi obblighi valgono: dipende da informazioni sull’impiego che mancano. Basta rispondere.')}
              </p>
              <ul className="question-list">
                {undetermined.map((r) => (
                  <OpenQuestion key={r.requirement.id} row={r} canAnswer={canAnswer} onAnswer={onAnswer} />
                ))}
              </ul>
            </section>
          )}
          {inReview.length > 0 && (
            <section aria-labelledby="rev-h" className="chain">
              <h3 id="rev-h" className="chain-group-title">{t('In verifica ({n})', { n: inReview.length })}</h3>
              <p className="small muted" style={{ margin: 0 }}>{t('Il documento c’è: aspetta l’approvazione di una seconda persona.')}</p>
              {table(inReview, t('Obblighi con prova in verifica'))}
            </section>
          )}
          {notDue.length > 0 && (
            <section aria-labelledby="due-h" className="chain">
              <h3 id="due-h" className="chain-group-title">{t('Non ancora in vigore ({n})', { n: notDue.length })}</h3>
              <p className="small muted" style={{ margin: 0 }}>{t('Varranno più avanti: per ora non serve fare nulla, ma conviene saperlo.')}</p>
              <ul className="later-list">
                {notDue.map((r) => (
                  <li key={r.requirement.id}>
                    <strong>{r.requirement.reference}</strong> — {r.requirement.title}
                    {r.appliesFrom && <span className="muted"> · {t('vale dal {date}', { date: longDate(r.appliesFrom) })}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {ok.length > 0 && (
            <details className="collapsible">
              <summary>
                {tp('{count} obbligo in regola · mostra|{count} obblighi in regola · mostra', ok.length)}
              </summary>
              {table(ok, t('Obblighi in regola'))}
            </details>
          )}
        </>
      )}

      {applicability?.rulesVersion && (
        <p className="small muted" style={{ margin: 0 }}>
          {t('Obblighi calcolati con il catalogo {catalog} (regole v{rules})', { catalog: applicability.catalogVersion ?? '', rules: applicability.rulesVersion })}
          {applicability.confirmedByName ? t('; elenco confermato da {name}', { name: applicability.confirmedByName }) : ''}
          {applicability.confirmedAt ? t(' il {date}', { date: longDate(applicability.confirmedAt) }) : ''}.
        </p>
      )}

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