import type { WorkflowStep } from '../api/types';
import { t } from '../i18n';

interface StepperProps {
  steps: WorkflowStep[];
  label: string;
  /** Numero del passo corrente (dal server). Serve a distinguere "bloccato" da "incompleto". */
  currentStep?: number | null;
  /** Testo del passo corrente: "Tocca a te" nelle attività, "In corso" nella scheda dell’impiego. */
  currentText?: string;
}

/**
 * Semantica del backend: `blocked` sul passo corrente = fermo per condizioni del gate;
 * `blocked` su un passo già superato = "incompleto" (verifica non bloccante non soddisfatta).
 */
export function Stepper({ steps, label, currentStep, currentText = t('In corso') }: StepperProps) {
  const current = currentStep ?? steps.find((s) => s.state === 'current')?.n ?? null;
  return (
    <ol className="stepper" aria-label={label}>
      {steps.map((s) => {
        const isCurrent = s.n === current;
        let cls: string;
        let text: string;
        if (isCurrent) {
          const blocked = s.state === 'blocked';
          cls = blocked ? 'stepper__item--current-warn' : 'stepper__item--current';
          text = blocked ? t('{text} · bloccato', { text: currentText }) : currentText;
        } else if (s.state === 'blocked') {
          cls = 'stepper__item--blocked';
          text = t('Incompleto');
        } else if (s.state === 'done') {
          cls = 'stepper__item--done';
          text = t('Completato');
        } else {
          cls = 'stepper__item--todo';
          text = '';
        }
        return (
          <li key={s.n} className={`stepper__item ${cls}`} aria-current={isCurrent ? 'step' : undefined}>
            <div className="stepper__meta">
              {s.n}
              {text ? ` · ${text}` : <span className="sr-only"> · {t('da fare')}</span>}
            </div>
            <div className="stepper__label">{s.label}</div>
          </li>
        );
      })}
    </ol>
  );
}
