import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CardRow, CardSuggestion, WizardCard } from '../../api/wizard';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Testo del server per «scegli tutto ciò che vale» (anche nei dati finti in inglese). */
const isChooseAll = (s: string) => s === 'Scegli tutto ciò che vale' /* i18n-ok: testo del server */ || s === t('Scegli tutto ciò che vale');

type Rows = Record<string, string[]>;

/** Visibilità del server: riga sempre visibile, oppure visibile se le risposte precedenti corrispondono a una combinazione. */
export function serverVisible(row: CardRow, answers: Rows): boolean {
  if (!row.visibleWhen) return true;
  return row.visibleWhen.some((combo) =>
    Object.entries(combo).every(([k, v]) => (v === null ? !answers[k]?.length : v === '*' ? !!answers[k]?.length : (answers[k] ?? []).includes(v))),
  );
}

function initial(card: WizardCard): Rows {
  const out: Rows = {};
  for (const r of card.rows) {
    const p = card.previous?.[r.id];
    if (!p?.length) continue;
    out[r.id] = r.input === 'choice' ? p.filter((k) => r.options.some((o) => o.key === k)) : p;
  }
  return out;
}

const isNonSo = (k: string) => k === 'non_so';

function answered(row: CardRow, keys: string[] | undefined): boolean {
  if (!keys?.length) return false;
  if (row.input === 'lines') return keys.filter((x) => x.trim()).length >= 2;
  if (row.input === 'date') return keys[0] === 'non_so' || /^\d{4}-\d{2}-\d{2}$/.test(keys[0]);
  return true;
}

export interface CardFormProps {
  card: WizardCard;
  /** Visibilità alternativa (correzione di una scheda ricostruita dalla banca). */
  visibility?: (answers: Rows) => Set<string>;
  primaryLabel: string;
  pending: boolean;
  error: ReactNode;
  onSubmit: (rows: Rows, extra?: { confirmedLines?: string[] }) => void;
  /** Azioni secondarie a sinistra (es. «Torna alla domanda precedente»). */
  secondary?: ReactNode;
  /** Testo sopra il titolo (es. «Domanda 7 di circa 14»). */
  eyebrow?: ReactNode;
  autoFocus?: boolean;
  /** 0.8.0: «non è così» su una proposta dell'assistente */
  onDismissProposal?: (proposalId: string) => void;
}

