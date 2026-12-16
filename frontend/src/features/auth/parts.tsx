import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { encode } from 'uqr';
import { DEFAULT_MAX_LENGTH, passwordStrength } from '../../api/auth';
import { RingMap } from './RingMap';
import { t } from '../../i18n';
import { LanguageSwitch } from '../../components/LanguageSwitch';
import { LeoSofi } from '../../components/ShellViola';
import { useTheme } from '../../theme';

export function BrandMark() {
  return (
    <svg aria-hidden="true" width="36" height="36" viewBox="0 0 28 28" fill="none">
      <defs>
        <linearGradient id="agh-auth-logo" x1="0" y1="0" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#0FA896" />
          <stop offset="1" stopColor="#1D5FD0" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="8" fill="url(#agh-auth-logo)" />
      <circle cx="14" cy="14" r="8" stroke="#fff" strokeWidth="1.6" />
      <circle cx="14" cy="14" r="2.6" fill="#fff" />
    </svg>
  );
}

/** Logo dell'aspetto «viola»: quadrato viola, anello bianco, punto giallo (tavola p05). */
export function BrandMarkViola() {
  return (
    <svg aria-hidden="true" width="36" height="36" viewBox="0 0 28 28" fill="none">
      <rect width="28" height="28" rx="8" fill="#6229CF" />
      <circle cx="14" cy="14" r="7.6" stroke="#fff" strokeWidth="2" />
      <circle cx="14" cy="14" r="2.8" fill="#fff" />
      <circle cx="21.6" cy="6.6" r="2.6" fill="#FFC531" />
    </svg>
  );
}

/** Icone dei campi (tratto unico, 24×24). */
const FIELD_ICONS = {
  mail: 'M4 6.5h16v11H4zM4.5 7l7.5 6 7.5-6',
  lock: 'M6.5 11h11v8.5h-11zM8.8 11V8.4a3.2 3.2 0 0 1 6.4 0V11M12 14.5v2',
  key: 'M8.5 15.5a4 4 0 1 1 3.2-6.4M11.7 9.1 20 9.1v3M16.5 9.1v2.4M8.5 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
} as const;
export type FieldIcon = keyof typeof FIELD_ICONS;

export function FieldIconSvg({ name }: { name: FieldIcon }) {
  return (
    <svg className="field-ico" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={FIELD_ICONS[name]} />
    </svg>
  );
}

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 13 ? t('Buongiorno') : h < 18 ? t('Buon pomeriggio') : t('Buonasera');
}

/**
 * Cornice delle pagine fuori dal guscio (accesso, password): a sinistra il pannello di marca con la mappa
 * ad anelli, a destra una cosa sola da fare. `stepKey` cambia a ogni passo: il contenuto entra con una
 * transizione morbida, senza salti di pagina.
 */
