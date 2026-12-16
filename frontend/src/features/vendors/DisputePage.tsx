import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Announce } from '../../components/Announce';
import { PageError } from '../../components/PageError';
import { lapsedText, MEANWHILE } from '../../lib/pendingReduction';
import { contractArticle } from '../../lib/plainLaw';
import { Link, useParams } from 'react-router';
import { useMe } from '../../api/hooks';
import { usePeople } from '../../api/incidents';
import {
  currentStepKey,
  fetchDisputeLetter,
  penaltyProvided,
  useDispute,
  useDisputePenalty,
  useDisputeReply,
  useExtendPlan,
  useOpenPlan,
  useSaveDispute,
  useSendDispute,
  useUploadVendorDocument,
  useVendorDocuments,
  downloadVendorDocument,
  type DisputeDetail,
} from '../../api/vendors';
import { Modal } from '../../components/Modal';
import { NextStepHeader } from '../../components/NextStepHeader';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import { clock } from '../../lib/countdown';
import { longDate, mediumDate } from '../../lib/format';
import { toLocalInput } from '../incidents/ReportDialog';
import { AMOUNT_LIMIT, DISPUTE_STATUS_TEXT, periodText, PLAN_STATUS_TEXT, PROVENANCE_TEXT, REQUEST_OPTIONS, valueText, vendorError } from './vendorText';
import { formatNumber, t, tc } from '../../i18n';

type Sec = 'reply' | 'penalty' | 'plan';
/**
 * Stato della penale. Il server tiene `penaltyDecision: 'waived'` anche mentre la rinuncia aspetta il CAIO o dopo
 * che l'ha respinta: conta `penaltyWaiverStatus`.
 */
function penaltyHint(d: DisputeDetail): string {
  if (d.penaltyWaiverStatus === 'pending') return t('rinuncia in attesa: la penale si può ancora applicare');
  if (d.penaltyWaiverStatus === 'lapsed') return t('rinuncia decaduta: da decidere');
  if (d.penaltyDecision === 'waived') return d.penaltyWaiverStatus === 'rejected' ? t('rinuncia respinta: da decidere') : t('rinuncia approvata');
  if (d.penaltyDecision === 'applied') return 'applicata';
  if (d.penaltyDecision === 'not_provided') return t('non prevista');
  return t('da decidere');
}

/** «1.250,50» o «1250.5» → 1250.5 */
const parseEuro = (s: string) => Number(s.includes(',') ? s.trim().replace(/\./g, '').replace(',', '.') : s.trim());
const CHANNELS = [
  { value: 'PEC', label: t('PEC') },
  { value: 'E-mail', label: t('E-mail') },
  { value: 'Raccomandata', label: t('Raccomandata') },
  { value: 'Portale del fornitore', label: t('Portale del fornitore') }, // i18n-ok: valore per il server
];

/** Conto alla rovescia in alto (§7.5): «Restano 13 giorni per contestare». */
function Countdown({ d }: { d: DisputeDetail }) {
  if (d.sentAt) {
    return (
      <p className={`ven-countdown${d.sentLate ? ' is-late' : ' is-done'}`}>
        {d.sentChannel
          ? t('Inviata il {date} alle {time} via {channel}.', { date: mediumDate(d.sentAt), time: clock(d.sentAt), channel: CHANNELS.find((c) => c.value === d.sentChannel)?.label ?? d.sentChannel })
          : t('Inviata il {date} alle {time}.', { date: mediumDate(d.sentAt), time: clock(d.sentAt) })}
        {d.sentLate ? t(' Oltre il termine contrattuale: il diritto potrebbe essere perso, il passo resta segnato come incompleto.') : t(' Nei termini.')}
      </p>
    );
  }
  if (!d.countdownLabel) return null;
  const urgent = d.daysLeft !== null && d.daysLeft <= 2;
  return (
    <p className={`ven-countdown${d.daysLeft !== null && d.daysLeft < 0 ? ' is-late' : urgent ? ' is-urgent' : ''}`} role="status">
      <span aria-hidden="true">⏱ </span>
      <strong>{d.countdownLabel}</strong>
      {d.contestDeadline ? ` · termine ${longDate(d.contestDeadline)}` : ''}
    </p>
  );
}

