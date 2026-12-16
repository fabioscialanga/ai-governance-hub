import type { ReactNode } from 'react';
import { countdown, useNow } from '../lib/countdown';
import { t } from '../i18n';

export type NextTone = 'you' | 'waiting' | 'fix' | 'calm';

interface Props {
  heading: string;
  sentence: string;
  detail?: string | null;
  tone: NextTone;
  /** una sola azione principale (o niente) */
  action?: ReactNode;
  /** due righe di situazione al massimo */
  facts?: (string | null | undefined)[];
  /** scadenza del passo: diventa un conto alla rovescia che si aggiorna da solo */
  dueAt?: string | null;
  /** chi deve agire, se non è chi guarda */
  actorName?: string | null;
  eyebrow?: string;
}

/**
 * Riquadro «Prossimo passo» alimentato dal server (stile di NextStep.tsx): lo stato in parole,
 * chi deve agire, un solo pulsante principale e, se c'è, il conto alla rovescia.
 */
export function NextStepBox({ heading, sentence, detail, tone, action, facts = [], dueAt, actorName, eyebrow = t('Prossimo passo') }: Props) {
  const now = useNow();
  const cd = countdown(dueAt, now);
  const shown = facts.filter((f): f is string => !!f).slice(0, 2);
  const effectiveTone: NextTone = cd?.overdue && tone !== 'calm' ? 'fix' : tone;
  return (
    <section className={`next next--${effectiveTone}`} aria-labelledby="next-h">
      <div className="next__main">
        <div className="next__eyebrow">{eyebrow}</div>
        <h2 id="next-h" className="next__title">{heading}</h2>
        <p className="next__sentence">{sentence}</p>
        {detail && <p className="next__detail">{detail}</p>}
        {cd && (
          <p className={`next__clock${cd.urgent ? ' is-urgent' : ''}`}>
            <span aria-hidden="true">⏱ </span>
            {cd.overdue ? t('Termine scaduto da {left}', { left: cd.left }) : t('Scadenza: {when}', { when: cd.full })}
            {actorName && tone !== 'you' ? t(' · tocca a {name}', { name: actorName }) : ''}
          </p>
        )}
      </div>
      {action && <div className="next__action">{action}</div>}
      {shown.length > 0 && (
        <ul className="next__facts" aria-label={t('Situazione in breve')}>
          {shown.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
