import { useEffect } from 'react';
import { RoleProposalsTodo } from '../auth/RoleProposalsTodo';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { TASK_PAGE, useDashboard, useTask, useTasks } from '../../api/hooks';
import { NudgeButton } from '../../components/NudgeButton';
import { lowerFirst } from '../../lib/format';
import type { TaskFilter, TaskListItem } from '../../api/types';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { StatusHeader } from '../../components/StatusHeader';
import { taskNarrative, taskVerb, taskWhat, taskWhen, taskWhy } from './taskText';
import { TaskDetailPanel } from './TaskDetailPanel';
import { t, tp } from '../../i18n';

const FILTERS: { key: TaskFilter; label: string }[] = [
  { key: 'todo', label: t('Da fare') },
  { key: 'waiting', label: t('In attesa di altri') },
  { key: 'done', label: t('Completate') },
];

/**
 * UX-05, G1: l'elenco è una colonna sola di schede; aprendo un'attività si va a una vista di dettaglio a tutta
 * larghezza, con «← Torna alle attività». Da dove si era partiti nell'elenco (riga e posizione) si ricorda qui, fuori
 * dal componente, perché elenco e dettaglio sono due indirizzi diversi.
 */
let listSpot: { id: string; y: number; filter: TaskFilter } | null = null;

function isFilter(v: string | null): v is TaskFilter {
  return v === 'todo' || v === 'waiting' || v === 'done';
}

/**
 * Una riga = che cosa, perché, entro quando, pulsante. Nelle attività di altri si dice chi deve farle e che tu non devi fare niente.
 */
function TaskCard({ task, current, filter, why, onOpen }: { task: TaskListItem; current: boolean; filter: TaskFilter; why: string | null; onOpen?: (id: string) => void }) {
  const when = filter !== 'done' ? taskWhen(task) : null;
  const waiting = filter === 'waiting';
  const who = waiting ? (task.assigneeName ? t('Tocca a {name}: tu non devi fare niente.', { name: task.assigneeName }) : t('Non è ancora assegnata a nessuno: la assegnano il CAIO o Compliance.')) : null;
  const verb = filter === 'done' ? t('Rivedi') : taskVerb(task, waiting);
  const narrative = taskNarrative(task, { waiting });
  return (
    <li>
      <Link
        to={`/attivita/${task.id}${filter !== 'todo' ? `?filtro=${filter}` : ''}`}
        className={`task-card${current ? ' is-current' : ''}`}
        aria-current={current ? 'true' : undefined}
        data-task={task.id}
        onClick={() => onOpen?.(task.id)}
      >
        {/* le attività che sappiamo raccontare hanno già l'impiego nel titolo: il contesto del server (nomi interni) non serve */}
        {!narrative && (task.context || task.systemName) && <span className="task-card__context">{task.context ?? task.systemName}</span>}
        <span className="task-card__title">{taskWhat(task, { waiting })}</span>
        {who && <span className="task-card__who">{who}</span>}
        {why && !waiting && (
          <span className="task-card__summary">
            <span className="sr-only">{t('Perché:')} </span>
            {why}
          </span>
        )}
        <span className="task-card__foot">
          {when ? (
            <span className={`task-card__due${when.urgent ? ' is-urgent' : ''}${when.overdue ? ' is-overdue' : ''}`}>{when.text}</span>
          ) : filter !== 'done' ? (
            <span className="task-card__due">{t('Senza scadenza')}</span>
          ) : (
            <span />
          )}
          <span className="task-card__go" aria-hidden="true">
            {verb}
          </span>
        </span>
      </Link>
      {waiting && task.assigneeName && <RowNudge id={task.id} />}
    </li>
  );
}

/** 0.10.0: «Sollecita» sulla riga, fuori dal collegamento; `canNudge` è solo nel dettaglio, quindi lo si chiede per riga. */
function RowNudge({ id }: { id: string }) {
  const d = useTask(id);
  if (!d.data?.canNudge && !d.data?.lastNudgeAt) return null;
  return (
    <div className="task-card__nudge">
      <NudgeButton task={d.data} compact />
    </div>
  );
}

