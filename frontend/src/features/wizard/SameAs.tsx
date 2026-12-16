import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { SameAs, WizardCard } from '../../api/wizard';
import { MergedLines } from './CardForm';
import { t } from '../../i18n';

/**
 * 0.8.3 (AE): dal secondo lavoro, una scheda già risposta per il lavoro precedente diventa una sola domanda,
 * «Per questo lavoro vale lo stesso?». Nulla è scelto al posto della persona: «Sì, uguale» conferma le risposte
 * mostrate, «No, cambia» apre la scheda completa. Per persone coinvolte e usi vietati (`detail`) si mostra per esteso
 * che cosa si sta confermando.
 */
export function SameAsView({
  card,
  same,
  position,
  pending,
  error,
  onSame,
  onChange,
  secondary,
}: {
  card: WizardCard;
  same: SameAs;
  /** «Lavoro 2 di 3: «…»» */
  position: string;
  pending: boolean;
  error: string | null;
  onSame: () => void;
  onChange: () => void;
  secondary?: ReactNode;
}) {
  const ids = { q: useId(), a: useId() };
  const qRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => qRef.current?.focus(), [card.id]);
  const rowLabel = (s: string) => (/^(scegli|choose)/i.test(s) ? null : s.replace(/[?…:]$/, ''));
  return (
    <section className="wz-same" aria-labelledby={ids.q}>
      <div className="wz-card__eyebrow">{position}</div>
      {card.mergedLines && card.mergedLines.lines.length > 0 && <MergedLines m={card.mergedLines} />}
      <p className="wz-same__card">{card.title}</p>
      <div className="wz-same__prev" id={ids.a}>
        <div className="small muted">{t('Per «{title}» hai risposto:', { title: same.useCaseTitle ?? t('il lavoro precedente') })}</div>
        {same.detail ? (
          <ul className="wz-same__full">
            {same.answers.map((a) => (
              <li key={a.rowId}>
                {rowLabel(a.text) && <span className="wz-same__row">{rowLabel(a.text)}: </span>}
                {a.labels.length > 1 ? (
                  <ul>
                    {a.labels.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                ) : (
                  <strong>{a.labels[0] ?? '—'}</strong>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="wz-same__brief">
            {same.answers.map((a, i) => (
              <span key={a.rowId}>
                {i > 0 && ' · '}
                {rowLabel(a.text) && <span className="muted">{rowLabel(a.text)}: </span>}
                <strong>{a.labels.join(', ') || '—'}</strong>
              </span>
            ))}
          </p>
        )}
      </div>
      <h2 id={ids.q} ref={qRef} tabIndex={-1} className="wz-same__q">
        {same.question}
      </h2>
      {error && (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      )}
      <div className="wz-card__actions">
        <div className="wz-card__secondary">{secondary}</div>
        <div className="wz-same__btns">
          <button type="button" className="btn" onClick={onChange} disabled={pending}>
            {same.no.label}
          </button>
          <button type="button" className="btn btn--primary btn--cta" onClick={onSame} disabled={pending} aria-describedby={ids.a}>
            {pending ? t('Salvataggio…') : same.yes.label}
          </button>
        </div>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {t('Niente è già scelto: «{yes}» conferma le risposte qui sopra per questo lavoro; «{no}» apre la scheda completa.', { yes: same.yes.label, no: same.no.label })}
      </p>
    </section>
  );
}
