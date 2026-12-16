import { useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  useContract,
  useCreateContract,
  useCreateSla,
  useDpaAsEvidence,
  usePatchContract,
  usePatchSla,
  useSaveClauses,
  useSaveDpa,
  type Clause,
  type ClauseInput,
  type ContractPatch,
  type Dpa,
  type DpaInput,
  type Sla,
  type SlaInput,
  type VendorDetail,
} from '../../api/vendors';
import { Modal } from '../../components/Modal';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { Loading } from '../../components/States';
import { DocumentPicker } from './DocumentPicker';
import { t, tc, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import {
  ART28_LETTERS,
  CLAUSE_HELP,
  CLAUSE_TERM_HINT,
  PRESENT_OPTIONS,
  SLA_FAMILY_OPTIONS,
  SLA_SOURCE_OPTIONS,
  SLA_WINDOW_OPTIONS,
  termKey,
  termLabel,
  TRANSFER_MECHANISMS,
  vendorError,
} from './vendorText';

const today = () => new Date().toISOString().slice(0, 10);
const ISO2 = /^[A-Z]{2}$/;

function Err({ msg }: { msg?: string | null }) {
  return msg ? <span className="field__error" role="alert">{msg}</span> : null;
}

function Actions({ busy, onClose, label, busyLabel = t('Salvataggio…') }: { busy: boolean; onClose: () => void; label: string; busyLabel?: string }) {
  return (
    <div className="dialog__actions">
      <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('Annulla')}</button>
      <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? busyLabel : label}</button>
    </div>
  );
}

/** Numero intero facoltativo da un campo di testo: '' → null, altrimenti NaN se non valido. */
const intOrNull = (s: string) => (s.trim() === '' ? null : /^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);
const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s.trim().replace(',', '.')));

/* ---------------------------------------------------------------- contratto */

/**
 * Nuovo contratto o modifica (POST /contracts, PATCH /contracts/:id). Le date del rinnovo (riferimento, preparazione)
 * le calcola il server: qui non si chiedono e non si mandano.
 */
export function ContractDialog({ vendor, contractId, onClose, onDone }: { vendor: VendorDetail; contractId: string | null; onClose: () => void; onDone: (msg: string) => void }) {
  const existing = useContract(contractId);
  if (contractId && existing.isPending) {
    return (
      <Modal title={t('Modifica il contratto')} onClose={onClose}>
        <Loading lines={4} label={t('Caricamento del contratto…')} />
      </Modal>
    );
  }
  if (contractId && existing.isError) {
    return (
      <Modal title={t('Modifica il contratto')} onClose={onClose}>
        <p className="notice notice--warn" role="alert">{vendorError(existing.error)}</p>
        <div className="dialog__actions"><button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button></div>
      </Modal>
    );
  }
  return <ContractForm vendor={vendor} c={existing.data ?? null} onClose={onClose} onDone={onDone} />;
}

