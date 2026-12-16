import { Link } from 'react-router';
import { useActiveModules, useTasks } from '../../api/hooks';
import { useDecisionPoint } from '../../api/oversight';
import { periodText } from '../oversight/oversightText';
import type { Decision, PortfolioItem, TaskListItem } from '../../api/types';
import { LeoSofi } from '../../components/ShellViola';
import { fullDate, lowerFirst } from '../../lib/format';
import { taskNarrative, taskVerb, taskWhat, taskWhen, taskWhy } from '../tasks/taskText';
import { roleLead, waitsOnOthers } from './DashboardTodo';
import { PortfolioMap } from './PortfolioMap';
import { t, tp } from '../../i18n';
import { WIZARD_ITEM } from '../../routes';

/** Nell'aspetto «viola» la mappa dei rischi sta in alto per chi governa il portafoglio (tavole p12–p19). */
export const MAP_ROLES = new Set(['caio', 'compliance', 'board', 'auditor']);
const ROWS = 3;

function greeting(name: string | undefined, now = new Date()) {
  const first = (name ?? '').trim().split(/\s+/)[0];
  const evening = now.getHours() >= 18;
  if (!first) return evening ? t('Buonasera') : t('Buongiorno');
  return evening ? t('Buonasera, {name}', { name: first }) : t('Buongiorno, {name}', { name: first });
}

/**
 * Il motivo della priorità in numeri (UX-02), letto dal punto decisionale e non scritto a mano: mese, tempo mediano
 * d'esame e minimo previsto. Se un dato manca lo si dice («Dato non disponibile»), mai uno zero al suo posto.
 */
function AlarmFacts({ pointId }: { pointId: string }) {
  const q = useDecisionPoint(pointId);
  if (q.isPending) return null;
  const p = q.data;
  const m = p?.periods[0] ?? null;
  const na = t('Dato non disponibile');
  const month = m ? periodText(m.period) : null;
  const parts = [
    month ? month.charAt(0).toUpperCase() + month.slice(1) : t('Periodo: {value}', { value: na }),
    t('Un esame dura in media {value}', { value: m?.medianReviewSeconds != null ? t('{n} s', { n: m.medianReviewSeconds }) : na }),
    t('ne servirebbero almeno {value}', { value: p?.minReviewSeconds != null ? t('{n} s', { n: p.minReviewSeconds }) : na }),
  ];
  return (
    <span className="v-priority__facts">
      <span className="sr-only">{t('Perché:')} </span>
      {parts.join(' · ')}
    </span>
  );
}

function subjectOf(task: TaskListItem) {
  return task.systemShortName ?? task.systemName ?? null;
}

function ActivityRow({ task }: { task: TaskListItem }) {
  const waiting = waitsOnOthers(task);
  const what = taskWhat(task, { waiting, subject: false });
  const subject = subjectOf(task);
  const when = waiting ? null : taskWhen(task);
  const verb = taskVerb(task, waiting);
  return (
    <li className="v-act">
      <div className="v-act__text">
        <span className="v-act__title">{subject ?? what}</span>
        {subject && <span className="v-act__sub">{what}</span>}
        <span className={`v-act__when${when?.urgent ? ' is-urgent' : ''}${when?.overdue ? ' is-overdue' : ''}`}>{when ? when.text : waiting ? t('In attesa di altri') : t('Senza scadenza')}</span>
      </div>
      <Link className="btn btn--sm v-act__go" to={`/attivita/${task.id}`} aria-label={`${verb}: ${subject ? `${subject}, ` : ''}${what}`}>
        {verb}
      </Link>
    </li>
  );
}

/**
 * Apertura della dashboard nell'aspetto «viola»: saluto, un riquadro «Priorità» con UNA azione (la stessa regola
 * «Per prima» dell'aspetto classico), poi «Le mie attività» e, a destra, la mappa dei rischi o le tue priorità.
 */
