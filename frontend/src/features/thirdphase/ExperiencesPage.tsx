import { useState } from 'react';
import { useMe, useSystems } from '../../api/hooks';
import {
  OUTCOME_LABEL, useCheckExperience, useEditExperience, useExperienceChecks, useExperiences, useMyExperiences, useSubmitExperience, useWithdrawExperience,
  type CheckItem, type Experience, type ExperienceInput, type MyExperience, type Outcome,
} from '../../api/culture';
import { StatusHeader } from '../../components/StatusHeader';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { t, tp } from '../../i18n';
import { dayText, Field, FormDialog, IniError } from '../initiatives/IniShared';

const TITLE = t('Esperienze d’uso');
const LEAD = t('Racconti brevi di chi usa gli strumenti AI: com’è andata, anche quando è andata male. Si pubblicano senza nome.');
const CHECKERS = ['hr', 'compliance', 'caio'];

/** Il testo resta com'è stato scritto: solo testo, a capo compresi. */
function Story({ e }: { e: Experience }) {
  return (
    <>
      <p className="small exp-text"><strong>{t('Che cosa dovevo fare:')}</strong> {e.activity}</p>
      <p className="small exp-text"><strong>{t('Che cosa ho fatto:')}</strong> {e.whatWasDone}</p>
      <p className="small exp-text"><strong>{t('Consiglio:')}</strong> {e.advice}</p>
    </>
  );
}

function Card({ e }: { e: Experience }) {
  return (
    <li className="card exp-card">
      <p className="exp-card__head">
        <strong>{e.title}</strong> <span className={`exp-outcome exp-outcome--${e.outcome}`}>{e.outcomeLabel}</span>
      </p>
      <p className="small muted">{e.tool}{e.publishedOn ? t(' · pubblicata il {date}', { date: dayText(e.publishedOn) }) : ''}{e.authorName ? t(' · di {name}', { name: e.authorName }) : ''}{e.countsInIndicator ? '' : t(' · scritta per conto di altri')}</p>
      <p className="small exp-text"><strong>{t('Consiglio:')}</strong> {e.advice}</p>
      <details className="exp-more">
        <summary>{t('Leggi il racconto')}<span className="sr-only">: {e.title}</span></summary>
        <p className="small exp-text"><strong>{t('Che cosa dovevo fare:')}</strong> {e.activity}</p>
        <p className="small exp-text"><strong>{t('Che cosa ho fatto:')}</strong> {e.whatWasDone}</p>
      </details>
    </li>
  );
}

