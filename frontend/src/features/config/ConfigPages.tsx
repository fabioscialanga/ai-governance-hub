import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, NavLink, Outlet } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import {
  assistantKeyError, fetchAssistantKey, fetchMailSettings, mailFailureText, mailSettingsError, mailTestError, removeAssistantKey, removeMailSettings,
  saveAssistantKey, saveMailSettings, testMailSettings, type AssistantKeyView, type MailField, type MailSecurity, type MailSettingsInput, type MailSettingsView, type MailTestResult,
} from '../../api/adminSettings';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { useSession } from '../../session/SessionContext';
import { locale, t } from '../../i18n';

/** Data e ora in parole, nel fuso dell'Italia. */
function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(locale(), { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

const NO_ACCESS = () => t('Queste impostazioni le vede solo chi amministra l’installazione.');

/** Schede della pagina «Configurazione»: l'assistente del Wizard e la posta in uscita. */
export function ConfigLayout() {
  return (
    <>
      <nav className="config-tabs" aria-label={t('Configurazione')}>
        <span className="config-tabs__title">{t('Configurazione')}</span>
        <NavLink to="/configurazione/assistente" className="config-tabs__link">{t('Assistente del Wizard')}</NavLink>
        <NavLink to="/configurazione/posta" className="config-tabs__link">{t('Posta in uscita')}</NavLink>
      </nav>
      <Outlet />
    </>
  );
}
export const ConfigIndex = () => <Navigate to="/configurazione/assistente" replace />;

/** Le due pagine sono per chi amministra: agli altri il server risponde 403 e si dice con parole semplici. */
function Forbidden({ title }: { title: string }) {
  return <StatusHeader title={title} status={NO_ACCESS()} actor={{ who: 'none', label: t('Niente da fare qui per te'), meanwhile: t('le tue cose da fare sono in «Le mie attività».') }} />;
}

function Panel({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return (
    <section className="card config-card" aria-labelledby={id}>
      <h2 id={id} className="config-card__title">{title}</h2>
      {children}
    </section>
  );
}

/** Domanda di conferma accanto al pulsante, senza finestre: «Togli» è una scelta che si può rimpiangere. */
function ConfirmRemove({ label, question, busy, onYes, onNo }: { label: string; question: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="notice notice--warn config-confirm" role="group" aria-label={label}>
      <p>{question}</p>
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onNo} disabled={busy}>{t('No, lascia com’è')}</button>
        <button type="button" className="btn btn--primary" onClick={onYes} disabled={busy}>{busy ? t('Un momento…') : t('Sì, togli')}</button>
      </div>
    </div>
  );
}

/* ====================================================================== Assistente del Wizard */

const KEY_QUERY = 'assistant-key';

export function AssistantKeyPage() {
  const { userId } = useSession();
  const q = useQuery({ queryKey: [KEY_QUERY, userId], queryFn: ({ signal }) => fetchAssistantKey(signal), enabled: !!userId, retry: false });
  const title = t('Assistente del Wizard: la chiave');
  if (q.isPending) return <Loading lines={4} label={t('Sto leggendo le impostazioni…')} />;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 403) return <Forbidden title={title} />;
    return (
      <>
        <StatusHeader title={title} status={t('Non riesco a leggere le impostazioni.')} actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: t('usa il pulsante qui sotto; se il problema resta, avvisa chi gestisce la piattaforma.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  return <AssistantKey view={q.data} title={title} />;
}

function statusOf(v: AssistantKeyView): string {
  if (v.source === 'organization') return t('Assistente acceso — usa la chiave di questa organizzazione.');
  if (v.source === 'server') return t('Assistente acceso — usa la chiave del server.');
  return t('Assistente spento: il Wizard lavora in forma guidata.');
}

function AssistantKey({ view, title }: { view: AssistantKeyView; title: string }) {
  const qc = useQueryClient();
  const { userId } = useSession();
  const ids = { key: useId(), hint: useId(), err: useId() };
  // La chiave sta SOLO qui, in questo stato locale: mai in cache, nello stato globale, in localStorage o nell'indirizzo.
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ text: string; warn?: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const can = view.permissions.canManage;
  const hasOwn = view.organizationKey;
  const blocked = !view.canStore;

  const actor: Actor = view.organizationKeyUnreadable
    ? { who: 'you', does: t('incolla di nuovo la chiave: quella salvata non si può più usare') }
    : view.source === 'none'
      ? { who: 'none', label: t('Facoltativo: nessuna fretta'), meanwhile: t('il Wizard funziona anche in forma guidata; per accendere l’assistente incolla qui una chiave.') }
      : { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('puoi sostituire o togliere la chiave quando vuoi.') };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const value = secret;
    setSecret('');
    if (!value.trim()) {
      setError(t('Incolla prima la chiave.'));
      return;
    }
    setBusy('save');
    setError('');
    setDone(null);
    try {
      const r = await saveAssistantKey(value.trim());
      const { warning, ...rest } = r;
      qc.setQueryData([KEY_QUERY, userId], rest);
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
      setDone({
        text: t('Chiave salvata. Per sicurezza non si può rileggere: puoi solo sostituirla o toglierla.'),
        warn: warning === 'unusual_prefix' ? t('La chiave non inizia come le chiavi di questo fornitore («sk-ant-»): è salvata, ma controlla di aver copiato quella giusta.') : undefined,
      });
    } catch (err) {
      setError(assistantKeyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('remove');
    setError('');
    setDone(null);
    try {
      const r = await removeAssistantKey();
      qc.setQueryData([KEY_QUERY, userId], r);
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
      setDone({ text: r.removed ? t('Chiave tolta.') : t('Non c’era una chiave di questa organizzazione: non è cambiato nulla.') });
      setAsking(false);
    } catch (err) {
      setError(assistantKeyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <StatusHeader title={title} status={statusOf(view)} actor={actor} tone={view.source === 'none' ? 'default' : 'done'} />

      <Panel id="cfg-key-about" title={t('Che cosa comporta')}>
        <ul className="config-list">
          <li>{t('È facoltativo. Senza assistente il Wizard funziona lo stesso, in forma guidata, con le schede da compilare.')}</li>
          <li>{t('L’assistente è a pagamento presso il fornitore del modello (Claude, di Anthropic), e i racconti scritti nel Wizard vengono inviati al fornitore per essere letti.')}</li>
          <li>{t('La chiave si ottiene dall’area per sviluppatori del fornitore: ci si registra, si crea una chiave e la si copia qui. Conviene crearne una solo per questa organizzazione.')}</li>
        </ul>
      </Panel>

      <Panel id="cfg-key-form" title={hasOwn ? t('Sostituisci o togli la chiave') : t('Incolla la chiave')}>
        {view.organizationKeyUnreadable && <p className="notice notice--warn" role="status">{t('La chiave salvata non si può più usare: incollala di nuovo.')}</p>}
        {blocked && <p className="notice notice--warn" role="status">{t('Manca la chiave di cifratura sul server: chiedi a chi l’ha installato (guida di installazione, sezione 7).')}</p>}
        {hasOwn && !view.organizationKeyUnreadable && (
          <p className="small muted">
            {t('Una chiave di questa organizzazione è salvata e non si può rileggere.')}
            {view.updatedAt && <> {view.updatedBy ? t('Ultimo cambio: {name}, {when}.', { name: view.updatedBy.name, when: when(view.updatedAt) }) : t('Ultimo cambio: {when}.', { when: when(view.updatedAt) })}</>}
          </p>
        )}
        {view.serverKey && view.source !== 'server' && <p className="small muted">{t('Il server ha anche una sua chiave: si usa quella se togli la chiave dell’organizzazione.')}</p>}
        {done && (
          <div role="status">
            <p className="notice">{done.text}</p>
            {done.warn && <p className="notice notice--warn">{done.warn}</p>}
          </div>
        )}
        {can ? (
          <form onSubmit={(e) => void save(e)} noValidate autoComplete="off">
            <div className="field">
              <label className="field__label" htmlFor={ids.key}>{t('Chiave dell’assistente')}</label>
              <span id={ids.hint} className="field__hint">{t('Incollala qui: non verrà mai mostrata. Dopo il salvataggio il campo si svuota.')}</span>
              <input
                id={ids.key}
                className="input"
                type="password"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                disabled={blocked || busy !== null}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${ids.hint} ${ids.err}` : ids.hint}
              />
              {error && <span id={ids.err} className="field__error" role="alert">{error}</span>}
            </div>
            <div className="dialog__actions">
              {hasOwn && view.permissions.canRemove && !asking && (
                <button type="button" className="btn" onClick={() => { setAsking(true); setDone(null); }} disabled={busy !== null}>{t('Togli la chiave')}</button>
              )}
              <button type="submit" className="btn btn--primary" disabled={blocked || busy !== null || !secret.trim()}>
                {busy === 'save' ? t('Salvo…') : hasOwn ? t('Sostituisci la chiave') : t('Salva la chiave')}
              </button>
            </div>
            {asking && (
              <ConfirmRemove
                label={t('Togli la chiave')}
                question={view.serverKey ? t('Togliendo la chiave dell’organizzazione l’assistente userà quella del server. Vuoi toglierla?') : t('Togliendo la chiave l’assistente si spegne e il Wizard torna alla forma guidata. Vuoi toglierla?')}
                busy={busy === 'remove'}
                onYes={() => void remove()}
                onNo={() => setAsking(false)}
              />
            )}
          </form>
        ) : (
          <p className="small muted">{t('Puoi guardare, ma non cambiare: la chiave la cambia chi amministra l’installazione.')}</p>
        )}
      </Panel>
    </>
  );
}

/* ====================================================================== Posta in uscita */

const MAIL_QUERY = 'mail-settings';

export function MailSettingsPage() {
  const { userId } = useSession();
  // i messaggi di esito stanno qui: la scheda si ricrea a ogni salvataggio e li perderebbe
  const [flash, setFlash] = useState('');
  const q = useQuery({ queryKey: [MAIL_QUERY, userId], queryFn: ({ signal }) => fetchMailSettings(signal), enabled: !!userId, retry: false });
  const title = t('Posta in uscita');
  if (q.isPending) return <Loading lines={4} label={t('Sto leggendo le impostazioni…')} />;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 403) return <Forbidden title={title} />;
    return (
      <>
        <StatusHeader title={title} status={t('Non riesco a leggere le impostazioni.')} actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: t('usa il pulsante qui sotto; se il problema resta, avvisa chi gestisce la piattaforma.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  // la scheda si ricrea a ogni salvataggio: il campo della password riparte vuoto
  return <MailSettings key={`${q.data.updatedAt ?? 'nuova'}-${q.data.source}`} view={q.data} title={title} flash={flash} setFlash={setFlash} />;
}

function mailStatus(v: MailSettingsView): string {
  if (v.source === 'organization') return t('Posta in uscita accesa — usa la posta di questa organizzazione.');
  if (v.source === 'server') return t('Posta in uscita accesa — usa la posta del server.');
  return t('Posta in uscita spenta: l’applicazione non manda e-mail.');
}

type FieldErrors = Partial<Record<MailField, string>>;

function MailSettings({ view, title, flash, setFlash }: { view: MailSettingsView; title: string; flash: string; setFlash: (m: string) => void }) {
  const qc = useQueryClient();
  const { userId, account } = useSession();
  const own = view.source === 'organization';
  const [host, setHost] = useState(view.host ?? '');
  const [port, setPort] = useState(String(view.port ?? (view.allowedPorts.includes(587) ? 587 : view.allowedPorts[0] ?? 587)));
  const [security, setSecurity] = useState<MailSecurity>(view.security ?? 'starttls');
  const [noAuth, setNoAuth] = useState(own && !view.username && !view.passwordSet);
  const [username, setUsername] = useState(view.username ?? '');
  // La password sta SOLO in questo stato locale (mai in cache, nello stato globale, in localStorage o nell'indirizzo).
  const [password, setPassword] = useState('');
  const [from, setFrom] = useState(view.from ?? '');
  const [replyTo, setReplyTo] = useState(view.replyTo ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState<'save' | 'remove' | 'test' | null>(null);
  const [asking, setAsking] = useState(false);
  const [test, setTest] = useState<{ result?: MailTestResult; error?: string } | null>(null);
  const can = view.permissions.canManage;
  const blocked = !view.canStore;
  const ids = { host: useId(), port: useId(), sec: useId(), user: useId(), pw: useId(), from: useId(), reply: useId() };

  const actor: Actor = !own
    ? { who: 'none', label: t('Facoltativo: nessuna fretta'), meanwhile: view.source === 'server' ? t('le e-mail partono già dalla posta del server; qui puoi usare quella della tua organizzazione.') : t('l’applicazione funziona anche senza e-mail; per mandare avvisi e riepiloghi compila il modulo qui sotto.') }
    : view.passwordUnreadable
      ? { who: 'you', does: t('scrivi di nuovo la password della posta: quella salvata non si può più usare') }
      : { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('puoi fare una prova, cambiare le impostazioni o toglierle quando vuoi.') };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const errs: FieldErrors = {};
    if (!host.trim()) errs.host = t('Scrivi il nome del server di posta (per esempio smtp.tuaazienda.it), non un indirizzo fatto di numeri.');
    if (!from.trim()) errs.from = t('Scrivi un indirizzo e-mail semplice, per esempio governance@tuaazienda.it (senza nome e senza «<>»).');
    if (!noAuth && password && !username.trim()) errs.username = t('Con una password serve anche il nome utente.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const input: MailSettingsInput = { host: host.trim(), port: Number(port), security, from: from.trim() };
    if (noAuth) input.password = null;
    else {
      if (username.trim()) input.username = username.trim();
      if (password) input.password = password;
    }
    if (replyTo.trim()) input.replyTo = replyTo.trim();
    setPassword('');
    setBusy('save');
    setFlash('');
    try {
      const r = await saveMailSettings(input);
      qc.setQueryData([MAIL_QUERY, userId], r);
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
      setFlash(t('Impostazioni salvate. Per sicurezza la password non si può rileggere: puoi solo sostituirla. Ora puoi fare una prova.'));
      setTest(null);
    } catch (err) {
      const m = mailSettingsError(err);
      setErrors({ [m.field]: m.text });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('remove');
    setErrors({});
    try {
      const r = await removeMailSettings();
      qc.setQueryData([MAIL_QUERY, userId], r);
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
      setFlash(r.removed ? t('Posta dell’organizzazione tolta.') : t('Non c’erano impostazioni di questa organizzazione: non è cambiato nulla.'));
      setAsking(false);
    } catch (err) {
      setErrors({ form: mailSettingsError(err).text });
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    setBusy('test');
    setTest(null);
    try {
      const r = await testMailSettings();
      qc.setQueryData([MAIL_QUERY, userId], r.settings);
      setTest({ result: r });
    } catch (err) {
      setTest({ error: mailTestError(err) });
    } finally {
      setBusy(null);
    }
  }

  const err = (f: MailField) => errors[f];
  const field = (f: MailField, id: string) => (err(f) ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-h ${id}-e` } : { 'aria-describedby': `${id}-h` });
  const unreadable = view.passwordUnreadable;
  // Cambiando server, porta o nome utente il server vuole di nuovo la password (non la manda mai a un server diverso).
  const routeChanged = own && (host.trim().toLowerCase() !== (view.host ?? '') || Number(port) !== view.port || username.trim() !== (view.username ?? ''));
  // La prova usa le impostazioni SALVATE: con modifiche non salvate si proverebbe la versione vecchia senza accorgersene.
  const dirty = own && (routeChanged || security !== view.security || from.trim().toLowerCase() !== (view.from ?? '') || replyTo.trim().toLowerCase() !== (view.replyTo ?? '') || password !== '');
  const pwHint = noAuth
    ? t('Non serve: hai detto che il server non chiede la password.')
    : unreadable
      ? t('La password salvata non si può più usare: scrivila di nuovo.')
      : view.passwordSet && routeChanged
        ? t('Hai cambiato server, porta o nome utente: scrivi di nuovo la password.')
        : view.passwordSet && own
        ? t('Password salvata — lascia vuoto per non cambiarla.')
        : t('Scrivila qui: non verrà mai mostrata. Dopo il salvataggio il campo si svuota.');
  const myEmail = account?.user.email ?? null;

  return (
    <>
      <StatusHeader title={title} status={mailStatus(view)} actor={actor} tone={view.source === 'none' ? 'default' : 'done'} />

      <Panel id="cfg-mail-about" title={t('Che cosa parte da questa posta')}>
        <ul className="config-list">
          <li>{t('Avvisi, riepiloghi e la conferma di «password dimenticata» partono dalla posta dell’organizzazione, se la compili; altrimenti da quella del server, se c’è.')}</li>
          <li>
            {view.accessLinksByEmail
              ? view.accessLinksSource === 'organization'
                ? t('Inviti e reimpostazioni della password partono per e-mail dalla posta dell’organizzazione.')
                : t('Inviti e reimpostazioni della password partono per e-mail dalla posta del server.')
              : view.source === 'none'
                ? t('Senza posta, inviti e reimpostazioni della password si consegnano a mano.')
                : t('Con la doppia conferma accesa, la posta dell’organizzazione non porta i collegamenti: inviti e reimpostazioni della password si consegnano a mano.')}
          </li>
          <li>{t('È facoltativo: senza posta l’applicazione funziona lo stesso, e gli avvisi si leggono dentro la piattaforma.')}</li>
        </ul>
      </Panel>

      <Panel id="cfg-mail-form" title={own ? t('Le impostazioni della posta') : t('Compila le impostazioni della posta')}>
        {blocked && <p className="notice notice--warn" role="status">{t('Manca la chiave di cifratura sul server: chiedi a chi l’ha installato (guida di installazione, sezione 7).')}</p>}
        {flash && <p className="notice" role="status">{flash}</p>}
        {own && view.updatedAt && (
          <p className="small muted">{view.updatedBy ? t('Ultimo cambio: {name}, {when}.', { name: view.updatedBy.name, when: when(view.updatedAt) }) : t('Ultimo cambio: {when}.', { when: when(view.updatedAt) })}</p>
        )}
        {err('form') && <p className="notice notice--warn" role="alert">{err('form')}</p>}
        {can ? (
          <form className="config-form" onSubmit={(e) => void save(e)} noValidate autoComplete="off">
            <div className="field">
              <label className="field__label" htmlFor={ids.host}>{t('Server di posta')}</label>
              <span id={`${ids.host}-h`} className="field__hint">{t('Il nome che ti ha dato chi gestisce la posta, per esempio smtp.tuaazienda.it.')}</span>
              <input id={ids.host} className="input" type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} value={host} onChange={(e) => setHost(e.target.value)} disabled={blocked} {...field('host', ids.host)} />
              {err('host') && <span id={`${ids.host}-e`} className="field__error" role="alert">{err('host')}</span>}
            </div>
            <div className="config-form__row">
              <div className="field">
                <label className="field__label" htmlFor={ids.port}>{t('Porta')}</label>
                <span id={`${ids.port}-h`} className="field__hint">{t('Di solito 587 (o 465 con TLS).')}</span>
                <select id={ids.port} className="select" value={port} onChange={(e) => setPort(e.target.value)} disabled={blocked} {...field('port', ids.port)}>
                  {view.allowedPorts.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
                {err('port') && <span id={`${ids.port}-e`} className="field__error" role="alert">{err('port')}</span>}
              </div>
              <div className="field">
                <label className="field__label" htmlFor={ids.sec}>{t('Protezione del collegamento')}</label>
                <span id={`${ids.sec}-h`} className="field__hint">{t('Il collegamento è sempre protetto: la scelta dipende dalla porta.')}</span>
                <select id={ids.sec} className="select" value={security} onChange={(e) => setSecurity(e.target.value as MailSecurity)} disabled={blocked} {...field('security', ids.sec)}>
                  <option value="starttls">{t('STARTTLS (di solito porta 587)')}</option>
                  <option value="tls">{t('TLS (di solito porta 465)')}</option>
                </select>
                {err('security') && <span id={`${ids.sec}-e`} className="field__error" role="alert">{err('security')}</span>}
              </div>
            </div>
            <label className="choice-line">
              <input type="checkbox" checked={noAuth} onChange={(e) => { setNoAuth(e.target.checked); if (e.target.checked) { setUsername(''); setPassword(''); } }} disabled={blocked} />{' '}
              {t('Il server non chiede nome utente e password')}
            </label>
            <div className="config-form__row">
              <div className="field">
                <label className="field__label" htmlFor={ids.user}>{t('Nome utente')}</label>
                <span id={`${ids.user}-h`} className="field__hint">{t('Spesso è un indirizzo e-mail. Lascia vuoto se non serve.')}</span>
                <input id={ids.user} className="input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} disabled={blocked || noAuth} {...field('username', ids.user)} />
                {err('username') && <span id={`${ids.user}-e`} className="field__error" role="alert">{err('username')}</span>}
              </div>
              <div className="field">
                <label className="field__label" htmlFor={ids.pw}>{t('Password')}</label>
                <span id={`${ids.pw}-h`} className="field__hint">{pwHint}</span>
                <input id={ids.pw} className="input" type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" value={password} onChange={(e) => setPassword(e.target.value)} disabled={blocked || noAuth} {...field('password', ids.pw)} />
                {err('password') && <span id={`${ids.pw}-e`} className="field__error" role="alert">{err('password')}</span>}
              </div>
            </div>
            <div className="config-form__row">
              <div className="field">
                <label className="field__label" htmlFor={ids.from}>{t('Indirizzo da cui partono le e-mail')}</label>
                <span id={`${ids.from}-h`} className="field__hint">{t('Per esempio governance@tuaazienda.it: solo l’indirizzo, senza nome.')}</span>
                <input id={ids.from} className="input" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={from} onChange={(e) => setFrom(e.target.value)} disabled={blocked} {...field('from', ids.from)} />
                {err('from') && <span id={`${ids.from}-e`} className="field__error" role="alert">{err('from')}</span>}
              </div>
              <div className="field">
                <label className="field__label" htmlFor={ids.reply}>{t('Indirizzo per le risposte (facoltativo)')}</label>
                <span id={`${ids.reply}-h`} className="field__hint">{t('Dove arrivano le risposte, se diverso dal precedente.')}</span>
                <input id={ids.reply} className="input" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={replyTo} onChange={(e) => setReplyTo(e.target.value)} disabled={blocked} {...field('replyTo', ids.reply)} />
                {err('replyTo') && <span id={`${ids.reply}-e`} className="field__error" role="alert">{err('replyTo')}</span>}
              </div>
            </div>
            <div className="dialog__actions">
              {own && view.permissions.canRemove && !asking && (
                <button type="button" className="btn" onClick={() => { setAsking(true); setFlash(''); }} disabled={busy !== null}>{t('Togli la posta dell’organizzazione')}</button>
              )}
              <button type="submit" className="btn btn--primary" disabled={blocked || busy !== null}>{busy === 'save' ? t('Salvo…') : own ? t('Salva le modifiche') : t('Salva la posta')}</button>
            </div>
            {asking && (
              <ConfirmRemove
                label={t('Togli la posta dell’organizzazione')}
                question={view.serverMail ? t('Togliendo queste impostazioni le e-mail partiranno dalla posta del server. Vuoi toglierle?') : t('Togliendo queste impostazioni l’applicazione non manderà più e-mail (quelle già in coda aspettano). Vuoi toglierle?')}
                busy={busy === 'remove'}
                onYes={() => void remove()}
                onNo={() => setAsking(false)}
              />
            )}
          </form>
        ) : (
          <p className="small muted">{t('Puoi guardare, ma non cambiare: la posta la cambia chi amministra l’installazione.')}</p>
        )}
      </Panel>

      <Panel id="cfg-mail-test" title={t('Prova la posta')}>
        <p>{myEmail ? t('La prova arriva solo al tuo indirizzo: {email}.', { email: myEmail }) : t('La prova arriva solo al tuo indirizzo di accesso, mai a un altro.')} {t('Si usano le impostazioni salvate.')}</p>
        <p>
          <button type="button" className="btn" onClick={() => void runTest()} disabled={busy !== null || !own || dirty || !view.permissions.canTest}>{busy === 'test' ? t('Mando la prova…') : t('Manda una prova')}</button>
        </p>
        {!own && <p className="small muted">{t('Per fare una prova salva prima le impostazioni della tua organizzazione.')}</p>}
        {dirty && <p className="notice notice--warn">{t('Hai modifiche non salvate: premi prima «Salva le modifiche», poi fai la prova.')}</p>}
        <div role="status" aria-live="polite">
          {test?.error && <p className="notice notice--warn">{test.error}</p>}
          {test?.result && (test.result.ok
            ? <p className="notice">{t('Prova riuscita: ho mandato un messaggio a {email}. Controlla la casella (anche la posta indesiderata).', { email: test.result.sentTo })}</p>
            : <p className="notice notice--warn">{t('Prova non riuscita: {why}.', { why: mailFailureText(test.result.error?.code ?? null) })}</p>)}
        </div>
        {view.lastTest && !test?.result && (
          <p className="small muted">
            {view.lastTest.ok
              ? t('Ultima prova: riuscita il {when}.', { when: when(view.lastTest.at) })
              : t('Ultima prova: non riuscita il {when} — {why}.', { when: when(view.lastTest.at), why: mailFailureText(view.lastTest.error) })}
          </p>
        )}
      </Panel>
    </>
  );
}