export function TasksPage() {
  const { taskId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get('filtro');
  const filter: TaskFilter = isFilter(raw) ? raw : 'todo';

  const list = useTasks(filter);
  const todo = useTasks('todo');
  const waiting = useTasks('waiting');
  const counts: Partial<Record<TaskFilter, number>> = {
    todo: todo.total,
    waiting: waiting.total,
  };

  const items = list.data ?? [];
  const decisions = items.filter((t) => t.kind === 'decision');
  // il perché delle decisioni: la conseguenza se non si decide, come nella dashboard
  const dash = useDashboard();
  // 0.10.0: il server dà `consequenceIfIgnored` anche nell'elenco; la dashboard resta come riserva
  const consequence = (t: TaskListItem) => t.consequenceIfIgnored ?? dash.data?.decisions.find((d) => d.taskId === t.id)?.consequenceIfIgnored ?? null;
  const why = (t: TaskListItem) => taskWhy(t, consequence(t));
  const nTodo = todo.total ?? 0;
  const first = todo.data?.[0];
  const firstWhen = first ? taskWhen(first) : null;
  const others = items.filter((t) => t.kind !== 'decision');
  // «Tocca a te» non ripete il titolo della prima scheda: dice da dove partire (quante sono scadute)
  const nOverdue = (todo.data ?? []).filter((x) => taskWhen(x)?.overdue).length;
  const whereToStart =
    nOverdue > 0
      ? tp('{count} attività è già scaduta: parti da quella|{count} attività sono già scadute: parti dalla prima dell’elenco', nOverdue)
      : firstWhen
        ? t('parti dalla prima dell’elenco ({when})', { when: lowerFirst(firstWhen.text) })
        : t('parti dalla prima dell’elenco');

  // Aperta un'attività si vede solo lei, in cima; il fuoco va al suo titolo (lo mette il dettaglio)
  useEffect(() => {
    if (!taskId) return;
    window.scrollTo?.({ top: 0 });
  }, [taskId]);

  // Tornando all'elenco si ritrova la riga da cui si era partiti, con la scheda e la posizione di prima
  useEffect(() => {
    if (taskId || !listSpot || list.isPending || listSpot.filter !== filter) return;
    const spot = listSpot;
    listSpot = null;
    window.scrollTo?.({ top: spot.y });
    document.querySelector<HTMLElement>(`.task-card[data-task="${spot.id}"]`)?.focus({ preventScroll: true });
  }, [taskId, list.isPending, filter]);
  const remember = (id: string) => {
    listSpot = { id, y: window.scrollY, filter };
  };

  // L'intestazione parla della scheda aperta: «Da fare», «In attesa di altri» o «Completate».
  const nWaiting = waiting.total ?? 0;
  const todoTail = nTodo > 0 ? ` ${tp('In «Da fare» c’è una cosa tua.|In «Da fare» ci sono {count} cose tue.', nTodo)}` : '';
  const header: { status: string; actor: Parameters<typeof StatusHeader>[0]['actor'] } =
    filter === 'waiting'
      ? {
          status: waiting.isPending
            ? t('Sto contando le attività in attesa…')
            : nWaiting > 0
              ? `${tp('Una cosa che ti riguarda aspetta un’altra persona: ogni riga dice chi deve intervenire ed entro quando. Se una scadenza è vicina o passata, puoi sollecitare chi la deve fare.|{count} cose che ti riguardano aspettano un’altra persona: ogni riga dice chi deve intervenire ed entro quando. Se una scadenza è vicina o passata, puoi sollecitare chi la deve fare.', nWaiting)}${todoTail}`
              : `${t('Nessuna cosa che ti riguarda aspetta altre persone.')}${todoTail}`,
          actor: nWaiting > 0
            ? { who: 'none', label: t('Tu non devi fare niente qui'), meanwhile: t('se serve, usa «Sollecita» sulla riga: chi ha l’attività riceve un avviso.') }
            : { who: 'none', label: t('Niente in attesa di altri') },
        }
      : filter === 'done'
        ? {
            status: `${t('Qui trovi le attività già completate, tue o che ti riguardavano: aprile per rivedere che cosa è stato deciso e perché.')}${todoTail}`,
            actor: nTodo > 0 ? { who: 'none', label: tp('Tocca a te: {count} cosa in «Da fare»|Tocca a te: {count} cose in «Da fare»', nTodo) } : { who: 'none', label: t('Niente da fare per te adesso') },
          }
        : {
            status: todo.isPending
              ? t('Sto contando le attività…')
              : todo.isError
                ? t('Impossibile caricare le attività: il numero non è disponibile.')
                : nTodo > 0
                ? tp('{count} attività da completare. Prima le decisioni, poi le scadenze.|{count} attività da completare. Prima le decisioni, poi le scadenze.', nTodo)
                : t('Quando qualcuno avrà bisogno di te, lo troverai qui.'),
            actor: todo.isError
              ? { who: 'none', label: t('Dato non disponibile') }
              : first
              ? { who: 'you', does: whereToStart }
              : { who: 'none', label: t('Niente da fare per te adesso') },
          };

  return (
    <>
      <StatusHeader
        title={t('Le mie attività')}
        status={header.status}
        actor={header.actor}
      />
      {filter === 'todo' && !taskId && <RoleProposalsTodo />}
      {!taskId && (
      <header className="page-header page-header--filters">
        <div className="segmented" role="group" aria-label={t('Filtra le attività')}>
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className="segmented__btn"
              aria-pressed={filter === f.key}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (f.key === 'todo') next.delete('filtro');
                else next.set('filtro', f.key);
                setParams(next);
                if (taskId) navigate(`/attivita${f.key !== 'todo' ? `?filtro=${f.key}` : ''}`);
              }}
            >
              {f.label}
              {counts[f.key] !== undefined && ` · ${counts[f.key]}`}
            </button>
          ))}
        </div>
      </header>
      )}

      <div className={`tasks-layout tasks-layout--stacked${taskId ? ' tasks-layout--has-detail' : ''}`}>
        {!taskId && (
        <section aria-label={t('Elenco attività')} className="tasks-list">
          {list.isPending ? (
            <Loading label={t('Caricamento delle attività…')} />
          ) : list.isError ? (
            <ErrorState error={list.error} title={t('Impossibile caricare le attività.')} onRetry={() => void list.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState title={filter === 'todo' ? t('Nessuna attività da fare.') : filter === 'waiting' ? t('Nulla in attesa di altri.') : t('Nessuna attività completata.')}>
              {filter === 'todo' && t('Quando un percorso avrà bisogno di te, lo troverai qui.')}
              {/* UX-31: da un elenco vuoto si torna alla dashboard (non è un errore né un filtro da azzerare) */}
              <p className="tasks-empty-back">
                <Link to="/">{t('Torna alla Dashboard')}</Link>
              </p>
            </EmptyState>
          ) : (
            <>
              {decisions.length > 0 && (
                <>
                  <h2 className="eyebrow" id="grp-dec">{filter === 'waiting' ? t('Decisioni che aspettano un’altra persona') : filter === 'done' ? t('Decisioni prese') : t('Richiedono una tua decisione')}</h2>
                  <ul className="task-group" aria-labelledby="grp-dec">
                    {decisions.map((x) => (
                      <TaskCard key={x.id} task={x} current={x.id === taskId} filter={filter} why={why(x)} onOpen={remember} />
                    ))}
                  </ul>
                </>
              )}
              {others.length > 0 && (
                <>
                  <h2 className="eyebrow" id="grp-oth" style={{ marginTop: decisions.length ? 10 : 0 }}>
                    {filter === 'done' ? t('Altre attività') : filter === 'waiting' ? t('Altre attività che aspettano un’altra persona') : t('Da fare o da verificare')}
                  </h2>
                  <ul className="task-group" aria-labelledby="grp-oth">
                    {others.map((x) => (
                      <TaskCard key={x.id} task={x} current={x.id === taskId} filter={filter} why={why(x)} onOpen={remember} />
                    ))}
                  </ul>
                </>
              )}
              {list.hasNextPage && (
                <div className="tasks-more">
                  <span className="small muted">
                    {t('Ne vedi {shown} su {total}: prima le decisioni, poi per scadenza.', { shown: items.length, total: list.total })}
                  </span>
                  <button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                    {list.isFetchingNextPage ? t('Caricamento…') : t('Mostra altre {count}', { count: Math.min(TASK_PAGE, (list.total ?? 0) - items.length) })}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        )}

        {taskId && (
          <section aria-label={t('Dettaglio attività')} className="tasks-detail card">
            <Link id="task-detail-top" className="tasks-back" to={`/attivita${filter !== 'todo' ? `?filtro=${filter}` : ''}`}>
              ← {list.total != null && list.total > 0 ? tp('Torna all’attività|Torna alle {count} attività', list.total) : t('Tutte le attività')}
            </Link>
            <TaskDetailPanel key={taskId} taskId={taskId} focusTitle />
          </section>
        )}
      </div>
    </>
  );
}
