import { useId, useState } from 'react';
import { Link } from 'react-router';
import type { BoardReport, DecisionRequest, ReportItem, ReportSection } from '../../api/board';
import { longDate, mediumDate } from '../../lib/format';
import { periodText } from './boardText';
import { t, tp } from '../../i18n';

/** «3 su 14», «80 su 100», «2»: il numero con la sua base, mai una percentuale senza denominatore. */
export function figure(i: ReportItem): string | null {
  if (i.numerator !== null && i.denominator !== null) return t('{n} su {total}', { n: i.numerator, total: i.denominator });
  if (i.value !== null) return i.unit ? `${i.value} ${i.unit}` : String(i.value);
  return null;
}

/** Fonte e data accanto a ogni numero. */
function SourceLine({ i }: { i: ReportItem }) {
  return (
    <span className="brd-source">
      {t('Fonte: {source}', { source: i.source })}
      {i.asOf ? ` · ${t('dati al {date}', { date: mediumDate(i.asOf) })}` : ''}
      {i.nature !== 'fact' && i.natureLabel ? ` · ${i.natureLabel.toLowerCase()}` : ''}
    </span>
  );
}

function NatureTag({ label }: { label: string | null }) {
  if (!label) return null;
  return <span className={`brd-nature brd-nature--${label === 'Fatto' || label === 'Fact' ? 'fact' : 'other'}`}>{label}</span>;
}

/** Le cifre principali: una per sezione con un numero «di testata»; i presidi spenti dicono «non attivo», non zero. */
function Headlines({ r }: { r: BoardReport }) {
  const cards: { key: string; label: string; value: string | null; item: ReportItem | null; inactive: boolean; text?: string | null }[] = [];
  for (const s of r.sections) {
    if (s.moduleActive === false) {
      cards.push({ key: s.key, label: s.title, value: null, item: null, inactive: true, text: s.inactiveText });
      continue;
    }
    // R.13: `headline` è un booleano e l'etichetta è il titolo della sezione; con più cifre nella stessa sezione
    // (benefici: «Benefici raggiunti» e «Costo sostenuto») l'etichetta è l'inizio della riga, fino ai due punti
    const heads = s.items.filter((x) => x.headline);
    for (const i of heads) cards.push({ key: `${s.key}-${i.key}`, label: i.headlineLabel ?? (heads.length > 1 && i.text.includes(':') ? i.text.split(':')[0] : s.title), value: figure(i), item: i, inactive: false });
  }
  return (
    <ul className="brd-figures" aria-label={t('I numeri in breve')}>
      {cards.map((c) => (
        <li key={c.key} className={`brd-figure${c.inactive ? ' is-inactive' : ''}`}>
          <span className="brd-figure__label">{c.label}</span>
          {c.inactive ? (
            <span className="brd-figure__value brd-figure__value--off">{t('non attivo')}</span>
          ) : (
            <span className="brd-figure__value">{c.value ?? '—'}</span>
          )}
          {c.item ? <SourceLine i={c.item} /> : <span className="brd-source">{(c.text ?? t('Presidio non attivo: nessun dato gestito in piattaforma.')).replace(/\.$/, '')}</span>}
        </li>
      ))}
    </ul>
  );
}

export interface DecideHandlers {
  onChoose: (q: DecisionRequest, alternativeKey: string) => void;
  onDefer: (q: DecisionRequest) => void;
}

