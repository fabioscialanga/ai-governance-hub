import { useId, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useWizardAuditReviews, type AuditReviewFilters, type AuditReviewItem } from '../../api/wizard';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { mediumDate, onDate } from '../../lib/format';
import { WhyItMatters } from '../../components/WhyItMatters';
import { StatusHeader } from '../../components/StatusHeader';
import { guideOf } from './examQuestions';
import { plainServerText } from './wizardText';
import { t, tp } from '../../i18n';

type Signal = { key: string; text: string };

/** 0.6.5: i segnali li calcola il server sull'intero archivio (soglie rivedibili dal proprietario del prodotto). */
function signalsOf(r: AuditReviewItem): Signal[] {
  return (r.signals ?? []).map((x, i) => ({ key: `${x.code}-${i}`, text: x.who && !x.text.includes(x.who) ? `${x.text} — ${x.who}` : x.text }));
}

const FILTERS: { key: string; label: string; f: AuditReviewFilters }[] = [
  { key: 'bassi-routine', label: t('Non ad alto rischio, esame normale'), f: { outcome: 'confirmed', low: 'true', kind: 'routine' } },
  { key: 'bassi', label: t('Non ad alto rischio, tutti'), f: { outcome: 'confirmed', low: 'true', kind: '' } },
  { key: 'mirati', label: t('Esami mirati'), f: { outcome: 'confirmed', low: '', kind: 'specific' } },
  { key: 'confermati', label: t('Tutti i confermati'), f: { outcome: 'confirmed', low: '', kind: '' } },
  { key: 'decisi', label: t('Tutte le decisioni'), f: { outcome: 'decided', low: '', kind: '' } },
];

/**
 * Campione degli esami del Wizard per chi controlla (auditor, Compliance, CAIO), in sola lettura. Per ogni esame:
 * esito, tipo, chi ha deciso, tempo, nota, citazione, risposte e «segnali da guardare» (tempi brevi, citazioni minime,
 * la stessa frase in più esami). I segnali indicano dove guardare: non dicono che l'esame sia sbagliato.
 */
