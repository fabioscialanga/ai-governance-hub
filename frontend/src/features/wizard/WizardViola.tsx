import { LeoSofi } from '../../components/ShellViola';
import { useState } from 'react';
import { t } from '../../i18n';

/** I quattro passi del Wizard nell'aspetto «viola» (tavole p38–p43): Racconto, Domande, Proposta, Invio. */
export type WizardStepKey = 'story' | 'questions' | 'proposal' | 'send';

export function wizardStepOf(state: string, hasCard: boolean): WizardStepKey {
  if (state === 'story') return 'story';
  if (state === 'card' || (state === 'returned' && hasCard)) return 'questions';
  if (state === 'proposal' || state === 'returned') return 'proposal';
  return 'send';
}

const STEPS: { key: WizardStepKey; label: string }[] = [
  { key: 'story', label: t('Racconto') },
  { key: 'questions', label: t('Domande') },
  { key: 'proposal', label: t('Proposta') },
  { key: 'send', label: t('Invio') },
];

export function WizardStepsViola({ step }: { step: WizardStepKey }) {
  const at = STEPS.findIndex((s) => s.key === step);
  return (
    <ol className="wz-v-steps" aria-label={t('Passi del Wizard')}>
      {STEPS.map((s, i) => (
        <li key={s.key} className={i < at ? 'is-done' : i === at ? 'is-current' : ''} aria-current={i === at ? 'step' : undefined}>
          <span className="wz-v-steps__n" aria-hidden="true">{i + 1}</span>
          <span className="sr-only">{i < at ? t('Fatto: ') : i === at ? t('Adesso: ') : t('Dopo: ')}</span>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function tipOf(step: WizardStepKey, sent: boolean) {
  switch (step) {
    case 'story':
      return t('Racconta il progetto come lo spiegheresti a un collega: che cosa fa, per chi, con quali dati. Bastano due o tre frasi.');
    case 'questions':
      return t('Se hai dubbi scegli «Non so». La risposta rimane da chiarire: la chiediamo a chi lo sa.');
    case 'proposal':
      return t('Leggi che cosa risulta e perché. Se una risposta non torna, correggila prima di mandare la proposta.');
    default:
      return sent ? t('Adesso decide Compliance. Ti avvisiamo tra le tue attività: non devi fare altro.') : t('Qui trovi com’è andata e che cosa succede adesso.');
  }
}

/** UX-26: chi parla in ogni passo. Leo fa la domanda d'apertura, Sofi aiuta quando manca un dato. */
function voiceOf(step: WizardStepKey): { who: string; line: string } | null {
  if (step === 'story') return { who: t('Leo'), line: t('Che cosa vorresti fare?') };
  if (step === 'questions') return { who: t('Sofi'), line: t('Se ti manca un dato, puoi indicare «Non lo so».') };
  return null;
}

const TIPS_KEY = 'agh.wizardTips';
const tipsHidden = () => {
  try {
    return window.sessionStorage.getItem(TIPS_KEY) === 'hidden';
  } catch {
    return false;
  }
};

/** Pannello laterale con Leo e Sofi: un consiglio per il passo in cui sei. Facoltativo: si chiude e si riapre. */
export function WizardTipViola({ step, sent }: { step: WizardStepKey; sent: boolean }) {
  const [hidden, setHidden] = useState(tipsHidden);
  const toggle = (v: boolean) => {
    setHidden(v);
    try {
      window.sessionStorage.setItem(TIPS_KEY, v ? 'hidden' : 'shown');
    } catch {
      /* senza sessionStorage la scelta vale finché la pagina resta aperta */
    }
  };
  if (hidden) {
    return (
      <p className="wz-v-tip wz-v-tip--closed">
        <button type="button" className="link-btn" onClick={() => toggle(false)}>{t('Mostra i consigli di Leo e Sofi')}</button>
      </p>
    );
  }
  const voice = voiceOf(step);
  return (
    <section className="wz-v-tip" aria-labelledby="wz-v-tip-h">
      <button type="button" className="wz-v-tip__close" onClick={() => toggle(true)} aria-label={t('Nascondi i consigli')}>
        <span aria-hidden="true">×</span>
      </button>
      <LeoSofi className="wz-v-tip__art" />
      <h2 id="wz-v-tip-h" className="wz-v-tip__title">{t('Leo e Sofi')}</h2>
      {voice && (
        <p className="wz-v-tip__voice">
          <strong>{voice.who}:</strong> {voice.line}
        </p>
      )}
      <p className="wz-v-tip__text">{tipOf(step, sent)}</p>
    </section>
  );
}
