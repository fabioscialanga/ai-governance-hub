import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage } from '../../api/client';
import { fetchOnboarding, setExpectedAiSystems, type Onboarding, type OnboardingStep } from '../../api/auth';
import { useMe } from '../../api/hooks';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { useSession } from '../../session/SessionContext';
import { t, tp } from '../../i18n';

/** Chi può fare il passo e dove: un pulsante solo per chi può davvero farlo; agli altri si dice a chi chiedere. */
interface StepHow { to: string; label: string; can: boolean; ask: string }
function howOf(key: string, role: string | null, isAdmin: boolean): StepHow | null {
  if (key === 'mfa') return { to: '/il-mio-accesso', label: t('Attiva il secondo fattore'), can: true, ask: '' };
  if (key === 'caio' || key === 'compliance')
    return { to: '/utenti', label: key === 'caio' ? t('Aggiungi il CAIO') : t('Aggiungi la Compliance'), can: isAdmin, ask: t('lo fa l’amministratore degli accessi') };
  if (key === 'systems') return { to: '/wizard', label: t('Registra il primo impiego'), can: role === 'caio', ask: t('lo fa il CAIO, la Compliance o un responsabile di impiego') };
  if (key === 'dpo') return { to: '/persone', label: t('Designa il DPO'), can: role === 'caio', ask: t('lo fa il CAIO da «Persone e competenze»') };
  return null;
}

/** I passi che contano: i facoltativi (posta, assistente) non entrano nel «prossimo passo» né nell'avvio. */
export const requiredSteps = (o: Onboarding) => o.steps.filter((s) => !s.optional);
/** Il prossimo passo: il primo obbligatorio non fatto, nell'ordine del server. */
export function nextOf(o: Onboarding): OnboardingStep | null {
  return requiredSteps(o).find((s) => !s.done) ?? null;
}
/** L'organizzazione è avviata quando tutti i passi obbligatori del server sono fatti. */
export const isStarted = (o: Onboarding) => requiredSteps(o).length > 0 && requiredSteps(o).every((s) => s.done);

/** Passi facoltativi dell'amministratore (contratto 0.34.0): che cosa dicono e dove si fanno. */
function optionalOf(s: OnboardingStep): { text: string; to: string; label: string } | null {
  if (s.key === 'mail') return { text: s.done ? t('Posta in uscita: configurata') : t('Facoltativo: configura la posta in uscita'), to: '/configurazione/posta', label: s.done ? t('Apri la posta') : t('Configura la posta') };
  if (s.key === 'assistant') return { text: s.done ? t('Assistente del Wizard: acceso') : t('Assistente del Wizard: spento — per accenderlo incolla la chiave in Configurazione'), to: '/configurazione/assistente', label: s.done ? t('Apri la chiave') : t('Incolla la chiave') };
  return null;
}

/**
 * «Primi passi» (contratto 0.31.0, `GET /onboarding`): la lista di controllo dell'avvio per amministratori degli accessi,
 * CAIO e vertice. Dice subito il prossimo passo; i numeri vengono tutti dal server.
 */