export function DashboardTopViola({
  decisions,
  portfolio,
  role,
  name,
  roleLabel,
}: {
  decisions: Decision[];
  portfolio: PortfolioItem[];
  role: string | undefined;
  name: string | undefined;
  roleLabel: string | null;
}) {
  const todo = useTasks('todo');
  // UX-03: a destra non si ripetono gli stessi incarichi: ci va chi altro deve intervenire, con la scadenza
  const others = useTasks('waiting');
  const active = useActiveModules();
  const all = todo.data ?? [];
  const waiting = all.filter(waitsOnOthers);
  const ordered = [...all.filter((x) => !waitsOnOthers(x)), ...waiting];
  const n = Math.max(0, (todo.total ?? 0) - waiting.length);
  const first = ordered[0] && !waitsOnOthers(ordered[0]) ? ordered[0] : undefined;
  const rest = ordered.slice(first ? 1 : 0);
  const firstWhen = first ? taskWhen(first) : null;
  const consequence = (id: string) => decisions.find((d) => d.taskId === id)?.consequenceIfIgnored ?? null;
  const why = first ? taskWhy(first, consequence(first.id)) : null;
  const showMap = !!role && MAP_ROLES.has(role) && portfolio.some((p) => p.riskLevel);
  const subject = first ? subjectOf(first) : null;
  const alarmPoint = first?.category === 'oversight_alarm' ? first.decisionPointId : null;
  // decisioni delicate: allarmi, incidenti, sospensioni o una scadenza già passata
  const delicate = !!first && (!!alarmPoint || !!first.incidentId || /alarm|incident|suspen|containment/.test(first.category ?? '') || !!firstWhen?.overdue);
  // accanto alla mappa c'è posto per una riga in più: le due schede restano alte uguali
  const rows = rest.slice(0, showMap ? ROWS + 1 : ROWS);

  return (
    <>
      <header className="v-hello">
        <h1 className="v-hello__title">{greeting(name)}</h1>
        <p className="v-hello__date">
          {fullDate(new Date())}
          {roleLabel ? ` · ${t('vista {role}', { role: roleLabel })}` : ''}
        </p>
        {/* G2: chi sei qui e che cosa c'è da fare adesso, in una frase */}
        <p className="v-hello__lead">{roleLead(role, n, todo.isPending)}</p>
      </header>

      <section className="v-priority" aria-labelledby="v-priority-title">
        <div className="v-priority__body">
          <p className="v-priority__crumbs">
            {t('Priorità')}
            {subject ? <> <span className="v-priority__subject">{subject}</span></> : null}
          </p>
          {todo.isPending ? (
            <h2 id="v-priority-title" className="v-priority__title">{t('Sto guardando che cosa ti aspetta…')}</h2>
          ) : first ? (
            <>
              <h2 id="v-priority-title" className="v-priority__title">
                <span className="sr-only">{t('Per prima:')} </span>
                {taskWhat(first, { subject: false })}
              </h2>
              {alarmPoint && (
                <p className="v-priority__why">
                  <AlarmFacts pointId={alarmPoint} />
                </p>
              )}
              <p className="v-priority__why">
                {firstWhen && <span className={`v-priority__when${firstWhen.urgent ? ' is-urgent' : ''}${firstWhen.overdue ? ' is-overdue' : ''}`}>{firstWhen.text}</span>}
                {why && !alarmPoint && <>{firstWhen ? ' · ' : ''}<span className="sr-only">{t('Perché:')} </span>{why}</>}
              </p>
              <Link className="btn btn--primary btn--cta v-priority__go" to={`/attivita/${first.id}`}>
                {taskNarrative(first) ? taskVerb(first) : first.kind === 'decision' ? t('Apri la prima decisione') : t('Apri la prima attività')}
              </Link>
            </>
          ) : (
            <>
              <h2 id="v-priority-title" className="v-priority__title">
                {waiting.length
                  ? tp('Adesso aspetti altri: {what} (il passo si sblocca quando arrivano le decisioni).|Adesso aspetti altri: {what} (i passi si sbloccano quando arrivano le decisioni).', waiting.length, { what: lowerFirst(waiting[0].summaryTitle ?? waiting[0].title) })
                  : t('Sei in pari')}
              </h2>
              <p className="v-priority__why">{t('Nessuna decisione né attività ti aspetta. Se arriva qualcosa, la trovi qui e in «Le mie attività».')}</p>
              {/* UX-04: chi può raccontare un progetto trova il Wizard; tutti gli altri il registro (nessun invito a ciò che non si può fare) */}
              {role && WIZARD_ITEM.roles?.includes(role) ? (
                <Link className="btn btn--primary btn--cta v-priority__go" to={WIZARD_ITEM.to}>
                  {t('Nuovo progetto con il Wizard')}
                </Link>
              ) : active?.has('registry') ? (
                <Link className="btn btn--cta v-priority__go" to="/sistemi">
                  {t('Vai al registro')}
                </Link>
              ) : null}
            </>
          )}
        </div>
        {/* UX-25: niente coppia sorridente su allarmi, incidenti o ritardi: un segno neutro (non c'è un ritaglio di Sofi attenta) */}
        {delicate ? (
          <span className="v-priority__sign" aria-hidden="true">
            <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3.5 21 19.5H3L12 3.5Z" />
              <path d="M12 10v4.2M12 16.8v.01" />
            </svg>
          </span>
        ) : (
          <LeoSofi className="v-priority__art" />
        )}
      </section>

      <div className="v-dash-row">
        <section className="card v-acts" aria-labelledby="v-acts-title">
          <div className="v-acts__head">
            <h2 id="v-acts-title" className="v-card-title">{first ? t('Altre attività') : t('Le mie attività')}</h2>
            {!todo.isPending && <span className="pill pill--lilac">{first ? tp('{count} da fare in tutto|{count} da fare in tutto', n) : tp('{count} da fare|{count} da fare', n)}</span>}
          </div>
          {rows.length > 0 ? (
            <ol className="v-acts__list" aria-label={first ? t('Poi') : t('In attesa di altri')}>
              {rows.map((task) => (
                <ActivityRow key={task.id} task={task} />
              ))}
            </ol>
          ) : (
            !todo.isPending && <p className="muted v-acts__empty">{first ? t('Dopo la priorità non c’è altro da fare.') : t('Niente in elenco.')}</p>
          )}
          <p className="v-acts__more">
            <Link to="/attivita">
              {(todo.total ?? 0) > 0 ? tp('Vedi l’attività in «Le mie attività»|Vedi tutte le {count} in «Le mie attività»', todo.total ?? 0) : t('Apri «Le mie attività»')}
              <span aria-hidden="true"> ›</span>
            </Link>
          </p>
        </section>

        {showMap ? (
          <section className="card v-map" aria-labelledby="v-map-title">
            <h2 id="v-map-title" className="v-card-title">{t('Mappa dei rischi')}</h2>
            <PortfolioMap items={portfolio} decisions={decisions} compact />
            {active?.has('navigator') && (
              <p className="v-map__more">
                <Link className="btn" to="/navigator">
                  {t('Chiedi all’assistente')}
                </Link>
              </p>
            )}
          </section>
        ) : (
          <section className="card v-prio-list" aria-labelledby="v-prio-title">
            <h2 id="v-prio-title" className="v-card-title">{t('In attesa di altri')}</h2>
            {others.isPending ? (
              <p className="muted"> </p>
            ) : others.isError ? (
              <p className="muted">{t('Dato non disponibile')}</p>
            ) : (others.data ?? []).length > 0 ? (
              <ol className="v-prio-list__items">
                {(others.data ?? []).slice(0, 4).map((task) => {
                  const when = taskWhen(task);
                  return (
                    <li key={task.id}>
                      <span className="v-prio-list__text">
                        <Link to={`/attivita/${task.id}?filtro=waiting`}>{taskWhat(task, { waiting: true })}</Link>
                        <span className="v-prio-list__who">
                          {task.assigneeName ?? t('Non ancora assegnata')}
                          {when ? ` · ${when.text}` : ''}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="muted">{t('Nessuna attività in attesa di altri.')}</p>
            )}
          </section>
        )}
      </div>
    </>
  );
}