function ContractForm({ vendor, c, onClose, onDone }: { vendor: VendorDetail; c: ReturnType<typeof useContract>['data'] | null; onClose: () => void; onDone: (msg: string) => void }) {
  const create = useCreateContract();
  const patch = usePatchContract(c?.id ?? '');
  const m = c ? patch : create;
  const ids = { t: useId(), r: useId(), s: useId(), e: useId(), n: useId(), a: useId(), st: useId() };
  const [title, setTitle] = useState(c?.title ?? '');
  const [reference, setReference] = useState(c?.reference ?? '');
  const [start, setStart] = useState(c?.startDate ?? '');
  const [end, setEnd] = useState(c?.endDate ?? '');
  const [notice, setNotice] = useState(c?.noticeDeadline ?? '');
  const [autoRenew, setAutoRenew] = useState(c?.autoRenew ?? false);
  const [doc, setDoc] = useState<string[]>(c?.documentId ? [c.documentId] : []);
  const [terminate, setTerminate] = useState(false);
  const [confirmTerminate, setConfirmTerminate] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!title.trim()) er.title = t('Scrivi come si chiama il contratto (es. «Contratto quadro 2026»).');
    if (!start) er.start = t('Indica da quando vale.');
    if (!end) er.end = t('Indica la scadenza.');
    else if (start && end < start) er.end = t('La scadenza non può essere prima dell’inizio.');
    if (notice && ((start && notice < start) || (end && notice > end))) er.notice = t('Il termine di disdetta deve cadere tra l’inizio e la scadenza del contratto.');
    setErrors(er);
    if (Object.keys(er).length) return;
    if (terminate && !confirmTerminate) {
      setConfirmTerminate(true);
      return;
    }
    if (!c) {
      create.mutate(
        { vendorId: vendor.id, title: title.trim(), reference: reference.trim() || undefined, startDate: start, endDate: end, noticeDeadline: notice || undefined, autoRenew, documentId: doc[0] },
        { onSuccess: () => { onDone(t('Contratto registrato. Le date del rinnovo le calcola la piattaforma.')); onClose(); } },
      );
      return;
    }
    // Solo i campi cambiati: `null` cancella un campo facoltativo.
    const p: ContractPatch = {};
    if (title.trim() !== c.title) p.title = title.trim();
    if ((reference.trim() || null) !== c.reference) p.reference = reference.trim() || null;
    if (start !== c.startDate) p.startDate = start;
    if (end !== c.endDate) p.endDate = end;
    if ((notice || null) !== c.noticeDeadline) p.noticeDeadline = notice || null;
    if (autoRenew !== c.autoRenew) p.autoRenew = autoRenew;
    if ((doc[0] ?? null) !== c.documentId) p.documentId = doc[0] ?? null;
    if (terminate) p.status = 'terminated';
    if (Object.keys(p).length === 0) {
      setErrors({ form: t('Non hai cambiato niente.') });
      return;
    }
    patch.mutate(p, { onSuccess: () => { onDone(terminate ? t('Contratto segnato come cessato.') : t('Contratto aggiornato.')); onClose(); } });
  }

  return (
    <Modal
      title={c ? t('Modifica il contratto') : t('Nuovo contratto')}
      description={t('{name}: titolo, durata e disdetta. Le date per preparare il rinnovo le calcoliamo noi.', { name: vendor.name })}
      onClose={onClose}
      busy={m.isPending}
    >
      <form className="report-form" noValidate onSubmit={submit}>
        <div className="field">
          <label htmlFor={ids.t} className="field__label">{t('Titolo')}</label>
          <input id={ids.t} className="input" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          <Err msg={errors.title} />
        </div>
        <div className="field">
          <label htmlFor={ids.r} className="field__label">Riferimento (facoltativo)</label>
          <input id={ids.r} className="input" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t('Es. numero di protocollo o d’ordine')} />
        </div>
        <div className="ven-two">
          <div className="field">
            <label htmlFor={ids.s} className="field__label">{t('Inizio')}</label>
            <input id={ids.s} className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            <Err msg={errors.start} />
          </div>
          <div className="field">
            <label htmlFor={ids.e} className="field__label">{tc('contratto', 'Scadenza')}</label>
            <input id={ids.e} className="input" type="date" min={start || undefined} value={end} onChange={(e) => setEnd(e.target.value)} />
            <Err msg={errors.end} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.n} className="field__label">Termine per la disdetta (facoltativo)</label>
          <input id={ids.n} className="input" type="date" min={start || undefined} max={end || undefined} value={notice} onChange={(e) => setNotice(e.target.value)} />
          <span className="field__hint">{t('L’ultimo giorno per dire che non rinnoviamo. Se c’è, il rinnovo si prepara rispetto a questa data.')}</span>
          <Err msg={errors.notice} />
        </div>
        <label className="choice__pill choice__pill--wide" htmlFor={ids.a}>
          <input id={ids.a} type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} />
          {t('Si rinnova da solo se non lo disdiciamo')}
        </label>
        <DocumentPicker vendorId={vendor.id} purpose="contract" kind="contract" label={t('Il contratto firmato (facoltativo)')} value={doc} onChange={setDoc} />
        {c && c.status === 'active' && (
          <label className="choice__pill choice__pill--wide" htmlFor={ids.st}>
            <input id={ids.st} type="checkbox" checked={terminate} onChange={(e) => { setTerminate(e.target.checked); setConfirmTerminate(false); }} />
            {t('Il contratto è cessato')}
          </label>
        )}
        {confirmTerminate && (
          <p className="notice notice--warn" role="alert">
            {t('Stai segnando il contratto come cessato: non varrà più per i livelli di servizio e le contestazioni. Premi di nuovo «Salva» per confermare.')}
          </p>
        )}
        {errors.form && <p className="notice" role="status">{errors.form}</p>}
        {m.isError && <p className="notice notice--warn" role="alert">{vendorError(m.error)}</p>}
        <Actions busy={m.isPending} onClose={onClose} label={confirmTerminate ? t('Sì, segna come cessato') : c ? t('Salva') : t('Registra il contratto')} />
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- clausole */

interface ClauseRow {
  family: string;
  label: string;
  recorded: boolean;
  dirty: boolean;
  present: ClauseInput['present'];
  terms: { key: string; value: string }[];
  articleRef: string;
  lastExercisedAt: string;
  note: string;
  disagree: boolean;
  rationale: string;
}

const hasNumbers = (terms: { key: string; value: string }[]) => terms.some((x) => x.key.trim() && x.value.trim());
/** La stessa regola del server (rules.ts, proposeEnforceable): serve solo a mostrare la proposta prima di salvare. */
export function proposedEnforceable(family: string, present: string, terms: { key: string; value: string }[], usableSlas: number) {
  if (present !== 'yes') return false;
  if (family === 'service_levels') return hasNumbers(terms) || usableSlas > 0;
  if (family === 'liability_insurance') return true;
  return hasNumbers(terms);
}

function rowOf(c: Clause): ClauseRow {
  // Nel modulo si vede il nome in italiano, non la chiave tecnica (noticeDays…); al salvataggio torna la chiave.
  const terms = Object.entries(c.numericTerms).map(([key, v]) => ({ key: termLabel(key), value: String(v) }));
  const hint = CLAUSE_TERM_HINT[c.family];
  return {
    family: c.family,
    label: c.label,
    recorded: c.recorded,
    dirty: false,
    present: ((c.recorded ? c.present : null) ?? 'unknown') as ClauseInput['present'],
    terms: terms.length ? terms : hint ? [{ key: hint.label, value: '' }] : [],
    articleRef: c.articleRef ?? '',
    lastExercisedAt: c.family === 'exit' ? '' : c.lastExercisedAt ?? '',
    note: c.note ?? '',
    disagree: c.recorded && c.enforceable !== null && c.enforceableProposed !== null && c.enforceable !== c.enforceableProposed,
    rationale: c.enforceableRationale ?? '',
  };
}

