import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useAcceptInvitation, useCancelEngagement, useDeclineInvitation, useEngagement, type Criterion, type Engagement } from '../../api/assurance';
import type { WorkflowStep } from '../../api/types';
import { Modal } from '../../components/Modal';
import { nextActor, saysNothingToDo } from '../../components/nextActor';
import { ErrorState, Loading } from '../../components/States';
import { StatusHeader } from '../../components/StatusHeader';
import { Stepper } from '../../components/Stepper';
import { WhyItMatters } from '../../components/WhyItMatters';
import { longDate, mediumDate, onDate } from '../../lib/format';
import { ActionLink, FindingList, HistoryBox, Section } from './AssuranceShared';
import { auditError, toneOf } from './assuranceText';
import {
  AssessmentDialog, CompleteStep, CriteriaEditor, DeclarationForm, DeclarationList, DraftFindings, FindingDialog, IndependencePending, IndependenceSources, OutcomeDialog, ReportForm,
  RequestEvidenceForm, SampleForm, ScopeLimitations, TeamBox, UploadBox,
} from './EngagementSteps';

import { getLang, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
const STEP_INTRO: Record<string, string> = {
  independence: t('Chi verifica non deve aver costruito, gestito o approvato l’impiego negli ultimi 24 mesi. La piattaforma lo controlla sul registro; ognuno conferma per sé.'),
  criteria: t('Rispetto a che cosa si verifica, detto prima: i criteri si comunicano al responsabile e poi non cambiano. Poi il campione dei casi.'),
  fieldwork: t('Raccogli le prove ed esamina il campione: ogni criterio ha un esito, con la prova.'),
  reporting: t('Ogni criterio non soddisfatto diventa un rilievo, con il fatto, la prova e il grado. Poi il rapporto.'),
  follow_up: t('Il rapporto è emesso: ogni rilievo aspetta una decisione espressa di chi ne è responsabile.'),
};

function EngagementError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
    return (
      <div role="alert" className="state state--error">
        <div className="state__title">{error.status === 404 ? t('Non trovata.') : t('Non disponibile per il tuo ruolo.')}</div>
        <div>{error.status === 404 ? t('Questa verifica non esiste o non è tra quelle che puoi vedere.') : t('Il dettaglio delle verifiche non è disponibile per il tuo ruolo: trovi il quadro in «Verifiche indipendenti».')}</div>
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

function CriteriaView({ e, onOutcome }: { e: Engagement; onOutcome: ((c: Criterion) => void) | null }) {
  return (
    <ol className="aud-crit-list">
      {e.criteria.map((c) => (
        <li key={c.key} className="aud-crit">
          <div className="aud-crit__head">
            <strong>{c.key}</strong>
            {c.mandatory && <span className="badge badge--brand">{t('obbligatorio')}</span>}
            {c.legal && <span className="badge">{t('obbligo di legge')}</span>}
            {c.outcome && <span className={`aud-outcome aud-outcome--${c.outcome.outcome}`}>{c.outcome.outcomeLabel ?? c.outcome.outcome}</span>}
            {onOutcome && <button type="button" className="link-btn" onClick={() => onOutcome(c)}>{c.outcome ? t('Cambia l’esito') : t('Registra l’esito')}</button>}
          </div>
          <p className="aud-tight">{c.description}</p>
          {c.outcome ? (
            <p className="small muted aud-tight">
              {c.outcome.note ? `${c.outcome.note} · ` : ''}{t('Prove:')} {c.outcome.evidence.length ? c.outcome.evidence.map((d) => d.title).join(', ') : t('nessuna')}
            </p>
          ) : (
            <p className="small muted aud-tight">{t('Prova attesa:')} {c.expectedEvidence}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

function Documents({ e }: { e: Engagement }) {
  return (
    <>
      {e.documents.length === 0 ? <p className="muted">{t('Nessun documento ancora.')}</p> : (
        <ul className="plain-list">
          {e.documents.map((d) => (
            <li key={d.id}>{d.title}<span className="small muted"> · {d.filename}{d.uploadedByName ? ` · ${d.uploadedByName}` : ''}{d.uploadedAt ? ` · ${mediumDate(d.uploadedAt)}` : ''}</span></li>
          ))}
        </ul>
      )}
      {e.requests.length > 0 && (
        <>
          <h3 className="ovs-sub">{t('Prove chieste')}</h3>
          <ul className="plain-list">
            {e.requests.map((r) => (
              <li key={r.id}>{t('«{title}» a {name}', { title: r.title, name: r.assigneeName })}{r.dueDate ? t(', entro il {date}', { date: mediumDate(r.dueDate) }) : ''} · <span className={r.status === 'open' ? 'aud-warn-text' : r.status === 'cancelled' ? 'muted' : 'aud-ok'}>{r.status === 'open' ? t('in attesa') : r.status === 'cancelled' ? t('annullata con la verifica') : t('arrivate')}</span></li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/**
 * Annullamento (audit-0.5.0, T-193): una decisione motivata di chi non è parte verificata, con conferma.
 * Diciamo prima che cosa succede: niente si cancella, la verifica non conta per la copertura.
 */
function CancelDialog({ e, onClose }: { e: Engagement; onClose: () => void }) {
  const sn = useShortNameOf();
  const cancel = useCancelEngagement(e.id);
  const id = useId();
  const [why, setWhy] = useState('');
  const [sure, setSure] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (why.trim().length < 20) return setErr(t('Scrivi perché la verifica non serve più, in almeno 20 caratteri: la motivazione resta nella storia.'));
    if (!sure) return setErr(t('Conferma di aver capito che l’annullamento non si torna indietro.'));
    setErr(null);
    cancel.mutate(why.trim(), { onSuccess: onClose });
  }
  return (
    <Modal title={t('Annulla la verifica su {name}', { name: sn(e.systemId, e.systemName, e.systemShortName) || t('questo impiego') })} onClose={onClose} busy={cancel.isPending}
      description={t('Annullare è una decisione: resta nella storia con il tuo nome e la motivazione, e non si torna indietro.')}>
      <form onSubmit={submit} noValidate className="report-form">
        <div className="notice notice--warn" role="note">
          <strong>{t('Che cosa succede.')}</strong> {t('Le attività e le richieste di prove ancora aperte si chiudono; la verifica non conta per la copertura dell’anno')}
          {e.planId ? t(' e la riga del piano torna libera') : ''}{e.originRef ? t('; la verifica anticipata chiesta dalla sorveglianza umana torna da avviare') : ''}{t('. Quello che è stato fatto finora resta leggibile.')}
          {e.status === 'suspended' ? t(' Se invece arriva un auditor indipendente, la verifica sospesa riprende da sola: annullala solo se non serve più.') : ''}
        </div>
        <div className="field">
          <label htmlFor={id} className="field__label">{t('Perché la annulli')}</label>
          <textarea id={id} className="input" rows={3} value={why} onChange={(ev) => setWhy(ev.target.value)} aria-invalid={err && why.trim().length < 20 ? 'true' : 'false'} />
          <span className="field__hint small muted">{t('Almeno 20 caratteri. Per esempio: l’impiego è stato dismesso, oppure la verifica è assorbita da un’altra.')}</span>
        </div>
        <label className="check">
          <input type="checkbox" checked={sure} onChange={(ev) => setSure(ev.target.checked)} /> {t('Ho capito: l’annullamento non si torna indietro.')}
        </label>
        {(err || cancel.error) ? <div className="notice notice--warn" role="alert">{err ?? auditError(cancel.error)}</div> : null}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={cancel.isPending}>{t('Non annullare')}</button>
          <button type="submit" className="btn btn--primary" disabled={cancel.isPending}>{cancel.isPending ? t('Annullamento…') : t('Annulla la verifica')}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Verifica sospesa (audit-0.5.0): che cosa succede e chi può sbloccarla, in parole. */
function SuspendedBox({ e, onCancel }: { e: Engagement; onCancel: (() => void) | null }) {
  const s = e.suspension;
  const names = s?.cancellers.map((c) => c.name).join(t(' o ')) ?? '';
  return (
    <Section id="aud-susp-h" title={t('Sospesa: manca chi la conduce')}>
      <p style={{ marginTop: 0 }}>
        {s?.reason ?? t('Chi conduceva non può più farlo')}{s?.at ? ` (${t('dal {date}', { date: mediumDate(s.at) })})` : ''}{t('. Non c’è un altro auditor indipendente a cui passarla.')}
      </p>
      <ul className="plain-list small">
        <li><strong>{t('Che cosa succede:')}</strong> {t('niente si perde. La verifica è ferma')} {s?.fromLabel ? t('al passo «{step}»', { step: s.fromLabel }) : t('al passo in cui era')} {t('e riprende da lì da sola appena c’è un auditor indipendente')}{s?.need ? ` (${s.need})` : ''}.</li>
        <li><strong>{t('Chi può sbloccarla:')}</strong> {t('l’amministratore, riattivando chi conduceva o abilitando un altro auditor senza legami con l’impiego.')}{names ? ` ${t('Se la verifica non serve più, la può annullare {names}, con una motivazione.', { names })}` : t(' Oggi nessuno può annullarla: resta sospesa finché non arriva un auditor.')}</li>
      </ul>
      {onCancel && <button type="button" className="btn btn--sm" onClick={onCancel}>{t('Annulla la verifica')}</button>}
    </Section>
  );
}

/**
 * audit-0.6.0 (T-198): l'invito nella squadra, come lo vede l'invitato. Chi l'ha invitato e quando, che cosa comporta,
 * fino a quando si può rifiutare; due pulsanti. Accettando si apre la verifica intera; rifiutando si esce dalla squadra.
 */
function InvitationBox({ e }: { e: Engagement }) {
  const sn = useShortNameOf();
  const accept = useAcceptInvitation(e.id);
  const decline = useDeclineInvitation(e.id);
  const navigate = useNavigate();
  const noteId = useId();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const inv = e.invitation;
  const P = e.permissions;
  return (
    <section className="card ovs-section" aria-labelledby="aud-inv-h">
      <h2 id="aud-inv-h" className="card__title">{t('Il tuo invito nella squadra')}</h2>
      <ul className="plain-list">
        <li>
          <strong>{t('Chi ti ha invitato:')}</strong> {inv?.addedByName ?? e.leadAuditorName ?? t('chi conduce la verifica')}
          {inv?.addedAt ? `, ${onDate(inv.addedAt)}` : ''}.
        </li>
        <li>
          <strong>{t('Che cosa comporta:')}</strong> {t('aiuti {lead} a verificare {system}. Finché la verifica è aperta non puoi ricevere incarichi su questo impiego (responsabile, revisore, verificatore di un’azione): chi verifica non lavora su ciò che verifica.', { lead: e.leadAuditorName ?? t('chi conduce'), system: sn(e.systemId, e.systemName, e.systemShortName) || t('questo impiego') })}
        </li>
        <li>
          <strong>{t('Che cosa succede dopo:')}</strong> {t('se accetti vedi la verifica intera e dichiari la tua indipendenza; se rifiuti esci dalla squadra, avvisiamo {lead} e la verifica non compare più tra le tue.', { lead: e.leadAuditorName ?? t('chi conduce') })}
          {inv?.declineUntil ? ` ${t('Puoi rifiutare fino {date}, quando parte il lavoro sul campo.', { date: getLang() === 'en' ? mediumDate(inv.declineUntil) : onDate(inv.declineUntil) })}` : ''}
        </li>
      </ul>
      {(accept.error || decline.error) && <div className="notice notice--warn" role="alert">{auditError(accept.error ?? decline.error)}</div>}
      {!declining ? (
        <div className="ovs-step__actions">
          {P.canAcceptInvitation && (
            <button type="button" className="btn btn--primary" disabled={accept.isPending} onClick={() => accept.mutate()}>
              {accept.isPending ? t('Un momento…') : t('Accetta l’invito')}
            </button>
          )}
          {P.canDeclineInvitation ? (
            <button type="button" className="btn" onClick={() => setDeclining(true)}>{t('Rifiuta')}</button>
          ) : (
            P.canAcceptInvitation && <span className="small muted">{t('Il lavoro sul campo è partito: l’invito non si rifiuta più. Se non puoi farne parte, chiedi al CAIO di toglierti dalla squadra.')}</span>
          )}
        </div>
      ) : (
        <form
          className="report-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            decline.mutate(note, { onSuccess: () => navigate('/verifiche', { replace: true, state: { notice: t('Hai rifiutato l’invito: non fai parte della squadra. Abbiamo avvisato chi conduce la verifica.') } }) });
          }}
        >
          <div className="field">
            <label htmlFor={noteId} className="field__label">{t('Perché rifiuti (facoltativo)')}</label>
            <textarea id={noteId} className="input" rows={2} maxLength={1000} value={note} onChange={(ev) => setNote(ev.target.value)} />
            <span className="field__hint small muted">{t('Lo legge chi conduce la verifica, per trovare un’altra persona.')}</span>
          </div>
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={() => setDeclining(false)} disabled={decline.isPending}>{t('Torna indietro')}</button>
            <button type="submit" className="btn btn--primary" disabled={decline.isPending}>{decline.isPending ? t('Un momento…') : t('Rifiuta l’invito')}</button>
          </div>
        </form>
      )}
    </section>
  );
}

/**
 * Vista minima (audit-0.6.0): per chi è solo invitato, chi ha soltanto un'attività sulla verifica, il vertice chiamato a
 * decidere. Non deve sembrare una pagina rotta: diciamo che cosa vedi, perché, e che cosa devi fare.
 */
function MinimalEngagement({ e, meId }: { e: Engagement; meId: string | null }) {
  const sn = useShortNameOf();
  const [assessFor, setAssessFor] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const inv = e.invitation?.acceptance === 'pending' || e.permissions.canAcceptInvitation;
  const myRequest = e.requests.find((r) => r.status === 'open' && (r.assigneeId === meId || !r.assigneeId));
  const toAssess = e.declarationsToAssess[0] ?? null;
  const task = e.myTasks[0] ?? null;
  const ns = e.nextStep;
  const actor = inv
    ? { who: 'you' as const, does: t('rispondere all’invito di {name}: accetta o rifiuta', { name: e.invitation?.addedByName ?? t('chi conduce') }) }
    : myRequest
      ? { who: 'you' as const, does: `${t('caricare le prove chieste («{title}»)', { title: myRequest.title })}${myRequest.dueDate ? ` ${onDate(myRequest.dueDate)}` : ''}` }
      : toAssess
        ? { who: 'you' as const, does: t('valutare i legami dichiarati da {name}', { name: toAssess.userName ?? t('una persona della squadra') }) }
        : e.suspension && e.permissions.canCancel
          ? { who: 'you' as const, does: t('decidere se la verifica sospesa serve ancora') }
          : task
            ? { who: 'you' as const, does: task.title.charAt(0).toLowerCase() + task.title.slice(1) }
            : { who: 'none' as const, label: t('Niente da fare per te adesso'), meanwhile: t('Ti avvisiamo se ti serve fare qualcosa su questa verifica.') };
  const action = inv ? (
    <a className="btn btn--primary btn--cta" href="#aud-inv-h">{t('Rispondi all’invito')}</a>
  ) : toAssess ? (
    <button type="button" className="btn btn--primary btn--cta" onClick={() => setAssessFor(toAssess.userId)}>{t('Valuta i legami')}</button>
  ) : e.suspension && e.permissions.canCancel ? (
    <button type="button" className="btn btn--cta" onClick={() => setCancelling(true)}>{t('Annulla la verifica')}</button>
  ) : !myRequest && task ? (
    <Link className="btn btn--primary btn--cta" to={`/attivita/${task.id}`}>{t('Apri l’attività')}</Link>
  ) : undefined;
  return (
    <div className="inc-page aud-page">
      <StatusHeader
        crumbs={<><Link to="/verifiche">{t('Verifiche indipendenti')}</Link> / <span aria-current="page">{(sn(e.systemId, e.systemName, e.systemShortName) || t('Verifica'))}</span></>}
        title={t('Verifica di {name}', { name: sn(e.systemId, e.systemName, e.systemShortName) || t('un impiego') })}
        status={e.sentence ?? ns?.sentence ?? t('La conduce {name}.', { name: e.leadAuditorName ?? t('un auditor') })}
        actor={actor}
        action={action}
      >
        <p className="small muted" style={{ margin: 0 }}>
          {inv ? t('Finché non accetti vedi solo l’essenziale: chi conduce, le date e che cosa ti chiediamo.') : t('Vedi solo ciò che serve per la tua parte: criteri, prove e rilievi restano a chi fa la verifica.')}
        </p>
      </StatusHeader>
      <WhyItMatters
        label={t('Perché vedo solo questo')}
        why={t('Una verifica indipendente funziona se chi controlla lavora senza pressioni e se chi è controllato non vede in anticipo le prove degli altri. Per questo ognuno vede solo ciò che gli serve: chi è invitato, prima di accettare; chi deve consegnare delle prove, la propria richiesta; il vertice, la decisione che gli è chiesta.')}
        example={t('Se ti chiedono il registro delle decisioni di un mese, vedi quella richiesta e puoi caricare il file; il resto del lavoro dell’auditor non lo vedi.')}
      />
      {inv && <InvitationBox e={e} />}
      {myRequest && (
        <Section id="aud-req-h" title={t('Carica le prove chieste')} hint={`«${myRequest.title}»${myRequest.dueDate ? t(', entro il {date}', { date: longDate(myRequest.dueDate) }) : ''}. ${t('{who} le userà per la verifica: quando le carichi, la richiesta si chiude e ti avvisiamo se serve altro.', { who: e.leadAuditorName ?? t('Chi verifica') })}`}>
          <UploadBox e={e} requestId={myRequest.id} />
        </Section>
      )}
      {toAssess && (
        <Section id="aud-assess-h" title={t('Legami da valutare')} hint={t('Ammetti la persona con una motivazione e delle salvaguardie, oppure escludila: finché non decidi la verifica non va avanti.')}>
          <ul className="plain-list">
            {e.declarationsToAssess.map((d) => (
              <li key={d.userId}>
                <strong>{d.userName}</strong>{d.declaredAt ? ` (${t('dichiarato {date}', { date: onDate(d.declaredAt) })})` : ''}: {d.otherLinks ? `«${d.otherLinks}»` : t('legami dichiarati')}{' '}
                <button type="button" className="link-btn" onClick={() => setAssessFor(d.userId)}>{t('Valuta')}</button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {e.suspension && <SuspendedBox e={e} onCancel={e.permissions.canCancel ? () => setCancelling(true) : null} />}
      {e.myTasks.length > 0 && !inv && (
        <Section id="aud-mytasks-h" title={t('Le tue attività su questa verifica')}>
          <ul className="plain-list">
            {e.myTasks.map((task) => (
              <li key={task.id}>
                {task.title}{task.dueDate ? ` · ${onDate(task.dueDate)}` : ''} <Link to={`/attivita/${task.id}`}>{t('Apri')}</Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <details className="collapsible">
        <summary>{t('Che cosa sappiamo di questa verifica')}</summary>
        <ul className="plain-list small">
          <li>{t('Conduce:')} {e.leadAuditorName ?? '—'}</li>
          {e.windowFrom && <li>{t('Lavoro sul campo: dal {from} al {to}', { from: mediumDate(e.windowFrom), to: mediumDate(e.windowTo) })}</li>}
          {e.stepLabel && <li>{t('A che punto è:')} {e.stepLabel}</li>}
        </ul>
      </details>
      {cancelling && <CancelDialog e={e} onClose={() => setCancelling(false)} />}
      {assessFor && <AssessmentDialog e={e} userId={assessFor} mode="assess" onClose={() => setAssessFor(null)} />}
    </div>
  );
}

/** Pagina di una verifica (§7.3): prossimo passo, passo in corso, criteri, rilievi, rapporto, storia. */
export function EngagementPage() {
  const sn = useShortNameOf();
  const { engagementId } = useParams();
  const q = useEngagement(engagementId);
  const me = useMe();
  const [outcomeFor, setOutcomeFor] = useState<Criterion | null>(null);
  const [addingFinding, setAddingFinding] = useState(false);
  const [assessFor, setAssessFor] = useState<{ userId: string; mode: 'assess' | 'exclude' } | null>(null);
  const [cancelling, setCancelling] = useState(false);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento della verifica…')} />;
  if (q.isError)
    return (
      <div className="inc-page">
        <nav aria-label={t('Percorso')} className="small muted"><Link to="/verifiche">{t('Verifiche indipendenti')}</Link></nav>
        <h1 className="page-title">{t('Verifica')}</h1>
        <EngagementError error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const e = q.data;
  if (e.access === 'minimal') return <MinimalEngagement e={e} meId={me.data?.id ?? null} />;
  const ns = e.nextStep;
  const P = e.permissions;
  const step = e.status;
  const wf = e.workflow;
  const isLeadWork = P.canCompleteStep || P.canIssueReport || P.canEditSample || P.canRecordOutcomes || P.canAddFindings;
  const myRequest = e.requests.find((r) => r.status === 'open' && P.canUploadDocument && r.assigneeId === me.data?.id);
  const inPage = ns?.primaryAction?.kind === 'open_step';
  // audit-0.3.0: valutare o escludere si fa qui, in una finestra
  const pa = ns?.primaryAction ?? null;
  const assessAction = pa && (pa.kind === 'assess_independence' || pa.kind === 'exclude_member') && pa.userId ? pa : null;
  const cancelled = e.status === 'cancelled';
  const suspended = e.status === 'suspended';
  const cancelReason = cancelled ? e.cancellation?.reason ?? e.history.find((h) => h.action === 'audit.engagement_cancelled')?.rationale ?? null : null;
  const cancelAction = pa?.kind === 'cancel_engagement';
  // audit-0.4.0: chi conduce escluso o disattivato → la verifica passa a un altro auditor (voce più recente)
  const handover = e.status !== 'closed' ? e.history.find((h) => h.action === 'audit.lead_handed_over') ?? null : null;
  const title = `${e.kindLabel ? e.kindLabel.charAt(0).toUpperCase() + e.kindLabel.slice(1) : t('Verifica')} — ${(sn(e.systemId, e.systemName, e.systemShortName) || t('impiego'))}`;

  return (
    <div className="inc-page aud-page">
      <StatusHeader
        crumbs={<><Link to="/verifiche">{t('Verifiche indipendenti')}</Link> / <Link to={`/sistemi/${e.systemId}`}>{(sn(e.systemId, e.systemName, e.systemShortName) || t('Impiego'))}</Link></>}
        badge={{ text: cancelled ? t('Annullata') : suspended ? t('Sospesa') : e.stepLabel ?? t('Verifica'), tone: suspended ? 'warn' : 'calm' }}
        title={title}
        tone={ns && toneOf(ns) === 'fix' ? 'warn' : e.status === 'closed' ? 'done' : 'default'}
        status={
          <>
            {ns?.sentence ?? t('La conduce {name}.', { name: e.leadAuditorName ?? t('un auditor') })}
            {ns?.dueDate && ns.primaryAction ? ` ${t('Entro il {date}.', { date: longDate(ns.dueDate) })}` : ''}
            {inPage ? t(' Si fa qui sotto, nel passo in corso.') : ''}
          </>
        }
        actor={
          ns
            ? nextActor(ns.heading, !!ns.primaryAction, ns.primaryAction || saysNothingToDo(ns.sentence) ? null : t('non devi fare niente tu: ti avvisiamo se serve.'))
            : { who: 'none', label: t('Niente da fare per te adesso') }
        }
        action={
          assessAction
            ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setAssessFor({ userId: assessAction.userId!, mode: assessAction.kind === 'assess_independence' ? 'assess' : 'exclude' })}>{assessAction.label}</button>
            : cancelAction && P.canCancel
              ? <button type="button" className="btn btn--cta" onClick={() => setCancelling(true)}>{pa!.label}</button>
              : inPage && pa
                ? <a className="btn btn--primary btn--cta" href="#passo">{pa.label}</a>
                : ns?.primaryAction && !cancelAction ? <ActionLink a={ns.primaryAction} /> : undefined
        }
      >
        <p className="small muted" style={{ margin: 0 }}>
          {t('Conduce')} {e.leadAuditorName ?? '—'}{e.verificationTypeLabel ? ` · ${e.verificationTypeLabel.toLowerCase()}` : ''}{e.originLabel ? ` · ${e.originLabel.toLowerCase()}` : ''}
          {e.windowFrom ? ` · ${t('lavoro sul campo dal {from} al {to}', { from: mediumDate(e.windowFrom), to: mediumDate(e.windowTo) })}` : ''}
        </p>
      </StatusHeader>

      {suspended && <SuspendedBox e={e} onCancel={P.canCancel && !cancelAction ? () => setCancelling(true) : null} />}

      {cancelled && (
        <Section id="aud-cancel-h" title={t('Perché è stata annullata')}>
          {e.cancellation?.byName && <p style={{ marginTop: 0 }}>{t('L’ha annullata {name}', { name: e.cancellation.byName })}{e.cancellation.at ? ` ${t('il {date}', { date: mediumDate(e.cancellation.at) })}` : ''}.</p>}
          {cancelReason ? <p style={{ marginTop: 0 }}>{t('Motivo:')} {cancelReason}</p> : <p className="muted" style={{ marginTop: 0 }}>{t('Il motivo è nella storia qui sotto.')}</p>}
          <p className="small muted" style={{ marginBottom: 0 }}>
            {t('Le attività e le richieste di prove ancora aperte sono state chiuse.')}{' '}
            {e.originRef
              ? t('La verifica anticipata chiesta dalla sorveglianza umana torna da avviare: la trova tra le cose da fare l’auditor indipendente indicato (con lo stesso allarme si può avviare un’altra verifica).')
              : t('Se l’impiego va verificato, un auditor ne avvia un’altra dal piano o su richiesta, con un verificatore indipendente.')}
          </p>
        </Section>
      )}
      {!cancelled && handover && (
        <div className="notice" role="note">
          <strong>{t('La verifica ha cambiato chi la conduce.')}</strong> {handover.summary}{handover.occurredAt ? ` (${mediumDate(handover.occurredAt)})` : ''}.
        </div>
      )}

      {e.originRef && (
        <p className="ovs-early">
          {t('Nata da un allarme della Sorveglianza umana:')} <Link to={`/azioni/${e.originRef.actionId}`}>{t('apri la richiesta di verifica anticipata')}</Link>
          {e.originRef.pointId ? <> {tx('sul <link>punto decisionale</link>', { link: (c) => <Link to={`/sorveglianza/punti/${e.originRef!.pointId}`}>{c}</Link> })}</> : null}.{cancelled ? '' : t(' Quando emetti il rapporto l’azione risulta eseguita e il giudizio arriva alla sorveglianza.')}
        </p>
      )}

      {myRequest && (
        <Section id="aud-req-h" title={t('Carica le prove chieste')} hint={`«${myRequest.title}»${myRequest.dueDate ? t(', entro il {date}', { date: longDate(myRequest.dueDate) }) : ''}. ${t('{who} le userà per la verifica.', { who: e.leadAuditorName ?? t('Chi verifica') })}`}>
          <UploadBox e={e} requestId={myRequest.id} />
        </Section>
      )}

      {wf && step !== 'closed' && !cancelled && !suspended && wf.currentStep && (
        <section className="card ovs-section" aria-labelledby="aud-step-h" id="passo">
          <Stepper steps={wf.steps as WorkflowStep[]} label={t('Passi della verifica')} currentStep={wf.currentStep} currentText={isLeadWork || P.canDeclare ? t('Tocca a te: questo passo') : t('In corso')} />
          <h2 id="aud-step-h" className="card__title" style={{ marginTop: 12 }}>{t('Passo {n}:', { n: wf.currentStep })} {wf.steps.find((s) => s.key === step)?.label}</h2>
          <p className="ovs-tight">{STEP_INTRO[step]}</p>

          {step === 'independence' && (
            <>
              {P.canDeclare && <DeclarationForm e={e} />}
              <IndependencePending e={e} meId={me.data?.id ?? null} onAssess={(userId, mode) => setAssessFor({ userId, mode })} />
              <h3 className="ovs-sub">{t('Squadra')}</h3>
              <TeamBox e={e} />
              <CompleteStep e={e} label={t('Indipendenza confermata: vai ai criteri')} />
            </>
          )}

          {step === 'criteria' && (
            <>
              {P.canEditCriteria ? <CriteriaEditor e={e} /> : (
                <>
                  {e.criteriaCommunicatedAt && <p className="small aud-ok">{t('Criteri comunicati il {date} a {name}.', { date: longDate(e.criteriaCommunicatedAt), name: e.systemOwnerName })}</p>}
                  <CriteriaView e={e} onOutcome={null} />
                </>
              )}
              {P.canEditSample && (
                <>
                  <h3 className="ovs-sub">{t('Campione')}</h3>
                  <SampleForm e={e} />
                </>
              )}
              {P.canManageTeam && (
                <details className="collapsible">
                  <summary>{t('Squadra')} <span className="inc-details__hint">{tp('{count} persona|{count} persone', e.team.length + 1)}</span></summary>
                  <TeamBox e={e} />
                </details>
              )}
              {e.criteriaCommunicatedAt && <CompleteStep e={e} label={t('Criteri e campione pronti: inizia il lavoro sul campo')} />}
            </>
          )}

          {step === 'fieldwork' && (
            <>
              <CriteriaView e={e} onOutcome={P.canRecordOutcomes ? setOutcomeFor : null} />
              {(P.canUploadDocument || P.canRequestEvidence) && (
                <div className="ovs-grid2 aud-field-tools">
                  {P.canUploadDocument && <div><h3 className="ovs-sub">{t('Carica un documento')}</h3><UploadBox e={e} compact /></div>}
                  {P.canRequestEvidence && <div><h3 className="ovs-sub">{t('Chiedi delle prove')}</h3><RequestEvidenceForm e={e} /></div>}
                </div>
              )}
              <CompleteStep e={e} label={t('Lavoro sul campo completo: passa al rapporto')} />
            </>
          )}

          {step === 'reporting' && (
            <>
              {e.context && <p className="aud-context">{e.context}</p>}
              <h3 className="ovs-sub">{t('Rilievi del rapporto')}</h3>
              <DraftFindings e={e} />
              {P.canAddFindings && <button type="button" className="btn btn--sm" onClick={() => setAddingFinding(true)}>{t('Aggiungi un rilievo')}</button>}
              <CriteriaView e={e} onOutcome={null} />
              {P.canIssueReport && (
                <>
                  <h3 className="ovs-sub">{t('Rapporto')}</h3>
                  <ReportForm e={e} />
                </>
              )}
            </>
          )}

          {step === 'follow_up' && (
            <>
              <FindingList findings={e.findings} label={t('Rilievi della verifica')} showSystem={false} />
              {ns?.primaryAction
                ? <CompleteStep e={e} label={t('Chiudi la verifica')} />
                : P.canCompleteStep && <p className="muted" style={{ marginBottom: 0 }}>{t('Potrai chiudere la verifica quando ogni rilievo avrà una decisione.')}</p>}
            </>
          )}

          {!isLeadWork && !P.canDeclare && step !== 'follow_up' && <p className="muted" style={{ marginBottom: 0 }}>{t('Questo passo lo fa {name}: qui sotto vedi com’è adesso.', { name: e.leadAuditorName ?? t('chi conduce la verifica') })}</p>}
        </section>
      )}

      {e.reportIssuedAt && (
        <Section id="aud-rep-h" title={t('Rapporto')} hint={`${t('Emesso il {date}.', { date: longDate(e.reportIssuedAt) })} ${e.countableNote ?? ''}`}>
          {e.judgementLabel && <p className={`ovs-verdict${e.effectivenessJudgement === 'not_effective' ? ' is-alarm' : ' is-ok'}`}><strong>{t('Sorveglianza:')} {e.judgementLabel.toLowerCase()}.</strong></p>}
          {e.conclusions && <p>{e.conclusions}</p>}
          {e.limitations && <p className="small muted">{t('Limiti:')} {e.limitations}</p>}
          <ScopeLimitations e={e} intro={t('Questi criteri di legge non si sono potuti valutare: il rapporto lo dichiara.')} />
          {step === 'closed' && e.findings.length > 0 && <FindingList findings={e.findings} label={t('Rilievi della verifica')} showSystem={false} />}
          {step === 'closed' && e.findings.length === 0 && <p className="muted">{t('Nessun rilievo.')}</p>}
        </Section>
      )}

      {step !== 'criteria' && step !== 'fieldwork' && step !== 'reporting' && e.criteria.length > 0 && (
        <details className="collapsible">
          <summary>{t('Criteri')} <span className="inc-details__hint">{e.criteria.length}{e.criteriaCommunicatedAt ? t(', comunicati il {date}', { date: mediumDate(e.criteriaCommunicatedAt) }) : t(', non ancora comunicati')}</span></summary>
          <CriteriaView e={e} onOutcome={null} />
          {e.sample && (
            <p className="small">
              {t('Campione:')} {e.sample.strata.map((s) => `${s.label.toLowerCase()} ${s.size}`).join(', ')} · {t('tecniche:')} {e.sample.techniques.map((x) => x.label.toLowerCase()).join(', ')}.
            </p>
          )}
        </details>
      )}

      {e.context && step !== 'reporting' && (
        <details className="collapsible">
          <summary>{t('Che cosa dice la sorveglianza')} <span className="inc-details__hint">{t('dati dichiarati dall’organizzazione')}</span></summary>
          <p className="small">{e.context}</p>
        </details>
      )}

      <details className="collapsible">
        <summary>{t('Indipendenza')} <span className="inc-details__hint">{tp('{count} dichiarazione|{count} dichiarazioni', e.independence.declarations.length)}{e.independence.assessments.length ? ` · ${tp('{count} valutazione|{count} valutazioni', e.independence.assessments.length)}` : ''}</span></summary>
        {!P.canDeclare && <IndependenceSources e={e} compact />}
        <DeclarationList e={e} />
      </details>

      {step !== 'fieldwork' && (
        <details className="collapsible">
          <summary>{t('Documenti')} <span className="inc-details__hint">{e.documents.length}</span></summary>
          <Documents e={e} />
        </details>
      )}
      {step === 'fieldwork' && (
        <Section id="aud-docs-h" title={t('Documenti e prove')}>
          <Documents e={e} />
        </Section>
      )}

      {P.canCancel && !suspended && !cancelled && (
        <p className="small muted">
          {t('La verifica non serve più (per esempio l’impiego è stato dismesso)?')}{' '}
          <button type="button" className="link-btn" onClick={() => setCancelling(true)}>{t('Annulla la verifica')}</button>{t(', con una motivazione.')}
        </p>
      )}

      <HistoryBox history={e.history} />

      {outcomeFor && <OutcomeDialog e={e} c={outcomeFor} onClose={() => setOutcomeFor(null)} />}
      {addingFinding && <FindingDialog e={e} onClose={() => setAddingFinding(false)} />}
      {cancelling && <CancelDialog e={e} onClose={() => setCancelling(false)} />}
      {assessFor && <AssessmentDialog e={e} userId={assessFor.userId} mode={assessFor.mode} onClose={() => setAssessFor(null)} />}
    </div>
  );
}
