import type { ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  /** Spiegazione in due righe, in parole semplici. */
  why: ReactNode;
  /** Un esempio concreto. */
  example?: ReactNode;
  /** Riferimento di legge: compare solo qui dentro, mai nel testo principale. */
  law?: ReactNode;
  /** Aggiunge «da verificare con un legale» al riferimento. */
  checkWithLawyer?: boolean;
  /** Testo dell'etichetta apribile (predefinito «Perché conta»). */
  label?: string;
  /** Righe in più (es. il testo originale di una domanda). */
  children?: ReactNode;
  className?: string;
}

/**
 * Riga apribile «Perché conta»: spiegazione breve, esempio, e solo qui il riferimento normativo.
 * È un <details> nativo: si apre con Invio o Spazio e il lettore di schermo ne annuncia lo stato.
 */
export function WhyItMatters({ why, example, law, checkWithLawyer = false, label = t('Perché conta'), children, className }: Props) {
  return (
    <details className={`why${className ? ` ${className}` : ''}`}>
      <summary className="why__summary">{label}</summary>
      <div className="why__body">
        <p>{why}</p>
        {example && (
          <p>
            <strong>{t('Un esempio:')}</strong> {example}
          </p>
        )}
        {law && (
          <p className="why__law">
            <strong>{t('Riferimento:')}</strong> {law}
            {checkWithLawyer ? t(' — da verificare con un legale.') : ''}
          </p>
        )}
        {children}
      </div>
    </details>
  );
}
