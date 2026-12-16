import { useState, type ReactNode } from 'react';
import { Announce } from '../../components/Announce';
import { PageError } from '../../components/PageError';
import { Link, useNavigate, useParams } from 'react-router';
import { useMe, useShortNameOf } from '../../api/hooks';
import { downloadVendorDocument, useContract, useStartAssessment, useVendor, useVendorHistory, type Dpa, type Sla, type VendorAction, type VendorDetail } from '../../api/vendors';
import { AuditList } from '../../components/AuditList';
import { EmptyState, ErrorState } from '../../components/States';
import { ClausesDialog, ContractDialog, DpaDialog, DpaEvidenceDialog, SlaDialog } from './ContractForms';
import { type NextTone } from '../../components/NextStepBox';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { Loading } from '../../components/States';
import { longDate, mediumDate } from '../../lib/format';
import { ExitPlanSection } from './ExitPlanSection';
import { MeasureDialog } from './MeasureDialog';
import { VendorEventDialog } from './VendorEventDialog';
import { actionHref, assessmentCellLabel, CRITICALITY_TEXT, DISPUTE_STATUS_TEXT, periodText, STATUS_TEXT, termText, valueText, vendorError } from './vendorText';
import { t, tc } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Pulsante dell'azione principale: un link quando porta altrove, altrimenti fa la cosa qui. */
export function PrimaryAction({ a, vendorId }: { a: VendorAction; vendorId: string }) {
  const start = useStartAssessment();
  const navigate = useNavigate();
  if (a.kind === 'start_assessment' && a.systemId) {
    return (
      <div className="ven-action">
        <button
          type="button"
          className="btn btn--primary btn--cta"
          disabled={start.isPending}
          onClick={() => start.mutate({ vendorId, systemId: a.systemId!, phase: 'new_use' }, { onSuccess: (x) => navigate(`/fornitori/${vendorId}/verifiche/${x.id}`) })}
        >
          {start.isPending ? t('Avvio…') : a.label}
        </button>
        {start.isError && <p className="field__error" role="alert">{vendorError(start.error)}</p>}
      </div>
    );
  }
  const href = actionHref(a, vendorId);
  return href ? (
    <Link className="btn btn--primary btn--cta" to={href}>
      {a.label}
    </Link>
  ) : null;
}

export function toneOf(heading: string, hasAction: boolean): NextTone {
  if (hasAction) return 'you';
  return heading === 'In regola' || heading === 'On track' ? 'calm' : 'waiting'; // i18n-ok
}

function thresholdText(s: Sla) {
  if (!s.threshold) return t('soglia non indicata');
  return `${s.threshold.direction === 'min' ? t('almeno') : t('al massimo')} ${valueText(s.threshold.value, s.threshold.unit)}`;
}

