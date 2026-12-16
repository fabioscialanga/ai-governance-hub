import { useState, type ReactNode } from 'react';
import { Announce } from '../../components/Announce';
import { Link, useLocation, useNavigate } from 'react-router';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useAuditOverview, useBoardDecisions, useGeneratePlan, type AuditAction, type AuditOverview, type AuditTodo } from '../../api/assurance';
import { ErrorState, Loading } from '../../components/States';
import { Term } from '../../components/Term';
import { StatusHeader } from '../../components/StatusHeader';
import { WhyItMatters } from '../../components/WhyItMatters';
import { dayCountdown } from '../../lib/countdown';
import { mediumDate } from '../../lib/format';
import { ActionLink, CoverageLine, EngagementList, FindingList, StartEngagementDialog } from './AssuranceShared';
import { auditError, auditHref } from './assuranceText';

import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
function TodoRow({ t: item, onLocal }: { t: AuditTodo; onLocal: (t: AuditTodo) => void }) {
  const sn = useShortNameOf();
  const due = dayCountdown(item.dueDate);
  const href = auditHref(item.action);
  const label = item.action?.label ?? t('Apri');
  const body = (
    <>
      <span className="inc-row__title">{item.heading}</span>
      <span className="ven-row__sentence">{item.sentence}</span>
      {item.systemName && <span className="inc-row__state">{sn(null, item.systemName, item.systemShortName)}{item.waiting ? t(' · in attesa di altri: tu non devi fare niente') : ''}</span>}
      {!item.waiting && <span className="inc-row__go" aria-hidden="true">{label} →</span>}
    </>
  );
  return (
    <li className="inc-row">
      {href ? (
        <Link to={href} className="inc-row__link" aria-label={`${item.heading}: ${label}`}>{body}</Link>
      ) : (
        <button type="button" className="inc-row__link ovs-rowbtn" onClick={() => onLocal(item)} aria-label={`${item.heading}: ${label}`}>{body}</button>
      )}
      {item.dueDate && due && <span className={`inc-row__due${item.overdue || due.overdue ? ' is-overdue' : due.urgent ? ' is-urgent' : ''}`}>{item.overdue ? t('scaduto il') : t('entro il')} {mediumDate(item.dueDate)}</span>}
    </li>
  );
}