/** Una decisione richiesta: domanda, perché ora, alternative con costi e rischi, raccomandazione, termine (§2.4). */
export function RequestCard({ q, n, decide }: { q: DecisionRequest; n: number; decide: DecideHandlers | null }) {
  const canDecide = !!decide && q.permissions.canDecide;
  const hId = useId();
  return (
    <article className={`brd-request brd-request--${q.status}`} aria-labelledby={hId}>
      <div className="brd-request__head">
        <span className="brd-request__n">{n}</span>
        <h3 id={hId} className="brd-request__q">{q.question}</h3>
        <span className={`badge${q.status === 'open' ? ' badge--warn' : q.status === 'decided' ? ' badge--brand' : ''}`}>{q.statusLabel || q.status}</span>
      </div>
      <p className="brd-tight">
        <strong>{t('Perché ora.')}</strong> {q.context} <NatureTag label={q.contextNatureLabel} />
      </p>
      <ol className="brd-alts" aria-label={t('Alternative')}>
        {q.alternatives.map((a) => {
          const recommended = q.recommendation?.alternativeKey === a.key;
          const chosen = q.outcome?.chosenAlternative === a.key;
          return (
            <li key={a.key} className={`brd-alt${recommended ? ' is-recommended' : ''}${chosen ? ' is-chosen' : ''}`}>
              <div className="brd-alt__head">
                <strong>{a.key}.</strong> <span>{a.label}</span>
                {recommended && <span className="badge badge--brand">{t('raccomandata')}</span>}
                {chosen && <span className="badge badge--brand">{t('scelta dal vertice')}</span>}
              </div>
              <dl className="brd-alt__facts">
                {a.cost && (<><dt>{t('Costo')}</dt><dd>{a.cost}</dd></>)}
                {a.risksAccepted && (<><dt>{t('Rischi accettati')}</dt><dd>{a.risksAccepted}</dd></>)}
                <dt>{t('Conseguenze')}</dt>
                <dd>{a.consequences}</dd>
              </dl>
              {canDecide && (
                <button type="button" className={`btn btn--sm no-print${recommended ? ' btn--outline-blue' : ''}`} onClick={() => decide!.onChoose(q, a.key)}>
                  {t('Scegli {key}', { key: a.key })}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {q.recommendation && (
        <p className="brd-tight">
          <strong>{t('Raccomandazione: {key}.', { key: q.recommendation.alternativeKey })}</strong> {q.recommendation.rationale}
        </p>
      )}
      <dl className="brd-request__facts">
        <dt>{t('Risorse')}</dt>
        <dd>{q.resources} <NatureTag label={q.resourcesNatureLabel} /></dd>
        <dt>{t('Se non si decide')}</dt>
        <dd>{q.consequenceIfNotDecided}</dd>
        <dt>{t('Decidere entro')}</dt>
        <dd>{longDate(q.decideBy)}{q.deferrals > 0 ? ` · ${tp('già rinviata una volta|già rinviata {count} volte', q.deferrals)}` : ''}</dd>
      </dl>
      {q.links.length > 0 && (
        <p className="small brd-tight no-print">
          {t('Per approfondire:')} {q.links.map((l, i) => (<span key={l.href}>{i > 0 ? ' · ' : ''}<Link to={l.href}>{l.label}</Link></span>))}
        </p>
      )}
      {q.outcome && (
        <div className={`brd-outcome brd-outcome--${q.outcome.outcome}`}>
          <strong>{q.outcome.outcome === 'decided' ? `${t('Deciso: {key}.', { key: q.outcome.chosenAlternative })} ${q.outcome.chosenLabel ?? ''}` : t('Rinviata')}</strong>
          <span className="small"> — {q.outcome.byName ?? t('il vertice')}, {mediumDate(q.outcome.at)}</span>
          <div className="small">«{q.outcome.rationale}»</div>
          {q.outcome.actions.length > 0 && (
            <ul className="plain-list small">
              {q.outcome.actions.map((a) => (
                <li key={a.id}>
                  {t('Azione')} <Link to={`/azioni/${a.id}`}>{a.code}</Link>: {a.title} — {a.ownerName ?? '—'}, {t('entro il {date}', { date: mediumDate(a.dueDate) })}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {canDecide && q.permissions.canDefer && (
        <p className="no-print brd-tight">
          <button type="button" className="link-btn" onClick={() => decide!.onDefer(q)}>{t('Rinvia con un motivo')}</button>
          {q.permissions.deferralsLeft !== null && <span className="small muted"> · {tp('resta un rinvio|restano {count} rinvii', q.permissions.deferralsLeft)}</span>}
        </p>
      )}
      {canDecide && !q.permissions.canDefer && (
        <p className="small muted no-print brd-tight">{q.permissions.deferBlockedReason ?? t('Già rinviata due volte: ora si decide, o la richiesta va riesaminata.')}</p>
      )}
    </article>
  );
}

function SectionBody({ s }: { s: ReportSection }) {
  if (s.moduleActive === false || (s.moduleActive === null && s.inactiveText && s.items.length === 0)) {
    return <p className="brd-inactive">{s.inactiveText ?? t('Presidio non attivo: nessun dato gestito in piattaforma.')}</p>;
  }
  return (
    <>
      {s.items.length === 0 ? <p className="muted">{s.empty ?? t('Nessun dato nel periodo.')}</p> : (
        <ul className="brd-items">
          {s.items.map((i) => (
            <li key={i.key}>
              <span>{i.href ? <Link to={i.href}>{i.text}</Link> : i.text}</span>
              <SourceLine i={i} />
            </li>
          ))}
        </ul>
      )}
      {s.authorNote && (
        <p className="brd-note">
          <span className="brd-note__label">{t('Commento di chi prepara')}</span> <NatureTag label={s.authorNote.natureLabel} />
          <span className="brd-note__text">{s.authorNote.text}</span>
        </p>
      )}
    </>
  );
}

/** Le sezioni per esteso (§2.3). */
export function SectionsDetail({ r }: { r: BoardReport }) {
  return (
    <div className="brd-sections">
      {r.sections.map((s) => (
        <section key={s.key} className="brd-section" aria-labelledby={`brd-s-${s.key}`}>
          <h3 id={`brd-s-${s.key}`} className="brd-section__title">
            <span className="brd-section__n">{s.n}</span> {s.title}
          </h3>
          <SectionBody s={s} />
        </section>
      ))}
    </div>
  );
}

/**
 * Il report come lo legge il board (§7.4): una pagina di sintesi con in cima ciò che chiede una decisione, poi i
 * messaggi chiave, i numeri principali con fonte e data, le decisioni precedenti; il dettaglio per sezione si apre a
 * richiesta e in stampa è sempre aperto.
 */
export function ReportDocument({ r, decide, detailOpen = false, preview = false }: { r: BoardReport; decide?: DecideHandlers | null; detailOpen?: boolean; preview?: boolean }) {
  const [open, setOpen] = useState(detailOpen);
  const detailId = useId();
  const open_ = r.requests.filter((q) => q.status === 'open');
  const closed = r.requests.filter((q) => q.status !== 'open');
  const ordered = [...open_, ...closed];
  const prev = r.sections.find((s) => s.key === 'previous_actions');
  return (
    <article className={`brd-doc${preview ? ' brd-doc--preview' : ''}`} aria-label={r.title} data-plain-exempt="documento formale per il vertice: cita fonti e norme">
      <header className="brd-doc__head">
        <p className="brd-doc__eyebrow">{preview ? t('Anteprima — come la leggerà il vertice') : t('Relazione al vertice')}</p>
        <h2 className="brd-doc__title">{r.plannedMeeting ? t('Seduta del {date}', { date: longDate(r.meetingDate) }) : t('Seduta straordinaria del {date}', { date: longDate(r.meetingDate) })}</h2>
        <p className="brd-doc__meta">
          {t('Periodo {period}', { period: periodText(r.periodFrom, r.periodTo) })} · {t('dati al {date}', { date: mediumDate(r.version?.dataCutoffAt ?? r.dataCutoffAt) })} · {t('preparato da {name}', { name: r.preparedByName ?? '—' })}
          {r.version ? ` · ${t('versione {n} inviata il {date}', { n: r.version.number, date: mediumDate(r.version.issuedAt) })}${r.version.issuedByName ? ` ${t('da {name}', { name: r.version.issuedByName })}` : ''}` : ''}
        </p>
        {r.version && (
          <p className="brd-doc__hash small">
            {t('Versione immutabile · impronta')} <code title={r.version.contentHash}>{r.version.contentHash.slice(0, 16)}…</code>
            {r.approval ? ` · ${t('approvata da {name} il {date}', { name: r.approval.byName ?? t('il board'), date: mediumDate(r.approval.at) })}` : ''}
          </p>
        )}
      </header>

      <section className="brd-block" aria-labelledby={`${detailId}-dec`}>
        <h3 id={`${detailId}-dec`} className="brd-block__title">
          {open_.length ? t('Da decidere in questa seduta ({n})', { n: open_.length }) : r.requests.length ? t('Decisioni di questa seduta') : t('Decisioni richieste')}
        </h3>
        {ordered.length === 0 ? (
          <p className="muted">{t('Nessuna decisione richiesta.')}</p>
        ) : (
          ordered.map((q, i) => <RequestCard key={q.id} q={q} n={i + 1} decide={decide ?? null} />)
        )}
      </section>

      {r.keyMessages.length > 0 && (
        <section className="brd-block" aria-labelledby={`${detailId}-msg`}>
          <h3 id={`${detailId}-msg`} className="brd-block__title">{t('In sintesi')}</h3>
          <ul className="brd-messages">
            {r.keyMessages.map((k, i) => (
              <li key={i}>{k.text} <NatureTag label={k.natureLabel} /></li>
            ))}
          </ul>
        </section>
      )}

      <section className="brd-block" aria-labelledby={`${detailId}-fig`}>
        <h3 id={`${detailId}-fig`} className="brd-block__title">{t('I numeri in breve')}</h3>
        <Headlines r={r} />
      </section>

      {prev && prev.items.length > 0 && (
        <section className="brd-block" aria-labelledby={`${detailId}-prev`}>
          <h3 id={`${detailId}-prev`} className="brd-block__title">{t('Che fine hanno fatto le decisioni precedenti')}</h3>
          <SectionBody s={prev} />
        </section>
      )}

      <section className={`brd-detail${open ? ' is-open' : ''}`} aria-labelledby={`${detailId}-det`}>
        <h3 id={`${detailId}-det`} className="brd-block__title brd-detail__title">
          <button type="button" className="brd-detail__toggle no-print-ui" aria-expanded={open} aria-controls={`${detailId}-body`} onClick={() => setOpen((x) => !x)}>
            <span aria-hidden="true" className="brd-detail__chev">›</span> {t('Il dettaglio, sezione per sezione')}
          </button>
          <span className="brd-detail__print-title">{t('Il dettaglio, sezione per sezione')}</span>
        </h3>
        <div id={`${detailId}-body`} className="brd-detail__body">
          <SectionsDetail r={r} />
        </div>
      </section>

      <footer className="brd-doc__foot small muted">
        {t('Ogni numero viene dai registri della piattaforma, con la sua fonte e la data dei dati; i commenti dicono se sono un fatto, una stima, una dichiarazione di terzi o un’opinione. Regole della relazione: {rules}. I riferimenti normativi sono orientativi e da verificare con un legale.', { rules: r.rulesVersion ?? '—' })}
      </footer>
    </article>
  );
}