/** Citazione accanto alla voce proposta: da dove l'assistente l'ha letta. */
function SuggestionQuotes({ s, onDismiss }: { s: CardSuggestion; onDismiss?: (id: string) => void }) {
  if (!s.proposals.length) return null;
  return (
    <ul className="wz-suggest">
      {s.proposals.map((p) => (
        <li key={p.id}>
          {p.source === 'server' ? (
            <span>
              <strong>{t('Suggerimento prudente:')}</strong> {p.note ?? p.valueText}
            </span>
          ) : (
            <span>
              <strong>{t('Proposta: {text}.', { text: p.valueText })}</strong> {t('L’abbiamo letto qui:')} <q className="wz-suggest__quote">{p.quote}</q>
              {p.previously?.text && <span className="wz-suggest__before">{p.previously.text}</span>}
            </span>
          )}
          {onDismiss && p.source !== 'server' && (
            <button type="button" className="link-btn small" onClick={() => onDismiss(p.id)}>
              {t('Non è così')}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 0.8.5: una riga breve per ciascuna riga delicata: sì/no, niente di preselezionato. */
function LineChecks({ checks, value, onChange }: { checks: { line: string; question: string }[]; value: Record<string, 'yes' | 'no'>; onChange: (v: Record<string, 'yes' | 'no'>) => void }) {
  const name = useId();
  return (
    <fieldset className="wz-linechecks">
      <legend className="wz-row__legend">{t('E per le altre righe di questo lavoro?')}</legend>
      {checks.map((c, i) => (
        <div key={c.line} className="wz-linecheck">
          <span>{c.question}</span>
          <span className="wz-linecheck__opts">
            {(['yes', 'no'] as const).map((k) => (
              <label key={k} className={`wz-opt wz-opt--sm${value[c.line] === k ? ' is-on' : ''}`}>
                <input type="radio" name={`${name}-${i}`} checked={value[c.line] === k} onChange={() => onChange({ ...value, [c.line]: k })} />
                <span>{k === 'yes' ? t('sì') : t('no')}</span>
              </label>
            ))}
          </span>
          {value[c.line] === 'no' && (
            <span className="small wz-linecheck__no">{t('Allora quella riga è probabilmente un lavoro a sé: correggi «Sono passaggi dello stesso lavoro?» e scegli «lavori diversi», oppure rispondi pensando anche a lei.')}</span>
          )}
        </div>
      ))}
    </fieldset>
  );
}

/** 0.8.4: lavoro nato dall'unione di più righe: in alto, compatto, su ogni scheda. */
export function MergedLines({ m }: { m: { lines: string[]; text: string } }) {
  return (
    <p className="wz-merged">
      <strong>{t('Questo lavoro comprende:')}</strong> {m.lines.map((l) => `«${l}»`).join(' · ')}
      {(() => {
        // il testo del server ripete «Questo lavoro comprende…»: resta solo l'indicazione
        const hint = m.text.replace(/^(Questo lavoro comprende|This job includes)[^:]*:\s*/i, '');
        return hint ? <span className="wz-merged__hint"> — {hint}</span> : null;
      })()}
    </p>
  );
}

const opensText = (n: number) => tp('apre una domanda in più|apre {count} domande in più', n);

/**
 * 0.8.3 Q-IMP-02: le righe scritte dalla persona, sopra le due scelte. È il punto in cui si decide se le domande
 * raddoppiano: si dice che cosa comporta ciascuna scelta, e l'avviso del server se una riga fa pensare a persone valutate.
 */
function SplitLines({ card }: { card: WizardCard }) {
  const delicate = new Set(card.delicateLines ?? []);
  return (
    <div className="wz-split">
      <p className="wz-split__lead">{t('Hai scritto queste righe:')}</p>
      <ol className="wz-split__lines">
        {card.lines!.map((l) => (
          <li key={l} className={delicate.has(l) ? 'is-delicate' : undefined}>
            «{l}»{delicate.has(l) && <span className="wz-tag wz-tag--warn">{t('riguarda persone')}</span>}
          </li>
        ))}
      </ol>
      {card.warning && (
        <p className="wz-alert" role="note">
          {card.warning}
        </p>
      )}
      <p className="small" style={{ margin: 0 }}>{t('Da questa scelta dipende quante domande ti faccio: scegli tu, non c’è una risposta già segnata.')}</p>
      <ul className="wz-split__what">
        <li>
          {tx('<b>Passaggi dello stesso lavoro</b> (per esempio «trascrivere l’audio» e poi «riassumere la riunione»): le domande si fanno una volta sola.', { b: (c) => <strong>{c}</strong> })}
        </li>
        <li>
          {tx('<b>Lavori diversi</b> (cambia lo scopo o le persone su cui ha effetto): per ogni lavoro in più ti chiedo, scheda per scheda, se vale lo stesso.', { b: (c) => <strong>{c}</strong> })}
        </li>
      </ul>
    </div>
  );
}

/**
 * Una scheda del Wizard: una domanda (o una griglia di domande brevi dello stesso argomento), risposte chiuse,
 * «non so» sempre possibile. Le righe di una griglia compaiono solo quando servono (regola del server).
 */
export function CardForm({ card, visibility, primaryLabel, pending, error, onSubmit, secondary, eyebrow, autoFocus = true, onDismissProposal }: CardFormProps) {
  const [answers, setAnswers] = useState<Rows>(() => initial(card));
  // 0.8.5: «Vale anche per «riga»?» — sì/no per ogni riga delicata del lavoro unito (facoltativo)
  const [lineOk, setLineOk] = useState<Record<string, 'yes' | 'no'>>({});
  const [missing, setMissing] = useState<string | null>(null);
  // usi vietati: una voce spuntata ferma il Wizard e avvisa due persone → prima si chiede conferma, in pagina
  const [confirmStop, setConfirmStop] = useState<{ rowId: string; keys: string[]; labels: string[] } | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const prohibitedCard = card.id === PROHIBITED_CARD;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const ids = { title: useId(), why: useId(), missing: useId() };

  const visible = useMemo(() => {
    if (visibility) return visibility(answers);
    const acc: Rows = {};
    const set = new Set<string>();
    for (const r of card.rows) {
      if (!serverVisible(r, acc)) continue;
      set.add(r.id);
      if (answers[r.id]) acc[r.id] = answers[r.id];
    }
    return set;
  }, [answers, card.rows, visibility]);

  const rows = card.rows.filter((r) => visible.has(r.id));
  // annuncio delle righe che compaiono dopo aver risposto alla precedente (tastiera e lettori di schermo)
  const [appeared, setAppeared] = useState('');
  const [newRows, setNewRows] = useState<Set<string>>(() => new Set());
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(visible);
      return;
    }
    const fresh = card.rows.filter((r) => visible.has(r.id) && !seen.current!.has(r.id));
    seen.current = new Set(visible);
    if (!fresh.length) return;
    setAppeared(`${fresh.length === 1 ? t('È comparsa una domanda in più') : t('Sono comparse domande in più')}: «${fresh.map((r) => r.text).join('», «')}».`);
    setNewRows((n) => new Set([...n, ...fresh.map((r) => r.id)]));
    // la domanda nuova si vede, ci si arriva e ha il fuoco: non la si scopre con un errore dopo «Avanti»
    const el = document.getElementById(`${ids.title}-${fresh[0].id}`);
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    el?.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, card.rows]);
  const firstMissing = rows.find((r) => !answered(r, answers[r.id]));
  // domande comparse dopo una risposta e non ancora risposte: il pulsante dice che cosa manca
  const pendingNew = rows.filter((r) => newRows.has(r.id) && !answered(r, answers[r.id]));
  const short = (s: string) => (s.length > 60 ? `${s.slice(0, 57).trimEnd()}…` : s);

  useEffect(() => {
    if (autoFocus) titleRef.current?.focus();
  }, [card.id, autoFocus]);

  function set(rowId: string, keys: string[]) {
    setMissing(null);
    setConfirmStop(null);
    setAnswers((a) => ({ ...a, [rowId]: keys }));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    send(false);
  }

  function send(confirmed: boolean) {
    if (pendingNew[0]) {
      const el = document.getElementById(`${ids.title}-${pendingNew[0].id}`);
      el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      el?.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true });
      return;
    }
    if (firstMissing) {
      setMissing(firstMissing.id);
      document.getElementById(`${ids.title}-${firstMissing.id}`)?.querySelector<HTMLElement>('input, textarea')?.focus();
      return;
    }
    if (prohibitedCard && !confirmed) {
      const r = rows.find((x) => (answers[x.id] ?? []).some((k) => !NOT_A_STOP.includes(k)));
      if (r) {
        const keys = answers[r.id].filter((k) => !NOT_A_STOP.includes(k));
        setConfirmStop({ rowId: r.id, keys, labels: keys.map((k) => r.options.find((o) => o.key === k)?.label ?? k) });
        requestAnimationFrame(() => {
          confirmRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
          confirmRef.current?.focus({ preventScroll: true });
        });
        return;
      }
    }
    setConfirmStop(null);
    const out: Rows = {};
    for (const r of rows) out[r.id] = r.input === 'lines' ? answers[r.id].map((x) => x.trim()).filter(Boolean) : answers[r.id];
    const confirmedLines = (card.lineChecks ?? []).filter((c) => lineOk[c.line] === 'yes').map((c) => c.line);
    onSubmit(out, confirmedLines.length ? { confirmedLines } : undefined);
  }

  const single = card.kind !== 'grid' && card.rows.length === 1;
  const missingRow = card.rows.find((r) => r.id === missing);

  return (
    <form className="wz-card" onSubmit={submit} noValidate aria-labelledby={ids.title}>
      {eyebrow && <div className="wz-card__eyebrow">{eyebrow}</div>}
      {card.mergedLines && card.mergedLines.lines.length > 0 && <MergedLines m={card.mergedLines} />}
      {/* 0.8.1: la nota è una citazione del racconto; se la stessa frase è già accanto a una proposta, non la si ripete */}
      {card.assistantNote && !(card.suggestions ?? []).some((x) => x.proposals.some((p) => p.quote && card.assistantNote!.includes(p.quote))) && (
        <p className="wz-assist-note">
          {card.assistantNote}
        </p>
      )}
      <h2 id={ids.title} ref={titleRef} tabIndex={-1} className="wz-card__title">
        {card.title}
      </h2>
      {(card.suggestions ?? []).some((x) => x.keys.length || x.lines?.length || x.proposals.length) && (
        <p className="wz-suggest-legend">
          <span className="wz-tag" aria-hidden="true">{t('proposta')}</span>{' '}
          {tx('Le voci segnate così le ho lette nel tuo racconto o nei tuoi messaggi. <b>Non le ho spuntate: scegli tu</b>, e correggi se non è così. Le risposte che tolgono obblighi o verifiche («no», «nessuno»…) non le propongo mai: se sono quelle giuste, sceglile tu.', { b: (c) => <strong>{c}</strong> })}
        </p>
      )}
      {card.why && (
        <details className="wz-why">
          <summary>{t('Perché te lo chiedo')}</summary>
          <p id={ids.why}>{card.why}</p>
        </details>
      )}

      {card.lines && card.lines.length > 0 && <SplitLines card={card} />}

      <div className="wz-rows">
        {rows.map((r) => (
          <Fragment key={r.id}>
          {pendingNew.some((x) => x.id === r.id) && (
            <p className="wz-row-new__tag" aria-hidden="true">
              {t('Domanda in più, comparsa con la tua risposta')}
            </p>
          )}
          <RowField
            isNew={pendingNew.some((x) => x.id === r.id)}
            id={`${ids.title}-${r.id}`}
            row={r}
            legend={single ? r.text : r.text}
            hideLegend={single && /^(scegli|choose)/i.test(r.text)}
            value={answers[r.id] ?? []}
            invalid={missing === r.id}
            onChange={(k) => set(r.id, k)}
            suggestion={card.suggestions?.find((x) => x.rowId === r.id)}
            onDismiss={onDismissProposal}
            noneFirst={prohibitedCard}
          />
          </Fragment>
        ))}
      </div>

      {card.lineChecks && card.lineChecks.length > 0 && <LineChecks checks={card.lineChecks} value={lineOk} onChange={setLineOk} />}

      {/* 0.8.5: «passaggi dello stesso lavoro» con righe diverse → esame approfondito: lo si dice prima, con onestà */}
      {card.lines && card.lines.length > 1 && Object.values(answers).some((v) => v.includes('stesso')) && (
        <p className="wz-extra is-on" role="note">
          {t('Va bene così: le domande si fanno una volta sola. Compliance controllerà che le risposte valgano per tutte le righe, quindi l’esame sarà approfondito.')}
        </p>
      )}

      <p className="sr-only" role="status" aria-live="polite">
        {appeared}
      </p>

      {rows.some((r) => r.input === 'date' || r.options.some((o) => isNonSo(o.key))) && <p className="wz-nonso-note">
        {t('«Non so» va sempre bene: non è un errore e non vale «no». Diventa una cosa da chiarire, e la chiediamo a chi lo sa.')}
      </p>}

      {card.extraPerUse?.text && (
        <p className={`wz-extra${(answers[card.rows.find((r) => r.input === 'lines')?.id ?? '']?.filter((x) => x.trim()).length ?? 0) >= 2 ? ' is-on' : ''}`} role="note">
          <strong>{t('Prima di confermare:')}</strong> {card.extraPerUse.text} {t('Nella prossima domanda scegli se sono passaggi dello stesso lavoro (le domande si fanno una volta sola) o lavori diversi.')}
        </p>
      )}

      {missingRow && (
        <p id={ids.missing} className="field__error" role="alert">
          {t('Manca la risposta a «{q}». Va bene anche «non so».', { q: isChooseAll(missingRow.text) ? card.title : missingRow.text })}
        </p>
      )}
      {error && (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      )}

      {confirmStop && (
        <div ref={confirmRef} tabIndex={-1} className="wz-confirm-stop" role="group" aria-labelledby={`${ids.title}-stop`}>
          <p id={`${ids.title}-stop`}>
            <strong>{t('Hai indicato: {list}.', { list: confirmStop.labels.map((l) => `«${l}»`).join(', ') })}</strong> {t('Se è così, mi fermo qui e avviso Compliance e il CAIO. È proprio così?')}
          </p>
          <div className="wz-confirm-stop__actions">
            <button type="button" className="btn btn--primary" onClick={() => send(true)} disabled={pending}>
              {t('Sì, è così')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                set(confirmStop.rowId, (answers[confirmStop.rowId] ?? []).filter((k) => !confirmStop.keys.includes(k)));
                titleRef.current?.focus();
              }}
            >
              {t('No, ho sbagliato')}
            </button>
          </div>
        </div>
      )}

      <div className="wz-card__actions">
        <div className="wz-card__secondary">{secondary}</div>
        <button type="submit" className="btn btn--primary btn--cta" aria-disabled={firstMissing ? 'true' : undefined} disabled={pending} aria-describedby={firstMissing ? ids.missing : undefined}>
          {pending ? t('Salvataggio…') : pendingNew[0] ? t('Rispondi ancora a: «{q}»', { q: short(isChooseAll(pendingNew[0].text) ? card.title : pendingNew[0].text) }) : primaryLabel}
        </button>
      </div>
      {firstMissing && !missingRow && (
        <p className="sr-only" id={ids.missing}>
          {t('Rispondi a tutte le domande della scheda per andare avanti.')}
        </p>
      )}
    </form>
  );
}

/** La lista degli usi vietati (Q-PRH-01): una voce scelta ferma il Wizard. */
const PROHIBITED_CARD = 'Q-PRH-01';
/** Voci della lista che non fermano niente. */
const NOT_A_STOP = ['nessuna', 'dubbio', 'non_so'];

/** Domande del server dette in astratto: una riga che le rende concrete, senza suggerire la risposta. */
const ROW_HINT: Record<string, string> = {
  automatico: t(
    'Cioè: il risultato ha effetto da solo, prima che qualcuno lo controlli (per esempio una risposta inviata, una pratica scartata o una priorità assegnata), oppure ogni volta lo guarda una persona prima che conti.',
  ),
};

function RowField({
  id,
  row,
  legend,
  hideLegend,
  value,
  invalid,
  onChange,
  suggestion,
  onDismiss,
  isNew = false,
  noneFirst = false,
}: {
  isNew?: boolean;
  /** «nessuna di queste» in cima (lista degli usi vietati) */
  noneFirst?: boolean;
  id: string;
  row: CardRow;
  legend: string;
  hideLegend: boolean;
  value: string[];
  invalid: boolean;
  onChange: (keys: string[]) => void;
  suggestion?: CardSuggestion;
  onDismiss?: (proposalId: string) => void;
}) {
  const suggested = new Set(suggestion?.keys ?? []);
  const hintId = useId();
  const dateId = useId();
  const name = useId();
  const filterId = useId();
  const [filter, setFilter] = useState('');

  if (row.input === 'date') {
    const unknown = value[0] === 'non_so';
    return (
      <fieldset id={id} className={`wz-row${invalid ? ' wz-row--invalid' : ''}${isNew ? ' wz-row--new' : ''}`}>
        <legend className="wz-row__legend">{legend}</legend>
        <div className="wz-date">
          <label htmlFor={dateId} className="sr-only">
            {t('Data')}
          </label>
          <input
            id={dateId}
            type="date"
            className="input"
            value={unknown ? '' : value[0] ?? ''}
            disabled={unknown}
            onChange={(e) => onChange(e.target.value ? [e.target.value] : [])}
          />
          <label className={`wz-opt wz-opt--nonso${unknown ? ' is-on' : ''}`}>
            <input type="checkbox" checked={unknown} onChange={(e) => onChange(e.target.checked ? ['non_so'] : [])} />
            <span>{t('non so')}</span>
          </label>
        </div>
        {suggestion && <SuggestionQuotes s={suggestion} onDismiss={onDismiss} />}
      </fieldset>
    );
  }

  if (row.input === 'lines') {
    const lines = value.length ? value : ['', ''];
    return (
      <fieldset id={id} className={`wz-row${invalid ? ' wz-row--invalid' : ''}${isNew ? ' wz-row--new' : ''}`} aria-describedby={hintId}>
        <legend className="wz-row__legend">{legend}</legend>
        <p id={hintId} className="field__hint">
          {t('Un lavoro per riga (da 2 a 6). Subito dopo ti chiedo se sono passaggi dello stesso lavoro o lavori diversi: solo i lavori diversi hanno domande loro.')}
        </p>
        <ol className="wz-lines">
          {lines.map((l, i) => (
            <li key={i}>
              <label className="sr-only" htmlFor={`${id}-l${i}`}>
                {t('Lavoro {n}', { n: i + 1 })}
              </label>
              <input
                id={`${id}-l${i}`}
                className="input"
                value={l}
                maxLength={200}
                onChange={(e) => onChange(lines.map((x, j) => (j === i ? e.target.value : x)))}
              />
              {lines.length > 2 && (
                <button type="button" className="link-btn" aria-label={t('Togli il lavoro {n}', { n: i + 1 })} onClick={() => onChange(lines.filter((_, j) => j !== i))}>
                  {t('Togli')}
                </button>
              )}
            </li>
          ))}
        </ol>
        {lines.length < 6 && (
          <button type="button" className="btn" onClick={() => onChange([...lines, ''])}>
            {t('Aggiungi un lavoro')}
          </button>
        )}
        {suggestion?.lines && suggestion.lines.length >= 2 && (
          <div className="wz-suggest-lines">
            <span className="small">
              <span className="wz-tag" aria-hidden="true">{t('proposta')}</span> {t('Nel racconto abbiamo letto questi lavori: {list}.', { list: suggestion.lines.map((l) => `«${l}»`).join(', ') })}
            </span>
            <button type="button" className="btn btn--sm" onClick={() => onChange(suggestion.lines!.slice(0, 6))}>
              {t('Usa queste righe (poi puoi modificarle)')}
            </button>
          </div>
        )}
        {suggestion && <SuggestionQuotes s={suggestion} onDismiss={onDismiss} />}
      </fieldset>
    );
  }

  const multiple = row.multiple;
  function toggle(key: string, exclusive: boolean) {
    if (!multiple) return onChange([key]);
    if (value.includes(key)) return onChange(value.filter((k) => k !== key));
    if (exclusive) return onChange([key]);
    const exclusives = new Set(row.options.filter((o) => o.exclusive).map((o) => o.key));
    onChange([...value.filter((k) => !exclusives.has(k)), key]);
  }
  const allRegular0 = row.options.filter((o) => !isNonSo(o.key));
  const allRegular = noneFirst ? [...allRegular0.filter((o) => o.key === 'nessuna'), ...allRegular0.filter((o) => o.key !== 'nessuna')] : allRegular0;
  // 0.8.4: «apre N domande in più» solo dove la scelta fa davvero differenza (qualche voce non ne apre): altrimenti è rumore
  const showOpens = row.options.some((o) => !o.opensQuestions) && row.options.some((o) => (o.opensQuestions ?? 0) > 0);
  const nonSo = row.options.find((o) => isNonSo(o.key));
  // elenchi molto lunghi (es. 16 voci): un filtro per trovare la voce; le voci scelte restano sempre visibili
  const long = allRegular.length > 10;
  const regular = long && filter.trim() ? allRegular.filter((o) => value.includes(o.key) || suggested.has(o.key) || o.label.toLowerCase().includes(filter.trim().toLowerCase())) : allRegular;
  return (
    <fieldset id={id} className={`wz-row${invalid ? ' wz-row--invalid' : ''}${isNew ? ' wz-row--new' : ''}`} aria-describedby={row.technical ? hintId : undefined}>
      <legend className={hideLegend ? 'sr-only' : 'wz-row__legend'}>{hideLegend ? (multiple ? t('Scegli tutte le voci che valgono') : t('Scegli una voce')) : legend}</legend>
      {multiple && !hideLegend && <span className="wz-row__mode">{t('puoi sceglierne più di una')}</span>}
      {multiple && hideLegend && <p className="wz-row__mode">{t('Puoi sceglierne più di una.')}</p>}
      {row.technical && (
        <p id={hintId} className="field__hint">
          {t('Se non lo sai con certezza, scegli «non so» e vai avanti: chiediamo a chi lo sa (per esempio l’IT, il fornitore o chi segue il servizio).')}
        </p>
      )}
      {ROW_HINT[row.id] && <p className="field__hint">{ROW_HINT[row.id]}</p>}
      {long && (
        <div className="wz-filter">
          <label htmlFor={filterId} className="small muted">
            {t('{n} voci: scrivi una parola per trovare la tua', { n: allRegular.length })}
          </label>
          <input id={filterId} className="input" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Es. colloquio, credito, premi…')} />
          {filter.trim() && (
            <span className="small muted" role="status">
              {regular.length === 0 ? t('Nessuna voce con questa parola: prova con un’altra o cancella il filtro.') : tp('{count} voce su {total}|{count} voci su {total}', regular.length, { total: allRegular.length })}
            </span>
          )}
        </div>
      )}
      <div className={`wz-opts${allRegular.length > 4 ? ' wz-opts--list' : ''}${long ? ' wz-opts--long' : ''}`}>
        {regular.map((o) => (
          <label key={o.key} className={`wz-opt${value.includes(o.key) ? ' is-on' : ''}${suggested.has(o.key) ? ' is-suggested' : ''}`}>
            <input type={multiple ? 'checkbox' : 'radio'} name={name} checked={value.includes(o.key)} onChange={() => toggle(o.key, o.exclusive)} />
            <span>
              {o.label}
              {suggested.has(o.key) && <span className="wz-tag">{t('proposta')}<span className="sr-only"> {t('dell’assistente, da confermare')}</span></span>}
              {/* 0.8.4: detto prima della scelta, in piccolo e in modo neutro */}
              {showOpens && !!o.opensQuestions && o.opensQuestions > 0 && <span className="wz-opens"> ({opensText(o.opensQuestions)})</span>}
            </span>
          </label>
        ))}
        {nonSo && (
          <label className={`wz-opt wz-opt--nonso${value.includes(nonSo.key) ? ' is-on' : ''}${suggested.has(nonSo.key) ? ' is-suggested' : ''}`}>
            <input type={multiple ? 'checkbox' : 'radio'} name={name} checked={value.includes(nonSo.key)} onChange={() => toggle(nonSo.key, true)} />
            <span>
              {nonSo.label}
              {suggested.has(nonSo.key) && <span className="wz-tag">{t('proposta')}<span className="sr-only"> {t('prudente, da confermare')}</span></span>}
            </span>
          </label>
        )}
      </div>
      {suggestion && <SuggestionQuotes s={suggestion} onDismiss={onDismiss} />}
    </fieldset>
  );
}