function Element({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) {
  return (
    <div className={`ven-element${done ? ' is-done' : ''}`}>
      <div className="ven-element__head">
        <span className="ven-element__n" aria-hidden="true">{n}</span>
        <span className="ven-element__title">{title}</span>
        <span className="small muted">{done ? 'compilato' : t('da compilare')}</span>
      </div>
      {children}
    </div>
  );
}

/** I cinque elementi: fatto, prove e clausola arrivano già compilati; si scrivono effetto e richieste. */
function DisputeForm({ d, onLetter, onSend, notify }: { d: DisputeDetail; onLetter: (text: string, disclaimer: string | null) => void; onSend: () => void; notify: (m: string) => void }) {
  const save = useSaveDispute(d.id);
  const upload = useUploadVendorDocument(d.vendorId);
  const perm = d.permissions;
  // 0.9.2: prove già caricate per questo fornitore (si sceglie invece di ricaricarle)
  const library = useVendorDocuments(d.vendorId, {}, perm.canEdit);
  const ids = { fact: useId(), clause: useId(), effect: useId(), due: useId(), penalty: useId(), file: useId(), title: useId(), pick: useId() };
  const [fact, setFact] = useState(d.fact);
  const [docs, setDocs] = useState(d.evidenceDocuments);
  const [chosen, setChosen] = useState<string[]>(d.evidenceDocuments.map((x) => x.id));
  const [clauseRef, setClauseRef] = useState(d.clauseRef);
  const [effect, setEffect] = useState(d.effect);
  const [requests, setRequests] = useState<string[]>(d.requests);
  const [due, setDue] = useState(d.requestDueDate ?? '');
  const [penalty, setPenalty] = useState(d.penaltyAmount !== null ? String(d.penaltyAmount) : '');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadingLetter, setLoadingLetter] = useState(false);

  function validate() {
    const e: Record<string, string> = {};
    if (fact.trim().length < 10) e.fact = t('Descrivi il fatto: data, durata, che cosa (almeno 10 caratteri).');
    if (chosen.length === 0) e.docs = t('Scegli almeno una prova.');
    else if (!docs.some((x) => chosen.includes(x.id) && (x.provenance === 'own' || x.provenance === 'mixed'))) e.docs = t('Serve almeno una prova nostra o mista: il solo rendiconto del fornitore non basta.');
    if (!clauseRef.trim()) e.clause = t('Indica la clausola del contratto.');
    if (effect.trim().length < 5) e.effect = t('Scrivi l’effetto per noi, con un numero se possibile (es. «4 ore e 20 minuti di servizio fermo, 1.200 richieste perse»).');
    if (requests.length === 0) e.requests = t('Scegli almeno una richiesta.');
    if (!due) e.due = t('Indica entro quando chiedi una risposta.');
    else if (due < new Date().toISOString().slice(0, 10)) e.due = t('La data non può essere passata.');
    const amount = penalty.trim() ? parseEuro(penalty) : null;
    if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > AMOUNT_LIMIT)) e.penalty = t('Scrivi l’importo in euro, tra 0 e 100.000.000.000 (es. 1.250,50).');
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function persist(): Promise<boolean> {
    if (!validate()) return false;
    try {
      await save.mutateAsync({ fact: fact.trim(), evidenceDocumentIds: chosen, clauseRef: clauseRef.trim(), effect: effect.trim(), requests, requestDueDate: due, penaltyAmount: penalty.trim() && requests.includes('penalty') ? parseEuro(penalty) : undefined });
      return true;
    } catch {
      return false;
    }
  }

  async function copyText() {
    if (!(await persist())) return;
    setLoadingLetter(true);
    try {
      const l = await fetchDisputeLetter(d.id);
      onLetter(l.text, l.disclaimer);
    } catch (err) {
      setErrors({ letter: vendorError(err) });
    } finally {
      setLoadingLetter(false);
    }
  }

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const err = (k: string) => (errors[k] ? <span className="field__error" role="alert">{errors[k]}</span> : null);

  return (
    <form className="ven-elements" onSubmit={(e: FormEvent) => { e.preventDefault(); void persist().then((ok) => ok && notify(t('Bozza salvata.'))); }} noValidate aria-label={t('I cinque elementi della contestazione')}>
      <Element n={1} title={tc('fatto accertato', 'Fatto')} done={fact.trim().length >= 10}>
        <label htmlFor={ids.fact} className="sr-only">{tc('fatto accertato', 'Fatto')}</label>
        <textarea id={ids.fact} className="textarea" value={fact} onChange={(e) => setFact(e.target.value)} />
        <span className="field__hint">{t('Già compilato dalla misura: correggilo solo se serve.')}</span>
        {err('fact')}
      </Element>
      <Element n={2} title={t('Prove')} done={chosen.length > 0}>
        <fieldset className="choice">
          <legend className="sr-only">{t('Prove')}</legend>
          <div className="choice__col">
            {[...docs, ...(library.data ?? []).filter((x) => !docs.some((y) => y.id === x.id) && chosen.includes(x.id))].map((x) => (
              <label key={x.id} className={`choice__pill choice__pill--wide${chosen.includes(x.id) ? ' is-on' : ''}`}>
                <input type="checkbox" checked={chosen.includes(x.id)} onChange={() => setChosen((c) => toggle(c, x.id))} />
                <span>
                  {x.title}
                  <span className="choice__example">fonte {PROVENANCE_TEXT[x.provenance ?? ''] ?? x.provenance ?? t('non indicata')}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {docs.length === 0 && chosen.length === 0 && <p className="small" style={{ margin: '4px 0' }}>Nessuna prova ancora collegata: scegline una già caricata o carica una nostra prova (rapporto della sonda, registro, schermate).</p>}
        {(() => {
          const others = (library.data ?? []).filter((x) => !docs.some((y) => y.id === x.id) && !chosen.includes(x.id));
          if (others.length === 0) return null;
          return (
            <div className="field">
              <label htmlFor={ids.pick} className="field__label">{t('Scegli tra i documenti già caricati per questo fornitore')}</label>
              <select
                id={ids.pick}
                className="select"
                value=""
                onChange={(e) => {
                  const x = others.find((o) => o.id === e.target.value);
                  if (!x) return;
                  setDocs((c) => [...c, { id: x.id, title: x.title, provenance: x.provenance, kind: x.kind }]);
                  setChosen((c) => [...c, x.id]);
                }}
              >
                <option value="">{t('— scegli un documento —')}</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>{o.title} (fonte {PROVENANCE_TEXT[o.provenance ?? ''] ?? o.provenance ?? t('non indicata')})</option>
                ))}
              </select>
            </div>
          );
        })()}
        {perm.canUploadDocuments && (
        <details className="hint-more" open={(docs.length === 0 && (library.data ?? []).length === 0) || undefined}>
          <summary>{t('Aggiungi una nostra prova')}</summary>
          <div className="field">
            <label htmlFor={ids.file} className="field__label">File (rapporto della nostra sonda, registro, schermate)</label>
            <input id={ids.file} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <button
              type="button"
              className="btn btn--sm"
              disabled={!file || upload.isPending}
              onClick={() =>
                file &&
                upload.mutate({ file, title: file.name, kind: 'own_measurement', provenance: 'own', purpose: 'dispute' }, {
                  onSuccess: (r) => {
                    setDocs((x) => [...x, { id: r.documentId, title: r.title, provenance: r.provenance ?? 'own', kind: 'own_measurement' }]);
                    setChosen((c) => [...c, r.documentId]);
                    setFile(null);
                  },
                })
              }
            >
              {upload.isPending ? t('Caricamento…') : t('Carica come prova nostra')}
            </button>
            {upload.isError && <span className="field__error" role="alert">{vendorError(upload.error)}</span>}
          </div>
        </details>
        )}
        {err('docs')}
      </Element>
      <Element n={3} title={t('Clausola')} done={!!clauseRef.trim()}>
        <label htmlFor={ids.clause} className="sr-only">{t('Clausola')}</label>
        <input id={ids.clause} className="input" value={clauseRef} onChange={(e) => setClauseRef(e.target.value)} />
        {err('clause')}
      </Element>
      <Element n={4} title={t('Effetto per noi')} done={effect.trim().length >= 5}>
        <label htmlFor={ids.effect} className="field__label">{t('Che effetto ha avuto?')}</label>
        <textarea id={ids.effect} data-first-todo className="textarea" value={effect} onChange={(e) => setEffect(e.target.value)} placeholder={t('Es. 4 ore e 20 minuti di servizio non disponibile, 1.200 richieste di SmartHub Assist senza risposta')} />
        {err('effect')}
      </Element>
      <Element n={5} title={t('Che cosa chiediamo')} done={requests.length > 0 && !!due}>
        <fieldset className="choice">
          <legend className="field__label">{t('Richieste')}</legend>
          <div className="choice__col">
            {REQUEST_OPTIONS.map((o) => (
              <label key={o.value} className={`choice__pill choice__pill--wide${requests.includes(o.value) ? ' is-on' : ''}`}>
                <input type="checkbox" checked={requests.includes(o.value)} onChange={() => setRequests((r) => toggle(r, o.value))} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
        {err('requests')}
        <div className="ven-two">
          <div className="field">
            <label htmlFor={ids.due} className="field__label">{t('Risposta entro il')}</label>
            <input id={ids.due} className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={due} onChange={(e) => setDue(e.target.value)} />
            {err('due')}
          </div>
          {requests.includes('penalty') && (
            <div className="field">
              <label htmlFor={ids.penalty} className="field__label">Importo della penale (€, facoltativo)</label>
              <input id={ids.penalty} className="input" inputMode="decimal" value={penalty} onChange={(e) => setPenalty(e.target.value)} aria-invalid={errors.penalty ? 'true' : 'false'} />
              {err('penalty')}
            </div>
          )}
        </div>
      </Element>
      {(save.isError || errors.letter) && <p className="notice notice--warn" role="alert">{errors.letter ?? vendorError(save.error)}</p>}
      <div className="ven-elements__actions">
        {perm.canReadLetter && (
          <button type="button" className="btn btn--primary btn--cta" onClick={() => void copyText()} disabled={save.isPending || loadingLetter}>
            {loadingLetter ? t('Preparo il testo…') : t('Copia il testo da inviare')}
          </button>
        )}
        {perm.canSend && <button type="button" className="btn" onClick={() => void persist().then((ok) => ok && onSend())} disabled={save.isPending}>{t('Registra l’invio')}</button>}
        <button type="submit" className="btn btn--sm" disabled={save.isPending}>{t('Salva la bozza')}</button>
      </div>
    </form>
  );
}

function LetterDialog({ text, disclaimer, onClose, onSend }: { text: string; disclaimer: string | null; onClose: () => void; onSend: (() => void) | null }) {
  const [copied, setCopied] = useState<string | null>(null);
  const id = useId();
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(t('Testo copiato: incollalo nella PEC o nell’e-mail al fornitore.'));
    } catch {
      setCopied(t('Non riesco a copiare da qui: seleziona il testo qui sopra e copialo a mano.'));
    }
  }
  return (
    <Modal title={t('Testo della contestazione')} description={disclaimer ?? t('Modello della piattaforma, non un testo legale: rileggilo prima di inviarlo.')} onClose={onClose}>
      <label htmlFor={id} className="sr-only">{t('Testo da inviare')}</label>
      <textarea id={id} className="textarea ven-letter" readOnly value={text} onFocus={(e) => e.currentTarget.select()} />
      {copied && <p className="small" role="status">{copied}</p>}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button>
        <button type="button" className="btn" onClick={() => void copy()}>{t('Copia negli appunti')}</button>
        {onSend && <button type="button" className="btn btn--primary" onClick={onSend}>{t('L’ho inviata: registra l’invio')}</button>}
      </div>
    </Modal>
  );
}

