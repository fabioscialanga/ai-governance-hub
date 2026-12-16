import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, errorMessage, segregationText } from '../../api/client';
import type { Cond, ShadowNextStep } from '../../api/shadow';
import { mediumDate } from '../../lib/format';
import { locale, t } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Avviso permanente del presidio (§8.1). */
export function NoNamesNotice({ text = t('Qui non si registrano nomi di persone.') }: { text?: string }) {
  return (
    <p className="sh-nonames" role="note">
      <strong>{text}</strong> {t('Ogni caso riguarda uno strumento e un ufficio, mai una persona.')}
    </p>
  );
}

/** «Che cos'è e che cosa serve»: spiegazione apribile. */
export function Explain({ children, title = t('Che cos’è e che cosa serve') }: { children: ReactNode; title?: string }) {
  return (
    <details className="sh-explain">
      <summary>{title}</summary>
      <div className="sh-explain__body">{children}</div>
    </details>
  );
}

/** Ora di scadenza per le attività «entro 4 ore». */
export function dueText(dueDate: string | null, dueAt: string | null) {
  if (dueAt) {
    const d = new Date(dueAt);
    return t('entro le {time} del {date}', { time: new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(d), date: mediumDate(dueAt) });
  }
  return dueDate ? t('entro il {date}', { date: mediumDate(dueDate) }) : null;
}

/**
 * Prossimo passo: che cosa fare, perché tocca a chi guarda, un solo pulsante. Se tocca a un altro: a chi, e che cosa
 * può fare intanto chi guarda (anche «niente»).
 */
export function NextStepBox({ step, action }: { step: ShadowNextStep; action?: ReactNode }) {
  const mine = !!step.primaryAction;
  const due = dueText(step.dueDate, step.dueAt);
  return (
    <section className={`sh-next${mine ? ' is-mine' : ''}`} aria-labelledby="sh-next-h">
      <div className="sh-next__text">
        <h2 id="sh-next-h" className="sh-next__heading">{step.heading}</h2>
        {step.sentence && <p className="sh-tight">{step.sentence}</p>}
        {step.why && (
          <p className="sh-tight small">
            <strong>{t('Perché tocca a te:')}</strong> {step.why.replace(/^Tocca a te perché /, '').replace(/^Your turn because /, '')}
          </p>
        )}
        {due && mine && <p className="sh-tight small"><strong>{t('Scadenza:')}</strong> {due}.</p>}
        {!mine && step.meanwhile && (
          <p className="sh-tight small">
            <strong>{t('Intanto tu:')}</strong> {step.meanwhile}
          </p>
        )}
      </div>
      {action}
    </section>
  );
}

/** Errore del server con le condizioni non soddisfatte, in parole. */
/** Titolo e frase per i codici del presidio (shadow-0.1.0 SH.9), in parole. */
export function shadowErrorText(error: unknown): { head: string; text: string } {
  if (!(error instanceof ApiError)) return { head: t('Non è stato possibile salvare.'), text: errorMessage(error) };
  switch (error.code) {
    case 'CASE_STATE_CHANGED':
      return { head: t('Il caso è cambiato mentre lo guardavi.'), text: t('La pagina si è aggiornata: rivedi i dati e riprova.') };
    case 'GATE_NOT_SATISFIED':
      return { head: t('Non si può ancora andare avanti.'), text: errorMessage(error) };
    case 'STEP_CLOSED':
      return { head: t('Questo passo è già chiuso.'), text: `${error.message || t('Qualcuno l’ha già completato.')} ${t('La pagina si è aggiornata.')}` };
    case 'BLOCK_NOT_ALLOWED':
      return { head: t('Il blocco tecnico non si può proporre così.'), text: typeof error.details.reason === 'string' ? error.details.reason : error.message };
    case 'SEGREGATION_OF_DUTIES':
      return { head: t('Questo passo non tocca a te.'), text: segregationText(error) ?? error.message };
    case 'LOOKUP_QUOTA_EXCEEDED':
      return { head: t('Troppi codici sbagliati.'), text: t('Per sicurezza puoi riprovare tra un’ora. Controlla il codice: è quello mostrato dopo la segnalazione.') };
    case 'REPORT_QUOTA_EXCEEDED':
      return { head: t('Hai già mandato molte segnalazioni oggi.'), text: error.message || t('Puoi mandarne altre domani.') };
    case 'VALIDATION_ERROR':
      return { head: t('Controlla un campo.'), text: error.message };
    default:
      return { head: t('Non è stato possibile salvare.'), text: errorMessage(error) };
  }
}

export function ServerError({ error }: { error: unknown }) {
  if (!error) return null;
  const unmet = error instanceof ApiError && Array.isArray(error.details?.unmet) ? (error.details.unmet as { key: string; label: string; detail: string | null }[]) : [];
  const e = shadowErrorText(error);
  return (
    <div className="notice notice--warn" role="alert">
      <strong>{e.head}</strong> {e.text}
      {unmet.length > 0 && (
        <ul className="plain-list small">
          {unmet.map((u) => (
            <li key={u.key}>
              {u.label}
              {u.detail ? `: ${u.detail}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Condizioni del passo: che cosa manca, visibile prima di provare. */
export function CondList({ conds, label = t('Per andare avanti serve') }: { conds: Cond[]; label?: string }) {
  if (!conds.length) return null;
  return (
    <div className="sh-conds">
      <div className="small"><strong>{label}:</strong></div>
      <ul className="sh-conds__list">
        {conds.map((c) => (
          <li key={c.key} className={c.satisfied ? 'is-ok' : 'is-missing'}>
            <span aria-hidden="true">{c.satisfied ? '✓' : '○'}</span> {c.label}
            {!c.satisfied && c.detail ? <span className="muted"> — {c.detail}</span> : null}
            <span className="sr-only">{c.satisfied ? ` ${t('(fatto)')}` : ` ${t('(manca)')}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Caselle multiple come pillole. */
export function MultiChoice({ legend, help, options, value, onChange, name, error }: {
  legend: string;
  help?: ReactNode;
  options: readonly { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
  name: string;
  error?: string | null;
}) {
  return (
    <fieldset className="field choice">
      <legend className="field__label">{legend}</legend>
      <div className="choice__row">
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <label key={o.value} className={`choice__pill${on ? ' is-on' : ''}`}>
              <input type="checkbox" name={name} value={o.value} checked={on} onChange={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])} />
              <span>{o.label}</span>
            </label>
          );
        })}
      </div>
      {help}
      {error && <span className="field__error" role="alert">{error}</span>}
    </fieldset>
  );
}

export const caseHref = (id: string) => `/shadow-ai/casi/${id}`;

export function NotAvailable({ title }: { title: string }) {
  return (
    <div className="inc-page">
      <h1 className="page-title">{title}</h1>
      <div className="state">
        <div className="state__title">{t('Non disponibile.')}</div>
        <div>
          {tx('Torna a <link>Usi non autorizzati</link>.', { link: (c) => <Link to="/shadow-ai">{c}</Link> })}
        </div>
      </div>
    </div>
  );
}
