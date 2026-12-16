import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, errorMessage } from '../../api/client';
import { useShortNameOf, useSystems, useTask } from '../../api/hooks';
import { usePeople } from '../../api/incidents';
import { useAddAssessment, useAddPersonRole, useClosePerson, useGrantConditions, useLinkPersonUser, useReviewQualification, useRoleProfiles, type PersonRole } from '../../api/people';
import { Modal } from '../../components/Modal';
import { MIN_RATIONALE, RationaleDialog } from '../../components/RationaleDialog';
import { Loading } from '../../components/States';
import { BASIS_TEXT, EMPLOYMENT_TEXT, EVIDENCE_TEXT, METHOD_TEXT } from './peopleText';
import { locale, t } from '../../i18n';

/** Errori del presidio in parole semplici; per la scheda di rilevazione elenca che cosa manca. */
export function peopleError(err: unknown): ReactNode {
  if (err instanceof ApiError) {
    const missing = Array.isArray(err.details.missing) ? (err.details.missing as unknown[]).map(String) : [];
    if (err.code === 'WORKER_DATA_COLLECTION_MISSING' || err.code === 'COLLECTION_INCOMPLETE') {
      return (
        <>
          <strong>{err.code === 'COLLECTION_INCOMPLETE' ? t('La scheda non si può ancora firmare.') : t('Non si possono ancora registrare dati sulle persone: manca la scheda di rilevazione attiva.')}</strong>
          {missing.length > 0 && (
            <ul className="plain-list" style={{ marginTop: 6 }}>
              {missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          {typeof err.details.collectionId === 'string' && (
            <div style={{ marginTop: 6 }}>
              <Link to={`/persone/scheda/${err.details.collectionId}`}>{t('Apri la scheda')}</Link>
            </div>
          )}
        </>
      );
    }
    if (err.code === 'SEGREGATION_OF_DUTIES') return <strong>{err.message.endsWith('.') ? err.message : `${err.message}.`}</strong>;
    if (err.code === 'METHOD_NOT_ALLOWED_FOR_ROLE') {
      const allowed = Array.isArray(err.details.allowedMethods) ? (err.details.allowedMethods as string[]).map((m) => METHOD_TEXT[m] ?? m).join(', ') : '';
      return `${t('Questo metodo non vale per questo ruolo')}${allowed ? t(': per questo ruolo valgono {list}', { list: allowed }) : ''}. ${t('Se la verifica non è superata si registra comunque come tentativo.')}`;
    }
    if (err.code === 'ALREADY_IN_POPULATION') return t('Questa persona ha già questo ruolo su questo impiego.');
    if (err.code === 'SELF_ASSESSMENT_NOT_ADMITTED') return t('L’autovalutazione non vale come verifica: serve una prova condotta da un’altra persona.');
  }
  return errorMessage(err);
}

const today = () => new Date().toISOString().slice(0, 10);

export function AssessmentDialog({ row, onClose, onDone }: { row: PersonRole; onClose: () => void; onDone: (m: string) => void }) {
  const sn = useShortNameOf();
  const roles = useRoleProfiles();
  const people = usePeople('action_owner');
  const add = useAddAssessment(row.id);
  const ids = { m: useId(), d: useId(), e: useId(), a: useId(), r: useId(), p: useId() };
  const allowed = roles.data?.find((r) => r.id === row.roleProfileId)?.allowedMethods ?? Object.keys(METHOD_TEXT);
  const [method, setMethod] = useState('');
  const [on, setOn] = useState(today());
  const [passed, setPassed] = useState<'yes' | 'no' | ''>('');
  const [evidence, setEvidence] = useState('');
  const [assessor, setAssessor] = useState('');
  const [doc, setDoc] = useState('');
  const [err, setErr] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!method) return setErr(t('Scegli come è stata verificata la competenza.'));
    if (!passed) return setErr(t('Indica se la verifica è superata.'));
    if (!evidence) return setErr(t('Indica il tipo di prova.'));
    if (!assessor) return setErr(t('Indica chi ha condotto la verifica.'));
    if (['internal_documented_test', 'attestation_after_verification'].includes(evidence) && !doc.trim()) return setErr(t('Per questo tipo di prova indica il riferimento del documento (es. numero del verbale).'));
    setErr(null);
    add.mutate(
      { method, assessedOn: on, passed: passed === 'yes', evidenceKind: evidence, assessorUserId: assessor, ...(doc.trim() ? { documentReference: doc.trim() } : {}) },
      {
        onSuccess: (r) =>
          onDone(
            !r.passed
              ? t('Verifica non superata registrata come tentativo: la qualificazione non cambia.')
              : r.confirmation === 'pending' && r.confirmationKind === 'witness'
                ? t('Verifica registrata. Chi l’ha condotta l’ha anche registrata: ora un testimone di HR o il CAIO deve confermarla (la trova nelle sue attività); poi si decide la concessione.')
              : r.confirmation === 'pending'
                ? t('Verifica registrata. Ora {name} deve confermare di averla condotta (la trova nelle sue attività); poi un’altra persona decide se concedere la qualificazione.', { name: people.data?.find((p) => p.id === assessor)?.name ?? t('chi l’ha condotta') })
                : t('Verifica registrata. Ora un’altra persona decide se concedere la qualificazione: la trova nelle sue attività.'),
          ),
      },
    );
  }

  return (
    <Modal title={t('Registra la verifica')} description={`${row.pseudonym}${row.displayName ? ` · ${row.displayName}` : ''} — ${row.roleName}${row.systemName ? t(' su {system}', { system: sn(row.systemId, row.systemName, row.systemShortName) }) : ''}`} onClose={onClose} busy={add.isPending}>
      <form className="report-form" onSubmit={submit} noValidate>
        <p className="notice">{t('L’autovalutazione e l’attestato di sola frequenza non valgono come prova.')}</p>
        <fieldset className="field choice">
          <legend className="field__label">{t('Come è stata verificata la competenza?')}</legend>
          <div className="choice__col">
            {Object.entries(METHOD_TEXT).map(([k, label]) => {
              const ok = allowed.includes(k);
              return (
                <label key={k} className={`choice__pill choice__pill--wide${method === k ? ' is-on' : ''}`}>
                  <input type="radio" name={ids.m} value={k} checked={method === k} disabled={!ok} onChange={() => setMethod(k)} />
                  <span>
                    {label}
                    {!ok && <span className="choice__example">{t('Non vale per questo ruolo')}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="form-row">
          <div className="field">
            <label htmlFor={ids.d} className="field__label">{t('Quando')}</label>
            <input id={ids.d} className="input" type="date" max={today()} value={on} onChange={(e) => setOn(e.target.value)} />
          </div>
          <fieldset className="field choice">
            <legend className="field__label">{t('Esito')}</legend>
            <div className="choice__row">
              <label className={`choice__pill${passed === 'yes' ? ' is-on' : ''}`}>
                <input type="radio" name={ids.p} checked={passed === 'yes'} onChange={() => setPassed('yes')} /> {t('Superata')}
              </label>
              <label className={`choice__pill${passed === 'no' ? ' is-on' : ''}`}>
                <input type="radio" name={ids.p} checked={passed === 'no'} onChange={() => setPassed('no')} /> {t('Non superata')}
              </label>
            </div>
          </fieldset>
        </div>
        <div className="field">
          <label htmlFor={ids.e} className="field__label">{t('Che prova c’è')}</label>
          <select id={ids.e} className="select" value={evidence} onChange={(e) => setEvidence(e.target.value)}>
            <option value="">{t('— scegli —')}</option>
            {Object.entries(EVIDENCE_TEXT).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
                {v.admitted ? '' : t(' (non vale come prova)')}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.r} className="field__label">{t('Riferimento del documento')}</label>
          <input id={ids.r} className="input" placeholder={t('es. Verbale prova pratica 12/2026')} value={doc} onChange={(e) => setDoc(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.a} className="field__label">{t('Chi ha condotto la verifica')}</label>
          <select id={ids.a} className="select" value={assessor} onChange={(e) => setAssessor(e.target.value)}>
            <option value="">{t('— scegli —')}</option>
            {(people.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <span className="field__hint">{t('Non può essere la persona verificata.')}</span>
        </div>
        {(err || add.isError) && <div className="notice notice--warn" role="alert">{err ?? peopleError(add.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={add.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={add.isPending}>{add.isPending ? t('Invio…') : t('Registra la verifica')}</button>
        </div>
      </form>
    </Modal>
  );
}

export const INDEPENDENCE_LOST_TEXT = t('La qualificazione non conta più: chi ha verificato, registrato, confermato o concesso non risulta più indipendente dalla persona (per esempio è diventato responsabile dell’impiego, o risulta essere la persona stessa). Il motivo preciso è nell’attività di riesame.');

type IdentityChoice = 'user' | 'declared' | 'later' | null;

/** Utenti con una parola del nome in comune: si propongono per primi (aiuto, non decisione). */
function similarFirst<T extends { name: string }>(users: T[], name: string): { list: T[]; similar: Set<string> } {
  const words = (n: string) => n.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^a-z]+/).filter((w) => w.length > 2);
  const mine = new Set(words(name));
  const similar = new Set(users.filter((u) => words(u.name).some((w) => mine.has(w))).map((u) => u.name));
  return { list: [...users].sort((a, b) => Number(similar.has(b.name)) - Number(similar.has(a.name))), similar };
}

/**
 * «Chi è questa persona?» (mvp3-0.4.0, passo 1 della sequenza): è un utente della piattaforma (si collega) oppure no.
 * Si sceglie una volta sola: dopo non si cambia, si chiude la persona e se ne inserisce una nuova.
 */
function IdentityFields({ name, choice, setChoice, userId, setUserId, allowLater }: { name: string; choice: IdentityChoice; setChoice: (c: IdentityChoice) => void; userId: string; setUserId: (id: string) => void; allowLater: boolean }) {
  const people = usePeople('action_owner');
  const ids = { g: useId(), who: useId() };
  const { list, similar } = similarFirst(people.data ?? [], name);
  return (
    <fieldset className="field choice identity-fields">
      <legend className="field__label">{t('Chi è questa persona?')}</legend>
      <p className="field__hint" style={{ marginTop: 0 }}>
        {t('Serve prima di ogni verifica: impedisce che qualcuno verifichi o qualifichi sé stesso con un altro nome. Si sceglie una volta sola.')}
      </p>
      <div className="choice__col">
        <label className={`choice__pill choice__pill--wide${choice === 'user' ? ' is-on' : ''}`}>
          <input type="radio" name={ids.g} checked={choice === 'user'} onChange={() => { setChoice('user'); const m = list.filter((u) => similar.has(u.name)); if (m.length === 1 && !userId) setUserId(m[0].id); }} />
          <span>{t('È un utente della piattaforma')}<span className="choice__example">{t('La colleghi al suo utente: vedrà le sue qualificazioni e riceverà un avviso per contestarlo se non è lei.')}</span></span>
        </label>
        {choice === 'user' && (
          <div className="field" style={{ marginLeft: 28 }}>
            <label htmlFor={ids.who} className="field__label">{t('Quale utente')}</label>
            <select id={ids.who} className="select" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">{t('— scegli —')}</option>
              {list.map((u) => (
                <option key={u.id} value={u.id}>{u.name}{similar.has(u.name) ? t(' — nome simile') : ''}</option>
              ))}
            </select>
          </div>
        )}
        <label className={`choice__pill choice__pill--wide${choice === 'declared' ? ' is-on' : ''}`}>
          <input type="radio" name={ids.g} checked={choice === 'declared'} onChange={() => setChoice('declared')} />
          <span>{t('Non è un utente della piattaforma')}<span className="choice__example">{t('Per esempio un collaboratore esterno senza accesso. Se chi conduce una sua verifica la registra da sé, la conferma un testimone.')}</span></span>
        </label>
        {allowLater && (
          <label className={`choice__pill choice__pill--wide${choice === 'later' ? ' is-on' : ''}`}>
            <input type="radio" name={ids.g} checked={choice === 'later'} onChange={() => setChoice('later')} />
            <span>{t('Lo chiarisco dopo')}<span className="choice__example">{t('Finché non lo chiarisci non si può registrare nessuna verifica.')}</span></span>
          </label>
        )}
      </div>
    </fieldset>
  );
}

/** Esito del collegamento in parole semplici. */
function linkMessage(r: { mode?: string; identity?: string; secondTaskId?: string | null }, userName: string): string {
  if (r.identity === 'declared') return t('Identità chiarita: non è un utente della piattaforma. Ora si può registrare la verifica.');
  if (r.mode === 'proposal' || r.identity === 'pending_link')
    return `${t('Il nome non corrisponde: il collegamento vale solo dopo che {name} conferma di essere questa persona', { name: userName })}${r.secondTaskId ? t(' e una seconda persona (CAIO o Compliance) lo approva') : ''}. ${t('Fino ad allora non si registrano verifiche.')}`;
  return t('Identità chiarita: collegata a {name}, che riceve un avviso per contestarlo se non è lei. Ora si può registrare la verifica.', { name: userName });
}

/** Proposta di collegamento con un nome diverso (409 LINK_NAME_MISMATCH → conferma esplicita). */
function MismatchBox({ userName, pending, onPropose }: { userName: string; pending: boolean; onPropose: () => void }) {
  return (
    <div className="notice" role="alert">
      <p style={{ marginTop: 0 }}>
        {t('Il nome di {name} non corrisponde a quello della persona. Puoi proporre comunque il collegamento: vale solo dopo che {name} conferma di essere questa persona.', { name: userName })}
      </p>
      <button type="button" className="btn btn--sm" disabled={pending} onClick={onPropose}>
        {t('Proponi il collegamento a {name}', { name: userName })}
      </button>
    </div>
  );
}

/** Passo 1 dalla riga: «Chiarisci chi è». */
export function IdentityDialog({ row, onClose, onDone }: { row: PersonRole; onClose: () => void; onDone: (m: string) => void }) {
  const link = useLinkPersonUser();
  const people = usePeople('action_owner');
  const ids = { why: useId() };
  const [choice, setChoice] = useState<IdentityChoice>(null);
  const [userId, setUserId] = useState('');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const userName = people.data?.find((u) => u.id === userId)?.name ?? t('l’utente');
  const mismatch = link.error instanceof ApiError && link.error.code === 'LINK_NAME_MISMATCH' ? String(link.error.details.userName ?? userName) : null;
  function send(confirmMismatch = false) {
    link.mutate({ personId: row.personId!, userId: choice === 'user' ? userId : null, rationale: why.trim(), confirmMismatch }, { onSuccess: (r) => onDone(linkMessage(r, userName)) });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!choice) return setErr(t('Scegli se è un utente della piattaforma o no.'));
    if (choice === 'user' && !userId) return setErr(t('Scegli l’utente che è questa persona.'));
    if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi come l’hai verificato (almeno {min} caratteri).', { min: MIN_RATIONALE }));
    setErr(null);
    send();
  }
  return (
    <Modal title={t('Chiarisci chi è')} description={`${row.pseudonym}${row.displayName ? ` · ${row.displayName}` : ''} — ${t('passo 1 di 4: prima di qualsiasi verifica')}`} onClose={onClose} busy={link.isPending}>
      {!row.personId ? (
        <p className="notice">{t('Lo chiarisce HR.')}</p>
      ) : (
        <form className="report-form" onSubmit={submit} noValidate>
          <IdentityFields name={row.displayName ?? ''} choice={choice} setChoice={(c) => { link.reset(); setChoice(c); }} userId={userId} setUserId={(v) => { link.reset(); setUserId(v); }} allowLater={false} />
          <div className="field">
            <label htmlFor={ids.why} className="field__label">{t('Come l’hai verificato')}</label>
            <textarea id={ids.why} className="textarea" value={why} onChange={(e) => setWhy(e.target.value)} placeholder={choice === 'declared' ? t('Es. collaboratore esterno senza accesso alla piattaforma') : t('Es. stessa matricola nell’anagrafica del personale')} />
          </div>
          {mismatch ? (
            <MismatchBox userName={mismatch} pending={link.isPending} onPropose={() => send(true)} />
          ) : (
            (err || link.isError) && <div className="notice notice--warn" role="alert">{err ?? peopleError(link.error)}</div>
          )}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={onClose} disabled={link.isPending}>{t('Annulla')}</button>
            {!mismatch && <button type="submit" className="btn btn--primary" disabled={link.isPending}>{link.isPending ? t('Registrazione…') : t('Registra chi è')}</button>}
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Identità sbagliata: si chiude la persona (non si ricollega). Con qualificazioni vive decide una seconda persona. */
export function ClosePersonDialog({ row, onClose, onDone }: { row: PersonRole; onClose: () => void; onDone: (m: string) => void }) {
  const close = useClosePerson();
  return (
    <RationaleDialog
      title={t('Identità sbagliata: chiudi la persona')}
      description={`${row.pseudonym}${row.displayName ? ` · ${row.displayName}` : ''}. ${t('L’identità non si cambia: la persona si chiude (ruoli terminati, qualificazioni revocate) e poi la inserisci di nuovo con l’identità corretta. Se ha qualificazioni valide, decide una seconda persona (CAIO o Compliance).')}`}
      confirmLabel={t('Chiudi la persona')}
      danger
      pending={close.isPending}
      serverError={close.isError ? peopleError(close.error) : undefined}
      onClose={onClose}
      onSubmit={(rationale) =>
        close.mutate(
          { personId: row.personId!, rationale },
          { onSuccess: (r) => onDone(r.closed ? t('{code} chiusa. Inseriscila di nuovo con l’identità corretta.', { code: row.pseudonym }) : t('Richiesta inviata: ha qualificazioni valide, quindi la chiusura la decide una seconda persona (CAIO o Compliance). Fino ad allora resta com’è.')) },
        )
      }
    />
  );
}

/** «Concedi» (passo 4): condizioni e decisione; se la decide un’altra persona lo dice. */
const NEW_ASSESSMENT = new Set(['assessment_passed', 'evidence_admitted', 'validity_in_future', 'assessment_independent']);

export function GrantDialog({ row, onClose }: { row: PersonRole; onClose: () => void }) {
  const sn = useShortNameOf();
  const gc = useGrantConditions(row.id);
  const task = useTask(gc.data?.taskId ?? undefined);
  const conf = useTask(gc.data?.confirmationTaskId ?? undefined);
  const unmet = (gc.data?.conditions ?? []).filter((c) => !c.satisfied);
  const identity = unmet.find((c) => c.key === 'identity_clarified');
  const waitingConfirm = unmet.some((c) => c.key === 'assessment_confirmed');
  const needNew = unmet.filter((c) => NEW_ASSESSMENT.has(c.key));
  const others = unmet.filter((c) => !NEW_ASSESSMENT.has(c.key) && c.key !== 'assessment_confirmed' && c.key !== 'identity_clarified');
  const canDecide = !!task.data?.allowedActions.includes('approve');
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  // i fatti si rileggono dal server (useTask): chi ha condotto, registrato, l'identità
  const facts = (task.data?.facts ?? []).filter((f) => ['Verifica', 'Condotta da', 'Registrata da', 'Nota', 'Identità', 'Assessment', 'Conducted by', 'Recorded by', 'Note', 'Identity'].includes(f.label)); // i18n-ok (etichette del server)
  return (
    <Modal title={t('Concedere la qualificazione')} description={`${row.pseudonym}${row.displayName ? ` · ${row.displayName}` : ''} — ${row.roleName}${row.systemName ? t(' su {system}', { system: sn(row.systemId, row.systemName, row.systemShortName) }) : ''}`} onClose={onClose}>
      {gc.isPending ? (
        <Loading lines={3} />
      ) : gc.isError ? (
        <p className="notice notice--warn">{peopleError(gc.error)}</p>
      ) : gc.data.conditions.length === 0 ? (
        <p className="notice">{t('Non c’è una verifica valida per questo ruolo: prima va registrata una verifica.')}</p>
      ) : (
        <>
          {facts.length > 0 && (
            <dl className="grant-facts" aria-label={t('La verifica')}>
              {facts.map((f) => (
                <div key={f.label} className={f.label === 'Nota' || f.label === 'Note' ? 'grant-facts__note' : undefined}>
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {identity && <p className="notice notice--warn">{t('Prima va chiarito chi è la persona (passo 1): {detail}.', { detail: identity.detail ?? lower(identity.label) })}</p>}
          {waitingConfirm && (
            <p className="notice">
              {conf.data?.facts.some((f) => f.label === 'Condotta e registrata da' || f.label === 'Conducted and recorded by')
                ? `${t('Si aspetta la conferma di {name}: la verifica l’ha condotta e registrata la stessa persona, quindi serve un secondo sguardo.', { name: conf.data.assigneeName ?? t('un testimone (HR o CAIO)') })} `
                : `${t('Si aspetta la conferma di {name}: deve dire di averla fatta davvero.', { name: conf.data?.assigneeName ?? t('chi ha condotto la verifica') })} `}
              {t('La richiesta è nelle sue attività.')}
            </p>
          )}
          {needNew.length > 0 && (
            <p className="notice notice--warn">
              {needNew.some((c) => c.key === 'assessment_independent')
                ? t('La verifica non è indipendente: tra chi ha verificato, registrato, confermato o concede c’è chi risulta essere la persona stessa. Serve una nuova verifica condotta da un’altra persona.')
                : t('Non si può concedere con questa verifica: {list}. Registra una nuova verifica con una prova ammessa.', { list: needNew.map((c) => lower(c.label)).join('; ') })}
            </p>
          )}
          {others.length > 0 && <p className="notice notice--warn">{t('Manca ancora: {list}.', { list: others.map((c) => (c.detail ? `${lower(c.label)} (${c.detail})` : lower(c.label))).join('; ') })}</p>}
          <details className="collapsible" open={unmet.length === 0}>
            <summary>{t('Le condizioni per concedere ({count} di {total})', { count: gc.data.conditions.length - unmet.length, total: gc.data.conditions.length })}</summary>
            <ul className="conds__list">
              {gc.data.conditions.map((c) => (
                <li key={c.key} className={`cond${c.satisfied ? '' : ' cond--missing'}`}>
                  <span aria-hidden="true">{c.satisfied ? '✓' : '✗'}</span> {c.label}
                  {c.detail && <div className="small">{c.detail}</div>}
                </li>
              ))}
            </ul>
          </details>
          {unmet.length === 0 && gc.data.validUntil && (
            <p className="small">{t('Se concessa, vale fino al {date}.', { date: new Date(gc.data.validUntil).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }) })}</p>
          )}
          {gc.data.taskId && !canDecide && (task.data || task.isError) && (
            <p className="notice">
              {t('La concessione la decide {name}: chi ha registrato o condotto la verifica, o è stato verificato, non può concederla.', { name: task.data?.assigneeName ?? t('un’altra persona di HR o il CAIO') })}
            </p>
          )}
        </>
      )}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button>
        {gc.data?.taskId && canDecide && (
          <Link className={`btn${unmet.length ? '' : ' btn--primary'}`} to={`/attivita/${gc.data.taskId}`}>
            {t('Apri la decisione')}
          </Link>
        )}
      </div>
    </Modal>
  );
}

export function ReviewDialog({ row, onClose, onDone }: { row: PersonRole; onClose: () => void; onDone: (m: string) => void }) {
  const review = useReviewQualification();
  const n = useId();
  const [outcome, setOutcome] = useState<'confirmed' | 'reassess' | 'revoked' | ''>('');
  // mvp3-0.4.0: un riesame per indipendenza persa non si chiude con «resta valida» (servono nuova verifica o revoca)
  const lost = row.qualification?.reviewTrigger === 'independence_lost';
  return (
    <RationaleDialog
      title={t('Chiudi il riesame')}
      description={
        lost
          ? `${row.pseudonym} — ${row.roleName}. ${row.qualification?.reviewReason ? t('La qualificazione non conta più: {reason}.', { reason: row.qualification.reviewReason.replace(/\.$/, '') }) : INDEPENDENCE_LOST_TEXT} ${t('Non può restare valida così: scegli una nuova verifica o la revoca.')}`
          : `${row.pseudonym} — ${row.roleName}. ${t('Finché il riesame è aperto la qualificazione non conta.')}`
      }
      confirmLabel={t('Registra l’esito')}
      pending={review.isPending}
      serverError={review.isError ? peopleError(review.error) : undefined}
      validateExtra={() => (outcome ? null : t('Scegli l’esito.'))}
      onClose={onClose}
      onSubmit={(rationale) =>
        row.qualification?.id &&
        review.mutate({ id: row.qualification.id, outcome: outcome as 'confirmed', rationale }, { onSuccess: () => onDone(t('Esito del riesame registrato.')) })
      }
    >
      <fieldset className="field choice">
        <legend className="field__label">{t('Com’è andato il riesame?')}</legend>
        <div className="choice__col">
          {[
            ...(lost ? [] : [['confirmed', t('La qualificazione resta valida')]]),
            ['reassess', t('Serve una nuova verifica (intanto non conta)')],
            ['revoked', t('La qualificazione è revocata')],
          ].map(([k, l]) => (
            <label key={k} className="check">
              <input type="radio" name={n} checked={outcome === k} onChange={() => setOutcome(k as 'confirmed')} /> {l}
            </label>
          ))}
        </div>
      </fieldset>
    </RationaleDialog>
  );
}

export function AddPersonDialog({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const roles = useRoleProfiles();
  const systems = useSystems();
  const add = useAddPersonRole();
  const ids = { n: useId(), t: useId(), v: useId(), r: useId(), s: useId(), b: useId(), w: useId() };
  const [name, setName] = useState('');
  const [type, setType] = useState('employee');
  const [vendor, setVendor] = useState('');
  const [role, setRole] = useState('');
  const [system, setSystem] = useState('');
  const [basis, setBasis] = useState('activity');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  // mvp3-0.4.0: «Chi è questa persona?» fa parte dell'inserimento (passo 1 della sequenza)
  const [choice, setChoice] = useState<IdentityChoice>(null);
  const [userId, setUserId] = useState('');
  const [created, setCreated] = useState<PersonRole | null>(null);
  const link = useLinkPersonUser();
  const people = usePeople('action_owner');
  const userName = people.data?.find((u) => u.id === userId)?.name ?? t('l’utente');
  const mismatch = link.error instanceof ApiError && link.error.code === 'LINK_NAME_MISMATCH' ? String(link.error.details.userName ?? userName) : null;

  function resolve(r: PersonRole, confirmMismatch = false) {
    if (choice === 'later' || !r.personId) return onDone(t('{code} aggiunta. Prossimo passo: chiarire chi è (dalla sua riga), poi la verifica.', { code: r.pseudonym }));
    link.mutate(
      { personId: r.personId, userId: choice === 'user' ? userId : null, rationale: `All’inserimento: ${why.trim()}`, // i18n-ok (motivo salvato nel registro)
      confirmMismatch },
      { onSuccess: (x) => onDone(`${t('{code} aggiunta.', { code: r.pseudonym })} ${linkMessage(x, userName)}`) },
    );
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (created) return resolve(created);
    if (!name.trim()) return setErr(t('Scrivi il nome della persona.'));
    if (!role) return setErr(t('Scegli il ruolo rispetto ai sistemi AI.'));
    if (!choice) return setErr(t('Indica chi è questa persona: un utente della piattaforma, non un utente, oppure «lo chiarisco dopo».'));
    if (choice === 'user' && !userId) return setErr(t('Scegli l’utente che è questa persona.'));
    if (why.trim().length < MIN_RATIONALE) return setErr(t('Scrivi perché questa persona rientra (almeno {min} caratteri).', { min: MIN_RATIONALE }));
    setErr(null);
    add.mutate(
      { newPerson: { displayName: name.trim(), employmentType: type, ...(type === 'vendor_staff' && vendor.trim() ? { vendorName: vendor.trim() } : {}) }, roleProfileId: role, ...(system ? { systemId: system } : {}), basis, rationale: why.trim() },
      { onSuccess: (r) => { setCreated(r); resolve(r); } },
    );
  }
  return (
    <Modal title={t('Aggiungi una persona')} description={t('Chi deve essere competente si decide da ciò che fa sui sistemi AI, non dall’organigramma.')} onClose={onClose} busy={add.isPending}>
      <form className="report-form" onSubmit={submit} noValidate>
        <div className="form-row">
          <div className="field">
            <label htmlFor={ids.n} className="field__label">{t('Nome')}</label>
            <input id={ids.n} className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={ids.t} className="field__label">{t('Rapporto')}</label>
            <select id={ids.t} className="select" value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(EMPLOYMENT_TEXT).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        </div>
        {type === 'vendor_staff' && (
          <div className="field">
            <label htmlFor={ids.v} className="field__label">{t('Fornitore')}</label>
            <input id={ids.v} className="input" value={vendor} onChange={(e) => setVendor(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.r} className="field__label">{t('Ruolo rispetto ai sistemi AI')}</label>
          <select id={ids.r} className="select" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">{t('— scegli —')}</option>
            {(roles.data ?? []).filter((r) => r.status === 'active').map((r) => (
              <option key={r.id} value={r.id}>{r.name}{r.isCritical ? t(' (critico)') : ''}</option>
            ))}
          </select>
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor={ids.s} className="field__label">{t('Su quale impiego (se riguarda un sistema)')}</label>
            <select id={ids.s} className="select" value={system} onChange={(e) => setSystem(e.target.value)}>
              <option value="">{t('— nessuno in particolare —')}</option>
              {(systems.data ?? []).filter((s) => s.status !== 'draft' && s.status !== 'retired').map((s) => (
                <option key={s.id} value={s.id}>{s.shortName}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={ids.b} className="field__label">{t('Perché rientra')}</label>
            <select id={ids.b} className="select" value={basis} onChange={(e) => setBasis(e.target.value)}>
              {Object.entries(BASIS_TEXT).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        </div>
        <IdentityFields name={name} choice={choice} setChoice={(c) => { link.reset(); setChoice(c); }} userId={userId} setUserId={(v) => { link.reset(); setUserId(v); }} allowLater={!created} />
        <div className="field">
          <label htmlFor={ids.w} className="field__label">{t('Motivazione (obbligatoria)')}</label>
          <textarea id={ids.w} className="textarea" value={why} onChange={(e) => setWhy(e.target.value)} placeholder={t('Perché rientra e, se l’hai indicato, come sai chi è')} disabled={!!created} />
        </div>
        {created && <p className="notice" role="status">{t('{code} è stata aggiunta. Resta da registrare chi è.', { code: created.pseudonym })}</p>}
        {mismatch && created ? (
          <MismatchBox userName={mismatch} pending={link.isPending} onPropose={() => resolve(created, true)} />
        ) : (
          (err || add.isError || link.isError) && <div className="notice notice--warn" role="alert">{err ?? peopleError(add.isError ? add.error : link.error)}</div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={created ? () => onDone(t('{code} aggiunta. Chiarisci chi è dalla sua riga.', { code: created.pseudonym })) : onClose} disabled={add.isPending || link.isPending}>{created ? t('Lo chiarisco dopo') : t('Annulla')}</button>
          {!(mismatch && created) && (
            <button type="submit" className="btn btn--primary" disabled={add.isPending || link.isPending}>{add.isPending || link.isPending ? t('Invio…') : created ? t('Registra chi è') : t('Aggiungi')}</button>
          )}
        </div>
      </form>
    </Modal>
  );
}
