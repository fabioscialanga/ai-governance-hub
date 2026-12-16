import { useState } from 'react';
import { isMyTurn } from '../../lib/myTurn';
import { Link, useNavigate } from 'react-router';
import { useMe, useSystems } from '../../api/hooks';
import { useInitiatives, usePropose, useSuggestions, type InitiativeRow, type InitiativesOverview, type IniTodo, type Suggestion } from '../../api/initiatives';
import { StatusHeader } from '../../components/StatusHeader';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';
import { euro, Field, FormDialog, iniHref, lowerFirst, TITLE, whyText } from './IniShared';

const LEAD = t('Per ogni iniziativa AI: perché la si fa, quanto costa davvero e che cosa rende, misurato da un’altra persona.');

function TodoRow({ todo }: { todo: IniTodo }) {
  return (
    <li className="sh-todo">
      <div className="sh-todo__text">
        <span className="sh-todo__title">{todo.heading}</span>
        <span className="small">{todo.sentence}</span>
        <span className="small muted">{whyText(todo.why)}</span>
      </div>
      <Link className="btn btn--sm btn--outline-blue" to={iniHref(todo.initiativeId)}>
        {todo.actionLabel}
        <span className="sr-only">: {todo.heading}</span>
      </Link>
    </li>
  );
}

function Row({ r }: { r: InitiativeRow }) {
  return (
    <li>
      <Link to={iniHref(r.id)} className="sh-case ini-row">
        <span className="sh-case__sentence">
          <strong>{r.title}</strong>
          {r.systems.length ? ` · ${r.systems.map((s) => s.name).join(', ')}` : ''}: {r.sentence}
        </span>
        <span className="small muted">
          {r.statusLabel}
          {r.costs?.plannedHorizonEur ? t(' · previsto {amount}', { amount: euro(r.costs.plannedHorizonEur) }) : ''}
          {isMyTurn(r) ? t(' · tocca a te') : r.waitingFor ? t(' · ora tocca a {name} ({role})', { name: r.waitingFor.name, role: r.waitingFor.roleLabel }) : ''}
        </span>
        {r.signals.map((s) => <span key={s} className="small ini-signal">{s}</span>)}
        <span className="inc-row__go" aria-hidden="true">{isMyTurn(r) ? t('Apri →') : t('Vedi →')}</span>
      </Link>
    </li>
  );
}

function Numbers({ o }: { o: InitiativesOverview }) {
  const b = o.numbers.benefitsOnTarget;
  const c = o.numbers.costVsPlanned;
  return (
    <>
      <div className="sh-numbers">
        <div className="card sh-number">
          <div className="sh-number__value">{b ? <>{b.numerator} <span className="muted">{t('su {total}', { total: b.denominator })}</span></> : '—'}</div>
          <div className="sh-number__label">{t('Benefici raggiunti, sulle misure scadute')}</div>
          {b?.note && <p className="small muted sh-tight">{b.note}</p>}
        </div>
        <div className="card sh-number">
          <div className="sh-number__value">{c?.pct !== null && c?.pct !== undefined ? `${c.pct}%` : '—'}</div>
          <div className="sh-number__label">{t('Costo sostenuto sul previsto')}{c?.period ? `, ${c.period}` : ''}</div>
          {c && <p className="small muted sh-tight">{t('{actual} su {planned}.', { actual: euro(c.actualEur), planned: euro(c.plannedEur) })}</p>}
        </div>
        <div className="card sh-number">
          <div className="sh-number__value">{o.numbers.awaitingDecision}</div>
          <div className="sh-number__label">{t('In attesa di decisione')}</div>
        </div>
      </div>
      {o.capacityCost && (
        <p className="small">
          <strong>{t('Costi comuni {year}:', { year: o.capacityCost.year })}</strong> {euro(o.capacityCost.amountEur)}. {o.capacityCost.note}
        </p>
      )}
    </>
  );
}

