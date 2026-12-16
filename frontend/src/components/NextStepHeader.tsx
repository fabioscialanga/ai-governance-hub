import type { ReactNode } from 'react';
import { retireWords } from '../lib/glossary';
import { countdown, useNow } from '../lib/countdown';
import { StatusHeader, type StatusStep } from './StatusHeader';
import type { NextTone } from './NextStepBox';
import { nextActor } from './nextActor';
import { t } from '../i18n';

interface Props {
  crumbs?: ReactNode;
  badge?: { text: string; tone?: 'specific' | 'warn' | 'calm' };
  title: ReactNode;
  /** Il «prossimo passo» del server (titolo e frase). */
  heading: string;
  sentence: ReactNode;
  tone: NextTone;
  action?: ReactNode;
  /** Il verbo del pulsante, quando il titolo del server è una situazione e non un'azione. */
  actionLabel?: string | null;
  detail?: ReactNode;
  facts?: (string | null | undefined)[];
  dueAt?: string | null;
  steps?: StatusStep[];
  children?: ReactNode;
}

/**
 * Intestazione unica per le pagine che hanno un «prossimo passo» del server: dove sono, chi agisce e che cosa fa,
 * il pulsante principale; sotto, in piccolo, scadenza e fatti. Sostituisce intestazione + riquadro del prossimo passo.
 */
export function NextStepHeader({ crumbs, badge, title, heading: rawHeading, sentence: rawSentence, tone, action, actionLabel, detail, facts = [], dueAt, steps, children }: Props) {
  // testi del server: con le parole del glossario
  const heading = retireWords(rawHeading);
  const sentence = typeof rawSentence === 'string' ? retireWords(rawSentence) : rawSentence;
  const now = useNow();
  const cd = countdown(dueAt ?? null, now);
  const mine = tone === 'you';
  const situation = mine && !/^(Tocca a te|Your turn)/i.test(heading.trim());
  const shown = facts.filter((f): f is string => !!f).slice(0, 2);
  return (
    <StatusHeader
      crumbs={crumbs}
      badge={badge}
      title={title}
      status={situation ? <><strong>{heading.replace(/[.:]\s*$/, '')}.</strong> {sentence}</> : sentence}
      actor={nextActor(heading, mine, mine ? null : typeof detail === 'string' && detail ? detail : t('tu non devi fare niente: ti avvisiamo quando serve un tuo passo.'), actionLabel ?? (situation ? heading : null))}
      action={action ?? undefined}
      tone={cd?.overdue && tone !== 'calm' ? 'warn' : tone === 'calm' ? 'done' : 'default'}
      steps={steps}
    >
      {mine && detail ? <p className="small">{detail}</p> : null}
      {cd && (
        <p className={`next__clock${cd.urgent ? ' is-urgent' : ''}`}>
          {cd.overdue ? t('Termine scaduto da {left}', { left: cd.left }) : t('Scadenza: {when}', { when: cd.full })}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="plain-list small" aria-label={t('Situazione in breve')}>
          {shown.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {children}
    </StatusHeader>
  );
}
