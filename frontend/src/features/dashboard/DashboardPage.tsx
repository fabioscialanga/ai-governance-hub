import { OnboardingNudge } from '../onboarding/OnboardingPage';
import { Link } from 'react-router';
import { RoleProposalsTodo } from '../auth/RoleProposalsTodo';
import { StatusHeader } from '../../components/StatusHeader';
import { useActiveModules, useDashboard, useMe } from '../../api/hooks';
import { DashboardIncidents } from '../incidents/DashboardIncidents';
import { DashboardVendors } from '../vendors/VendorLinks';
import { DashboardOversight } from '../oversight/SystemOversight';
import { DashboardAssurance } from '../assurance/SystemAssurance';
import { DashboardBoard } from '../board/DashboardBoard';
import { SecurityAttentionCard } from '../platform/SecurityAttentionCard';
import { DashboardShadow } from '../shadow/DashboardShadow';
import type { DashboardWorkflow, Governance, GovernanceComponent } from '../../api/types';
import { ProposalCard } from '../../components/ProposalCard';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { ROLE_LABELS } from '../../session/SessionContext';
import { decisionsHeadline, periodLabel } from '../../lib/format';
import { InBrief, TodoHeader } from './DashboardTodo';
import { PortfolioMap } from './PortfolioMap';
import { WizardEntry } from '../wizard/WizardEntry';
import { PlatformAlerts } from '../platform/PlatformAlerts';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { useTheme } from '../../theme';
import { retireWords } from '../../lib/glossary';
import { DashboardTopViola, MAP_ROLES } from './DashboardViola';

/** Unisce le motivazioni: una che inizia con la maiuscola apre una nuova frase (come nel mockup). */
function joinReasons(r: string[]) {
  return r.reduce((acc, s, i) => (i === 0 ? s : /^[A-ZÀ-Ý]/.test(s) ? `${acc}. ${s}` : `${acc}, ${s}`), '') + '.';
}

function GovernanceSection({ g }: { g: Governance }) {
  const delta = g.previousScore === null ? null : g.score - g.previousScore;
  const period = periodLabel(g.previousPeriod);
  const rulesChanged = !!g.previousRulesVersion && g.previousRulesVersion !== g.rulesVersion;
  // La frase tecnica sul cambio di regole è sostituita da una spiegazione semplice.
  const reasons = g.changeReasons.filter((r) => !/^Regole di calcolo cambiate/i.test(r));
  return (
    <section className="card card--lg governance" aria-labelledby="gov-title">
      <div className="governance__score">
        <h2 id="gov-title" className="eyebrow" style={{ fontFamily: 'var(--font-body)' }}>
          {t('Stato della governance')}
        </h2>
        <p className="small muted" style={{ margin: 0 }}>{t('Un numero da 0 a 100 che dice quanto l’uso dell’AI è in regola.')}</p>
        <div className="governance__value">
          <span className="governance__number grad-text">{g.score}</span>
          <span className="muted">{t('su 100')}</span>
        </div>
        <p className="governance__why">
          {delta !== null && (
            <strong className={delta >= 0 ? 'delta delta--up' : 'delta delta--down'}>
              {delta > 0 ? `+${delta}` : delta === 0 ? t('Invariato') : delta} {period ? t('da {period}', { period: period.replace(/ \d{4}$/, '') }) : t('rispetto al periodo precedente')}
            </strong>
          )}
          {delta === null && rulesChanged && (
            <strong className="delta">{t('Nuovo modo di calcolo:')} </strong>
          )}
          {delta === null && rulesChanged && (
            <>
              {t('da questo mese l’indicatore si calcola impiego per impiego e obbligo per obbligo, quindi il valore di {period} non è confrontabile: la serie riparte da qui.', { period: period ?? t('prima') })}{' '}
            </>
          )}
          {delta === null && !rulesChanged && <>{t('Primo calcolo: non c’è ancora un valore precedente con cui confrontarlo.')} </>}
          {reasons.length > 0 && <>{delta !== null ? ': ' : ''}{joinReasons(reasons)}</>}
        </p>
        <p className="small muted" style={{ margin: 0 }}>
          {g.perimeter && <>{t('Cosa è contato: {perimeter}.', { perimeter: g.perimeter })} </>}
        </p>
        <p className="small" style={{ margin: 0 }}>
          <Link to="/rischio">{t('Dove siamo esposti e che cosa manca: Rischio e conformità')}</Link>
        </p>
      </div>
      <ul className="governance__components" aria-label={t("Componenti dell'indicatore")}>
        {g.components.map((c) => (
          <ComponentMeter key={c.key} c={c} />
        ))}
      </ul>
    </section>
  );
}