export function WizardAuditPage() {
  const [params, setParams] = useSearchParams();
  const active = FILTERS.find((x) => x.key === params.get('filtro')) ?? FILTERS[0];
  const flagged = params.get('segnali') === '1';
  const q = useWizardAuditReviews({ ...active.f, flagged });
  const flagId = useId();
  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v === null) next.delete(k);
    else next.set(k, v);
    setParams(next);
  };
  const h = useId();
  const items = useMemo(() => (q.data?.pages ?? []).flatMap((p) => p.items), [q.data]);
  const total = q.data?.pages[0]?.total ?? items.length;
  const withSignals = items.filter((r) => signalsOf(r).length > 0).length;

  return (
    <div className="wz-audit">
      <StatusHeader
        crumbs={<><Link to="/wizard">{t('Wizard')}</Link> / <span aria-current="page">{t('Campione degli esami')}</span></>}
        title={t('Campione degli esami del Wizard')}
        status={t('Qui si controlla come sono stati fatti gli esami di Compliance. In questa scheda: «{filter}»{count}. I segnali indicano dove guardare con più attenzione: non dicono che un esame sia sbagliato.', { filter: active.label, count: q.isPending ? '' : ` (${total})` })}
        actor={{
          who: 'none',
          label: t('Niente da decidere qui'),
          meanwhileLabel: t('Che cosa puoi fare:'),
          meanwhile: withSignals > 0 ? t('guarda da vicino gli esami con un segnale ({count} tra quelli mostrati), poi gli altri se serve.', { count: withSignals }) : t('scegli quali esami vedere e apri quello che vuoi guardare da vicino.'),
        }}
      />

      <div className="segmented wz-audit__filters" role="group" aria-label={t('Quali esami')}>
        {FILTERS.map((x) => (
          <button key={x.key} type="button" className="segmented__btn" aria-pressed={x.key === active.key} onClick={() => setParam('filtro', x.key === FILTERS[0].key ? null : x.key)}>
            {x.label}
          </button>
        ))}
      </div>

      <WhyItMatters
        label={t('Perché partire dai progetti non ad alto rischio')}
        why={t('Sono i casi in cui un errore pesa di più: un progetto classificato più in basso del dovuto avrebbe meno obblighi e meno controlli. Per questo si parte da lì, e dai controlli semplici, che hanno meno domande.')}
        example={t('Un sistema che dà un punteggio ai clienti confermato come «rischio minimo» dopo una lettura di un minuto.')}
      />
      <label htmlFor={flagId} className="wz-audit__flag">
        <input id={flagId} type="checkbox" checked={flagged} onChange={(e) => setParam('segnali', e.target.checked ? '1' : null)} />
        {t('Solo gli esami con segnali da guardare')}
      </label>
      <p className="small muted" style={{ margin: 0 }}>
        {t('Aprire un esame in sola lettura viene registrato nella storia dell’organizzazione (chi e quando, senza il testo del racconto).')}
      </p>

      {q.isPending ? (
        <Loading lines={4} label={t('Caricamento del campione…')} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={flagged ? t('Nessun esame con segnali da guardare, con questi filtri.') : t('Nessun esame con questi filtri.')} />
      ) : (
        <section aria-labelledby={h}>
          <h2 id={h} className="sr-only">
            {t('Esami')}
          </h2>
          <p className="small muted">
            {tp('{count} esame, dal più recente|{count} esami, dal più recente', total)}
            {flagged ? t(' con almeno un segnale da guardare') : withSignals > 0 ? t(' · {count} tra quelli mostrati con almeno un segnale da guardare', { count: withSignals }) : t(' · nessun segnale tra quelli mostrati')}. {t('I segnali sono calcolati su tutto l’archivio.')}
          </p>
          <ul className="wz-audit__list">
            {items.map((r) => (
              <AuditRow key={r.reviewId} r={r} signals={signalsOf(r)} />
            ))}
          </ul>
          {q.hasNextPage && (
            <div className="tasks-more">
              <span className="small muted">
                {t('Ne vedi {n} su {total}.', { n: items.length, total })}
              </span>
              <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                {q.isFetchingNextPage ? t('Caricamento…') : t('Mostra altri')}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function AuditRow({ r, signals }: { r: AuditReviewItem; signals: Signal[] }) {
  const decider = r.reads.find((x) => x.byDecider) ?? r.reads[0] ?? null;
  return (
    <li className={`wz-audit__item${signals.length ? ' has-signals' : ''}`}>
      <div className="wz-audit__head">
        <div>
          <div className="wz-audit__title">
            <Link to={`/wizard/campione/${r.sessionId}`}>{r.title ?? t('Progetto senza nome')}</Link>
          </div>
          <div className="small muted">
            {t('di {name}', { name: r.authorName ?? '—' })} · {plainServerText(r.outcomeText)}
            {r.decidedByName ? ` ${t('da {name}', { name: r.decidedByName })}` : ''}
            {r.decidedAt ? ` ${onDate(r.decidedAt)}` : ''}
          </div>
        </div>
        <div className="wz-audit__badges">
          <span className={`wz-tag${r.belowHighRisk ? ' wz-tag--warn' : ''}`}>{r.categoryText ?? r.category}</span>
          <span className={`wz-tag${r.examKind === 'specific' ? ' wz-tag--specific' : ''}`}>{r.examKind === 'specific' ? t('con domande da controllare') : t('controllo semplice')}</span>
          {r.minutesToDecision !== null && <span className="wz-tag">{t('tempo:')} {r.minutesToDecision < 1 ? t('meno di un minuto') : r.durationText}</span>}
        </div>
      </div>

      {signals.length > 0 && (
        <ul className="wz-audit__signals" aria-label={t('Segnali da guardare')}>
          {signals.map((s) => (
            <li key={s.key}>{s.text}</li>
          ))}
        </ul>
      )}

      {decider ? (
        <dl className="wz-audit__read">
          <div>
            <dt>{t('Lettura')}</dt>
            <dd>
              {t('{name} il {date}', { name: decider.name, date: mediumDate(decider.at) })}
              {decider.version ? t(', versione {n}', { n: decider.version }) : ''}
              {decider.sameVersion ? t(' (quella esaminata)') : t(' (non è quella esaminata)')}
              {decider.byDecider ? '' : t(' · non è di chi ha deciso')}
            </dd>
          </div>
          <div>
            <dt>{t('Nota')}</dt>
            <dd>«{decider.note}»</dd>
          </div>
          <div>
            <dt>{t('Citazione')}</dt>
            <dd>{decider.quote ? `«${decider.quote}»` : r.quoteRequired ? t('assente (era richiesta)') : t('nessuna (non richiesta)')}</dd>
          </div>
          {decider.answers.length > 0 && (
            <div>
              <dt>{t('Risposte alle domande dell’esame')}</dt>
              <dd>
                <ul className="wz-list">
                  {decider.answers.map((a) => (
                    <li key={a.code}>
                      {guideOf({ code: a.code, text: '' }).title ? <>{guideOf({ code: a.code, text: '' }).title} — </> : null}
                      <strong>{a.answer}</strong>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
          {r.decisionRationale && (
            <div>
              <dt>{t('Motivazione della decisione')}</dt>
              <dd>«{r.decisionRationale}»</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="small">{t('Nessuna lettura del racconto registrata.')}</p>
      )}
      <p className="small" style={{ margin: 0 }}>
        <Link to={`/wizard/campione/${r.sessionId}`}>{t('Apri l’esame in sola lettura')}</Link>
      </p>
    </li>
  );
}
