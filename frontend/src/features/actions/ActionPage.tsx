import { isLapsed, lapsedText, MEANWHILE } from '../../lib/pendingReduction';
import { Announce } from '../../components/Announce';
import { PostponementHistory } from './PostponementHistory';
import { PageError } from '../../components/PageError';
import { plainOrigin } from '../incidents/IncidentActionsSection';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { Link, useParams } from 'react-router';
import { ApiError, downloadFile, errorMessage, segregationText } from '../../api/client';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useAcceptRisk, useAction, useAttachProof, useDeclareDone, useIncident, usePeople, usePostponeAction, useUpdateAction, useVerifyAction, type ActionDetail, type Person } from '../../api/incidents';
import { Modal } from '../../components/Modal';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { type NextTone } from '../../components/NextStepBox';
import { RationaleDialog, MIN_RATIONALE } from '../../components/RationaleDialog';
import { Loading } from '../../components/States';
import { clock, dayCountdown, useNow } from '../../lib/countdown';
import { longDate, mediumDate } from '../../lib/format';
import { ACTION_KIND_TEXT, ACTION_STATUS_TEXT, ROLE_TEXT, VERIFIER_ROLES, VERIFY_OUTCOMES, VERIFY_OUTCOME_TEXT } from '../incidents/incidentText';
import { historyText } from '../../lib/auditText';
import { t } from '../../i18n';

const day = (iso: string | null) => (iso ? longDate(iso).replace(/ \d{4}$/, '') : '');
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const tomorrowIso = () => isoDay(new Date(Date.now() + 86_400_000));
const inOneYearIso = () => isoDay(new Date(Date.now() + 366 * 86_400_000));

/**
 * audit-0.3.0: esito «ricorrente» su un'azione di un rilievo. La stessa azione si riapre con una nuova scadenza;
 * per chiuderla serve una prova nuova, caricata dopo la verifica che l'ha riaperta.
 */
export function isReopenedAuditAction(a: ActionDetail) {
  return a.originType === 'audit_finding' && a.status === 'open' && !!a.verifiedAt;
}
function proofsAfterVerification(a: ActionDetail) {
  const since = a.verifiedAt ? Date.parse(a.verifiedAt) : NaN;
  return Number.isNaN(since) ? a.proofs : a.proofs.filter((p) => p.uploadedAt && Date.parse(p.uploadedAt) > since);
}

/** Chi altro può verificare (per spiegare a chi non può). */
function otherVerifiers(a: ActionDetail, people: Person[] | undefined, meId: string | undefined, excluded: Set<string>): string {
  if (a.verifierName && a.verifierId !== meId) return a.verifierName;
  const names = (people ?? []).filter((p) => !p.excluded && !excluded.has(p.id) && p.id !== meId).map((p) => `${p.name} (${ROLE_TEXT[p.role] ?? p.role})`);
  return names.slice(0, 2).join(t(' o ')) || t('una persona di Compliance, Security, Audit o il CAIO');
}

interface Box { tone: NextTone; heading: string; sentence: string; detail?: string | null; action?: ReactNode }

