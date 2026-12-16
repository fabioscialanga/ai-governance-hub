import { useId, useState, type FormEvent } from 'react';
import { StatusHeader } from '../../components/StatusHeader';
import { Link, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe } from '../../api/hooks';
import { DATA_OPTIONS, OUTPUT_OPTIONS, USERS_OPTIONS, useOrgUnits, useReportStatus, useSendReport, type ReportInput, type ReportResult } from '../../api/shadow';
import { Choice } from '../oversight/OversightShared';
import { mediumDate } from '../../lib/format';
import { MultiChoice, NoNamesNotice, ServerError } from './ShadowShared';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

const KINDS = [
  { value: 'use', label: t('Si usa uno strumento AI non autorizzato') },
  { value: 'need', label: t('Mi servirebbe uno strumento che non c’è') },
] as const;

function Done({ r, onAgain }: { r: ReportResult; onAgain: () => void }) {
  return (
    <section className="card sh-done" role="status" aria-labelledby="sh-done-h">
      <h2 id="sh-done-h" className="card__title">{t('Grazie, è arrivata.')}</h2>
      <p className="sh-tight">{r.message}</p>
      <p className="sh-code" aria-label={t('Codice per seguire la segnalazione')}>{r.followUpCode}</p>
      <p className="small sh-tight">{tx('<b>Copialo adesso:</b> non lo mostriamo più. Per vedere a che punto è, scrivilo qui sotto in «Hai già un codice?».', { b: (c) => <strong>{c}</strong> })}</p>
      {r.weakAnonymity && <p className="notice notice--warn small">{t('La vostra organizzazione ha poche persone sulla piattaforma: l’anonimato è più debole del solito.')}</p>}
      <p className="sh-tight">
        <Link className="btn btn--primary" to="/strumenti">{t('Vedi gli strumenti che puoi usare')}</Link>{' '}
        <button type="button" className="link-btn" onClick={onAgain}>{t('Fai un’altra segnalazione')}</button>
      </p>
    </section>
  );
}

function StatusLookup() {
  const id = useId();
  const [code, setCode] = useState('');
  const lookup = useReportStatus();
  const notFound = lookup.error instanceof ApiError && lookup.error.status === 404;
  return (
    <details className="collapsible">
      <summary>{t('Hai già un codice? Vedi a che punto è')}</summary>
      <form className="sh-lookup" onSubmit={(e) => { e.preventDefault(); if (code.trim()) lookup.mutate(code); }}>
        <div className="field">
          <label className="field__label" htmlFor={id}>{t('Codice della segnalazione')}</label>
          <input id={id} className="input" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <button type="submit" className="btn btn--sm" disabled={lookup.isPending}>{t('Vedi l’esito')}</button>
      </form>
      {lookup.data && (
        <p className="sh-tight" role="status">
          <strong>{lookup.data.statusLabel}</strong>{lookup.data.receivedOn ? ` ${t('(ricevuta il {date})', { date: mediumDate(lookup.data.receivedOn) })}` : ''}: {lookup.data.outcomeText}
        </p>
      )}
      {notFound && <p className="field__error" role="alert">{t('Nessuna segnalazione con questo codice: controlla di averlo copiato tutto.')}</p>}
      {lookup.error && !notFound && <ServerError error={lookup.error} />}
    </details>
  );
}

