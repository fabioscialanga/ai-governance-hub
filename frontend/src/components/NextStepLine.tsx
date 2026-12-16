import type { ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  /** Che cosa fare, con un verbo. */
  what: ReactNode;
  /** Chi deve farlo (nome e ruolo, o «tu»). */
  who: ReactNode;
  /** Che cosa succede dopo. */
  after: ReactNode;
  /** Il pulsante che porta a farlo, se c'è. */
  action?: ReactNode;
  label?: string;
}

/**
 * Riga «che cosa fare / chi deve farlo / che cosa succede dopo». Si usa accanto a ogni richiesta:
 * nessuna etichetta resta senza l'azione, il responsabile e la conseguenza.
 */
export function NextStepLine({ what, who, after, action, label = t('Prossimo passo') }: Props) {
  return (
    <div className="nsl" role="group" aria-label={label}>
      <dl className="nsl__list">
        <div className="nsl__item">
          <dt>{t('Che cosa fare')}</dt>
          <dd>{what}</dd>
        </div>
        <div className="nsl__item">
          <dt>{t('Chi')}</dt>
          <dd>{who}</dd>
        </div>
        <div className="nsl__item">
          <dt>{t('Che cosa succede dopo')}</dt>
          <dd>{after}</dd>
        </div>
      </dl>
      {action && <div className="nsl__action">{action}</div>}
    </div>
  );
}
