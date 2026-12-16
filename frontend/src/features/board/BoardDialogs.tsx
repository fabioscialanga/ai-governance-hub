import { useId, useState, type FormEvent } from 'react';
import {
  NATURES, useAddRequest, useApproveReport, useRecordOutcome, useReviewReport, useUpdateRequest,
  type BoardReport, type DecisionRequest, type Nature, type RequestInput,
} from '../../api/board';
import { Modal } from '../../components/Modal';
import { Choice } from '../oversight/OversightShared';
import { boardError, plusDays, todayIso } from './boardText';
import { locale, t } from '../../i18n';

const NATURE_OPTIONS = NATURES.map((n) => ({ value: n.value, label: n.label }));

/** Il board sceglie un'alternativa: motivo breve e, se serve, l'azione che ne nasce (responsabile ≠ chi verifica). */
export function DecideDialog({ r, q, alternativeKey, onClose }: { r: BoardReport; q: DecisionRequest; alternativeKey: string; onClose: () => void }) {
  const save = useRecordOutcome();
  const alt = q.alternatives.find((a) => a.key === alternativeKey);
  const owners = r.candidates?.owners ?? [];
  const verifiers = r.candidates?.verifiers ?? [];
  const ids = { why: useId(), title: useId(), owner: useId(), verifier: useId(), due: useId(), crit: useId() };
  const [why, setWhy] = useState(q.recommendation?.alternativeKey === alternativeKey ? t('Accolta la raccomandazione: ') : '');
  const [withAction, setWithAction] = useState(false);
  const [title, setTitle] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [verifierId, setVerifierId] = useState('');
  const [due, setDue] = useState(plusDays(todayIso(), 60));
  const [crit, setCrit] = useState('');
  const [err, setErr] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (why.trim().length < 10) return setErr(t('Scrivi in breve il motivo (almeno 10 caratteri).'));
    if (withAction) {
      if (title.trim().length < 5) return setErr(t('Scrivi che cosa deve succedere.'));
      if (!ownerId) return setErr(t('Indica chi ne è responsabile.'));
      if (!verifierId) return setErr(t('Indica chi verifica la chiusura.'));
      if (verifierId === ownerId) return setErr(t('Chi verifica non può essere chi esegue.'));
      if (!due || due < todayIso()) return setErr(t('Indica una scadenza da oggi in poi.'));
      if (crit.trim().length < 10) return setErr(t('Scrivi il criterio di chiusura (almeno 10 caratteri).'));
    }
    setErr(null);
    save.mutate(
      {
        requestId: q.id, outcome: 'decided', chosenAlternative: alternativeKey, rationale: why.trim(),
        actions: withAction ? [{ title: title.trim(), ownerId, verifierId, dueDate: due, closureCriterion: crit.trim() }] : [],
      },
      { onSuccess: onClose },
    );
  }
  return (
    <Modal title={t('Decisione: alternativa {key}', { key: alternativeKey })} onClose={onClose} busy={save.isPending} description={alt?.label}>
      <form onSubmit={submit} noValidate className="report-form">
        <p style={{ marginTop: 0 }}><strong>{alternativeKey}.</strong> {alt?.label}</p>
        <div className="field">
          <label htmlFor={ids.why} className="field__label">{t('Perché, in breve')}</label>
          <textarea id={ids.why} className="textarea" rows={3} value={why} onChange={(e) => setWhy(e.target.value)} />
          <span className="field__hint">{t('Resta nella storia della relazione, con il tuo nome e la data (il verbale della seduta si tiene a parte).')}</span>
        </div>
        <label className="brd-check">
          <input type="checkbox" checked={withAction} onChange={(e) => setWithAction(e.target.checked)} /> {t('Ne nasce un’azione da seguire')}
        </label>
        {withAction && (
          <div className="brd-action-form">
            <div className="field">
              <label htmlFor={ids.title} className="field__label">{t('Che cosa deve succedere')}</label>
              <input id={ids.title} className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="ovs-grid2">
              <div className="field">
                <label htmlFor={ids.owner} className="field__label">{t('Responsabile')}</label>
                <select id={ids.owner} className="select" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                  <option value="">{t('Scegli…')}</option>
                  {owners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor={ids.verifier} className="field__label">{t('Chi verifica la chiusura')}</label>
                <select id={ids.verifier} className="select" value={verifierId} onChange={(e) => setVerifierId(e.target.value)}>
                  <option value="">{t('Scegli…')}</option>
                  {verifiers.filter((p) => p.id !== ownerId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.due} className="field__label">{t('Entro il')}</label>
              <input id={ids.due} type="date" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor={ids.crit} className="field__label">{t('Quando si considera fatta')}</label>
              <input id={ids.crit} className="input" value={crit} onChange={(e) => setCrit(e.target.value)} placeholder={t('es. configurazione cambiata e prova su 20 candidature')} />
            </div>
            <p className="small muted">{t('L’azione entra nel registro unico delle azioni, con origine «decisione del vertice», e torna nella prossima relazione.')}</p>
          </div>
        )}
        {(err || save.error) && <div className="notice notice--warn" role="alert">{err ?? boardError(save.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Registrazione…') : t('Decidi {key}', { key: alternativeKey })}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DeferDialog({ q, onClose }: { q: DecisionRequest; onClose: () => void }) {
  const save = useRecordOutcome();
  const id = useId();
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (why.trim().length < 10) return setErr(t('Scrivi perché si rinvia e che cosa serve per decidere (almeno 10 caratteri).'));
    setErr(null);
    save.mutate({ requestId: q.id, outcome: 'deferred', rationale: why.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Rinvia la decisione')} onClose={onClose} busy={save.isPending} description={q.question}>
      <form onSubmit={submit} noValidate className="report-form">
        <p style={{ marginTop: 0 }}>{q.question}</p>
        <p className="small muted">{t('Un rinvio è un esito, con un motivo. Al terzo rinvio la richiesta va riesaminata. Se non si decide: {consequence}', { consequence: q.consequenceIfNotDecided.charAt(0).toLowerCase() + q.consequenceIfNotDecided.slice(1) })}</p>
        <div className="field">
          <label htmlFor={id} className="field__label">{t('Perché si rinvia')}</label>
          <textarea id={id} className="textarea" rows={3} value={why} onChange={(e) => setWhy(e.target.value)} />
        </div>
        {(err || save.error) && <div className="notice notice--warn" role="alert">{err ?? boardError(save.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Registrazione…') : t('Rinvia')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ApproveDialog({ r, onClose }: { r: BoardReport; onClose: () => void }) {
  const save = useApproveReport(r.id);
  const id = useId();
  const [note, setNote] = useState('');
  return (
    <Modal title={t('Approva la relazione')} onClose={onClose} busy={save.isPending} description={t('La versione inviata resta com’è, con la data.')}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate({ note: note.trim() || undefined }, { onSuccess: onClose }); }} noValidate className="report-form">
        <p style={{ marginTop: 0 }}>
          {t('Approvi la relazione per la seduta del {date} nella versione {n}. Le decisioni registrate e le azioni che ne nascono restano agli atti; la relazione non cambia più.', {
            date: new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${r.meetingDate}T12:00:00Z`)),
            n: r.version?.number ?? 1,
          })}
        </p>
        <div className="field">
          <label htmlFor={id} className="field__label">{t('Nota (facoltativa)')}</label>
          <textarea id={id} className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {save.error && <div className="notice notice--warn" role="alert">{boardError(save.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Approvazione…') : t('Approva')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ReturnDialog({ r, onClose }: { r: BoardReport; onClose: () => void }) {
  const save = useReviewReport(r.id);
  const id = useId();
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (why.trim().length < 10) return setErr(t('Scrivi che cosa va corretto (almeno 10 caratteri).'));
    setErr(null);
    save.mutate({ decision: 'return', rationale: why.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Rimanda a {name}', { name: r.preparedByName ?? t('chi prepara') })} onClose={onClose} busy={save.isPending} description={t('La relazione torna in preparazione con le tue osservazioni.')}>
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={id} className="field__label">{t('Che cosa va corretto')}</label>
          <textarea id={id} className="textarea" rows={4} value={why} onChange={(e) => setWhy(e.target.value)} />
        </div>
        {(err || save.error) && <div className="notice notice--warn" role="alert">{err ?? boardError(save.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Invio…') : t('Rimanda')}</button>
        </div>
      </form>
    </Modal>
  );
}

type AltDraft = { label: string; cost: string; risksAccepted: string; consequences: string };
const emptyAlt = (): AltDraft => ({ label: '', cost: '', risksAccepted: '', consequences: '' });

/** Scheda di una decisione richiesta (§2.4): ogni campo è obbligatorio, «non fare nulla» può essere un'alternativa. */
export function RequestEditor({ r, q, onClose }: { r: BoardReport; q: DecisionRequest | null; onClose: () => void }) {
  const add = useAddRequest(r.id);
  const update = useUpdateRequest();
  const busy = add.isPending || update.isPending;
  const base = useId();
  const [question, setQuestion] = useState(q?.question ?? '');
  const [context, setContext] = useState(q?.context ?? '');
  const [contextNature, setContextNature] = useState<Nature>((q?.contextNature as Nature) || 'fact');
  const [alts, setAlts] = useState<AltDraft[]>(q?.alternatives.length ? q.alternatives.map((a) => ({ label: a.label, cost: a.cost ?? '', risksAccepted: a.risksAccepted ?? '', consequences: a.consequences })) : [emptyAlt(), emptyAlt()]);
  const [recKey, setRecKey] = useState(q?.recommendation?.alternativeKey ?? '');
  const [recWhy, setRecWhy] = useState(q?.recommendation?.rationale ?? '');
  const [resources, setResources] = useState(q?.resources ?? '');
  const [resourcesNature, setResourcesNature] = useState<Nature>((q?.resourcesNature as Nature) || 'estimate');
  const [ifNot, setIfNot] = useState(q?.consequenceIfNotDecided ?? '');
  const [decideBy, setDecideBy] = useState(q?.decideBy ?? r.meetingDate);
  const [err, setErr] = useState<string | null>(null);
  const keyOf = (i: number) => String.fromCharCode(65 + i);
  const setAlt = (i: number, k: keyof AltDraft, v: string) => setAlts((xs) => xs.map((a, j) => (j === i ? { ...a, [k]: v } : a)));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (question.trim().length < 10) return setErr(t('Scrivi che cosa si chiede di decidere (almeno 10 caratteri).'));
    if (context.trim().length < 10) return setErr(t('Spiega perché ora (almeno 10 caratteri).'));
    const bad = alts.findIndex((a) => a.label.trim().length < 3 || a.consequences.trim().length < 3);
    if (bad >= 0) return setErr(t('Completa l’alternativa {key}: che cosa si fa e con quali conseguenze.', { key: keyOf(bad) }));
    if (!recKey || !alts[recKey.charCodeAt(0) - 65]) return setErr(t('Indica quale alternativa raccomandi.'));
    if (recWhy.trim().length < 10) return setErr(t('Spiega la raccomandazione (almeno 10 caratteri).'));
    if (resources.trim().length < 2) return setErr(t('Indica le risorse necessarie («nessuna» è una risposta).'));
    if (ifNot.trim().length < 10) return setErr(t('Scrivi che cosa succede se non si decide.'));
    if (!decideBy || decideBy < r.meetingDate) return setErr(t('Il termine non può venire prima della seduta.'));
    setErr(null);
    const body: RequestInput = {
      question: question.trim(), context: context.trim(), contextNature,
      alternatives: alts.map((a) => ({ label: a.label.trim(), consequences: a.consequences.trim(), ...(a.cost.trim() ? { cost: a.cost.trim() } : {}), ...(a.risksAccepted.trim() ? { risksAccepted: a.risksAccepted.trim() } : {}) })),
      recommendation: { alternativeKey: recKey, rationale: recWhy.trim() }, resources: resources.trim(), resourcesNature, consequenceIfNotDecided: ifNot.trim(), decideBy,
    };
    if (q) update.mutate({ id: q.id, ...body }, { onSuccess: onClose });
    else add.mutate(body, { onSuccess: onClose });
  }

  return (
    <Modal title={q ? t('Modifica la decisione richiesta') : t('Nuova decisione richiesta')} onClose={onClose} busy={busy} description={t('Il vertice decide tra alternative chiare, con costi, rischi e una raccomandazione.')}>
      <form onSubmit={submit} noValidate className="report-form brd-req-form">
        <div className="field">
          <label htmlFor={`${base}-q`} className="field__label">{t('Che cosa si chiede di decidere')}</label>
          <textarea id={`${base}-q`} className="textarea" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${base}-c`} className="field__label">{t('Perché ora')}</label>
          <textarea id={`${base}-c`} className="textarea" rows={3} value={context} onChange={(e) => setContext(e.target.value)} />
        </div>
        <Choice legend={t('Il «perché ora» è')} options={NATURE_OPTIONS} value={contextNature} onChange={setContextNature} name={`${base}-cn`} />
        <fieldset className="brd-alts-edit">
          <legend className="field__label">{t('Alternative (da due a quattro)')}</legend>
          {alts.map((a, i) => (
            <div key={i} className="brd-alt-edit">
              <div className="brd-alt-edit__head">
                <strong>{keyOf(i)}</strong>
                {alts.length > 2 && <button type="button" className="link-btn" onClick={() => { setAlts((xs) => xs.filter((_, j) => j !== i)); if (recKey === keyOf(i)) setRecKey(''); }}>{t('Togli l’alternativa {key}', { key: keyOf(i) })}</button>}
              </div>
              <div className="field">
                <label htmlFor={`${base}-a${i}`} className="field__label">{t('Che cosa si fa')}</label>
                <input id={`${base}-a${i}`} className="input" value={a.label} onChange={(e) => setAlt(i, 'label', e.target.value)} />
              </div>
              <div className="ovs-grid2">
                <div className="field">
                  <label htmlFor={`${base}-a${i}c`} className="field__label">{t('Costo')}</label>
                  <input id={`${base}-a${i}c`} className="input" value={a.cost} onChange={(e) => setAlt(i, 'cost', e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor={`${base}-a${i}r`} className="field__label">{t('Rischi che si accettano')}</label>
                  <input id={`${base}-a${i}r`} className="input" value={a.risksAccepted} onChange={(e) => setAlt(i, 'risksAccepted', e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor={`${base}-a${i}k`} className="field__label">{t('Conseguenze')}</label>
                <input id={`${base}-a${i}k`} className="input" value={a.consequences} onChange={(e) => setAlt(i, 'consequences', e.target.value)} />
              </div>
            </div>
          ))}
          {alts.length < 4 && <button type="button" className="btn btn--sm" onClick={() => setAlts((xs) => [...xs, emptyAlt()])}>{t('+ Aggiungi un’alternativa')}</button>}
        </fieldset>
        <Choice legend={t('Raccomandi')} options={alts.map((_, i) => ({ value: keyOf(i), label: t('Alternativa {key}', { key: keyOf(i) }) }))} value={recKey || null} onChange={setRecKey} name={`${base}-rec`} />
        <div className="field">
          <label htmlFor={`${base}-rw`} className="field__label">{t('Perché la raccomandi')}</label>
          <textarea id={`${base}-rw`} className="textarea" rows={2} value={recWhy} onChange={(e) => setRecWhy(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${base}-res`} className="field__label">{t('Risorse necessarie')}</label>
          <input id={`${base}-res`} className="input" value={resources} onChange={(e) => setResources(e.target.value)} placeholder={t('es. circa 10 giornate interne')} />
        </div>
        <Choice legend={t('Le risorse sono')} options={NATURE_OPTIONS} value={resourcesNature} onChange={setResourcesNature} name={`${base}-rn`} />
        <div className="field">
          <label htmlFor={`${base}-if`} className="field__label">{t('Che cosa succede se non si decide')}</label>
          <textarea id={`${base}-if`} className="textarea" rows={2} value={ifNot} onChange={(e) => setIfNot(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${base}-by`} className="field__label">{t('Decidere entro')}</label>
          <input id={`${base}-by`} type="date" className="input" value={decideBy} min={r.meetingDate} onChange={(e) => setDecideBy(e.target.value)} />
          <span className="field__hint">{t('Non prima della seduta.')}</span>
        </div>
        {(err || add.error || update.error) && <div className="notice notice--warn" role="alert">{err ?? boardError(add.error ?? update.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Salvataggio…') : q ? t('Salva le modifiche') : t('Aggiungi la richiesta')}</button>
        </div>
      </form>
    </Modal>
  );
}
