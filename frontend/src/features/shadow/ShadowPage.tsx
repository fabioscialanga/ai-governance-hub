import { useState, type ReactNode } from 'react';
import { isMyTurn } from '../../lib/myTurn';
import { Link } from 'react-router';
import { useAnswerNeed, useAuthorisedTools, useShadowOverview, type CaseRow, type NeedRow, type ShadowOverview, type TodoItem } from '../../api/shadow';
import { ErrorState, Loading } from '../../components/States';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { RationaleDialog } from '../../components/RationaleDialog';
import { mediumDate } from '../../lib/format';
import { Choice } from '../oversight/OversightShared';
import { caseHref, dueText, Explain, NoNamesNotice, ServerError } from './ShadowShared';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const TITLE = t('Usi non autorizzati di strumenti AI');
const SUBTITLE = t('Ogni uso non autorizzato segnala un bisogno: lo copriamo e intanto limitiamo i rischi.');

function todoHref(it: TodoItem): string | null {
  if (it.caseId) return caseHref(it.caseId);
  if (it.kind === 'shadow_ai_population') return `/attivita/${it.taskId}`;
  return null;
}

function TodoRow({ t: it, onAnswer }: { t: TodoItem; onAnswer: (id: string) => void }) {
  const to = todoHref(it);
  const due = dueText(it.dueDate, it.dueAt);
  return (
    <li className="sh-todo">
      <div className="sh-todo__text">
        <span className="sh-todo__title">{it.heading}</span>
        <span className="small">{it.sentence}</span>
        <span className="small muted">
          <strong>{t('Perché tocca a te:')}</strong> {it.why.replace(/^Tocca a te perché /, '').replace(/^Your turn because /, '')}
          {due ? ` · ${due}` : ''}
        </span>
      </div>
      {to ? (
        <Link className="btn btn--sm btn--outline-blue" to={to}>
          {it.actionLabel}
          <span className="sr-only">: {it.heading}</span>
        </Link>
      ) : it.needId ? (
        <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => onAnswer(it.needId!)}>
          {it.actionLabel}
          <span className="sr-only">: {it.heading}</span>
        </button>
      ) : null}
    </li>
  );
}

/** Che cosa succede dopo il tuo passo, per ogni passo del caso (parole nostre: il server non lo manda). */
const AFTER_STEP: Record<string, string> = {
  source_check: t('Se la segnalazione è fondata, il caso passa alla valutazione del rischio.'),
  risk: t('Con il rischio valutato si sceglie la misura: se serve, avvisiamo il DPO o chi tutela i brevetti.'),
  containment: t('Con la misura registrata il rischio è limitato; poi si guarda il bisogno che ha spinto a usare lo strumento.'),
  block_decision: t('Se il blocco è approvato si applica; altrimenti si sceglie un’altra misura.'),
  need: t('Con il bisogno descritto, il CAIO decide come coprirlo.'),
  resolution: t('La decisione arriva all’ufficio; se serve un progetto, parte nel Wizard.'),
  regularisation: t('Avviato il progetto, per 60 giorni si osserva che l’uso non si ripresenti.'),
  monitoring: t('Finita l’osservazione, chiude una persona che non ha gestito il caso.'),
  closure: t('Il caso si chiude e resta nel registro.'),
};

