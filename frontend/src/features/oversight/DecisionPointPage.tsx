import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useActiveModules, useMe, useShortNameOf } from '../../api/hooks';
import { useDecisionPoint, useRecomputeApprover, type OversightNextStep, type PeriodRow, type PointDetail } from '../../api/oversight';
import { type NextTone } from '../../components/NextStepBox';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { ErrorState, Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import type { WorkflowStep } from '../../api/types';
import { longDate, mediumDate } from '../../lib/format';
import { ReportDialog } from '../incidents/ReportDialog';
import { MetricsDialog } from './PointDialogs';
import { AssignmentsBox, ConditionsStep, DesignStep, IdentifyStep } from './StepForms';
import { actionHref, PrivacyNote, SignalList } from './OversightShared';
import { CONDITION_TITLE, DISABLE_TEXT, oversightError, periodText, rateText, RESULT_TEXT } from './oversightText';
import { historyText } from '../../lib/auditText';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { minutesText } from '../tasks/taskText';

/** sorv-0.2.2 (T-180): nessuna persona ammessa può approvare il controllo; l'attività la custodisce un CAIO. */
export const isApproverMissing = (ns: OversightNextStep | null | undefined) => !!ns && /^(Manca chi approva|No one can approve)/i.test(ns.heading);

export function toneOf(ns: OversightNextStep): NextTone {
  if (isApproverMissing(ns)) return 'fix';
  if (ns.primaryAction) return 'you';
  if (/^(Allarme|Alarm)/.test(ns.heading)) return 'fix';
  if (/(operante|in operation)$/i.test(ns.heading) && !/^(Non|Not)\b/.test(ns.heading)) return 'calm';
  return 'waiting';
}

/** Il pulsante principale: un link quando il lavoro è altrove, un'ancora quando il modulo è qui sotto, un pulsante per i dati. */
function MainAction({ ns, onRecord }: { ns: OversightNextStep; onRecord: () => void }) {
  const a = ns.primaryAction;
  if (!a) return null;
  if (a.kind === 'record_metrics') {
    return <button type="button" className="btn btn--primary btn--cta" onClick={onRecord}>{a.label}</button>;
  }
  // il passo si fa nel modulo qui sotto: il pulsante principale è quello del modulo, non un secondo qui
  if (a.kind === 'open_step') return null;
  const href = actionHref(a);
  return href ? <Link className="btn btn--primary btn--cta" to={href}>{a.label}</Link> : null;
}

const EFFECTIVENESS_TEXT: Record<string, string> = {
  effective: t('il controllo funziona'),
  effective_with_findings: t('il controllo funziona, con rilievi da sistemare'),
  not_effective: t('il controllo non funziona: il punto torna da riesaminare'),
};

/** Esito dell'ultima verifica indipendente di effettività, con il collegamento alla verifica (sorv-0.2.2). */
function EffectivenessLine({ p }: { p: PointDetail }) {
  const ef = p.effectiveness;
  if (!ef || !ef.outcome) return null;
  return (
    <p className={`ovs-early${ef.outcome === 'not_effective' ? ' aud-warn-text' : ''}`}>
      {ef.checkedAt ? t('Verificato in modo indipendente il {date}: {outcome}.', { date: longDate(ef.checkedAt), outcome: EFFECTIVENESS_TEXT[ef.outcome] }) : t('Verificato in modo indipendente: {outcome}.', { outcome: EFFECTIVENESS_TEXT[ef.outcome] })}
      {ef.engagementId && <> <Link to={`/verifiche/incarichi/${ef.engagementId}`}>{t('Apri la verifica')}</Link></>}
    </p>
  );
}

/**
 * Approvazione bloccata (T-180, sorv-0.3.0): nessuno è ammesso ad approvare, nemmeno nel vertice. Il CAIO custode può
 * solo rimandare alla progettazione, ma il rimando non lo libera: l'uscita vera è una persona ammessa (o, se è
 * responsabile dell'impiego, affidare l'impiego a un altro responsabile).
 */
function ApproverMissing({ p, ns, isCaio }: { p: PointDetail; ns: OversightNextStep; isCaio: boolean }) {
  const recompute = useRecomputeApprover(p.id);
  const [result, setResult] = useState<string | null>(null);
  const taskId = ns.primaryAction?.kind === 'open_decision' ? ns.primaryAction.taskId : null;
  const owner = /sei responsabile dell.impiego|you own this AI use|you are the use owner/i.test(ns.sentence);
  // chi può approvare: per A e D il CAIO; per B e C anche Compliance; di riserva il vertice
  const strictCat = p.category === 'A' || p.category === 'D';
  const approvers = strictCat ? t('il CAIO') : t('il CAIO o Compliance');
  const toAdd = strictCat ? t('un altro CAIO') : t('una persona di Compliance o un altro CAIO');
  return (
    <div className="notice notice--warn ovs-blocked" role="status">
      <p style={{ marginTop: 0 }}>
        <strong>{t('L’approvazione è ferma: nessuno può approvare questo controllo.')}</strong> {t('Chi approva non può averlo progettato o verificato (in nessun giro) né essere responsabile dell’impiego. Oggi chi approva di solito ({approvers}) ci ha lavorato e nessun membro del vertice può fare da riserva.', { approvers })}
      </p>
      {isCaio ? (
        <>
          <p>{t('L’attività è affidata a te perché non resti senza nessuno, ma non puoi approvarla. Che cosa puoi fare:')}</p>
          <ol className="ovs-blocked__list">
            <li><strong>{t('Fai aggiungere una persona che possa approvare')}</strong> {t('({who}, o un membro del vertice che non abbia toccato il controllo), poi premi «Ricontrolla chi può approvare»: l’attività passa a lei.', { who: toAdd })}</li>
            {owner && <li><strong>{t('Affida l’impiego a un altro responsabile')}</strong> {tx('dalla <link>scheda dell’impiego</link>: l’approvazione passa da sola alla persona ammessa.', { link: (c) => <Link to={`/sistemi/${p.systemId}`}>{c}</Link> })}</li>}
            {taskId && <li><strong>{t('Rimanda alla progettazione')}</strong> {t('(pulsante in alto) solo se il progetto va davvero rifatto: non ti libera, perché chi ha già progettato o verificato resta escluso anche nel giro nuovo.')}</li>}
          </ol>
          <div className="ovs-step__actions">
            {/* «Rimanda» è già il pulsante principale del riquadro in alto: qui resta il ricontrollo, l'uscita vera */}
            <button type="button" className="btn btn--primary" disabled={recompute.isPending}
              onClick={() => { setResult(null); recompute.mutate(undefined, { onSuccess: (r) => setResult(r.changed ? t('Fatto: ora c’è una persona che può approvare e l’attività è passata a lei.') : t('Ancora nessuno può approvare: fai aggiungere {who} (o un membro del vertice) che non abbia lavorato al controllo, poi riprova.', { who: toAdd })) }); }}>
              {recompute.isPending ? t('Controllo…') : t('Ricontrolla chi può approvare')}
            </button>
          </div>
          {result && <p className="small" role="status" style={{ marginBottom: 0 }}>{result}</p>}
          {recompute.error ? <p className="small aud-warn-text" role="alert" style={{ marginBottom: 0 }}>{oversightError(recompute.error)}</p> : null}
        </>
      ) : (
        <p style={{ marginBottom: 0 }}>{t('Se ne occupa il CAIO (lo dice il riquadro in alto): può solo rimandarlo alla progettazione, e per sbloccarlo serve una persona ammessa ({who}, o un membro del vertice che non abbia toccato il controllo). Tu non devi fare nulla.', { who: toAdd })}</p>
      )}
    </div>
  );
}

/** T-191: un revisore disattivato non conta; senza un revisore attivo il controllo non è operante. */
function ReviewerWarnings({ p, canAssign }: { p: PointDetail; canAssign: boolean }) {
  if (!p.reviewerWarnings.length) return null;
  return (
    <div className="notice notice--warn" role="status">
      <ul className="plain-list" style={{ margin: 0 }}>
        {p.reviewerWarnings.map((w) => <li key={w}>{w}</li>)}
      </ul>
      <p className="small" style={{ marginBottom: 0 }}>
        {canAssign
          ? <>{t('Che cosa fare: incarica un’altra persona in')} <a href="#ovs-assign-h">{t('«Chi esamina»')}</a> {t('qui sotto. Gli incarichi chiusi restano nella storia.')}</>
          : t('Incarica un altro revisore il CAIO o il responsabile dell’impiego: tu non devi fare nulla.')}
      </p>
    </div>
  );
}

function Section({ id, title, hint, children }: { id: string; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="card ovs-section" aria-labelledby={id}>
      <h2 id={id} className="card__title">{title}</h2>
      {hint && <p className="small muted ovs-tight">{hint}</p>}
      {children}
    </section>
  );
}

/* ---------- È operante? ---------- */

/** Etichetta breve di un segnale, per l'intestazione («Allarme aperto · Esame troppo rapido»). */
export const SIGNAL_SHORT: Record<string, string> = {
  review_time: t('Esame troppo rapido'),
  deviations: t('Esiti quasi mai cambiati'),
  auto_without_review: t('Casi decisi senza esame'),
  uncertain: t('Casi incerti poco corretti'),
};

/**
 * Tempo mediano d'esame contro il minimo previsto: una barra con il segno della soglia, ma valori e unità sono
 * scritti per esteso (si leggono anche senza il disegno). Se un dato manca lo si dice, senza uno zero al suo posto.
 */
export function ReviewTimeBar({ median, min }: { median: number | null; min: number | null }) {
  const scale = Math.max(median ?? 0, min ?? 0) * 1.25 || 1;
  const pct = (n: number) => Math.min(100, Math.round((n / scale) * 100));
  const below = median !== null && min !== null && median < min;
  return (
    <div className={`ovs-time${below ? ' is-below' : ''}`}>
      <p className="ovs-time__label">
        <span>{t('Tempo mediano d’esame:')} <strong>{median !== null ? t('{n} s', { n: median }) : t('Dato non disponibile')}</strong></span>
        <span>{t('Minimo previsto per questo controllo:')} <strong>{min !== null ? t('{n} s', { n: min }) : t('Dato non disponibile')}</strong></span>
      </p>
      {median !== null && min !== null && (
        <svg className="ovs-time__bar" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <rect className="ovs-time__track" x="0" y="2" width="100" height="6" rx="3" />
          <rect className="ovs-time__fill" x="0" y="2" width={pct(median)} height="6" rx="3" />
          <rect className="ovs-time__mark" x={Math.max(0, pct(min) - 0.6)} y="0" width="1.2" height="10" />
        </svg>
      )}
    </div>
  );
}

function BigNumber({ m, minReview }: { m: PeriodRow; minReview: number | null }) {
  return (
    <div className="ovs-big">
      <ReviewTimeBar median={m.medianReviewSeconds} min={minReview} />
      <ul className="ovs-big__facts">
        <li>
          {t('{n} su {total} decisioni esaminate da una persona', { n: m.reviewed.toLocaleString(locale()), total: m.totalCritical.toLocaleString(locale()) })}
          <span className="small muted"> · {t('dice quante sono state esaminate, non quanto bene')}</span>
        </li>
        <li>{tp('{count} esito modificato su {total}|{count} esiti modificati su {total}|Nessun esito modificato su {total}', m.deviations, { total: m.reviewed.toLocaleString(locale()) })}{m.deviationRate !== null ? ` · ${rateText(m.deviationRate)}` : ''}</li>
        {m.autoWithoutReview > 0 && <li>{t('Prese senza esame:')} <strong>{m.autoWithoutReview}</strong></li>}
        {m.uncertainCases !== null && <li>{t('Casi incerti:')} <strong>{m.uncertainCases}</strong>{m.uncertainDeviations !== null ? `, ${t('cambiati {n}', { n: m.uncertainDeviations })}` : ''}</li>}
        {m.missingOrRepeatedReasons !== null && m.missingOrRepeatedReasons > 0 && <li>{t('Esami con la motivazione mancante o copiata:')} <strong>{m.missingOrRepeatedReasons}</strong></li>}
      </ul>
    </div>
  );
}

function Operating({ p, onRecord, onReport, canReport, recordInBox }: { p: PointDetail; onRecord: () => void; onReport: () => void; canReport: boolean; recordInBox: boolean }) {
  const last = p.periods[0] ?? null;
  const alarm = last?.signals.some((s) => s.level === 'alarm');
  // il mese chiuso che aspetta ancora i dati: è un'assenza, non un controllo fallito (si dice a parte)
  const missing = p.nextUpload && p.nextUpload.period && p.nextUpload.period !== last?.period ? p.nextUpload : null;
  return (
    <Section id="ovs-op-h" title={t('I numeri del controllo')} hint={t('Si legge dai numeri del mese: quante decisioni ha esaminato una persona, quante ne ha cambiate, in quanto tempo.')}>
      {missing && (
        <div className="ovs-month ovs-month--missing" role="group" aria-labelledby="ovs-month-missing">
          <h3 className="ovs-sub" id="ovs-month-missing">{t('{period} · Dati mancanti', { period: capFirst(periodText(missing.period)) })}</h3>
          <p className="small ovs-tight">
            {missing.dueDate ? t('I dati non sono ancora stati caricati (vanno caricati entro il {date}): finché mancano, il mese non dice niente sul controllo.', { date: longDate(missing.dueDate) }) : t('I dati non sono ancora stati caricati: finché mancano, il mese non dice niente sul controllo.')}
            {p.permissions.canRecordMetrics && !recordInBox && ' '}
            {p.permissions.canRecordMetrics && !recordInBox && <button type="button" className="link-btn" onClick={onRecord}>{t('Carica i dati di {period}', { period: periodText(missing.period) })}</button>}
          </p>
        </div>
      )}
      {last ? (
        <div className="ovs-month" role="group" aria-labelledby="ovs-month-last">
          <h3 className="ovs-sub" id="ovs-month-last">{missing ? t('{period} · Ultimo periodo disponibile', { period: capFirst(periodText(last.period)) }) : capFirst(periodText(last.period))}</h3>
          {/* UX-14: niente verdetto («Il controllo è reale? / Non ancora»): misura, soglia e allarme; l'allarme si dice accanto alla misura */}
          {!alarm && p.operatingReason && <p className={`ovs-verdict${p.operating ? ' is-ok' : ''}`}>{p.operatingReason}</p>}
          <BigNumber m={last} minReview={p.minReviewSeconds} />
          <SignalList signals={last.signals} label={t('Segnali di {period}', { period: periodText(last.period) })} reviewTime={{ median: last.medianReviewSeconds, min: p.minReviewSeconds }} />
          {alarm && p.suspensionHolderName && <p className="small ovs-tight">{t('La valutazione spetta a {name}, che può sospendere: i dati segnalano, non decidono.', { name: p.suspensionHolderName })}</p>}
        </div>
      ) : p.status === 'approved' ? (
        <>
          {p.operatingReason && <p className="ovs-verdict">{p.operatingReason}</p>}
          <p className="muted">{t('Nessun dato caricato finora.')}</p>
        </>
      ) : null}

      <EffectivenessLine p={p} />
      {p.earlyVerification && (
        <p className="ovs-early">
          <Link to={`/azioni/${p.earlyVerification.actionId}`}>{t('Verifica anticipata')}</Link>
          {p.earlyVerification.ownerName ? ` ${t('affidata a {name}', { name: p.earlyVerification.ownerName })}` : ''}
          {p.earlyVerification.dueDate ? `, ${t('entro il {date}', { date: longDate(p.earlyVerification.dueDate) })}` : ''}
          {p.earlyVerification.engagementId ? <>: {t('si svolge come')} <Link to={`/verifiche/incarichi/${p.earlyVerification.engagementId}`}>{t('verifica indipendente')}</Link></> : null}.
        </p>
      )}

      {p.nextUpload && !missing && (
        <p className="small">
          {t('Prossimi dati:')} {periodText(p.nextUpload.period)}{p.nextUpload.dueDate ? `, ${t('entro il {date}', { date: longDate(p.nextUpload.dueDate) })}` : ''}.
          {p.permissions.canRecordMetrics && !recordInBox && ' '}
          {p.permissions.canRecordMetrics && !recordInBox && <button type="button" className="link-btn" onClick={onRecord}>{t('Carica i dati')}</button>}
        </p>
      )}
      {!p.nextUpload && p.permissions.canRecordMetrics && (
        <p className="small">
          <button type="button" className="link-btn" onClick={onRecord}>{t('Correggi o aggiungi i dati di un mese')}</button>
          <span className="muted"> {t('· la versione precedente resta leggibile')}</span>
        </p>
      )}

      {p.periods.length > 1 && (
        <details className="collapsible">
          <summary>{t('Mesi precedenti')} <span className="inc-details__hint">{t('ultimi {n}', { n: p.periods.length })}</span></summary>
          <div className="scroll-x">
            <table className="ven-table ovs-table">
              <caption className="sr-only">{t('Dati per mese')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('Mese')}</th>
                  <th scope="col">{t('Esaminate')}</th>
                  <th scope="col">{t('Esiti cambiati')}</th>
                  <th scope="col">{t('Tempo mediano')}</th>
                  <th scope="col">{t('Segnali')}</th>
                </tr>
              </thead>
              <tbody>
                {p.periods.map((m) => (
                  <tr key={`${m.period}-${m.version}`}>
                    <th scope="row">{periodText(m.period)}{m.version > 1 ? <span className="small muted"> · {t('versione {n}', { n: m.version })}</span> : null}</th>
                    <td>{t('{n} su {total}', { n: m.reviewed, total: m.totalCritical })}</td>
                    <td>{m.deviations}{m.deviationRate !== null ? ` (${rateText(m.deviationRate)})` : ''}</td>
                    <td>{m.medianReviewSeconds !== null ? `${m.medianReviewSeconds} s` : '—'}</td>
                    <td>{m.signals.length === 0 ? t('nessuno') : m.signals.map((s) => (s.level === 'alarm' ? t('allarme') : t('da tenere d’occhio'))).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {canReport && (
        <div className="ovs-anomaly">
          <p className="small" style={{ margin: 0 }}>{t('Un caso ha già prodotto un danno a una persona? Non aspettare i dati del mese: segnalalo come incidente.')}</p>
          <button type="button" className="btn btn--sm" onClick={onReport}>{t('Segnala un problema')}</button>
        </div>
      )}
      <PrivacyNote />
    </Section>
  );
}

/* ---------- Come è definita ---------- */

function Defined({ p }: { p: PointDetail }) {
  const tiers = p.tiers;
  return (
    <Section id="ovs-def-h" title={t('Come è definita')} hint={p.approvedAt ? (p.approvedByName ? t('Versione {n}, approvata da {name} il {date}.', { n: p.version, name: p.approvedByName, date: longDate(p.approvedAt) }) : t('Versione {n}, approvata il {date}.', { n: p.version, date: longDate(p.approvedAt) })) : t('Non ancora approvata: può ancora cambiare.')}>
      <dl className="ovs-dl">
        <dt>{t('Dove si decide')}</dt>
        <dd>{p.whereFormed || '—'}</dd>
        <dt>{t('Chi ne riceve l’effetto')}</dt>
        <dd>{p.affects || '—'}</dd>
        <dt>{t('Categoria')}</dt>
        <dd>{p.categoryLabel ?? t('da confermare')}{p.categoryRationale ? <span className="small muted"> · {p.categoryRationale}</span> : null}</dd>
        <dt>{t('Come si controlla')}</dt>
        <dd>
          {p.controlModelLabel ?? t('da scegliere')}
          {p.doubleValidation ? t(' · con una seconda persona su ogni caso') : ''}
          {p.controlModel === 'mixed' && tiers && (
            <ul className="plain-list small">
              {tiers.threshold?.rule && <li>{t('Sempre:')} {tiers.threshold.rule}</li>}
              {tiers.sample && <li>{t('Campione: {size} casi, {frequency}', { size: tiers.sample.size ?? '—', frequency: tiers.sample.frequency ?? '—' })}</li>}
              {tiers.uncertainty && <li>{t('Casi incerti:')} {tiers.uncertainty.available ? tiers.uncertainty.rule : `${t('il sistema non li segnala')}${tiers.uncertainty.note ? ` (${tiers.uncertainty.note})` : ''}`}</li>}
            </ul>
          )}
        </dd>
        <dt>{t('Chi può fermare')}</dt>
        <dd>
          {p.suspensionHolderName ?? t('nessuno indicato')}
          {p.technicalDisableAvailable ? <span className="small muted"> · {t('spegnimento tecnico:')} {DISABLE_TEXT[p.technicalDisableAvailable] ?? p.technicalDisableAvailable}</span> : null}
        </dd>
        <dt>{t('Tempo minimo d’esame')}</dt>
        <dd>{p.minReviewSeconds !== null ? t('{n} secondi', { n: p.minReviewSeconds }) : t('non stimato')}{p.minReviewSource ? <span className="small muted"> · {p.minReviewSource}</span> : null}</dd>
        <dt>{t('Errori noti del sistema')}</dt>
        <dd>{p.knownErrorRate !== null ? rateText(p.knownErrorRate) : t('non noti')}{p.knownErrorSource ? <span className="small muted"> · {p.knownErrorSource}</span> : null}</dd>
      </dl>
      <h3 className="ovs-sub" id="ovs-assign-h">{t('Chi esamina')}</h3>
      <ReviewerWarnings p={p} canAssign={p.permissions.canAssign && !p.workflow} />
      <AssignmentsBox p={p} canAssign={p.permissions.canAssign && !p.workflow} />
      {p.approvalConditions.length > 0 && (
        <>
          <h3 className="ovs-sub">{t('Condizioni dell’approvazione')}</h3>
          <ul className="plain-list">
            {p.approvalConditions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

function AssessmentSummary({ p }: { p: PointDetail }) {
  const a = p.assessment;
  if (!a) return null;
  return (
    <details className="collapsible">
      <summary>
        {t('Le quattro condizioni')}
        <span className="inc-details__hint">{a.assessedByName ? t('verificate da {name}', { name: a.assessedByName }) : t('verificate')}{a.assessedAt ? ` ${t('il {date}', { date: mediumDate(a.assessedAt) })}` : ''}</span>
      </summary>
      <ul className="ovs-conds">
        {a.conditions.map((c) => (
          <li key={c.key} className={`ovs-conds__item is-${c.result ?? 'none'}`}>
            <strong>{CONDITION_TITLE[c.key] ?? c.key}: {c.result ? RESULT_TEXT[c.result] : '—'}.</strong> <span className="small">{c.note}</span>
          </li>
        ))}
      </ul>
      {a.capacity !== null && <p className="small">{t('Capacità reale: al massimo {n} casi per turno.', { n: a.capacity })}</p>}
      {a.warnings.map((w) => (
        <p key={w} className="notice notice--warn small">{w}</p>
      ))}
    </details>
  );
}

/* ---------- Pagina ---------- */

const capFirst = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Due etichette distinte (UX-13): lo stato della regola di controllo (approvata dal CAIO o da Compliance) e, a parte,
 * l'allarme aperto dai dati dell'ultimo mese. «Approvato» da solo sembrava dire che il caso fosse a posto.
 */
function headerBadges(p: PointDetail) {
  const alarm = p.status === 'approved' ? p.periods[0]?.signals.find((s) => s.level === 'alarm') : undefined;
  const state = p.status === 'approved'
    ? { text: p.approvalConditions.length ? t('Regola di controllo approvata con condizioni') : t('Regola di controllo approvata'), tone: 'calm' as const }
    : { text: p.statusLabel ?? p.status, tone: p.status === 'rejected' ? ('warn' as const) : ('specific' as const) };
  return alarm ? [state, { text: SIGNAL_SHORT[alarm.key] ? t('Allarme aperto · {what}', { what: SIGNAL_SHORT[alarm.key] }) : t('Allarme aperto'), tone: 'warn' as const }] : state;
}

function PointError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
    return (
      <div role="alert" className="state state--error">
        <div className="state__title">{error.status === 404 ? t('Non trovato.') : t('Non disponibile per il tuo ruolo.')}</div>
        <div>{error.status === 404 ? t('Questo punto decisionale non esiste o non è tra quelli che puoi vedere.') : t('Il dettaglio dei punti decisionali non è disponibile per il tuo ruolo: trovi il quadro in «Sorveglianza umana».')}</div>
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

const STEP_INTRO: Record<string, string> = {
  identify: t('Rispondi alle domande qui sotto e conferma quanto è delicata la decisione.'),
  design: t('Indica chi esamina i casi, come lo fa e chi può fermare la decisione.'),
  conditions: t('Verifica che chi controlla abbia competenza, potere di decidere, tempo e un modo di lasciare traccia.'),
  approval: t('Il controllo è pronto: lo approva chi non l’ha progettato né verificato.'),
};

/** Pagina di un punto decisionale (§7.3): prossimo passo, passo in corso, come è definito, se è operante, azioni, storia. */
export function DecisionPointPage() {
  const { pointId } = useParams();
  // cambiando utente o punto la pagina riparte da zero: nessun esito o dialogo dell'utente precedente
  return (
    <ResetPerViewer ids={[pointId]}>
      <DecisionPointView />
    </ResetPerViewer>
  );
}

function DecisionPointView() {
  const sn = useShortNameOf();
  const { pointId } = useParams();
  const q = useDecisionPoint(pointId);
  const active = useActiveModules();
  const [recording, setRecording] = useState(false);
  const [reporting, setReporting] = useState(false);
  const me = useMe();
  // G1: da «Carica i dati di novembre» si arriva con il modulo dei numeri già aperto (come «?valuta=1» per la valutazione)
  const [params] = useSearchParams();
  const autoRecord = useRef(false);
  const canRecord = q.data?.permissions.canRecordMetrics;
  useEffect(() => {
    if (params.get('carica') !== '1' || autoRecord.current || !canRecord) return;
    autoRecord.current = true;
    setRecording(true);
  }, [params, canRecord]);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento del punto decisionale…')} />;
  if (q.isError)
    return (
      <div className="inc-page">
        <nav aria-label={t('Percorso')} className="small muted"><Link to="/sorveglianza">{t('Sorveglianza umana')}</Link></nav>
        <h1 className="page-title">{t('Punto decisionale')}</h1>
        <PointError error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const p = q.data;
  const ns = p.nextStep;
  const wf = p.workflow;
  const step = wf?.steps.find((s) => s.state === 'current')?.key ?? null;
  const stepTask = ns?.primaryAction?.kind === 'open_step' ? ns.primaryAction.taskId : null;
  const recordPeriod = ns?.primaryAction?.kind === 'record_metrics' ? ns.primaryAction.period : p.nextUpload?.period ?? null;
  // G1: l'allarme dei tempi d'esame in parole comuni (le altre frasi restano quelle del server)
  const last = p.periods[0] ?? null;
  const plainAlarm =
    ns?.primaryAction?.kind === 'open_task' && p.status === 'approved' && last?.signals.some((s) => s.key === 'review_time' && s.level === 'alarm') && last.medianReviewSeconds !== null && p.minReviewSeconds !== null
      ? t('Una persona dovrebbe ricontrollare le decisioni di questo sistema, ma nei dati di {period} un esame dura in media {median} secondi, mentre ne servirebbero almeno {min}. Guarda i numeri qui sotto e scrivi la tua valutazione: conviene fermare questa decisione automatica o lasciarla attiva?', { period: periodText(last.period), median: last.medianReviewSeconds, min: p.minReviewSeconds })
      : null;
  // G2: chi arriva per descrivere o scegliere il controllo trova una frase guida e un solo pulsante
  const guided = (step === 'identify' || step === 'design') && ns?.primaryAction?.kind === 'open_step';
  const editing =
    (step === 'identify' && p.permissions.canEditIdentify) || (step === 'design' && p.permissions.canEditDesign) || (step === 'conditions' && p.permissions.canAssess);

  return (
    <div className="inc-page ovs-page">
      <StatusHeader
        crumbs={<><Link to="/sorveglianza">{t('Sorveglianza umana')}</Link> / <Link to={`/sistemi/${p.systemId}`}>{(sn(p.systemId, p.systemName, p.systemShortName) || t('Impiego'))}</Link> / <span aria-current="page">{p.name}</span></>}
        badge={headerBadges(p)}
        title={p.name}
        status={(guided && step && step === 'identify' ? t('Il sistema prende o prepara decisioni che riguardano delle persone. Per metterle sotto controllo rispondi a poche domande su questa: dove nasce, chi ne subisce l’effetto e quanto è delicata.') : guided ? t('La decisione è descritta. Ora indica chi la ricontrolla, in che modo e chi può fermare tutto se serve.') : null) ?? plainAlarm ?? (ns ? (toneOf(ns) === 'you' && !/^(Tocca a te|Your turn)/i.test(ns.heading) ? <><strong>{ns.heading}.</strong> {ns.sentence}</> : ns.sentence) : t('Decisione di {name}.', { name: sn(p.systemId, p.systemName, p.systemShortName) || t('questo impiego') }))}
        actor={
          ns
            ? nextActor(ns.heading, toneOf(ns) === 'you', toneOf(ns) === 'you' ? null : t('tu non devi fare niente: ti avvisiamo quando serve un tuo passo.'), ns.primaryAction?.kind === 'open_step' ? t('compilare il passo qui sotto') : ns.primaryAction?.label)
            : { who: 'none', label: t('Niente da fare adesso') }
        }
        action={
          ns?.primaryAction && ns.primaryAction.kind !== 'open_step' ? (
            <MainAction ns={ns} onRecord={() => setRecording(true)} />
          ) : ns?.primaryAction?.kind === 'open_step' ? (
            <a className="btn btn--primary btn--cta" href="#passo">{step === 'design' ? t('Scegli come controllarla') : t('Rispondi alle domande')}</a>
          ) : undefined
        }
      >
        <p className="small muted">
          {[guided ? minutesText(10) : null, p.categoryLabel, t('decisione di {name}', { name: sn(p.systemId, p.systemName, p.systemShortName) || t('questo impiego') }), p.systemOwnerName ? t('responsabile {name}', { name: p.systemOwnerName }) : null, ns?.dueDate ? t('entro il {date}', { date: longDate(ns.dueDate) }) : null].filter(Boolean).join(' · ')}
        </p>
      </StatusHeader>

      {wf && step && (
        <section className="card ovs-section" aria-labelledby="ovs-step-h" id="passo" tabIndex={-1}>
          <Stepper steps={wf.steps as WorkflowStep[]} label={t('Passi per mettere la decisione sotto controllo')} currentStep={wf.currentStep} currentText={ns?.primaryAction ? t('Tocca a te: questo passo') : t('In corso')} />
          <h2 id="ovs-step-h" className="card__title" style={{ marginTop: 12 }}>
            {t('Passo {n}:', { n: wf.currentStep })} {wf.steps.find((s) => s.key === step)?.label}
          </h2>
          <p className="ovs-tight">{STEP_INTRO[step]}</p>
          {step === 'identify' && p.permissions.canEditIdentify && <IdentifyStep p={p} taskId={stepTask} />}
          {step === 'design' && p.permissions.canEditDesign && <DesignStep p={p} taskId={stepTask} />}
          {step === 'conditions' && p.permissions.canAssess && <ConditionsStep p={p} taskId={stepTask} />}
          {step === 'approval' && ns && isApproverMissing(ns) && <ApproverMissing p={p} ns={ns} isCaio={me.data?.role === 'caio'} />}
          {!editing && !(step === 'approval' && isApproverMissing(ns)) && <p className="muted" style={{ marginBottom: 0 }}>{step === 'approval' ? t('La decisione si prende in «Le mie attività» di chi approva.') : t('Questo passo lo fa un’altra persona: qui sotto vedi com’è adesso.')}</p>}
        </section>
      )}

      {p.status !== 'approved' && p.effectiveness?.outcome && <section className="card ovs-section" aria-label={t('Verifica indipendente')}><EffectivenessLine p={p} /></section>}
      {p.status === 'approved' && <Operating p={p} onRecord={() => setRecording(true)} onReport={() => setReporting(true)} canReport={!!active?.has('incidents')} recordInBox={ns?.primaryAction?.kind === 'record_metrics'} />}

      {!editing && <Defined p={p} />}
      {step !== 'conditions' && <AssessmentSummary p={p} />}

      {p.actions.length > 0 && (
        <section className="card ovs-section" aria-labelledby="ovs-act-h">
          <h2 id="ovs-act-h" className="card__title">{t('Azioni collegate')}</h2>
          <ul className="plain-list">
            {p.actions.map((a) => (
              <li key={a.id}>
                <Link to={`/azioni/${a.id}`}>{a.title}</Link>
                <span className="small muted"> · {a.statusLabel ?? a.status}{a.ownerName ? ` · ${a.ownerName}` : ''}{a.dueDate ? ` · ${t('entro il {date}', { date: mediumDate(a.dueDate) })}` : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {p.versions.length > 0 && (
        <details className="collapsible">
          <summary>{t('Versioni approvate')} <span className="inc-details__hint">{p.versions.length}</span></summary>
          <ul className="plain-list">
            {p.versions.map((v) => (
              <li key={v.version}>{t('Versione {n}', { n: v.version })}{v.approvedAt ? `, ${t('approvata il {date}', { date: longDate(v.approvedAt) })}` : ''}{v.approvedByName ? ` ${t('da {name}', { name: v.approvedByName })}` : ''}</li>
            ))}
          </ul>
        </details>
      )}

      <details className="collapsible">
        <summary>{t('Storia')} <span className="inc-details__hint">{t('chi ha fatto che cosa, e perché')}</span></summary>
        {p.history.length === 0 ? (
          <p className="muted">{t('Nessun fatto registrato.')}</p>
        ) : (
          <ul className="ovs-history">
            {p.history.map((h, i) => (
              <li key={`${h.occurredAt}-${i}`}>
                <span className="small muted">{mediumDate(h.occurredAt)}{h.actorName ? ` · ${h.actorName}` : ''}</span>
                <span>{historyText(h)}</span>
                {h.rationale && <span className="small muted">«{h.rationale}»</span>}
              </li>
            ))}
          </ul>
        )}
      </details>

      {recording && (
        <MetricsDialog
          pointId={p.id}
          pointName={p.name}
          pointCode={p.code}
          systemId={p.systemId}
          period={recordPeriod}
          minReviewSeconds={p.minReviewSeconds}
          timeBasisRegistered={p.timeDataBasis.registered}
          onClose={() => setRecording(false)}
        />
      )}
      {reporting && <ReportDialog systemId={p.systemId} onClose={() => setReporting(false)} />}
    </div>
  );
}