/** «Segnala un uso» (§8.2): pochi campi, anonimo di default, tono non punitivo. Raggiungibile da tutti. */
export function ReportUsePage() {
  const [params] = useSearchParams();
  const me = useMe();
  const units = useOrgUnits();
  const send = useSendReport();
  const [kind, setKind] = useState<'use' | 'need'>(params.get('tipo') === 'bisogno' ? 'need' : 'use');
  const [toolName, setToolName] = useState('');
  const [orgUnitId, setOrgUnitId] = useState('');
  const [entered, setEntered] = useState<string[]>([]);
  const [outputs, setOutputs] = useState<string[]>([]);
  const [usersBand, setUsersBand] = useState<string | null>(null);
  const [needHint, setNeedHint] = useState('');
  const [anonymous, setAnonymous] = useState(true);
  const [fromExpenses, setFromExpenses] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<ReportResult | null>(null);
  const ids = { tool: useId(), unit: useId(), hint: useId() };
  const procurement = me.data?.role === 'procurement';

  function reset() {
    setDone(null);
    setToolName('');
    setEntered([]);
    setOutputs([]);
    setUsersBand(null);
    setNeedHint('');
    send.reset();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const err: Record<string, string> = {};
    if (kind === 'use' && toolName.trim().length < 2) err.toolName = t('Scrivi come si chiama lo strumento, anche in modo approssimativo.');
    if (!orgUnitId) err.orgUnitId = t('Scegli l’ufficio.');
    if (kind === 'use' && !entered.length) err.whatWasEntered = t('Scegli almeno una risposta (anche «Non so»).');
    if (kind === 'use' && !outputs.length) err.outputsUsedFor = t('Scegli almeno una risposta (anche «Non so»).');
    if (kind === 'use' && !usersBand) err.usersEstimateBand = t('Scegli una risposta (anche «Non so»).');
    if (kind === 'need' && needHint.trim().length < 10) err.needHint = t('Racconta in almeno 10 caratteri che cosa ti serve.');
    setErrors(err);
    if (Object.keys(err).length) return;
    const body: ReportInput = kind === 'use'
      ? { kind, anonymous, toolName: toolName.trim(), orgUnitId, whatWasEntered: entered, outputsUsedFor: outputs, usersEstimateBand: usersBand!, ...(needHint.trim() ? { needHint: needHint.trim() } : {}), ...(procurement && !anonymous && fromExpenses ? { fromExpenses: true as const } : {}) }
      : { kind, anonymous, orgUnitId, needHint: needHint.trim(), ...(toolName.trim() ? { toolName: toolName.trim() } : {}) };
    send.mutate(body, {
      onSuccess: setDone,
      onError: (x) => {
        if (x instanceof ApiError && x.code === 'PERSONAL_IDENTIFIER_NOT_ALLOWED') {
          const f = String(x.details.field ?? 'needHint');
          setErrors({ [f]: t('Hai scritto un indirizzo e-mail, un numero o il nome di una persona: toglilo, qui non servono.') });
        }
      },
    });
  }

  const idError = send.error instanceof ApiError && send.error.code === 'PERSONAL_IDENTIFIER_NOT_ALLOWED';
  return (
    <div className="inc-page sh-page sh-report">
      <StatusHeader
        title={kind === 'use' ? t('Segnala un uso') : t('Racconta che cosa ti serve')}
        status={
          done
            ? t('La segnalazione è arrivata. Conserva il codice qui sotto: è l’unico modo per seguirla.')
            : t('Usi uno strumento AI che non è tra quelli autorizzati, o lo vedi usare? Raccontacelo. Ci serve per capire di che cosa avete bisogno, non per sanzionare.')
        }
        actor={
          done
            ? { who: 'you', does: t('copiare il codice per seguire la segnalazione') }
            : { who: 'you', does: t('rispondere alle domande qui sotto e inviare: bastano due minuti') }
        }
      />
      <NoNamesNotice />

      {done ? (
        <Done r={done} onAgain={reset} />
      ) : (
        <form className="card sh-form" onSubmit={submit} noValidate>
          <Choice legend={t('Che cosa vuoi raccontarci?')} name="sh-kind" options={KINDS} value={kind} onChange={(v) => setKind(v)} />

          <div className="field">
            <label className="field__label" htmlFor={ids.tool}>{kind === 'use' ? t('Quale strumento?') : t('Hai in mente uno strumento? (facoltativo)')}</label>
            <input id={ids.tool} className="input" value={toolName} maxLength={120} onChange={(e) => setToolName(e.target.value)} aria-invalid={!!errors.toolName} placeholder={t('es. un assistente di scrittura online')} />
            <span className="field__hint">{t('Basta il nome con cui lo conosci. Niente indirizzi né nomi di persone.')}</span>
            {errors.toolName && <span className="field__error" role="alert">{errors.toolName}</span>}
          </div>

          <div className="field">
            <label className="field__label" htmlFor={ids.unit}>{t('In quale ufficio?')}</label>
            <select id={ids.unit} className="select" value={orgUnitId} onChange={(e) => setOrgUnitId(e.target.value)} aria-invalid={!!errors.orgUnitId}>
              <option value="">{t('Scegli…')}</option>
              {(units.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            {errors.orgUnitId && <span className="field__error" role="alert">{errors.orgUnitId}</span>}
          </div>

          {kind === 'use' && (
            <>
              <MultiChoice legend={t('Che cosa ci si inserisce?')} name="sh-entered" options={DATA_OPTIONS} value={entered} onChange={setEntered} error={errors.whatWasEntered} />
              <MultiChoice legend={t('Che cosa si fa con le risposte?')} name="sh-outputs" options={OUTPUT_OPTIONS} value={outputs} onChange={setOutputs} error={errors.outputsUsedFor} />
              <Choice legend={t('Quante persone lo usano, più o meno?')} name="sh-users" options={USERS_OPTIONS} value={usersBand} onChange={setUsersBand} error={errors.usersEstimateBand} />
            </>
          )}

          <div className="field">
            <label className="field__label" htmlFor={ids.hint}>{kind === 'use' ? t('A che cosa serve? (facoltativo)') : t('Che cosa ti serve?')}</label>
            <textarea id={ids.hint} className="textarea" rows={3} maxLength={500} value={needHint} onChange={(e) => setNeedHint(e.target.value)} aria-invalid={!!errors.needHint} />
            <span className="field__hint">{kind === 'use' ? t('Per esempio: rispondere più in fretta alle e-mail. Ci aiuta a trovare un’alternativa.') : t('Per esempio: tradurre le offerte senza aspettare l’agenzia.')} {t('Al massimo 500 caratteri.')}</span>
            {errors.needHint && <span className="field__error" role="alert">{errors.needHint}</span>}
          </div>

          <label className="sh-check">
            <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
            <span>
              <strong>{t('Non collegare il mio nome alla segnalazione')}</strong>
              <span className="small muted"> — {t('Non salviamo chi sei né l’ora esatta: solo il giorno. Ricevi un codice per seguire l’esito.')}</span>
            </span>
          </label>
          {procurement && !anonymous && kind === 'use' && (
            <label className="sh-check">
              <input type="checkbox" checked={fromExpenses} onChange={(e) => setFromExpenses(e.target.checked)} />
              <span>{t('L’ho trovato nelle note spese')}</span>
            </label>
          )}
          {!anonymous && <p className="small muted sh-tight">{t('Con il nome: chi gestisce il caso non lo vede comunque; serve solo a ritrovare le tue segnalazioni.')}</p>}

          {send.error && !idError && <ServerError error={send.error} />}
          <button type="submit" className="btn btn--primary btn--cta" disabled={send.isPending}>{send.isPending ? t('Invio…') : t('Invia la segnalazione')}</button>
        </form>
      )}

      <StatusLookup />
      <p className="small">{tx('Prima di cercare altro, guarda gli <link>strumenti che puoi già usare</link>.', { link: (c) => <Link to="/strumenti">{c}</Link> })}</p>
      <p className="small muted">{t('Questo canale non è un canale di whistleblowing: per illeciti usa i canali previsti dall’organizzazione (da verificare con un legale).')}</p>
    </div>
  );
}
