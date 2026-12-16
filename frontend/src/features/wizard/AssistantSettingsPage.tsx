import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, errorMessage } from '../../api/client';
import { useMe } from '../../api/hooks';
import { useAssistantSettings, usePatchAssistantSettings } from '../../api/wizard';
import { NextStepBox } from '../../components/NextStepBox';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { locale, t, tp } from '../../i18n';

type CapKey = 'usdSession' | 'callsSession' | 'usdDay' | 'callsDay' | 'usdPerson' | 'callsPerson';
const CAPS: { key: CapKey; field: 'maxUsdSession' | 'maxCallsSession' | 'maxUsdDay' | 'maxCallsDay' | 'maxUsdPersonDay' | 'maxCallsPersonDay'; label: string; unit: string; perPerson?: boolean }[] = [
  { key: 'usdSession', field: 'maxUsdSession', label: t('Spesa massima per una sessione'), unit: 'dollari' },
  { key: 'callsSession', field: 'maxCallsSession', label: t('Letture massime per una sessione'), unit: 'letture' },
  { key: 'usdDay', field: 'maxUsdDay', label: t('Spesa massima al giorno per l’organizzazione'), unit: 'dollari' },
  { key: 'callsDay', field: 'maxCallsDay', label: t('Letture massime al giorno per l’organizzazione'), unit: 'letture' },
  // 0.8.2: quota di ciascuna persona, al massimo il giornaliero dell'organizzazione
  { key: 'usdPerson', field: 'maxUsdPersonDay', label: t('Spesa massima al giorno per ciascuna persona'), unit: 'dollari', perPerson: true },
  { key: 'callsPerson', field: 'maxCallsPersonDay', label: t('Letture massime al giorno per ciascuna persona'), unit: 'letture', perPerson: true },
];

const FIELD_LABEL: Record<string, string> = Object.fromEntries(CAPS.map((c) => [c.field, c.label.toLowerCase()]));
// l'unità è un codice interno («dollari», «letture»): a schermo i dollari hanno il simbolo, le letture la parola tradotta
const fmt = (n: number, unit: string) => (unit === 'dollari' ? `${n.toLocaleString(locale(), { minimumFractionDigits: 0, maximumFractionDigits: 2 })} $` : tp('{count} letture|{count} letture', n));

function settingsError(err: unknown): string {
  // 0.8.1: i valori del server sono massimi; oltre → 400 con details.max
  if (err instanceof ApiError && err.status === 400 && typeof err.details.max === 'number') {
    const f = String(err.details.field ?? '');
    if (/Person/.test(f)) return t('Per la {label} il massimo è {max}, cioè il tetto giornaliero dell’organizzazione.', { label: FIELD_LABEL[f] ?? t('quota di ciascuna persona'), max: err.details.max });
    return t('Per la {label} il massimo è {max}, fissato dal gestore della piattaforma: si può solo abbassare.', { label: FIELD_LABEL[f] ?? t('voce indicata'), max: err.details.max });
  }
  if (err instanceof ApiError && err.code === 'WIZARD_ASSISTANT_NOT_INSTALLED') return t('L’assistente non è ancora installato sul server: si usa il percorso guidato. Va completato un aggiornamento del server.');
  if (err instanceof ApiError && err.status === 403) return t('Le impostazioni dell’assistente le vedono il CAIO e Compliance; le cambia solo il CAIO.');
  return errorMessage(err);
}