/** Lo stato arriva dal server: "informational" = mostrata ma senza peso nello score. */
function ComponentMeter({ c }: { c: GovernanceComponent }) {
  const ratio = c.denominator > 0 ? c.numerator / c.denominator : 0;
  const pct = Math.round(ratio * 100);
  const info = c.status === 'informational';
  const na = c.status === 'not_applicable';
  // Con numeri grandi (es. 165 su 179 obblighi) la percentuale si legge meglio; il conteggio resta sotto.
  const big = c.denominator > 40;
  return (
    <li className={`component${info ? ' component--info' : ''}${na ? ' component--na' : ''}`}>
      <div className="component__track" aria-hidden="true">
        <div className="component__bar" style={{ width: `${na ? 0 : Math.min(100, pct)}%` }} />
      </div>
      {big ? (
        <div className="component__value">
          {pct}
          <span className="component__den">%</span>
        </div>
      ) : (
        <div className="component__value">
          {c.numerator}
          <span className="component__den"> / {c.denominator}</span>
        </div>
      )}
      <div className="component__label">
        {retireWords(c.label)}
        <span className="sr-only">: {t('{numerator} su {denominator}, {pct}%', { numerator: c.numerator, denominator: c.denominator, pct })}</span>
      </div>
      {big && (
        <div className="component__weight" aria-hidden="true">
          {t('{numerator} su {denominator}, contati impiego per impiego', { numerator: c.numerator, denominator: c.denominator })}
          {c.denominator - c.numerator > 0 ? ` ${tp('({count} ancora scoperto)|({count} ancora scoperti)', c.denominator - c.numerator)}` : ''}
        </div>
      )}
      <div className="component__weight">
        {na
          ? t('non applicabile')
          : info
            ? t('solo informativa, non pesa sullo score')
            : typeof c.weight === 'number'
              ? t('peso {pct}%', { pct: Math.round(c.weight * 100) })
              : null}
        {/* sorv-0.1.0: la componente costruita su dati dichiarati lo dice (§2.6) */}
        {c.provenance === 'self_declared' && !na ? ` · ${t('dati dichiarati, non ancora verificati')}` : ''}
      </div>
    </li>
  );
}
/** Le parole del server nei titoli dei percorsi, in parole comuni (G2). */
const dashWords = (s: string) => retireWords(s).replace(/\bOnboarding\b/g, 'Messa in uso'); // i18n-ok: parole italiane del server
const WF_STATE = {
  blocked: { text: t('Bloccato'), cls: 'wf-state--blocked' },
  awaiting_you: { text: t('Attende te'), cls: 'wf-state--you' },
  in_progress: { text: t('In corso'), cls: 'wf-state--progress' },
} as const;

function WorkflowRow({ w, taskId }: { w: DashboardWorkflow; taskId?: string }) {
  const st = WF_STATE[w.state] ?? WF_STATE.in_progress;
  const to = w.state === 'awaiting_you' ? (taskId ? `/attivita/${taskId}` : '/attivita') : w.systemId ? `/sistemi/${w.systemId}` : null;
  const total = Math.max(1, w.totalSteps);
  const raw = w.note || w.stepLabel;
  const detail = raw ? dashWords(raw) : raw;
  const content = (
    <>
      <span className="wf-row__text">
        <span className="wf-row__title">{dashWords(w.title)}</span>
        <span className="wf-row__sub">
          {t('Passo {current} di {total}', { current: w.currentStep, total: w.totalSteps })}
          {detail ? ` · ${detail}` : ''}
        </span>
      </span>
      <span className="wf-row__bar" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => {
          const n = i + 1;
          const cls = n < w.currentStep ? 'seg--done' : n === w.currentStep ? `seg--${w.state}` : '';
          return <span key={n} className={`seg ${cls}`} />;
        })}
      </span>
      <span className={`wf-state ${st.cls}`}>{st.text}</span>
    </>
  );
  return (
    <li>
      {to ? (
        <Link className="wf-row" to={to} aria-label={`${dashWords(w.title)}: ${st.text}, ${t('passo {current} di {total}', { current: w.currentStep, total: w.totalSteps })}${detail ? `, ${detail}` : ''}`}>
          {content}
        </Link>
      ) : (
        <div className="wf-row">{content}</div>
      )}
    </li>
  );
}

