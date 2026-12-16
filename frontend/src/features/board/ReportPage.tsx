import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useBoardReport, useReviewReport, type BoardReport, type DecisionRequest } from '../../api/board';
import type { WorkflowStep } from '../../api/types';
import { NextStepHeader } from '../../components/NextStepHeader';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import { mediumDate } from '../../lib/format';
import { HistoryBox } from '../assurance/AssuranceShared';
import { ApproveDialog, DecideDialog, DeferDialog, ReturnDialog } from './BoardDialogs';
import { boardError, toneOf } from './boardText';
import { Composer } from './Composer';
import { ReportDocument } from './ReportDocument';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

function ReportError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
    return (
      <div role="alert" className="state state--error">
        <div className="state__title">{error.status === 404 ? t('Non trovato.') : t('Non disponibile per il tuo ruolo.')}</div>
        <div>{error.status === 404 ? t('La relazione non c’è o non è visibile per te (il vertice la vede solo dopo l’invio).') : t('Le relazioni al vertice le leggono il CAIO, Compliance, l’auditor e il vertice.')}</div>
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

/** Revisione: chi non ha preparato legge l'anteprima e la invia al board, o la rimanda con le osservazioni. */
function ReviewBar({ r }: { r: BoardReport }) {
  const review = useReviewReport(r.id);
  const [returning, setReturning] = useState(false);
  return (
    <section className="card ovs-section brd-review no-print" aria-labelledby="brd-review-h">
      <h2 id="brd-review-h" className="card__title">{t('La tua revisione')}</h2>
      <p className="brd-tight">
        {t('Leggi la relazione qui sotto come la leggerà il vertice. Se va bene, la invii: diventa la versione 1, con la data e un’impronta, e non cambia più.')}{' '}
        {t('Se qualcosa non va, lo rimandi a {name} con le osservazioni.', { name: r.preparedByName ?? t('chi l’ha preparato') })}
      </p>
      {review.error && <div className="notice notice--warn" role="alert">{boardError(review.error)}</div>}
      <div className="brd-step-actions">
        <button type="button" className="btn btn--primary btn--cta" disabled={review.isPending} onClick={() => review.mutate({ decision: 'issue' })}>
          {review.isPending ? t('Invio…') : r.approverName ? t('Invia al vertice ({name})', { name: r.approverName }) : t('Invia al vertice')}
        </button>
        <button type="button" className="btn" onClick={() => setReturning(true)} disabled={review.isPending}>{t('Rimanda a {name}', { name: r.preparedByName ?? t('chi prepara') })}</button>
      </div>
      {returning && <ReturnDialog r={r} onClose={() => setReturning(false)} />}
    </section>
  );
}

/** Pagina di un report (§7.3–7.4): chi prepara compone, chi rivede invia, il board legge, decide e approva. */
export function ReportPage() {
  const { reportId } = useParams();
  const q = useBoardReport(reportId);
  const [choice, setChoice] = useState<{ q: DecisionRequest; key: string } | null>(null);
  const [deferring, setDeferring] = useState<DecisionRequest | null>(null);
  const [approving, setApproving] = useState(false);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento della relazione…')} />;
  if (q.isError)
    return (
      <div className="inc-page">
        <StatusHeader
          crumbs={<nav aria-label={t('Percorso')} className="small muted"><Link to="/board">{t('Relazione al vertice')}</Link></nav>}
          title={t('Relazione al vertice')}
          status={q.error instanceof ApiError && q.error.status === 404 ? t('Questa relazione non esiste o non è tra quelle che puoi vedere.') : q.error instanceof ApiError && q.error.status === 403 ? t('Questa relazione non è tra quelle che il tuo ruolo legge.') : t('Non riesco a leggere la relazione.')}
          actor={{ who: 'none', label: t('Niente da fare qui'), meanwhile: <>{tx('torna all’elenco delle <board>relazioni al vertice</board> o a <tasks>Le mie attività</tasks>.', { board: (c) => <Link to="/board">{c}</Link>, tasks: (c) => <Link to="/attivita">{c}</Link> })}</> }}
        />
        <ReportError error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const r = q.data;
  const P = r.permissions;
  const ns = r.nextStep;
  const composing = P.canEdit;
  const pa = ns.primaryAction;
  // l'azione principale si fa in questa pagina: approvare apre il dialogo, le altre portano qui sotto
  const action = P.canApprove && pa?.kind === 'approve'
    ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setApproving(true)}>{pa.label}</button>
    : undefined;
  const detail = composing
    ? t('Si fa qui sotto, un passo alla volta.')
    : P.canReview
      ? t('Si fa qui sotto: leggi e scegli.')
      : P.canDecide && r.requests.some((x) => x.status === 'open')
        ? t('Per ogni richiesta scegli un’alternativa o rinvia con un motivo; poi approvi la relazione.')
        : null;
  // R.13: il server dice che cosa succede dopo il passo (es. «Inviandola, la versione si fissa con la sua impronta…»)
  const detailText = [detail, ns.whatHappensNext].filter(Boolean).join(' ') || null;

  return (
    <div className="inc-page brd-page">
      <div className="no-print">
        <NextStepHeader
          crumbs={<nav aria-label={t('Percorso')} className="small muted"><Link to="/board">{t('Relazione al vertice')}</Link> / <span aria-current="page">{t('Seduta del {date}', { date: mediumDate(r.meetingDate) })}</span></nav>}
          badge={{ text: r.statusLabel, tone: r.status === 'approved' ? 'calm' : r.status === 'issued' ? 'warn' : 'specific' }}
          title={r.title}
          heading={ns.heading}
          sentence={ns.sentence}
          tone={toneOf(ns)}
          detail={detailText}
          dueAt={ns.dueDate ? `${ns.dueDate}T23:59:00` : null}
          action={action}
          facts={[t('Prepara {preparer} · rivede {reviewer} · decide {approver}', { preparer: r.preparedByName ?? '—', reviewer: r.reviewerName ?? '—', approver: r.approverName ?? '—' }), r.version ? t('Versione {n}', { n: r.version.number }) : null]}
        />
      </div>

      {r.returned && composing && (
        <div className="notice notice--warn no-print" role="status">
          {t('Rimandato da {name} il {date}:', { name: r.returned.byName ?? t('chi rivede'), date: mediumDate(r.returned.at) })} «{r.returned.note}»
        </div>
      )}

      <section className="card ovs-section no-print" aria-label={t('Percorso della relazione')}>
        <Stepper steps={r.workflow.steps as WorkflowStep[]} label={t('Percorso della relazione')} currentStep={r.status === 'approved' ? null : r.workflow.currentStep} currentText={composing || P.canReview || P.canDecide ? t('Il tuo passo') : t('In corso')} />
      </section>

      {composing ? (
        <Composer r={r} />
      ) : (
        <>
          {P.canReview && <ReviewBar r={r} />}
          {P.canPrint && (
            <div className="brd-print-actions no-print">
              <button type="button" className="btn btn--outline-blue btn--sm" onClick={() => window.print()}>{t('Stampa')}</button>
              <span className="small muted">{t('Una pagina di sintesi, poi il dettaglio per sezione.')}</span>
            </div>
          )}
          <ReportDocument
            r={r}
            preview={r.status === 'in_review'}
            decide={P.canDecide ? { onChoose: (x, key) => setChoice({ q: x, key }), onDefer: (x) => setDeferring(x) } : null}
          />
        </>
      )}

      <div className="no-print">
        <HistoryBox history={r.history} />
      </div>

      {choice && <DecideDialog r={r} q={choice.q} alternativeKey={choice.key} onClose={() => setChoice(null)} />}
      {deferring && <DeferDialog q={deferring} onClose={() => setDeferring(null)} />}
      {approving && <ApproveDialog r={r} onClose={() => setApproving(false)} />}
    </div>
  );
}
