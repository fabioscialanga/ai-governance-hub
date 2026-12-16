import { Link } from 'react-router';
import { useTasks } from '../../api/hooks';
import type { Decision, Governance, PortfolioItem, TaskListItem } from '../../api/types';
import { StatusHeader } from '../../components/StatusHeader';
import { WhyItMatters } from '../../components/WhyItMatters';
import { fullDate, lowerFirst } from '../../lib/format';
import { taskNarrative, taskVerb, taskWhat, taskWhen, taskWhy } from '../tasks/taskText';
import { t, tp } from '../../i18n';

const SHOWN = 5;

/** G2 · «Chi sei qui», una frase per ruolo, in parole comuni. */
const ROLE_WHO: Record<string, () => string> = {
  caio: () => t('Sei il CAIO, cioè chi guida come l’azienda usa l’AI: assegni i responsabili e prendi le decisioni più importanti.'),
  compliance: () => t('Sei di Compliance: controlli che l’uso dell’AI rispetti le regole e confermi le proposte degli altri.'),
  system_owner: () => t('Sei responsabile di uno o più impieghi dell’AI: descrivi come funzionano, porti le prove e segui i problemi.'),
  security: () => t('Sei di Security: ti occupi della sicurezza e degli incidenti legati all’AI.'),
  procurement: () => t('Sei in Acquisti: segui i fornitori di AI, i loro contratti, le verifiche e i rinnovi.'),
  auditor: () => t('Sei un auditor: fai le verifiche indipendenti e dici se le regole funzionano davvero.'),
  hr: () => t('Sei delle Risorse umane: segui le persone e le loro competenze e gli strumenti AI usati senza autorizzazione.'),
  board: () => t('Sei nel vertice: ricevi le relazioni e prendi le decisioni che spettano alla direzione.'),
};

/** La frase con cui si apre la Dashboard: chi sei qui e che cosa c’è da fare adesso (`n`: le cose che aspettano te). */
export function roleLead(role: string | undefined, n: number, pending = false): string {
  const who = role && ROLE_WHO[role] ? ROLE_WHO[role]() : t('Qui trovi che cosa aspetta te nel governo dell’AI.');
  if (pending) return who;
  const now =
    n > 0
      ? tp('Adesso ti aspetta una cosa: è qui sotto.|Adesso ti aspettano {count} cose: parti dalla prima qui sotto.', n)
      : t('Adesso non c’è niente che aspetti te.');
  return `${who} ${now}`;
}

/**
 * M19: passi che restano a te ma aspettano altri. Oggi è il caso della verifica indipendente nel passo «Decisioni sui
 * rilievi»: l'attività è del capo verifica, ma finché i responsabili non decidono sui rilievi la condizione non è
 * soddisfatta e non c'è niente da fare (la pagina della verifica dice «In attesa delle decisioni sui rilievi»).
 * Non va «per prima»: si mostra in fondo, come attesa. (Dal server servirebbe un campo esplicito, es. `waitingOnOthers`.)
 */
export function waitsOnOthers(task: TaskListItem): boolean {
  return task.category === 'audit_step_follow_up' && task.unmetConditions > 0;
}

function TodoRow({ task, why, waiting = false }: { task: TaskListItem; why: string | null; waiting?: boolean }) {
  const what = taskWhat(task, { waiting });
  const when = waiting ? null : taskWhen(task);
  const verb = taskVerb(task, waiting);
  return (
    <li className="todo-row">
      <div className="todo-row__text">
        <span className="todo-row__what">{what}</span>
        {why && (
          <span className="todo-row__why">
            <span className="sr-only">{t('Perché:')} </span>
            {why}
          </span>
        )}
        <span className={`todo-row__when${when?.urgent ? ' is-urgent' : ''}`}>{when ? when.text : waiting ? t('In attesa di altri') : t('Senza scadenza')}</span>
      </div>
      <Link className="btn btn--sm btn--outline-blue todo-row__go" to={`/attivita/${task.id}`} aria-label={`${verb}: ${what}`}>
        {verb}
      </Link>
    </li>
  );
}

/**
 * Apertura della dashboard: «Tocca a te: N cose» (o «Niente da fare per te oggi»), la prima azione e le prime righe,
 * ognuna con che cosa, perché, entro quando e il pulsante. Il resto della pagina sta ripiegato sotto.
 */