export function AuthLayout({
  title,
  lead,
  children,
  aside,
  eyebrow,
  stepKey,
}: {
  title: string;
  lead?: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  /** Riga sopra il titolo; `true` = saluto secondo l'ora. */
  eyebrow?: ReactNode | true;
  stepKey?: string;
}) {
  const viola = useTheme() === 'viola';
  return (
    <div className="auth">
      <a className="skip-link" href="#contenuto">
        {t('Vai al contenuto')}
      </a>
      {viola ? (
        /* aspetto «viola» (tavole p06–p11): metà lilla con il titolo e Leo e Sofi, metà con una cosa sola da fare */
        <aside className="auth__panel auth-v__panel" aria-label="AI Governance Hub">
          <div className="auth__brand">
            <BrandMarkViola />
            <span>AI Governance Hub</span>
          </div>
          <p className="auth-v__claim">
            {t('Governare l’AI,')} <span>{t('insieme.')}</span>
          </p>
          <ul className="auth-v__points">
            <li>{t('Il Wizard propone, le persone decidono.')}</li>
            <li>{t('Ogni decisione resta nella storia, con il suo perché.')}</li>
            <li>{t('Ognuno vede subito che cosa tocca a lui.')}</li>
          </ul>
          <LeoSofi className="auth-v__art" />
        </aside>
      ) : (
      <aside className="auth__panel" aria-label="AI Governance Hub">
        <div className="auth__brand">
          <BrandMark />
          <span>AI Governance Hub</span>
        </div>
        <div className="auth__pitch">
          <p className="auth__claim">
            {t('Governa l’intelligenza artificiale,')} <span>{t('una decisione alla volta.')}</span>
          </p>
          <ul className="auth__points">
            <li>{t('Il Wizard propone, le persone decidono.')}</li>
            <li>{t('Ogni decisione resta nella storia, con il suo perché.')}</li>
            <li>{t('Ognuno vede subito che cosa tocca a lui.')}</li>
          </ul>
        </div>
        <figure className="auth__stage">
          <p className="sr-only">{t('Illustrazione: esempio di mappa del portafoglio, con impieghi AI su tre anelli di rischio che cambiano stato.')}</p>
          <RingMap />
          <div className="auth__legend" aria-hidden="true">
            <ul>
              <li>
                <span className="legend-dot legend-dot--decision" />
                <span>
                  <strong>{t('Blu che pulsa')}</strong>: {t('attende una tua decisione')}
                </span>
              </li>
              <li>
                <span className="legend-dot legend-dot--attention" />
                <span>
                  <strong>{t('Bordo arancione')}</strong>: {t('da sistemare')}
                </span>
              </li>
              <li>
                <span className="legend-dot legend-dot--ok" />
                <span>
                  <strong>{t('Bordo verde')}</strong>: {t('in regola')}
                </span>
              </li>
            </ul>
            <span className="auth__sample">{t('Esempio illustrativo')}</span>
          </div>
        </figure>
      </aside>
      )}
      <main id="contenuto" className="auth__main" tabIndex={-1}>
        <LanguageSwitch className="auth__lang" />
        <section className="auth__card" aria-labelledby="auth-title" key={stepKey}>
          {eyebrow && <p className="auth__eyebrow">{eyebrow === true ? greeting() : eyebrow}</p>}
          <h1 id="auth-title" className="auth__title">
            {title}
          </h1>
          {lead && <p className="auth__lead">{lead}</p>}
          {children}
        </section>
        {aside}
      </main>
    </div>
  );
}

/** Campo di testo con icona a sinistra. */
export function IconField({ icon, children }: { icon: FieldIcon; children: ReactNode }) {
  return (
    <div className="ico-field">
      <FieldIconSvg name={icon} />
      {children}
    </div>
  );
}

/** Messaggio d'errore annunciato subito dagli screen reader. */
export function FormError({ id, children }: { id?: string; children: ReactNode }) {
  if (!children) return <div id={id} role="alert" className="sr-only" />;
  return (
    <div id={id} role="alert" className="auth__error">
      {children}
    </div>
  );
}

export function PasswordInput({
  label,
  value,
  onChange,
  autoComplete,
  invalid = false,
  describedBy,
  hint,
  name,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: 'current-password' | 'new-password';
  invalid?: boolean;
  describedBy?: string;
  hint?: ReactNode;
  name?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const hintId = useId();
  const [shown, setShown] = useState(false);
  const described = [hint ? hintId : null, describedBy].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      <div className="pw ico-field">
        <FieldIconSvg name="lock" />
        <input
          id={id}
          name={name}
          className="input pw__input"
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          aria-invalid={invalid || undefined}
          aria-describedby={described}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={autoFocus}
        />
        <button type="button" className="pw__toggle" aria-pressed={shown} aria-controls={id} onClick={() => setShown((v) => !v)}>
          {shown ? t('Nascondi') : t('Mostra')}
          <span className="sr-only"> {t('la password')}</span>
        </button>
      </div>
      {hint && (
        <span id={hintId} className="field__hint">
          {hint}
        </span>
      )}
    </div>
  );
}

/** Le regole della password, spiegate prima di scriverla. */
export function PasswordRules({ minLength, maxLength = DEFAULT_MAX_LENGTH, id }: { minLength: number; maxLength?: number; id?: string }) {
  return (
    <div id={id} className="auth__rules">
      <p className="auth__rules-title">{t('Come sceglierla')}</p>
      <ul>
        <li>
          {t('almeno {minLength} caratteri (al massimo {maxLength}): una frase di più parole va benissimo;', { minLength, maxLength })}
        </li>
        <li>{t('non usare il tuo nome, la tua e-mail o password già usate altrove;')}</li>
        <li>{t('evita sequenze facili come «12345» o «password».')}</li>
      </ul>
    </div>
  );
}

