import { useEffect, type ReactNode } from 'react';
import { setPageTitle } from './pageTitle';
import { t } from '../i18n';

/**
 * Chi deve agire. «Tocca a te» non compare mai da solo: porta sempre con sé che cosa fare (`does`).
 * Quando tocca a un altro si dice a chi e che cosa può fare intanto chi guarda (anche «niente»).
 */
export type Actor =
  | { who: 'you'; does: string }
  | { who: 'other'; name: string; does?: string; meanwhile: ReactNode; meanwhileLabel?: string }
  | { who: 'none'; label: string; meanwhile?: ReactNode; meanwhileLabel?: string };

export interface StatusStep {
  label: string;
  state: 'done' | 'current' | 'todo';
}

/** Mai due «:» di fila: «decidi il rilievo: il termine è passato» → «decidi il rilievo — il termine è passato». I titoli tra «» restano com'è. */
export function oneColon(does: string): string {
  let depth = 0;
  for (let i = 0; i < does.length - 1; i++) {
    const c = does[i];
    if (c === '«') depth++;
    else if (c === '»') depth = Math.max(0, depth - 1);
    else if (c === ':' && does[i + 1] === ' ' && depth === 0) return `${does.slice(0, i)} — ${does.slice(i + 2)}`;
  }
  return does;
}

export function actorText(a: Actor): string {
  if (a.who === 'you') return t('Tocca a te: {does}', { does: oneColon(a.does) });
  if (a.who === 'other') return a.does ? t('Tocca a {name}: {does}', { name: a.name, does: oneColon(a.does) }) : t('Tocca a {name}', { name: a.name });
  return a.label;
}

type HeaderBadge = { text: string; tone?: 'specific' | 'warn' | 'calm' };

interface Props {
  /** Percorso (briciole di pane). */
  crumbs?: ReactNode;
  /** Un'etichetta per il tipo di pagina (es. «Esame mirato»); due quando stato e allarme vanno tenuti distinti. */
  badge?: HeaderBadge | HeaderBadge[];
  title: ReactNode;
  /** Lo stato in una o due frasi semplici. */
  status: ReactNode;
  actor: Actor;
  /** Una sola azione principale, con un verbo chiaro. */
  action?: ReactNode;
  /** Passi del lavoro, con quello corrente evidenziato. */
  steps?: StatusStep[];
  tone?: 'default' | 'warn' | 'done';
  /** Righe secondarie (es. nota di registrazione): stanno sotto, piccole. */
  children?: ReactNode;
  headingId?: string;
}

/**
 * Intestazione di pagina «stato + chi agisce + azione principale».
 * Risponde in cinque secondi a: dove sono, chi deve fare che cosa, quale pulsante premere.
 */
export function StatusHeader({ crumbs, badge, title, status, actor, action, steps, tone = 'default', children, headingId }: Props) {
  // UX-20: le pagine di dettaglio (quelle con il percorso) danno il loro titolo al terzo livello della barra in alto
  const crumbTitle = crumbs && typeof title === 'string' ? title : null;
  useEffect(() => {
    setPageTitle(crumbTitle);
    return () => setPageTitle(null);
  }, [crumbTitle]);
  const meanwhile = actor.who === 'you' ? null : actor.meanwhile;
  const badges = badge ? (Array.isArray(badge) ? badge : [badge]) : [];
  // «Intanto» vale quando si aspetta qualcuno; a lavoro finito si dice «Che cosa succede ora»
  const meanwhileLabel = actor.who === 'you' ? '' : actor.meanwhileLabel ?? t('Intanto:');
  return (
    <header className={`sh sh--${tone}`}>
      {(crumbs || badges.length > 0) && (
        <div className="sh__row">
          {crumbs ? <nav aria-label={t('Percorso')} className="small muted">{crumbs}</nav> : <span />}
          {badges.length === 1 && <span className={`sh__badge sh__badge--${badges[0].tone ?? 'calm'}`}>{badges[0].text}</span>}
          {badges.length > 1 && (
            <span className="sh__badges">
              {badges.map((b) => (
                <span key={b.text} className={`sh__badge sh__badge--${b.tone ?? 'calm'}`}>{b.text}</span>
              ))}
            </span>
          )}
        </div>
      )}
      <h1 className="sh__title" id={headingId}>
        {title}
      </h1>
      <p className="sh__status">{status}</p>
      <div className="sh__act">
        {/* è un'informazione, non un pulsante: niente bordo né forma di pulsante */}
        <p className={`sh__actor sh__actor--${actor.who}`}>
          <span className="sh__actor-dot" aria-hidden="true" />
          {actorText(actor)}
        </p>
        {action}
      </div>
      {meanwhile && (
        <p className="sh__meanwhile">
          <strong>{meanwhileLabel}</strong> {meanwhile}
        </p>
      )}
      {steps && steps.length > 0 && (
        <ol className="sh__steps" aria-label={t('Passi')}>
          {steps.map((s, i) => (
            <li key={s.label} className={`sh__step sh__step--${s.state}`} aria-current={s.state === 'current' ? 'step' : undefined}>
              <span className="sh__step-n" aria-hidden="true">
                {s.state === 'done' ? '✓' : i + 1}
              </span>
              <span>
                <span className="sr-only">{s.state === 'done' ? t('Fatto: ') : s.state === 'current' ? t('Adesso: ') : t('Dopo: ')}</span>
                {s.label}
              </span>
            </li>
          ))}
        </ol>
      )}
      {children}
    </header>
  );
}