function ExperienceDialog({ texts, mine, onClose, onDone }: { texts: { formWarning: string; showNameNote: string }; mine?: MyExperience; onClose: () => void; onDone: (m: string) => void }) {
  const submit = useSubmitExperience();
  const edit = useEditExperience(mine?.id ?? '');
  const systems = useSystems();
  const [title, setTitle] = useState(mine?.title ?? '');
  const [activity, setActivity] = useState(mine?.activity ?? '');
  const [done, setDone] = useState(mine?.whatWasDone ?? '');
  const [outcome, setOutcome] = useState<Outcome | null>(mine?.outcome ?? null);
  const [advice, setAdvice] = useState(mine?.advice ?? '');
  const [systemId, setSystemId] = useState(mine?.systemId ?? '');
  const [toolName, setToolName] = useState(mine?.toolName ?? '');
  const [showName, setShowName] = useState(mine?.authorVisible ?? false);
  const [onBehalf, setOnBehalf] = useState(mine?.writtenOnBehalf ?? false);
  const [noConf, setNoConf] = useState(false);
  const m = mine ? edit : submit;
  const tools = (systems.data ?? []).filter((x) => x.status !== 'retired');
  return (
    <FormDialog
      title={mine ? t('Correggi e rinvia la tua esperienza') : t('Racconta un’esperienza')}
      description={texts.formWarning}
      confirmLabel={mine ? t('Rinvia') : t('Invia il racconto')}
      pending={m.isPending}
      error={m.error}
      onClose={onClose}
      onSubmit={() => {
        if (title.trim().length < 5) return t('Dai un titolo al racconto, almeno 5 caratteri.');
        if (activity.trim().length < 10) return t('Scrivi che cosa dovevi fare, almeno 10 caratteri.');
        if (done.trim().length < 10) return t('Scrivi che cosa hai fatto con lo strumento, almeno 10 caratteri.');
        if (!outcome) return t('Scegli com’è andata.');
        if (advice.trim().length < 10) return t('Scrivi un consiglio, almeno 10 caratteri.');
        if (!systemId && toolName.trim().length < 2) return t('Scegli lo strumento dall’elenco o scrivine il nome.');
        if (!noConf) return t('Conferma che nel racconto non ci sono dati personali o riservati.');
        const input: ExperienceInput = {
          title: title.trim(), activity: activity.trim(), whatWasDone: done.trim(), outcome, advice: advice.trim(), ...(systemId ? { systemId } : { toolName: toolName.trim() }),
          authorVisible: showName, writtenOnBehalf: onBehalf, noConfidentialDeclared: true,
        };
        if (mine) edit.mutate({ ...input, version: mine.version }, { onSuccess: () => { onDone(t('Il racconto è stato rinviato: una persona lo controlla di nuovo.')); onClose(); } });
        else submit.mutate(input, { onSuccess: (r) => { onDone(r.whatHappensNext ?? t('Grazie: una persona controlla che non ci siano dati personali, poi lo pubblichiamo senza il tuo nome.')); onClose(); } });
        return null;
      }}
    >
      <Field label={t('Titolo')} value={title} onChange={setTitle} help={t('Una frase, es. «Riassunto delle email di un progetto».')} />
      <Field label={t('Che cosa dovevi fare?')} value={activity} onChange={setActivity} area />
      <Field label={t('Che cosa hai fatto con lo strumento?')} value={done} onChange={setDone} area />
      <fieldset className="field">
        <legend className="field__label">{t('Com’è andata?')}</legend>
        {(Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => (
          <label key={o} className="choice-line"><input type="radio" name="exp-out" checked={outcome === o} onChange={() => setOutcome(o)} /> {OUTCOME_LABEL[o]}</label>
        ))}
      </fieldset>
      <Field label={t('Che cosa consiglieresti?')} value={advice} onChange={setAdvice} area />
      <div className="field">
        <label className="field__label" htmlFor="exp-sys">{t('Strumento')}</label>
        <select id="exp-sys" className="select" value={systemId} onChange={(e) => setSystemId(e.target.value)}>
          <option value="">{t('Non è nell’elenco: lo scrivo io')}</option>
          {tools.map((x) => <option key={x.id} value={x.id}>{x.shortName || x.name}</option>)}
        </select>
      </div>
      {!systemId && <Field label={t('Nome dello strumento')} value={toolName} onChange={setToolName} />}
      <label className="choice-line"><input type="checkbox" checked={showName} onChange={(e) => setShowName(e.target.checked)} /> {t('Mostra il mio nome')}</label>
      <p className="small muted">{texts.showNameNote}</p>
      <label className="choice-line"><input type="checkbox" checked={onBehalf} onChange={(e) => setOnBehalf(e.target.checked)} /> {t('L’ho scritta per conto di altri (si pubblica ma non si conta)')}</label>
      <label className="choice-line"><input type="checkbox" checked={noConf} onChange={(e) => setNoConf(e.target.checked)} /> {t('Nel racconto non ci sono nomi di clienti o colleghi né dati riservati')}</label>
    </FormDialog>
  );
}

