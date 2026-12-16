import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, errorMessage, segregationText } from '../../api/client';
import { Modal } from '../../components/Modal';
import { locale, t } from '../../i18n';

export const TITLE = t('Iniziative e valore');

export const euro = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(n)} €`;
export const numText = (n: number | null | undefined) => (n === null || n === undefined ? '—' : new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 }).format(n));
export const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const iniHref = (id: string) => `/iniziative/${encodeURIComponent(id)}`;
/** «Tocca a te perché …» del server → «Perché tocca a te: …» (mai «Tocca a te» senza che cosa fare). */
export const whyText = (s: string) => (/^(Tocca a te perché|Your turn because) /.test(s) ? t('Perché tocca a te: {why}', { why: s.replace(/^(Tocca a te perché|Your turn because) /, '') }) : s);
const DAY = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const dayText = (d: string | null | undefined) => (d && !Number.isNaN(Date.parse(d)) ? DAY.format(new Date(d.length === 10 ? `${d}T12:00:00Z` : d)) : '—');
/** Data «AAAA-MM-GG» fra n mesi (per i valori proposti nei moduli). */
export function monthsFromNow(n: number): string {
  const x = new Date();
  x.setUTCHours(12, 0, 0, 0);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x.toISOString().slice(0, 10);
}

/** Errori del contratto in parole semplici: titolo breve + che cosa vuol dire. */
export function iniErrorText(error: unknown): { head: string; text: string } {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'SEGREGATION_OF_DUTIES':
        return { head: t('Questo passo non tocca a te.'), text: segregationText(error) ?? error.message };
      case 'GATE_NOT_SATISFIED':
        return { head: t('Il caso non è ancora completo.'), text: t('Mancano queste cose:') };
      case 'FROZEN_AFTER_APPROVAL':
        return { head: t('Questo valore è fissato.'), text: error.message };
      case 'INITIATIVE_STATE_CHANGED':
        return { head: t('L’iniziativa è cambiata nel frattempo.'), text: t('La pagina mostra adesso lo stato aggiornato: controlla e, se serve, riprova.') };
      case 'DECISION_CLOSED':
      case 'REVIEW_NOT_OPEN':
        return { head: t('Questa decisione è già stata presa.'), text: t('La pagina mostra adesso lo stato aggiornato.') };
      case 'NO_DECIDER':
        return { head: t('Non c’è nessuno che possa decidere.'), text: `${error.message} ${typeof error.details.need === 'string' ? t('Chiedi all’amministratore degli accessi di nominare una persona: serve {need}.', { need: error.details.need }) : t('Chiedi all’amministratore degli accessi di nominare una persona.')}` };
      case 'TOO_EARLY':
      case 'PERSON_LEVEL_NOT_ALLOWED':
      case 'WORKER_DATA_COLLECTION_MISSING':
      case 'BENEFIT_LIMIT':
      case 'VALIDATION_ERROR':
        return { head: t('Da sistemare:'), text: error.message };
      case 'MODULE_INACTIVE':
        return { head: t('Il presidio non è attivo.'), text: t('Chiedi al CAIO di attivare «Iniziative e valore».') };
    }
  }
  return { head: t('Non è andata.'), text: errorMessage(error) };
}

export function IniError({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = iniErrorText(error);
  const unmet = error instanceof ApiError && Array.isArray(error.details?.unmet) ? (error.details.unmet as { key: string; label: string; detail?: string | null }[]) : [];
  return (
    <div className="notice notice--warn" role="alert">
      <strong>{msg.head}</strong> {msg.text}
      {unmet.length > 0 && (
        <ul className="plain-list small">
          {unmet.map((u) => (
            <li key={u.key}>{u.label}{u.detail ? `: ${u.detail}` : ''}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Finestra con un modulo: un solo pulsante di conferma, «Annulla», errore del server dentro. */
export function FormDialog({ title, description, confirmLabel, pending, error, onSubmit, onClose, children }: {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: () => string | null | void;
  onClose: () => void;
  children: ReactNode;
}) {
  const [local, setLocal] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    const msg = onSubmit();
    setLocal(typeof msg === 'string' ? msg : null);
  }
  return (
    <Modal title={title} description={description} onClose={onClose} busy={pending}>
      <form onSubmit={submit} noValidate className="form-grid">
        {children}
        {local && <p className="field__error" role="alert">{local}</p>}
        <IniError error={error} />
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={pending}>{pending ? t('Un attimo…') : confirmLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Campo di testo (o area di testo) con etichetta e aiuto. */
export function Field({ label, help, value, onChange, area = false, type = 'text', inputMode }: {
  label: string;
  help?: string;
  value: string;
  onChange: (v: string) => void;
  area?: boolean;
  type?: string;
  inputMode?: 'decimal' | 'numeric';
}) {
  const id = useId();
  const hid = useId();
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">{label}</label>
      {help && <span id={hid} className="field__hint">{help}</span>}
      {area ? (
        <textarea id={id} className="textarea" rows={3} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={help ? hid : undefined} />
      ) : (
        <input id={id} className="input" type={type} inputMode={inputMode} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={help ? hid : undefined} />
      )}
    </div>
  );
}

/** Numero scritto all'italiana («1.200,50») o all'inglese: null se non è un numero. */
export function parseNumber(v: string): number | null {
  const s = v.trim().replace(/\s|€/g, '');
  if (!s) return null;
  const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) ? n : null;
}
