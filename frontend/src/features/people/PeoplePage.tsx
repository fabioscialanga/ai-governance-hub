import { useRef, useState } from 'react';
import { PageError } from '../../components/PageError';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useClearance, useClosedPersons, useCollections, usePeopleOverview, usePersonRoles, type Count, type PersonRole } from '../../api/people';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { ErrorState, Loading } from '../../components/States';
import { mediumDate } from '../../lib/format';
import { AddPersonDialog, AssessmentDialog, ClosePersonDialog, GrantDialog, IdentityDialog, INDEPENDENCE_LOST_TEXT, ReviewDialog } from './PeopleDialogs';
import { COLLECTION_STATUS_TEXT, STATE_TEXT, SUPPRESSED_HELP, SUPPRESSED_TEXT } from './peopleText';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Un numero su persone o, sotto la soglia di numerosità, «troppo pochi per essere mostrati» (mai zero). */
export function CountValue({ c }: { c: Count }) {
  if (c.suppressed) {
    return (
      <span className="suppressed" title={SUPPRESSED_HELP}>
        {SUPPRESSED_TEXT}
        <span className="sr-only"> ({SUPPRESSED_HELP})</span>
      </span>
    );
  }
  if (c.band === 'hidden') return <span className="suppressed" title={t('Non si mostra per proteggere la riservatezza: si ricaverebbe un gruppo troppo piccolo.')}>{t('non mostrato per riservatezza')}</span>;
  if (c.band === 'lt_k') return <>{t('meno di 5 su {total}', { total: c.denominator })}</>;
  return (
    <>
      {t('{count} su {total}', { count: c.numerator, total: c.denominator })}
    </>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="times__item">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

type Kind = 'identity' | 'assess' | 'grant' | 'review' | 'close';
type Dialog = { kind: Kind; row: PersonRole } | { kind: 'add' } | null;

/** Quattro passi della sequenza (mvp3-0.4.0): identità → verifica → conferma → concessione. */
const STEPS = [t('Chi è'), t('Verifica'), t('Conferma'), t('Concessione')] as const;

/** Dove si trova la riga e l'unica cosa da fare adesso, dal campo `nextStep` del server. */
function stepOf(r: PersonRole): { at: number; text: string; action: { kind: Kind; label: string } | null; who: 'hr' | 'other' | null } {
  if (r.identity === 'closed') return { at: -1, text: t('Persona chiusa per identità sbagliata: va inserita di nuovo con l’identità corretta.'), action: null, who: 'hr' };
  if (r.endedOn) return { at: -1, text: t('Ruolo terminato.'), action: null, who: null };
  switch (r.nextStep) {
    case 'resolve_identity':
      return { at: 0, text: t('Adesso: dire chi è (un utente della piattaforma o no). Prima non si può registrare la verifica.'), action: { kind: 'identity', label: t('Chiarisci chi è') }, who: 'hr' };
    case 'resolve_contest':
      // mvp3-0.4.1: l'utente collegato ha detto «non sono io»: decide una seconda persona, HR non ha pulsanti
      return { at: 0, text: t('Identità contestata dall’utente collegato: una seconda persona decide se il ruolo è ancora occupato (lo trova nelle sue attività). Intanto conta come scoperto.'), action: null, who: 'other' };
    case 'await_link_confirmation':
      return { at: 0, text: t('Adesso: l’utente proposto deve confermare di essere questa persona. Lo trova nelle sue attività.'), action: null, who: 'other' };
    case 'record_assessment':
      return { at: 1, text: r.state === 'expired' || r.state === 'expiring' ? t('Adesso: registrare una nuova verifica (la qualificazione scade).') : t('Adesso: registrare la verifica della competenza.'), action: { kind: 'assess', label: t('Registra la verifica') }, who: 'hr' };
    case 'await_confirmation':
      return { at: 2, text: t('Adesso: chi ha condotto la verifica (o un testimone) deve confermarla. La trova nelle sue attività.'), action: null, who: 'other' };
    case 'grant':
      return { at: 3, text: t('Adesso: decidere la concessione. La decide una persona diversa da chi ha verificato o registrato.'), action: { kind: 'grant', label: t('Concedi') }, who: 'hr' };
    case 'close_review':
      return {
        at: 4,
        text: r.qualification?.reviewReason
          ? t('La qualificazione è in riesame e per ora non conta: {reason}.', { reason: r.qualification.reviewReason.replace(/\.$/, '') })
          : r.qualification?.reviewTrigger === 'independence_lost'
            ? INDEPENDENCE_LOST_TEXT
            : t('Adesso: chiudere il riesame della qualificazione.'),
        action: { kind: 'review', label: t('Chiudi il riesame') },
        who: 'hr',
      };
    default:
      return { at: 4, text: STATE_TEXT[r.state] ?? r.state, action: null, who: null };
  }
}

const IDENTITY_TEXT: Record<string, string> = {
  linked: t('collegata al suo utente'),
  declared: t('non è un utente della piattaforma'),
  pending_link: t('collegamento in attesa di conferma'),
  unresolved: t('chi è: da chiarire'),
  contested: t('identità contestata'),
  closed: t('chiusa'),
};

function Steps({ at, review }: { at: number; review: boolean }) {
  return (
    <ol className="seq" aria-label={t('A che punto è')}>
      {STEPS.map((label, i) => {
        const state = at > i ? 'done' : at === i ? 'now' : 'todo';
        return (
          <li key={label} className={`seq__step seq__step--${state}`} aria-current={state === 'now' ? 'step' : undefined}>
            <span className="seq__dot" aria-hidden="true">{state === 'done' ? '✓' : i + 1}</span>
            <span className="seq__label">{label}</span>
            <span className="sr-only">{state === 'done' ? t(' (fatto)') : state === 'now' ? t(' (adesso)') : t(' (dopo)')}</span>
          </li>
        );
      })}
      {review && (
        <li className="seq__step seq__step--now" aria-current="step">
          <span className="seq__dot" aria-hidden="true">!</span>
          <span className="seq__label">{t('Riesame')}</span>
        </li>
      )}
    </ol>
  );
}

function RoleRow({ r, onAction, canAct, isHr }: { r: PersonRole; onAction: (kind: Kind) => void; canAct: boolean; isHr: boolean }) {
  const sn = useShortNameOf();
  const st = stepOf(r);
  const qualified = r.nextStep === null && ['qualified', 'expiring'].includes(r.state);
  return (
    <li className="act-row person-row">
      <div className="act-row__link">
        <span className="act-row__title">
          {r.pseudonym}
          {r.displayName ? ` · ${r.displayName}` : ''}
        </span>
        <span className="act-row__meta">
          {r.roleName}
          {r.systemName ? t(' su {system}', { system: sn(r.systemId, r.systemName, r.systemShortName) }) : ''}
          {r.priorityClass ? t(' · priorità {level}', { level: r.priorityClass }) : ''}
          {r.membership === 'pending_confirmation' ? t(' · da confermare') : ''}
          {r.identity ? ` · ${IDENTITY_TEXT[r.identity] ?? r.identity}` : ''}
        </span>
        {st.at >= 0 && <Steps at={qualified ? 4 : Math.min(st.at, 4)} review={r.nextStep === 'close_review'} />}
        <span className={`person-row__now${st.who === 'other' ? ' is-waiting' : ''}`}>
          {qualified ? `${t('Qualificata')}${r.qualification?.validUntil ? t(' fino al {date}', { date: mediumDate(r.qualification.validUntil) }) : ''}.` : st.text}
        </span>
      </div>
      <div className="person-row__actions">
        {canAct && st.action && (isHr || st.action.kind === 'assess') && (
          <button type="button" className="btn btn--primary btn--sm" onClick={() => onAction(st.action!.kind)}>
            {st.action.label}
          </button>
        )}
        {isHr && r.personId && (r.identity === 'linked' || r.identity === 'declared') && !r.endedOn && (
          <button type="button" className="link-btn small" onClick={() => onAction('close')}>
            {t('Identità sbagliata?')}
          </button>
        )}
      </div>
    </li>
  );
}

/** mvp3-0.4.1: persone chiuse (identità contestata o sbagliata), ripiegate in fondo: motivo, data, chi, passo successivo. */
function ClosedPersons() {
  const q = useClosedPersons(true);
  const items = q.data ?? [];
  if (q.isPending || q.isError || items.length === 0) return null;
  return (
    <details className="collapsible">
      <summary>{t('Persone chiuse ({count})', { count: items.length })}</summary>
      <ul className="act-list">
        {items.map((p) => (
          <li key={p.personId} className="act-row person-row">
            <div className="act-row__link">
              <span className="act-row__title">
                {p.pseudonym}
                {p.displayName ? ` · ${p.displayName}` : ''}
              </span>
              <span className="act-row__meta">
                {p.closedReasonText}
                {p.closedOn ? t(' · chiusa il {date}', { date: mediumDate(p.closedOn) }) : ''}
                {p.closedBy ? t(' da {name}', { name: p.closedBy }) : ''}
                {p.roles.length ? ` · ${p.roles.map((r) => r.roleName).join(', ')}` : ''}
              </span>
              {p.next && <span className="person-row__now">{p.next}</span>}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** «Persone e competenze» (doc 10-mvp3/01 §8.1–8.2): prima lo stato, chi deve agire e un solo pulsante; poi i ruoli scoperti. */
export function PeoplePage() {
  const me = useMe();
  const role = String(me.data?.role ?? '');
  const isHr = role === 'hr';
  const canSeeRows = ['hr', 'system_owner', 'auditor'].includes(role);
  const overview = usePeopleOverview();
  const clearance = useClearance('qualification_register');
  const collections = useCollections();
  const rows = usePersonRoles(canSeeRows);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [announce, setAnnounce] = useState('');
  const listRef = useRef<HTMLElement>(null);
  const done = (m: string) => {
    setDialog(null);
    setAnnounce(m);
  };

  if (overview.isPending || clearance.isPending) return <Loading lines={5} label={t('Caricamento di Persone e competenze…')} />;
  if (overview.isError) return <PageError title={t('Persone e competenze')} error={overview.error} onRetry={() => void overview.refetch()} />;
  const o = overview.data;
  const cl = clearance.data;
  const items = rows.data?.items ?? [];
  const open = items.filter((r) => r.isCritical && !['qualified', 'ended'].includes(r.state));
  const others = items.filter((r) => !open.includes(r));
  const goList = () => listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // Senza scheda di rilevazione attiva non si registra nulla sulle persone: lo si dice prima di tutto.
  const blocked = cl && !cl.cleared;
  const mainAction = blocked
    ? cl.collectionId ? (
        <Link className="btn btn--primary btn--cta" to={`/persone/scheda/${cl.collectionId}`}>
          {t('Apri la scheda')}
        </Link>
      ) : undefined
    : o.nextAction ? (
        o.nextAction.href.startsWith('/persone/scoperti') ? (
          <button type="button" className="btn btn--primary btn--cta" onClick={goList}>
            {o.nextAction.label}
          </button>
        ) : (
          <Link className="btn btn--primary btn--cta" to={o.nextAction.href}>
            {o.nextAction.label}
          </Link>
        )
      ) : undefined;

  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Persone e competenze')}
        status={
          blocked
            ? t('Per registrare chi lavora con i sistemi AI e le sue verifiche serve una scheda di rilevazione attiva, firmata da HR e dal DPO.')
            : o.note || t('Chi lavora con i sistemi AI e se la sua competenza è stata verificata.')
        }
        actor={
          blocked
            ? ['hr', 'compliance', 'caio'].includes(role) && cl.collectionId
              ? { who: 'you', does: t('completare la scheda di rilevazione: prima serve quella') }
              : { who: 'none', label: t('Prima serve la scheda di rilevazione'), meanwhile: tx('la preparano HR e il DPO: ti avvisiamo quando è attiva. Intanto le tue cose da fare sono in <link>Le mie attività</link>.', { link: (c) => <Link to="/attivita">{c}</Link> }) }
            : nextActor(o.headline || t('Persone e competenze'), !!o.nextAction, o.nextAction ? null : t('ti avvisiamo quando serve un tuo passo.'))
        }
        action={mainAction}
      >
        {blocked && cl.missing.length > 0 && <p className="small">{t('Manca: {list}.', { list: cl.missing.map((m) => m.replace(/\s+[A-Z]{2,5}-\d{3,}(-\d+)?/g, '').replace(/\.$/, '')).join('; ') })}</p>}
        {isHr && !blocked && (
          <p className="small">
            <button type="button" className="link-btn" onClick={() => setDialog({ kind: 'add' })}>{t('Aggiungi una persona')}</button>
            {' · '}
            <Link to="/persone/importa">{t('Importa da file')}</Link>
          </p>
        )}
      </StatusHeader>
      <div role="status" aria-live="polite" className="inc-announce">{announce}</div>

      <dl className="times" aria-label={t('In breve')}>
        <Stat label={t('Ruoli critici qualificati')} value={<CountValue c={o.coverage} />} />
        <Stat label={t('In scadenza entro 60 giorni')} value={o.expiring === null ? <span className="suppressed">{SUPPRESSED_TEXT}</span> : o.expiring} />
        <Stat label={t('Riesami aperti')} value={o.underReview === null ? <span className="suppressed">{SUPPRESSED_TEXT}</span> : o.underReview} />
      </dl>
      <p className="small muted" style={{ margin: 0 }}>
        {blocked ? t('Conta solo chi ha superato una verifica. Aver frequentato un corso non basta.') : ''}
        {o.coverage.suppressed ? ` ${SUPPRESSED_HELP}` : ''}
        {!o.coverage.inScore && o.coverage.rulesVersion ? t(' Dato informativo: non entra ancora nel punteggio.') : ''}
      </p>

      {canSeeRows && (
        <section ref={listRef} aria-labelledby="open-h" className="card">
          <h2 id="open-h" className="card__title">{t('Ruoli critici scoperti')}</h2>
          {rows.isPending ? (
            <Loading lines={2} />
          ) : rows.isError ? (
            rows.error instanceof ApiError && rows.error.status === 403 ? <p className="muted">{t('Questo elenco lo vedono HR, i responsabili degli impieghi (per i propri) e l’audit.')}</p> : <ErrorState error={rows.error} />
          ) : open.length === 0 ? (
            <p className="muted">{items.length === 0 ? (blocked ? t('Nessuna persona registrata: prima va attivata la scheda di rilevazione.') : t('Nessuna persona registrata finora.')) : t('Nessun ruolo critico scoperto.')}</p>
          ) : (
            <ul className="act-list">
              {open.slice(0, 5).map((r) => (
                <RoleRow key={r.id} r={r} canAct={isHr || role === 'system_owner'} isHr={isHr} onAction={(kind) => setDialog({ kind, row: r })} />
              ))}
            </ul>
          )}
          {open.length > 5 && (
            <details className="collapsible">
              <summary>{t('Gli altri ruoli scoperti ({count})', { count: open.length - 5 })}</summary>
              <ul className="act-list">
                {open.slice(5).map((r) => (
                  <RoleRow key={r.id} r={r} canAct={isHr} isHr={isHr} onAction={(kind) => setDialog({ kind, row: r })} />
                ))}
              </ul>
            </details>
          )}
          {others.length > 0 && (
            <details className="collapsible">
              <summary>{t('Qualificati e altri ruoli ({count})', { count: others.length })}</summary>
              <ul className="act-list">
                {others.map((r) => (
                  <RoleRow key={r.id} r={r} canAct={isHr} isHr={isHr} onAction={(kind) => setDialog({ kind, row: r })} />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {o.byFamily.length > 0 && (
        <details className="collapsible">
          <summary>{t('Copertura per tipo di ruolo')}</summary>
          <ul className="plain-list">
            {o.byFamily.map((f) => (
              <li key={f.family}>
                {f.label}: <CountValue c={f.count} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {o.literacy && (
        <details className="collapsible">
          <summary>{t('Alfabetizzazione sull’AI')}</summary>
          <p className="small">
            {o.literacy.groups === 0 ? t('Nessuna misura registrata finora.') : t('Gruppi di ruolo raggiunti da almeno una misura: {count} su {total}.', { count: o.literacy.withMeasure, total: o.literacy.groups })}
          </p>
        </details>
      )}
      {(isHr || role === 'auditor') && <ClosedPersons />}
      <details className="collapsible">
        <summary>{t('Schede di rilevazione sui lavoratori')}</summary>
        <ul className="plain-list">
          {(collections.data ?? []).map((c) => (
            <li key={c.id}>
              <Link to={`/persone/scheda/${c.id}`}>{c.title}</Link> — {COLLECTION_STATUS_TEXT[c.status] ?? c.status}
            </li>
          ))}
        </ul>
      </details>

      {dialog?.kind === 'add' && <AddPersonDialog onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'assess' && <AssessmentDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'grant' && <GrantDialog row={dialog.row} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'identity' && <IdentityDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'close' && <ClosePersonDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'review' && <ReviewDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}
