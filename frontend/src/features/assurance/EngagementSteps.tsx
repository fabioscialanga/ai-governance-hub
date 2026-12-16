import { useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import {
  useAddFinding, useAddTeamMember, useAssessIndependence, useCommunicateCriteria, useCompleteAuditStep, useDeclareIndependence, useIssueReport, useRecordOutcome, useRemoveTeamMember,
  useRequestEvidence, useSaveCriteria, useSaveSample, useUploadAuditDocument, useWithdrawFinding, type Criterion, type Declaration, type Engagement,
} from '../../api/assurance';
import { Modal } from '../../components/Modal';
import { mediumDate, onDate } from '../../lib/format';
import { Choice } from '../oversight/OversightShared';
import { GradeBadge } from './AssuranceShared';
import { ConflictList } from './ConflictList';
import { normalizeConflicts } from '../../api/assurance';
import { auditError, GRADE_OPTIONS, JUDGEMENT_OPTIONS, OUTCOME_OPTIONS, plusDays, STRATA, TECHNIQUES, todayIso } from './assuranceText';

import { getLang, t, tp } from '../../i18n';
function Err({ error, text }: { error?: unknown; text?: string | null }) {
  if (!error && !text) return null;
  return <div className="notice notice--warn" role="alert">{text ?? auditError(error)}</div>;
}

/** Chiude il passo: il server controlla le condizioni e risponde con quelle che mancano. */
export function CompleteStep({ e, label }: { e: Engagement; label: string }) {
  const complete = useCompleteAuditStep();
  if (!e.permissions.canCompleteStep || !e.stepTaskId) return null;
  return (
    <div className="ovs-step__actions">
      <button type="button" className="btn btn--primary" disabled={complete.isPending} onClick={() => complete.mutate(e.stepTaskId!)}>{complete.isPending ? t('Controllo…') : label}</button>
      <Err error={complete.error} />
    </div>
  );
}

/* ---------- Indipendenza ---------- */

/**
 * Che cosa la piattaforma ha controllato da sola e che cosa no (audit-0.2.0, V.15): le fonti dei coinvolgimenti
 * ricavati dal registro e quelli che non può vedere, coperti dalla dichiarazione di chi verifica.
 */
export function IndependenceSources({ e, compact = false }: { e: Engagement; compact?: boolean }) {
  const { derivedFrom, notDerivable, lookbackMonths } = e.independence;
  if (!derivedFrom.length && !notDerivable.length) return null;
  return (
    <div className={`aud-sources${compact ? ' is-compact' : ''}`}>
      {derivedFrom.length > 0 && (
        <div className="aud-sources__col">
          <h4 className="aud-sources__title"><span aria-hidden="true">✓ </span>{t('Che cosa la piattaforma ha controllato da sola')}</h4>
          <p className="small muted aud-tight">{t('Negli ultimi {n} mesi, sui dati registrati:', { n: lookbackMonths })}</p>
          <ul className="aud-sources__list small">
            {derivedFrom.map((x) => <li key={x}>{x}</li>)}
          </ul>
        </div>
      )}
      {notDerivable.length > 0 && (
        <div className="aud-sources__col is-declared">
          <h4 className="aud-sources__title"><span aria-hidden="true">? </span>{t('Che cosa non può vedere: lo dichiari tu')}</h4>
          <p className="small muted aud-tight">{t('Questi legami non sono registrati come tali: rispondi alla domanda sugli «altri legami» pensando anche a questi.')}</p>
          <ul className="aud-sources__list small">
            {notDerivable.map((x) => <li key={x}>{x}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

export function DeclarationForm({ e }: { e: Engagement }) {
  const declare = useDeclareIndependence(e.id);
  const ids = { links: useId(), note: useId(), ref: useId(), date: useId() };
  const [hasLinks, setHasLinks] = useState<'yes' | 'no' | null>(null);
  const [links, setLinks] = useState('');
  const [competence, setCompetence] = useState<'adequate' | 'to_integrate' | null>(null);
  const [note, setNote] = useState('');
  const [title, setTitle] = useState<'internal_designation' | 'external_processor_appointment' | null>(null);
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(todayIso());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const mine = e.independence.mine;
  if (!mine) return null;
  const conflicted = mine.autoCheck.length > 0;
  function submit(ev: FormEvent) {
    ev.preventDefault();
    const errs: Record<string, string> = {};
    if (!hasLinks) errs.hasLinks = t('Rispondi sì o no.');
    if (hasLinks === 'yes' && (links.trim().length < 10 || /^\s*(nessun[oa]?|no|none)\s*\.?\s*$/i.test(links))) errs.links = t('Descrivi i legami in almeno 10 caratteri: che cosa, con chi, quando.');
    if (!competence) errs.competence = t('Indica se la tua competenza è adeguata.');
    if (competence === 'to_integrate' && note.trim().length < 10) errs.note = t('Scrivi come la integri.');
    if (!title) errs.title = t('Indica il titolo di accesso ai dati.');
    if (ref.trim().length < 5) errs.ref = t('Indica il documento (es. designazione interna del…).');
    if (!date) errs.date = t('Indica la data del titolo.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    declare.mutate({
      hasOtherLinks: hasLinks === 'yes', otherLinks: hasLinks === 'yes' ? links.trim() : undefined, competence: competence!, competenceNote: competence === 'to_integrate' ? note.trim() : undefined,
      dataAccessTitle: title!, dataAccessReference: ref.trim(), dataAccessDatedAt: date,
    });
  }
  return (
    <form onSubmit={submit} noValidate className="report-form ovs-step">
      {conflicted ? (
        <div className="notice notice--warn" role="alert">
          <strong>{t('Non puoi verificare questo impiego.')}</strong> {mine.sentence} {t('Registra comunque la dichiarazione qui sotto: servirà a {name} per escluderti dalla squadra e far proseguire la verifica.', { name: e.leadAuditorName ?? t('chi conduce') })}
          <p className="small aud-tight" style={{ marginBottom: 0 }}>{t('Che cosa ha trovato la piattaforma (se un fatto non è tuo o la data è sbagliata, dillo con «Non sono d’accordo»: il conflitto resta, la tua nota lo accompagna):')}</p>
          <ConflictList conflicts={mine.autoCheck} systemId={e.systemId} mine />
        </div>
      ) : <p className="aud-check"><span aria-hidden="true">✓ </span>{mine.sentence}</p>}
      <IndependenceSources e={e} compact={conflicted} />
      <Choice legend={t('Hai altri legami con l’impiego o con le persone verificate?')} name="other-links" value={hasLinks} onChange={(v) => { setHasLinks(v); declare.reset(); }} error={errors.hasLinks}
        help={<span className="field__hint small muted">{t('Pensa a ciò che la piattaforma non può vedere: legami personali o economici, pareri dati, approvazioni non registrate.')}</span>}
        options={[{ value: 'no', label: t('No') }, { value: 'yes', label: t('Sì'), note: t('li valuta il CAIO (o il vertice)') }]} />
      {hasLinks === 'yes' && (
        <div className="field">
          <label htmlFor={ids.links} className="field__label">{t('Descrivi i legami')}</label>
          <textarea id={ids.links} className="input" rows={2} value={links} onChange={(ev) => setLinks(ev.target.value)} placeholder={t('Che cosa, con chi, quando')} aria-invalid={errors.links ? 'true' : 'false'} />
          <span className="field__hint small muted">{t('Chi può valutarli li leggerà e deciderà se ammetterti con delle salvaguardie o escluderti. Finché non decide, la verifica non prosegue.')}</span>
          {errors.links && <span className="field__error" role="alert">{errors.links}</span>}
        </div>
      )}
      <Choice legend={t('La tua competenza per questa verifica')} name="competence" value={competence} onChange={setCompetence} error={errors.competence}
        options={[{ value: 'adequate', label: t('Adeguata') }, { value: 'to_integrate', label: t('Da integrare'), note: t('es. con un esperto') }]} />
      {competence === 'to_integrate' && (
        <div className="field">
          <label htmlFor={ids.note} className="field__label">{t('Come la integri')}</label>
          <input id={ids.note} className="input" value={note} onChange={(ev) => setNote(ev.target.value)} />
          {errors.note && <span className="field__error" role="alert">{errors.note}</span>}
        </div>
      )}
      <Choice legend={t('Titolo di accesso ai dati personali')} name="data-title" value={title} onChange={setTitle} error={errors.title}
        options={[{ value: 'internal_designation', label: t('Designazione interna') }, { value: 'external_processor_appointment', label: t('Nomina a responsabile esterno') }]} />
      <div className="ovs-grid2">
        <div className="field">
          <label htmlFor={ids.ref} className="field__label">{t('Documento')}</label>
          <input id={ids.ref} className="input" value={ref} onChange={(ev) => setRef(ev.target.value)} placeholder={t('Designazione interna del…')} />
          {errors.ref && <span className="field__error" role="alert">{errors.ref}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.date} className="field__label">{t('Data del titolo')}</label>
          <input id={ids.date} type="date" className="input" value={date} max={todayIso()} onChange={(ev) => setDate(ev.target.value)} />
          <span className="field__hint small muted">{t('Deve venire prima del lavoro sul campo ({date}).', { date: mediumDate(e.windowFrom) })}</span>
          {errors.date && <span className="field__error" role="alert">{errors.date}</span>}
        </div>
      </div>
      <Err error={declare.error} />
      <div className="ovs-step__actions">
        <button type="submit" className="btn btn--primary" disabled={declare.isPending}>
          {declare.isPending ? t('Invio…') : conflicted ? t('Registra la dichiarazione') : hasLinks === 'yes' ? t('Invia la dichiarazione') : t('Conferma la mia indipendenza')}
        </button>
      </div>
    </form>
  );
}

/** Esito di una dichiarazione in parole semplici (dopo l'eventuale valutazione dei legami, audit-0.3.0). */
export function declarationText(d: Declaration | undefined): string {
  if (!d) return t('dichiarazione da fare');
  switch (d.effectiveOutcome) {
    case 'independent': return t('indipendenza confermata');
    case 'admitted': return t('ammesso con salvaguardie');
    case 'excluded': return t('escluso dalla squadra');
    case 'to_assess': return t('legami dichiarati, in attesa di valutazione');
    case 'not_independent': return t('non indipendente');
    default: return d.effectiveOutcome || 'dichiarata';
  }
}

export function TeamBox({ e }: { e: Engagement }) {
  const add = useAddTeamMember(e.id);
  const id = useId();
  const [who, setWho] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const conflict = add.error instanceof ApiError && add.error.code === 'INDEPENDENCE_CONFLICT';
  const decl = (userId: string | null) => e.independence.declarations.find((d) => d.userId === userId);
  return (
    <div className="aud-team">
      <ul className="ovs-people">
        <li><span><strong>{e.leadAuditorName}</strong> {t('· conduce la verifica ·')} {declarationText(decl(e.leadAuditorId))}</span></li>
        {e.team.map((m) => (
          <li key={m.userId}>
            <span>
              <strong>{m.name}</strong> ·{' '}
              {/* audit-0.6.0 (T-198): invitata finché non accetta o non dichiara */}
              {m.acceptance === 'pending' ? `${m.addedByName ? t('invitata da {name}', { name: m.addedByName }) : t('invitata')}${m.addedAt ? ` ${getLang() === 'en' ? t('il {date}', { date: mediumDate(m.addedAt) }) : onDate(m.addedAt)}` : ''}${t(', non ha ancora risposto')}` : t('in squadra')} ·{' '}
              {m.declared || decl(m.userId) ? declarationText(decl(m.userId)) : t('dichiarazione da fare')}
            </span>
            {e.permissions.canRemoveMembers && (
              <button type="button" className="link-btn small" onClick={() => setRemoving(m.userId)}>
                {t('Togli dalla squadra')}
              </button>
            )}
            {/* audit-0.5.0: i conflitti li legge chi ne ha titolo (null per la persona verificata) */}
            {m.conflicts && m.conflicts.length > 0 && <ConflictList conflicts={m.conflicts} systemId={e.systemId} />}
          </li>
        ))}
      </ul>
      {e.permissions.canManageTeam && e.candidates.length > 0 && (
        <form className="aud-inline" onSubmit={(ev) => { ev.preventDefault(); if (who) add.mutate(who, { onSuccess: () => setWho('') }); }}>
          <label htmlFor={id} className="field__label">{t('Aggiungi alla squadra')}</label>
          <select id={id} className="select" value={who} onChange={(ev) => { setWho(ev.target.value); add.reset(); }}>
            <option value="">{t('Scegli una persona')}</option>
            {e.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button type="submit" className="btn btn--sm" disabled={!who || add.isPending}>{t('Aggiungi')}</button>
        </form>
      )}
      {add.error ? (
        <div className={`notice ${conflict ? 'notice--warn aud-conflict' : 'notice--warn'}`} role="alert">
          {auditError(add.error)}
          {conflict && add.error instanceof ApiError && <ConflictList conflicts={normalizeConflicts(add.error.details.conflicts)} systemId={e.systemId} />}
        </div>
      ) : null}
      {removing && <RemoveMemberDialog e={e} userId={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}

/**
 * audit-0.6.0 (T-198, SoD-AUD-9): togliere una persona dalla squadra è una decisione motivata, che resta nella storia.
 * Si dice prima che cosa succede: la persona esce dalla squadra e dal blocco sugli incarichi; è avvisata lei e chi conduce.
 */
function RemoveMemberDialog({ e, userId, onClose }: { e: Engagement; userId: string; onClose: () => void }) {
  const remove = useRemoveTeamMember(e.id);
  const id = useId();
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const who = e.team.find((t) => t.userId === userId)?.name ?? t('questa persona');
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (why.trim().length < 20) return setErr(t('Scrivi perché la togli, in almeno 20 caratteri: la motivazione resta nella storia della verifica.'));
    setErr(null);
    remove.mutate({ userId, rationale: why.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Togli {name} dalla squadra', { name: who })} onClose={onClose} busy={remove.isPending} description={t('È una decisione: resta nella storia con il tuo nome e la motivazione.')}>
      <form onSubmit={submit} noValidate className="report-form">
        <p className="small" style={{ marginTop: 0 }}>
          <strong>{t('Che cosa succede:')}</strong> {t('{name} esce dalla squadra e può di nuovo ricevere incarichi su questo impiego. Avvisiamo {name} e {lead}.', { name: who, lead: e.leadAuditorName ?? t('chi conduce la verifica') })}
        </p>
        <div className="field">
          <label htmlFor={id} className="field__label">{t('Perché la togli')}</label>
          <textarea id={id} className="input" rows={3} value={why} onChange={(ev) => setWhy(ev.target.value)} aria-invalid={err ? 'true' : 'false'} />
          <span className="field__hint small muted">{t('Almeno 20 caratteri. Per esempio: serve come responsabile di un’azione urgente su questo impiego.')}</span>
        </div>
        {err || remove.error ? <div className="notice notice--warn" role="alert">{err ?? auditError(remove.error)}</div> : null}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={remove.isPending}>{t('Non togliere')}</button>
          <button type="submit" className="btn btn--primary" disabled={remove.isPending}>{remove.isPending ? t('Un momento…') : t('Togli dalla squadra')}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Legami dichiarati in attesa (audit-0.3.0, T-183). Per chi aspetta: una frase chiara su chi deve valutare.
 * Per chi valuta: «Valuta i legami». Per chi conduce: «Escludi dalla squadra» quando nessuno può valutarli o c'è un conflitto.
 */
export function IndependencePending({ e, meId, onAssess }: { e: Engagement; meId: string | null; onAssess: (userId: string, mode: 'assess' | 'exclude') => void }) {
  if (e.status !== 'independence') return null;
  const P = e.permissions;
  const pending = e.independence.declarations.filter((d) => d.effectiveOutcome === 'to_assess' || d.effectiveOutcome === 'not_independent');
  if (!pending.length) return null;
  return (
    <ul className="aud-pending" aria-label={t('Dichiarazioni da valutare')}>
      {pending.map((d) => {
        const mineToAssess = P.canAssessIndependence && d.effectiveOutcome === 'to_assess' && d.assessors.some((a) => a.id === meId);
        const isMe = d.userId === meId;
        const who = isMe ? t('da te') : t('da {name}', { name: d.userName ?? t('un membro della squadra') });
        const names = d.assessors.map((a) => a.name).join(t(' o '));
        const lead = d.userId === e.leadAuditorId;
        return (
          <li key={d.userId} className="notice notice--warn">
            {d.effectiveOutcome === 'to_assess' ? (
              mineToAssess
                ? <><strong>{t('Tocca a te: valutare i legami dichiarati {who}.', { who })}</strong> {t('Ammetti con salvaguardie oppure escludi: finché non decidi la verifica non prosegue.')}</>
                : d.assessors.length
                  ? <><strong>{t('In attesa che {names} valuti i legami dichiarati {who}.', { names, who })}</strong> {t('Finché non decide, la verifica resta al passo «Indipendenza».')}</>
                  : <><strong>{t('Nessuno può valutare i legami dichiarati {who}', { who })}</strong> {t('(non c’è un CAIO senza conflitti né un organo di vertice).')}{lead ? t(' Conduce la verifica: se viene escluso, la verifica passa a un altro auditor indipendente (se non c’è nessuno resta sospesa finché non arriva).') : ` ${t('{name} può solo escludere la persona dalla squadra.', { name: e.leadAuditorName ?? t('Chi conduce') })}`}</>
            ) : (
              <><strong>{isMe ? t('Risulti coinvolto con l’impiego.') : t('{name} risulta coinvolto con l’impiego.', { name: d.userName ?? t('Un membro') })}</strong> {t('Un conflitto del registro non si supera:')} {lead ? t('chi conduce va escluso; la verifica passa a un altro auditor indipendente (se non c’è nessuno resta sospesa finché non arriva).') : t('{name} lo esclude dalla squadra per proseguire.', { name: e.leadAuditorName ?? t('chi conduce') })}</>
            )}
            {mineToAssess && <div><button type="button" className="link-btn" onClick={() => onAssess(d.userId, 'assess')}>{t('Valuta i legami di {name}', { name: d.userName })}</button></div>}
            {/* chi conduce può sempre escludere (escludere non riduce la tutela); escludere sé stesso passa o sospende la verifica */}
            {!mineToAssess && P.canExcludeMembers && (!isMe || lead) && (
              <div><button type="button" className="link-btn" onClick={() => onAssess(d.userId, 'exclude')}>{isMe ? t('Escluditi dalla verifica (passa a un altro auditor)') : `Escludi ${d.userName} dalla squadra`}</button></div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Valutazione dei legami dichiarati (audit-0.3.0): ammettere con motivazione e salvaguardie, oppure escludere.
 * In modalità `exclude` (chi conduce) c'è solo l'esclusione. Escludere chi conduce (audit-0.4.0) passa la verifica a un altro
 * auditor indipendente; se non c'è nessuno la sospende (audit-0.5.0): lo diciamo prima. Si può escludere anche chi non ha ancora
 * dichiarato, se il registro mostra un conflitto.
 */
export function AssessmentDialog({ e, userId, mode, onClose }: { e: Engagement; userId: string; mode: 'assess' | 'exclude'; onClose: () => void }) {
  const assess = useAssessIndependence(e.id);
  const ids = { why: useId(), safe: useId() };
  const d = e.independence.declarations.find((x) => x.userId === userId);
  const admissible = mode === 'assess' && d?.effectiveOutcome === 'to_assess';
  const [decision, setDecision] = useState<'admit' | 'exclude' | null>(admissible ? null : 'exclude');
  const [why, setWhy] = useState('');
  const [safe, setSafe] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const name = d?.userName ?? (userId === e.leadAuditorId ? e.leadAuditorName : e.team.find((m) => m.userId === userId)?.name) ?? t('questa persona');
  const isLead = userId === e.leadAuditorId;
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!decision) return setErr(t('Scegli: ammetti con salvaguardie oppure escludi dalla squadra.'));
    if (decision === 'admit' && why.trim().length < 30) return setErr(t('Motiva l’ammissione in almeno 30 caratteri: perché il legame non compromette la verifica.'));
    if (decision === 'admit' && safe.trim().length < 10) return setErr(t('Indica le salvaguardie (almeno 10 caratteri): per esempio un secondo esame dei criteri toccati dal legame.'));
    if (decision === 'exclude' && why.trim().length < 10) return setErr(t('Motiva l’esclusione (almeno 10 caratteri).'));
    setErr(null);
    assess.mutate({ userId, decision, rationale: why.trim(), safeguards: decision === 'admit' ? safe.trim() : undefined }, { onSuccess: onClose });
  }
  return (
    <Modal title={mode === 'assess' ? t('Valuta i legami dichiarati da {name}', { name }) : t('Escludi {name} dalla squadra', { name })} onClose={onClose} busy={assess.isPending}
      description={t('La decisione resta nella storia della verifica e nel rapporto: non si riscrive.')}>
      <form onSubmit={submit} noValidate className="report-form">
        {!d && (
          <p className="small aud-warn-text">{t('Non ha ancora dichiarato la propria indipendenza, ma il registro mostra un coinvolgimento con l’impiego: un conflitto del registro non si supera, si può solo escludere.')}</p>
        )}
        {d && (
          <div className="aud-declared">
            <p className="small muted aud-tight">{t('Legami dichiarati')}{d.declaredAt ? ` il ${mediumDate(d.declaredAt)}` : ''}:</p>
            <p className="aud-tight">{d.otherLinks === null ? <span className="muted">riservato</span> : d.hasOtherLinks ? `«${d.otherLinks}»` : 'nessuno'}</p>
            {d.autoCheckFound > 0 && <p className="small aud-warn-text aud-tight">{tp('La piattaforma ha trovato anche un coinvolgimento nel registro: un conflitto del registro non si supera, la persona si può solo escludere.|La piattaforma ha trovato anche {count} coinvolgimenti nel registro: un conflitto del registro non si supera, la persona si può solo escludere.', d.autoCheckFound)}</p>}
          </div>
        )}
        {admissible && (
          <Choice legend={t('Che cosa decidi')} name="assessment" value={decision} onChange={(v) => { setDecision(v); setErr(null); }}
            options={[
              { value: 'admit', label: t('Ammetti con salvaguardie'), note: t('resta in squadra con le cautele che indichi') },
              { value: 'exclude', label: t('Escludi dalla squadra'), note: isLead ? t('conduce: la verifica passa a un altro auditor indipendente') : t('non partecipa più a questa verifica') },
            ]} />
        )}
        {decision === 'exclude' && isLead && (
          <div className="notice notice--warn" role="note">
            <strong>{t('{name} conduce la verifica.', { name })}</strong> {t('Se lo escludi, la verifica passa a un altro auditor indipendente (prima chi è già in squadra ed è indipendente, poi un altro auditor senza coinvolgimenti): se non ha ancora dichiarato la propria indipendenza si torna al passo «Indipendenza».')} <strong>{t('Se non c’è nessuno, la verifica resta sospesa')}</strong>{t(': non si perde niente, riprende dallo stesso passo quando arriva un auditor indipendente. Annullarla è una decisione a parte, motivata, di chi non è parte verificata.')}
          </div>
        )}
        {decision && (
          <div className="field">
            <label htmlFor={ids.why} className="field__label">{decision === 'admit' ? t('Perché lo ammetti') : t('Perché lo escludi')}</label>
            <textarea id={ids.why} className="input" rows={3} value={why} onChange={(ev) => setWhy(ev.target.value)} />
            <span className="field__hint small muted">{decision === 'admit' ? t('Almeno 30 caratteri.') : t('Almeno 10 caratteri.')}</span>
          </div>
        )}
        {decision === 'admit' && (
          <div className="field">
            <label htmlFor={ids.safe} className="field__label">{t('Salvaguardie')}</label>
            <textarea id={ids.safe} className="input" rows={2} value={safe} onChange={(ev) => setSafe(ev.target.value)} placeholder={t('es. non esamina i criteri toccati dal legame; un secondo esame da parte di chi conduce')} />
          </div>
        )}
        <Err error={assess.error} text={err} />
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={assess.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={assess.isPending || !decision}>
            {assess.isPending ? t('Registrazione…') : !decision ? t('Registra la decisione') : decision === 'admit' ? t('Ammetti con salvaguardie') : isLead ? t('Escludi e passa la verifica') : t('Escludi dalla squadra')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Elenco delle dichiarazioni e delle valutazioni (sezione «Indipendenza»). */
export function DeclarationList({ e }: { e: Engagement }) {
  const { declarations, assessments } = e.independence;
  if (!declarations.length && !assessments.length) return <p className="muted">{t('Nessuna dichiarazione ancora.')}</p>;
  return (
    <>
      <ul className="plain-list">
        {declarations.map((d) => (
          <li key={d.userId}>
            <strong>{d.userName}</strong>: {declarationText(d)}{d.competenceLabel ? t(', competenza {label}', { label: d.competenceLabel }) : ''}
            {d.autoCheckFound > 0 ? <span className="aud-warn-text"> {tp('· la piattaforma ha trovato un coinvolgimento|· la piattaforma ha trovato {count} coinvolgimenti', d.autoCheckFound)}</span> : <span className="muted"> {t('· nessun coinvolgimento trovato dalla piattaforma')}</span>}
            <div className="small muted">
              {t('Altri legami:')} {d.otherLinks === null ? (d.hasOtherLinks ? t('dichiarati, riservati (li leggono la squadra e chi li valuta)') : t('riservato')) : d.hasOtherLinks ? d.otherLinks : t('nessuno')}
              {d.competenceNote ? ` · ${d.competenceNote}` : ''}
              {d.dataAccessTitleLabel ? ` · ${t('Accesso ai dati: {title}, «{ref}» del {date}', { title: d.dataAccessTitleLabel, ref: d.dataAccessReference ?? '', date: mediumDate(d.dataAccessDatedAt) })}` : ''}
            </div>
          </li>
        ))}
      </ul>
      {assessments.length > 0 && (
        <>
          <h3 className="ovs-sub">{t('Valutazioni dei legami')}</h3>
          <ul className="plain-list">
            {assessments.map((a) => (
              <li key={`${a.userId}-${a.assessedAt}`}>
                <strong>{a.userName}</strong>: {a.decision === 'admitted' ? t('ammesso con salvaguardie') : declarations.some((d) => d.userId === a.userId) ? t('escluso dalla squadra') : t('escluso dalla squadra prima di dichiarare (conflitto nel registro)')}
                <span className="muted"> {t('· da')} {a.assessedByName ?? '—'}{a.assessedByRole ? ` (${a.assessedByRole === 'board' ? t('organo di vertice') : a.assessedByRole === 'caio' ? 'CAIO' : a.assessedByRole === 'auditor' ? t('chi conduce') : a.assessedByRole})` : ''}{a.assessedAt ? t(', il {date}', { date: mediumDate(a.assessedAt) }) : ''}</span>
                <div className="small muted">{t('Motivo:')} {a.rationale}{a.safeguards ? ` · ${t('Salvaguardie: {text}', { text: a.safeguards })}` : ''}</div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
/* ---------- Criteri e campione ---------- */

interface DraftCriterion { key?: string; description: string; expectedEvidence: string; mandatory: boolean; legal: boolean }

export function CriteriaEditor({ e }: { e: Engagement }) {
  const save = useSaveCriteria(e.id);
  const communicate = useCommunicateCriteria(e.id);
  const [rows, setRows] = useState<DraftCriterion[]>(e.criteria.map((c) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence, mandatory: c.mandatory, legal: c.legal })));
  const [dirty, setDirty] = useState(false);
  // Un criterio alla volta si apre in modifica: gli altri restano in sola lettura (la pagina resta corta).
  const [editing, setEditing] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [retained, setRetained] = useState<string[]>([]);
  const set = (i: number, x: Partial<DraftCriterion>) => { setRows((r) => r.map((c, k) => (k === i ? { ...c, ...x } : c))); setDirty(true); };
  const incomplete = (r: DraftCriterion) => r.description.trim().length < 10 || r.expectedEvidence.trim().length < 3;
  function persist(after?: () => void) {
    if (rows.some(incomplete)) {
      const bad = rows.findIndex(incomplete);
      setEditing(bad);
      return setErr(t('Ogni criterio ha una descrizione (almeno 10 caratteri) e la prova attesa.'));
    }
    const texts = rows.map((r) => r.description.trim().toLowerCase());
    const dup = texts.findIndex((t, k) => texts.indexOf(t) !== k);
    if (dup >= 0) {
      setEditing(dup);
      return setErr(t('Due criteri hanno lo stesso testo: cambia o togli il doppione.'));
    }
    setErr(null);
    setRetained([]);
    save.mutate(rows.map((r) => ({ key: r.key, description: r.description.trim(), expectedEvidence: r.expectedEvidence.trim() })), {
      onSuccess: (r) => {
        setDirty(false);
        setEditing(null);
        setRetained(r.retainedLegalKeys);
        after?.();
      },
    });
  }
  function done(i: number) {
    if (incomplete(rows[i])) return setErr(t('Scrivi la descrizione (almeno 10 caratteri) e la prova attesa.'));
    setErr(null);
    setEditing(null);
  }
  const mandatory = rows.filter((r) => r.mandatory).length;
  return (
    <div className="aud-criteria-edit">
      <p className="ovs-tight">
        {mandatory ? t('{count} criteri proposti dalla piattaforma, {mandatory} obbligatori. Leggili: se uno non va, usa «Modifica»; poi comunicali a {name}.', { count: rows.length, mandatory, name: e.systemOwnerName ?? t('chi è responsabile') }) : t('{count} criteri proposti dalla piattaforma. Leggili: se uno non va, usa «Modifica»; poi comunicali a {name}.', { count: rows.length, name: e.systemOwnerName ?? t('chi è responsabile') })}
      </p>
      <ol className="aud-crit-list">
        {rows.map((c, i) => {
          const label = c.key ?? t('nuovo criterio {n}', { n: i + 1 });
          const open = editing === i;
          return (
            <li key={c.key ?? `new-${i}`} className={`aud-crit${open ? ' is-editing' : ''}`}>
              <div className="aud-crit__head">
                <strong>{c.key ?? t('Nuovo')}</strong>
                {c.mandatory && <span className="badge badge--brand">obbligatorio</span>}
                {c.legal && <span className="badge">{t('obbligo di legge')}</span>}
                {!open && (
                  <button type="button" className="link-btn" aria-label={`Modifica ${label}`} onClick={() => { setErr(null); setEditing(i); }} disabled={editing !== null && editing !== i}>
                    {t('Modifica')}
                  </button>
                )}
              </div>
              {open ? (
                <>
                  {c.mandatory || c.legal ? <p className="aud-tight">{c.description} <span className="small muted">{c.legal ? t('(il testo di un criterio di legge non si cambia)') : t('(il testo di un criterio obbligatorio non si cambia)')}</span></p> : (
                    <div className="field">
                      <label className="field__label small" htmlFor={`crit-d-${i}`}>{t('Che cosa si verifica')}</label>
                      <textarea id={`crit-d-${i}`} className="input" rows={2} value={c.description} onChange={(ev) => set(i, { description: ev.target.value })} />
                    </div>
                  )}
                  <div className="field">
                    <label className="field__label small" htmlFor={`crit-e-${i}`}>{t('Prova attesa')}</label>
                    <input id={`crit-e-${i}`} className="input aud-crit__ev" value={c.expectedEvidence} onChange={(ev) => set(i, { expectedEvidence: ev.target.value })} />
                  </div>
                  <div className="aud-crit__tools">
                    <button type="button" className="btn btn--sm" onClick={() => done(i)}>{t('Fatto')}</button>
                    {!c.mandatory && !c.legal && (
                      <button type="button" className="link-btn" onClick={() => { setRows((r) => r.filter((_, k) => k !== i)); setDirty(true); setEditing(null); setErr(null); }}>
                        {t('Togli questo criterio')}
                      </button>
                    )}
                    {c.legal && !c.mandatory && <span className="small muted">{t('Un criterio di legge non si toglie: resta nella verifica.')}</span>}
                  </div>
                </>
              ) : (
                <>
                  <p className="aud-tight">{c.description || <span className="muted">{t('Descrizione da scrivere')}</span>}</p>
                  <p className="small muted aud-tight">{t('Prova attesa:')} {c.expectedEvidence || '—'}</p>
                </>
              )}
            </li>
          );
        })}
      </ol>
      {editing === null && (
        <button type="button" className="link-btn" onClick={() => { setRows((r) => [...r, { description: '', expectedEvidence: '', mandatory: false, legal: false }]); setEditing(rows.length); setDirty(true); }}>{t('+ Aggiungi un criterio')}</button>
      )}
      <Err error={save.error ?? communicate.error} text={err} />
      {retained.length > 0 && (
        <div className="notice" role="status">
          {t('Salvato.')} {retained.length === 1 ? t('Il criterio {key} riguarda un obbligo di legge: non si può togliere, quindi è rimasto nella verifica, in fondo all’elenco.', { key: retained[0] }) : t('I criteri {keys} riguardano un obbligo di legge: non si possono togliere, quindi sono rimasti nella verifica, in fondo all’elenco.', { keys: retained.join(', ') })}
        </div>
      )}
      <div className="ovs-step__actions">
        <button type="button" className="btn btn--primary" disabled={editing !== null || save.isPending || communicate.isPending} onClick={() => (dirty ? persist(() => communicate.mutate()) : communicate.mutate())}>
          {communicate.isPending ? t('Invio…') : t('Comunica i criteri a {name}', { name: e.systemOwnerName ?? t('responsabile') })}
        </button>
        {dirty && editing === null && <button type="button" className="btn" disabled={save.isPending} onClick={() => persist()}>{t('Salva senza comunicare')}</button>}
      </div>
      <p className="small muted">{editing !== null ? 'Premi «Fatto» per chiudere la modifica, poi potrai comunicare i criteri. ' : ''}{t('Dopo la comunicazione i criteri non si cambiano più: i rilievi si aprono solo su questi.')}</p>
    </div>
  );
}

export function SampleForm({ e }: { e: Engagement }) {
  const save = useSaveSample(e.id);
  const [sizes, setSizes] = useState<Record<string, string>>(Object.fromEntries(STRATA.map((s) => [s.key, String(e.sample?.strata.find((x) => x.stratum === s.key)?.size ?? '')])));
  const [rules, setRules] = useState<Record<string, string>>(Object.fromEntries(STRATA.map((s) => [s.key, e.sample?.strata.find((x) => x.stratum === s.key)?.selectionRule ?? s.rule])));
  const [techs, setTechs] = useState<string[]>(e.sample?.techniques.map((t) => t.key) ?? ['document_review']);
  const [err, setErr] = useState<string | null>(null);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    const strata = STRATA.map((s) => ({ stratum: s.key, size: Number(sizes[s.key] || 0), selectionRule: rules[s.key].trim() })).filter((s) => s.size > 0);
    if (!strata.length || strata.some((s) => !Number.isInteger(s.size) || s.size < 0)) return setErr(t('Indica quanti casi esamini in almeno un gruppo.'));
    if (!techs.some((t) => t !== 'document_review')) return setErr(t('Scegli almeno una tecnica oltre l’esame dei documenti.'));
    setErr(null);
    save.mutate({ strata, techniques: techs });
  }
  return (
    <form onSubmit={submit} noValidate className="report-form aud-sample">
      <table className="ven-table aud-sample__table">
        <caption className="sr-only">{t('Campione per gruppo di casi')}</caption>
        <thead><tr><th scope="col">{t('Gruppo')}</th><th scope="col">{t('Casi')}</th><th scope="col">{t('Come si scelgono')}</th></tr></thead>
        <tbody>
          {STRATA.map((s) => (
            <tr key={s.key}>
              <th scope="row">{s.label}</th>
              <td><input className="input aud-num" inputMode="numeric" aria-label={`Casi: ${s.label}`} value={sizes[s.key]} onChange={(ev) => setSizes((x) => ({ ...x, [s.key]: ev.target.value }))} placeholder="0" /></td>
              <td><input className="input" aria-label={`Regola: ${s.label}`} value={rules[s.key]} onChange={(ev) => setRules((x) => ({ ...x, [s.key]: ev.target.value }))} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <fieldset className="field">
        <legend className="field__label">{t('Tecniche')}</legend>
        <div className="aud-checks">
          {TECHNIQUES.map((t) => (
            <label key={t.key} className="aud-checkbox">
              <input type="checkbox" checked={techs.includes(t.key)} onChange={(ev) => setTechs((x) => (ev.target.checked ? [...x, t.key] : x.filter((k) => k !== t.key)))} /> {t.label}
            </label>
          ))}
        </div>
      </fieldset>
      <Err error={save.error} text={err} />
      <div className="ovs-step__actions">
        <button type="submit" className="btn" disabled={save.isPending}>{save.isPending ? t('Salvataggio…') : e.sample ? t('Aggiorna il campione') : t('Salva il campione')}</button>
      </div>
    </form>
  );
}

/* ---------- Lavoro sul campo ---------- */

export function UploadBox({ e, requestId, compact = false }: { e: Engagement; requestId?: string; compact?: boolean }) {
  const upload = useUploadAuditDocument(e.id);
  const ids = { file: useId(), title: useId() };
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!file || title.trim().length < 3) return setErr(t('Scegli il file e scrivi un titolo.'));
    setErr(null);
    upload.mutate({ file, title: title.trim(), requestId }, { onSuccess: (r) => { setDone(r.title); setFile(null); setTitle(''); (ev.target as HTMLFormElement).reset(); } });
  }
  return (
    <form onSubmit={submit} noValidate className={`aud-upload${compact ? ' is-compact' : ''}`}>
      <div className="field">
        <label htmlFor={ids.title} className="field__label">{t('Titolo del documento')}</label>
        <input id={ids.title} className="input" value={title} onChange={(ev) => setTitle(ev.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={ids.file} className="field__label">{t('File')}</label>
        <input id={ids.file} type="file" className="input" onChange={(ev) => setFile(ev.target.files?.[0] ?? null)} />
      </div>
      <button type="submit" className="btn btn--sm" disabled={upload.isPending}>{upload.isPending ? t('Caricamento…') : t('Carica')}</button>
      <Err error={upload.error} text={err} />
      {done && <p className="small aud-ok" role="status">Caricato: «{done}».</p>}
    </form>
  );
}

export function RequestEvidenceForm({ e }: { e: Engagement }) {
  const req = useRequestEvidence(e.id);
  const ids = { title: useId(), due: useId() };
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(plusDays(todayIso(), 5));
  const [err, setErr] = useState<string | null>(null);
  return (
    <form className="aud-upload" noValidate onSubmit={(ev) => {
      ev.preventDefault();
      if (title.trim().length < 5) return setErr(t('Scrivi che cosa ti serve.'));
      setErr(null);
      req.mutate({ title: title.trim(), dueDate: due }, { onSuccess: () => setTitle('') });
    }}>
      <div className="field">
        <label htmlFor={ids.title} className="field__label">{t('Che cosa chiedi a {name}', { name: e.systemOwnerName ?? t('responsabile') })}</label>
        <input id={ids.title} className="input" value={title} onChange={(ev) => setTitle(ev.target.value)} placeholder={t('es. Procedura del controllo umano in vigore')} />
      </div>
      <div className="field">
        <label htmlFor={ids.due} className="field__label">{t('Entro il')}</label>
        <input id={ids.due} type="date" className="input" value={due} min={todayIso()} onChange={(ev) => setDue(ev.target.value)} />
      </div>
      <button type="submit" className="btn btn--sm" disabled={req.isPending}>{t('Chiedi')}</button>
      <Err error={req.error} text={err} />
    </form>
  );
}

export function OutcomeDialog({ e, c, onClose }: { e: Engagement; c: Criterion; onClose: () => void }) {
  const record = useRecordOutcome(e.id);
  const noteId = useId();
  const [outcome, setOutcome] = useState<string | null>(c.outcome?.outcome ?? null);
  const [docs, setDocs] = useState<string[]>(c.outcome?.evidence.map((d) => d.id) ?? []);
  const [note, setNote] = useState(c.outcome?.note ?? '');
  const [err, setErr] = useState<string | null>(null);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!outcome) return setErr(t('Scegli l’esito.'));
    if (outcome !== 'not_assessable' && docs.length === 0) return setErr(t('Collega almeno una prova: un esito senza prova non vale.'));
    if (outcome !== 'met' && note.trim().length < 10) return setErr(t('Scrivi che cosa hai trovato (almeno 10 caratteri).'));
    setErr(null);
    record.mutate({ key: c.key, outcome, evidenceDocumentIds: docs, note: note.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Esito di {key}', { key: c.key })} onClose={onClose} busy={record.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        <p style={{ marginTop: 0 }}>{c.description}</p>
        <p className="small muted">{t('Prova attesa:')} {c.expectedEvidence}</p>
        <Choice legend={t('Esito')} name="outcome" value={outcome} onChange={setOutcome} options={OUTCOME_OPTIONS.map((o) => ({ ...o }))} />
        <fieldset className="field">
          <legend className="field__label">{t('Prove')}</legend>
          {e.documents.length === 0 ? <p className="small muted">{t('Nessun documento caricato: caricalo prima nella sezione dei documenti.')}</p> : (
            <div className="aud-checks aud-checks--col">
              {e.documents.map((d) => (
                <label key={d.id} className="aud-checkbox">
                  <input type="checkbox" checked={docs.includes(d.id)} onChange={(ev) => setDocs((x) => (ev.target.checked ? [...x, d.id] : x.filter((k) => k !== d.id)))} /> {d.title}
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <div className="field">
          <label htmlFor={noteId} className="field__label">{t('Che cosa hai trovato')}</label>
          <textarea id={noteId} className="input" rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} />
        </div>
        <Err error={record.error} text={err} />
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={record.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={record.isPending}>{t('Registra l’esito')}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Rapporto ---------- */

export function FindingDialog({ e, onClose, criterionKey }: { e: Engagement; onClose: () => void; criterionKey?: string }) {
  const add = useAddFinding(e.id);
  const ids = { crit: useId(), title: useId(), fact: useId(), close: useId() };
  const firstUnmet = e.criteria.find((c) => c.outcome?.outcome === 'not_met' && c.findings === 0)?.key;
  const [key, setKey] = useState(criterionKey ?? firstUnmet ?? e.criteria[0]?.key ?? '');
  const crit = e.criteria.find((c) => c.key === key);
  const [title, setTitle] = useState('');
  const [fact, setFact] = useState(crit?.outcome?.note ?? '');
  const [docs, setDocs] = useState<string[]>(crit?.outcome?.evidence.map((d) => d.id) ?? []);
  const [grade, setGrade] = useState<string | null>(null);
  const [closure, setClosure] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!key) return setErr(t('Scegli il criterio.'));
    if (title.trim().length < 5) return setErr(t('Scrivi il rilievo in una riga.'));
    if (fact.trim().length < 20) return setErr(t('Descrivi il fatto (almeno 20 caratteri).'));
    if (!docs.length) return setErr(t('Collega almeno una prova.'));
    if (!grade) return setErr(t('Scegli il grado.'));
    if (closure.trim().length < 10) return setErr(t('Scrivi come si capirà che è risolto.'));
    setErr(null);
    add.mutate({ criterionKey: key, title: title.trim(), fact: fact.trim(), evidenceDocumentIds: docs, grade, proposedClosureCriterion: closure.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Nuovo rilievo')} onClose={onClose} busy={add.isPending} description={t('Un rilievo è un fatto, con la prova, rispetto a un criterio dichiarato.')}>
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.crit} className="field__label">{t('Criterio')}</label>
          <select id={ids.crit} className="select" value={key} onChange={(ev) => setKey(ev.target.value)}>
            {e.criteria.map((c) => <option key={c.key} value={c.key}>{c.key} · {c.description.slice(0, 70)}{c.description.length > 70 ? '…' : ''}{c.outcome?.outcome === 'not_met' ? t(' (non soddisfatto)') : ''}</option>)}
          </select>
          {crit?.legal && <span className="field__hint small">{t('Riguarda un obbligo di legge: il rischio non si potrà accettare (da verificare con un legale).')}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.title} className="field__label">{t('Il rilievo in una riga')}</label>
          <input id={ids.title} className="input" value={title} onChange={(ev) => setTitle(ev.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.fact} className="field__label">{t('Il fatto che hai trovato')}</label>
          <textarea id={ids.fact} className="input" rows={3} value={fact} onChange={(ev) => setFact(ev.target.value)} />
        </div>
        <fieldset className="field">
          <legend className="field__label">{t('Prove')}</legend>
          <div className="aud-checks aud-checks--col">
            {e.documents.map((d) => (
              <label key={d.id} className="aud-checkbox">
                <input type="checkbox" checked={docs.includes(d.id)} onChange={(ev) => setDocs((x) => (ev.target.checked ? [...x, d.id] : x.filter((k) => k !== d.id)))} /> {d.title}
              </label>
            ))}
          </div>
        </fieldset>
        <Choice legend={t('Grado')} name="grade" value={grade} onChange={setGrade} options={GRADE_OPTIONS.map((o) => ({ ...o }))} />
        <div className="field">
          <label htmlFor={ids.close} className="field__label">{t('Come si capirà che è risolto')}</label>
          <textarea id={ids.close} className="input" rows={2} value={closure} onChange={(ev) => setClosure(ev.target.value)} />
        </div>
        <Err error={add.error} text={err} />
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={add.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={add.isPending}>{t('Aggiungi al rapporto')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DraftFindings({ e }: { e: Engagement }) {
  const withdraw = useWithdrawFinding();
  const drafts = e.findings.filter((f) => f.status === 'draft');
  if (!drafts.length) return <p className="muted">{t('Nessun rilievo nel rapporto.')}</p>;
  return (
    <>
    {e.permissions.canAddFindings && <p className="small muted aud-tight">{t('Le bozze le vede solo la squadra. «Ritira» toglie una bozza dal rapporto: non si cancella, resta nella storia della squadra.')}</p>}
    {withdraw.error ? <div className="notice notice--warn" role="alert">{auditError(withdraw.error)}</div> : null}
    <ul className="aud-findings">
      {drafts.map((f) => (
        <li key={f.id} className="aud-finding">
          <div className="aud-finding__head"><GradeBadge grade={f.grade} label={f.gradeLabel} /> <strong>{f.criterionKey}</strong> · {f.title}</div>
          <p className="small aud-tight">{f.fact}</p>
          <p className="small muted aud-tight">{t('Prove:')} {f.evidence.map((d) => d.title).join(', ')} · {t('Chiusura:')} {f.proposedClosureCriterion}</p>
          {e.permissions.canAddFindings && <button type="button" className="link-btn" onClick={() => withdraw.mutate(f.id)} disabled={withdraw.isPending} aria-label={t('Ritira la bozza «{title}»', { title: f.title })}>{t('Ritira')}</button>}
        </li>
      ))}
    </ul>
    </>
  );
}

/** audit-0.3.0: criteri di legge con esito «non valutabile» = limitazioni d'ambito della verifica. */
export function ScopeLimitations({ e, intro }: { e: Engagement; intro: string }) {
  if (!e.scopeLimitations.length) return null;
  return (
    <div className="aud-scope" role="note">
      <p className="aud-tight"><strong>{t('Limitazioni d’ambito.')}</strong> {intro}</p>
      <ul className="plain-list small">
        {e.scopeLimitations.map((s) => <li key={s.key}><strong>{s.key}</strong> · {s.description}{s.note ? <span className="muted"> — {s.note}</span> : null}</li>)}
      </ul>
    </div>
  );
}

export function ReportForm({ e }: { e: Engagement }) {
  const issue = useIssueReport(e.id);
  const ids = { concl: useId(), lim: useId() };
  const [judgement, setJudgement] = useState<string | null>(e.effectivenessJudgement);
  const [conclusions, setConclusions] = useState('');
  const [limitations, setLimitations] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const isOversight = e.kind === 'oversight_effectiveness';
  const drafts = e.findings.filter((f) => f.status === 'draft').length;
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (isOversight && !judgement) return setErr(t('Scegli il giudizio sull’effettività.'));
    if (conclusions.trim().length < 20) return setErr(t('Scrivi le conclusioni (almeno 20 caratteri).'));
    setErr(null);
    issue.mutate({ conclusions: conclusions.trim(), limitations: limitations.trim() || undefined, effectivenessJudgement: isOversight ? judgement ?? undefined : undefined });
  }
  return (
    <form onSubmit={submit} noValidate className="report-form ovs-step">
      {e.scopeLimitations.length > 0 && <ScopeLimitations e={e} intro={t('Il rapporto riporterà da solo queste limitazioni d’ambito (criteri di legge che non hai potuto valutare):')} />}
      {isOversight && <Choice legend={t('La sorveglianza umana è effettiva?')} name="judgement" value={judgement} onChange={setJudgement} options={JUDGEMENT_OPTIONS.map((o) => ({ ...o }))} />}
      <div className="field">
        <label htmlFor={ids.concl} className="field__label">{t('Conclusioni')}</label>
        <textarea id={ids.concl} className="input" rows={3} value={conclusions} onChange={(ev) => setConclusions(ev.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={ids.lim} className="field__label">{t('Limiti della verifica')} <span className="muted">{t('(facoltativo)')}</span></label>
        <textarea id={ids.lim} className="input" rows={2} value={limitations} onChange={(ev) => setLimitations(ev.target.value)} placeholder={t('es. campione di un solo mese')} />
      </div>
      <Err error={issue.error} text={err} />
      <div className="ovs-step__actions">
        <button type="submit" className="btn btn--primary" disabled={issue.isPending}>{issue.isPending ? t('Emissione…') : t('Emetti il rapporto')}</button>
        <span className="small muted">{drafts ? tp('Il rilievo arriva a {name}, che decide entro 15 giorni lavorativi.|I {count} rilievi arrivano a {name}, che decide entro 15 giorni lavorativi.', drafts, { name: e.systemOwnerName ?? t('responsabile') }) : t('Nessun rilievo: la verifica si chiude.')}</span>
      </div>
    </form>
  );
}