function Indicators({ o }: { o: AuditOverview }) {
  return (
    <details className="collapsible">
      <summary>{t('Indicatori')} <span className="inc-details__hint">{t('per il quadro d’insieme, non sono obiettivi')}</span></summary>
      <ul className="plain-list">
        {o.indicators.map((i) => (
          <li key={i.code}>
            {i.label}: <strong>{i.denominator !== null ? t('{n} su {total}', { n: i.numerator ?? 0, total: i.denominator }) : i.numerator ?? 0}</strong>
            {i.note && <div className="small muted">{i.note}</div>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Oggetto della decisione senza codici interni (VER-…, AZ-…): restano le parole. */
const plainSubject = (s: string) => s.replace(/\s*\(?\b[A-Z]{2,5}-\d{4}-\d+\b\)?/g, '').trim() || s;

/**
 * audit-0.5.0 (T-195): quante decisioni ha preso il vertice al posto del CAIO negli ultimi 12 mesi. Un numero alto
 * dice che il CAIO è spesso in conflitto: un segnale sull'organizzazione, non su una persona.
 */
function BoardDecisionsBox() {
  const sn = useShortNameOf();
  const q = useBoardDecisions();
  if (!q.data || q.data.count === 0) return null;
  const b = q.data;
  return (
    <details className="collapsible">
      <summary>{t('Decisioni prese dal vertice al posto del CAIO')} <span className="inc-details__hint">{b.count}{b.periodFrom ? ` ${t('dal {date}', { date: mediumDate(b.periodFrom) })}` : t(' negli ultimi 12 mesi')}</span></summary>
      {b.sentence && <p className="small">{b.sentence}</p>}
      <ul className="plain-list small">
        {b.byKind.filter((k) => k.total > 0 || k.count > 0).map((k) => (
          <li key={k.kind}>{k.label}: <strong>{k.count}</strong>{k.total ? ` ${t('su {total}', { total: k.total })}` : ''}</li>
        ))}
      </ul>
      {b.items.length > 0 && (
        <ul className="plain-list small">
          {b.items.map((i, n) => {
            const href = i.engagementId ? `/verifiche/incarichi/${i.engagementId}` : i.findingId ? `/verifiche/rilievi/${i.findingId}` : null;
            return (
              <li key={`${i.kind}-${n}`}>
                {i.at ? `${mediumDate(i.at)} · ` : ''}{i.kindLabel ?? i.kind}{i.systemName ? ` · ${sn(i.systemId, i.systemName, i.systemShortName)}` : ''}: {href ? <Link to={href}>{plainSubject(i.subject)}</Link> : plainSubject(i.subject)}
                {i.byName ? ` (${i.byName})` : ''}{i.why ? <span className="muted"> · {i.why}</span> : null}
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}

/** «Verifiche indipendenti» (§7.1): che cosa tocca a me; poi piano e copertura, verifiche in corso, rilievi aperti. */
export function AuditPage() {
  const q = useAuditOverview();
  const generate = useGeneratePlan();
  const navigate = useNavigate();
  const me = useMe();
  const [starting, setStarting] = useState<AuditTodo | null>(null);
  // messaggio lasciato da un'altra pagina (per esempio dopo il rifiuto di un invito)
  const notice = (useLocation().state as { notice?: string } | null)?.notice ?? null;

  const header = (lead: ReactNode | null, action?: ReactNode, actor?: Parameters<typeof StatusHeader>[0]['actor']) => (
    <StatusHeader
      title={t('Verifiche indipendenti')}
      status={lead ?? t('Chi non ha costruito né gestito un impiego controlla che le regole funzionino davvero.')}
      actor={actor ?? { who: 'none', label: t('Sto controllando che cosa serve…') }}
      action={action}
    />
  );

  if (q.isPending) return <div className="inc-page">{header(null)}<Loading label={t('Caricamento delle verifiche…')} /></div>;
  if (q.isError) {
    const forbidden = (q.error as { status?: number }).status === 403;
    return (
      <div className="inc-page">
        {header(
          null,
          undefined,
          forbidden
            ? { who: 'none', label: t('Niente da fare qui per il tuo ruolo'), meanwhile: <>{t('trovi le tue cose da fare in')} <Link to="/attivita">{t('Le mie attività')}</Link>.</> }
            : { who: 'none', label: t('Non riesco a leggere le verifiche'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') },
        )}
        {forbidden ? (
          <div role="alert" className="state state--error">
            <div className="state__title">{t('Non disponibile per il tuo ruolo.')}</div>
            <div>{t('Le verifiche indipendenti le seguono auditor, CAIO, Compliance, Security, i responsabili degli impieghi e il vertice.')}</div>
          </div>
        ) : (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        )}
      </div>
    );
  }
  const o = q.data;
  const mine = o.todo.filter((t) => !t.waiting);
  const lead = mine.length
    ? tx('{count} sulle <term>verifiche</term>: ogni riga qui sotto dice che cosa, perché e porta dove si fa.', { count: tp('Hai una cosa da fare|Hai {count} cose da fare', mine.length), term: (c) => <Term k="verifica">{c}</Term> })
    : o.nextStep?.sentence ?? t('Le verifiche vanno avanti senza di te: qui vedi come procedono.');
  const first = o.nextStep?.primaryAction ?? null;
  const onLocal = (a: AuditAction | null, t?: AuditTodo) => {
    if (a?.kind === 'start_early' && t) setStarting(t);
    if (a?.kind === 'generate_plan') generate.mutate(new Date().getFullYear() + 1, { onSuccess: (p) => p.id && navigate(`/verifiche/piano/${p.id}`) });
  };
  const firstTodo = mine[0];
  const role = me.data?.role ?? '';
  // audit-0.3.0 (T-185): il vertice vede i rilievi su cui può accettare il rischio (o su cui ha deciso)
  const boardFindings = role === 'board' ? o.findings.filter((f) => f.canOpen) : [];
  const awaitingBoard = boardFindings.filter((f) => f.status === 'awaiting_decision');
  // audit-0.4.0: il registro lo apre chiunque (gli altri ruoli vedono ciò che li riguarda o su cui decidono)
  const readsAllInvolvements = ['caio', 'compliance', 'security', 'auditor'].includes(role);
  const cancelledCount = o.closedEngagements.filter((e) => e.status === 'cancelled').length;

  return (
    <div className="inc-page aud-page">
      {header(
        lead,
        first ? <ActionLink a={first} onLocal={(a) => onLocal(a, firstTodo)} /> : undefined,
        firstTodo
          ? { who: 'you', does: `${firstTodo.heading.replace(/^(Tocca a te|Your turn)\s*:?\s*/i, '').charAt(0).toLowerCase()}${firstTodo.heading.replace(/^(Tocca a te|Your turn)\s*:?\s*/i, '').slice(1)}` }
          : { who: 'none', label: t('Niente da fare per te adesso'), meanwhile: t('ti avvisiamo quando una verifica ha bisogno di te.') },
      )}
      {notice && <Announce text={notice} className="notice" />}
      <WhyItMatters
        why={t('Una verifica indipendente controlla, con prove, che le regole sull’uso dell’AI funzionino davvero. La fa chi non ha costruito né gestito l’impiego: così il giudizio è credibile anche per chi sta fuori (vertice, clienti, autorità).')}
        example={t('Un auditor controlla un campione di decisioni prese con l’aiuto dell’AI e verifica che una persona le abbia davvero esaminate.')}
        law={t('AI Act, obblighi di sorveglianza e di gestione dei rischi per gli impieghi ad alto rischio; buone pratiche di audit interno')}
        checkWithLawyer
      />
      {generate.error && <div className="notice notice--warn" role="alert">{auditError(generate.error)}</div>}

      {o.todo.length > 0 && (
        <section className="inc-todo has-items" aria-labelledby="aud-todo-h">
          <h2 id="aud-todo-h" className="card__title">{t('Da fare per te')}</h2>
          <ul className="inc-list" aria-label={t('Da fare per te')}>
            {o.todo.map((t, i) => (
              <TodoRow key={`${t.kind}-${i}`} t={t} onLocal={(x) => onLocal(x.action, x)} />
            ))}
          </ul>
        </section>
      )}

      {boardFindings.length > 0 && (
        <section className="card ovs-section" aria-labelledby="aud-board-h">
          <h2 id="aud-board-h" className="card__title">{t('Rilievi su cui decidi tu')}</h2>
          <p className="ovs-tight">
            {awaitingBoard.length
              ? tp('Su questo rilievo solo l’organo di vertice può accettare il rischio: chi governa il programma ne risponde o ha già deciso. Aprilo e decidi se accettarlo per un tempo limitato; correggere o proporre la non pertinenza resta al responsabile dell’impiego.|Su questi {count} rilievi solo l’organo di vertice può accettare il rischio: chi governa il programma ne risponde o ha già deciso. Aprilo e decidi se accettarlo per un tempo limitato; correggere o proporre la non pertinenza resta al responsabile dell’impiego.', awaitingBoard.length)
              : t('Rilievi su cui hai deciso tu o su cui potresti accettare il rischio. Niente da decidere adesso.')}
          </p>
          <FindingList findings={boardFindings} label={t('Rilievi su cui decidi tu')} />
        </section>
      )}

      {o.plan && (
        <section className="card ovs-section" aria-labelledby="aud-plan-h">
          <div className="aud-head">
            <h2 id="aud-plan-h" className="card__title">{t('Piano delle verifiche {year}', { year: o.plan.year })}</h2>
            <span className={`badge${o.plan.status === 'approved' ? ' badge--brand' : ''}`}>{o.plan.statusLabel ?? o.plan.status}</span>
          </div>
          <p className="ovs-tight">{o.plan.sentence}</p>
          <CoverageLine c={o.plan.coverage} year={o.plan.year} gapDecisionLabel={o.plan.gapDecisionLabel} />
          {o.plan.reducedIndependence && <p className="small muted">{t('Piano approvato dal CAIO: indipendenza ridotta, perché non c’è un organo di vertice.')}</p>}
          <Link to={`/verifiche/piano/${o.plan.id}`} className="btn btn--sm btn--outline-blue">{t('Apri il piano')}</Link>
        </section>
      )}

      <details className="collapsible" open={mine.length === 0}>
        <summary>{t('Verifiche in corso')} <span className="inc-details__hint">{o.engagements.length}</span></summary>
        {o.engagements.length ? <EngagementList rows={o.engagements} label={t('Verifiche in corso')} /> : <p className="muted">{t('Nessuna verifica in corso.')}</p>}
      </details>

      <details className="collapsible">
        <summary>{t('Rilievi aperti')} <span className="inc-details__hint">{o.findings.length}{t(': problemi trovati dalle verifiche, ciascuno con chi deve decidere')}</span></summary>
        {o.findings.length ? <FindingList findings={o.findings} label={t('Rilievi aperti')} /> : <p className="muted">{t('Nessun rilievo aperto.')}</p>}
      </details>

      <Indicators o={o} />
      {['caio', 'compliance', 'auditor', 'board'].includes(role) && <BoardDecisionsBox />}

      <p className="small">
        <Link to="/verifiche/coinvolgimenti">{t('Coinvolgimenti registrati')}</Link>
        <span className="muted">
          {readsAllInvolvements
            ? t(' · i legami con gli impieghi che la piattaforma non ricava da sola (pareri, approvazioni): contano per l’indipendenza di chi verifica.')
            : t(' · qui dichiari un tuo parere o una tua approvazione su un impiego, e vedi i coinvolgimenti che ti riguardano o che devi confermare.')}
        </span>
      </p>

      {o.closedEngagements.length > 0 && (
        <details className="collapsible">
          <summary>{cancelledCount ? t('Verifiche chiuse o annullate') : t('Verifiche chiuse')} <span className="inc-details__hint">{o.closedEngagements.length}{cancelledCount ? tp(', di cui {count} annullata (non contano per la copertura; il motivo è nella verifica)|, di cui {count} annullate (non contano per la copertura; il motivo è nella verifica)', cancelledCount) : ''}</span></summary>
          <EngagementList rows={o.closedEngagements} label={t('Verifiche chiuse')} />
        </details>
      )}


      {starting?.action?.actionId && (
        <StartEngagementDialog
          title={t('Avvia la verifica anticipata')}
          sentence={starting.sentence}
          originRef={starting.action.actionId}
          onClose={() => setStarting(null)}
        />
      )}
    </div>
  );
}
