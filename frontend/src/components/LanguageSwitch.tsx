import { useState } from 'react';
import { getLang, setLang, t, type Lang } from '../i18n';

const NAMES: Record<Lang, string> = { it: 'Italiano', en: 'English' };

/**
 * Selettore della lingua: due pulsanti piccoli, IT ed EN. La scelta si ricorda nel browser e ricarica la pagina
 * (vedi src/i18n/index.ts). Il nome di ogni lingua è scritto nella lingua stessa, così lo riconosce chi non legge l'altra.
 */
export function LanguageSwitch({ className = '' }: { className?: string }) {
  const lang = getLang();
  return (
    <div className={`lang-switch ${className}`} role="group" aria-label={t('Lingua')}>
      {(['it', 'en'] as const).map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          className="lang-switch__btn"
          aria-pressed={lang === l}
          aria-label={NAMES[l]}
          title={NAMES[l]}
          onClick={() => setLang(l)}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

const NOTE_KEY = 'agh.serverTextNote';

/**
 * Solo in inglese: una nota, una volta sola, che dice che alcuni testi preparati dal server sono ancora in italiano
 * (titoli delle attività, motivi, notifiche: vedi docs/pubblicazione/inglese-server.md). Si chiude e non torna.
 */
export function ServerTextNote() {
  const [hidden, setHidden] = useState(() => {
    try {
      return window.localStorage.getItem(NOTE_KEY) === 'seen';
    } catch {
      return false;
    }
  });
  if (getLang() !== 'en' || hidden) return null;
  const close = () => {
    try {
      window.localStorage.setItem(NOTE_KEY, 'seen');
    } catch {
      /* non si ricorda: la nota tornerà alla prossima apertura */
    }
    setHidden(true);
  };
  return (
    <p className="server-text-note">
      <span>Some texts prepared by the server, such as task titles and notifications, are still in Italian.</span>
      <button type="button" className="btn btn--sm btn--ghost" onClick={close}>
        Got it
      </button>
    </p>
  );
}
