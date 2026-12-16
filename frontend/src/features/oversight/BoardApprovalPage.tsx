import { useId, useState } from 'react';
import { Announce } from '../../components/Announce';
import { StatusHeader } from '../../components/StatusHeader';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useDecide, useShortNameOf, useTask } from '../../api/hooks';
import { useApprovalBrief, type ApprovalBrief } from '../../api/oversight';
import type { DecisionAction } from '../../api/types';
import { RationaleDialog } from '../../components/RationaleDialog';
import { ErrorState, Loading } from '../../components/States';
import { longDate, mediumDate } from '../../lib/format';
import { CONDITION_TITLE, DISABLE_TEXT, EFFECT_OPTIONS, oversightError, rateText, RESULT_TEXT } from './oversightText';
import { historyText } from '../../lib/auditText';
import { locale, t, tp } from '../../i18n';

/**
 * sorv-0.3.0 (T-190): l'approvazione del controllo umano vista da chi la decide come vertice (o da chi apre il
 * riepilogo). Pensata per chi ha cinque minuti: che cosa gli si chiede e perché tocca a lui, l'essenziale del controllo,
 * le quattro condizioni verificate, chi ci ha lavorato (e quindi non approva), le scelte possibili. Dati da
 * `GET /decision-points/:id/approval-brief` (il dettaglio del punto resta chiuso al vertice).
 */

const CHOICES: { action: DecisionAction; label: string; help: string; danger?: boolean }[] = [
  { action: 'approve', label: t('Approva'), help: t('Il controllo vale da subito: ogni mese si caricano i dati per vedere se è reale.') },
  { action: 'approve_with_conditions', label: t('Approva con condizioni'), help: t('Vale da subito, ma scrivi che cosa va sistemato (una condizione per riga): le condizioni «in parte» diventano azioni con responsabile e scadenza.') },
  { action: 'request_integration', label: t('Rimanda alla progettazione'), help: t('Torna al responsabile dell’impiego, che rivede come si controlla. Poi l’approvazione torna da chi è ammesso.') },
  { action: 'reject', label: t('Non approvare'), help: t('Questa decisione non può essere presa con il sistema così com’è: va ristretto l’uso o ripensato il controllo.'), danger: true },
];

const effectLabel = (v: string | null) => EFFECT_OPTIONS.find((o) => o.value === v)?.label ?? null;

function Essentials({ b }: { b: ApprovalBrief }) {
  const sn = useShortNameOf();
  const tiers = b.tiers;
  return (
    <section className="card ovs-section" aria-labelledby="ba-ess-h">
      <h2 id="ba-ess-h" className="card__title">{t('Il controllo in breve')}</h2>
      <dl className="ovs-dl">
        <dt>{t('Che cosa decide il sistema')}</dt>
        <dd>{b.whereFormed || '—'}</dd>
        <dt>{t('Su chi ricade')}</dt>
        <dd>{b.affects || '—'}{effectLabel(b.effectType) ? <span className="small muted"> · {effectLabel(b.effectType)}</span> : null}{b.volumePerMonth !== null ? <span className="small muted"> · {t('circa {n} decisioni al mese', { n: b.volumePerMonth.toLocaleString(locale()) })}</span> : null}</dd>
        <dt>{t('Categoria')}</dt>
        <dd>{b.categoryLabel ?? t('da confermare')}{b.categoryRationale ? <span className="small muted"> · {b.categoryRationale}</span> : null}</dd>
        <dt>{t('Come si controlla')}</dt>
        <dd>
          {b.controlModelLabel ?? t('non scelto')}
          {b.doubleValidation ? t(' · con una seconda persona su ogni caso') : ''}
          {b.controlModel === 'mixed' && tiers && (
            <ul className="plain-list small">
              {tiers.threshold?.rule && <li>{t('Sempre:')} {tiers.threshold.rule}</li>}
              {tiers.sample && <li>{t('Campione: {size} casi, {frequency}', { size: tiers.sample.size ?? '—', frequency: tiers.sample.frequency ?? '—' })}</li>}
              {tiers.uncertainty && <li>{t('Casi incerti:')} {tiers.uncertainty.available ? tiers.uncertainty.rule : t('il sistema non li segnala')}</li>}
            </ul>
          )}
        </dd>
        <dt>{t('Chi esamina')}</dt>
        <dd>
          {b.reviewers.length === 0
            ? <span className="aud-warn-text">{t('Nessun revisore attivo: senza una persona che esamina il controllo non conta.')}</span>
            : b.reviewers.map((r) => `${r.userName ?? t('Persona')} (${(r.oversightRoleLabel ?? r.oversightRole).toLowerCase()})`).join(', ')}
        </dd>
        <dt>{t('Chi può fermare')}</dt>
        <dd>{b.suspensionHolderName ?? t('nessuno indicato')}{b.technicalDisableAvailable ? <span className="small muted"> · {t('spegnimento tecnico:')} {DISABLE_TEXT[b.technicalDisableAvailable] ?? b.technicalDisableAvailable}</span> : null}</dd>
        <dt>{t('Tempo minimo d’esame')}</dt>
        <dd>{b.minReviewSeconds !== null ? t('{n} secondi per caso', { n: b.minReviewSeconds }) : t('non stimato')}{b.minReviewSource ? <span className="small muted"> · {b.minReviewSource}</span> : null}</dd>
        <dt>{t('Errori noti del sistema')}</dt>
        <dd>{b.knownErrorRate !== null ? rateText(b.knownErrorRate) : t('non noti')}{b.knownErrorSource ? <span className="small muted"> · {b.knownErrorSource}</span> : null}</dd>
        <dt>{t('Impiego')}</dt>
        <dd>{(sn(b.systemId, b.systemName, b.systemShortName) || '—')}{b.systemOwnerName ? <span className="small muted"> · {t('responsabile {name}', { name: b.systemOwnerName })}</span> : null}</dd>
      </dl>
    </section>
  );
}