export function OnboardingPage() {
  const { userId, isAdmin } = useSession();
  const me = useMe();
  const role = me.data?.role ?? null;
  const q = useQuery({ queryKey: ['onboarding', userId], queryFn: ({ signal }) => fetchOnboarding(signal), enabled: !!userId, retry: false });

  if (q.isPending) return <Loading lines={4} label={t('Sto leggendo i primi passi…')} />;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 403)
      return (
        <StatusHeader
          title={t('Primi passi')}
          status={q.error.message || t('I primi passi li vedono gli amministratori degli accessi, il CAIO e il vertice.')}
          actor={{ who: 'none', label: t('Niente da fare qui per te'), meanwhile: t('le tue cose da fare sono in «Le mie attività».') }}
        />
      );
    return (
      <>
        <StatusHeader
          title={t('Primi passi')}
          status={t('Non riesco a leggere i primi passi.')}
          actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: t('usa il pulsante qui sotto; se il problema resta, avvisa chi gestisce la piattaforma.') }}
        />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  const o = q.data;
  const next = nextOf(o);
  const how = next ? howOf(next.key, role, isAdmin) : null;
  const required = requiredSteps(o);
  const optional = o.steps.filter((s) => s.optional);
  const done = required.filter((s) => s.done).length;
  const actor: Actor = !next
    ? { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('l’organizzazione è avviata: questa pagina resta qui per un controllo quando vuoi.') }
    : how?.can
      ? { who: 'you', does: next.text }
      : { who: 'none', label: t('Il prossimo passo non tocca a te'), meanwhile: `${next.text}: ${how?.ask ?? t('chiedi a chi governa l’organizzazione')}.` };

  return (
    <>
      <StatusHeader
        title={t('Primi passi')}
        status={next ? t('Fatti {done} passi su {n}. Prossimo: {next}.', { done, n: required.length, next: next.text }) : t('Tutti i primi passi sono fatti: l’organizzazione è avviata.')}
        actor={actor}
      >
        {next && how?.can && (
          <p>
            <Link className="btn btn--primary" to={how.to}>{how.label}</Link>
          </p>
        )}
      </StatusHeader>

      <section className="card onboarding" aria-labelledby="onb-steps-h">
        <h2 id="onb-steps-h" className="onboarding__title">{t('Lista di controllo')}</h2>
        <ol className="onboarding__steps">
          {required.map((s) => {
            const h = howOf(s.key, role, isAdmin);
            const isNext = next?.key === s.key;
            return (
              <li key={s.key} className={`onboarding__step${s.done ? ' onboarding__step--done' : ''}${isNext ? ' onboarding__step--next' : ''}`}>
                <span className={`badge${s.done ? '' : isNext ? ' badge--warn' : ''}`}>{s.done ? t('Fatto') : isNext ? t('Prossimo') : t('Da fare')}</span>
                <span className="onboarding__text">{s.text}</span>
                {!s.done && h && (h.can ? <Link className="btn btn--sm" to={h.to}>{h.label}</Link> : <span className="small muted">{h.ask}</span>)}
              </li>
            );
          })}
        </ol>
      </section>

      {optional.length > 0 && (
        <section className="card onboarding" aria-labelledby="onb-opt-h">
          <h2 id="onb-opt-h" className="onboarding__title">{t('Facoltativi: quando vuoi')}</h2>
          <p className="small muted">{t('Non servono per avviare l’organizzazione: l’applicazione funziona anche senza.')}</p>
          <ul className="onboarding__steps">
            {optional.map((s) => {
              const h = optionalOf(s);
              if (!h) return null;
              return (
                <li key={s.key} className={`onboarding__step${s.done ? ' onboarding__step--done' : ''}`}>
                  <span className={`badge${s.done ? '' : ' badge--warn'}`}>{s.done ? t('Fatto') : t('Facoltativo')}</span>
                  <span className="onboarding__text">{h.text}</span>
                  <Link className="btn btn--sm" to={h.to}>{h.label}</Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="card onboarding" aria-labelledby="onb-org-h">
        <h2 id="onb-org-h" className="onboarding__title">{o.tenantName ? t('La tua organizzazione: {name}', { name: o.tenantName }) : t('La tua organizzazione')}</h2>
        <dl className="onboarding__facts">
          <dt>{t('Ruoli di governo')}</dt>
          <dd>{t('CAIO {caio} · vertice {board} · Compliance {compliance} · auditor {auditor} · amministratori degli accessi {admins}', { caio: o.governance.caio, board: o.governance.board, compliance: o.governance.compliance, auditor: o.governance.auditor, admins: o.governance.accessAdmins })}</dd>
          <dt>{t('Secondo fattore')}</dt>
          <dd>
            {o.mfa.me === false ? t('non attivo sul tuo accesso') : o.mfa.me === true ? t('attivo sul tuo accesso') : t('Dato non disponibile con l’accesso dimostrativo')}
            {o.mfa.accessAdminsWithoutMfa > 0 && <> · {tp('un amministratore degli accessi è senza secondo fattore|{count} amministratori degli accessi sono senza secondo fattore', o.mfa.accessAdminsWithoutMfa)}</>}
          </dd>
          <dt>{t('Presidi accesi')}</dt>
          <dd>
            {tp('un presidio|{count} presidi|nessun presidio', o.activeModules.length)}
            {role === 'caio' && <> · <Link to="/presidi">{t('vedi e cambia')}</Link></>}
          </dd>
          <dt>{t('Assistente del Wizard')}</dt>
          <dd>{o.assistant.enabled ? t('acceso: aiuta a compilare le schede') : t('spento: il Wizard lavora in forma guidata')}</dd>
          <dt>{t('Impieghi di AI')}</dt>
          <dd>{t('{total} registrati, {active} in uso', { total: o.systems.total, active: o.systems.active })}</dd>
          <dt>{t('DPO')}</dt>
          <dd>{o.dpo ? o.dpo.name : t('non designato')}</dd>
          <dt>{t('Doppia conferma sugli accessi')}</dt>
          <dd>
            {o.strictAccessGovernance ? t('accesa') : t('spenta (le nomine valgono subito)')}
            {(isAdmin || role === 'board') && <> · <Link to="/utenti#doppia-conferma">{t('apri')}</Link></>}
          </dd>
        </dl>
        <Perimeter o={o} canEdit={role === 'caio' || role === 'board'} />
      </section>
    </>
  );
}

/** Stima dei sistemi di AI attesi (il denominatore del punteggio): la cambia il CAIO o il vertice, con il motivo. */
function Perimeter({ o, canEdit }: { o: Onboarding; canEdit: boolean }) {
  const qc = useQueryClient();
  const ids = { n: useId(), why: useId() };
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(String(o.perimeter.expectedAiSystems || ''));
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const m = useMutation({
    mutationFn: () => setExpectedAiSystems(Number(n), why.trim()),
    onSuccess: (r) => {
      setOpen(false);
      setWhy('');
      setMsg(r.changed ? t('Stima aggiornata: da {from} a {to} impieghi attesi. Il CAIO e il vertice ne sono avvisati.', { from: r.previous, to: r.expectedAiSystems }) : t('La stima era già questa: non è cambiato nulla.'));
      void qc.invalidateQueries({ queryKey: ['onboarding'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    const v = Number(n);
    if (!Number.isInteger(v) || v < 1 || v > 100000) return setErr(t('Scrivi un numero intero fra 1 e 100000.'));
    if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi il motivo (almeno {n} caratteri): resta nel registro.', { n: MIN_RATIONALE }));
    setErr(null);
    m.mutate();
  }
  return (
    <div className="onboarding__perimeter">
      <p>
        <strong>{t('Stima dei sistemi di AI:')}</strong>{' '}
        {o.perimeter.expectedAiSystems ? tp('un impiego atteso|{count} impieghi attesi', o.perimeter.expectedAiSystems) : t('Dato non disponibile')}
        {o.perimeter.note && <> · <span className="muted">{o.perimeter.note}</span></>}
        {canEdit && !open && <> <button type="button" className="btn btn--sm" onClick={() => { setMsg(''); setOpen(true); }}>{t('Cambia la stima')}</button></>}
      </p>
      <p className="small muted">{t('È il numero su cui si calcola il punteggio di governo: chi lo cambia resta nel registro, con il motivo.')}</p>
      {msg && <p className="notice" role="status">{msg}</p>}
      {open && (
        <form className="onboarding__form" onSubmit={submit} noValidate>
          <div className="field">
            <label className="field__label" htmlFor={ids.n}>{t('Impieghi di AI attesi')}</label>
            <input id={ids.n} className="input onboarding__number" type="number" min={1} max={100000} value={n} onChange={(e) => setN(e.target.value)} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor={ids.why}>{t('Perché cambia (obbligatorio, resta nel registro)')}</label>
            <textarea id={ids.why} className="textarea" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
          </div>
          {(err || m.isError) && <p className="notice notice--warn" role="alert">{err ?? errorMessage(m.error)}</p>}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={() => setOpen(false)} disabled={m.isPending}>{t('Annulla')}</button>
            <button type="submit" className="btn btn--primary" disabled={m.isPending}>{m.isPending ? t('Invio…') : t('Salva la stima')}</button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * Riquadro in evidenza (Dashboard) finché l'organizzazione non è avviata, per chi vede i primi passi; poi sparisce e la
 * pagina resta raggiungibile dal menu.
 */
export function OnboardingNudge() {
  const { userId, isAdmin } = useSession();
  const me = useMe();
  const role = me.data?.role ?? null;
  const allowed = isAdmin || role === 'caio' || role === 'board';
  const q = useQuery({ queryKey: ['onboarding', userId], queryFn: ({ signal }) => fetchOnboarding(signal), enabled: !!userId && allowed, retry: false });
  if (!allowed || !q.data || isStarted(q.data)) return null;
  const next = nextOf(q.data);
  return (
    <p className="notice onboarding-nudge" role="note">
      <strong>{t('Primi passi:')}</strong> {t('fatti {done} su {n}. Prossimo: {next}.', { done: requiredSteps(q.data).filter((s) => s.done).length, n: requiredSteps(q.data).length, next: next?.text ?? '' })}{' '}
      <Link to="/primi-passi">{t('Apri i primi passi')}</Link>
    </p>
  );
}