/** «Proponi un'iniziativa»: prima gli spunti già pronti (un clic), poi quattro campi. */
function ProposeDialog({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const me = useMe();
  const sugg = useSuggestions(true);
  const systems = useSystems();
  const propose = usePropose();
  const [from, setFrom] = useState<Suggestion | null>(null);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [process, setProcess] = useState('');
  const [systemIds, setSystemIds] = useState<string[]>([]);
  const mineOnly = me.data?.role === 'system_owner';
  const choices = (systems.data ?? []).filter((s) => !mineOnly || s.ownerId === me.data?.id).filter((s) => s.status !== 'retired');

  function use(s: Suggestion) {
    setFrom(s);
    setTitle(s.prefill.title);
    setObjective(s.prefill.objectiveText ?? '');
    setProcess(s.prefill.processName);
    setSystemIds(s.prefill.systemIds);
  }
  function submit() {
    if (title.trim().length < 3) return t('Dai un titolo all’iniziativa.');
    if (objective.trim().length < 10) return t('Scrivi a che cosa serve, in almeno 10 caratteri.');
    if (process.trim().length < 2) return t('Indica il processo che cambia.');
    if (!systemIds.length) return t('Scegli almeno un impiego.');
    propose.mutate(
      { title: title.trim(), objectiveText: objective.trim(), processName: process.trim(), systemIds, origin: from?.prefill.origin ?? 'planned', ...(from ? { fromSuggestion: { type: from.source.type, id: from.source.id } } : {}) },
      { onSuccess: (d) => { onClose(); if (d.id) nav(iniHref(d.id)); } },
    );
    return null;
  }
  const list = sugg.data ?? [];
  return (
    <FormDialog
      title={t('Proponi un’iniziativa')}
      description={t('Quattro campi. Costi e benefici li aggiungi dopo, nella scheda.')}
      confirmLabel={t('Crea la bozza')}
      pending={propose.isPending}
      error={propose.error}
      onSubmit={submit}
      onClose={onClose}
    >
      {list.length > 0 && (
        <section aria-label={t('Dal Wizard e dal registro')}>
          <p className="field__label">{t('Dal Wizard e dal registro')}</p>
          <ul className="sh-todos">
            {list.map((s) => (
              <li key={s.source.id} className="sh-todo">
                <div className="sh-todo__text">
                  <span className="sh-todo__title">{s.prefill.title}</span>
                  <span className="small muted">{s.source.label}</span>
                  {s.workplaceNotice && <span className="small">{s.workplaceNotice}</span>}
                </div>
                <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => use(s)} aria-pressed={from?.source.id === s.source.id}>
                  {from?.source.id === s.source.id ? t('In uso') : t('Usa questo')}
                  <span className="sr-only">: {s.prefill.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Field label={t('Titolo')} value={title} onChange={setTitle} help={t('Una frase che dica il risultato, es. «Pratiche lavorate più in fretta».')} />
      <Field label={t('A che cosa serve per l’organizzazione')} value={objective} onChange={setObjective} area />
      <Field label={t('Processo che cambia')} value={process} onChange={setProcess} help={t('es. Lavorazione delle pratiche')} />
      <fieldset className="field">
        <legend className="field__label">{t('Impieghi collegati')}</legend>
        {choices.length === 0 ? (
          <p className="small muted">{systems.isPending ? t('Sto leggendo gli impieghi…') : t('Nessun impiego che puoi collegare.')}</p>
        ) : (
          <ul className="plain-list ini-checks">
            {choices.map((s) => (
              <li key={s.id}>
                <label>
                  <input type="checkbox" checked={systemIds.includes(s.id)} onChange={(e) => setSystemIds((xs) => (e.target.checked ? [...xs, s.id] : xs.filter((x) => x !== s.id)))} /> {s.shortName || s.name}
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
    </FormDialog>
  );
}

/** «Iniziative e valore» (§10.1): che cosa tocca a me, le iniziative come frasi, tre numeri ripiegati. */
export function InitiativesPage() {
  const q = useInitiatives();
  const [proposing, setProposing] = useState(false);
  if (q.isPending) return <div className="inc-page"><StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Sto leggendo le iniziative…') }} /><Loading label={t('Caricamento delle iniziative…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={TITLE} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Non riesco a leggere le iniziative'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  const o = q.data;
  const first = o.todo[0];
  const open = o.items.filter((r) => !['stopped', 'rejected'].includes(r.status));
  const closed = o.items.filter((r) => ['stopped', 'rejected'].includes(r.status));
  const proposeBtn = (primary: boolean) => (
    <button type="button" className={primary ? 'btn btn--primary btn--cta' : 'btn btn--sm'} onClick={() => setProposing(true)}>{t('Proponi un’iniziativa')}</button>
  );
  return (
    <div className="inc-page ini-page">
      <StatusHeader
        title={TITLE}
        status={o.headline || LEAD}
        actor={
          first
            ? { who: 'you', does: lowerFirst(first.heading) }
            : { who: 'none', label: t('Nessuna iniziativa aspetta te'), meanwhile: o.canPropose ? t('se hai un progetto AI in mente, proponilo: bastano quattro campi.') : t('qui vedi come vanno le iniziative; non c’è niente da fare per te.') }
        }
        action={
          first ? (
            <Link className="btn btn--primary btn--cta" to={iniHref(first.initiativeId)}>{first.actionLabel}<span className="sr-only">: {first.heading}</span></Link>
          ) : o.canPropose ? proposeBtn(true) : undefined
        }
      >
        <p className="small muted">{LEAD}</p>
      </StatusHeader>

      {o.todo.length > 0 && (
        <section className="inc-todo has-items" aria-labelledby="ini-todo-h">
          <h2 id="ini-todo-h" className="card__title">{t('Da fare per te')}</h2>
          <ul className="sh-todos" aria-label={t('Da fare per te')}>{o.todo.map((td) => <TodoRow key={`${td.kind}-${td.initiativeId}`} todo={td} />)}</ul>
        </section>
      )}

      <section aria-labelledby="ini-list-h">
        <h2 id="ini-list-h" className="eyebrow">{t('Iniziative')}</h2>
        {open.length ? (
          <ul className="sh-cases" aria-label={t('Iniziative')}>{open.map((r) => <Row key={r.id} r={r} />)}</ul>
        ) : (
          <EmptyState title={t('Nessuna iniziativa aperta')}>
            {o.canPropose
              ? t('Proponi la prima: titolo, a che cosa serve, processo e impieghi. I costi e i benefici li aggiungi dopo, con calma.')
              : tx('Quando qualcuno proporrà un’iniziativa, la vedrai qui. Intanto puoi guardare gli <link>impieghi AI</link>.', { link: (c) => <Link to="/sistemi">{c}</Link> })}
          </EmptyState>
        )}
        {first && o.canPropose && <p className="small">{t('Hai un’altra idea?')} {proposeBtn(false)}</p>}
      </section>

      {o.items.length > 0 && (
        <details className="collapsible">
          <summary>{t('Tre numeri')} <span className="inc-details__hint">{t('benefici raggiunti, costo sul previsto, decisioni in attesa')}</span></summary>
          <Numbers o={o} />
        </details>
      )}
      {closed.length > 0 && (
        <details className="collapsible">
          <summary>{t('Iniziative fermate o non approvate')} <span className="inc-details__hint">{closed.length}</span></summary>
          <ul className="sh-cases" aria-label={t('Iniziative fermate o non approvate')}>{closed.map((r) => <Row key={r.id} r={r} />)}</ul>
        </details>
      )}

      <WhyItMatters
        why={t('Un progetto AI vale se rende più di quanto costa, contando tutto e al netto di ciò che sarebbe successo comunque. Fissare prima obiettivo e confronto evita di aggiustarli dopo aver visto i risultati.')}
        example={t('Se l’ufficio è più veloce anche senza AI per un calo delle pratiche, quel guadagno non è dell’AI.')}
        law={t('Nessuna norma specifica; per le misure sul lavoro delle persone, art. 4 dello Statuto dei lavoratori se la misura nasce da strumenti di lavoro')}
        checkWithLawyer
      />
      {proposing && <ProposeDialog onClose={() => setProposing(false)} />}
    </div>
  );
}
