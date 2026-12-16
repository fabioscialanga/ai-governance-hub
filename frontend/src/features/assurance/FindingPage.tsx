import { useId, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe, useShortNameOf } from '../../api/hooks';
import { useDecideFinding, useFinding, useReviewPertinence, type FindingDetail } from '../../api/assurance';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { ErrorState, Loading } from '../../components/States';
import { longDate, mediumDate } from '../../lib/format';
import { Choice } from '../oversight/OversightShared';
import { ActionLink, GradeBadge, HistoryBox, RecurrentBadge, Section } from './AssuranceShared';
import { auditError, plusDays, todayIso, toneOf } from './assuranceText';

import { t, tc, tp } from '../../i18n';
type Kind = 'action' | 'not_pertinent' | 'risk_acceptance';

function DecisionForm({ f }: { f: FindingDetail }) {
  const decide = useDecideFinding(f.id);
  const me = useMe();
  const ids = { owner: useId(), due: useId(), until: useId(), why: useId() };
  // chi può solo accettare il rischio (per esempio l'organo di vertice) non ha altre scelte: si parte da lì
  const onlyRisk = !f.permissions.canDecideAction;
  const [kind, setKind] = useState<Kind | null>(onlyRisk && f.permissions.canAcceptRisk ? 'risk_acceptance' : null);
  const [owner, setOwner] = useState(f.proposedOwnerId ?? me.data?.id ?? '');
  const max = f.maxDueDate ?? plusDays(todayIso(), 60);
  const [due, setDue] = useState(max < plusDays(todayIso(), 30) ? max : plusDays(todayIso(), 30));
  const [until, setUntil] = useState(plusDays(todayIso(), 180));
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const min = kind === 'action' ? 10 : 30;
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!kind) return setErr(t('Scegli che cosa decidi.'));
    if (why.trim().length < min) return setErr(kind === 'action' ? t('Scrivi in breve come lo correggi (almeno 10 caratteri).') : t('Argomenta (almeno 30 caratteri, ora {n}).', { n: why.trim().length }));
    if (kind === 'action' && (!due || due > max)) return setErr(t('La scadenza non va oltre il {date}.', { date: longDate(max) }));
    if (kind === 'risk_acceptance' && (!until || until <= todayIso() || until > plusDays(todayIso(), 366))) return setErr(t('Fino a quando: scegli una data da domani a 12 mesi da oggi.'));
    setErr(null);
    decide.mutate(kind === 'action' ? { decision: kind, ownerId: owner || undefined, dueDate: due, rationale: why.trim() } : kind === 'risk_acceptance' ? { decision: kind, until, rationale: why.trim() } : { decision: kind, rationale: why.trim() });
  }
  // audit-0.3.0 (T-185): accetta il rischio solo chi non ne risponde e non ha deciso (CAIO ammesso, altrimenti il vertice)
  const acceptors = f.riskAcceptors;
  const acceptorsText = acceptors.length ? `${acceptors.map((a) => a.name).join(', ')} (${acceptors[0].role === 'board' ? t('organo di vertice') : 'CAIO'})` : '';
  const riskNote = f.isLegalBreach
    ? t('non per un obbligo di legge (da verificare con un legale)')
    : f.permissions.canAcceptRisk ? t('per un tempo limitato')
    : acceptors.length ? t('spetta a {who}', { who: acceptorsText }) : t('qui nessuno può accettarlo');
  const options = [
    { value: 'action' as Kind, label: t('Lo correggiamo'), note: onlyRisk ? t('lo decide il responsabile dell’impiego') : t('azione correttiva con una scadenza'), disabled: onlyRisk },
    { value: 'not_pertinent' as Kind, label: t('Non è pertinente'), note: onlyRisk ? t('lo decide il responsabile dell’impiego') : t('lo valuta l’auditor'), disabled: onlyRisk },
    { value: 'risk_acceptance' as Kind, label: t('Accettiamo il rischio'), note: riskNote, disabled: !f.permissions.canAcceptRisk },
  ];
  return (
    <form onSubmit={submit} noValidate className="report-form ovs-step" id="decisione">
      <Choice legend={t('Che cosa decidi')} name="decision" value={kind} onChange={(v) => { setKind(v); setErr(null); }} options={options} />
      {f.isLegalBreach && <p className="small aud-warn-text">{t('Si può accettare un rischio, non un inadempimento: per questo rilievo puoi correggere o spiegare perché non è pertinente.')}</p>}
      {!f.isLegalBreach && !f.permissions.canAcceptRisk && (
        <p className="small muted aud-tight">{f.permissions.riskAcceptanceNote ?? (acceptors.length ? `Accettare il rischio spetta a ${acceptorsText}.` : t('Nessuno può accettare il rischio su questo rilievo: restano la correzione e la non pertinenza.'))}</p>
      )}
      {onlyRisk && f.permissions.canAcceptRisk && (
        <p className="small muted aud-tight">{t('Sei tra chi può accettare il rischio perché non ne risponde e non ha deciso sull’impiego. Correggere o proporre la non pertinenza spetta al responsabile dell’impiego: se non accetti, lascia decidere a lui.')}</p>
      )}
      {kind === 'action' && (
        <div className="ovs-grid2">
          <div className="field">
            <label htmlFor={ids.owner} className="field__label">{t('Chi la esegue')}</label>
            <select id={ids.owner} className="select" value={owner} onChange={(ev) => setOwner(ev.target.value)}>
              {f.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={ids.due} className="field__label">{t('Entro il')}</label>
            <input id={ids.due} type="date" className="input" value={due} min={todayIso()} max={max} onChange={(ev) => setDue(ev.target.value)} />
            <span className="field__hint small muted">{t('Per una {grade} al massimo il {date}.', { grade: f.gradeLabel?.toLowerCase() ?? '', date: longDate(max) })}</span>
          </div>
        </div>
      )}
      {kind === 'risk_acceptance' && (
        <div className="field">
          <label htmlFor={ids.until} className="field__label">{t('Fino al')}</label>
          <input id={ids.until} type="date" className="input" value={until} min={plusDays(todayIso(), 1)} max={plusDays(todayIso(), 366)} onChange={(ev) => setUntil(ev.target.value)} />
          <span className="field__hint small muted">{t('Da domani, al massimo 12 mesi: poi il rilievo torna da decidere.')}</span>
        </div>
      )}
      {kind && (
        <div className="field">
          <label htmlFor={ids.why} className="field__label">{kind === 'action' ? t('Come lo correggete') : kind === 'not_pertinent' ? t('Perché non è pertinente rispetto al criterio') : t('Perché accetti il rischio')}</label>
          <textarea id={ids.why} className="input" rows={3} value={why} onChange={(ev) => setWhy(ev.target.value)} />
        </div>
      )}
      {(err || decide.error) && <div className="notice notice--warn" role="alert">{err ?? auditError(decide.error)}</div>}
      <div className="ovs-step__actions">
        <button type="submit" className="btn btn--primary" disabled={decide.isPending}>{decide.isPending ? t('Invio…') : t('Registra la decisione')}</button>
        {kind === 'action' && <span className="small muted">{t('La chiusura la verificherà un auditor, non chi la esegue.')}</span>}
      </div>
    </form>
  );
}