function Conditions({ b }: { b: ApprovalBrief }) {
  const a = b.assessment;
  const no = a?.conditions.filter((c) => c.result === 'not_satisfied').length ?? 0;
  const part = a?.conditions.filter((c) => c.result === 'partial').length ?? 0;
  return (
    <section className="card ovs-section" aria-labelledby="ba-cond-h">
      <h2 id="ba-cond-h" className="card__title">{t('Le quattro condizioni verificate')}</h2>
      {!a ? (
        <p className="muted">{t('Nessuna verifica registrata: senza la verifica delle quattro condizioni il controllo non si può approvare.')}</p>
      ) : (
        <>
          <p className="small muted ovs-tight">
            {a.assessedAt ? t('Le ha verificate {name} il {date}.', { name: a.assessedByName ?? t('una persona'), date: longDate(a.assessedAt) }) : t('Le ha verificate {name}.', { name: a.assessedByName ?? t('una persona') })}{' '}
            {no ? tp('Una condizione non è soddisfatta: non si può approvare finché non è corretta.|{count} condizioni non sono soddisfatte: non si può approvare finché non è corretta.', no) : part ? tp('Una condizione è soddisfatta solo in parte: puoi approvare con condizioni.|{count} condizioni sono soddisfatte solo in parte: puoi approvare con condizioni.', part) : t('Tutte soddisfatte.')}
          </p>
          <ul className="plain-list">
            {a.conditions.map((c) => (
              <li key={c.key} style={{ marginBottom: 8 }}>
                <strong>{CONDITION_TITLE[c.key] ?? c.key}: </strong>
                <span className={c.result === 'not_satisfied' ? 'aud-warn-text' : c.result === 'satisfied' ? 'aud-ok' : undefined}>{c.result ? RESULT_TEXT[c.result] : t('non indicata')}</span>
                {c.note ? <span className="small"> · {c.note}</span> : null}
                <span className="small muted"> · {c.hasEvidence ? t('riscontro allegato (lo legge chi ha verificato)') : t('nessun documento allegato')}</span>
              </li>
            ))}
          </ul>
          {a.warnings.map((w) => <p key={w} className="small aud-warn-text">{w}</p>)}
        </>
      )}
    </section>
  );
}