/** Le clausole chiave del contratto (PUT /contracts/:id/clauses): per famiglia, c'è? con quali numeri? si può far valere? */
export function ClausesDialog({ contractId, clauses, usableSlas, onClose, onDone }: { contractId: string; clauses: Clause[]; usableSlas: number; onClose: () => void; onDone: (m: string) => void }) {
  const save = useSaveClauses(contractId);
  const base = useId();
  const [rows, setRows] = useState<ClauseRow[]>(() => clauses.map(rowOf));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (i: number, patch: Partial<ClauseRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch, dirty: true } : x)));

  function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    const send = rows.filter((r) => r.dirty);
    if (send.length === 0) er.form = t('Non hai cambiato nessuna clausola.');
    for (const r of send) {
      if (r.disagree && r.rationale.trim().length < MIN_RATIONALE) er[r.family] = t('Scrivi perché non sei d’accordo con la proposta (almeno {count} caratteri).', { count: MIN_RATIONALE });
      if (r.lastExercisedAt && r.lastExercisedAt > today()) er[r.family] = t('L’ultima volta che l’abbiamo esercitato non può essere nel futuro.');
      if (r.terms.some((x) => !!x.value.trim() && !x.key.trim())) er[r.family] = t('Ogni numero ha bisogno di un nome (es. «giorni di preavviso»).');
    }
    setErrors(er);
    if (Object.keys(er).length) return;
    const body: ClauseInput[] = send.map((r) => {
      const proposed = proposedEnforceable(r.family, r.present, r.terms, usableSlas);
      const terms = r.terms.filter((x) => x.key.trim() && x.value.trim());
      return {
        family: r.family,
        present: r.present,
        numericTerms: terms.length ? Object.fromEntries(terms.map((t) => [termKey(t.key).slice(0, 60), /^-?\d+([.,]\d+)?$/.test(t.value.trim()) ? Number(t.value.trim().replace(',', '.')) : t.value.trim().slice(0, 200)])) : null,
        articleRef: r.articleRef.trim() || null,
        ...(r.disagree ? { enforceable: !proposed, enforceableRationale: r.rationale.trim() } : {}),
        ...(r.family === 'exit' ? {} : { lastExercisedAt: r.lastExercisedAt || null }),
        note: r.note.trim() || null,
      };
    });
    save.mutate(body, { onSuccess: () => { onDone(`Clausole salvate (${body.length}).`); onClose(); } });
  }

  return (
    <Modal title={t('Clausole chiave del contratto')} description={t('Per ogni clausola: c’è nel contratto? Con quali numeri? Una clausola senza numeri c’è sulla carta ma è difficile da far valere.')} onClose={onClose} busy={save.isPending}>
      <form className="report-form" noValidate onSubmit={submit}>
        {rows.map((r, i) => {
          const proposed = proposedEnforceable(r.family, r.present, r.terms, usableSlas);
          const showDetails = r.present === 'yes' || r.present === 'partial';
          return (
            <fieldset key={r.family} className="ven-plan-action">
              <legend className="field__label">{r.label}</legend>
              <p className="small muted" style={{ margin: '0 0 6px' }}>{CLAUSE_HELP[r.family] ?? ''}</p>
              <div className="choice__row" role="radiogroup" aria-label={t('{label}: c’è nel contratto?', { label: r.label })}>
                {PRESENT_OPTIONS.map((o) => (
                  <label key={o.value} className={`choice__pill${r.present === o.value ? ' is-on' : ''}`}>
                    <input type="radio" name={`${base}-${r.family}`} checked={r.present === o.value} onChange={() => set(i, { present: o.value })} />
                    {o.label}
                  </label>
                ))}
              </div>
              {showDetails && (
                <>
                  {r.terms.map((term, k) => (
                    <div key={k} className="ven-two">
                      <div className="field">
                        <label htmlFor={`${base}-${r.family}-k${k}`} className="field__label">{t('Che numero')}</label>
                        <input id={`${base}-${r.family}-k${k}`} className="input" maxLength={60} value={term.key} onChange={(e) => set(i, { terms: r.terms.map((x, j) => (j === k ? { ...x, key: e.target.value } : x)) })} />
                        {k === 0 && CLAUSE_TERM_HINT[r.family] && <span className="field__hint">Es. {CLAUSE_TERM_HINT[r.family].label.toLowerCase()}.</span>}
                      </div>
                      <div className="field">
                        <label htmlFor={`${base}-${r.family}-v${k}`} className="field__label">{t('Valore')}</label>
                        <input id={`${base}-${r.family}-v${k}`} className="input" maxLength={200} value={term.value} onChange={(e) => set(i, { terms: r.terms.map((x, j) => (j === k ? { ...x, value: e.target.value } : x)) })} />
                      </div>
                    </div>
                  ))}
                  <div>
                    <button type="button" className="link-btn small" onClick={() => set(i, { terms: [...r.terms, { key: '', value: '' }] })}>{t('Aggiungi un altro numero')}</button>
                  </div>
                  <div className="ven-two">
                    <div className="field">
                      <label htmlFor={`${base}-${r.family}-a`} className="field__label">Articolo (facoltativo)</label>
                      <input id={`${base}-${r.family}-a`} className="input" maxLength={100} value={r.articleRef} onChange={(e) => set(i, { articleRef: e.target.value })} placeholder={t('Es. art. 12.3')} />
                    </div>
                    {r.family !== 'exit' && (
                      <div className="field">
                        <label htmlFor={`${base}-${r.family}-x`} className="field__label">{t('Ultima volta che l’abbiamo usata')}</label>
                        <input id={`${base}-${r.family}-x`} className="input" type="date" max={today()} value={r.lastExercisedAt} onChange={(e) => set(i, { lastExercisedAt: e.target.value })} />
                      </div>
                    )}
                  </div>
                </>
              )}
              <p className="small" style={{ margin: '6px 0' }}>
                {tx('Proposta della piattaforma: <b>{choice}</b>', { choice: proposed ? t('si può far valere') : t('non si può far valere'), b: (c) => <strong>{c}</strong> })}
                {!proposed && r.present === 'yes' ? t(' (mancano i numeri)') : ''}.
                {r.disagree && <> {t('Tu indichi:')} <strong>{proposed ? t('non si può far valere') : t('si può far valere')}</strong>.</>}
              </p>
              <label className="choice__pill choice__pill--wide">
                <input type="checkbox" checked={r.disagree} onChange={(e) => set(i, { disagree: e.target.checked })} />
                {t('Non sono d’accordo con la proposta')}
              </label>
              {r.disagree && (
                <div className="field">
                  <label htmlFor={`${base}-${r.family}-w`} className="field__label">{t('Perché')}</label>
                  <textarea id={`${base}-${r.family}-w`} className="textarea" maxLength={2000} value={r.rationale} onChange={(e) => set(i, { rationale: e.target.value })} />
                </div>
              )}
              <Err msg={errors[r.family]} />
            </fieldset>
          );
        })}
        {errors.form && <p className="notice" role="status">{errors.form}</p>}
        {save.isError && <p className="notice notice--warn" role="alert">{vendorError(save.error)}</p>}
        <Actions busy={save.isPending} onClose={onClose} label={t('Salva le clausole')} />
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- DPA */

type YNP = 'yes' | 'no' | 'partial';

/** Accordo sul trattamento dei dati (PUT /contracts/:id/dpa): data, documento, art. 28, addestramento, sub-fornitori. */
export function DpaDialog({ vendorId, contractId, onClose, onDone }: { vendorId: string; contractId: string; onClose: () => void; onDone: (m: string) => void }) {
  const c = useContract(contractId);
  if (c.isPending) {
    return (
      <Modal title={t('Accordo sul trattamento dei dati')} onClose={onClose}>
        <Loading lines={4} label={t('Caricamento dell’accordo…')} />
      </Modal>
    );
  }
  if (c.isError) {
    return (
      <Modal title={t('Accordo sul trattamento dei dati')} onClose={onClose}>
        <p className="notice notice--warn" role="alert">{vendorError(c.error)}</p>
        <div className="dialog__actions"><button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button></div>
      </Modal>
    );
  }
  return <DpaForm vendorId={vendorId} contractId={contractId} d={c.data.dpa?.status === 'present' ? c.data.dpa : null} onClose={onClose} onDone={onDone} />;
}

function DpaForm({ vendorId, contractId, d, onClose, onDone }: { vendorId: string; contractId: string; d: Dpa | null; onClose: () => void; onDone: (m: string) => void }) {
  const save = useSaveDpa(contractId);
  const base = useId();
  const [signedAt, setSignedAt] = useState(d?.signedAt?.slice(0, 10) ?? '');
  const [doc, setDoc] = useState<string[]>(d?.documentId ? [d.documentId] : []);
  const [art28, setArt28] = useState<Record<string, YNP | ''>>(() => Object.fromEntries(ART28_LETTERS.map((l) => [l.key, ((d?.art28Items[l.key] as YNP) ?? '') as YNP | ''])));
  const [noTrain, setNoTrain] = useState<string>(d?.noTrainingOnOurData ?? '');
  const [breach, setBreach] = useState(d?.breachNoticeHours != null ? String(d.breachNoticeHours) : '');
  const [subNotice, setSubNotice] = useState(d?.subprocessorNoticeDays != null ? String(d.subprocessorNoticeDays) : '');
  const [objection, setObjection] = useState<string>(d?.objectionRight === true ? 'yes' : d?.objectionRight === false ? 'no' : '');
  const [transfers, setTransfers] = useState(d?.transfers ?? []);
  const [subs, setSubs] = useState(() => (d?.subprocessors ?? []).map((s) => ({ name: s.name, service: s.service ?? '', country: s.country ?? '', notifiedAt: s.notifiedAt })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [warnings, setWarnings] = useState<string[] | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!signedAt) er.signedAt = t('Indica quando è stato firmato.');
    else if (signedAt > today()) er.signedAt = t('La data di firma non può essere nel futuro.');
    if (!doc.length) er.doc = t('Scegli o carica il documento firmato: senza documento l’accordo non vale come prova.');
    if (ART28_LETTERS.some((l) => !art28[l.key])) er.art28 = t('Rispondi a tutte e otto le lettere («In parte» va bene).');
    if (!noTrain) er.noTrain = t('Scegli una risposta: «Non so» va bene.');
    const bh = intOrNull(breach);
    const sn = intOrNull(subNotice);
    if (Number.isNaN(bh) || (bh !== null && bh > 8760)) er.breach = t('Scrivi un numero intero di ore (al massimo 8760).');
    if (Number.isNaN(sn) || (sn !== null && sn > 365)) er.subNotice = t('Scrivi un numero intero di giorni (al massimo 365).');
    if (transfers.some((t) => !ISO2.test(t.country))) er.transfers = t('Per ogni trasferimento scrivi il paese con due lettere maiuscole (es. US).');
    if (subs.some((s) => !s.name.trim() || !s.service.trim() || !ISO2.test(s.country))) er.subs = t('Per ogni sub-fornitore servono nome, servizio e paese con due lettere (es. IE).');
    setErrors(er);
    if (Object.keys(er).length) return;
    const body: DpaInput = {
      signedAt,
      documentId: doc[0],
      art28Items: art28 as Record<string, YNP>,
      noTrainingOnOurData: noTrain as DpaInput['noTrainingOnOurData'],
      breachNoticeHours: bh,
      subprocessorNoticeDays: sn,
      objectionRight: objection === 'yes' ? true : objection === 'no' ? false : null,
      transfers: transfers.map((x) => ({ country: x.country, mechanism: x.mechanism as 'scc', impactAssessmentDone: x.impactAssessmentDone })),
      subprocessors: subs.map((s) => ({ name: s.name.trim(), service: s.service.trim(), country: s.country, ...(s.notifiedAt ? { notifiedAt: s.notifiedAt.slice(0, 10) } : {}) })),
    };
    save.mutate(body, {
      onSuccess: (r) => {
        onDone(t('Accordo sul trattamento dei dati salvato.'));
        setWarnings(r.warnings);
      },
    });
  }

  if (warnings) {
    return (
      <Modal title={t('Accordo salvato')} onClose={onClose}>
        {warnings.length ? (
          <>
            <p>{t('Salvato. Restano questi punti da sistemare con il fornitore:')}</p>
            <ul className="ven-warnings">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          </>
        ) : (
          <p role="status">{t('Salvato: nessun avviso sull’accordo.')}</p>
        )}
        <div className="dialog__actions"><button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button></div>
      </Modal>
    );
  }

  const radios = (name: string, opts: readonly { value: string; label: string }[], value: string, onPick: (v: string) => void, label: string) => (
    <div className="choice__row" role="radiogroup" aria-label={label}>
      {opts.map((o) => (
        <label key={o.value} className={`choice__pill${value === o.value ? ' is-on' : ''}`}>
          <input type="radio" name={name} checked={value === o.value} onChange={() => onPick(o.value)} />
          {o.label}
        </label>
      ))}
    </div>
  );
  const YNP_OPTS = [{ value: 'yes', label: t('Sì') }, { value: 'partial', label: t('In parte') }, { value: 'no', label: t('No') }] as const;

  return (
    <Modal title={t('Accordo sul trattamento dei dati')} description={t('Quello che dice l’accordo firmato con il fornitore (art. 28 del GDPR). Gli avvisi li calcoliamo noi.')} onClose={onClose} busy={save.isPending}>
      <form className="report-form" noValidate onSubmit={submit}>
        <div className="field">
          <label htmlFor={`${base}-s`} className="field__label">{t('Firmato il')}</label>
          <input id={`${base}-s`} className="input" type="date" max={today()} value={signedAt} onChange={(e) => setSignedAt(e.target.value)} />
          <Err msg={errors.signedAt} />
        </div>
        <DocumentPicker vendorId={vendorId} purpose="dpa" kind="dpa" label={t('Il documento firmato')} value={doc} onChange={setDoc} error={errors.doc} />
        <fieldset className="field">
          <legend className="field__label">Che cosa garantisce il fornitore (art. 28, lettere a–h)</legend>
          {ART28_LETTERS.map((l) => (
            <div key={l.key} className="ven-art28">
              <span className="small">{l.key}) {l.label}</span>
              {radios(`${base}-28${l.key}`, YNP_OPTS, art28[l.key], (v) => setArt28((x) => ({ ...x, [l.key]: v as YNP })), `Lettera ${l.key}`)}
            </div>
          ))}
          <Err msg={errors.art28} />
        </fieldset>
        <fieldset className="field">
          <legend className="field__label">{t('Si impegna per iscritto a non addestrare i modelli sui nostri dati?')}</legend>
          {radios(`${base}-nt`, [{ value: 'yes', label: t('Sì') }, { value: 'no', label: t('No') }, { value: 'unknown', label: t('Non so') }], noTrain, setNoTrain, t('Addestramento sui nostri dati'))}
          <Err msg={errors.noTrain} />
        </fieldset>
        <div className="ven-two">
          <div className="field">
            <label htmlFor={`${base}-b`} className="field__label">{t('Ore per avvisarci di una violazione dei dati')}</label>
            <input id={`${base}-b`} className="input" inputMode="numeric" value={breach} onChange={(e) => setBreach(e.target.value)} />
            <span className="field__hint">{t('Vuoto se l’accordo non lo dice. Oltre 48 ore è difficile rispettare le 72 ore del Garante.')}</span>
            <Err msg={errors.breach} />
          </div>
          <div className="field">
            <label htmlFor={`${base}-n`} className="field__label">{t('Giorni di preavviso per un nuovo sub-fornitore')}</label>
            <input id={`${base}-n`} className="input" inputMode="numeric" value={subNotice} onChange={(e) => setSubNotice(e.target.value)} />
            <Err msg={errors.subNotice} />
          </div>
        </div>
        <fieldset className="field">
          <legend className="field__label">{t('Possiamo opporci a un nuovo sub-fornitore?')}</legend>
          {radios(`${base}-o`, [{ value: 'yes', label: t('Sì') }, { value: 'no', label: t('No') }, { value: '', label: t('Non indicato') }], objection, setObjection, t('Diritto di opposizione'))}
        </fieldset>
        <fieldset className="field">
          <legend className="field__label">{t('Trasferimenti fuori dall’Unione')}</legend>
          {transfers.length === 0 && <p className="small muted" style={{ margin: 0 }}>{t('Nessuno indicato.')}</p>}
          {transfers.map((tr, i) => (
            <div key={i} className="ven-three">
              <div className="field">
                <label htmlFor={`${base}-tc${i}`} className="field__label">Paese (2 lettere)</label>
                <input id={`${base}-tc${i}`} className="input" maxLength={2} value={tr.country} onChange={(e) => setTransfers((x) => x.map((y, j) => (j === i ? { ...y, country: e.target.value.toUpperCase() } : y)))} />
              </div>
              <div className="field">
                <label htmlFor={`${base}-tm${i}`} className="field__label">{t('Su quale base')}</label>
                <select id={`${base}-tm${i}`} className="select" value={tr.mechanism} onChange={(e) => setTransfers((x) => x.map((y, j) => (j === i ? { ...y, mechanism: e.target.value } : y)))}>
                  {TRANSFER_MECHANISMS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </div>
              <label className="choice__pill choice__pill--wide">
                <input type="checkbox" checked={tr.impactAssessmentDone} onChange={(e) => setTransfers((x) => x.map((y, j) => (j === i ? { ...y, impactAssessmentDone: e.target.checked } : y)))} />
                {t('Valutazione d’impatto del trasferimento fatta')}
              </label>
              <button type="button" className="link-btn small" onClick={() => setTransfers((x) => x.filter((_, j) => j !== i))}>{t('Togli')}</button>
            </div>
          ))}
          {transfers.length < 30 && <div><button type="button" className="btn btn--sm" onClick={() => setTransfers((x) => [...x, { country: '', mechanism: 'scc', impactAssessmentDone: false }])}>{t('Aggiungi un trasferimento')}</button></div>}
          <Err msg={errors.transfers} />
        </fieldset>
        <fieldset className="field">
          <legend className="field__label">{t('Sub-fornitori')}</legend>
          {subs.length === 0 && <p className="small muted" style={{ margin: 0 }}>{t('Nessuno indicato.')}</p>}
          {subs.map((s, i) => (
            <div key={i} className="ven-three">
              <div className="field">
                <label htmlFor={`${base}-sn${i}`} className="field__label">{t('Nome')}</label>
                <input id={`${base}-sn${i}`} className="input" maxLength={200} value={s.name} onChange={(e) => setSubs((x) => x.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} />
              </div>
              <div className="field">
                <label htmlFor={`${base}-ss${i}`} className="field__label">{t('Che cosa fa')}</label>
                <input id={`${base}-ss${i}`} className="input" maxLength={200} value={s.service} onChange={(e) => setSubs((x) => x.map((y, j) => (j === i ? { ...y, service: e.target.value } : y)))} />
              </div>
              <div className="field">
                <label htmlFor={`${base}-sc${i}`} className="field__label">Paese (2 lettere)</label>
                <input id={`${base}-sc${i}`} className="input" maxLength={2} value={s.country} onChange={(e) => setSubs((x) => x.map((y, j) => (j === i ? { ...y, country: e.target.value.toUpperCase() } : y)))} />
              </div>
              <button type="button" className="link-btn small" onClick={() => setSubs((x) => x.filter((_, j) => j !== i))}>{t('Togli')}</button>
            </div>
          ))}
          {subs.length < 50 && <div><button type="button" className="btn btn--sm" onClick={() => setSubs((x) => [...x, { name: '', service: '', country: '', notifiedAt: null }])}>{t('Aggiungi un sub-fornitore')}</button></div>}
          <Err msg={errors.subs} />
        </fieldset>
        {save.isError && <p className="notice notice--warn" role="alert">{vendorError(save.error)}</p>}
        <Actions busy={save.isPending} onClose={onClose} label={t('Salva l’accordo')} />
      </form>
    </Modal>
  );
}

/** «Usa come prova»: l'accordo diventa prova del controllo GDPR art. 28 sugli impieghi scelti. */
export function DpaEvidenceDialog({ contractId, systems, onClose, onDone }: { contractId: string; systems: { systemId: string; systemName: string }[]; onClose: () => void; onDone: (m: string) => void }) {
  const use = useDpaAsEvidence(contractId);
  const [chosen, setChosen] = useState<string[]>(() => (systems.length === 1 ? [systems[0].systemId] : []));
  const [err, setErr] = useState<string | null>(null);
  const unique = systems.filter((s, i) => systems.findIndex((x) => x.systemId === s.systemId) === i);
  return (
    <Modal title={t('Usa l’accordo come prova')} description={t('L’accordo firmato diventa una prova del controllo «art. 28 GDPR» sulla scheda degli impieghi che scegli.')} onClose={onClose} busy={use.isPending}>
      <form
        className="report-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!chosen.length) return setErr(t('Scegli almeno un impiego.'));
          setErr(null);
          use.mutate(chosen, { onSuccess: (ids) => { onDone(tp('Accordo aggiunto come prova su {count} impiego.|Accordo aggiunto come prova su {count} impieghi.', ids.length)); onClose(); } });
        }}
      >
        <fieldset className="choice">
          <legend className="field__label">{t('Per quali impieghi?')}</legend>
          <div className="choice__col">
            {unique.map((s) => (
              <label key={s.systemId} className={`choice__pill choice__pill--wide${chosen.includes(s.systemId) ? ' is-on' : ''}`}>
                <input type="checkbox" checked={chosen.includes(s.systemId)} onChange={() => setChosen((c) => (c.includes(s.systemId) ? c.filter((x) => x !== s.systemId) : [...c, s.systemId]))} />
                {s.systemName}
              </label>
            ))}
          </div>
        </fieldset>
        <span className="field__hint">{t('Vale solo per gli impieghi che trattano dati personali e hanno il controllo dell’art. 28 nel loro elenco.')}</span>
        {(err || use.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(use.error)}</p>}
        <Actions busy={use.isPending} onClose={onClose} label={t('Usa come prova')} busyLabel="Registrazione…" />
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- livelli di servizio */

type ExMode = 'unset' | 'none' | 'list';

/** Nuovo livello di servizio o modifica (POST /contracts/:id/slas, PATCH /slas/:id). Il badge lo calcola il server. */
export function SlaDialog({ contractId, systems, sla, onClose, onDone }: { contractId: string; systems: { systemId: string; systemName: string }[]; sla: Sla | null; onClose: () => void; onDone: (m: string) => void }) {
  const create = useCreateSla(contractId);
  const patch = usePatchSla(sla?.id ?? '');
  const m = sla ? patch : create;
  const b = useId();
  const [systemId, setSystemId] = useState(sla?.systemId ?? '');
  const [family, setFamily] = useState<SlaInput['family']>((sla?.family as SlaInput['family']) ?? 'technical');
  const [metric, setMetric] = useState(sla?.metric ?? '');
  const [definition, setDefinition] = useState(sla?.definition ?? '');
  const [value, setValue] = useState(sla?.threshold ? String(sla.threshold.value) : '');
  const [unit, setUnit] = useState(sla?.threshold?.unit ?? '');
  const [direction, setDirection] = useState<'min' | 'max'>(sla?.threshold?.direction ?? 'min');
  const [method, setMethod] = useState(sla?.method ?? '');
  const [source, setSource] = useState<SlaInput['sourceType']>((sla?.sourceType as SlaInput['sourceType']) ?? 'own');
  const [win, setWin] = useState(sla?.window ?? '');
  const [exMode, setExMode] = useState<ExMode>(sla?.exclusions == null ? 'unset' : sla.exclusions.length ? 'list' : 'none');
  const [exs, setExs] = useState(() => (sla?.exclusions ?? []).map((x) => ({ label: x.label, maxDurationMinutes: x.maxDurationMinutes != null ? String(x.maxDurationMinutes) : '', noticeHours: x.noticeHours != null ? String(x.noticeHours) : '' })));
  const [consequence, setConsequence] = useState(sla?.consequence ?? '');
  const [contest, setContest] = useState(sla?.contestDeadlineDays != null ? String(sla.contestDeadlineDays) : '');
  const [decadence, setDecadence] = useState(sla?.decadenceDays != null ? String(sla.decadenceDays) : '');
  const [active, setActive] = useState(sla?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ usable: boolean; label: string | null } | null>(null);
  const unique = systems.filter((s, i) => systems.findIndex((x) => x.systemId === s.systemId) === i);

  function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!metric.trim()) er.metric = t('Scrivi che cosa si misura (es. «Disponibilità del servizio»).');
    const v = numOrNull(value);
    if (Number.isNaN(v)) er.threshold = t('La soglia è un numero (es. 99,5).');
    else if (v !== null && !unit.trim()) er.threshold = t('Indica l’unità della soglia (es. %, ms, ore).');
    else if (v === null && unit.trim()) er.threshold = t('Hai indicato l’unità ma non la soglia.');
    const cd = intOrNull(contest);
    const dd = intOrNull(decadence);
    if (Number.isNaN(cd) || (cd !== null && (cd < 1 || cd > 365))) er.contest = t('Giorni interi, da 1 a 365.');
    if (Number.isNaN(dd) || (dd !== null && (dd < 1 || dd > 3650))) er.decadence = t('Giorni interi, da 1 a 3650.');
    if (exMode === 'list' && (exs.length === 0 || exs.some((x) => !x.label.trim()))) er.exs = t('Ogni esclusione ha bisogno di una descrizione (es. «manutenzione programmata»).');
    if (exMode === 'list' && exs.some((x) => Number.isNaN(intOrNull(x.maxDurationMinutes)) || Number.isNaN(intOrNull(x.noticeHours)))) er.exs = t('Durata e preavviso delle esclusioni sono numeri interi.');
    setErrors(er);
    if (Object.keys(er).length) return;
    const full: SlaInput = {
      systemId: systemId || null,
      family,
      metric: metric.trim(),
      definition: definition.trim() || null,
      threshold: v !== null ? { value: v, unit: unit.trim(), direction } : null,
      method: method.trim() || null,
      sourceType: source,
      window: win || null,
      exclusions:
        exMode === 'unset'
          ? null
          : exMode === 'none'
            ? []
            : exs.map((x) => ({ label: x.label.trim(), ...(intOrNull(x.maxDurationMinutes) !== null ? { maxDurationMinutes: intOrNull(x.maxDurationMinutes)! } : {}), ...(intOrNull(x.noticeHours) !== null ? { noticeHours: intOrNull(x.noticeHours)! } : {}) })),
      consequence: consequence.trim() || null,
      contestDeadlineDays: cd,
      decadenceDays: dd,
    };
    const done = (r: { usable: boolean; badge: { label: string } | null }) => {
      onDone(sla ? t('Livello di servizio aggiornato.') : t('Livello di servizio registrato.'));
      setResult({ usable: r.usable, label: r.badge?.label ?? null });
    };
    if (!sla) {
      create.mutate(full, { onSuccess: done });
      return;
    }
    // In modifica si mandano solo i campi cambiati.
    const before: SlaInput = {
      systemId: sla.systemId,
      family: sla.family as SlaInput['family'],
      metric: sla.metric,
      definition: sla.definition,
      threshold: sla.threshold ? { value: sla.threshold.value, unit: sla.threshold.unit ?? '', direction: sla.threshold.direction } : null,
      method: sla.method,
      sourceType: sla.sourceType as SlaInput['sourceType'],
      window: sla.window,
      exclusions: sla.exclusions ? sla.exclusions.map((x) => ({ label: x.label, ...(x.maxDurationMinutes !== null ? { maxDurationMinutes: x.maxDurationMinutes } : {}), ...(x.noticeHours !== null ? { noticeHours: x.noticeHours } : {}) })) : null,
      consequence: sla.consequence,
      contestDeadlineDays: sla.contestDeadlineDays,
      decadenceDays: sla.decadenceDays,
    };
    const changes: Partial<SlaInput> & { active?: boolean } = Object.fromEntries(
      (Object.keys(full) as (keyof SlaInput)[]).filter((k) => JSON.stringify(full[k] ?? null) !== JSON.stringify(before[k] ?? null)).map((k) => [k, full[k]]),
    );
    if (active !== sla.active) changes.active = active;
    if (Object.keys(changes).length === 0) {
      setErrors({ form: t('Non hai cambiato niente.') });
      return;
    }
    patch.mutate(changes, { onSuccess: done });
  }

  if (result) {
    return (
      <Modal title={sla ? t('Livello aggiornato') : t('Livello registrato')} onClose={onClose}>
        <p role="status">
          {result.usable ? t('Si può usare per contestare: ha tutti gli elementi.') : `${t('Non si può ancora usare per contestare.')} ${result.label ?? ''}`}
        </p>
        <div className="dialog__actions"><button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button></div>
      </Modal>
    );
  }

  const fld = (id: string, label: string, el: ReactNode, hint?: string, err?: string) => (
    <div className="field">
      <label htmlFor={id} className="field__label">{label}</label>
      {el}
      {hint && <span className="field__hint">{hint}</span>}
      <Err msg={err} />
    </div>
  );

  return (
    <Modal
      title={sla ? t('Modifica il livello di servizio') : t('Nuovo livello di servizio')}
      description={t('Per contestare servono: che cosa si misura, come, la soglia, ogni quanto, le esclusioni, che cosa succede se non è rispettato e il termine per contestare.')}
      onClose={onClose}
      busy={m.isPending}
    >
      <form className="report-form" noValidate onSubmit={submit}>
        <div className="ven-two">
          {fld(`${b}-f`, t('Tipo'), <select id={`${b}-f`} className="select" value={family} onChange={(e) => setFamily(e.target.value as SlaInput['family'])}>{SLA_FAMILY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>)}
          {fld(`${b}-sy`, t('Per quale impiego'), <select id={`${b}-sy`} className="select" value={systemId} onChange={(e) => setSystemId(e.target.value)}><option value="">{t('Tutti gli impieghi del fornitore')}</option>{unique.map((s) => <option key={s.systemId} value={s.systemId}>{s.systemName}</option>)}</select>)}
        </div>
        {fld(`${b}-m`, t('Che cosa si misura'), <input id={`${b}-m`} className="input" maxLength={200} value={metric} onChange={(e) => setMetric(e.target.value)} />, undefined, errors.metric)}
        {fld(`${b}-d`, t('Definizione'), <textarea id={`${b}-d`} className="textarea" maxLength={2000} value={definition} onChange={(e) => setDefinition(e.target.value)} />, t('Come la definisce il contratto, in una frase.'))}
        <div className="ven-three">
          {fld(`${b}-dir`, t('Soglia'), <select id={`${b}-dir`} className="select" value={direction} onChange={(e) => setDirection(e.target.value as 'min' | 'max')}><option value="min">{t('almeno')}</option><option value="max">{t('al massimo')}</option></select>)}
          {fld(`${b}-v`, t('Valore'), <input id={`${b}-v`} className="input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />)}
          {fld(`${b}-u`, t('Unità'), <input id={`${b}-u`} className="input" maxLength={20} value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="%, ms, ore" />)}
        </div>
        <Err msg={errors.threshold} />
        <fieldset className="field choice">
          <legend className="field__label">{t('Chi lo misura')}</legend>
          <div className="choice__col">
            {SLA_SOURCE_OPTIONS.map((o) => (
              <label key={o.value} className={`choice__pill choice__pill--wide${source === o.value ? ' is-on' : ''}`}>
                <input type="radio" name={`${b}-src`} checked={source === o.value} onChange={() => setSource(o.value)} />
                {o.label}
              </label>
            ))}
          </div>
          <span className="field__hint">{t('Un livello dichiarato solo dal fornitore non basta per contestare: serve una nostra misura.')}</span>
        </fieldset>
        {fld(`${b}-me`, t('Come si misura'), <textarea id={`${b}-me`} className="textarea" maxLength={2000} value={method} onChange={(e) => setMethod(e.target.value)} />, t('Es. «sonda esterna ogni 5 minuti».'))}
        {fld(`${b}-w`, t('Ogni quanto si verifica'), <select id={`${b}-w`} className="select" value={win} onChange={(e) => setWin(e.target.value)}><option value="">{t('— non indicato —')}</option>{SLA_WINDOW_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>)}
        <fieldset className="field choice">
          <legend className="field__label">Esclusioni (periodi che non contano)</legend>
          <div className="choice__row">
            {([['unset', t('Non le conosco')], ['none', t('Nessuna esclusione')], ['list', t('Ci sono')]] as [ExMode, string][]).map(([k, l]) => (
              <label key={k} className={`choice__pill${exMode === k ? ' is-on' : ''}`}>
                <input type="radio" name={`${b}-ex`} checked={exMode === k} onChange={() => { setExMode(k); if (k === 'list' && exs.length === 0) setExs([{ label: '', maxDurationMinutes: '', noticeHours: '' }]); }} />
                {l}
              </label>
            ))}
          </div>
          {exMode === 'list' &&
            exs.map((x, i) => (
              <div key={i} className="ven-three">
                {fld(`${b}-xl${i}`, t('Che cosa'), <input id={`${b}-xl${i}`} className="input" maxLength={200} value={x.label} onChange={(e) => setExs((a) => a.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} />)}
                {fld(`${b}-xd${i}`, t('Durata massima (minuti)'), <input id={`${b}-xd${i}`} className="input" inputMode="numeric" value={x.maxDurationMinutes} onChange={(e) => setExs((a) => a.map((y, j) => (j === i ? { ...y, maxDurationMinutes: e.target.value } : y)))} />)}
                {fld(`${b}-xn${i}`, t('Preavviso (ore)'), <input id={`${b}-xn${i}`} className="input" inputMode="numeric" value={x.noticeHours} onChange={(e) => setExs((a) => a.map((y, j) => (j === i ? { ...y, noticeHours: e.target.value } : y)))} />)}
              </div>
            ))}
          {exMode === 'list' && exs.length < 20 && <div><button type="button" className="link-btn small" onClick={() => setExs((a) => [...a, { label: '', maxDurationMinutes: '', noticeHours: '' }])}>{t('Aggiungi un’esclusione')}</button></div>}
          <Err msg={errors.exs} />
        </fieldset>
        {fld(`${b}-c`, t('Se non è rispettato'), <textarea id={`${b}-c`} className="textarea" maxLength={2000} value={consequence} onChange={(e) => setConsequence(e.target.value)} />, t('Es. «penale del 5% del canone mensile».'))}
        <div className="ven-two">
          {fld(`${b}-cd`, t('Giorni per contestare'), <input id={`${b}-cd`} className="input" inputMode="numeric" value={contest} onChange={(e) => setContest(e.target.value)} />, t('Dalla fine del periodo misurato.'), errors.contest)}
          {fld(`${b}-dd`, t('Giorni di decadenza (facoltativo)'), <input id={`${b}-dd`} className="input" inputMode="numeric" value={decadence} onChange={(e) => setDecadence(e.target.value)} />, t('Oltre questo termine il diritto si perde.'), errors.decadence)}
        </div>
        {sla && (
          <label className="choice__pill choice__pill--wide">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Livello in uso (togli la spunta se non vale più)
          </label>
        )}
        {errors.form && <p className="notice" role="status">{errors.form}</p>}
        {m.isError && <p className="notice notice--warn" role="alert">{vendorError(m.error)}</p>}
        <Actions busy={m.isPending} onClose={onClose} label={sla ? t('Salva') : t('Registra il livello')} />
      </form>
    </Modal>
  );
}