export function StrengthMeter({ password, minLength }: { password: string; minLength: number }) {
  const s = passwordStrength(password, minLength);
  if (!password) return null;
  return (
    <div className="strength" data-level={s.level}>
      <span className="strength__bar" aria-hidden="true">
        {[1, 2, 3].map((i) => (
          <span key={i} className={i <= s.level ? 'is-on' : ''} />
        ))}
      </span>
      <span className="strength__label">{s.label}</span>
    </div>
  );
}

/** Controllo lato schermo della nuova password (il server ricontrolla sempre). */
export function newPasswordProblem(pw: string, confirm: string, minLength: number, maxLength = DEFAULT_MAX_LENGTH): string | null {
  // Caratteri contati come li conta il server (code point, non unità UTF-16).
  const len = [...pw.normalize('NFC')].length;
  if (len < minLength) return t('La nuova password deve avere almeno {minLength} caratteri.', { minLength });
  if (len > maxLength) return t('La nuova password può avere al massimo {maxLength} caratteri: accorciala.', { maxLength });
  if (pw !== confirm) return t('Le due password non coincidono: riscrivi la seconda.');
  return null;
}

/** Nuova password scritta due volte, con regole e indicatore. */
export function NewPasswordFields({
  minLength,
  maxLength,
  value,
  confirm,
  onChange,
  onConfirm,
  invalid,
}: {
  minLength: number;
  maxLength?: number;
  value: string;
  confirm: string;
  onChange: (v: string) => void;
  onConfirm: (v: string) => void;
  invalid?: boolean;
}) {
  const rulesId = useId();
  return (
    <>
      <PasswordRules minLength={minLength} maxLength={maxLength} id={rulesId} />
      <PasswordInput label={t('Nuova password')} value={value} onChange={onChange} autoComplete="new-password" describedBy={rulesId} invalid={invalid} />
      <StrengthMeter password={value} minLength={minLength} />
      <PasswordInput label={t('Scrivila di nuovo')} value={confirm} onChange={onConfirm} autoComplete="new-password" invalid={invalid && value !== confirm} />
    </>
  );
}

/** Campo per il codice a 6 cifre: accetta anche incolla con spazi e si invia da solo quando è completo. */
export function OtpInput({
  value,
  onChange,
  onComplete,
  invalid,
  describedBy,
  disabled,
  label = t('Codice a 6 cifre'),
}: {
  value: string;
  onChange: (v: string) => void;
  onComplete?: (code: string) => void;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  label?: string;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      {/* Un solo campo vero (incolla, autocompletamento del codice, screen reader); le 6 caselle sono solo disegno. */}
      <div className={`otp-boxes${invalid ? ' is-invalid' : ''}${disabled ? ' is-disabled' : ''}`}>
        <input
          id={id}
          className="otp-boxes__input"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          value={value}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
            onChange(digits);
            if (digits.length === 6 && digits !== value) onComplete?.(digits);
          }}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
        />
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} aria-hidden="true" className={`otp-box${value[i] ? ' is-filled' : ''}${i === Math.min(value.length, 5) ? ' is-current' : ''}`}>
            {value[i] ?? ''}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Codice QR disegnato in locale (nessun servizio esterno): la chiave non esce dal browser. */
export function QrCode({ value, size = 184 }: { value: string; size?: number }) {
  const path = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 2 });
    let d = '';
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { d, n: qr.size };
  }, [value]);
  return (
    <svg className="qr" role="img" aria-label={t('Codice QR da inquadrare con l’app di autenticazione')} width={size} height={size} viewBox={`0 0 ${path.n} ${path.n}`} shapeRendering="crispEdges">
      <rect width={path.n} height={path.n} fill="#fff" />
      <path d={path.d} fill="#101828" />
    </svg>
  );
}

/** Secondi che mancano a un istante (si aggiorna ogni secondo, si ferma a zero). */
export function useSecondsLeft(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

export function mmss(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Copia negli appunti, con conferma visibile. */
export function CopyButton({ text, label = t('Copia'), className = 'btn btn--sm' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setDone(true);
            window.setTimeout(() => setDone(false), 2500);
          },
          () => setDone(false),
        );
      }}
    >
      {done ? t('Copiato') : label}
      <span className="sr-only" aria-live="polite">
        {done ? ` ${t('negli appunti')}` : ''}
      </span>
    </button>
  );
}

export function BackToSignIn() {
  return (
    <p className="auth__foot">
      <Link to="/accedi">{t('Torna all’accesso')}</Link>
    </p>
  );
}