function DeclareDialog({ a, people, excluded, onClose, onDone }: { a: ActionDetail; people: Person[]; excluded: Set<string>; onClose: () => void; onDone: (m: string) => void }) {
  const attach = useAttachProof(a.id);
  const declare = useDeclareDone(a.id);
  const ids = { file: useId(), note: useId(), ver: useId() };
  const [files, setFiles] = useState<File[]>([]);
  const [note, setNote] = useState('');
  // Azione da rilievo di una verifica indipendente: la verifica la fa solo un auditor (audit-0.2.0, V.14 punto 5).
  const fromAudit = a.originType === 'audit_finding';
  const verifiers = people.filter((p) => !p.excluded && !excluded.has(p.id) && (!fromAudit || p.role === 'auditor'));
  const [verifier, setVerifier] = useState(
    a.verifierId && !excluded.has(a.verifierId) ? a.verifierId : a.proposedVerifier?.id ?? verifiers.find((p) => p.role === 'auditor')?.id ?? verifiers[0]?.id ?? '',
  );
  const [err, setErr] = useState<string | null>(null);
  const busy = attach.isPending || declare.isPending;
  const reopened = isReopenedAuditAction(a);
  const freshProofs = reopened ? proofsAfterVerification(a) : a.proofs;

  async function send(e: FormEvent) {
    e.preventDefault();
    if (reopened && freshProofs.length === 0 && files.length === 0) return setErr(t('La verifica del {date} non ha chiuso il rilievo: allega una prova nuova di quello che hai fatto dopo. Le prove di prima non bastano.', { date: day(a.verifiedAt) }));
    if (a.proofs.length === 0 && files.length === 0) return setErr(t('Allega almeno una prova: un documento che mostri che l’azione è fatta.'));
    if (note.trim().length < MIN_RATIONALE) return setErr(t('Scrivi una nota di almeno {n} caratteri: che cosa hai fatto.', { n: MIN_RATIONALE }));
    if (!verifier) return setErr(t('Indica chi verifica.'));
    setErr(null);
    try {
      for (const f of files) await attach.mutateAsync({ file: f });
      await declare.mutateAsync({ rationale: note.trim(), verifierId: verifier });
      onDone(t('Azione dichiarata eseguita: ora {name} ne verificherà l’effetto.', { name: people.find((p) => p.id === verifier)?.name ?? t('il verificatore') }));
    } catch (x) {
      setErr(x instanceof ApiError && x.code === 'PROOF_REQUIRED'
        ? `${x.message ? x.message.replace(/\.$/, '') : t('Serve una prova nuova')}.` + (reopened ? t(' Scegli il file qui sopra e riprova.') : '')
        : errorMessage(x));
    }
  }

  return (
    <Modal title={t('Allega la prova e dichiara eseguita')} description={t('«{title}». Prova attesa: {evidence}.', { title: a.title, evidence: a.expectedEvidence ?? t('un documento che mostri il risultato') })} onClose={onClose} busy={busy}>
      <form className="report-form" onSubmit={send} noValidate>
        <div className="field">
          <label htmlFor={ids.file} className="field__label">{reopened ? (freshProofs.length ? t('Altre prove nuove (facoltativo)') : t('La prova nuova')) : a.proofs.length ? t('Altre prove (facoltativo)') : t('La prova')}</label>
          <input id={ids.file} className="input" type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          {reopened && !freshProofs.length && <span className="field__hint aud-warn-text">{t('Il problema si è ripresentato dopo la verifica del {date}: serve una prova di quello che hai fatto dopo quella data.', { date: day(a.verifiedAt) })}</span>}
          {reopened && freshProofs.length > 0 && <span className="field__hint">{t('Prove nuove già allegate: {list}.', { list: freshProofs.map((p) => p.filename).join(', ') })}</span>}
          {!reopened && a.proofs.length > 0 && <span className="field__hint">{t('Già allegate: {list}.', { list: a.proofs.map((p) => p.filename).join(', ') })}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.note} className="field__label">{t('Che cosa hai fatto')}</label>
          <textarea id={ids.note} className="textarea" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.ver} className="field__label">{t('Chi verifica che abbia funzionato')}</label>
          <select id={ids.ver} className="select" value={verifier} onChange={(e) => setVerifier(e.target.value)}>
            {verifiers.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {ROLE_TEXT[p.role] ?? p.role}</option>
            ))}
          </select>
          <span className="field__hint">{fromAudit ? t('Nasce da una verifica indipendente: l’effetto lo verifica un auditor, di solito chi ha condotto la verifica.') : t('Non puoi essere tu, né chi segue l’incidente: l’effetto lo verifica un’altra persona.')}</span>
          {fromAudit && verifiers.length === 0 && <span className="field__hint aud-warn-text">{t('Non c’è un auditor disponibile: chiedi all’amministratore di aggiungerne uno.')}</span>}
        </div>
        {err && <div className="notice notice--warn" role="alert">{err}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Invio…') : t('Dichiara eseguita')}</button>
        </div>
      </form>
    </Modal>
  );
}

