import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useBoardFallbacks, useOversightOverview, type Overview, type OverviewTodo } from '../../api/oversight';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { Term } from '../../components/Term';
import { StatusHeader } from '../../components/StatusHeader';
import { WhyItMatters } from '../../components/WhyItMatters';
import { dayCountdown } from '../../lib/countdown';
import { longDate, mediumDate, afterText } from '../../lib/format';
import { NewPointDialog, TimeBasisDialog } from './PointDialogs';
import { InternalPolicyDialog, policyUpdatedText } from './InternalPolicy';
import { PointList, PrivacyNote } from './OversightShared';
import { LEVEL_TEXT, periodText } from './oversightText';
import { formatNumber, t, tp } from '../../i18n';

/** Dove porta una cosa da fare; null = si apre qui (finestra «Indica una decisione»). */
function todoTarget(td: OverviewTodo): { to: string | null; label: string } {
  if (td.kind === 'create_point') return { to: null, label: t('Indica una decisione') };
  if (td.kind === 'early_verification' && td.engagementId) return { to: `/verifiche/incarichi/${td.engagementId}`, label: t('Apri la verifica') };
  if (td.kind === 'early_verification' && td.actionId) return { to: `/azioni/${td.actionId}`, label: t('Apri la verifica') };
  if (td.kind === 'oversight_approval' && td.taskId) return { to: `/attivita/${td.taskId}`, label: t('Apri la decisione') };
  if (td.kind === 'oversight_alarm' && td.taskId) return { to: `/attivita/${td.taskId}?valuta=1`, label: t('Registra la tua valutazione') };
  if (td.kind === 'oversight_metrics') return { to: td.pointId ? `/sorveglianza/punti/${td.pointId}` : null, label: t('Carica i dati') };
  return { to: td.pointId ? `/sorveglianza/punti/${td.pointId}` : null, label: t('Apri') };
}

/** Riserva del «dopo» per tipo di attività: dal 0.10.0 lo dà il server (`todo[].whatHappensNext`). */
const AFTER_TODO: Record<string, string> = {
  create_point: t('si descrive come una persona controlla quella decisione, poi il controllo va approvato'),
  early_verification: t('si capisce se il controllo umano funziona davvero, prima che il problema si allarghi'),
  oversight_approval: t('il controllo diventa la regola per chi esamina le decisioni'),
  oversight_alarm: t('la tua valutazione decide se servono correzioni o una verifica'),
  oversight_metrics: t('con i dati si vede se chi esamina controlla davvero o approva e basta'),
};

function TodoRow({ td, onCreate }: { td: OverviewTodo; onCreate: (td: OverviewTodo) => void }) {
  const sn = useShortNameOf();
  const due = dayCountdown(td.dueDate);
  const target = todoTarget(td);
  const title = td.pointName ? `${td.heading} · ${td.pointName}` : td.heading;
  const body = (
    <>
      <span className="inc-row__title">{title}</span>
      <span className="ven-row__sentence">
        <strong>{t('Tocca a te: {what}.', { what: `${target.label.charAt(0).toLowerCase()}${target.label.slice(1)}` })}</strong> {t('Perché: {why}.', { why: td.sentence.replace(/\.?\s*$/, '') })}
        {(() => { const a = afterText(td.whatHappensNext, AFTER_TODO[td.kind]); return a ? ` ${a}` : ''; })()}
      </span>
      {td.systemName && <span className="inc-row__state">{sn(td.systemId, td.systemName, td.systemShortName)}</span>}
      <span className="inc-row__go" aria-hidden="true">{target.label} →</span>
    </>
  );
  return (
    <li className="inc-row">
      {target.to ? (
        <Link to={target.to} className="inc-row__link" aria-label={`${title}: ${target.label}`}>{body}</Link>
      ) : (
        <button type="button" className="inc-row__link ovs-rowbtn" onClick={() => onCreate(td)} aria-label={`${title}: ${target.label}`}>{body}</button>
      )}
      {td.dueDate && due && <span className={`inc-row__due${due.overdue ? ' is-overdue' : due.urgent ? ' is-urgent' : ''}`}>{t('entro il {date}', { date: mediumDate(td.dueDate) })}</span>}
    </li>
  );
}