function SendDialog({ d, onClose, notify }: { d: DisputeDetail; onClose: () => void; notify: (m: string) => void }) {
  const send = useSendDispute(d.id);
  const ids = { at: useId(), ch: useId() };
  const [at, setAt] = useState(() => toLocalInput(new Date()));
  const [channel, setChannel] = useState('PEC');
  return (
    <Modal title={t('Registra l’invio')} description={t('Quando e come l’hai mandata al fornitore. Prima controlliamo che ci siano i cinque elementi e una nostra prova.')} onClose={onClose} busy={send.isPending}>
      <form
        className="report-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(
            { sentAt: new Date(at).toISOString(), sentChannel: channel },
            {
              onSuccess: (r) => {
                notify(r.sentLate ? t('Invio registrato, ma oltre il termine: il passo resta segnato come incompleto.') : t('Invio registrato nei termini. Ora si aspetta la risposta del fornitore.'));
                onClose();
              },
            },
          );
        }}
      >
        <div className="field">
          <label htmlFor={ids.at} className="field__label">{t('Quando l’hai inviata?')}</label>
          <input id={ids.at} className="input" type="datetime-local" value={at} max={toLocalInput(new Date())} onChange={(e) => setAt(e.target.value)} />
          {d.contestDeadline && <span className="field__hint">{t('Termine: {date}.', { date: longDate(d.contestDeadline) })}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.ch} className="field__label">{t('Come?')}</label>
          <select id={ids.ch} className="select" value={channel} onChange={(e) => setChannel(e.target.value)}>
            {CHANNELS.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
        </div>
        {send.isError && <p className="notice notice--warn" role="alert">{vendorError(send.error)}</p>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={send.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={send.isPending}>{send.isPending ? t('Registrazione…') : t('Registra l’invio')}</button>
        </div>
      </form>
    </Modal>
  );
}

function ReadOnlyElements({ d }: { d: DisputeDetail }) {
  const [downloadError, setDownloadError] = useState('');
  return (
    <>
    {downloadError && <p className="notice notice--warn" role="alert">{downloadError}</p>}
    <dl className="ven-readonly">
      <div><dt>{tc('fatto accertato', 'Fatto')}</dt><dd>{d.fact || '—'}</dd></div>
      <div>
        <dt>{t('Prove')}</dt>
        <dd>
          {d.evidenceDocuments.length
            ? d.evidenceDocuments.map((x, i) => (
                <span key={x.id}>
                  {i > 0 ? '; ' : ''}
                  {d.permissions.canDownloadFiles ? (
                    <button type="button" className="link-btn" onClick={() => void downloadVendorDocument(x.id, x.title).catch((err) => setDownloadError(vendorError(err)))}>{x.title}</button>
                  ) : (
                    x.title
                  )}{' '}
                  (fonte {PROVENANCE_TEXT[x.provenance ?? ''] ?? x.provenance ?? '—'})
                </span>
              ))
            : '—'}
        </dd>
      </div>
      <div><dt>{t('Clausola')}</dt><dd>{d.clauseRef ? contractArticle(d.clauseRef) : '—'}</dd></div>
      <div><dt>{t('Effetto')}</dt><dd>{d.effect || t('da scrivere')}</dd></div>
      <div><dt>{t('Richieste')}</dt><dd>{d.requests.length ? d.requests.map((r) => REQUEST_OPTIONS.find((o) => o.value === r)?.label ?? r).join('; ') : t('da scegliere')}{d.requestDueDate ? t(', entro il {date}', { date: longDate(d.requestDueDate) }) : ''}</dd></div>
    </dl>
    </>
  );
}

function ReplyForm({ d, notify }: { d: DisputeDetail; notify: (m: string) => void }) {
  const reply = useDisputeReply(d.id);
  const ids = { at: useId(), s: useId() };
  const [at, setAt] = useState(() => toLocalInput(new Date()));
  const [summary, setSummary] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="inc-section"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (summary.trim().length < 5) return setErr(t('Riassumi la risposta del fornitore in una frase.'));
        setErr(null);
        reply.mutate({ receivedAt: new Date(at).toISOString(), summary: summary.trim() }, { onSuccess: () => notify(t('Risposta del fornitore registrata. Ora si decidono penale e piano di rientro.')) });
      }}
    >
      <div className="field">
        <label htmlFor={ids.at} className="field__label">{t('Quando è arrivata?')}</label>
        <input id={ids.at} className="input" type="datetime-local" value={at} max={toLocalInput(new Date())} onChange={(e) => setAt(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={ids.s} className="field__label">{t('Che cosa risponde il fornitore?')}</label>
        <textarea id={ids.s} className="textarea" value={summary} onChange={(e) => setSummary(e.target.value)} />
      </div>
      {(err || reply.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(reply.error)}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={reply.isPending}>{t('Registra la risposta')}</button></div>
    </form>
  );
}

function PenaltyForm({ d, notify }: { d: DisputeDetail; notify: (m: string) => void }) {
  const pen = useDisputePenalty(d.id);
  const name = useId();
  const [decision, setDecision] = useState<'applied' | 'waived' | 'not_provided' | ''>('');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  // 0.9.2: le scelte ammesse le dice il server (`permissions.penaltyOptions`): se la contestazione chiede la penale,
  // «non prevista» non c'è (T-143).
  const asked = penaltyProvided(d);
  const LABEL = { applied: t('Applicare la penale'), waived: t('Rinunciare alla penale (decide il CAIO)'), not_provided: t('Il contratto non la prevede') } as const;
  const OPTS = d.permissions.penaltyOptions.map((value) => ({ value, label: LABEL[value] }));
  return (
    <form
      className="inc-section"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!decision) return setErr(t('Scegli che cosa fare con la penale.'));
        if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi il motivo (almeno {n} caratteri).', { n: MIN_RATIONALE }));
        setErr(null);
        pen.mutate({ decision, rationale: why.trim() }, { onSuccess: (r) => notify(r.taskId ? t('Proposta di rinuncia registrata: ora decide il CAIO, con una motivazione.') : t('Decisione sulla penale registrata.')) });
      }}
    >
      {asked && (
        <p className="small" style={{ marginTop: 0 }}>
          {t('La contestazione chiede la penale{amount}: si applica, oppure si propone la rinuncia, che decide il CAIO con una motivazione.', { amount: d.penaltyAmount ? ` (${formatNumber(d.penaltyAmount)} €)` : '' })}
        </p>
      )}
      <fieldset className="field choice">
        <legend className="field__label">{t('La penale')}</legend>
        <div className="choice__col">
          {OPTS.map((o) => (
            <label key={o.value} className={`choice__pill choice__pill--wide${decision === o.value ? ' is-on' : ''}`}>
              <input type="radio" name={name} checked={decision === o.value} onChange={() => setDecision(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor={`${name}-why`} className="field__label">{t('Perché')}</label>
        <textarea id={`${name}-why`} className="textarea" value={why} onChange={(e) => setWhy(e.target.value)} />
      </div>
      {(err || pen.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(pen.error)}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={pen.isPending}>{t('Registra')}</button></div>
    </form>
  );
}

function PlanForm({ d, notify }: { d: DisputeDetail; notify: (m: string) => void }) {
  const open = useOpenPlan(d.id);
  const people = usePeople('action_owner');
  const me = useMe();
  const base = useId();
  const [finalDue, setFinalDue] = useState('');
  const [maxExt, setMaxExt] = useState(2);
  const [esc, setEsc] = useState<'caio' | 'board'>('caio');
  const [contact, setContact] = useState('');
  const [referent, setReferent] = useState(me.data?.id ?? '');
  const [actions, setActions] = useState([{ title: '', closureCriterion: '', expectedEvidence: '', dueDate: '' }]);
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, k: string, v: string) => setActions((a) => a.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <form
      className="inc-section"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!finalDue) return setErr(t('Indica il termine finale del piano.'));
        if (!contact.trim()) return setErr(t('Indica il referente del fornitore.'));
        if (!referent) return setErr(t('Scegli il referente interno.'));
        if (actions.some((a) => !a.title.trim() || !a.closureCriterion.trim() || !a.dueDate)) return setErr(t('Ogni azione ha un titolo, un criterio di chiusura e una scadenza.'));
        if (actions.some((a) => a.dueDate > finalDue)) return setErr(t('Le azioni devono scadere entro il termine finale.'));
        setErr(null);
        open.mutate(
          { finalDueDate: finalDue, maxExtensions: maxExt, escalationOnExhaust: esc, vendorContact: contact.trim(), internalReferentId: referent, actions: actions.map((a) => ({ ...a, title: a.title.trim(), closureCriterion: a.closureCriterion.trim(), expectedEvidence: a.expectedEvidence.trim() || t('Nostre misure del periodo') })) },
          { onSuccess: () => notify(t('Piano di rientro aperto: termine finale, proroghe e livello di escalation sono ora bloccati.')) },
        );
      }}
    >
      <p className="notice">{t('Questi tre valori non si potranno cambiare: servono a evitare il rientro senza fine.')}</p>
      <div className="ven-three">
        <div className="field">
          <label htmlFor={`${base}-f`} className="field__label">{t('Termine finale')}</label>
          <input id={`${base}-f`} className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={finalDue} onChange={(e) => setFinalDue(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${base}-m`} className="field__label">{t('Proroghe ammesse')}</label>
          <select id={`${base}-m`} className="select" value={maxExt} onChange={(e) => setMaxExt(Number(e.target.value))}>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${base}-e`} className="field__label">{t('Se si esauriscono, decide')}</label>
          <select id={`${base}-e`} className="select" value={esc} onChange={(e) => setEsc(e.target.value as 'caio' | 'board')}>
            <option value="caio">{t('il CAIO')}</option>
            <option value="board">{t('il vertice')}</option>
          </select>
        </div>
      </div>
      <div className="ven-two">
        <div className="field">
          <label htmlFor={`${base}-c`} className="field__label">{t('Referente del fornitore')}</label>
          <input id={`${base}-c`} className="input" value={contact} onChange={(e) => setContact(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${base}-r`} className="field__label">{t('Referente interno')}</label>
          <select id={`${base}-r`} className="select" value={referent} onChange={(e) => setReferent(e.target.value)}>
            <option value="">— scegli —</option>
            {(people.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      </div>
      {actions.map((a, i) => (
        <fieldset key={i} className="ven-plan-action">
          <legend className="field__label">{t('Azione {n} del fornitore', { n: i + 1 })}</legend>
          <label className="sr-only" htmlFor={`${base}-t${i}`}>{t('Titolo dell’azione {n}', { n: i + 1 })}</label>
          <input id={`${base}-t${i}`} className="input" placeholder={t('Che cosa fa il fornitore')} value={a.title} onChange={(e) => set(i, 'title', e.target.value)} />
          <label className="sr-only" htmlFor={`${base}-k${i}`}>{t('Criterio di chiusura dell’azione {n}', { n: i + 1 })}</label>
          <input id={`${base}-k${i}`} className="input" placeholder={t('Quando la consideriamo chiusa (con nostre misure)')} value={a.closureCriterion} onChange={(e) => set(i, 'closureCriterion', e.target.value)} />
          <label className="sr-only" htmlFor={`${base}-d${i}`}>{t('Scadenza dell’azione {n}', { n: i + 1 })}</label>
          <input id={`${base}-d${i}`} className="input" type="date" value={a.dueDate} onChange={(e) => set(i, 'dueDate', e.target.value)} />
        </fieldset>
      ))}
      <div>
        <button type="button" className="btn btn--sm" onClick={() => setActions((a) => [...a, { title: '', closureCriterion: '', expectedEvidence: '', dueDate: '' }])}>{t('Aggiungi un’azione')}</button>
      </div>
      {(err || open.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(open.error)}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={open.isPending}>{t('Apri il piano di rientro')}</button></div>
    </form>
  );
}

function PlanView({ d, canExtend, notify }: { d: DisputeDetail; canExtend: boolean; notify: (m: string) => void }) {
  const p = d.plan!;
  const ext = useExtendPlan(p.id);
  const [newDue, setNewDue] = useState('');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const id = useId();
  return (
    <div className="inc-section">
      <ul className="plain-list">
        <li>{t('Termine finale:')} <strong>{longDate(p.finalDueDate)}</strong>{p.currentDueDate && p.currentDueDate !== p.finalDueDate ? t(' (prorogato al {date})', { date: longDate(p.currentDueDate) }) : ''} · {PLAN_STATUS_TEXT[p.status] ?? p.status}</li>
        <li>{t('Proroghe usate: {used} su {max}. Se si esauriscono decide {who}.', { used: p.extensionsUsed, max: p.maxExtensions, who: p.escalationOnExhaust === 'board' ? t('il vertice') : t('il CAIO') })}</li>
        <li>{t('Referenti: {vendor} per il fornitore, {ours} per noi.', { vendor: p.vendorContact ?? '—', ours: p.internalReferentName ?? '—' })}</li>
        {p.escalationTaskId && (
          <li>
            Escalation registrata: decide {p.escalationOnExhaust === 'board' ? t('il vertice') : t('il CAIO')}. <Link to={`/attivita/${p.escalationTaskId}`}>{t('Apri la decisione')}</Link>
          </li>
        )}
      </ul>
      {d.actions.length > 0 && (
        <ul className="act-list">
          {d.actions.map((a) => (
            <li key={a.id} className="act-row">
              <span className="act-row__title">{a.title}</span>
              <span className="act-row__meta">{t('entro il {date} · la verifica una persona diversa da chi gestisce il rapporto', { date: mediumDate(a.dueDate) })}</span>
            </li>
          ))}
        </ul>
      )}
      {canExtend && p.status !== 'closed_verified' && (
        <form
          noValidate
          className="ven-two"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newDue) return setErr(t('Indica la nuova scadenza.'));
            if (p.maxDueDate && newDue > p.maxDueDate) return setErr(t('La proroga non può andare oltre il {date}: è il tetto fissato all’apertura del piano.', { date: longDate(p.maxDueDate) }));
            if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi il motivo (almeno {n} caratteri).', { n: MIN_RATIONALE }));
            setErr(null);
            ext.mutate({ newDueDate: newDue, rationale: why.trim() }, { onSuccess: () => notify(t('Proroga concessa.')), onError: () => undefined });
          }}
        >
          <div className="field">
            <label htmlFor={`${id}-d`} className="field__label">{t('Concedi una proroga fino al')}</label>
            <input id={`${id}-d`} className="input" type="date" min={p.currentDueDate ?? p.finalDueDate ?? undefined} max={p.maxDueDate ?? undefined} value={newDue} onChange={(e) => setNewDue(e.target.value)} />
            <span className="field__hint">
              {p.maxDueDate ? t('Al massimo fino al {date}: è il tetto fissato all’apertura del piano.', { date: longDate(p.maxDueDate) }) : t('Non oltre il tetto fissato all’apertura: termine finale più la durata del piano.')}
              {` Proroghe rimaste: ${Math.max(0, p.maxExtensions - p.extensionsUsed)}.`}
            </span>
          </div>
          <div className="field">
            <label htmlFor={`${id}-w`} className="field__label">{t('Perché')}</label>
            <input id={`${id}-w`} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />
          </div>
          {(err || ext.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(ext.error)}</p>}
          <div><button type="submit" className="btn btn--sm" disabled={ext.isPending}>{t('Concedi la proroga')}</button></div>
        </form>
      )}
    </div>
  );
}

/** Contestazione (§7.5): conto alla rovescia, i cinque elementi, il testo da copiare, l'invio; poi risposta, penale, piano. */
export function DisputePage() {
  const { disputeId } = useParams();
  // cambiando utente o contestazione la pagina riparte da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[disputeId]}>
      <DisputeView />
    </ResetPerViewer>
  );
}

function DisputeView() {
  const { vendorId, disputeId } = useParams();
  const q = useDispute(disputeId);
  const [letter, setLetter] = useState<{ text: string; disclaimer: string | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [open, setOpen] = useState<Partial<Record<Sec, boolean>>>({});
  const formRef = useRef<HTMLDivElement>(null);
  // «Tocca a me» = il server mette un'azione nel «Prossimo passo» solo a chi ha l'attività aperta (view.ts). Per i passi
  // «Risposta» e «Rimedio» l'azione è generica (`open_task`): la sezione giusta si apre dal passo corrente del percorso.
  const mineStep = q.data?.nextStep?.primaryAction ? currentStepKey(q.data.workflow) : null;
  useEffect(() => {
    if (mineStep === 'reply') setOpen((o) => ({ ...o, reply: true }));
    if (mineStep === 'remedy') setOpen((o) => ({ ...o, penalty: true, plan: true }));
  }, [mineStep]);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento della contestazione…')} />;
  if (q.isError)
    return <PageError title={t('Contestazione al fornitore')} error={q.error} onRetry={() => void q.refetch()} back={{ to: '/fornitori', label: t('Fornitori') }} />;
  const d = q.data;
  const vid = d.vendorId || vendorId || '';
  // 0.9.2: permessi calcolati dal server per chi guarda (nessuna regola dedotta dal ruolo).
  const perm = d.permissions;
  const draft = d.status === 'draft' && !d.sentAt;
  const ns = d.nextStep;
  const pa = ns?.primaryAction ?? null;
  const notify = (m: string) => setAnnounce(m);
  const toggle = (k: Sec, v: boolean) => setOpen((o) => (o[k] === v ? o : { ...o, [k]: v }));
  const m = d.measurement;
  const step = currentStepKey(d.workflow);

  let action: ReactNode = null;
  if ((pa?.kind === 'prepare_dispute' || pa?.kind === 'copy_letter') && draft && perm.canEdit)
    action = (
      <button type="button" className="btn btn--primary btn--cta" onClick={() => formRef.current?.querySelector<HTMLElement>('[data-first-todo]')?.focus()}>
        {pa.kind === 'copy_letter' ? t('Completa i cinque elementi') : pa.label}
      </button>
    );
  else if (pa && perm.canRecordReply && step === 'reply' && !d.vendorReplyAt && d.status === 'sent')
    action = <button type="button" className="btn btn--primary btn--cta" onClick={() => toggle('reply', true)}>{t('Registra la risposta del fornitore')}</button>;
  else if (pa && (perm.canDecidePenalty || perm.canOpenPlan) && step === 'remedy')
    action = <button type="button" className="btn btn--primary btn--cta" onClick={() => setOpen((o) => ({ ...o, penalty: true, plan: true }))}>{t('Decidi penale e piano di rientro')}</button>;
  else if (pa?.taskId) action = <Link className="btn btn--primary btn--cta" to={`/attivita/${pa.taskId}`}>{pa.label}</Link>;
  // Il passo «Risposta» con il termine scaduto senza risposta si chiude dall'attività (POST /tasks/:id/complete).
  const replyOverdue = step === 'reply' && !d.vendorReplyAt && !!d.requestDueDate && d.requestDueDate < new Date().toISOString().slice(0, 10);

  return (
    <div className="inc-page">
      <NextStepHeader
        crumbs={<><Link to="/fornitori">{t('Fornitori')}</Link> / <Link to={`/fornitori/${vid}`}>{d.vendorName}</Link> / <span aria-current="page">contestazione</span></>}
        badge={{ text: DISPUTE_STATUS_TEXT[d.status] ?? d.status, tone: d.status === 'closed' ? 'calm' : 'specific' }}
        title={`Contestazione a ${d.vendorName}`}
        heading={ns?.heading ?? (DISPUTE_STATUS_TEXT[d.status] ?? d.status)}
        sentence={ns ? (!pa && draft ? `${t('La contestazione la prepara e la invia {name}, che gestisce il rapporto con il fornitore.', { name: d.relationshipOwnerName ?? t('Procurement') })} ${ns.sentence}` : ns.sentence) : ''}
        tone={action ? 'you' : d.status === 'closed' ? 'calm' : 'waiting'}
        action={action ?? undefined}
        actionLabel={pa?.kind === 'copy_letter' ? t('completare i cinque elementi e inviare la contestazione') : pa?.label}
        facts={[
          m ? t('{period}: {own} secondo la nostra misura, {vendor} secondo il fornitore.', { period: periodText(m.period), own: valueText(m.ownValue), vendor: valueText(m.vendorValue) }) : null,
          replyOverdue && pa ? t('Il termine di risposta è scaduto senza risposta: puoi chiudere il passo («Chiudi il passo senza risposta») e passare al rimedio.') : null,
        ]}
      >
        <p className="small muted">{d.contractTitle ? t('Contratto «{title}»', { title: d.contractTitle }) : ''}{d.relationshipOwnerName ? `${d.contractTitle ? ' · ' : ''}${t('la gestisce {name}', { name: d.relationshipOwnerName })}` : ''}</p>
      </NextStepHeader>

      <Countdown d={d} />
      <Announce text={announce} />

      {d.workflow && d.workflow.steps.length > 0 && (
        <div className="inc-steps">
          <Stepper steps={d.workflow.steps} currentStep={d.workflow.currentStep} label={t('Il percorso della contestazione')} />
        </div>
      )}

      <section className="card" aria-labelledby="disp-el-h">
        <h2 id="disp-el-h" className="card__title">{t('I cinque elementi')}</h2>
        <p className="small muted" style={{ marginTop: 4 }}>{t('Fatto, prove e clausola sono già compilati dalla misura.')} {draft && perm.canEdit ? t('Scrivi l’effetto e scegli le richieste.') : ''}</p>
        <div ref={formRef}>
          {draft && perm.canEdit ? (
            <DisputeForm key={d.id} d={d} onLetter={(text, disclaimer) => setLetter({ text, disclaimer })} onSend={() => setSending(true)} notify={notify} />
          ) : (
            <ReadOnlyElements d={d} />
          )}
        </div>
      </section>

      {!draft && (
        <>
          <details className="collapsible inc-details" open={!!open.reply} onToggle={(e) => toggle('reply', (e.target as HTMLDetailsElement).open)}>
            <summary>
              {t('Risposta del fornitore')}
              <span className="inc-details__hint">{d.vendorReplyAt ? t('arrivata il {date}', { date: mediumDate(d.vendorReplyAt) }) : d.requestDueDate ? t('attesa entro il {date}', { date: mediumDate(d.requestDueDate) }) : t('in attesa')}</span>
            </summary>
            {d.vendorReplyAt ? <p className="inc-section">{d.vendorReplySummary}</p> : perm.canRecordReply && d.status === 'sent' ? <ReplyForm d={d} notify={notify} /> : <p className="small muted">{t('Non ancora arrivata.')}</p>}
            {replyOverdue && pa?.taskId && (
              <p className="small">
                {t('Nessuna risposta entro il termine?')} <Link to={`/attivita/${pa.taskId}`}>{t('Chiudi il passo senza risposta')}</Link>
              </p>
            )}
          </details>
          <details className="collapsible inc-details" open={!!open.penalty} onToggle={(e) => toggle('penalty', (e.target as HTMLDetailsElement).open)}>
            <summary>
              {t('Penale')}
              <span className="inc-details__hint">{penaltyHint(d)}</span>
            </summary>
            {d.penaltyWaiverStatus === 'pending' ? (
              <>
                <p className="small">{t('La rinuncia alla penale aspetta la decisione motivata di un’altra persona.')}{d.penaltyWaiverTaskId && <> <Link to={`/attivita/${d.penaltyWaiverTaskId}`}>{t('Apri la decisione')}</Link></>}</p>
                {/* contratto 0.9.6 (T-205): la rinuncia in attesa non blocca l'applicazione della penale */}
                <p className="notice small" role="note"><strong>{t('Nel frattempo vale:')}</strong> {MEANWHILE.penalty_waiver} {t('Se nessuno può deciderla entro 48 ore, la proposta decade e la penale va decisa di nuovo.')}</p>
                {perm.canDecidePenalty && perm.penaltyOptions.includes('applied') && (
                  <>
                    <p className="small">{t('Puoi comunque applicare la penale: la proposta di rinuncia si chiude da sola.')}</p>
                    <PenaltyForm d={d} notify={notify} />
                  </>
                )}
              </>
            ) : d.penaltyDecision && !(d.penaltyDecision === 'waived' && ['rejected', 'lapsed'].includes(d.penaltyWaiverStatus ?? '')) ? (
              <p className="small">{d.penaltyDecision === 'applied' ? t('Penale applicata.') : d.penaltyDecision === 'waived' ? t('Rinuncia alla penale approvata dal CAIO.') : t('Il contratto non prevede la penale.')}</p>
            ) : perm.canDecidePenalty && perm.penaltyOptions.length > 0 ? (
              <>
                {d.penaltyWaiverStatus === 'rejected' && <p className="notice notice--warn">{t('La rinuncia è stata respinta: la penale va decisa di nuovo.')}</p>}
                {d.penaltyWaiverStatus === 'lapsed' && <p className="notice notice--warn">{lapsedText('penalty_waiver')}</p>}
                <PenaltyForm d={d} notify={notify} />
              </>
            ) : (
              <p className="small muted">{t('La decide {name}; una rinuncia la approva il CAIO.', { name: d.relationshipOwnerName ?? t('Procurement') })}</p>
            )}
          </details>
          {(d.requests.includes('remediation_plan') || d.plan) && (
            <details className="collapsible inc-details" open={!!open.plan} onToggle={(e) => toggle('plan', (e.target as HTMLDetailsElement).open)}>
              <summary>
                {t('Piano di rientro')}
                <span className="inc-details__hint">{d.plan ? PLAN_STATUS_TEXT[d.plan.status] ?? d.plan.status : t('da aprire')}</span>
              </summary>
              {d.plan ? <PlanView d={d} canExtend={perm.canExtendPlan} notify={notify} /> : perm.canOpenPlan ? <PlanForm d={d} notify={notify} /> : <p className="small muted">{t('Lo apre {name}.', { name: d.relationshipOwnerName ?? t('Procurement') })}</p>}
            </details>
          )}
        </>
      )}

      {letter && <LetterDialog text={letter.text} disclaimer={letter.disclaimer} onClose={() => setLetter(null)} onSend={perm.canSend ? () => { setLetter(null); setSending(true); } : null} />}
      {sending && <SendDialog d={d} onClose={() => setSending(false)} notify={notify} />}
    </div>
  );
}