function VerifyDialog({ a, onClose, onDone }: { a: ActionDetail; onClose: () => void; onDone: (m: string) => void }) {
  const verify = useVerifyAction(a.id);
  const ids = { o: useId(), d: useId() };
  const [outcome, setOutcome] = useState<string>('');
  const [newDue, setNewDue] = useState('');
  return (
    <RationaleDialog
      title={t('Verifica l’azione')}
      description={t('Il criterio era: «{text}».', { text: a.closureCriterion })}
      confirmLabel={t('Registra la verifica')}
      pending={verify.isPending}
      serverError={
        verify.isError
          ? verify.error instanceof ApiError && verify.error.code === 'OBSERVATION_PERIOD_RUNNING'
            ? t('Il periodo di osservazione finisce il {date}: prima non si può dire che ha funzionato.', { date: day(String(verify.error.details.availableFrom ?? a.verifiableFrom)) })
            : verify.error instanceof ApiError && verify.error.code === 'SEGREGATION_OF_DUTIES' && verify.error.details.rule
              ? segregationText(verify.error)
              : verify.error instanceof ApiError && verify.error.code === 'SEGREGATION_OF_DUTIES'
              ? t('Non puoi verificare questa azione perché l’hai eseguita tu.')
              : verify.error instanceof ApiError && verify.error.status === 403 && a.originType === 'audit_finding'
                ? t('Questa azione nasce da una verifica indipendente: la verifica la fa un auditor, non puoi farla tu.')
                : errorMessage(verify.error)
          : undefined
      }
      validateExtra={() => (!outcome ? t('Scegli l’esito.') : outcome === 'not_done' && !newDue ? t('Indica la nuova scadenza.') : null)}
      onClose={onClose}
      onSubmit={(rationale) =>
        verify.mutate(
          { outcome: outcome as 'effective', rationale, ...(outcome === 'not_done' ? { newDueDate: newDue } : {}) },
          {
            onSuccess: (r) =>
              onDone(
                // audit-0.3.0: «ricorrente» su un'azione di un rilievo riapre la stessa azione (reopened: true)
                r && typeof r === 'object' && (r as { reopened?: unknown }).reopened === true
                  ? t('Verifica registrata: il problema si è ripresentato. L’azione è riaperta per {name}, con una nuova scadenza: per chiuderla servirà una prova nuova.', { name: a.ownerName ?? t('chi la esegue') })
                  : t('Verifica registrata: {outcome}.', { outcome: VERIFY_OUTCOME_TEXT[outcome] }),
              ),
          },
        )
      }
    >
      <fieldset className="field choice">
        <legend className="field__label">{t('Com’è andata?')}</legend>
        <div className="choice__col">
          {VERIFY_OUTCOMES.map((o) => ({
            ...o,
            // audit-0.3.0: sul rilievo di una verifica «ricorrente» non chiude: la stessa azione si riapre
            help: a.originType === 'audit_finding' && o.value === 'recurrent' ? t('Il rilievo resta aperto: questa stessa azione si riapre con una nuova scadenza e servirà una prova nuova.') : o.help,
          })).map((o) => (
            <label key={o.value} className={`choice__pill choice__pill--wide${outcome === o.value ? ' is-on' : ''}`}>
              <input type="radio" name={ids.o} value={o.value} checked={outcome === o.value} onChange={() => setOutcome(o.value)} />
              <span>
                {o.label}
                <span className="choice__example">{o.help}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {outcome === 'not_done' && (
        <div className="field">
          <label htmlFor={ids.d} className="field__label">{t('Nuova scadenza')}</label>
          <input id={ids.d} className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={newDue} onChange={(e) => setNewDue(e.target.value)} />
        </div>
      )}
    </RationaleDialog>
  );
}


/** Pagina azione (§7.10): stato e prossimo passo, poi responsabile · scadenza · criterio di chiusura (bloccato). */
export function ActionPage() {
  const { actionId } = useParams();
  // cambiando utente o azione la pagina riparte da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[actionId]}>
      <ActionView />
    </ResetPerViewer>
  );
}

function ActionView() {
  const sn = useShortNameOf();
  const { actionId } = useParams();
  const q = useAction(actionId);
  const me = useMe();
  // chi può verificare questa azione, con il motivo per chi è escluso (GET /people, modifica 13)
  const people = usePeople('action_verifier', { actionId }, !!actionId);
  // l'ora di riferimento si rinfresca anche all'arrivo di dati nuovi: se l'azione viene dichiarata eseguita
  // mentre la pagina è aperta, il periodo di osservazione non sembra ancora in corso
  const now = useNow(60_000, q.dataUpdatedAt);
  const postpone = usePostponeAction(actionId ?? '');
  const update = useUpdateAction(actionId ?? '');
  const acceptRisk = useAcceptRisk(actionId ?? '');
  const origin = useIncident(q.data?.originType === 'incident' ? q.data.originId ?? undefined : undefined);
  const [verRationale, setVerRationale] = useState('');
  const [verErr, setVerErr] = useState<string | null>(null);
  const [riskUntil, setRiskUntil] = useState('');
  const [riskOpen, setRiskOpen] = useState(false);
  const riskField = useId();
  const verWhy = useId();
  const [dialog, setDialog] = useState<'declare' | 'verify' | 'postpone' | 'risk' | null>(null);
  const [announce, setAnnounce] = useState('');
  const [newDue, setNewDue] = useState('');
  const [verifierEdit, setVerifierEdit] = useState<string | null>(null);
  const postponeField = useId();
  const verField = useId();

  if (q.isPending) return <Loading lines={6} label={t('Caricamento dell’azione…')} />;
  if (q.isError) return <PageError title={t('Azione')} error={q.error} onRetry={() => void q.refetch()} back={{ to: '/azioni', label: t('Azioni') }} />;
  const a = q.data;
  const meId = me.data?.id;
  const isOwner = a.ownerId === meId;
  // non verificano: chi esegue l'azione e chi segue l'incidente da cui nasce (AC.5)
  const managerId = origin.data?.people.incidentManager?.id ?? null;
  const excluded = new Set([a.ownerId, managerId, ...(people.data ?? []).filter((p) => p.excluded).map((p) => p.id)].filter((x): x is string => !!x));
  const isManager = !!meId && meId === managerId && !isOwner;
  const cd = a.status === 'open' ? dayCountdown(a.dueDate, now) : null;
  const observing = !!a.verifiableFrom && new Date(a.verifiableFrom) > now;
  const done = (m: string) => {
    setDialog(null);
    setAnnounce(m);
  };

  const reopened = isReopenedAuditAction(a);
  let box: Box;
  if (a.status === 'open') {
    box = isOwner
      ? {
          tone: 'you',
          heading: reopened ? t('Tocca a te: rifare l’intervento, il problema si è ripresentato') : t('Tocca a te: fare quanto dice il titolo e allegare la prova'),
          sentence: reopened
            ? t('La verifica del {date}{by} ha trovato che il problema è tornato: l’azione è riaperta, entro il {due}{cd}. Rifai l’intervento, poi allega una prova nuova, caricata dopo quella verifica.', { date: day(a.verifiedAt), by: a.verifiedByName ? ` (${a.verifiedByName})` : '', due: day(a.dueDate), cd: cd ? ` (${cd.text})` : '' })
            : t('Entro il {due}{cd}. Quando hai finito allega la prova: poi {name} verificherà che funzioni.', { due: day(a.dueDate), cd: cd ? ` (${cd.text})` : '', name: a.verifierName ?? t('un’altra persona') }),
          detail: a.proofs.length ? t('Prove già allegate: {n}.', { n: a.proofs.length }) : null,
          action: a.allowedActions.includes('declare_done') ? (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setDialog('declare')}>
              {t('Allega la prova e dichiara eseguita')}
            </button>
          ) : null,
        }
      : {
          tone: 'waiting',
          heading: t('In attesa di {name}', { name: a.ownerName ?? t('chi la esegue') }),
          sentence: reopened
            ? t('Riaperta dopo la verifica del {date}: il problema si è ripresentato. Deve rifarla entro il {due}{cd} e allegare una prova nuova.', { date: day(a.verifiedAt), due: day(a.dueDate), cd: cd ? ` (${cd.text})` : '' })
            : t('Deve eseguirla entro il {due}{cd} e allegare la prova.', { due: day(a.dueDate), cd: cd ? ` (${cd.text})` : '' }),
          detail: a.verifierName ? t('Poi {name} ne verificherà l’effetto.', { name: a.verifierName }) : null,
        };
  } else if (a.status === 'declared_done') {
    const canVerify = a.allowedActions.includes('verify');
    if (canVerify && observing) {
      box = { tone: 'waiting', heading: t('Da verificare dal {date}', { date: day(a.verifiableFrom) }), sentence: t('{name} ha dichiarato eseguita l’azione. Il periodo di osservazione finisce il {date}: prima non si può verificare l’effetto.', { name: a.declaredDoneByName ?? a.ownerName, date: day(a.verifiableFrom) }), detail: t('Riceverai un promemoria quel giorno.') };
    } else if (canVerify) {
      box = {
        tone: 'you',
        heading: t('Tocca a te: verificare'),
        sentence: t('Il criterio era: «{text}». Controlla la prova e decidi.', { text: a.closureCriterion }),
        detail: t('Eseguita da {name}{when}.', { name: a.ownerName, when: a.declaredDoneAt ? t(' il {date}', { date: day(a.declaredDoneAt) }) : '' }),
        action: (
          <button type="button" className="btn btn--primary btn--cta" onClick={() => setDialog('verify')}>
            {t('Verifica')}
          </button>
        ),
      };
    } else if (isOwner || isManager) {
      box = {
        tone: 'waiting',
        heading: t('In attesa della verifica di {name}', { name: a.verifierName ?? t('un’altra persona') }),
        sentence: observing ? t('Si potrà verificare l’effetto dal {date}, alla fine del periodo di osservazione.', { date: day(a.verifiableFrom) }) : t('Ora va verificato che abbia funzionato.'),
        detail: t('Non puoi verificare questa azione perché {why}: può farlo {who}.', { why: isOwner ? t('l’hai eseguita tu') : t('segui l’incidente da cui nasce'), who: otherVerifiers(a, people.data, meId, excluded) }),
      };
    } else {
      box = {
        tone: 'waiting',
        heading: t('In attesa della verifica di {name}', { name: a.verifierName ?? t('un’altra persona') }),
        sentence: observing ? t('Si potrà verificare l’effetto dal {date}.', { date: day(a.verifiableFrom) }) : t('L’azione è dichiarata eseguita: ora va verificato che abbia funzionato.'),
        detail: a.verifierName && me.data && VERIFIER_ROLES.includes(String(me.data.role)) ? t('La verifica è stata affidata a {name}: non puoi farla tu al suo posto.', { name: a.verifierName }) : null,
      };
    }
  } else if (a.status === 'closed') {
    box = { tone: 'calm', heading: t('Chiusa con verifica'), sentence: t('{name} l’ha verificata{when}: {outcome}.', { name: a.verifiedByName ?? t('Un’altra persona'), when: a.verifiedAt ? t(' il {date}', { date: day(a.verifiedAt) }) : '', outcome: VERIFY_OUTCOME_TEXT[a.verificationOutcome ?? ''] ?? t('esito registrato') }) };
  } else if (a.status === 'under_review') {
    // contratto 0.9.6 (T-204/T-205): il riesame non ferma l'esecuzione; chi decide può essere anche il vertice di riserva
    const canDeclare = a.allowedActions.includes('declare_done');
    box = canDeclare
      ? {
          tone: 'you',
          heading: t('Tocca a te: puoi comunque eseguirla'),
          sentence: t('È in riesame dopo il terzo rinvio, ma il riesame non ferma l’esecuzione. Nel frattempo vale: {meanwhile} Se la esegui, allega la prova e dichiarala eseguita: il riesame si chiude da solo.', { meanwhile: MEANWHILE.action_review }),
          detail: a.proofs.length ? t('Prove già allegate: {n}.', { n: a.proofs.length }) : null,
          action: (
            <button type="button" className="btn btn--primary btn--cta" onClick={() => setDialog('declare')}>
              {t('Allega la prova e dichiara eseguita')}
            </button>
          ),
        }
      : {
          tone: 'waiting',
          heading: t('In riesame: decide un’altra persona'),
          sentence: t('È stato chiesto un terzo rinvio: chi decide sceglie se riformularla, darle più tempo o ritirarla. Nel frattempo vale: {meanwhile}', { meanwhile: MEANWHILE.action_review }),
          detail: t('Il riesame non ferma l’esecuzione: chi la esegue può ancora allegare la prova e dichiararla eseguita.'),
        };
  } else {
    box = { tone: 'calm', heading: a.statusLabel ?? ACTION_STATUS_TEXT[a.status] ?? a.status, sentence: t('Non c’è niente da fare su questa azione.') };
  }

  // Quando il server indica un'azione principale si usano le sue parole; un'attività da aprire (es. il riesame) diventa il pulsante.
  if (a.next?.primaryAction) {
    const pa = a.next.primaryAction;
    box = {
      ...box,
      tone: 'you',
      // audit-0.3.0: sull'azione riaperta da un esito «ricorrente» il registro dà la frase generica; teniamo la nostra,
      // che dice perché si rifà e che serve una prova nuova
      heading: reopened && isOwner ? box.heading : a.next.heading || box.heading,
      sentence: reopened && isOwner ? box.sentence : a.next.sentence || box.sentence,
      action:
        pa.kind === 'open_finding' && a.auditFindingId ? (
          <Link className="btn btn--primary btn--cta" to={`/verifiche/rilievi/${a.auditFindingId}`}>{pa.label}</Link>
        ) : pa.kind === 'open_engagement' && a.auditEngagementId ? (
          <Link className="btn btn--primary btn--cta" to={`/verifiche/incarichi/${a.auditEngagementId}`}>{pa.label}</Link>
        ) : box.action ?? (pa.taskId ? (
          <Link className="btn btn--primary btn--cta" to={`/attivita/${pa.taskId}`}>
            {pa.label}
          </Link>
        ) : null),
    };
  }
  const verifierCandidates = people.data ?? [];
  const canPostpone = a.allowedActions.includes('postpone');

  return (
    <div className="inc-page">
      <StatusHeader
        crumbs={<><Link to="/azioni">{t('Azioni')}</Link> / <span aria-current="page">{t('questa azione')}</span></>}
        badge={{ text: a.statusLabel ?? ACTION_STATUS_TEXT[a.status] ?? a.status, tone: a.overdue ? 'warn' : a.status === 'closed' ? 'calm' : 'specific' }}
        title={a.title}
        status={box.sentence}
        actor={nextActor(box.heading, box.tone === 'you', box.detail ?? (box.tone === 'you' ? null : t('niente da fare per te; ti avvisiamo quando cambia qualcosa.')))}
        action={box.action ?? undefined}
        tone={cd?.overdue && box.tone !== 'calm' ? 'warn' : box.tone === 'calm' ? 'done' : 'default'}
      >
        <p className="small muted">
          {a.dutyKind === 'early_verification' ? t('Verifica anticipata chiesta dal controllo fatto da una persona') : a.kind ? t('Azione {kind}', { kind: ACTION_KIND_TEXT[a.kind] ?? a.kind }) : t('Azione')}
          {a.originType === 'incident' && a.originId ? (
            <>
              {' · '}
              <Link to={`/incidenti/${a.originId}`} title={a.originCode ? t('Codice dell’incidente: {code}', { code: a.originCode }) : undefined}>{plainOrigin(a.originLabel) ?? t('nasce da un incidente')}</Link>
            </>
          ) : a.originType === 'oversight' && a.originId ? (
            <>
              {' · '}
              <Link to={`/sorveglianza/punti/${a.originId}`}>{plainOrigin(a.originLabel) ?? t('nasce da un controllo fatto da una persona')}</Link>
            </>
          ) : a.originType === 'audit_finding' && a.auditFindingId ? (
            <>
              {' · '}
              <Link to={`/verifiche/rilievi/${a.auditFindingId}`}>{plainOrigin(a.originLabel) ?? t('nasce da una verifica indipendente')}</Link>
            </>
          ) : a.originLabel ? ` · ${plainOrigin(a.originLabel)}` : ''}
          {a.systemName ? ` · ${sn(a.systemId, a.systemName, a.systemShortName)}` : ''}
        </p>
      </StatusHeader>
      <Announce text={announce} />

      <dl className="act-facts">
        <div>
          <dt>{t('Responsabile')}</dt>
          <dd>{a.ownerName ?? '—'}</dd>
        </div>
        <div>
          <dt>{t('Scadenza')}</dt>
          <dd>
            {mediumDate(a.dueDate)}
            {cd && <span className={`times__note${cd.overdue ? ' is-overdue' : ''}`}>{cd.text}</span>}
            {a.originalDueDate && a.originalDueDate !== a.dueDate && <span className="times__note">{t('in origine {date} · rinvii: {n}', { date: mediumDate(a.originalDueDate), n: a.postponements })}</span>}
          </dd>
        </div>
        <div className="act-facts__wide">
          <dt>
            {t('Criterio di chiusura')}
            <span className="times__note">{t('fissato alla creazione, non si modifica')}</span>
          </dt>
          <dd>{a.closureCriterion}</dd>
        </div>
        <div>
          <dt>{t('Chi verifica')}</dt>
          <dd>
            {a.verifierName ?? t('da indicare')}
            {a.allowedActions.includes('edit') && verifierEdit === null && (
              <button type="button" className="link-btn small" onClick={() => { update.reset(); setVerRationale(''); setVerErr(null); setVerifierEdit(a.verifierId ?? ''); }}>
                {' '}{t('cambia')}
              </button>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('Prova attesa')}</dt>
          <dd>{a.expectedEvidence ?? '—'}</dd>
        </div>
      </dl>

      {verifierEdit !== null && (
        <form
          className="measure-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (verRationale.trim().length < MIN_RATIONALE) {
              setVerErr(t('Scrivi almeno {n} caratteri: perché cambia chi verifica.', { n: MIN_RATIONALE }));
              return;
            }
            setVerErr(null);
            update.mutate({ verifierId: verifierEdit, rationale: verRationale.trim() }, { onSuccess: () => { setVerifierEdit(null); setAnnounce(t('Verificatore aggiornato.')); } });
          }}
        >
          <div className="field">
            <label htmlFor={verField} className="field__label">{t('Chi verifica')}</label>
            <select id={verField} className="select" value={verifierEdit} onChange={(e) => setVerifierEdit(e.target.value)}>
              <option value="">{t('— scegli —')}</option>
              {verifierCandidates.map((p) => (
                <option key={p.id} value={p.id} disabled={excluded.has(p.id)} title={p.excludedReason ?? undefined}>
                  {p.name} · {ROLE_TEXT[p.role] ?? p.role}
                  {p.excluded && p.excludedReason ? t(' — non può: {reason}', { reason: `${p.excludedReason.charAt(0).toLowerCase()}${p.excludedReason.slice(1)}` }) : p.id === a.ownerId ? t(' — non può: è chi la esegue') : excluded.has(p.id) ? t(' — non può: segue l’incidente') : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={verWhy} className="field__label">{t('Perché (obbligatorio)')}</label>
            <textarea id={verWhy} className="textarea" value={verRationale} onChange={(e) => setVerRationale(e.target.value)} />
            {verErr && <span className="field__error" role="alert">{verErr}</span>}
          </div>
          {update.isError && <div className="notice notice--warn" role="alert">{update.error instanceof ApiError && update.error.code === 'SEGREGATION_OF_DUTIES' && !update.error.details.rule ? t('Chi verifica non può essere chi esegue l’azione.') : errorMessage(update.error)}</div>}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={() => setVerifierEdit(null)}>{t('Annulla')}</button>
            <button type="submit" className="btn btn--primary" disabled={!verifierEdit || update.isPending}>{t('Salva')}</button>
          </div>
        </form>
      )}

      <section className="card" aria-labelledby="proofs-h">
        <h2 id="proofs-h" className="card__title">{t('Prove')}</h2>
        {a.proofs.length === 0 ? (
          <p className="muted">{t('Nessuna prova allegata.')}</p>
        ) : (
          <ul className="plain-list">
            {a.proofs.map((p) => (
              <li key={p.documentId}>
                <strong>{p.filename}</strong>
                <span className="small muted">
                  {' '}
                  · {p.uploadedByName ?? '—'}, {mediumDate(p.uploadedAt)}
                  {p.sha256 ? t(' · impronta {hash}…', { hash: p.sha256.slice(0, 12) }) : ''}
                </span>{' '}
                <button type="button" className="link-btn small" onClick={() => void downloadFile(`/actions/${encodeURIComponent(a.id)}/proofs/${encodeURIComponent(p.documentId)}/file`, p.filename).catch((err) => setAnnounce(errorMessage(err)))}>
                  {t('scarica')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {a.doneNote && <p className="small">{t('Nota di chi l’ha eseguita: «{text}»', { text: a.doneNote })}</p>}
      </section>

      <PostponementHistory a={a} />

      {canPostpone && (
        <details className="collapsible">
          <summary>{t('Non ce la fai entro la scadenza?')}</summary>
          <p className="small">
            {t('Puoi chiedere un rinvio motivato.')}{' '}
            {/* 0.10.0: chi approverebbe il prossimo rinvio (o deciderebbe il riesame) lo dice il server, prima */}
            {a.nextPostponement?.text ?? t('Lo approva un’altra persona. Dopo due rinvii decide il CAIO con un riesame.')}{t(' Rinvii finora: {n}.', { n: a.postponements })}
          </p>
          <button type="button" className="btn" onClick={() => { postpone.reset(); setNewDue(''); setDialog('postpone'); }}>
            {t('Chiedi un rinvio')}
          </button>
        </details>
      )}

      {a.allowedActions.includes('accept_risk') && (
        <details className="collapsible" open={riskOpen} onToggle={(e) => setRiskOpen((e.target as HTMLDetailsElement).open)}>
          <summary>{t('Decidere di non agire (solo CAIO)')}</summary>
          <p className="small">{t('Puoi accettare il rischio con una motivazione e una scadenza (da domani, al massimo 12 mesi): alla scadenza l’azione torna da fare. Non è possibile se l’azione rimedia a un obbligo di legge, né se sei tu a doverla eseguire.')}</p>
          <button type="button" className="btn" onClick={() => { acceptRisk.reset(); setRiskUntil(''); setDialog('risk'); }}>
            {t('Accetta il rischio')}
          </button>
        </details>
      )}

      {a.history.length > 0 && (
        <details className="collapsible">
          <summary>{t('Storia')}</summary>
          <ol className="timeline">
            {a.history.map((e) => (
              <li key={e.id}>
                <span className="timeline__when">{mediumDate(e.occurredAt)} {clock(e.occurredAt)}</span> {historyText(e)}
                {e.actorName ? ` — ${e.actorName}` : ''}
                {e.rationale && <div className="small muted">«{e.rationale}»</div>}
              </li>
            ))}
          </ol>
        </details>
      )}

      {dialog === 'declare' && <DeclareDialog a={a} people={people.data ?? []} excluded={excluded} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'risk' && (
        <RationaleDialog
          title={t('Accetta il rischio')}
          description={t('Decidi di non eseguire l’azione per un periodo, motivando. La decisione resta nel registro.')}
          confirmLabel={t('Accetta il rischio')}
          danger
          pending={acceptRisk.isPending}
          serverError={
            acceptRisk.isError
              ? acceptRisk.error instanceof ApiError && acceptRisk.error.code === 'DECIDE_FROM_FINDING'
                ? <>{t('Questa azione nasce da un rilievo di una verifica indipendente: il rischio si accetta dalla pagina del rilievo, con la decisione sul rilievo.')} {a.auditFindingId && <Link to={`/verifiche/rilievi/${a.auditFindingId}`}>{t('Apri il rilievo')}</Link>}</>
                : acceptRisk.error instanceof ApiError && acceptRisk.error.code === 'SEGREGATION_OF_DUTIES' && acceptRisk.error.details.rule
                  ? segregationText(acceptRisk.error)
                  : acceptRisk.error instanceof ApiError && acceptRisk.error.code === 'SEGREGATION_OF_DUTIES'
                  ? t('Non puoi accettare il rischio su un’azione che devi eseguire tu: lo decide un altro CAIO, oppure esegui l’azione.')
                  : acceptRisk.error instanceof ApiError && acceptRisk.error.code === 'VALIDATION_ERROR' && acceptRisk.error.details.field === 'until'
                    ? t('Fino a quando: scegli una data da domani a 12 mesi da oggi.')
                    : errorMessage(acceptRisk.error)
              : undefined
          }
          validateExtra={() => (!riskUntil ? t('Indica fino a quando.') : riskUntil < tomorrowIso() || riskUntil > inOneYearIso() ? t('Fino a quando: scegli una data da domani a 12 mesi da oggi.') : null)}
          onClose={() => setDialog(null)}
          onSubmit={(rationale) => acceptRisk.mutate({ rationale, until: riskUntil }, { onSuccess: () => done(t('Rischio accettato e registrato.')) })}
        >
          <div className="field">
            <label htmlFor={riskField} className="field__label">{t('Fino a quando')}</label>
            <input id={riskField} className="input" type="date" min={tomorrowIso()} max={inOneYearIso()} value={riskUntil} onChange={(e) => setRiskUntil(e.target.value)} />
            <span className="field__hint small muted">{t('Da domani, al massimo 12 mesi.')}</span>
          </div>
        </RationaleDialog>
      )}
      {dialog === 'verify' && <VerifyDialog a={a} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'postpone' && (
        <RationaleDialog
          title={t('Chiedi un rinvio')}
          description={t('Indica la nuova data e perché serve più tempo. La scadenza originale resta nel registro.') + (a.nextPostponement?.text ? ` ${a.nextPostponement.text}` : '')}
          confirmLabel={t('Chiedi il rinvio')}
          pending={postpone.isPending}
          serverError={postpone.isError ? errorMessage(postpone.error) : undefined}
          validateExtra={() => (!newDue || newDue <= (a.dueDate ?? '') ? t('Indica una data successiva alla scadenza attuale.') : null)}
          onClose={() => setDialog(null)}
          onSubmit={(rationale) =>
            postpone.mutate(
              { newDueDate: newDue, rationale },
              {
                onSuccess: (r) => done(isLapsed(r) ? lapsedText('action_postponement') : t('Rinvio chiesto: ora decide {name}. Nel frattempo vale la scadenza attuale.', { name: a.nextPostponement?.deciderName ?? t('un’altra persona') })),
                onError: (err) => {
                  if (err instanceof ApiError && err.code === 'POSTPONEMENT_LIMIT_REACHED') done(t('Rinvii esauriti: la richiesta è passata al CAIO per un riesame.'));
                },
              },
            )
          }
        >
          <div className="field">
            <label htmlFor={postponeField} className="field__label">{t('Nuova scadenza')}</label>
            <input id={postponeField} className="input" type="date" min={a.dueDate ?? undefined} value={newDue} onChange={(e) => setNewDue(e.target.value)} />
          </div>
        </RationaleDialog>
      )}
    </div>
  );
}