function PertinenceForm({ f }: { f: FindingDetail }) {
  const review = useReviewPertinence(f.id);
  const id = useId();
  const [accept, setAccept] = useState<'yes' | 'no' | null>(null);
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form className="report-form ovs-step" noValidate onSubmit={(ev) => {
      ev.preventDefault();
      if (!accept) return setErr(t('Accetti o respingi?'));
      if (why.trim().length < 10) return setErr(t('Motiva la tua valutazione.'));
      setErr(null);
      review.mutate({ accept: accept === 'yes', rationale: why.trim() });
    }}>
      <p className="small" style={{ marginTop: 0 }}>«{f.pertinence?.rationale}» — {f.pertinence?.proposedByName}</p>
      <Choice legend={t('La non pertinenza')} name="pertinence" value={accept} onChange={setAccept} options={[{ value: 'yes', label: t('La accetto'), note: t('il rilievo si chiude') }, { value: 'no', label: t('La respingo'), note: t('serve un’altra decisione') }]} />
      <div className="field">
        <label htmlFor={id} className="field__label">{t('Motivazione')}</label>
        <textarea id={id} className="input" rows={2} value={why} onChange={(ev) => setWhy(ev.target.value)} />
      </div>
      {(err || review.error) && <div className="notice notice--warn" role="alert">{err ?? auditError(review.error)}</div>}
      <div className="ovs-step__actions">
        <button type="submit" className="btn btn--primary" disabled={review.isPending}>{t('Registra la valutazione')}</button>
      </div>
    </form>
  );
}

/** Pagina di un rilievo (§7.4): il fatto con la prova; la decisione espressa; l'azione e la sua verifica. */
export function FindingPage() {
  const { findingId } = useParams();
  // cambiando utente o rilievo i moduli ripartono da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[findingId]}>
      <FindingView />
    </ResetPerViewer>
  );
}