/**
 * sorv-0.3.1 (T-195): controlli approvati dal vertice al posto del CAIO negli ultimi 12 mesi. Sono i dati del rapporto
 * al vertice: un segnale sull'organizzazione (il CAIO progetta spesso ciò che dovrebbe approvare), non su una persona.
 */
function BoardFallbacksBox() {
  const sn = useShortNameOf();
  const q = useBoardFallbacks();
  if (!q.data || q.data.byBoard === 0) return null;
  const b = q.data;
  return (
    <details className="collapsible">
      <summary>{t('Approvati dal vertice al posto del CAIO')} <span className="inc-details__hint">{t('{n} su {total}', { n: b.byBoard, total: b.approvals })}{b.periodFrom ? ` ${t('dal {date}', { date: mediumDate(b.periodFrom) })}` : t(', ultimi 12 mesi')}</span></summary>
      {b.sentence && <p className="small">{b.sentence}</p>}
      <ul className="plain-list small">
        {b.cases.map((c) => (
          <li key={c.versionId}>
            {c.approvedAt ? `${mediumDate(c.approvedAt)} · ` : ''}<Link to={`/sorveglianza/punti/${c.decisionPointId}`}>{c.name}</Link>
            {c.version ? ` (${t('versione {n}', { n: c.version })})` : ''}{c.systemName ? ` · ${sn(c.systemId, c.systemName, c.systemShortName)}` : ''}{c.approvedByName ? ` · ${t('approvato da {name}', { name: c.approvedByName })}` : ''}
            {c.reasonLabel ? <span className="muted"> · {t('perché {reason}', { reason: c.reasonLabel })}</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Indicators({ o }: { o: Overview }) {
  return (
    <details className="collapsible">
      <summary>{t('Indicatori')} <span className="inc-details__hint">{t('per il quadro d’insieme, non sono obiettivi')}</span></summary>
      <ul className="plain-list">
        {o.indicators.map((i) => (
          <li key={i.code}>
            {i.label}:{' '}
            <strong>
              {i.code === 'I-SOR-4'
                ? `${i.numerator ?? 0} · ${i.value ?? 0}`
                : i.value !== null
                  ? `${formatNumber(i.value)}%`
                  : t('{n} su {total}', { n: i.numerator ?? 0, total: i.denominator ?? 0 })}
            </strong>
            {i.value !== null && i.denominator !== null && i.code !== 'I-SOR-4' && <span className="small muted"> ({t('{n} su {total}', { n: i.numerator ?? 0, total: i.denominator })})</span>}
            {i.note && <div className="small muted">{i.note}</div>}
          </li>
        ))}
      </ul>
      <p className="small muted">{t('Nessuna classifica e nessun dato per persona: gli indicatori contano decisioni e impieghi, non chi li esamina.')}</p>
    </details>
  );
}

function Thresholds({ o }: { o: Overview }) {
  const th = o.thresholds;
  const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
  return (
    <details className="collapsible">
      <summary>{t('Quando scatta un segnale')} <span className="inc-details__hint">{t('soglie in uso')}</span></summary>
      <ul className="plain-list small">
        <li><strong>{t('Allarme')}</strong> {t('se il tempo mediano d’esame è sotto il minimo stimato;')} <strong>{t('da tenere d’occhio')}</strong> {t('se lo supera di poco')}{th.timeAttentionFactor !== null ? ` ${t('(meno del {pct}%)', { pct: Math.round((th.timeAttentionFactor - 1) * 100) })}` : ''}.</li>
        <li><strong>{t('Allarme')}</strong> {t('se gli esiti cambiati sono meno del {pct} degli errori noti del sistema;', { pct: pct(th.deviationAlarmShare) })} <strong>{t('da tenere d’occhio')}</strong> {t('sotto il {pct}', { pct: pct(th.deviationAttentionShare) })}.</li>
        <li><strong>{t('Allarme')}</strong> {t('se una decisione di categoria A o D è presa senza esame.')}</li>
        <li><strong>{t('Da tenere d’occhio')}</strong> {t('se i casi incerti sono corretti meno di quelli ordinari.')}</li>
      </ul>
      {th.note && <p className="small muted">{th.note}</p>}
    </details>
  );
}

function TimeBasis({ o, onRegister }: { o: Overview; onRegister: () => void }) {
  const b = o.timeDataBasis;
  return (
    <details className="collapsible" open={!b.registered && o.permissions.canRegisterTimeBasis}>
      <summary>
        {t('Dati sui tempi d’esame')}
        <span className="inc-details__hint">{b.registered ? t('base registrata') : t('base non registrata')}</span>
      </summary>
      {b.registered ? (
        <p className="small">
          {t('Base registrata')}{b.registeredByName ? ` ${t('da {name}', { name: b.registeredByName })}` : ''}{b.registeredAt ? ` ${t('il {date}', { date: longDate(b.registeredAt) })}` : ''}: «{b.documentTitle ?? t('documento')}»
          {b.workersInformedAt ? `, ${t('persone informate il {date}', { date: longDate(b.workersInformedAt) })}` : ''}.
        </p>
      ) : (
        <p className="small">{t('Senza una base registrata i tempi d’esame non si caricano: gli altri numeri sì.')}</p>
      )}
      {b.purposeStatement && <p className="small muted">{b.purposeStatement}.</p>}
      {o.permissions.canRegisterTimeBasis && (
        <button type="button" className="btn btn--sm" onClick={onRegister}>{b.registered ? t('Sostituisci la base') : t('Registra la base')}</button>
      )}
    </details>
  );
}

/**
 * Policy interna (D2, sorv-0.2.1): impieghi messi nel perimetro per scelta dell'organizzazione. Si legge dal blocco
 * `internalPolicy` della panoramica (null per chi non ha la lettura piena: allora il riquadro non c'è); il pulsante
 * dipende dal permesso calcolato dal server (`canEditInternalPolicy`).
 */
function InternalPolicyBox({ o, onEdit }: { o: Overview; onEdit: () => void }) {
  const sn = useShortNameOf();
  const policy = o.internalPolicy;
  if (!policy) return null;
  const canEdit = o.permissions.canEditInternalPolicy;
  const n = policy.systems.length;
  const updated = policyUpdatedText(policy);
  return (
    <details className="collapsible">
      <summary>
        {t('Policy interna')}
        <span className="inc-details__hint">{n === 0 ? t('nessun impiego in più') : tp('{count} impiego|{count} impieghi', n)}</span>
      </summary>
      <p className="small">
        {n === 0
          ? t('La sorveglianza vale per gli impieghi che incidono su persone o sono ad alto rischio. L’organizzazione non ne ha aggiunti altri.')
          : <>{t('Oltre agli impieghi che incidono su persone o sono ad alto rischio, l’organizzazione chiede la sorveglianza anche su:')} <strong>{policy.systems.map((s) => (s.requiredBecause && s.requiredBecause !== 'internal_policy' ? `${sn(s.id, s.name)} (${t('già nel perimetro per legge')})` : sn(s.id, s.name))).join(', ')}</strong>.</>}
      </p>
      {policy.note && <p className="small ovs-tight">{t('Perché:')} «{policy.note}»</p>}
      {updated && <p className="small muted ovs-tight">{updated}</p>}
      {canEdit ? (
        <button type="button" className="btn btn--sm" onClick={onEdit}>{t('Modifica la policy')}</button>
      ) : (
        <p className="small muted ovs-tight">{t('La possono cambiare il CAIO e Compliance.')}</p>
      )}
    </details>
  );
}

/** «Sorveglianza umana» (§7.1): che cosa chiede la mia attenzione; sotto, gli impieghi per livello. */
export function OversightPage() {
  const sn = useShortNameOf();
  const q = useOversightOverview();
  const me = useMe();
  const [creating, setCreating] = useState<{ systemId: string; systemName: string | null } | null>(null);
  const [basisOpen, setBasisOpen] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);

  const header = (lead: ReactNode | null, actor: Parameters<typeof StatusHeader>[0]['actor'] = { who: 'none', label: t('Sto leggendo la situazione') }) => (
    <StatusHeader
      title={t('Sorveglianza umana')}
      status={lead ?? t('Dove una persona controlla le decisioni dell’AI sulle persone, e se il controllo è reale.')}
      actor={actor}
    />
  );

  if (q.isPending) return <div className="inc-page">{header(null)}<Loading label={t('Caricamento della sorveglianza…')} /></div>;
  if (q.isError && q.error instanceof ApiError && q.error.status === 403)
    return (
      <div className="inc-page">
        {header(null, { who: 'none', label: t('Niente da fare qui per il tuo ruolo'), meanwhile: <>{t('trovi le tue cose da fare in')} <Link to="/attivita">{t('Le mie attività')}</Link>.</> })}
        <div role="alert" className="state state--error">
          <div className="state__title">{t('Non disponibile per il tuo ruolo.')}</div>
          <div>{t('La sorveglianza umana la seguono CAIO, Compliance, i responsabili degli impieghi, Security, l’auditor e il vertice.')}</div>
        </div>
      </div>
    );
  if (q.isError) return <div className="inc-page">{header(null, { who: 'none', label: t('Non riesco a leggere la sorveglianza'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') })}<ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  const o = q.data;
  const first = o.todo[0];
  const alarms = o.systems.filter((s) => s.level === 'alarm').length;
  const lead = o.todo.length
    ? tp('Una cosa tocca a te: ogni riga dice che cosa fare, perché e che cosa succede dopo.|{count} cose toccano a te: ogni riga dice che cosa fare, perché e che cosa succede dopo.', o.todo.length)
    : alarms
      ? <>{alarms === 1 ? t('Un ') : `${alarms} `}<Term k="impiego">{alarms === 1 ? t('impiego') : t('impieghi')}</Term>{alarms === 1 ? t(' ha un allarme') : t(' hanno un allarme')}{t(': se ne occupa chi è indicato.')}</>
      : <>{t('Su tutti gli')} <Term k="impiego">{t('impieghi')}</Term> {t('il controllo umano è in regola o non chiede niente a te.')}</>;
  const firstTarget = first ? todoTarget(first) : null;
  const canOpen = o.permissions.canOpenPoints;

  return (
    <div className="inc-page ovs-page">
      <StatusHeader
        title={t('Sorveglianza umana')}
        status={lead}
        actor={
          first && firstTarget
            ? { who: 'you', does: `${firstTarget.label.charAt(0).toLowerCase()}${firstTarget.label.slice(1)}${first.systemName ? ` (${sn(first.systemId, first.systemName, first.systemShortName)})` : ''}` }
            : { who: 'none', label: t('Niente da fare per te sulla sorveglianza'), meanwhile: t('ti avvisiamo quando un impiego chiede un tuo passo.') }
        }
        action={
          first && firstTarget ? (
            firstTarget.to ? (
              <Link className="btn btn--primary btn--cta" to={firstTarget.to}>{firstTarget.label}</Link>
            ) : (
              <button type="button" className="btn btn--primary btn--cta" onClick={() => first.systemId && setCreating({ systemId: first.systemId, systemName: first.systemName && sn(first.systemId, first.systemName, first.systemShortName) })}>{firstTarget.label}</button>
            )
          ) : undefined
        }
      />
      <WhyItMatters
        why={t('Quando un sistema AI propone decisioni che toccano persone, una persona deve poterle capire, correggere o fermare. Se approva sempre in pochi secondi, il controllo esiste solo sulla carta.')}
        example={t('Chi esamina i CV scartati dal sistema ne guarda uno ogni tre secondi e non cambia mai l’esito: è un segnale d’allarme.')}
        law={t('AI Act, art. 14 (sorveglianza umana) e art. 26 (obblighi di chi usa sistemi ad alto rischio)')}
        checkWithLawyer
      />

      {o.systems.length === 0 ? (
        <EmptyState title={t('Nessun impiego richiede la sorveglianza umana.')}>
          {t('Serve quando un impiego incide su persone o è ad alto rischio. Quando ne registrerete uno, comparirà qui: intanto puoi aprire il')} <Link to="/sistemi">{t('registro degli impieghi')}</Link>.
        </EmptyState>
      ) : (
        <>
          {o.todo.length > 0 && (
            <section className="inc-todo has-items" aria-labelledby="ovs-todo-h">
              <h2 id="ovs-todo-h" className="card__title">{t('Da fare per te')}</h2>
              <ul className="inc-list" aria-label={t('Da fare per te')}>
                {o.todo.map((td, i) => (
                  <TodoRow key={`${td.kind}-${td.taskId ?? td.actionId ?? td.systemId}-${i}`} td={td} onCreate={(x) => x.systemId && setCreating({ systemId: x.systemId, systemName: x.systemName && sn(x.systemId, x.systemName, x.systemShortName) })} />
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="ovs-sys-h">
            <h2 id="ovs-sys-h" className="eyebrow">{t('Impieghi sotto sorveglianza')}{o.period ? ` · ${t('dati di {period}', { period: periodText(o.period) })}` : ''}</h2>
            <ul className="ovs-systems">
              {o.systems.filter((s) => s.level !== 'ok').map((s) => (
                <li key={s.systemId} className={`card ovs-sys ovs-sys--${s.level}`}>
                  <div className="ovs-sys__head">
                    <Link to={`/sistemi/${s.systemId}`} className="ovs-sys__name">{(sn(s.systemId, s.systemName, s.systemShortName) || t('Impiego'))}</Link>
                    <span className={`ovs-level ovs-level--${s.level}`}>{LEVEL_TEXT[s.level]}</span>
                  </div>
                  <p className="ovs-sys__sentence">{s.sentence}</p>
                  <p className="small muted ovs-tight">
                    {t('Serve perché {reason}', { reason: s.requiredBecauseLabel ?? t('incide su persone') })}{s.ownerName ? ` · ${t('responsabile {name}', { name: s.ownerName })}` : ''}
                    {s.nextUpload ? ` · ${t('dati di {period} entro il {date}', { period: periodText(s.nextUpload.period), date: longDate(s.nextUpload.dueDate) })}` : ''}
                  </p>
                  {s.points.length > 0 && <PointList points={s.points} canOpen={canOpen} />}
                </li>
              ))}
            </ul>
            {o.systems.some((s) => s.level === 'ok') && (
              <details className="collapsible">
                <summary>{t('In regola')} ({o.systems.filter((s) => s.level === 'ok').length})</summary>
                <ul className="ovs-systems">
                  {o.systems.filter((s) => s.level === 'ok').map((s) => (
                    <li key={s.systemId} className={`card ovs-sys ovs-sys--${s.level}`}>
                      <div className="ovs-sys__head">
                        <Link to={`/sistemi/${s.systemId}`} className="ovs-sys__name">{(sn(s.systemId, s.systemName, s.systemShortName) || t('Impiego'))}</Link>
                        <span className={`ovs-level ovs-level--${s.level}`}>{LEVEL_TEXT[s.level]}</span>
                      </div>
                      <p className="ovs-sys__sentence">{s.sentence}</p>
                      {s.points.length > 0 && <PointList points={s.points} canOpen={canOpen} />}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <Indicators o={o} />
          {['caio', 'compliance', 'security', 'auditor', 'board'].includes(me.data?.role ?? '') && <BoardFallbacksBox />}
          <Thresholds o={o} />
          <TimeBasis o={o} onRegister={() => setBasisOpen(true)} />
          <InternalPolicyBox o={o} onEdit={() => setPolicyOpen(true)} />
          <PrivacyNote />
        </>
      )}
      {o.systems.length === 0 && <InternalPolicyBox o={o} onEdit={() => setPolicyOpen(true)} />}

      {creating && <NewPointDialog systemId={creating.systemId} systemName={creating.systemName} onClose={() => setCreating(null)} />}
      {policyOpen && <InternalPolicyDialog overview={o} onClose={() => setPolicyOpen(false)} />}
      {basisOpen && <TimeBasisDialog current={{ registered: o.timeDataBasis.registered, documentTitle: o.timeDataBasis.documentTitle, workersInformedAt: o.timeDataBasis.workersInformedAt }} onClose={() => setBasisOpen(false)} />}
    </div>
  );
}
