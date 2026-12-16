import { plainValue } from '../../lib/format';
import { useId, useState } from 'react';
import type { Understood, UnderstoodItem } from '../../api/wizard';
import { t, tp } from '../../i18n';

function Mark({ item }: { item: UnderstoodItem }) {
  if (item.status === 'unknown') return <span className="wz-mark wz-mark--unknown" aria-hidden="true">?</span>;
  if (item.origin === 'deduction') return <span className="wz-mark wz-mark--deduced" aria-hidden="true">◇</span>;
  return <span className="wz-mark wz-mark--known" aria-hidden="true">✓</span>;
}

/** Ciò che l'assistente ha letto nel racconto e non è ancora confermato in una scheda: righe «◇ da confermare». */
export interface FromStory { id: string; text: string; quote: string }
export function fromStoryOf(proposals: { id: string; status: string; quote: string; valueText?: string | null }[]): FromStory[] {
  return proposals.filter((p) => p.status === 'pending' && (p.valueText || p.quote)).map((p) => ({ id: p.id, text: p.valueText || `«${p.quote}»`, quote: p.quote }));
}

export function countUnderstood(u: Understood) {
  const items = u.groups.flatMap((g) => g.items);
  return { known: items.filter((i) => i.status === 'known').length, toClarify: u.toClarify.items.length };
}

/**
 * «Quello che ho capito»: i fatti raccolti, in parole semplici, con l'origine e «Correggi» riga per riga.
 * Su schermi larghi sta a lato; su telefono è un pannello richiudibile sopra la scheda.
 */
export function UnderstoodPanel({
  understood,
  onCorrect,
  canCorrect,
  correctable,
  compact = false,
  fromStory = [],
}: {
  understood: Understood;
  /** letto nel racconto dall'assistente, da confermare nelle schede */
  fromStory?: FromStory[];
  onCorrect?: (cardId: string) => void;
  canCorrect: boolean;
  /** schede che si possono riaprire (quelle già risposte) */
  correctable: Set<string>;
  compact?: boolean;
}) {
  const h = useId();
  const [all, setAll] = useState(false);
  const allItems = understood.groups.flatMap((g) => g.items);
  const mattersCount = allItems.filter((i) => i.matters).length;
  // 0.6.1: prima ciò che conta per l'esito, il resto dietro «Mostra tutto»
  const filtering = !all && mattersCount > 0 && mattersCount < allItems.length;
  const visibleItems = (items: UnderstoodItem[]) => (filtering ? items.filter((i) => i.matters) : items);
  const { known, toClarify } = countUnderstood(understood);
  const empty = understood.groups.every((g) => g.items.length === 0) && toClarify === 0;
  const peopleCard = correctable.has('Q-PER-01') ? 'Q-PER-01' : null; // i18n-ok: codice della scheda
  // un solo «Correggi» per scheda: le altre righe della stessa scheda rimandano allo stesso punto
  const offered = new Set<string>();
  return (
    <section className={`wz-understood${compact ? ' wz-understood--compact' : ''}`} aria-labelledby={h}>
      <h2 id={h} className="wz-understood__title">
        {known === 0 && fromStory.length ? t('Dal tuo racconto ho capito') : t('Quello che ho capito')}
      </h2>
      {understood.gist && <p className="wz-gist">{understood.gist}</p>}
      <p className="wz-understood__count" aria-live="polite">
        {known === 0
          ? fromStory.length
            ? tp('{count} cosa dal racconto: le confermi tu nelle schede.|{count} cose dal racconto: le confermi tu nelle schede.', fromStory.length)
            : t('Ancora niente: si riempie a ogni risposta.')
          : `${tp('{count} cosa|{count} cose', known)}${toClarify ? ` · ${t('{n} da chiarire', { n: toClarify })}` : ''}`}
      </p>
      {fromStory.length > 0 && (
        <div className="wz-group wz-group--story">
          {known > 0 && <h3 className="wz-group__title">{t('Dal tuo racconto, da confermare')}</h3>}
          <ul className="wz-items">
            {fromStory.map((f) => (
              <li key={f.id} className="wz-item wz-item--deduced">
                <span className="wz-mark wz-mark--deduced" aria-hidden="true">◇</span>
                <div className="wz-item__body">
                  <div className="wz-item__text">{f.text}</div>
                  <div className="wz-item__origin">{t('da confermare')}{f.quote && f.text !== `«${f.quote}»` ? t(': hai scritto «{quote}»', { quote: f.quote }) : ''}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!empty && (
        <ul className="wz-legend" aria-label={t('Legenda')}>
          <li><span className="wz-mark wz-mark--known" aria-hidden="true">✓</span> {t('l’hai detto tu')}</li>
          <li><span className="wz-mark wz-mark--deduced" aria-hidden="true">◇</span> {t('ricavato dalle tue risposte')}</li>
          <li><span className="wz-mark wz-mark--unknown" aria-hidden="true">?</span> {t('da chiarire')}</li>
        </ul>
      )}
      {filtering && <p className="small muted" style={{ margin: '0 0 4px' }}>{t('Prima le cose che contano per la proposta.')}</p>}
      {understood.groups
        .filter((g) => visibleItems(g.items).length > 0)
        .map((g) => (
          <div key={g.key} className="wz-group">
            <h3 className="wz-group__title">{g.title}</h3>
            <ul className="wz-items">
              {visibleItems(g.items).map((i) => {
                const card = i.cardId && correctable.has(i.cardId) ? i.cardId : i.origin === 'deduction' ? peopleCard : null;
                const target = card && !offered.has(card) ? card : null;
                if (target) offered.add(target);
                return (
                  <li key={i.key} className={`wz-item wz-item--${i.status}`}>
                    <Mark item={i} />
                    <div className="wz-item__body">
                      <div className="wz-item__text">
                        <span className="wz-item__label">{i.label}:</span> {plainValue(i.valueText)}
                      </div>
                      <div className="wz-item__origin">{i.originText}</div>
                    </div>
                    {canCorrect && onCorrect && target && (
                      <button type="button" className="link-btn wz-item__fix" aria-label={t('Correggi: {label}', { label: i.label })} onClick={() => onCorrect(target)}>
                        {t('Correggi')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      {mattersCount > 0 && mattersCount < allItems.length && (
        <button type="button" className="link-btn wz-showall" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? t('Mostra solo ciò che conta') : t('Mostra tutto ({n})', { n: allItems.length })}
        </button>
      )}
      {toClarify > 0 && (
        <div className="wz-group wz-group--clarify">
          <h3 className="wz-group__title">{understood.toClarify.title}</h3>
          <p className="small muted" style={{ margin: '0 0 6px' }}>
            {t('Non è un errore: sono cose che ancora non sappiamo. Le chiediamo a chi lo sa, senza fermare il progetto.')}
          </p>
          <ul className="wz-items">
            {understood.toClarify.items.map((i) => (
              <li key={i.key} className="wz-item wz-item--unknown">
                <span className="wz-mark wz-mark--unknown" aria-hidden="true">?</span>
                <div className="wz-item__body">
                  <div className="wz-item__text">{i.question}</div>
                  <div className="wz-item__origin">{i.askWhoText ?? t('lo chiediamo a {who}', { who: i.askWho })}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
