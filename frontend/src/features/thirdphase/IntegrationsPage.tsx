import { useState } from 'react';
import { Link } from 'react-router';
import {
  useChangeEvents, useConnectionDeliveries, useCreateConnection, useDecideConnection, useIntegrations, useReplaceDestination, useResumeConnection, useRevokeConnection,
  useSubmitConnection, useTestConnection, type Connection, type IntegrationsView,
} from '../../api/integrations';
import { StatusHeader } from '../../components/StatusHeader';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { Field, FormDialog, IniError } from '../initiatives/IniShared';

const TITLE = t('Collegamenti con altri sistemi');
const LEAD = t('Avvisi brevi nella chat aziendale quando c’è una decisione da prendere o una scadenza vicina. Escono solo frasi fisse, senza nomi.');

function EventChoices({ v, value, onChange }: { v: IntegrationsView; value: string[]; onChange: (x: string[]) => void }) {
  return (
    <fieldset className="field">
      <legend className="field__label">{t('Quali avvisi mandare')}</legend>
      <ul className="plain-list col-events">
        {v.eventOptions.map((e) => (
          <li key={e.key}>
            <label className="choice-line">
              <input type="checkbox" checked={value.includes(e.key)} onChange={(ev) => onChange(ev.target.checked ? [...value, e.key] : value.filter((k) => k !== e.key))} /> {e.label}
            </label>
            <span className="small muted col-preview">{t('Arriverà così: «{text}»', { text: e.preview })}</span>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/** «Collega un canale»: dove (tipo e indirizzo segreto) e che cosa (avvisi con l'anteprima). La prova si fa poi dalla riga. */
function CreateDialog({ v, onClose, onDone }: { v: IntegrationsView; onClose: () => void; onDone: (m: string) => void }) {
  const create = useCreateConnection();
  const [provider, setProvider] = useState(v.providers[0]?.provider ?? 'teams');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const hint = v.providers.find((p) => p.provider === provider)?.hostsHint;
  return (
    <FormDialog
      title={t('Collega un canale della chat')}
      description={t('Tre passi: dove mandare gli avvisi, quali avvisi, poi una prova. Dopo la prova chiedi l’approvazione a un’altra persona.')}
      confirmLabel={t('Salva e passa alla prova')}
      pending={create.isPending}
      error={create.error}
      onSubmit={() => {
        if (label.trim().length < 3) return t('Dai un nome al collegamento (almeno 3 caratteri), per esempio «Canale governo AI».');
        if (!/^https:\/\//i.test(url.trim())) return t('L’indirizzo del canale deve iniziare con https://.');
        if (!events.length) return t('Scegli almeno un avviso.');
        create.mutate({ provider, label: label.trim(), destinationUrl: url.trim(), events }, { onSuccess: (c) => { onDone(t('«{name}» è salvato. Ora manda il messaggio di prova dalla sua riga.', { name: c.label || label.trim() })); onClose(); } });
        return null;
      }}
      onClose={onClose}
    >
      <fieldset className="field">
        <legend className="field__label">{t('1. Dove: quale chat')}</legend>
        {v.providers.map((p) => (
          <label key={p.provider} className="choice-line"><input type="radio" name="col-prov" checked={provider === p.provider} onChange={() => setProvider(p.provider)} /> {p.label}</label>
        ))}
      </fieldset>
      <Field label={t('Nome del collegamento')} value={label} onChange={setLabel} help={t('Lo vedete solo voi, per esempio «Canale governo AI».')} />
      <Field label={t('Indirizzo del canale')} value={url} onChange={setUrl} type="password" help={`${v.texts.secretNotice}${hint ? t(' Indirizzi ammessi: {hosts}.', { hosts: hint }) : ''}`} />
      <EventChoices v={v} value={events} onChange={setEvents} />
    </FormDialog>
  );
}

function RationaleDialog({ title, description, confirm, mutation, onClose, onDone }: {
  title: string; description: string; confirm: string;
  mutation: { mutate: (v: { rationale: string }, o: { onSuccess: () => void }) => void; isPending: boolean; error: unknown };
  onClose: () => void; onDone: () => void;
}) {
  const [why, setWhy] = useState('');
  return (
    <FormDialog title={title} description={description} confirmLabel={confirm} pending={mutation.isPending} error={mutation.error} onClose={onClose}
      onSubmit={() => {
        if (why.trim().length < 10) return t('Scrivi il motivo, in almeno 10 caratteri.');
        mutation.mutate({ rationale: why.trim() }, { onSuccess: () => { onDone(); onClose(); } });
        return null;
      }}>
      <Field label={t('Perché')} value={why} onChange={setWhy} area />
    </FormDialog>
  );
}

function DecideDialog({ c, onClose }: { c: Connection; onClose: () => void }) {
  const d = useDecideConnection(c.id);
  const [choice, setChoice] = useState<'approve' | 'reject' | null>(null);
  const [why, setWhy] = useState('');
  return (
    <FormDialog
      title={t('Decidi il collegamento «{name}»', { name: c.label })}
      description={<>{t('Verso {provider}', { provider: c.providerLabel })}{c.destinationHint ? ` (${c.destinationHint})` : ''}. {tp('Usciranno solo un tipo di avviso, senza nomi: {list}.|Usciranno solo {count} tipi di avviso, senza nomi: {list}.', c.events.length, { list: c.events.map((e) => e.label.toLowerCase()).join('; ') })}</>}
      confirmLabel={choice === 'reject' ? t('Non approvare') : t('Approva il collegamento')}
      pending={d.isPending}
      error={d.error}
      onClose={onClose}
      onSubmit={() => {
        if (!choice) return t('Scegli se approvare o no.');
        if (why.trim().length < 10) return t('Scrivi il motivo, in almeno 10 caratteri.');
        d.mutate({ decision: choice, rationale: why.trim() }, { onSuccess: onClose });
        return null;
      }}
    >
      <fieldset className="field">
        <legend className="field__label">{t('La tua decisione')}</legend>
        <label className="choice-line"><input type="radio" name="col-dec" checked={choice === 'approve'} onChange={() => setChoice('approve')} /> {t('Approva il collegamento')}</label>
        <label className="choice-line"><input type="radio" name="col-dec" checked={choice === 'reject'} onChange={() => setChoice('reject')} /> {t('Non approvare')}</label>
      </fieldset>
      <Field label={t('Perché')} value={why} onChange={setWhy} area />
    </FormDialog>
  );
}

function ChangeDialog({ v, c, onClose }: { v: IntegrationsView; c: Connection; onClose: () => void }) {
  const dest = useReplaceDestination(c.id);
  const ev = useChangeEvents(c.id);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(c.events.map((e) => e.key));
  const adds = events.some((k) => !c.events.some((e) => e.key === k));
  return (
    <FormDialog
      title={t('Modifica «{name}»', { name: c.label })}
      description={t('Un indirizzo nuovo o un avviso in più riportano il collegamento «Da provare»: serve una prova e una nuova approvazione. Togliere un avviso no.')}
      confirmLabel={t('Salva')}
      pending={dest.isPending || ev.isPending}
      error={dest.error ?? ev.error}
      onClose={onClose}
      onSubmit={() => {
        if (url.trim() && !/^https:\/\//i.test(url.trim())) return t('L’indirizzo del canale deve iniziare con https://.');
        if (!events.length) return t('Lascia almeno un avviso, oppure scollega.');
        const sameEvents = events.length === c.events.length && !adds;
        if (!url.trim() && sameEvents) return t('Non hai cambiato niente.');
        const afterEvents = () => (sameEvents ? onClose() : ev.mutate({ events, version: url.trim() ? c.version + 1 : c.version }, { onSuccess: onClose }));
        if (url.trim()) dest.mutate({ destinationUrl: url.trim(), version: c.version }, { onSuccess: afterEvents });
        else afterEvents();
        return null;
      }}
    >
      {c.permissions.canChangeDestination && <Field label={t('Nuovo indirizzo del canale (lascia vuoto per non cambiarlo)')} value={url} onChange={setUrl} type="password" help={v.texts.secretNotice} />}
      {c.permissions.canChangeEvents && <EventChoices v={v} value={events} onChange={setEvents} />}
      {adds && <p className="small notice notice--warn">{t('Hai aggiunto un avviso: il collegamento torna «Da provare» e serve una nuova approvazione.')}</p>}
    </FormDialog>
  );
}

function Deliveries({ id }: { id: string }) {
  const q = useConnectionDeliveries(id);
  if (q.isPending) return <Loading label={t('Sto leggendo il registro degli invii…')} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data.length) return <p className="small muted">{t('Ancora nessun invio.')}</p>;
  const fmt = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
  return (
    <ul className="plain-list col-deliveries">
      {q.data.map((d) => (
        <li key={d.id} className="small">
          <strong>{d.at ? fmt.format(new Date(d.at)) : '—'}</strong> · {d.eventLabel} · {d.statusLabel}{d.errorLabel ? ` (${d.errorLabel})` : ''}
          <span className="col-sent">«{d.text}»</span>
        </li>
      ))}
    </ul>
  );
}

function Row({ v, c, onMsg }: { v: IntegrationsView; c: Connection; onMsg: (m: string) => void }) {
  const test = useTestConnection(c.id);
  const submit = useSubmitConnection(c.id);
  const resume = useResumeConnection(c.id);
  const revoke = useRevokeConnection(c.id);
  const [dialog, setDialog] = useState<'decide' | 'change' | 'resume' | 'revoke' | null>(null);
  const p = c.permissions;
  const waiting = c.status === 'awaiting_approval' || c.status === 'draft' || c.status === 'paused';
  return (
    <li className="card col-row" id={`col-${c.id}`}>
      <p className="col-row__sentence"><strong>{c.label}</strong>{c.sentence ? ` — ${c.sentence.replace(new RegExp(`^${c.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · `), '')}` : ` · ${c.providerLabel} · ${c.statusLabel.toLowerCase()}`}</p>
      <p className="small muted">
        {t('Avvisi: {list}', { list: c.events.map((e) => e.label).join('; ') || t('nessuno') })}{c.destinationHint ? t(' · indirizzo {hint}', { hint: c.destinationHint }) : ''}
        {c.pausedReason ? t(' · in pausa perché {reason}', { reason: c.pausedReason }) : ''}
      </p>
      {c.whatHappensNext && <p className={`small${waiting ? ' col-next' : ''}`}>{waiting && <strong>{t('Prossimo passo: ')}</strong>}{c.whatHappensNext}</p>}
      <div className="col-row__actions">
        {p.canDecide && <button type="button" className="btn btn--primary btn--sm" onClick={() => setDialog('decide')}>{t('Decidi il collegamento')}<span className="sr-only">: {c.label}</span></button>}
        {p.canTest && (
          <button type="button" className="btn btn--sm" disabled={test.isPending} onClick={() => test.mutate(undefined, { onSuccess: (r) => onMsg(r.delivered ? t('Messaggio di prova inviato a «{name}». È arrivato nel canale? Se sì, chiedi l’approvazione.', { name: c.label }) : t('La prova non è riuscita: {reason}. Controlla l’indirizzo e riprova.', { reason: r.errorLabel ?? t('il canale non ha ricevuto il messaggio') })) })}>
            {test.isPending ? t('Invio della prova…') : t('Invia una prova')}<span className="sr-only">: {c.label}</span>
          </button>
        )}
        {p.canSubmit && (
          <button type="button" className="btn btn--sm btn--outline-blue" disabled={submit.isPending} onClick={() => submit.mutate({ version: c.version }, { onSuccess: (r) => onMsg(r.whatHappensNext ?? t('Richiesta inviata: decide {name}.', { name: r.deciderName ?? t('un’altra persona') })) })}>
            {t('Chiedi l’approvazione')}<span className="sr-only">: {c.label}</span>
          </button>
        )}
        {(p.canChangeDestination || p.canChangeEvents) && <button type="button" className="btn btn--sm" onClick={() => setDialog('change')}>{t('Modifica')}<span className="sr-only">: {c.label}</span></button>}
        {p.canResume && <button type="button" className="btn btn--sm" onClick={() => setDialog('resume')}>{t('Riprendi')}<span className="sr-only">: {c.label}</span></button>}
        {p.canRevoke && <button type="button" className="btn btn--sm btn--ghost" onClick={() => setDialog('revoke')}>{t('Scollega')}<span className="sr-only">: {c.label}</span></button>}
      </div>
      <IniError error={test.error ?? submit.error} />
      {c.destinationHint !== null && p.canTest !== undefined && (p.canTest || p.canRevoke) && (
        <details className="collapsible">
          <summary>{t('Che cosa è stato inviato')} <span className="inc-details__hint">{t('testo esatto, ultimi 50')}</span></summary>
          <Deliveries id={c.id} />
        </details>
      )}
      {dialog === 'decide' && <DecideDialog c={c} onClose={() => setDialog(null)} />}
      {dialog === 'change' && <ChangeDialog v={v} c={c} onClose={() => setDialog(null)} />}
      {dialog === 'resume' && (
        <RationaleDialog title={t('Riprendi «{name}»', { name: c.label })} description={t('Prima di riprendere la piattaforma manda una prova: se non arriva, il collegamento resta in pausa.')} confirm={t('Riprendi')} mutation={resume} onClose={() => setDialog(null)} onDone={() => onMsg(t('«{name}» è di nuovo attivo.', { name: c.label }))} />
      )}
      {dialog === 'revoke' && (
        <RationaleDialog title={t('Scollega «{name}»', { name: c.label })} description={v.texts.revokeConfirmation} confirm={t('Scollega')} mutation={revoke} onClose={() => setDialog(null)} onDone={() => onMsg(t('«{name}» è scollegato: l’indirizzo è stato cancellato.', { name: c.label }))} />
      )}
    </li>
  );
}

/** «Collegamenti con altri sistemi» (§10.1): una riga per collegamento, un'azione principale, il registro ripiegato. */
export function IntegrationsPage() {
  const q = useIntegrations();
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<Connection | null>(null);
  if (q.isPending) return <div className="inc-page"><StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Sto leggendo i collegamenti…') }} /><Loading label={t('Caricamento dei collegamenti…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={TITLE} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={TITLE} status={LEAD} actor={{ who: 'none', label: t('Non riesco a leggere i collegamenti'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  const v = q.data;
  const na = v.nextAction;
  const target = na?.connectionId ? v.items.find((c) => c.id === na.connectionId) ?? null : null;
  const live = v.items.filter((c) => c.status !== 'revoked');
  const gone = v.items.filter((c) => c.status === 'revoked');
  const action = na?.kind === 'decide' && target ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setDeciding(target)}>{na.label || t('Decidi il collegamento')}</button>
    : na?.kind === 'create' && v.canCreate ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setCreating(true)}>{na.label || t('Collega un canale della chat')}</button>
      : na?.kind === 'check' && target ? <a className="btn btn--primary btn--cta" href={`#col-${target.id}`}>{na.label || t('Controlla il collegamento')}</a>
        : undefined;
  return (
    <div className="inc-page col-page">
      <StatusHeader
        title={TITLE}
        status={v.headline || LEAD}
        actor={
          na?.kind === 'decide' ? { who: 'you', does: t('decidi il collegamento') }
            : na?.kind === 'check' ? { who: 'you', does: t('controlla il collegamento in pausa') }
              : na?.kind === 'create' ? { who: 'you', does: t('collega un canale della chat, se vi serve') }
                : v.actor && /^(Tocca a|Waiting for) /.test(v.actor) && v.actor !== 'Tocca a te' ? { who: 'other', name: v.actor.replace(/^(Tocca a|Waiting for) /, ''), does: t('decidere se approvare il collegamento in attesa'), meanwhile: t('per te niente: qui leggi lo stato dei collegamenti.') }
                  : { who: 'none', label: !v.moduleActive ? t('Nessun avviso parte finché il presidio è spento') : t('Niente da fare per te'), meanwhile: !v.moduleActive ? t('il CAIO può accenderlo da «Presidi attivi».') : t('qui leggi lo stato dei collegamenti.') }
        }
        action={action}
      >
        <p className="small muted">{LEAD}</p>
      </StatusHeader>

      {!v.moduleActive && <p className="notice">{t('Il presidio è spento: i collegamenti restano leggibili e si possono scollegare, ma non parte nessun avviso.')}</p>}
      {v.moduleActive && !v.configured && <p className="notice">{t('L’uscita verso la chat non è configurata su questa installazione: chi la installa deve indicare gli indirizzi ammessi. Fino ad allora non si possono creare né provare collegamenti.')}</p>}
      {msg && <p className="notice" role="status">{msg}</p>}

      <section aria-labelledby="col-list-h">
        <h2 id="col-list-h" className="eyebrow">{t('Collegamenti')}</h2>
        {live.length ? (
          <ul className="plain-list col-list" aria-label={t('Collegamenti')}>
            {live.map((c) => <Row key={c.id} v={v} c={c} onMsg={setMsg} />)}
          </ul>
        ) : (
          <EmptyState title={t('Nessun collegamento con la chat aziendale')}>
            {v.canCreate ? t('Puoi collegare un canale di Teams o di Slack: escono solo frasi fisse, senza nomi, e parte dopo l’approvazione di un’altra persona.') : tx('Un collegamento lo chiede l’amministratore degli accessi e lo approva un’altra persona. Intanto le tue cose da fare sono in <link>Le mie attività</link>.', { link: (ch) => <Link to="/attivita">{ch}</Link> })}
          </EmptyState>
        )}
        {v.canCreate && live.length > 0 && <p className="small"><button type="button" className="btn btn--sm" onClick={() => setCreating(true)}>{t('Collega un altro canale')}</button></p>}
      </section>

      {gone.length > 0 && (
        <details className="collapsible">
          <summary>{t('Scollegati')} <span className="inc-details__hint">{gone.length}</span></summary>
          <ul className="plain-list">{gone.map((c) => <li key={c.id} className="small">{c.label} · {c.providerLabel} · {c.statusLabel}</li>)}</ul>
        </details>
      )}

      <details className="collapsible">
        <summary>{t('Che cosa può uscire')} <span className="inc-details__hint">{t('i {count} avvisi, testo esatto', { count: v.eventOptions.length })}</span></summary>
        <ul className="plain-list">
          {v.eventOptions.map((e) => <li key={e.key} className="small"><strong>{e.label}</strong>: «{e.preview}»</li>)}
        </ul>
        <p className="small muted">{t('Non esce altro: niente nomi di persone, titoli, motivazioni o contenuti. Nessun collegamento riceve dati da fuori.')}</p>
      </details>

      <WhyItMatters why={v.texts.whyItMatters} law={t('Trasferimento di dati verso fornitori di servizi (anche fuori dall’Unione europea) e contenuto minimo dei messaggi')} checkWithLawyer />
      {creating && <CreateDialog v={v} onClose={() => setCreating(false)} onDone={setMsg} />}
      {deciding && <DecideDialog c={deciding} onClose={() => setDeciding(null)} />}
    </div>
  );
}
