import { useShortNameOf } from '../../api/hooks';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import type { Decision, PortfolioItem } from '../../api/types';
import { riskLabel } from '../../lib/format';
import { useVocabulary } from '../../lib/useVocabulary';
import { layoutPortfolio } from './mapLayout';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { useTheme } from '../../theme';

const ATTENTION_TEXT = {
  decision: t('attende una tua decisione'),
  attention: t('da sistemare'),
  ok: t('in regola'),
} as const;

interface PortfolioMapProps {
  items: PortfolioItem[];
  decisions: Decision[];
  /** M21: riquadro compatto (Dashboard viola): la mappa e una riga; legenda in «Come leggere la mappa», scheda solo dopo la scelta di un cerchio. */
  compact?: boolean;
}

export function PortfolioMap({ items: all, decisions, compact = false }: PortfolioMapProps) {
  const sn = useShortNameOf();
  const voc = useVocabulary();
  const viola = useTheme() === 'viola';
  // I sistemi non ancora classificati (bozze) non hanno un anello: sono contati a parte.
  // Lo stato mostrato non contraddice mai le decisioni: se un impiego ha una decisione che aspetta te, non è «in regola».
  const items = useMemo(
    () =>
      all
        .filter((i) => i.riskLevel)
        .map((i) => {
          const d = decisions.find((x) => x.systemId === i.systemId);
          if (d) return i.attention === 'decision' ? i : { ...i, attention: 'decision' as const, note: t('Attende la tua decisione: {what}.', { what: `${d.title.charAt(0).toLowerCase()}${d.title.slice(1)}` }) };
          // «attende una tua decisione» senza una decisione tua in elenco: resta da sistemare, tocca ad altri
          return i.attention === 'decision' ? { ...i, attention: 'attention' as const } : i;
        }),
    [all, decisions],
  );
  const unclassified = all.length - items.length;
  const { nodes, size } = useMemo(() => layoutPortfolio(items), [items]);
  const initial = useMemo(
    () => (items.find((i) => i.attention === 'decision') ?? items[0])?.systemId ?? null,
    [items],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const selectedId = selected && items.some((i) => i.systemId === selected) ? selected : initial;
  const [focusId, setFocusId] = useState<string | null>(null);
  const activeId = focusId && nodes.some((n) => n.item.systemId === focusId) ? focusId : selectedId;
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const detailRef = useRef<HTMLDivElement>(null);

  const counts = { high: 0, medium: 0, low: 0 };
  for (const i of items) if (i.riskLevel) counts[i.riskLevel] += 1;

  const sel = items.find((i) => i.systemId === selectedId) ?? null;
  const selDecision = sel ? decisions.find((d) => d.systemId === sel.systemId) : undefined;

  function moveFocus(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % nodes.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + nodes.length) % nodes.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = nodes.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    const id = nodes[next].item.systemId;
    setFocusId(id);
    refs.current.get(id)?.focus();
  }

  if (items.length === 0) {
    return (
      <div className="map-empty">
        <div className="state__title">{t('Nessun impiego nel portafoglio.')}</div>
        <Link to="/sistemi?nuovo=1">{t('Censisci il primo impiego')}</Link>
      </div>
    );
  }

  const summary = tp('Mappa del portafoglio: {count} sistema su tre anelli; il rischio organizzativo cresce verso il centro. Rischio alto {high}, medio {medium}, basso {low}.|Mappa del portafoglio: {count} sistemi su tre anelli; il rischio organizzativo cresce verso il centro. Rischio alto {high}, medio {medium}, basso {low}.', items.length, { high: counts.high, medium: counts.medium, low: counts.low });

  const keyBlock = (
      <div className="map__key">
        <div className="map__key-title">{t('Come leggere la mappa')}</div>
        <ul className="map__legend" aria-label={t('Legenda')}>
          <li>
            <span aria-hidden="true" className="legend-dot legend-dot--decision" />
            <span>
              {viola ? tx('<b>Viola che pulsa</b>: attende una tua decisione', { b: (c) => <strong>{c}</strong> }) : tx('<b>Blu che pulsa</b>: attende una tua decisione', { b: (c) => <strong>{c}</strong> })}
            </span>
          </li>
          <li>
            <span aria-hidden="true" className="legend-dot legend-dot--attention" />
            <span>
              {tx('<b>Bordo arancione</b>: da sistemare, tocca ad altri', { b: (c) => <strong>{c}</strong> })}
            </span>
          </li>
          <li>
            <span aria-hidden="true" className="legend-dot legend-dot--ok" />
            <span>
              {tx('<b>Bordo verde</b>: in regola', { b: (c) => <strong>{c}</strong> })}
            </span>
          </li>
        </ul>
        <p className="map__key-note">
          {tx('<b>Più un cerchio è vicino al centro, più alto è il rischio.</b> È la valutazione interna dell’organizzazione, non la categoria dell’AI Act (la legge europea sull’AI). Il numero è il codice dell’impiego.', { b: (c) => <strong>{c}</strong> })}
        </p>
      </div>
  );

  return (
    <div className={`map${compact ? ' map--compact' : ''}`}>
      {compact ? (
        <p className="map__hint">{t('Ogni cerchio è un impiego AI: più è vicino al centro, più alto è il rischio. Tocca un cerchio per la sua scheda.')}</p>
      ) : (
        <p className="map__hint">
          {tx('<b>Ogni cerchio è un impiego AI.</b> Passaci sopra per leggerne il nome, clicca per vedere la scheda qui sotto.', { b: (c) => <strong>{c}</strong> })}
        </p>
      )}
      {!compact && keyBlock}
      <div className="map__canvas" style={{ ['--node-size' as string]: `${size}%` }}>
        <svg aria-hidden="true" viewBox="0 0 100 100" className="map__rings">
          <defs>
            <linearGradient id="map-a3" x1="0" y1="0" x2="1" y2="1">
              <stop style={{ stopColor: 'var(--ring-outer-a)' }} />
              <stop offset="1" style={{ stopColor: 'var(--ring-outer-b)' }} />
            </linearGradient>
            <linearGradient id="map-a2" x1="0" y1="0" x2="1" y2="1">
              <stop style={{ stopColor: 'var(--ring-mid-a)' }} />
              <stop offset="1" style={{ stopColor: 'var(--ring-mid-b)' }} />
            </linearGradient>
            <linearGradient id="map-a1" x1="0" y1="0" x2="1" y2="1">
              <stop style={{ stopColor: 'var(--ring-inner-a)' }} />
              <stop offset="1" style={{ stopColor: 'var(--ring-inner-b)' }} />
            </linearGradient>
          </defs>
          <circle cx="50" cy="50" r="49.5" fill="url(#map-a3)" style={{ fill: 'url(#map-a3)', stroke: 'var(--ring-stroke)' }} strokeWidth="0.3" />
          <circle cx="50" cy="50" r="37" fill="url(#map-a2)" />
          <circle cx="50" cy="50" r="22" fill="url(#map-a1)" />
          <text x="50" y="33.5" textAnchor="middle" fontSize="2.5" fontWeight="600" style={{ fill: 'var(--ring-label)' }}>
            {t('RISCHIO ALTO')}
          </text>
          <text x="50" y="18.6" textAnchor="middle" fontSize="2.5" fontWeight="600" style={{ fill: 'var(--ring-label)' }}>
            {t('MEDIO')}
          </text>
          <text x="50" y="4.6" textAnchor="middle" fontSize="2.5" fontWeight="600" style={{ fill: 'var(--ring-label-muted)' }}>
            {t('BASSO')}
          </text>
        </svg>
        <div role="group" aria-label={summary} className="map__nodes">
          <p className="sr-only">{t('Usa le frecce per spostarti tra gli impieghi e Invio per vederne il dettaglio.')}</p>
          {nodes.map((n, index) => {
            const id = n.item.systemId;
            const isSel = id === selectedId;
            return (
              <button
                key={id}
                ref={(el) => {
                  if (el) refs.current.set(id, el);
                  else refs.current.delete(id);
                }}
                type="button"
                className={`map-node map-node--${n.item.attention}${isSel ? ' is-selected' : ''}`}
                style={{ left: `${n.x.toFixed(2)}%`, top: `${n.y.toFixed(2)}%` }}
                aria-label={`${sn(n.item.systemId, n.item.name)}, ${t('rischio organizzativo {risk}', { risk: riskLabel(n.item.riskLevel) })}, ${ATTENTION_TEXT[n.item.attention] ?? ''}`}
                aria-pressed={isSel}
                tabIndex={id === activeId ? 0 : -1}
                onClick={() => {
                  setSelected(id);
                  setFocusId(id);
                  detailRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
                }}
                onFocus={() => setFocusId(id)}
                onKeyDown={(e) => moveFocus(e, index)}
              >
                <span aria-hidden="true">{n.item.code || n.item.name.slice(0, 3)}</span>
                <span aria-hidden="true" className={`map-node__tip${n.x > 70 ? ' map-node__tip--end' : n.x < 30 ? ' map-node__tip--start' : ''}`}>{sn(n.item.systemId, n.item.name)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* chi è chi: sul cerchio c'è solo il codice, qui il nome (per chi legge con lo schermo c'è già nel nome di ogni cerchio) */}
      <ul className="map__names" aria-hidden="true">
        {nodes.map((n) => (
          <li key={n.item.systemId} className={`map__name map__name--${n.item.attention}`}>
            <b>{n.item.code || n.item.name.slice(0, 3)}</b> {sn(n.item.systemId, n.item.name)}
          </li>
        ))}
      </ul>

      {compact && (
        <details className="map__more">
          <summary>{t('Come leggere la mappa')}</summary>
          {keyBlock}
        </details>
      )}
      <div className={`map__detail${compact && !selected ? ' map__detail--empty' : ''}`} aria-live="polite" ref={detailRef}>
        {sel && (!compact || !!selected) && (
          <>
            <div style={{ flex: '1 1 240px', minWidth: 0 }}>
              <div className="map__detail-meta">
                {t('Impiego {code} · rischio organizzativo {risk} · AI Act: {category}', { code: sel.code, risk: riskLabel(sel.riskLevel), category: voc.aiActCategoryLabel(sel.aiActCategory) })}{sel.ownerName ? ` · ${sel.ownerName}` : ''}
              </div>
              <div className="map__detail-name">{sn(sel.systemId, sel.name)}</div>
              <div className="map__detail-status">
                <span className={`status-pill status-pill--${sel.attention}`}>{ATTENTION_TEXT[sel.attention]}</span>
              </div>
              {sel.note && <div className="map__detail-note">{sel.note}</div>}
            </div>
            <Link
              className="btn btn--primary"
              to={selDecision ? `/attivita/${selDecision.taskId}` : `/sistemi/${sel.systemId}`}
              aria-label={selDecision ? t('Apri la decisione su {name}', { name: sn(sel.systemId, sel.name) }) : t('Apri la scheda di {name}', { name: sn(sel.systemId, sel.name) })}
            >
              {selDecision ? t('Apri la decisione') : t('Apri la scheda')}
            </Link>
          </>
        )}
      </div>

      {unclassified > 0 && (
        <p className="small muted" style={{ margin: 0 }}>
          {tp('{count} impiego senza rischio organizzativo valutato:|{count} impieghi senza rischio organizzativo valutato:', unclassified)}{' '}
          <Link to="/sistemi?stato=draft">{t('vedi il registro')}</Link>
        </p>
      )}

    </div>
  );
}