function CheckRow({ c, onMsg }: { c: CheckItem; onMsg: (m: string) => void }) {
  const check = useCheckExperience(c.id);
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState('');
  return (
    <li className="card exp-card">
      <p className="exp-card__head"><strong>{c.title}</strong> <span className={`exp-outcome exp-outcome--${c.outcome}`}>{c.outcomeLabel}</span></p>
      <p className="small muted">{c.tool}{c.dueOn ? t(' · da controllare entro il {date}', { date: dayText(c.dueOn) }) : ''}{c.writtenOnBehalf ? t(' · scritta per conto di altri') : ''}</p>
      <Story e={c} />
      <div className="exp-actions">
        <button type="button" className="btn btn--primary btn--sm" disabled={check.isPending} onClick={() => check.mutate({ decision: 'publish' }, { onSuccess: (r) => onMsg(r.whatHappensNext ?? t('«{title}» è pubblicata.', { title: c.title })) })}>
          {t('Pubblica')}<span className="sr-only">: {c.title}</span>
        </button>
        <button type="button" className="btn btn--sm" onClick={() => setReturning(true)}>{t('Restituisci all’autore')}<span className="sr-only">: {c.title}</span></button>
      </div>
      <IniError error={check.error} />
      {returning && (
        <FormDialog
          title={t('Restituisci «{title}»', { title: c.title })}
          description={t('Si restituisce solo per dati personali, riservati o per legge, mai per il merito. Il testo non si modifica: scrivi all’autore che cosa togliere.')}
          confirmLabel={t('Restituisci')}
          pending={check.isPending}
          error={check.error}
          onClose={() => setReturning(false)}
          onSubmit={() => {
            if (note.trim().length < 10) return t('Scrivi che cosa togliere, almeno 10 caratteri.');
            check.mutate({ decision: 'return', note: note.trim() }, { onSuccess: () => { onMsg(t('«{title}» è tornata all’autore con la tua nota.', { title: c.title })); setReturning(false); } });
            return null;
          }}
        >
          <Field label={t('Nota per l’autore')} value={note} onChange={setNote} area help={t('es. «Contiene il nome di un cliente: toglilo e rinvia».')} />
        </FormDialog>
      )}
    </li>
  );
}

function MyRow({ e, texts, onMsg }: { e: MyExperience; texts: { formWarning: string; showNameNote: string }; onMsg: (m: string) => void }) {
  const w = useWithdrawExperience(e.id);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <li className="small exp-mine">
      <strong>{e.title}</strong> · {e.statusLabel}
      {e.returnNote && <>{t(' — nota: «{note}»', { note: e.returnNote })}</>}
      {e.whatHappensNext && <span className="muted"> {e.whatHappensNext}</span>}
      <span className="exp-actions">
        {e.canEdit && <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setEditing(true)}>{t('Correggi e rinvia')}<span className="sr-only">: {e.title}</span></button>}
        {e.canWithdraw && !confirm && <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirm(true)}>{t('Ritira')}<span className="sr-only">: {e.title}</span></button>}
        {confirm && (
          <>
            <span>{t('Ritirarla? Sparisce dall’elenco e dopo 30 giorni si cancella.')}</span>
            <button type="button" className="btn btn--sm" disabled={w.isPending} onClick={() => w.mutate(undefined, { onSuccess: () => onMsg(t('«{title}» è ritirata.', { title: e.title })) })}>{t('Sì, ritira')}</button>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirm(false)}>{t('No')}</button>
          </>
        )}
      </span>
      <IniError error={w.error} />
      {editing && <ExperienceDialog texts={texts} mine={e} onClose={() => setEditing(false)} onDone={onMsg} />}
    </li>
  );
}

