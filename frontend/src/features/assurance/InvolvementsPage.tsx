import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { StatusHeader } from '../../components/StatusHeader';
import { Link, useSearchParams } from 'react-router';
import { ApiError, assignmentErrorText } from '../../api/client';
import { useMe, useShortNameOf, useSystems } from '../../api/hooks';
import { usePeople } from '../../api/incidents';
import {
  useDecideInvolvement, useInvolvements, useMyConflicts, useObserveInvolvement, useRecordInvolvement, useRevokeInvolvement,
  type Involvement, type RecordInvolvementResult,
} from '../../api/assurance';
import { Modal } from '../../components/Modal';
import { ErrorState, Loading } from '../../components/States';
import { longDate, mediumDate } from '../../lib/format';
import { Section } from './AssuranceShared';
import { ConflictList } from './ConflictList';
import { auditError, todayIso } from './assuranceText';

import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
/** Tipi di coinvolgimento (contratto audit-0.3.0, V.16): le etichette del server, nello stesso ordine. */
export const INVOLVEMENT_KINDS = [
  { value: 'classification_proposer_or_assessor', label: t('parere o proposta sulla classificazione AI Act') },
  { value: 'approver', label: 'approvazione' },
  { value: 'risk_assessor', label: t('valutazione del rischio o classificazione di un incidente') },
  { value: 'system_owner', label: t('responsabile dell’impiego') },
  { value: 'oversight_designer_or_assessor', label: t('progettazione o valutazione del controllo umano') },
  { value: 'oversight_reviewer', label: t('esame delle decisioni o sospensione') },
  { value: 'action_owner', label: t('responsabile di un’azione o di un incidente') },
] as const;

/** audit-0.4.0: propongono i coinvolgimenti altrui CAIO e Compliance; ognuno dichiara i propri. */
const PROPOSERS = ['caio', 'compliance'];
const FULL_READERS = ['caio', 'compliance', 'security', 'auditor'];

const ROLE_WORD: Record<string, string> = { board: t('organo di vertice'), caio: 'CAIO' };
/** «Roberto Lombardi (organo di vertice)» — chi può confermare. */
function confirmersText(x: Involvement) {
  if (!x.confirmers.length) return null;
  const role = ROLE_WORD[x.confirmers[0].role];
  return `${x.confirmers.map((c) => c.name).join(t(' o '))}${role ? ` (${role})` : ''}`;
}
const whatText = (x: Involvement) => `${x.label} (${x.kindLabel ?? x.kind})${x.occurredOn ? t(', il {date}', { date: mediumDate(x.occurredOn) }) : ''}`;
/** Chi l'ha registrato e chi l'ha confermato, in una riga. */
function originText(x: Involvement) {
  if (x.selfDeclared) return `${t('dichiarato da {name}', { name: x.userName ?? t('chi ne è coinvolto') })}${x.recordedAt ? ` ${t('il {date}', { date: mediumDate(x.recordedAt) })}` : ''}`;
  const by = x.proposedByName ?? x.registeredByName;
  const conf = x.confirmedByName ? `${t(', confermato da {name}', { name: x.confirmedByName })}${x.decidedAt ? ` ${t('il {date}', { date: mediumDate(x.decidedAt) })}` : ''}` : '';
  return `${by ? t('proposto da {name}', { name: by }) : t('registrato')}${x.recordedAt ? ` ${t('il {date}', { date: mediumDate(x.recordedAt) })}` : ''}${conf}`;
}

/* ---------- Registrare: dichiarare il proprio o proporre quello di un altro ---------- */