export function DashboardPage() {
  const { data, isPending, isError, error, refetch } = useDashboard();
  const me = useMe();
  const active = useActiveModules();
  const viola = useTheme() === 'viola';

  if (isPending) {
    return (
      <>
        <h1 className="sr-only">{t('Dashboard')}</h1>
        <Loading label={t('Caricamento della dashboard…')} lines={5} />
      </>
    );
  }
  if (isError) {
    return (
      <>
        <StatusHeader
          title={t('Dashboard')}
          status={t('Non riesco a leggere il quadro di oggi.')}
          actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: tx('le tue cose da fare sono anche in <link>Le mie attività</link>.', { link: (c) => <Link to="/attivita">{c}</Link> }) }}
        />
        <ErrorState error={error} onRetry={() => void refetch()} />
      </>
    );
  }

  const { decisions, governance, workflows, portfolio, proposals } = data;
  const headline = decisionsHeadline(decisions.length);
  const proposal = proposals.find((p) => p.status === 'draft') ?? proposals[0];
  const roleLabel = me.data ? ROLE_LABELS[me.data.role] ?? me.data.role : null;

  // Organizzazione senza impieghi: niente mappa e score vuoti, solo il primo passo.
  if (portfolio.length === 0) {
    return (
      <>
        <StatusHeader
          title={t('Benvenuto in AI Governance Hub')}
          status={t('Ancora nessun impiego dell’AI è registrato: si comincia raccontando il primo progetto.')}
          actor={
            decisions.length
              ? { who: 'you', does: t('prendere le decisioni elencate qui sotto') }
              : { who: 'none', label: t('Il primo passo è raccontare un progetto al Wizard'), meanwhile: t('ci vogliono pochi minuti e il Wizard ti guida domanda per domanda.') }
          }
        />
        <WizardEntry variant="empty" />
        {decisions.length > 0 && (
          <section className="card" aria-labelledby="dec-empty">
            <h2 id="dec-empty" className="card__title">{headline.lead} {headline.tail}</h2>
            <ul>
              {decisions.map((d) => (
                <li key={d.taskId}>
                  <Link to={`/attivita/${d.taskId}`}>{d.title}</Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        <EmptyState title={t('Ancora nessun impiego dell’AI registrato.')}>
          {t('Quando il primo progetto sarà nel registro, qui compariranno la mappa del portafoglio, lo stato della governance e i percorsi in corso.')}
        </EmptyState>
      </>
    );
  }

  return (
    <>
      {viola ? (
        <DashboardTopViola decisions={decisions} portfolio={portfolio} role={me.data?.role} name={me.data?.name} roleLabel={roleLabel} />
      ) : (
        <TodoHeader decisions={decisions} roleLabel={roleLabel} role={me.data?.role} />
      )}
      <OnboardingNudge />
      <RoleProposalsTodo />
      <PlatformAlerts role={me.data?.role} />
      <WizardEntry variant="banner" />
      <InBrief portfolio={portfolio} governance={governance} />
      {/* il vertice: qualcosa di insolito negli accessi si vede subito; se non c'è niente resta ripiegato più sotto */}
      <SecurityAttentionCard enabled={me.data?.role === 'board'} show="attention" />

      <details className="dash-more">
        <summary>{t('Come sta l’organizzazione: mappa degli impieghi, stato generale, aree di regole e pratiche in corso')}</summary>
        {/* nell'aspetto «viola» la mappa sta già in alto per chi governa il portafoglio: qui non si ripete */}
        {!(viola && me.data?.role && MAP_ROLES.has(me.data.role) && portfolio.some((p) => p.riskLevel)) && (
        <section className="card card--lg dash-map" aria-labelledby="map-title">
          <h2 id="map-title" className="card__title">{t('Mappa del portafoglio')}</h2>
          <PortfolioMap items={portfolio} decisions={decisions} />
          {active?.has('navigator') && (
            <div className="hero__actions">
              <Link className="btn" to="/navigator">
                {t('Chiedi all’assistente')}
              </Link>
            </div>
          )}
        </section>
        )}

      <GovernanceSection g={governance} />

      <DashboardBoard block={data.board} />
      {/* 0.21.0: il vertice vede solo se c'è qualcosa di insolito negli accessi (il resto lo seguono CAIO e Security) */}
      <SecurityAttentionCard enabled={me.data?.role === 'board'} show="calm" />

      <DashboardShadow block={data.shadowAi} />

      <DashboardIncidents block={data.incidents} />

      <DashboardVendors block={data.vendors} />
      <DashboardOversight block={data.oversight} />
      <DashboardAssurance block={data.assurance} />

      <div className="dash-row">
        <section className="card card--lg dash-row__main" aria-labelledby="wf-title">
          <h2 id="wf-title" className="card__title" style={{ fontSize: 'var(--fs-h2-lg)' }}>
            {t('Percorsi in corso')}
          </h2>
          <p className="small muted" style={{ margin: 0 }}>{t('Le pratiche aperte sugli impieghi e a che punto sono.')}</p>
          {workflows.length > 0 ? (
            <ul className="wf-list">
              {workflows.map((w) => (
                <WorkflowRow
                  key={w.id}
                  w={w}
                  taskId={decisions.find((d) => d.systemId && d.systemId === w.systemId)?.taskId}
                />
              ))}
            </ul>
          ) : (
            <EmptyState title={t('Nessun percorso in corso.')} />
          )}
        </section>

        {proposal ? (
          <ProposalCard proposal={proposal} className="dash-row__side" qualifier={t('da verificare')} />
        ) : (
          <section className="card card--lg dash-row__side">
            <h2 className="card__title">{t('Assistente')}</h2>
            <p className="muted">{t('Nessuna proposta da verificare.')}</p>
          </section>
        )}
      </div>
      </details>
    </>
  );
}