export function BoardApprovalPage() {
  const sn = useShortNameOf();
  const { pointId } = useParams();
  const q = useApprovalBrief(pointId);
  const taskId = q.data?.approval?.taskId;
  const task = useTask(taskId || undefined);
  const decide = useDecide(taskId ?? '');
  const [pending, setPending] = useState<DecisionAction | null>(null);
  const [conditions, setConditions] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const condId = useId();

  const crumbs = <nav aria-label={t('Percorso')} className="small muted"><Link to="/attivita">{t('Le mie attività')}</Link> / <span aria-current="page">{t('Approvazione del controllo umano')}</span></nav>;
  if (q.isPending) return <div className="inc-page">{crumbs}<Loading lines={6} label={t('Caricamento del riepilogo…')} /></div>;
  if (q.isError && !q.data) {
    const forbidden = q.error instanceof ApiError && q.error.status === 403;
    return (
      <div className="inc-page">
        <StatusHeader
          crumbs={crumbs}
          title={t('Approvazione del controllo umano')}
          status={forbidden ? <strong>{t('Questa approvazione non è affidata a te.')}</strong> : t('Non riesco a leggere il riepilogo dell’approvazione.')}
          actor={
            forbidden
              ? { who: 'none', label: t('Non devi fare nulla.'), meanwhile: <>{t('se l’hai già decisa, la trovi tra le attività completate in')} <Link to="/attivita">{t('Le mie attività')}</Link>.</> }
              : { who: 'none', label: t('Riprova tra poco'), meanwhile: t('usa il pulsante qui sotto.') }
          }
        >
          {forbidden && <p className="small">{t('Il riepilogo si apre solo a chi deve decidere l’approvazione.')}</p>}
        </StatusHeader>
        {!forbidden && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      </div>
    );
  }
  const b = q.data;
  const ap = b.approval;
  const td = task.data;
  const open = !!td && td.status !== 'done' && td.status !== 'cancelled';
  const mine = open && td.allowedActions.length > 0 && !done;
  const unmet = td?.conditions.filter((c) => !c.satisfied) ?? [];
  const hardUnmet = unmet.filter((c) => !c.waivable);
  const blocked = (a: DecisionAction) => (a === 'approve' && unmet.length > 0 ? t('prima va sistemato ciò che manca (sotto)') : a === 'approve_with_conditions' && hardUnmet.length > 0 ? t('restano condizioni vincolanti non soddisfatte') : null);
  const choices = CHOICES.filter((c) => td?.allowedActions.includes(c.action));
  const why = ap?.mode === 'board' ? ap.reason : null;
  const ask = !ap
    ? t('Niente: il controllo non è in approvazione.')
    : done
      ? t('Niente: la tua decisione è registrata.')
      : ap.mode === 'board'
        ? t('Decidere se il controllo umano su «{name}» può valere. Decidi tu perché approva il vertice: {why}. Chi ha progettato o verificato un controllo non lo approva mai.', { name: b.name, why })
        : ap.mode === 'custodian'
          ? `${ap.sentence ?? t('Manca chi approva.')} ${t('Se ne occupa {name}.', { name: ap.assigneeName ?? t('il CAIO') })}`
          : t('L’approvazione è affidata a {name}: tu non devi fare nulla.', { name: ap.assigneeName ?? t('chi approva di solito') });

  function submit(rationale: string) {
    if (!pending) return;
    const list = pending === 'approve_with_conditions' ? conditions.split('\n').map((x) => x.trim()).filter(Boolean) : undefined;
    decide.mutate(
      { action: pending, rationale, ...(list ? { conditions: list } : {}) },
      {
        onSuccess: () => {
          setDone(t('Decisione registrata: {choice}. Resta nella storia del controllo con la tua motivazione.', { choice: CHOICES.find((c) => c.action === pending)?.label ?? pending }));
          setPending(null);
          // dopo la decisione il vertice non vede più il riepilogo (403): si tiene quello letto, con l'esito
          if (b.approval?.mode !== 'board') void q.refetch();
        },
      },
    );
  }

  return (
    <div className="inc-page aud-page">
      <StatusHeader
        crumbs={<><Link to="/attivita">{t('Le mie attività')}</Link> / <span aria-current="page">{t('Approvazione del controllo umano')}</span></>}
        badge={{ text: b.statusLabel ?? b.status, tone: 'specific' }}
        title={`${ap?.mode === 'board' ? t('Approvazione come vertice') : t('Approvazione del controllo umano')}: ${b.name}`}
        status={ask}
        actor={
          mine
            ? { who: 'you', does: t('leggere l’essenziale qui sotto e scegliere in fondo: approvare, approvare con condizioni o rimandare') }
            : { who: 'none', label: done ? t('Decisione registrata') : t('Niente da decidere per te qui'), meanwhile: done ? t('la decisione resta nella storia del controllo, con la tua motivazione.') : t('ti avvisiamo se serve una tua decisione.'), meanwhileLabel: done ? t('Che cosa succede ora:') : undefined }
        }
        action={mine ? <a className="btn btn--primary btn--cta" href="#decisione">{t('Vai alla scelta')}</a> : undefined}
      >
        <p className="small muted">{sn(b.systemId, b.systemName, b.systemShortName)}{b.version > 1 ? ` · ${t('versione {n}', { n: b.version })}` : ''}{mine && ap?.dueDate ? ` · ${t('entro il {date}', { date: mediumDate(ap.dueDate) })}` : ''}</p>
      </StatusHeader>

      {mine && (
        <div className="ask" aria-label={t('In breve')}>
          <div className="ask__block">
            <div className="ask__label">{t('Cosa manca')}</div>
            {unmet.length === 0 ? <p className="ask__text">{t('Niente: tutto ciò che serve per approvare è a posto.')}</p> : (
              <ul className="ask__list">
                {unmet.map((c) => <li key={c.key}><strong>{c.label}</strong>{c.waivable ? t(' — si può rinviare approvando con condizioni') : t(' — va fatto prima di approvare')}</li>)}
              </ul>
            )}
          </div>
        </div>
      )}

      {done && <Announce text={done} className="notice">{done} <Link to="/attivita">{t('Torna a «Le mie attività»')}</Link></Announce>}

      <Essentials b={b} />
      <Conditions b={b} />

      <section className="card ovs-section" aria-labelledby="ba-who-h">
        <h2 id="ba-who-h" className="card__title">{t('Chi ci ha lavorato (e quindi non approva)')}</h2>
        <ul className="plain-list">
          <li>{t('Progettato da:')} {b.contributors.designers.length ? b.contributors.designers.join(', ') : t('nessuno registrato')}</li>
          <li>{t('Quattro condizioni verificate da:')} {b.contributors.assessors.length ? b.contributors.assessors.join(', ') : t('nessuno registrato')}</li>
          {b.systemOwnerName && <li>{t('Responsabile dell’impiego:')} {b.systemOwnerName}</li>}
        </ul>
        <p className="small muted" style={{ marginBottom: 0 }}>{t('Valgono tutti i giri di progettazione di questa versione: rimandare alla progettazione non toglie nessuno da questo elenco.')}</p>
      </section>

      {mine && choices.length > 0 && (
        <section className="card ovs-section" aria-labelledby="ba-dec-h" id="decisione">
          <h2 id="ba-dec-h" className="card__title">{t('La tua decisione')}</h2>
          <p className="small muted ovs-tight">{t('Ogni scelta va motivata: la motivazione resta nel registro.')}</p>
          <ul className="plain-list">
            {choices.map((c) => {
              const why2 = blocked(c.action);
              return (
                <li key={c.action} style={{ marginBottom: 12 }}>
                  <button type="button" className={`btn${c.action === 'approve' ? ' btn--primary' : c.danger ? ' btn--danger-text' : ''}`} disabled={!!why2} aria-describedby={`${condId}-${c.action}`}
                    onClick={() => { decide.reset(); setConditions(''); setPending(c.action); }}>
                    {c.label}
                  </button>
                  <div id={`${condId}-${c.action}`} className="small muted">{c.help}{why2 ? ` ${t('Non disponibile: {why}.', { why: why2 })}` : ''}</div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {b.history.length > 0 && (
        <details className="collapsible">
          <summary>{t('Che cosa è successo finora')} <span className="inc-details__hint">{tp('{count} passi|{count} passi', b.history.length)}</span></summary>
          <ul className="plain-list small">
            {b.history.map((h, i) => <li key={`${h.occurredAt}-${i}`}>{longDate(h.occurredAt)}{h.actorName ? ` · ${h.actorName}` : ''}: {historyText(h)}</li>)}
          </ul>
        </details>
      )}

      {pending && (
        <RationaleDialog
          title={CHOICES.find((c) => c.action === pending)?.label ?? pending}
          description={<>{t('Controllo umano su «{name}».', { name: b.name })} {CHOICES.find((c) => c.action === pending)?.help}</>}
          confirmLabel={t('{choice} e registra', { choice: CHOICES.find((c) => c.action === pending)?.label ?? t('Decidi') })}
          danger={pending === 'reject'}
          pending={decide.isPending}
          serverError={decide.error ? oversightError(decide.error) : null}
          validateExtra={() => (pending === 'approve_with_conditions' && !conditions.trim() ? t('Scrivi almeno una condizione (una per riga).') : null)}
          onSubmit={submit}
          onClose={() => setPending(null)}
        >
          {pending === 'approve_with_conditions' && (
            <div className="field">
              <label htmlFor={condId} className="field__label">{t('Condizioni (una per riga)')}</label>
              <textarea id={condId} className="input" rows={3} value={conditions} onChange={(ev) => setConditions(ev.target.value)} placeholder={t('es. Formare i revisori entro marzo')} />
            </div>
          )}
        </RationaleDialog>
      )}
    </div>
  );
}