function RecordDialog({ mode, onClose }: { mode: 'self' | 'other'; onClose: () => void }) {
  const me = useMe();
  const record = useRecordInvolvement();
  const systems = useSystems();
  const people = usePeople('action_verifier', {}, mode === 'other');
  const ids = { sys: useId(), who: useId(), kind: useId(), label: useId(), date: useId() };
  const [systemId, setSystemId] = useState('');
  const [userId, setUserId] = useState('');
  const [kind, setKind] = useState('');
  const [label, setLabel] = useState('');
  const [date, setDate] = useState(todayIso());
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<RecordInvolvementResult | null>(null);
  const self = mode === 'self';
  // audit-0.5.0: oltre il limite di dichiarazioni attive si chiede al CAIO o a Compliance di proporle
  const limitReached = self && record.error instanceof ApiError && record.error.code === 'SELF_DECLARATION_LIMIT';
  function submit(ev: FormEvent) {
    ev.preventDefault();
    const who = self ? me.data?.id ?? '' : userId;
    if (!systemId) return setErr(t('Scegli l’impiego.'));
    if (!who) return setErr(t('Scegli la persona coinvolta.'));
    if (!kind) return setErr(t('Scegli il tipo di coinvolgimento.'));
    if (label.trim().length < 5 || label.trim().length > 300) return setErr(t('Descrivi il coinvolgimento in 5–300 caratteri (per esempio «ha dato il parere sulla classificazione»).'));
    if (!date || date > todayIso()) return setErr(t('La data non può essere futura.'));
    setErr(null);
    record.mutate({ systemId, userId: who, kind, label: label.trim(), occurredOn: date }, { onSuccess: setDone });
  }
  if (done) {
    const proposed = done.status === 'proposed';
    const conf = done.confirmers.length ? `${done.confirmers.map((c) => c.name).join(t(' o '))}${ROLE_WORD[done.confirmers[0].role] ? ` (${ROLE_WORD[done.confirmers[0].role]})` : ''}` : null;
    return (
      <Modal title={proposed ? t('Proposta registrata: ora decide una seconda persona') : t('Coinvolgimento dichiarato')} onClose={onClose}>
        {proposed ? (
          <>
            <p style={{ marginTop: 0 }}>
              <strong>{t('Non conta ancora.')}</strong> {t('Conta per l’indipendenza solo quando lo conferma una seconda persona: chi propone non conferma.')}
            </p>
            {conf ? (
              <p>{tx('Ora tocca a <b>{who}</b>: trova la richiesta tra le sue attività. La persona interessata ne è informata e può aggiungere la sua osservazione.', { b: (c) => <strong>{c}</strong>, who: conf })} <strong>{t('Tu non devi fare nulla.')}</strong></p>
            ) : (
              <div className="notice notice--warn" role="note">
                {t('Oggi nessuno può confermarla: né un CAIO senza conflitti con l’impiego né un membro del vertice. Chiedi all’amministratore di aggiungere chi può decidere: finché nessuno conferma, il coinvolgimento non conta.')}
              </div>
            )}
          </>
        ) : (
          <>
            <p style={{ marginTop: 0 }}>
              {t('Da ora conta: la piattaforma ne tiene conto quando controlla l’indipendenza di chi verifica questo impiego.')}
              {!done.effective && t(' La data è più vecchia di 24 mesi: resta nel registro ma non pesa sull’indipendenza.')}
            </p>
            {done.affectedEngagements.length > 0 && (
              <div className="notice notice--warn" role="note">
                {tp('Riguarda la verifica {list}: torna al passo «Indipendenza» e chi valuta dovrà escluderti dalla squadra.|Riguarda le verifiche {list}: tornano al passo «Indipendenza» e chi valuta dovrà escluderti dalla squadra.', done.affectedEngagements.length, { list: done.affectedEngagements.join(', ') })}
              </div>
            )}
          </>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title={self ? t('Dichiara un tuo coinvolgimento') : t('Proponi il coinvolgimento di un’altra persona')}
      onClose={onClose}
      busy={record.isPending}
      description={self
        ? t('Un tuo legame con un impiego che la piattaforma non ricava da sola (un parere, un’approvazione). Conta subito: per 24 mesi non potrai verificare quell’impiego.')
        : t('Un legame di un’altra persona con un impiego. Non conta finché non lo conferma una seconda persona (un CAIO senza conflitti, altrimenti il vertice); la persona interessata ne è informata.')}
    >
      <form onSubmit={submit} noValidate className="report-form">
        <div className="ovs-grid2">
          <div className="field">
            <label htmlFor={ids.sys} className="field__label">{t('Impiego')}</label>
            <select id={ids.sys} className="select" value={systemId} onChange={(ev) => setSystemId(ev.target.value)}>
              <option value="">{t('Scegli l’impiego')}</option>
              {(systems.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.shortName}</option>)}
            </select>
          </div>
          {self ? (
            <div className="field">
              <span className="field__label">{t('Persona coinvolta')}</span>
              <span>{me.data?.name ?? 'tu'} (tu)</span>
              {limitReached && <span className="field__error" role="alert">{assignmentErrorText(record.error)}</span>}
            </div>
          ) : (
            <div className="field">
              <label htmlFor={ids.who} className="field__label">{t('Persona coinvolta')}</label>
              <select id={ids.who} className="select" value={userId} onChange={(ev) => setUserId(ev.target.value)}>
                <option value="">{t('Scegli la persona')}</option>
                {(people.data ?? []).filter((p) => p.id !== me.data?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {people.isError && <span className="field__error" role="alert">{t('Non riesco a leggere l’elenco delle persone: riprova più tardi.')}</span>}
              <span className="field__hint small muted">{t('Se il coinvolgimento è tuo, usa «Dichiara un tuo coinvolgimento».')}</span>
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor={ids.kind} className="field__label">{t('Tipo di coinvolgimento')}</label>
          <select id={ids.kind} className="select" value={kind} onChange={(ev) => setKind(ev.target.value)}>
            <option value="">{t('Scegli il tipo')}</option>
            {INVOLVEMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.label} className="field__label">{self ? 'Che cosa hai fatto' : 'Che cosa ha fatto'}</label>
          <input id={ids.label} className="input" value={label} maxLength={300} onChange={(ev) => setLabel(ev.target.value)} placeholder={self ? t('es. ho dato il parere sulla classificazione') : t('es. ha dato il parere sulla classificazione')} />
        </div>
        <div className="field">
          <label htmlFor={ids.date} className="field__label">{t('Quando')}</label>
          <input id={ids.date} type="date" className="input" value={date} max={todayIso()} onChange={(ev) => setDate(ev.target.value)} />
          <span className="field__hint small muted">{t('Conta per l’indipendenza se è degli ultimi 24 mesi.')}</span>
        </div>
        {(err || (record.error && !limitReached)) && <div className="notice notice--warn" role="alert">{err ?? auditError(record.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={record.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={record.isPending}>{record.isPending ? t('Registrazione…') : self ? t('Dichiara') : t('Proponi')}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Dialoghi su un coinvolgimento ---------- */

function TextDialog({
  title, description, intro, label, placeholder, min, submitLabel, pending, error, onSubmit, onClose,
}: {
  title: string; description: string; intro: React.ReactNode; label: string; placeholder: string; min: number; submitLabel: string;
  pending: boolean; error: unknown; onSubmit: (text: string) => void; onClose: () => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={title} onClose={onClose} busy={pending} description={description}>
      <form className="report-form" noValidate onSubmit={(ev) => {
        ev.preventDefault();
        if (text.trim().length < min) return setErr(t('Scrivi almeno {min} caratteri (ora {n}).', { min, n: text.trim().length }));
        setErr(null);
        onSubmit(text.trim());
      }}>
        <div style={{ marginTop: 0 }}>{intro}</div>
        <div className="field">
          <label htmlFor={id} className="field__label">{label}</label>
          <textarea id={id} className="input" rows={3} value={text} maxLength={2000} onChange={(ev) => setText(ev.target.value)} placeholder={placeholder} />
        </div>
        {(err || error) ? <div className="notice notice--warn" role="alert">{err ?? auditError(error)}</div> : null}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={pending}>{submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

function RevokeDialog({ x, onClose }: { x: Involvement; onClose: () => void }) {
  const sn = useShortNameOf();
  const revoke = useRevokeInvolvement();
  return (
    <TextDialog
      title={t('Chiedi la revoca del coinvolgimento')}
      description={t('La revoca vale solo quando la conferma una seconda persona. Nel frattempo il coinvolgimento resta valido. Non si cancella mai: resta nel registro.')}
      intro={<p style={{ marginTop: 0 }}>{tx('<b>{name}</b> su {system}: {what}.', { b: (c) => <strong>{c}</strong>, name: x.userName, system: sn(x.systemId, x.systemName, x.systemShortName), what: whatText(x) })}</p>}
      label={t('Perché va revocato')} placeholder={t('es. registrato per errore sull’impiego sbagliato')} min={20} submitLabel={t('Chiedi la revoca')}
      pending={revoke.isPending} error={revoke.error}
      onSubmit={(rationale) => revoke.mutate({ id: x.id, rationale }, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

function DecideDialog({ x, decision, onClose }: { x: Involvement; decision: 'confirm' | 'reject'; onClose: () => void }) {
  const sn = useShortNameOf();
  const decide = useDecideInvolvement();
  const revocation = x.pending === 'revocation';
  const effect = revocation
    ? decision === 'confirm' ? t('Il coinvolgimento non conterà più: la persona potrà di nuovo verificare l’impiego.') : t('La richiesta si chiude: il coinvolgimento resta valido.')
    : decision === 'confirm' ? t('Da ora conta: la persona non potrà verificare l’impiego per 24 mesi; le verifiche aperte in cui è in squadra tornano al passo «Indipendenza».') : t('Non conterà: resta nel registro come respinto, con la tua motivazione.');
  return (
    <TextDialog
      title={`${decision === 'confirm' ? t('Conferma') : t('Respingi')} ${revocation ? t('la revoca') : t('il coinvolgimento proposto')}`}
      description={effect}
      intro={(
        <>
          <p style={{ marginTop: 0 }}>{tx('<b>{name}</b> su {system}: {what}.', { b: (c) => <strong>{c}</strong>, name: x.userName, system: sn(x.systemId, x.systemName, x.systemShortName), what: whatText(x) })}</p>
          <p className="small muted">
            {revocation ? `${t('Revoca chiesta da {name}', { name: x.revocationRequest?.requestedByName ?? t('un’altra persona') })}${x.revocationRequest?.reason ? `: «${x.revocationRequest.reason}»` : ''}.` : t('Proposto da {name}.', { name: x.proposedByName ?? x.registeredByName ?? t('un’altra persona') })}
            {x.subjectNote ? ` ${t('Osservazione di {name}: «{note}».', { name: x.userName, note: x.subjectNote })}` : ''}
          </p>
        </>
      )}
      label={t('Motivazione')} placeholder={decision === 'confirm' ? t('es. risulta dal verbale della riunione del 20 novembre') : t('es. non risulta da nessun documento')} min={10}
      submitLabel={decision === 'confirm' ? t('Conferma') : t('Respingi')}
      pending={decide.isPending} error={decide.error}
      onSubmit={(rationale) => decide.mutate({ id: x.id, decision, rationale }, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

function ObserveDialog({ x, onClose }: { x: Involvement; onClose: () => void }) {
  const sn = useShortNameOf();
  const observe = useObserveInvolvement();
  return (
    <TextDialog
      title={t('Aggiungi la tua osservazione')}
      description={t('Resta nel registro accanto al coinvolgimento e la legge chi decide. Non decide nulla da sola, e se ne aggiunge una sola.')}
      intro={<p style={{ marginTop: 0 }}>{tx('Sul coinvolgimento a tuo carico su <b>{system}</b>: {what}.', { b: (c) => <strong>{c}</strong>, system: sn(x.systemId, x.systemName, x.systemShortName), what: whatText(x) })}</p>}
      label={t('La tua osservazione')} placeholder={t('es. il parere era sulla versione precedente dell’impiego')} min={5} submitLabel={t('Registra l’osservazione')}
      pending={observe.isPending} error={observe.error}
      onSubmit={(note) => observe.mutate({ id: x.id, note }, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

/* ---------- Righe ---------- */

type Open = { kind: 'confirm' | 'reject' | 'revoke' | 'observe'; x: Involvement } | null;

function Row({ x, meId, highlight, children }: { x: Involvement; meId: string | undefined; highlight: boolean; children?: React.ReactNode }) {
  const sn = useShortNameOf();
  return (
    <li id={`coinvolgimento-${x.id}`} className={`inc-row${highlight ? ' inc-row--highlight' : ''}`} tabIndex={highlight ? -1 : undefined} aria-current={highlight ? 'true' : undefined}>
      <div className="inc-row__link">
        <span className="inc-row__title">{x.userId === meId ? 'Tu' : x.userName ?? 'Persona'} · {(sn(x.systemId, x.systemName, x.systemShortName) || 'impiego')}</span>
        <span className="ven-row__sentence">{x.label /* scritto da chi l'ha dichiarato: identico */} <span className="muted">({x.kindLabel ?? x.kind}{x.occurredOn ? `, il ${mediumDate(x.occurredOn)}` : ''})</span></span>
        <span className="inc-row__state">{originText(x)}</span>
        {x.subjectNote && <span className="small">{x.userId === meId ? t('Osservazione di te: «{note}»', { note: x.subjectNote }) : t('Osservazione di {name}: «{note}»', { name: x.userName, note: x.subjectNote })}</span>}
        {children}
      </div>
    </li>
  );
}

/**
 * «Coinvolgimenti» (audit-0.4.0, T-189): i legami con un impiego che la piattaforma non ricava dai dati. Ognuno dichiara
 * i propri (contano subito); CAIO e Compliance propongono quelli altrui, che contano solo quando li conferma una seconda
 * persona. La revoca è a due persone. La persona interessata è informata e può aggiungere la sua osservazione. Le azioni
 * nascono dai permessi del server (canDecide, canRevoke, canObserve), non dal ruolo.
 */
export function InvolvementsPage() {
  const sn = useShortNameOf();
  const me = useMe();
  const role = me.data?.role ?? '';
  const meId = me.data?.id;
  const q = useInvolvements();
  const [params] = useSearchParams();
  const focus = params.get('coinvolgimento');
  const [adding, setAdding] = useState<'self' | 'other' | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const canPropose = PROPOSERS.includes(role);
  const groups = useMemo(() => {
    const rows = q.data ?? [];
    return {
      toDecide: rows.filter((x) => x.canDecide),
      waiting: rows.filter((x) => x.pending && !x.canDecide),
      inForce: rows.filter((x) => x.status === 'confirmed' && !x.revokedAt && !x.pending),
      closed: rows.filter((x) => x.status === 'rejected' || !!x.revokedAt),
      mineToObserve: rows.filter((x) => x.userId === meId && x.canObserve && (x.pending || x.counts)),
    };
  }, [q.data, meId]);
  useEffect(() => {
    if (!focus || !q.data) return;
    document.getElementById(`coinvolgimento-${focus}`)?.focus();
  }, [focus, q.data]);
  const focusMissing = !!focus && !!q.data && !q.data.some((x) => x.id === focus);
  const full = FULL_READERS.includes(role);

  return (
    <div className="inc-page aud-page">
      <StatusHeader
        crumbs={<><Link to="/verifiche">{t('Verifiche indipendenti')}</Link> / <span aria-current="page">{t('Coinvolgimenti')}</span></>}
        title={t('Coinvolgimenti con gli impieghi')}
        status={
          q.isPending
            ? t('Sto leggendo i coinvolgimenti…')
            : groups.toDecide.length
              ? tp('Un coinvolgimento aspetta la tua decisione: finché non decidi, la proposta non conta (e la revoca non vale).|{count} coinvolgimenti aspettano la tua decisione: finché non decidi, la proposta non conta (e la revoca non vale).', groups.toDecide.length)
              : t('Chi ha dato un parere o un’approvazione su un impiego non può verificarlo per 24 mesi. Qui si registrano i legami che la piattaforma non ricava da sola.')
        }
        actor={
          groups.toDecide.length
            ? { who: 'you', does: groups.toDecide[0].pending === 'revocation' ? t('confermare o respingere la revoca su {system}', { system: sn(groups.toDecide[0].systemId, groups.toDecide[0].systemName, groups.toDecide[0].systemShortName) }) : t('confermare o respingere la proposta su {system}', { system: sn(groups.toDecide[0].systemId, groups.toDecide[0].systemName, groups.toDecide[0].systemShortName) }) }
            : { who: 'none', label: t('Niente da decidere per te'), meanwhile: canPropose ? t('puoi dichiarare un tuo coinvolgimento (conta subito) o proporre quello di un’altra persona (conta quando lo conferma una seconda persona).') : t('puoi dichiarare un tuo coinvolgimento: conta subito.') }
        }
        action={
          groups.toDecide.length ? (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setOpen({ kind: 'confirm', x: groups.toDecide[0] })}>{t('Decidi la prima')}</button>
          ) : (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setAdding('self')}>{t('Dichiara un tuo coinvolgimento')}</button>
          )
        }
      >
        <p className="small">
          {groups.toDecide.length > 0 && <><button type="button" className="link-btn" onClick={() => setAdding('self')}>{t('Dichiara un tuo coinvolgimento')}</button>{canPropose ? ' · ' : ''}</>}
          {canPropose && <button type="button" className="link-btn" onClick={() => setAdding('other')}>{t('Proponi il coinvolgimento di un’altra persona')}</button>}
        </p>
      </StatusHeader>

      {q.isPending ? <Loading lines={4} label={t('Caricamento dei coinvolgimenti…')} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          {focusMissing && (
            <div className="notice" role="status">{t('Il coinvolgimento che cercavi non è più da decidere per te, oppure non è visibile al tuo ruolo: qualcun altro potrebbe aver già deciso.')}</div>
          )}
          {groups.mineToObserve.length > 0 && (
            <div className="notice notice--warn" role="note">
              <strong>{t('Ti riguarda.')}</strong>{' '}
              {groups.mineToObserve.length === 1
                ? (() => {
                    const x = groups.mineToObserve[0];
                    const system = sn(x.systemId, x.systemName, x.systemShortName);
                    const name = x.proposedByName ?? t('Qualcuno');
                    return x.selfDeclared ? t('Hai dichiarato un coinvolgimento a tuo carico su {system}.', { system })
                      : x.pending === 'record' ? t('{name} ha proposto un coinvolgimento a tuo carico su {system}.', { name, system })
                      : t('{name} ha registrato un coinvolgimento a tuo carico su {system}.', { name, system });
                  })()
                : t('Ci sono {count} coinvolgimenti a tuo carico.', { count: groups.mineToObserve.length })}
              {' '}{groups.mineToObserve.every((x) => x.pending)
                ? t('Non decidi tu (decide una seconda persona), ma puoi aggiungere la tua osservazione: la legge chi decide.')
                : groups.mineToObserve.every((x) => !x.pending)
                  ? t('Conta già: per 24 mesi non verifichi quell’impiego. Se è sbagliato, aggiungi la tua osservazione: resta accanto al coinvolgimento e la legge chi ne chiede o ne decide la revoca. Non devi fare altro.')
                  : t('Alcuni contano già, altri aspettano la decisione di una seconda persona: per ognuno puoi aggiungere la tua osservazione, la legge chi decide.')}
              {groups.mineToObserve.length === 1 && (
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => setOpen({ kind: 'observe', x: groups.mineToObserve[0] })}>{t('Aggiungi la tua osservazione')}</button>
                </div>
              )}
            </div>
          )}

          <Section id="inv-dec-h" title={t('Da decidere per te')} hint={t('Decidi tu perché chi propone non conferma mai, e chi è interessato o risponde dell’impiego non decide: decide un CAIO senza conflitti con l’impiego, altrimenti il vertice.')}>
            {groups.toDecide.length === 0 ? <p className="muted">{t('Niente da decidere per te.')}</p> : (
              <ul className="inc-list" aria-label={t('Coinvolgimenti da decidere per te')}>
                {groups.toDecide.map((x) => (
                  <Row key={x.id} x={x} meId={meId} highlight={x.id === focus}>
                    <span className="small">
                      <strong>{x.pending === 'revocation' ? t('Revoca da confermare') : t('Proposta da confermare')}:</strong>{' '}
                      {x.pending === 'revocation'
                        ? `${t('{name} chiede di revocarlo', { name: x.revocationRequest?.requestedByName ?? t('Un’altra persona') })}${x.revocationRequest?.reason ? ` («${x.revocationRequest.reason}»)` : ''}${t('. Finché non decidi resta valido.')}`
                        : t('{name} lo propone. Finché non decidi non conta.', { name: x.proposedByName ?? t('Un’altra persona') })}
                    </span>
                    <span className="inc-row__actions" style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                      <button type="button" className="btn btn--sm btn--primary" onClick={() => setOpen({ kind: 'confirm', x })}>{t('Conferma')}</button>
                      <button type="button" className="btn btn--sm" onClick={() => setOpen({ kind: 'reject', x })}>{t('Respingi')}</button>
                    </span>
                  </Row>
                ))}
              </ul>
            )}
          </Section>

          <Section id="inv-wait-h" title={t('In attesa di conferma')} hint={t('Proposte e revoche che aspetta una seconda persona: qui vedi chi può decidere.')}>
            {groups.waiting.length === 0 ? <p className="muted">{t('Nessuna proposta o revoca in attesa.')}</p> : (
              <ul className="inc-list" aria-label={t('Coinvolgimenti in attesa di conferma')}>
                {groups.waiting.map((x) => {
                  const who = confirersOrNobody(x);
                  const mine = x.userId === meId;
                  const proposer = (x.pending === 'record' ? x.recordedBy : x.revocationRequest?.requestedBy) === meId;
                  return (
                    <Row key={x.id} x={x} meId={meId} highlight={x.id === focus}>
                      <span className="small">
                        <strong>{x.pending === 'revocation' ? t('Revoca chiesta') : t('Proposto, non conta ancora')}:</strong>{' '}
                        {x.pending === 'revocation' ? `${t('da {name}', { name: x.revocationRequest?.requestedByName ?? t('un’altra persona') })}${x.revocationRequest?.reason ? ` («${x.revocationRequest.reason}»)` : ''}${t('; finché non si decide resta valido.')} ` : ''}
                        {who}
                      </span>
                      <span className="small muted">
                        {mine
                          ? x.canObserve ? t('Riguarda te: non decidi tu, ma puoi aggiungere la tua osservazione.') : t('Riguarda te: non decidi tu. La tua osservazione è registrata; non devi fare altro.')
                          : proposer ? t('L’hai chiesto tu: chi propone non conferma. Non devi fare nulla.') : t('Tu non devi fare nulla.')}
                      </span>
                      {x.canObserve && <span style={{ marginTop: 6 }}><button type="button" className="btn btn--sm btn--primary" onClick={() => setOpen({ kind: 'observe', x })}>{t('Aggiungi la tua osservazione')}</button></span>}
                    </Row>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section id="inv-act-h" title={t('In vigore')} hint={canPropose ? t('Contano per l’indipendenza. Se uno è sbagliato, «Chiedi la revoca»: vale quando la conferma una seconda persona. Un coinvolgimento che riguarda te, o un impiego di cui rispondi, lo revoca un’altra persona.') : t('Contano per l’indipendenza di chi verifica.')}>
            {groups.inForce.length === 0 ? (
              <p className="muted">{t('Nessun coinvolgimento in vigore')}{full ? '' : t(' che ti riguardi')}.</p>
            ) : (
              <ul className="inc-list" aria-label={t('Coinvolgimenti in vigore')}>
                {groups.inForce.map((x) => (
                  <Row key={x.id} x={x} meId={meId} highlight={x.id === focus}>
                    {(x.canRevoke || x.canObserve) && (
                      <span className="inc-row__actions" style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                        {x.canRevoke && <button type="button" className="btn btn--sm" onClick={() => setOpen({ kind: 'revoke', x })} aria-label={t('Chiedi la revoca del coinvolgimento di {name} su {system}', { name: x.userName, system: sn(x.systemId, x.systemName, x.systemShortName) })}>{t('Chiedi la revoca')}</button>}
                        {x.canObserve && <button type="button" className="btn btn--sm" onClick={() => setOpen({ kind: 'observe', x })}>{t('Aggiungi la tua osservazione')}</button>}
                      </span>
                    )}
                    {canPropose && !x.canRevoke && x.userId === meId && <span className="small muted">{t('Riguarda te: la revoca la chiede un’altra persona.')}</span>}
                    {canPropose && !x.canRevoke && x.userId !== meId && <span className="small muted">{t('Non puoi chiederne la revoca: rispondi dell’impiego o vi sei parte verificata. Può chiederla un’altra persona tra CAIO e Compliance.')}</span>}
                  </Row>
                ))}
              </ul>
            )}
          </Section>

          <MyConflictsBox />

          {groups.closed.length > 0 && (
            <details className="collapsible">
              <summary>{t('Respinti e revocati')} <span className="inc-details__hint">{groups.closed.length} {t('· restano nel registro, non contano')}</span></summary>
              <ul className="plain-list">
                {groups.closed.map((x) => (
                  <li key={x.id} id={`coinvolgimento-${x.id}`}>
                    <strong>{x.userName}</strong> · {sn(x.systemId, x.systemName, x.systemShortName)}: {x.label} <span className="muted">({x.kindLabel ?? x.kind})</span>
                    <div className="small muted">
                      {x.status === 'rejected'
                        ? `${t('Proposto da {name}, respinto', { name: x.proposedByName ?? x.registeredByName ?? '—' })}${x.decidedAt ? ` ${t('il {date}', { date: longDate(x.decidedAt) })}` : ''}${x.decidedByName ? ` ${t('da {name}', { name: x.decidedByName })}` : ''}${x.decisionReason ? `: «${x.decisionReason}»` : ''}`
                        : `${t('Revocato')}${x.revokedAt ? ` ${t('il {date}', { date: longDate(x.revokedAt) })}` : ''}${x.revokedByName ? t(', confermato da {name}', { name: x.revokedByName }) : ''}${x.revocationReason ? `: «${x.revocationReason}»` : ''}`}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {adding && <RecordDialog mode={adding} onClose={() => setAdding(null)} />}
      {open?.kind === 'revoke' && <RevokeDialog x={open.x} onClose={() => setOpen(null)} />}
      {(open?.kind === 'confirm' || open?.kind === 'reject') && <DecideDialog x={open.x} decision={open.kind} onClose={() => setOpen(null)} />}
      {open?.kind === 'observe' && <ObserveDialog x={open.x} onClose={() => setOpen(null)} />}
    </div>
  );
}

/**
 * audit-0.5.0 (T-192): i conflitti a tuo carico che la piattaforma ricava da sola, impiego per impiego, con il fatto e la data.
 * Se uno non torna: «Non sono d'accordo», una volta sola.
 */
function MyConflictsBox() {
  const sn = useShortNameOf();
  const q = useMyConflicts();
  if (!q.data || q.data.length === 0) return null;
  return (
    <Section id="inv-mine-h" title={t('I tuoi conflitti trovati dalla piattaforma')}
      hint={t('Per questi impieghi non puoi fare da verificatore per 24 mesi dal fatto. Se un fatto non è tuo o la data è sbagliata, dillo con «Non sono d’accordo»: una volta sola; il conflitto resta e la tua nota lo accompagna.')}>
      <ul className="plain-list">
        {q.data.map((s) => (
          <li key={s.systemId}>
            <strong>{(sn(s.systemId, s.systemName, s.systemShortName) || t('Impiego'))}</strong>
            <ConflictList conflicts={s.conflicts} systemId={s.systemId} mine />
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** «Può confermare Roberto Lombardi (organo di vertice).» oppure chi manca. */
function confirersOrNobody(x: Involvement) {
  const who = confirmersText(x);
  return who
    ? (x.pending === 'revocation' ? t('Può confermarla o respingerla {who}.', { who }) : t('Può confermarlo o respingerlo {who}.', { who }))
    : t('Oggi nessuno può decidere (né un CAIO senza conflitti con l’impiego né un membro del vertice): serve che l’amministratore aggiunga una persona ammessa.');
}