function CaseList({ rows, label, todo = [] }: { rows: CaseRow[]; label: string; todo?: TodoItem[] }) {
  return (
    <ul className="sh-cases" aria-label={label}>
      {rows.map((c) => {
        const td = isMyTurn(c) ? todo.find((x) => x.caseId === c.id) ?? null : null;
        // SH.13: se il server manda le frasi della riga, valgono quelle
        const what = (c.myTurnHeading ?? td?.heading ?? c.stepLabel).replace(/^Tocca a te\s*:?\s*/i, '').replace(/^Your turn\s*:?\s*/i, '');
        const why = c.why ?? td?.why ?? null;
        const after = c.afterThis ? c.afterThis.replace(/^Poi:\s*/i, '') : AFTER_STEP[c.step];
        return (
          <li key={c.id}>
            <Link to={caseHref(c.id)} className={`sh-case sh-case--${c.specificRisk ?? 'none'}`}>
              <span className="sh-case__sentence">
                <strong>{c.toolName}</strong>{c.orgUnitName ? ` · ${c.orgUnitName}` : ''}: {c.sentence}
              </span>
              {isMyTurn(c) ? (
                <span className="sh-case__mine">
                  <strong>{t('Tocca a te: {what}.', { what: what.charAt(0).toLowerCase() + what.slice(1) })}</strong>
                  {why ? <> {t('Perché:')} {why.replace(/^Tocca a te perché /, '').replace(/^Your turn because /, '')}</> : null}
                  {after ? <> {t('Dopo:')} {after}</> : null}
                </span>
              ) : c.waitingFor || c.waitingSentence ? (
                <span className="small muted">
                  {t('{who}: tu non devi fare niente.', { who: c.waitingFor ? t('Ora tocca a {name} ({role})', { name: c.waitingFor.name, role: c.waitingFor.roleLabel }) : c.waitingSentence!.replace(/\.$/, '') })}
                </span>
              ) : null}
              <span className="inc-row__go" aria-hidden="true">{isMyTurn(c) ? `${c.actionLabel ?? td?.actionLabel ?? t('Apri il caso')} →` : t('Vedi il caso →')}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Numbers({ o }: { o: ShadowOverview }) {
  const cov = o.indicators.covered;
  const route = o.indicators.officialRoute;
  return (
    <div className="sh-numbers">
      <div className="card sh-number">
        <div className="sh-number__value">{cov.numerator} <span className="muted">{t('su {n}', { n: cov.denominator })}</span></div>
        <div className="sh-number__label">{cov.since ? t('Bisogni coperti, casi rilevati dal {date}', { date: mediumDate(cov.since) }) : t('Bisogni coperti')}</div>
        {cov.note && <p className="small muted sh-tight">{cov.note}</p>}
      </div>
      <div className="card sh-number">
        <div className="sh-number__value">{route.medianDays !== null ? tp('{count} giorno|{count} giorni', route.medianDays) : '—'}</div>
        <div className="sh-number__label">
          {route.declaredDays !== null ? t('Tempo per ottenere uno strumento autorizzato (dichiarato: {days})', { days: route.declaredDays }) : t('Tempo per ottenere uno strumento autorizzato')}
        </div>
        {route.note && <p className="small muted sh-tight">{route.note}{route.requests ? ` ${t('Richieste considerate: {n}.', { n: route.requests })}` : ''}</p>}
      </div>
    </div>
  );
}

const ANSWERS = [
  { value: 'project_started', label: t('Avvio un nuovo progetto'), example: t('nel Wizard') },
  { value: 'alternative', label: t('Indico uno strumento già autorizzato') },
  { value: 'not_now', label: t('Non per ora') },
] as const;

function AnswerDialog({ need, onClose }: { need: NeedRow; onClose: () => void }) {
  const answer = useAnswerNeed();
  const tools = useAuthorisedTools();
  const [choice, setChoice] = useState<string | null>(null);
  const [systemId, setSystemId] = useState('');
  return (
    <RationaleDialog
      title={t('Rispondi al bisogno raccontato')}
      description={t('{unit}: «{hint}». La risposta arriva a chi l’ha raccontato con il suo codice, senza il suo nome.', { unit: need.orgUnitName, hint: need.needHint })}
      confirmLabel={t('Registra la risposta')}
      pending={answer.isPending}
      serverError={answer.error ? <ServerError error={answer.error} /> : null}
      validateExtra={() => (!choice ? t('Scegli una risposta.') : choice === 'alternative' && !systemId ? t('Scegli lo strumento.') : null)}
      onSubmit={(rationale) => answer.mutate({ id: need.id, answer: choice!, systemId: choice === 'alternative' ? systemId : undefined, rationale }, { onSuccess: onClose })}
      onClose={onClose}
    >
      <Choice legend={t('Che cosa rispondi?')} name="need-answer" options={ANSWERS} value={choice} onChange={setChoice} />
      {choice === 'project_started' && <p className="small">{tx('Avvia il progetto da <link>Nuovo progetto</link>, poi registra qui la risposta.', { link: (c) => <Link to="/wizard">{c}</Link> })}</p>}
      {choice === 'alternative' && (
        <div className="field">
          <label className="field__label" htmlFor="need-tool">{t('Strumento autorizzato')}</label>
          <select id="need-tool" className="select" value={systemId} onChange={(e) => setSystemId(e.target.value)}>
            <option value="">{t('Scegli…')}</option>
            {(tools.data?.items ?? []).map((tool) => <option key={tool.systemId} value={tool.systemId}>{tool.name}</option>)}
          </select>
        </div>
      )}
    </RationaleDialog>
  );
}

/** «Usi non autorizzati» (§8.1): che cosa chiede la mia attenzione, i casi aperti come frasi, due numeri. */
export function ShadowPage() {
  const q = useShadowOverview();
  const [answering, setAnswering] = useState<string | null>(null);
  const header = (status: string, actor: Actor, action?: ReactNode) => <StatusHeader title={TITLE} status={status} actor={actor} action={action} />;
  if (q.isPending) return <div className="inc-page">{header(SUBTITLE, { who: 'none', label: t('Sto controllando i casi…') })}<Loading label={t('Caricamento dei casi…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={t('Usi non autorizzati')} />;
  if (q.isError) return <div className="inc-page">{header(SUBTITLE, { who: 'none', label: t('Non riesco a leggere i casi') })}<ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  const o = q.data;
  const first = o.nextStep.primaryAction ? o.todo[0] : undefined;
  const firstHref = first ? todoHref(first) : null;
  const need = o.needs.find((n) => n.id === answering) ?? null;
  return (
    <div className="inc-page sh-page">
      {header(
        first
          ? `${tp('Hai una cosa da fare: inizia dalla prima.|Hai {count} cose da fare: inizia dalla prima.', o.todo.length)} ${SUBTITLE}`
          : `${SUBTITLE} ${t('Se vedi usare uno strumento AI non autorizzato, segnalalo: anche senza il tuo nome.')}`,
        first
          ? { who: 'you', does: `${first.heading.replace(/^Tocca a te\s*:?\s*/i, '').replace(/^Your turn\s*:?\s*/i, '').charAt(0).toLowerCase()}${first.heading.replace(/^Tocca a te\s*:?\s*/i, '').replace(/^Your turn\s*:?\s*/i, '').slice(1)}${dueText(first.dueDate, first.dueAt) ? ` (${dueText(first.dueDate, first.dueAt)})` : ''}` }
          : { who: 'none', label: o.nextStep.heading || t('Niente da fare per te adesso'), meanwhile: o.nextStep.meanwhile ?? t('puoi segnalare un uso, se ne vedi uno.') },
        first ? (
          firstHref ? (
            <Link className="btn btn--primary btn--cta" to={firstHref}>{first.actionLabel}<span className="sr-only">: {first.heading}</span></Link>
          ) : first.needId ? (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setAnswering(first.needId)}>{first.actionLabel}</button>
          ) : undefined
        ) : (
          <Link className="btn btn--primary btn--cta" to="/shadow-ai/segnala">{t('Segnala un uso')}</Link>
        ),
      )}
      {first && <p className="small"><Link to="/shadow-ai/segnala">{t('Segnala un uso')}</Link> · {t('anche senza il tuo nome.')}</p>}
      <NoNamesNotice text={o.notice} />
      {o.weakAnonymity && <p className="notice notice--warn small">{t('La vostra organizzazione ha poche persone sulla piattaforma: l’anonimato delle segnalazioni è più debole del solito.')}</p>}

      {o.todo.length > 0 ? (
        <section className="inc-todo has-items" aria-labelledby="sh-todo-h">
          <h2 id="sh-todo-h" className="card__title">{t('Da fare per te')}</h2>
          <ul className="sh-todos" aria-label={t('Da fare per te')}>
            {o.todo.map((it) => <TodoRow key={it.taskId} t={it} onAnswer={setAnswering} />)}
          </ul>
        </section>
      ) : null}

      <details className="collapsible">
        <summary>{t('Due numeri sull’andamento')} <span className="inc-details__hint">{t('bisogni coperti e tempo per avere uno strumento autorizzato')}</span></summary>
        <Numbers o={o} />
      </details>

      <Explain>
        <p className="sh-tight">{tx('Quando qualcuno usa uno strumento AI che l’organizzazione non ha autorizzato, qui si fanno due cose insieme: si <b>limita il rischio</b> (dati usciti, testi mandati ai clienti senza controllo) e si <b>copre il bisogno</b> che ha spinto a usarlo. Bloccare soltanto sposta il problema dove non si vede.', { b: (c) => <strong>{c}</strong> })}</p>
        <ol className="plain-list small">
          <li>{t('Chiunque segnala, anche senza il proprio nome.')}</li>
          <li>{t('Compliance o Security valutano il rischio e le tre tutele (dati personali, segreti aziendali, brevetti): se serve, il DPO o la funzione proprietà industriale ricevono un’attività entro 4 ore.')}</li>
          <li>{t('Si sceglie una misura proporzionata; bloccare lo strumento si può solo se il rischio non può aspettare o se c’è già un’alternativa autorizzata.')}</li>
          <li>{t('Il responsabile dell’ufficio descrive il bisogno; il CAIO decide come coprirlo (autorizzare con regole, sperimentare fino a una data, indicare uno strumento già autorizzato, vietare).')}</li>
          <li>{t('Per 60 giorni si osserva che l’uso non si ripresenti, poi chiude una persona che non ha gestito il caso.')}</li>
        </ol>
        <p className="small muted sh-tight">{t('I riferimenti di legge (protezione dei dati, Statuto dei lavoratori, segreto commerciale) sono da verificare con un legale. La piattaforma non individua le persone e non suggerisce sanzioni.')}</p>
      </Explain>

      {o.boardSummary && (
        <section className="card" aria-labelledby="sh-board-h">
          <h2 id="sh-board-h" className="card__title">{t('Casi ad alto rischio aperti')}</h2>
          {o.boardSummary.highRiskOpen.length === 0 ? (
            <p className="sh-tight">{t('Nessuno.')}</p>
          ) : (
            <ul className="plain-list">
              {o.boardSummary.highRiskOpen.map((c, i) => (
                <li key={i}>{c.toolName} · {c.orgUnitName ?? t('un ufficio con meno di 5 persone coinvolte (non indicato per riservatezza)')}</li>
              ))}
            </ul>
          )}
          <p className="small muted sh-tight">{t('Il vertice vede il quadro d’insieme: il dettaglio dei casi lo seguono CAIO, Compliance, Security e chi fa le verifiche. Niente da fare per te, salvo quando ti arriva una decisione di riserva.')}</p>
        </section>
      )}

      {o.permissions.canSeeCases && (
        <section aria-labelledby="sh-cases-h">
          <h2 id="sh-cases-h" className="eyebrow">{t('Usi aperti')}</h2>
          {o.cases.length ? <CaseList rows={o.cases} label={t('Usi aperti')} todo={o.todo} /> : <p className="muted">{t('Nessun uso aperto che tu possa vedere.')}</p>}
        </section>
      )}

      {o.needs.length > 0 && (
        <section aria-labelledby="sh-needs-h">
          <h2 id="sh-needs-h" className="eyebrow">{t('Bisogni raccontati')}</h2>
          <ul className="sh-todos" aria-label={t('Bisogni raccontati')}>
            {o.needs.map((n) => (
              <li key={n.id} className="sh-todo">
                <div className="sh-todo__text">
                  <span className="sh-todo__title">{n.orgUnitName}: «{n.needHint}»</span>
                  <span className="small muted">{n.receivedOn ? `${t('Raccontato il {date}.', { date: mediumDate(n.receivedOn) })} ` : ''}{n.status === 'answered' ? (n.answerLabel ? t('Risposta: {answer}.', { answer: n.answerLabel }) : t('Risposta: data.')) : t('Aspetta la tua risposta.')}</span>
                </div>
                {n.status !== 'answered' && o.permissions.canAnswerNeeds && <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setAnswering(n.id)}>{t('Rispondi')}<span className="sr-only">: {n.needHint}</span></button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {o.closedCases.length > 0 && (
        <details className="collapsible">
          <summary>{t('Casi chiusi')} <span className="inc-details__hint">{o.closedCases.length}</span></summary>
          <CaseList rows={o.closedCases} label={t('Casi chiusi')} />
        </details>
      )}
      <details className="collapsible">
        <summary>{t('Segnalazioni ricevute')} <span className="inc-details__hint">{t('per canale')}</span></summary>
        <ul className="plain-list small">
          {o.reportsByChannel.map((r) => (
            <li key={r.channel}>{r.label}: <strong>{r.band === 'lt_k' ? t('meno di {k}', { k: o.k }) : r.count ?? 0}</strong></li>
          ))}
        </ul>
        <p className="small muted">{t('Sotto {k} il numero non si mostra per proteggere chi ha segnalato. Un calo improvviso delle segnalazioni è un segnale da capire, non un successo.', { k: o.k })}</p>
      </details>
      <p className="small"><Link to="/strumenti">{t('Strumenti che puoi usare')}</Link></p>

      {need && <AnswerDialog need={need} onClose={() => setAnswering(null)} />}
    </div>
  );
}