/** «Esperienze d'uso» (§10.1): per tutti. Prima il racconto (o i controlli che toccano a me), poi l'elenco. */
export function ExperiencesPage() {
  const me = useMe();
  const [outcome, setOutcome] = useState<Outcome | ''>('');
  const q = useExperiences(outcome ? { outcome } : {});
  const mine = useMyExperiences();
  const role = me.data?.role ?? '';
  const checks = useExperienceChecks(CHECKERS.includes(role));
  const [writing, setWriting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [shown, setShown] = useState(6);
  if (q.isPending) return <div className="inc-page"><StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Sto leggendo le esperienze…') }} /><Loading label={t('Caricamento delle esperienze…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={TITLE} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Non riesco a leggere le esperienze'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  const p = q.data!;
  const toCheck = checks.data?.items ?? [];
  const write = (primary: boolean) => <button type="button" className={primary ? 'btn btn--primary btn--cta' : 'btn btn--sm'} onClick={() => setWriting(true)}>{t('Racconta un’esperienza')}</button>;
  return (
    <div className="inc-page exp-page">
      <StatusHeader
        title={TITLE}
        status={p.summary.headline || LEAD}
        actor={toCheck.length
          ? { who: 'you', does: tp('controlla un’esperienza prima della pubblicazione|controlla {count} esperienze prima della pubblicazione', toCheck.length) }
          : { who: 'none', label: t('Se vuoi, racconta come è andata con uno strumento AI'), meanwhile: t('bastano cinque campi; nessuno vede chi l’ha scritta.') }}
        action={toCheck.length ? <a className="btn btn--primary btn--cta" href="#exp-checks">{t('Controlla le esperienze ({count})', { count: toCheck.length })}</a> : write(true)}
      >
        <p className="small muted">{LEAD}</p>
      </StatusHeader>

      {msg && <p className="notice" role="status">{msg}</p>}

      {toCheck.length > 0 && (
        <section id="exp-checks" className="inc-todo has-items" aria-labelledby="exp-checks-h">
          <h2 id="exp-checks-h" className="card__title">{t('Da controllare')}</h2>
          <p className="small">{checks.data!.guidance}</p>
          <ul className="plain-list exp-list" aria-label={t('Da controllare')}>{toCheck.map((c) => <CheckRow key={c.id} c={c} onMsg={setMsg} />)}</ul>
          <p className="small">{t('Vuoi raccontarne una anche tu?')} {write(false)}</p>
        </section>
      )}

      {p.results && (
        <section className="card exp-results" aria-labelledby="exp-res-h">
          <h2 id="exp-res-h" className="card__title">{t('Risultati del questionario, {period}', { period: p.results.periodLabel })}</h2>
          <p>{t('Percezioni {value} su 100', { value: p.results.perceptions ?? '—' })}{p.results.scaleNote ? ` (${p.results.scaleNote})` : ''}{t(' · risposte {count} su {total}', { count: p.results.respondents, total: p.results.invited })}{p.results.pct !== null ? ` (${p.results.pct}%)` : ''}.</p>
          {p.results.note && <p className="small muted">{p.results.note}</p>}
        </section>
      )}

      <section aria-labelledby="exp-list-h">
        <h2 id="exp-list-h" className="eyebrow">{t('Esperienze pubblicate')}</h2>
        <div className="field exp-filter">
          <label className="field__label" htmlFor="exp-f">{t('Com’è andata')}</label>
          <select id="exp-f" className="select" value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome | '')}>
            <option value="">{t('Tutte')}</option>
            {(Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
          </select>
        </div>
        {p.items.length ? (
          <ul className="plain-list exp-list" aria-label={t('Esperienze pubblicate')}>{p.items.slice(0, shown).map((e) => <Card key={e.id} e={e} />)}</ul>
        ) : (
          <EmptyState title={t('Nessuna esperienza pubblicata')}>{t('Racconta la prima: anche ciò che non ha funzionato serve agli altri.')}</EmptyState>
        )}
        {(shown < p.items.length || q.hasNextPage) && (
          <p>
            <button type="button" className="btn btn--sm" disabled={q.isFetchingNextPage} onClick={() => { if (shown + 10 > p.items.length && q.hasNextPage) void q.fetchNextPage(); setShown((n) => n + 10); }}>
              {q.isFetchingNextPage ? t('Sto leggendo…') : q.hasNextPage ? t('Mostra altre esperienze') : t('Mostra altre esperienze ({count})', { count: p.items.length - shown })}
            </button>
          </p>
        )}
      </section>

      {mine.data && mine.data.items.length > 0 && (
        <details className="collapsible" open={mine.data.items.some((e) => e.canEdit)}>
          <summary>{t('Le mie esperienze')} <span className="inc-details__hint">{t('{count}, le vedi solo tu', { count: mine.data.items.length })}</span></summary>
          <ul className="plain-list">{mine.data.items.map((e) => <MyRow key={e.id} e={e} texts={p.texts} onMsg={setMsg} />)}</ul>
          {mine.data.retentionNote && <p className="small muted">{mine.data.retentionNote}</p>}
        </details>
      )}

      <WhyItMatters why={p.texts.why} />
      {writing && <ExperienceDialog texts={p.texts} onClose={() => setWriting(false)} onDone={setMsg} />}
    </div>
  );
}