function FindingView() {
  const sn = useShortNameOf();
  const { findingId } = useParams();
  const q = useFinding(findingId);
  if (q.isPending) return <Loading lines={5} label={t('Caricamento del rilievo…')} />;
  if (q.isError) {
    const st = q.error instanceof ApiError ? q.error.status : 0;
    return (
      <div className="inc-page">
        <nav aria-label={t('Percorso')} className="small muted"><Link to="/verifiche">{t('Verifiche indipendenti')}</Link></nav>
        <h1 className="page-title">{t('Rilievo')}</h1>
        {st === 403 || st === 404 ? (
          <div role="alert" className="state state--error">
            <div className="state__title">{st === 404 ? 'Non trovato.' : 'Non disponibile per il tuo ruolo.'}</div>
            <div>{st === 404 ? t('Questo rilievo non esiste o non è tra quelli che puoi vedere.') : t('Il dettaglio dei rilievi non è disponibile per il tuo ruolo: trovi il quadro in «Verifiche indipendenti».')}</div>
          </div>
        ) : <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      </div>
    );
  }
  const f = q.data;
  const ns = f.nextStep;
  const P = f.permissions;
  const inPage = ns?.primaryAction?.kind === 'decide_finding' || ns?.primaryAction?.kind === 'review_pertinence';
  return (
    <div className="inc-page aud-page">
      <StatusHeader
        crumbs={<><Link to="/verifiche">{t('Verifiche indipendenti')}</Link>{f.engagement && <> / <Link to={`/verifiche/incarichi/${f.engagement.id}`}>{t('la verifica')}</Link></>} / <span aria-current="page">rilievo</span></>}
        badge={{ text: f.statusLabel ?? f.status, tone: f.isLegalBreach ? 'warn' : 'specific' }}
        title={f.title}
        status={ns ? (toneOf(ns) === 'you' && !/^(Tocca a te|Your turn)/i.test(ns.heading) ? <><strong>{ns.heading}.</strong> {ns.sentence}</> : ns.sentence) : t('Nessun passo aperto su questo rilievo.')}
        actor={
          ns
            ? nextActor(ns.heading, toneOf(ns) === 'you', toneOf(ns) === 'you' ? null : t('tu non devi fare niente: ti avvisiamo quando serve un tuo passo.'), inPage ? t('decidere qui sotto') : ns.primaryAction?.label)
            : { who: 'none', label: t('Niente da fare adesso') }
        }
        action={ns?.primaryAction && !inPage ? <ActionLink a={ns.primaryAction} /> : inPage ? <a className="btn btn--primary btn--cta" href="#aud-dec">{t('Vai alla decisione')}</a> : undefined}
      >
        <div className="inc-header__badges">
          <GradeBadge grade={f.grade} label={f.gradeLabel} />
          {f.recurrent && <RecurrentBadge count={f.recurrenceCount} escalated={!!f.recurrenceEscalatedAt} />}
          {f.isLegalBreach && <span className="badge badge--warn">{t('riguarda un obbligo di legge')}</span>}
          <span className="inc-header__status">{f.systemName ? <Link to={`/sistemi/${f.systemId}`}>{sn(f.systemId, f.systemName, f.systemShortName)}</Link> : null}{f.auditorName ? ` · rilevato da ${f.auditorName}` : ''}{ns?.dueDate ? ` · entro il ${longDate(ns.dueDate)}` : ''}</span>
        </div>
      </StatusHeader>

      <div id="aud-dec" />
      {(P.canDecideAction || P.canAcceptRisk) && <Section id="aud-dec-h" title={t('La tua decisione')} hint={t('Ogni rilievo ha una decisione espressa: nessuno resta in sospeso.')}>
        <DecisionForm f={f} />
      </Section>}
      {P.canReviewPertinence && <Section id="aud-pert-h" title={t('Valuta la non pertinenza')}>
        <PertinenceForm f={f} />
      </Section>}

      {f.recurrenceEscalatedAt && (
        <div className="notice notice--warn" role="note">
          <strong>{t('Si è ripresentato {count} volte: la correzione da sola non tiene.', { count: f.recurrenceCount })}</strong> {t('Dal {date} il rilievo è salito al CAIO (o, se nessun CAIO è libero da conflitti, al vertice), che scrive che cosa decide: una nuova causa da cercare, un cambio di responsabile, la sospensione dell’impiego. Chi esegue l’azione intanto continua: serve comunque una prova nuova.', { date: longDate(f.recurrenceEscalatedAt) })}
        </div>
      )}
      {!f.recurrenceEscalatedAt && f.recurrenceCount > 0 && (
        <p className="small aud-warn-text">{tp('Si è ripresentato una volta: alla terza il rilievo sale al CAIO (o al vertice), che decide come intervenire.|Si è ripresentato {count} volte: alla terza il rilievo sale al CAIO (o al vertice), che decide come intervenire.', f.recurrenceCount)}</p>
      )}

      <Section id="aud-fact-h" title={t('Che cosa è stato trovato')}>
        <dl className="ovs-dl">
          <dt>{t('Criterio')}</dt>
          <dd>{f.criterion ? <><strong>{f.criterion.key}</strong> · {f.criterion.description}</> : f.criterionKey}</dd>
          <dt>{tc('fatto accertato', 'Fatto')}</dt>
          <dd>{f.fact}</dd>
          <dt>{t('Prove')}</dt>
          <dd>{f.evidence.length ? f.evidence.map((d) => d.title).join(', ') : '—'}</dd>
          <dt>{t('Come si capirà che è risolto')}</dt>
          <dd>{f.proposedClosureCriterion}</dd>
          <dt>{t('Grado')}</dt>
          <dd>{f.gradeLabel}{f.gradeTermDays ? <span className="small muted"> · {t('azione entro {n} giorni dalla decisione', { n: f.gradeTermDays })}</span> : null}</dd>
          {f.engagement && <><dt>{t('Verifica')}</dt><dd><Link to={`/verifiche/incarichi/${f.engagement.id}`}>{f.engagement.kindLabel ?? t('Apri la verifica')}</Link>{f.engagement.reportIssuedAt ? t(', rapporto del {date}', { date: longDate(f.engagement.reportIssuedAt) }) : ''}</dd></>}
          {f.decisionDueDate && !f.decision && <><dt>{t('Decidere entro')}</dt><dd className={f.overdue ? 'aud-warn-text' : ''}>{longDate(f.decisionDueDate)}{f.overdue ? ` · ${t('termine scaduto')}` : ''}</dd></>}
        </dl>
      </Section>

      {(f.decision || f.pertinence || f.action?.status !== 'awaiting_decision') && f.action && (
        <Section id="aud-out-h" title={t('Decisione e chiusura')}>
          {f.decision && (
            <p style={{ marginTop: 0 }}>
              <strong>{f.decision.kindLabel}</strong>{f.decision.byName ? t(', decisa da {name}', { name: f.decision.byName }) : ''}{f.decision.at ? ` ${t('il {date}', { date: longDate(f.decision.at) })}` : ''}{f.decision.until ? t(', fino al {date}', { date: longDate(f.decision.until) }) : ''}.
              {f.decision.rationale && <span className="small muted"> «{f.decision.rationale}»</span>}
            </p>
          )}
          {f.pertinence && (
            <p className="small">
              {t('Non pertinenza proposta da {name}', { name: f.pertinence.proposedByName })}{f.pertinence.proposedAt ? ` ${t('il {date}', { date: mediumDate(f.pertinence.proposedAt) })}` : ''}: {f.pertinence.status === 'pending' ? (f.pertinence.reviewerName ? t('in valutazione da {name}.', { name: f.pertinence.reviewerName }) : t('in valutazione.')) : f.pertinence.status === 'confirmed' ? (f.pertinence.reviewerName ? t('accettata da {name}.', { name: f.pertinence.reviewerName }) : t('accettata.')) : (f.pertinence.reviewerName ? t('respinta da {name}.', { name: f.pertinence.reviewerName }) : t('respinta.'))}
              {f.pertinence.reviewRationale ? ` «${f.pertinence.reviewRationale}»` : ''}
            </p>
          )}
          {f.decision?.kind === 'action' && (
            <p className="small">
              <Link to={`/azioni/${f.action.id}`}>{t('L’azione')}</Link> {t('è affidata a {name}', { name: f.action.ownerName })}{f.action.dueDate ? t(', entro il {date}', { date: longDate(f.action.dueDate) }) : ''}
              {f.action.verifiedAt && f.action.status !== 'open' ? ` · ${t('verificata da {name} il {date}', { name: f.action.verifierName, date: longDate(f.action.verifiedAt) })}` : f.action.verifierName ? ` · ${t('verificherà {name}', { name: f.action.verifierName })}` : ''}.
            </p>
          )}
          {f.decision?.kind === 'action' && f.recurrent && f.action.verifiedAt && f.action.status === 'open' && (
            <p className="small aud-warn-text">
              {t('Il problema si è ripresentato: la verifica del {date} non ha chiuso il rilievo e l’azione è stata riaperta', { date: longDate(f.action.verifiedAt) })}{f.action.dueDate ? t(', con nuova scadenza il {date}', { date: longDate(f.action.dueDate) }) : ''}{t('. Per chiuderla serve una prova nuova, caricata dopo quella verifica.')}
            </p>
          )}
        </Section>
      )}

      <HistoryBox history={f.history} />
    </div>
  );
}