export function TodoHeader({ decisions, roleLabel, role }: { decisions: Decision[]; roleLabel: string | null; role?: string }) {
  const todo = useTasks('todo');
  const all = todo.data ?? [];
  const waiting = all.filter(waitsOnOthers);
  // prima ciò che si può fare adesso, poi i passi che aspettano altri
  const items = [...all.filter((x) => !waitsOnOthers(x)), ...waiting].slice(0, SHOWN);
  const n = Math.max(0, (todo.total ?? 0) - waiting.length);
  const first = items[0] && !waitsOnOthers(items[0]) ? items[0] : undefined;
  const firstWhen = first ? taskWhen(first) : null;
  const consequence = (id: string) => decisions.find((d) => d.taskId === id)?.consequenceIfIgnored ?? null;
  const title = todo.isPending ? t('Sto guardando che cosa ti aspetta…') : n > 0 ? tp('Tocca a te: {count} cosa|Tocca a te: {count} cose', n) : t('Niente da fare per te oggi');
  return (
    <section className="dash-todo card card--lg" aria-labelledby="todo-title">
      <StatusHeader
        headingId="todo-title"
        crumbs={
          <>
            {fullDate(new Date())}
            {roleLabel ? ` · ${t('vista {role}', { role: roleLabel })}` : ''}
          </>
        }
        title={title}
        status={`${roleLead(role, n, todo.isPending)}${!todo.isPending && waiting.length ? ` ${tp('In più, un passo aspetta altri: per ora lì non devi fare niente.|In più, {count} passi aspettano altri: per ora lì non devi fare niente.', waiting.length)}` : ''}`}
        actor={
          first
            ? { who: 'none', label: `${t('Per prima: {what}', { what: taskNarrative(first)?.subject ? taskWhat(first) : lowerFirst(taskWhat(first)) })}${firstWhen ? ` (${lowerFirst(firstWhen.text)})` : ''}`, meanwhile: taskWhy(first, consequence(first.id)) ?? undefined, meanwhileLabel: t('Perché:') }
            : waiting.length
              ? { who: 'none', label: tp('Adesso aspetti altri: {what} (il passo si sblocca quando arrivano le decisioni).|Adesso aspetti altri: {what} (i passi si sbloccano quando arrivano le decisioni).', waiting.length, { what: lowerFirst(waiting[0].summaryTitle ?? waiting[0].title) }) }
              : { who: 'none', label: t('Puoi raccontare un nuovo progetto al Wizard, qui sotto, o guardare come sta l’organizzazione.') }
        }
        action={
          first ? (
            <Link className="btn btn--primary btn--cta" to={`/attivita/${first.id}`}>
              {taskNarrative(first) ? taskVerb(first) : first.kind === 'decision' ? t('Apri la prima decisione') : t('Apri la prima attività')}
            </Link>
          ) : undefined
        }
      />
      {items.length > (first ? 1 : 0) && (
        <h3 className="eyebrow" aria-hidden="true" style={{ margin: 0 }}>
          {first ? t('Poi') : t('In attesa di altri')}
        </h3>
      )}
      {items.length > (first ? 1 : 0) && (
        <ol className="todo-list" aria-label={first ? t('Poi') : t('In attesa di altri')}>
          {items.slice(first ? 1 : 0).map((task) => (
            <TodoRow key={task.id} task={task} why={waitsOnOthers(task) ? t('Aspetta le decisioni dei responsabili sui rilievi: tu non devi fare niente finché non arrivano.') : taskWhy(task, consequence(task.id))} waiting={waitsOnOthers(task)} />
          ))}
        </ol>
      )}
      {(todo.total ?? 0) > items.length && (
        <p className="small todo-more">
          <Link to="/attivita">{tp('Vedi l’attività in «Le mie attività»|Vedi tutte le {count} in «Le mie attività»', todo.total ?? 0)}</Link>
        </p>
      )}
    </section>
  );
}

/** Gli indicatori in parole, pochi: quanti impieghi, quanti da sistemare, quanti senza responsabile, lo stato della governance. */
export function InBrief({ portfolio, governance }: { portfolio: PortfolioItem[]; governance: Governance }) {
  const total = portfolio.length;
  const toFix = portfolio.filter((p) => p.attention === 'attention').length;
  const noOwner = portfolio.filter((p) => !p.ownerName).length;
  const noRisk = portfolio.filter((p) => !p.riskLevel).length;
  const delta = governance.previousScore === null ? null : governance.score - governance.previousScore;
  return (
    <section className="card dash-brief" aria-labelledby="brief-title">
      <h2 id="brief-title" className="card__title">
        {t('In breve')}
      </h2>
      <ul className="dash-brief__list">
        <li>
          <Link to="/sistemi">{tp('{count} impiego dell’AI nel registro|{count} impieghi dell’AI nel registro', total)}</Link>
          {toFix > 0 ? tp(': {count} è da sistemare, se ne occupano i responsabili.|: {count} sono da sistemare, se ne occupano i responsabili.', toFix) : t(', tutti senza cose urgenti.')}
        </li>
        {noOwner > 0 && <li>{tp('{count} impiego senza responsabile: li assegna il CAIO dal registro.|{count} impieghi senza responsabile: li assegna il CAIO dal registro.', noOwner)}</li>}
        {noRisk > 0 && <li>{tp('{count} impiego senza rischio valutato.|{count} impieghi senza rischio valutato.', noRisk)}</li>}
        <li>
          {t('Stato della governance:')} <strong>{t('{score} su 100', { score: governance.score })}</strong>
          {delta === null ? '' : delta === 0 ? t(', come il mese scorso') : delta > 0 ? tp(', {count} in più del mese scorso|, {count} in più del mese scorso', delta) : tp(', {count} in meno del mese scorso|, {count} in meno del mese scorso', -delta)}.
        </li>
      </ul>
      <WhyItMatters
        why={t('Il numero riassume quanto gli impieghi sono censiti, classificati, coperti da prove e sorvegliati. Non è un voto della legge: serve a vedere se miglioriamo mese dopo mese.')}
        example={t('se un obbligo in vigore resta senza una prova approvata, il numero scende finché qualcuno non la carica.')}
      />
    </section>
  );
}