/** Per il CAIO: accendere o spegnere l'assistente del Wizard e fissarne i tetti di spesa. Compliance le vede in sola lettura. */
export function AssistantSettingsPage() {
  const me = useMe();
  const q = useAssistantSettings();
  const patch = usePatchAssistantSettings();
  const isCaio = me.data?.role === 'caio';
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [announce, setAnnounce] = useState('');
  const [fieldErr, setFieldErr] = useState<string | null>(null);
  const base = useId();

  if (q.isPending) return <Loading lines={4} />;
  if (q.isError)
    return (
      <>
        <StatusHeader
          crumbs={<><Link to="/wizard">{t('Wizard')}</Link> / <span aria-current="page">{t('Assistente')}</span></>}
          title={t('L’assistente del Wizard')}
          status={settingsError(q.error)}
          actor={{ who: 'none', label: t('Niente da fare per te qui') }}
        />
        <ErrorState error={q.error} title={settingsError(q.error)} onRetry={() => void q.refetch()} />
      </>
    );
  const st = q.data;
  const on = st.enabled && st.serverAvailable;
  const maxOf = (c: (typeof CAPS)[number]) => (c.perPerson ? (c.unit === 'dollari' ? st.caps.usdDay : st.caps.callsDay) : st.defaults[c.key] ?? 0);
  const caps = CAPS.filter((c) => !c.perPerson || typeof st.caps[c.key] === 'number');
  const capped = on && (st.usageToday.calls >= st.caps.callsDay || st.usageToday.usd >= st.caps.usdDay);
  const usd = (n: number) => n.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function toggle() {
    patch.mutate({ enabled: !st.enabled }, { onSuccess: (r) => setAnnounce(r.enabled ? t('Assistente acceso: le nuove letture lo useranno.') : t('Assistente spento: si prosegue con le domande guidate.')) });
  }
  function saveCaps(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, number | null> = {};
    for (const c of caps) {
      if (!(c.field in draft)) continue;
      const v = draft[c.field].trim().replace(',', '.');
      if (v === '') { body[c.field] = null; continue; }
      const n = Number(v);
      const max = maxOf(c);
      if (!Number.isFinite(n) || n < 0) return setFieldErr(t('{label}: scrivi un numero (zero o più).', { label: c.label }));
      if (n > max) return setFieldErr(c.perPerson ? t('{label}: al massimo {max}, cioè il tetto giornaliero dell’organizzazione.', { label: c.label, max: fmt(max, c.unit) }) : t('{label}: al massimo {max}, fissato dal gestore della piattaforma. Si può solo abbassare.', { label: c.label, max: fmt(max, c.unit) }));
      body[c.field] = n;
    }
    setFieldErr(null);
    patch.mutate(body, { onSuccess: () => { setDraft({}); setAnnounce(t('Tetti salvati.')); } });
  }

  return (
    <div className="inc-page">
      <StatusHeader
        crumbs={<><Link to="/wizard">{t('Wizard')}</Link> / <span aria-current="page">{t('Assistente')}</span></>}
        title={t('L’assistente del Wizard')}
        status={t('Legge il racconto e propone le risposte con la frase da cui le ha prese. Non decide: conferma chi compila, e l’esito lo conferma Compliance.')}
        actor={
          isCaio
            ? { who: 'none', label: t('Niente di obbligatorio'), meanwhileLabel: t('Se vuoi:'), meanwhile: t('accendi o spegni l’assistente e abbassa i tetti di spesa, qui sotto.') }
            : { who: 'none', label: t('Niente da fare per te: lo gestisce il CAIO') }
        }
      />

      <NextStepBox
        eyebrow={t('Stato')}
        heading={capped ? t('Acceso, ma il tetto di oggi è raggiunto: fino a domani domande guidate') : on ? t('Acceso: legge i racconti e propone le risposte') : !st.serverAvailable ? t('Non disponibile: si usano le domande guidate') : t('Spento: si usano le domande guidate')}
        sentence={
          on
            ? tp('Oggi {count} lettura su {max} ammesse, spesa {spent} $ su {cap} $. Superato un tetto, le sessioni proseguono con le domande guidate.|Oggi {count} letture su {max} ammesse, spesa {spent} $ su {cap} $. Superato un tetto, le sessioni proseguono con le domande guidate.', st.usageToday.calls, { max: st.caps.callsDay, spent: usd(st.usageToday.usd), cap: usd(st.caps.usdDay) })
            : !st.serverAvailable
              ? t('Il server non può usare l’assistente in questo momento. Le sessioni funzionano lo stesso con le domande guidate.')
              : t('Le sessioni funzionano con le domande guidate. Accendendolo, l’assistente leggerà i racconti nuovi.')
        }
        detail={isCaio ? null : t('Niente da fare per te: qui vedi lo stato e i limiti. Accendere, spegnere e cambiare i tetti spetta al CAIO.')}
        tone={on && !capped ? 'calm' : 'waiting'}
        action={
          isCaio && st.serverAvailable ? (
            <button type="button" className={`btn ${st.enabled ? '' : 'btn--primary '}btn--cta`} onClick={toggle} disabled={patch.isPending}>
              {st.enabled ? t('Spegni l’assistente') : t('Accendi l’assistente')}
            </button>
          ) : null
        }
      />
      <div role="status" aria-live="polite" className="inc-announce">{announce}</div>
      {patch.isError && <p className="notice notice--warn" role="alert">{settingsError(patch.error)}</p>}

      <form className="card" onSubmit={saveCaps} noValidate aria-labelledby={`${base}-h`}>
        <h2 id={`${base}-h`} className="card__title">{t('Tetti di spesa')}</h2>
        <p className="small muted">{t('I valori del server sono i massimi, fissati dal gestore della piattaforma: qui si possono solo abbassare, o tornare al valore del server lasciando vuoto. Prima di ogni lettura il server prenota il costo più alto possibile e non legge se supererebbe il tetto.')}</p>
        <div className="form-row">
          {caps.map((c) => (
            <div key={c.key} className="field">
              <label htmlFor={`${base}-${c.key}`} className="field__label">{c.label}</label>
              <input
                id={`${base}-${c.key}`}
                className="input"
                type="number"
                min={0}
                max={maxOf(c)}
                step={c.unit === 'dollari' ? '0.5' : '1'}
                disabled={!isCaio}
                value={draft[c.field] ?? String(st.caps[c.key] ?? '')}
                onChange={(e) => setDraft((d) => ({ ...d, [c.field]: e.target.value }))}
              />
              <span className="field__hint">
                {c.perPerson
                  ? t('Così una sola persona non lascia i colleghi senza assistente. Al massimo {max}, il tetto giornaliero dell’organizzazione; vuoto = valore predefinito{def}.', { max: fmt(maxOf(c), c.unit), def: typeof st.defaults[c.key] === 'number' ? ` (${fmt(st.defaults[c.key]!, c.unit)})` : '' })
                  : t('Al massimo {max}, fissato dal gestore della piattaforma.', { max: fmt(maxOf(c), c.unit) })}
              </span>
            </div>
          ))}
        </div>
        {fieldErr && <p className="field__error" role="alert">{fieldErr}</p>}
        {isCaio && (
          <div className="dialog__actions" style={{ justifyContent: 'flex-start' }}>
            <button type="submit" className="btn btn--primary" disabled={patch.isPending || Object.keys(draft).length === 0}>{t('Salva i tetti')}</button>
            {st.custom && (
              <button type="button" className="btn" disabled={patch.isPending} onClick={() => patch.mutate({ maxUsdSession: null, maxCallsSession: null, maxUsdDay: null, maxCallsDay: null, ...(caps.some((c) => c.perPerson) ? { maxUsdPersonDay: null, maxCallsPersonDay: null } : {}) }, { onSuccess: () => { setDraft({}); setAnnounce(t('Tornati i valori del server.')); } })}>
                {t('Torna ai valori del server')}
              </button>
            )}
          </div>
        )}
      </form>
      <details className="collapsible">
        <summary>{t('Che cosa vede e che cosa non fa l’assistente')}</summary>
        <ul className="plain-list">
          <li>{t('Legge solo il titolo, il racconto e i messaggi scritti nel Wizard.')}</li>
          <li>{t('Prima dell’invio oscura, in ogni testo: email (anche scritte come «nome chiocciola dominio punto it» o con [at]), telefoni, IBAN, codici fiscali, tessera sanitaria, numeri di carte e altri codici lunghi. Non riconosce i nomi di persona, gli indirizzi e i dati sulla salute scritti a parole: l’oscuramento riduce il rischio, non lo elimina. Per questo il Wizard chiede di non scrivere dati di persone precise.')}</li>
          <li>{t('Non spunta risposte: le evidenzia con la citazione, e chi compila sceglie. Non propone mai risposte che tolgono obblighi o verifiche.')}</li>
          <li>{t('Non scrive con parole sue a chi compila: i messaggi li compone il server con ciò che ha letto e citato. Se prova a dare giudizi o a suggerire come rispondere, lo vede solo Compliance.')}</li>
          <li>{t('Non calcola l’esito: lo calcolano regole fisse dalle risposte, e lo conferma Compliance.')}</li>
          <li>{t('Ogni lettura e ogni cambio di queste impostazioni sono registrati (modello, costo, esito) senza testi.')}{st.model ? ` ${t('Modello: {model}{fallback}.', { model: st.model, fallback: st.fallbackModel ? t(', di riserva {model}', { model: st.fallbackModel }) : '' })}` : ''}</li>
        </ul>
      </details>
    </div>
  );
}