function SlaItem({ s, canMeasure, onMeasure, vendorId, onEdit }: { s: Sla; canMeasure: boolean; onMeasure: (s: Sla) => void; vendorId: string; onEdit: ((s: Sla) => void) | null }) {
  const m = s.lastMeasurement;
  const unit = s.threshold?.unit;
  return (
    <li className={`ven-sla${m?.breach ? ' is-breach' : ''}`}>
      <div className="ven-sla__head">
        <span className="ven-sla__metric">{s.metric}</span>
        {s.badge && <span className={`badge${s.badge.code === 'usable' ? ' badge--brand' : ' badge--warn'}`}>{s.badge.label}</span>}
      </div>
      <div className="small">{t('Soglia: {value}', { value: thresholdText(s) })}{s.consequence ? t(' · se non rispettata: {what}', { what: `${s.consequence.charAt(0).toLowerCase()}${s.consequence.slice(1)}` }) : ''}</div>
      {m ? (
        <div className="ven-sla__last">
          <span>
            {tx('{period}: nostra misura <b>{own}</b> · dichiarato dal fornitore <b>{vendor}</b>', { period: periodText(m.period), own: valueText(m.ownValue, unit), vendor: valueText(m.vendorValue, unit), b: (c) => <strong>{c}</strong> })}
          </span>
          {m.breach ? (
            <span className="ven-sla__breach">
              {m.breachBasis === 'vendor_declared' ? t('Sotto soglia secondo il fornitore') : t('Sotto soglia secondo la nostra misura')}
              {m.contestDueDate ? t(': contestare entro il {date}', { date: longDate(m.contestDueDate) }) : ''}
              {m.disputeId && (
                <>
                  {' '}· <Link to={`/fornitori/${vendorId}/contestazioni/${m.disputeId}`}>{t('apri la contestazione')}</Link>
                </>
              )}
            </span>
          ) : (
            <span className="small muted">{m.reconciled === false ? t('Nella soglia, ma i due valori non concordano.') : t('Nella soglia.')}</span>
          )}
        </div>
      ) : (
        <div className="small muted">{t('Nessuna misura registrata.')}</div>
      )}
      {((canMeasure && s.window !== 'event') || onEdit) && (
        <div className="ven-sla__actions">
          {canMeasure && s.window !== 'event' && (
            <button type="button" className="btn btn--sm" onClick={() => onMeasure(s)} aria-label={t('Registra una misura: {metric}', { metric: s.metric })}>
              {t('Registra una misura')}
            </button>
          )}
          {onEdit && (
            <button type="button" className="btn btn--sm" onClick={() => onEdit(s)} aria-label={t('Modifica il livello: {metric}', { metric: s.metric })}>
              {t('Modifica')}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ven-box" aria-label={title}>
      <h3 className="ven-box__title">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Il dettaglio del fornitore porta solo la sintesi del DPA (stato, data, avvisi): le lettere dell'art. 28, l'impegno
 * a non addestrare e i sub-fornitori stanno nel contratto (`GET /contracts/:id`), letto solo quando si apre la sezione.
 */
function DpaDetails({ v, contractId, onEdit, onEvidence }: { v: VendorDetail; contractId: string | null; onEdit: (() => void) | null; onEvidence: (() => void) | null }) {
  const [open, setOpen] = useState(false);
  const c = useContract(open && v.dpa?.status === 'present' ? contractId : null);
  const full: Dpa | null = c.data?.dpa ?? null;
  const items = full ? Object.entries(full.art28Items) : [];
  return (
    <details className="collapsible" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        {t('Accordo sul trattamento dei dati (DPA)')}
        <span className="inc-details__hint">{v.dpa ? (v.dpa.status === 'present' ? t('firmato il {date}', { date: mediumDate(v.dpa.signedAt) }) : t('manca')) : v.dpaRequired ? t('manca') : t('non richiesto')}</span>
      </summary>
      {!v.dpa ? (
        <p className="small">{v.dpaRequired ? t('Serve un accordo sul trattamento dei dati: un impiego servito tratta dati personali.') : t('Non richiesto: nessun impiego servito tratta dati personali tramite questo fornitore.')}</p>
      ) : v.dpa.status === 'missing' ? (
        <p className="notice notice--warn">{v.dpa.warnings[0] ?? t('Manca l’accordo sul trattamento dei dati.')}</p>
      ) : (
        <div className="inc-section">
          {c.isPending && open && <Loading lines={2} />}
          {full && (
            <ul className="plain-list">
              {items.length > 0 && <li>{t('Articolo 28 del GDPR: {n} lettere su {total} coperte del tutto.', { n: items.filter(([, x]) => x === 'yes').length, total: items.length })}</li>}
              {full.noTrainingOnOurData && <li>{t('Niente addestramento sui nostri dati: {answer}.', { answer: full.noTrainingOnOurData === 'yes' ? t('sì, per iscritto') : full.noTrainingOnOurData === 'no' ? t('no') : t('non noto') })}</li>}
              {full.breachNoticeHours !== null && <li>{t('Notifica delle violazioni dei dati: entro {count} ore.', { count: full.breachNoticeHours })}</li>}
              {full.subprocessors.length > 0 && <li>{t('Sub-fornitori: {list}.', { list: full.subprocessors.map((s) => `${s.name}${s.country ? ` (${s.country})` : ''}`).join(', ') })}</li>}
            </ul>
          )}
          {v.dpa.warnings.length > 0 ? (
            <ul className="ven-warnings">
              {v.dpa.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : (
            <p className="small muted">{t('Nessun avviso sull’accordo.')}</p>
          )}
        </div>
      )}
      {(onEdit || onEvidence) && (
        <div className="ven-actions-row">
          {onEdit && <button type="button" className="btn btn--sm" onClick={onEdit}>{v.dpa?.status === 'present' ? t('Modifica l’accordo') : t('Registra l’accordo')}</button>}
          {onEvidence && v.dpa?.status === 'present' && <button type="button" className="btn btn--sm" onClick={onEvidence}>{t('Usa come prova sugli impieghi')}</button>}
        </div>
      )}
    </details>
  );
}

/** Storia del fornitore (0.9.2, GET /vendors/:id/history): stessi fatti del registro, letti solo quando si apre. */
function VendorHistory({ vendorId }: { vendorId: string }) {
  const [open, setOpen] = useState(false);
  const q = useVendorHistory(vendorId, 30, open);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <details className="collapsible" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        {t('Storia')}
        <span className="inc-details__hint">{t('chi ha fatto che cosa, e perché')}</span>
      </summary>
      {!open ? null : q.isPending ? (
        <Loading lines={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={t('Nessun fatto registrato.')} />
      ) : (
        <div className="chain">
          <p className="small muted" style={{ margin: 0 }}>
            {t('Tutto ciò che è successo con questo fornitore: contratti, verifiche, misure, contestazioni. Non si può modificare né cancellare. In alto le ultime registrazioni: la data accanto a ogni fatto è quella in cui è avvenuto, che può essere precedente (per esempio un parere dato prima e registrato dopo).')}
          </p>
          <AuditList items={items} registrationOrder />
          {q.hasNextPage && (
            <button type="button" className="btn" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {q.isFetchingNextPage ? t('Caricamento…') : t('Mostra i fatti precedenti')}
            </button>
          )}
        </div>
      )}
    </details>
  );
}

function facts(v: VendorDetail): string[] {
  const out: string[] = [];
  const breach = [...v.slas.technical, ...v.slas.outcomeQuality, ...v.slas.contractualObligation].find((s) => s.lastMeasurement?.breach && s.lastMeasurement.disputeId && v.openDisputes.some((d) => d.id === s.lastMeasurement!.disputeId && !d.sentAt));
  if (breach?.lastMeasurement) {
    const m = breach.lastMeasurement;
    const unit = breach.threshold?.unit;
    out.push(
      t('{metric} di {period}: {own} secondo la nostra misura contro {vendor} dichiarato dal fornitore (soglia {threshold}){deadline}.', { metric: breach.metric, period: periodText(m.period).replace(/ \d{4}$/, ''), own: valueText(m.ownValue, unit), vendor: valueText(m.vendorValue, unit), threshold: valueText(breach.threshold?.value, unit), deadline: m.contestDueDate ? t(': contestare entro il {date}', { date: longDate(m.contestDueDate) }) : '' }),
    );
  }
  const renewal = v.contracts.find((c) => c.status === 'active' && c.renewalWorkflowId);
  if (renewal) out.push(t('Rinnovo del contratto «{title}»: fascicolo entro il {due}{who}; il contratto scade il {end}.', { title: renewal.title, due: longDate(renewal.renewalPrepDue), who: v.relationshipOwnerName ? t(', lo prepara {name}', { name: v.relationshipOwnerName }) : '', end: longDate(renewal.endDate) }));
  return out;
}

/** Pagina fornitore (§7.2): prossimo passo, impieghi serviti, contratto con le clausole, livelli di servizio con le misure. */
export function VendorPage() {
  const { vendorId } = useParams();
  // cambiando utente o fornitore la pagina riparte da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[vendorId]}>
      <VendorView />
    </ResetPerViewer>
  );
}

function VendorView() {
  const sn = useShortNameOf();
  const { vendorId } = useParams();
  const q = useVendor(vendorId);
  const me = useMe();
  const start = useStartAssessment();
  const navigate = useNavigate();
  const [measure, setMeasure] = useState<Sla | null>(null);
  const [reporting, setReporting] = useState(false);
  const [dialog, setDialog] = useState<null | { kind: 'contract'; id: string | null } | { kind: 'clauses' } | { kind: 'dpa' } | { kind: 'evidence' } | { kind: 'sla'; sla: Sla | null }>(null);
  const [announce, setAnnounce] = useState('');

  if (q.isPending) return <Loading lines={6} label={t('Caricamento del fornitore…')} />;
  if (q.isError)
    return <PageError title={t('Fornitore')} error={q.error} onRetry={() => void q.refetch()} back={{ to: '/fornitori', label: t('Fornitori') }} />;
  const v = q.data;
  const ns = v.nextStep;
  const contract = v.contracts.find((c) => c.status === 'active') ?? v.contracts[0] ?? null;
  const groups: [string, Sla[]][] = [
    [t('Tecnici'), v.slas.technical],
    [t('Qualità delle risposte'), v.slas.outcomeQuality],
    [t('Adempimenti'), v.slas.contractualObligation],
  ];
  const openDisputes = v.openDisputes;
  // Moduli di Procurement e CAIO: compaiono solo con il permesso del server (permissions.canManage).
  const canManage = v.permissions.canManage;
  const activeContract = contract?.status === 'active' ? contract : null;
  const allSlas = [...v.slas.technical, ...v.slas.outcomeQuality, ...v.slas.contractualObligation];
  // 0.9.3: il server dice se chi guarda può scaricare i file (tutti tranne il board).
  const canDownload = v.permissions.canDownloadFiles;
  const download = (id: string, title: string) => void downloadVendorDocument(id, title).catch((err) => setAnnounce(vendorError(err)));

  return (
    <div className="inc-page">
      <StatusHeader
        crumbs={<><Link to="/fornitori">{t('Fornitori')}</Link> / <span aria-current="page">{v.name}</span></>}
        badge={v.status !== 'active' ? { text: STATUS_TEXT[v.status] ?? v.status, tone: 'warn' } : v.kindLabel ? { text: v.kindLabel } : undefined}
        title={v.name}
        status={ns?.sentence ?? t('Nessun passo aperto su questo fornitore.')}
        actor={
          ns
            ? nextActor(
                /^(tocca a te|your turn)\s*:?\s*$/i.test(ns.heading.trim()) && ns.primaryAction ? t('Tocca a te: {what}', { what: ns.primaryAction.label }) : ns.heading,
                !!ns.primaryAction && toneOf(ns.heading, true) === 'you',
                ns.primaryAction ? null : t('tu non devi fare niente: ti avvisiamo se serve un tuo passo.'),
              )
            : { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('ti avvisiamo se serve un tuo passo.') }
        }
        action={ns?.primaryAction ? <PrimaryAction a={ns.primaryAction} vendorId={v.id} /> : undefined}
      >
        <p className="small muted">
          {[
            v.criticality.value ? t('Criticità: {level}', { level: (CRITICALITY_TEXT[v.criticality.value] ?? v.criticality.value).toLowerCase() }) : null,
            v.relationshipOwnerName ? t('gestisce il rapporto {name}', { name: v.relationshipOwnerName }) : t('nessuno gestisce il rapporto'),
            v.country ? `${v.country}${v.isEu === false ? t(' (fuori dall’Unione)') : ''}` : null,
          ].filter(Boolean).join(' · ')}
        </p>
        {facts(v).length > 0 && (
          <ul className="plain-list small" aria-label={t('Situazione in breve')}>
            {facts(v).slice(0, 2).map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        )}
      </StatusHeader>

      {openDisputes.length > 0 && (
        <section className="card ven-disputes" aria-labelledby="ven-disp-h">
          <h2 id="ven-disp-h" className="card__title">{t('Contestazioni aperte')}</h2>
          <ul className="plain-list">
            {openDisputes.map((d) => (
              <li key={d.id}>
                <Link to={`/fornitori/${v.id}/contestazioni/${d.id}`}>{d.description ? t('Contestazione: {what}', { what: d.description }) : d.summary ? t('Contestazione: {what}', { what: d.summary }) : t('Contestazione')}</Link> ·{' '}
                {!d.sentAt && d.contestDeadline ? t('da inviare entro il {date}', { date: longDate(d.contestDeadline) }) : DISPUTE_STATUS_TEXT[d.status] ?? d.status}
                {d.sentLate ? t(' · inviata oltre il termine') : ''}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card" aria-labelledby="ven-sys-h">
        <h2 id="ven-sys-h" className="card__title">{t('Per quali impieghi')}</h2>
        <p className="small muted" style={{ marginTop: 4 }}>{t('La verifica vale per un impiego, non per il fornitore: la stessa soluzione può andare bene per un uso e non per un altro.')}</p>
        {v.systems.some((s) => !s.assessmentState) && <p className="small muted">{t('Per gli impieghi di cui non sei responsabile lo stato della verifica non ti viene mostrato.')}</p>}
        {v.systems.length === 0 ? (
          <p className="muted">{t('Nessun impiego collegato a questo fornitore.')}</p>
        ) : (
          <div className="scroll-x">
            <table className="ven-table">
              <thead>
                <tr>
                  <th scope="col">{t('Impiego')}</th>
                  <th scope="col">{t('Che cosa fornisce')}</th>
                  <th scope="col">{t('Verifica')}</th>
                </tr>
              </thead>
              <tbody>
                {v.systems.map((s) => (
                  <tr key={s.linkId}>
                    <td><Link to={`/sistemi/${s.systemId}`}>{sn(s.systemId, s.systemName, s.systemShortName)}</Link></td>
                    <td>
                      {s.roleLabel ?? s.role}
                      {s.solutionName ? ` · ${s.solutionName}${s.solutionVersion ? ` ${s.solutionVersion}` : ''}` : ''}
                    </td>
                    <td>
                      {s.assessment && s.assessmentState ? (
                        <Link to={`/fornitori/${v.id}/verifiche/${s.assessment.id}`}>{assessmentCellLabel(s)}</Link>
                      ) : (
                        <span className={s.assessmentState ? 'ven-todo-label' : 'small muted'}>{assessmentCellLabel(s)}</span>
                      )}
                      {s.assessment?.validUntil && s.assessment.status === 'decided' && <span className="small muted"> · {t('fino al {date}', { date: mediumDate(s.assessment.validUntil) })}</span>}
                      {s.assessmentState === 'not_started' && v.permissions.canManage && (
                        <>
                          {' '}
                          <button
                            type="button"
                            className="btn btn--sm"
                            disabled={start.isPending}
                            onClick={() => start.mutate({ vendorId: v.id, systemId: s.systemId, phase: 'new_use' }, { onSuccess: (x) => navigate(`/fornitori/${v.id}/verifiche/${x.id}`) })}
                            aria-label={t('Avvia la verifica per {name}', { name: sn(s.systemId, s.systemName, s.systemShortName) })}
                          >
                            {tc('fornitore', 'Avvia la verifica')}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {start.isError && <p className="notice notice--warn" role="alert">{vendorError(start.error)}</p>}
      </section>

      <section className="card" aria-labelledby="ven-con-h">
        <h2 id="ven-con-h" className="card__title">{t('Contratto')}</h2>
        {canManage && (
          <div className="ven-actions-row">
            {contract && <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'contract', id: contract.id })}>{t('Modifica il contratto')}</button>}
            {contract && <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'clauses' })}>{t('Modifica le clausole')}</button>}
            <button type="button" className={`btn btn--sm${contract ? '' : ' btn--primary'}`} onClick={() => setDialog({ kind: 'contract', id: null })}>{t('Nuovo contratto')}</button>
          </div>
        )}
        {!contract ? (
          <p className="muted">{t('Nessun contratto registrato per questo fornitore: senza contratto non si possono misurare livelli di servizio né contestare.')}{canManage ? t(' Registralo con «Nuovo contratto».') : ''}</p>
        ) : (
          <>
            <p style={{ marginBottom: 8 }}>
              <strong>{contract.title}</strong> · {t('scade il {date}', { date: longDate(contract.endDate) })}
              {contract.noticeDeadline ? t(' · disdetta entro il {date}', { date: longDate(contract.noticeDeadline) }) : t(' · nessun termine di disdetta')}
            </p>
            <p className="small" style={{ marginTop: 0 }}>
              {tx('Data di riferimento del rinnovo: <b>{ref}</b>. Il fascicolo va preparato dal {start} ed entro il {due}.', { ref: longDate(contract.renewalReferenceDate), start: longDate(contract.renewalPrepStart), due: longDate(contract.renewalPrepDue), b: (c) => <strong>{c}</strong> })}{' '}
              {contract.renewalWorkflowId && <Link to={`/fornitori/${v.id}/rinnovo?contratto=${contract.id}`}>{t('Apri il fascicolo del rinnovo')}</Link>}
            </p>
            <h3 className="eyebrow">{t('Clausole chiave: ci sono, e si possono far valere?')}</h3>
            <ul className="ven-clauses">
              {v.clauses.map((c) => (
                <li key={c.family}>
                  <span className="ven-clauses__label">
                    {c.label}
                    {c.articleRef ? <span className="small muted"> {t('({ref} del contratto)', { ref: c.articleRef.replace(/^art\.\s*/i, t('articolo ')) })}</span> : null}
                    {Object.keys(c.numericTerms).length > 0 && (
                      <span className="small muted"> · {Object.entries(c.numericTerms).map(([k, x]) => termText(k, x)).join(', ')}</span>
                    )}
                  </span>
                  <span className="ven-clauses__badges">
                    {c.badge && <span className={`badge${c.badge.code === 'enforceable' ? ' badge--brand' : c.badge.code === 'unknown' ? '' : ' badge--warn'}`}>{c.badge.label}</span>}
                    {c.badges.map((b) => (
                      <span key={b} className="badge badge--warn">{b}</span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
            <p className="small muted">{t('«Mai esercitato»: il diritto c’è sulla carta ma non l’abbiamo mai usato. Un diritto non esercitato non protegge.')}</p>
          </>
        )}
      </section>

      {contract && (
        <section className="card" aria-labelledby="ven-sla-h">
          <h2 id="ven-sla-h" className="card__title">{t('Livelli di servizio')}</h2>
          {canManage && activeContract && (
            <div className="ven-actions-row">
              <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'sla', sla: null })}>{t('Nuovo livello di servizio')}</button>
            </div>
          )}
          <p className="small muted" style={{ marginTop: 4 }}>{t('Per ogni livello: la nostra misura accanto a quella del fornitore. Un livello misurato solo dal fornitore non basta per contestare.')}</p>
          {v.slas.warnings.length > 0 && (
            <ul className="ven-warnings">
              {v.slas.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <div className="ven-boxes">
            {groups.map(([title, list]) => (
              <Box key={title} title={title}>
                {list.length === 0 ? (
                  <p className="small muted">{t('Nessun livello.')}</p>
                ) : (
                  <ul className="ven-sla-list">
                    {list.map((s) => (
                      <SlaItem key={s.id} s={s} canMeasure={v.permissions.canMeasure} onMeasure={setMeasure} vendorId={v.id} onEdit={canManage && activeContract ? (x) => setDialog({ kind: 'sla', sla: x }) : null} />
                    ))}
                  </ul>
                )}
              </Box>
            ))}
          </div>
        </section>
      )}

      <div className="ven-report">
        {v.permissions.canMeasure ? (
          <button type="button" className="btn" onClick={() => setReporting(true)}>
            {t('Segnala un problema con questo fornitore')}
          </button>
        ) : (
          <p className="small muted">
            {t('Per segnalare un problema con questo fornitore avvisa {who}: lo possono registrare Procurement, Security, il CAIO e i responsabili degli impieghi serviti.', { who: v.relationshipOwnerName ?? t('chi gestisce il rapporto') })}
          </p>
        )}
      </div>

      <DpaDetails
        v={v}
        contractId={activeContract?.id ?? null}
        onEdit={canManage && activeContract ? () => setDialog({ kind: 'dpa' }) : null}
        // 0.9.3: «Usa come prova» con il permesso del server (CAIO, Procurement o Compliance, con il DPA presente)
        onEvidence={v.permissions.canUseDpaAsEvidence && activeContract ? () => setDialog({ kind: 'evidence' }) : null}
      />

      <details className="collapsible">
        <summary>
          {t('Problemi segnalati')}
          <span className="inc-details__hint">{v.events.length ? `${v.events.length}` : t('nessuno')}</span>
        </summary>
        {me.data?.role === 'system_owner' && <p className="small muted">{t('Vedi solo i problemi segnalati sui tuoi impieghi.')}</p>}
        {v.events.length === 0 ? (
          <p className="small muted">{t('Nessun problema segnalato.')}</p>
        ) : (
          <ul className="timeline">
            {v.events.map((e) => (
              <li key={e.id}>
                <span className="timeline__when">{mediumDate(e.occurredAt)}</span> {e.what}
                {e.systemName ? ` (${sn(e.systemId, e.systemName, e.systemShortName)})` : ''}
                {e.changeWithoutNotice && <span className="badge badge--warn" style={{ marginLeft: 6 }}>{t('Modifica senza preavviso')}</span>}
                <div className="small muted">
                  {e.relevantChangeWorkflowId && e.systemId ? <>{tx('Collegato alla modifica rilevante aperta su <link>{name}</link>.', { name: sn(e.systemId, e.systemName, e.systemShortName), link: (c) => <Link to={`/sistemi/${e.systemId}`}>{c}</Link> })} </> : null}
                  {e.promotedIncidentId ? <>{tx('Diventato <link>incidente</link>.', { link: (c) => <Link to={`/incidenti/${e.promotedIncidentId}`}>{c}</Link> })} </> : null}
                  {e.contestDueDate ? t('Termine per contestare: {date}.', { date: longDate(e.contestDueDate) }) : ''}
                </div>
                {e.documents.length > 0 && (
                  <div className="small">
                    {t('Allegati:')}{' '}
                    {e.documents.map((d, i) => (
                      <span key={d.id}>
                        {i > 0 ? ', ' : ''}
                        {canDownload ? <button type="button" className="link-btn small" onClick={() => download(d.id, d.title)}>{d.title}</button> : d.title}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </details>

      {v.closedDisputes.length > 0 && (
        <details className="collapsible">
          <summary>{t('Contestazioni chiuse')}</summary>
          <ul className="plain-list">
            {v.closedDisputes.map((d) => (
              <li key={d.id}>
                <Link to={`/fornitori/${v.id}/contestazioni/${d.id}`}>{t('Contestazione')}</Link> · {DISPUTE_STATUS_TEXT[d.status] ?? d.status}
                {d.outcomeNote ? ` · ${d.outcomeNote}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}

      <ExitPlanSection vendor={v} />

      <VendorHistory vendorId={v.id} />
      <Announce text={announce} />

      {measure && contract && <MeasureDialog sla={measure} vendorId={v.id} onClose={() => setMeasure(null)} />}
      {dialog?.kind === 'contract' && <ContractDialog vendor={v} contractId={dialog.id} onClose={() => setDialog(null)} onDone={setAnnounce} />}
      {dialog?.kind === 'clauses' && contract && <ClausesDialog contractId={contract.id} clauses={v.clauses} usableSlas={allSlas.filter((s) => s.usable && s.active).length} onClose={() => setDialog(null)} onDone={setAnnounce} />}
      {dialog?.kind === 'dpa' && activeContract && <DpaDialog vendorId={v.id} contractId={activeContract.id} onClose={() => setDialog(null)} onDone={setAnnounce} />}
      {dialog?.kind === 'evidence' && activeContract && <DpaEvidenceDialog contractId={activeContract.id} systems={v.systems} onClose={() => setDialog(null)} onDone={setAnnounce} />}
      {dialog?.kind === 'sla' && activeContract && <SlaDialog contractId={activeContract.id} systems={v.systems} sla={dialog.sla} onClose={() => setDialog(null)} onDone={setAnnounce} />}
      {reporting && <VendorEventDialog vendor={v} contractId={contract?.status === 'active' ? contract.id : null} onClose={() => setReporting(false)} />}
    </div>
  );
}
