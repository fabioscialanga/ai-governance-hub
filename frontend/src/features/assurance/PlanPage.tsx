import { useShortNameOf } from '../../api/hooks';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useAuditPlan, useCompleteAuditStep, useRefreshPerimeter, useSetResources, useUpdatePlanItem, type AuditAction, type Plan, type PlanItem } from '../../api/assurance';
import type { WorkflowStep } from '../../api/types';
import { Modal } from '../../components/Modal';
import { NextStepHeader } from '../../components/NextStepHeader';
import { ErrorState, Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import { longDate } from '../../lib/format';
import { ActionLink, CoverageLine, HistoryBox, Section, StartEngagementDialog } from './AssuranceShared';
import { auditError, QUARTERS, quarterText, toneOf } from './assuranceText';

import { t, tp } from '../../i18n';
function Resources({ p }: { p: Plan }) {
  const save = useSetResources(p.id);
  const ids = { int: useId(), ext: useId() };
  const [internal, setInternal] = useState(p.resources ? String(p.resources.internalDays) : '');
  const [external, setExternal] = useState(p.resources ? String(p.resources.externalDays) : '');
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    const i = Number(internal);
    const x = Number(external || '0');
    if (internal === '' || !Number.isInteger(i) || i < 0 || !Number.isInteger(x) || x < 0) return setErr(t('Scrivi un numero intero di giornate, zero o più.'));
    setErr(null);
    save.mutate({ internalDays: i, externalDays: x });
  }
  return (
    <form onSubmit={submit} noValidate className="aud-resources" id="risorse">
      <div className="field">
        <label htmlFor={ids.int} className="field__label">{t('Giornate interne')}</label>
        <input id={ids.int} className="input" inputMode="numeric" value={internal} onChange={(e) => setInternal(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={ids.ext} className="field__label">{t('Giornate esterne')}</label>
        <input id={ids.ext} className="input" inputMode="numeric" value={external} onChange={(e) => setExternal(e.target.value)} placeholder="0" />
      </div>
      <button type="submit" className={`btn ${p.resources ? '' : 'btn--primary'}`} disabled={save.isPending}>{save.isPending ? t('Calcolo…') : p.resources ? t('Aggiorna') : t('Calcola il divario')}</button>
      {(err || save.error) && <div className="notice notice--warn" role="alert">{err ?? auditError(save.error)}</div>}
      <p className="small muted aud-resources__hint">
        {t('Giornate standard: alto rischio {high}, medio {medium}, basso {low}', { high: 8, medium: 4, low: 2 })}{t('. Il possibile si conta in ordine di priorità, finché bastano le giornate.')}
      </p>
    </form>
  );
}

function ItemDialog({ p, it, onClose }: { p: Plan; it: PlanItem; onClose: () => void }) {
  const sn = useShortNameOf();
  const update = useUpdatePlanItem(p.id);
  const ids = { rank: useId(), why: useId(), q: useId(), who: useId() };
  const [rank, setRank] = useState(String(it.adoptedRank));
  const [why, setWhy] = useState(it.overrideRationale ?? '');
  const [quarter, setQuarter] = useState(it.quarter ?? 'q1');
  const [who, setWho] = useState(it.leadAuditorId ?? '');
  const [err, setErr] = useState<string | null>(null);
  const moved = Number(rank) !== it.computedRank;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (moved && why.trim().length < 10) return setErr(t('Spostarlo rispetto all’ordine calcolato richiede una motivazione (almeno 10 caratteri).'));
    setErr(null);
    const body: Parameters<typeof update.mutate>[0] = { itemId: it.id, quarter };
    if (Number(rank) !== it.adoptedRank || (moved && why.trim() !== (it.overrideRationale ?? ''))) Object.assign(body, { adoptedRank: Number(rank), overrideRationale: moved ? why.trim() : undefined });
    if (who !== (it.leadAuditorId ?? '')) body.leadAuditorId = who || null;
    update.mutate(body, { onSuccess: onClose });
  }
  return (
    <Modal title={t('{system} nel piano', { system: sn(it.systemId, it.systemName, it.systemShortName) || t('Impiego') })} onClose={onClose} busy={update.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        <p className="small" style={{ marginTop: 0 }}>{t('Posizione calcolata:')} <strong>{it.computedRank}</strong> · {it.reasons.join(', ')}.</p>
        <div className="ovs-grid2">
          <div className="field">
            <label htmlFor={ids.rank} className="field__label">{t('Posizione nel piano')}</label>
            <select id={ids.rank} className="select" value={rank} onChange={(e) => setRank(e.target.value)}>
              {p.items.map((_, i) => <option key={i} value={i + 1}>{i + 1}{i + 1 === it.computedRank ? ' (calcolata)' : ''}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={ids.q} className="field__label">{t('Trimestre')}</label>
            <select id={ids.q} className="select" value={quarter} onChange={(e) => setQuarter(e.target.value)}>
              {QUARTERS.map((q) => <option key={q} value={q}>{quarterText(q)}</option>)}
            </select>
          </div>
        </div>
        {moved && (
          <div className="field">
            <label htmlFor={ids.why} className="field__label">{t('Perché lo sposti')}</label>
            <textarea id={ids.why} className="input" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
            <span className="field__hint small muted">{t('La motivazione resta nel piano e la vede chi approva.')}</span>
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.who} className="field__label">{t('Chi conduce la verifica')}</label>
          <select id={ids.who} className="select" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">{t('Da indicare (verificatore esterno)')}</option>
            {p.auditors.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <span className="field__hint small muted">{t('La piattaforma controlla i coinvolgimenti degli ultimi 24 mesi.')}</span>
        </div>
        {(err || update.error) && <div className="notice notice--warn" role="alert">{err ?? auditError(update.error)}</div>}
        <p className="small muted">{t('Il perimetro non si restringe: si può cambiare l’ordine, non togliere un impiego dal piano.')}</p>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={update.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={update.isPending}>{update.isPending ? t('Salvataggio…') : t('Salva')}</button>
        </div>
      </form>
    </Modal>
  );
}

function ItemRow({ p, it, onEdit, onStart }: { p: Plan; it: PlanItem; onEdit: () => void; onStart: () => void }) {
  const sn = useShortNameOf();
  const state = it.engagement
    ? t('Verifica avviata: {step}', { step: it.engagement.stepLabel?.toLowerCase() ?? it.engagement.status })
    : it.covered === null ? (it.needed ? t('Necessario quest’anno') : t('Non necessario quest’anno'))
      : it.covered ? (it.needed ? t('Necessario · nel possibile') : t('Nel possibile'))
        : it.needed ? 'Necessario · scoperto' : t('Oltre le risorse');
  const tone = it.covered === false && it.needed ? ' is-gap' : it.covered ? ' is-ok' : '';
  return (
    <li className={`aud-item${tone}`}>
      <span className="aud-item__rank" aria-label={`Posizione ${it.adoptedRank}`}>{it.adoptedRank}</span>
      <div className="aud-item__main">
        <div className="aud-item__title">
          <Link to={`/sistemi/${it.systemId}`}>{(sn(it.systemId, it.systemName, it.systemShortName) || t('Impiego'))}</Link>
          <span className={`badge${it.klass === 'high' ? ' badge--high' : ''}`}>rischio {it.klassLabel ?? it.klass}</span>
          {it.overrideRationale && <span className="badge badge--warn">{t('spostato da {rank}', { rank: it.computedRank })}</span>}
        </div>
        <p className="aud-item__why">{it.reasons.join(' · ')}</p>
        {it.overrideRationale && <p className="small muted aud-tight">{t('Spostato perché: «{reason}»', { reason: it.overrideRationale })}</p>}
        <p className="small aud-tight">
          {quarterText(it.quarter)} · {tp('{count} giornata|{count} giornate', it.days)} · {it.leadAuditorName ? t('conduce {name}', { name: it.leadAuditorName }) : <span className="aud-warn-text">{it.leadNote ?? t('verificatore da indicare')}</span>}
          {it.lastVerification ? <span className="muted"> · {t('ultima verifica {date}', { date: longDate(it.lastVerification) })}</span> : null}
        </p>
      </div>
      <div className="aud-item__side">
        <span className={`aud-item__state${tone}`}>{state}</span>
        {it.neededReason && <span className="small muted">{it.neededReason}</span>}
        {p.permissions.canEdit && <button type="button" className="link-btn" onClick={onEdit}>{t('Modifica')}</button>}
        {it.engagement?.canOpen && <Link to={`/verifiche/incarichi/${it.engagement.id}`} className="link-btn">{t('Apri la verifica')}</Link>}
        {p.permissions.canStartEngagements && !it.engagement && it.inAchievableSet && <button type="button" className="btn btn--sm" onClick={onStart}>{t('Avvia')}</button>}
      </div>
    </li>
  );
}

/** Piano annuale (§7.2): ordine per priorità spiegata, copertura con il divario, chi verifica, decisione del vertice. */
export function PlanPage() {
  const sn = useShortNameOf();
  const { planId } = useParams();
  const q = useAuditPlan(planId);
  const complete = useCompleteAuditStep();
  const refresh = useRefreshPerimeter(planId ?? '');
  const [added, setAdded] = useState<string[] | null>(null);
  const [editing, setEditing] = useState<PlanItem | null>(null);
  const [starting, setStarting] = useState<PlanItem | null>(null);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento del piano…')} />;
  if (q.isError) {
    const st = q.error instanceof ApiError ? q.error.status : 0;
    return (
      <div className="inc-page">
        <nav aria-label={t('Percorso')} className="small muted"><Link to="/verifiche">{t('Verifiche indipendenti')}</Link></nav>
        <h1 className="page-title">{t('Piano delle verifiche')}</h1>
        {st === 403 || st === 404 ? (
          <div role="alert" className="state state--error">
            <div className="state__title">{st === 404 ? 'Non trovato.' : 'Non disponibile per il tuo ruolo.'}</div>
            <div>{st === 404 ? t('Questo piano non esiste o non è tra quelli che puoi vedere.') : t('Il piano delle verifiche lo vedono auditor, CAIO, Compliance, Security e il vertice.')}</div>
          </div>
        ) : (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        )}
      </div>
    );
  }
  const p = q.data;
  const ns = p.nextStep;
  const onLocal = (a: AuditAction) => {
    if (a.kind === 'propose_plan' && a.taskId) complete.mutate(a.taskId);
    if (a.kind === 'set_resources') document.getElementById('risorse')?.querySelector('input')?.focus();
    if (a.kind === 'start_engagement') setStarting(p.items.find((i) => i.id === a.planItemId) ?? null);
    if (a.kind === 'refresh_perimeter') doRefresh();
  };
  const missingNames = p.missingFromPerimeter.map((m) => m.name);
  const doRefresh = () => {
    setAdded(null);
    refresh.mutate(undefined, { onSuccess: () => setAdded(missingNames) });
  };
  const localKinds = ['propose_plan', 'set_resources', 'start_engagement', 'refresh_perimeter'];
  const busy = complete.isPending || refresh.isPending;
  const mainAction = ns?.primaryAction ? (localKinds.includes(ns.primaryAction.kind)
    ? <button type="button" className="btn btn--primary btn--cta" onClick={() => onLocal(ns.primaryAction!)} disabled={busy}>{busy ? t('Invio…') : ns.primaryAction.label}</button>
    : <ActionLink a={ns.primaryAction} />) : undefined;

  return (
    <div className="inc-page aud-page">
      <NextStepHeader
        crumbs={<><Link to="/verifiche">{t('Verifiche indipendenti')}</Link> / <span aria-current="page">{t('Piano {year}', { year: p.year })}</span></>}
        badge={{ text: p.statusLabel ?? p.status, tone: p.status === 'approved' ? 'calm' : 'specific' }}
        title={t('Piano delle verifiche {year}', { year: p.year })}
        heading={ns?.heading ?? (p.statusLabel ?? p.status)}
        sentence={ns?.sentence ?? ''}
        tone={ns ? toneOf(ns) : 'calm'}
        action={mainAction}
        actionLabel={ns?.primaryAction?.label}
        dueAt={ns?.dueDate ? `${ns.dueDate}T23:59:00` : null}
      >
        <p className="small muted">
          {t('Preparato dal registro degli impieghi')}{p.generatedByName ? ` ${t('da {name}', { name: p.generatedByName })}` : ''}{p.generatedAt ? ` ${t('il {date}', { date: longDate(p.generatedAt) })}` : ''}.
        </p>
      </NextStepHeader>
      {complete.error && <div className="notice notice--warn" role="alert">{auditError(complete.error)}</div>}

      {/* audit-0.3.0: impieghi entrati in esercizio dopo la generazione (solo in bozza) */}
      {p.missingFromPerimeter.length > 0 && (
        <div className="notice notice--warn aud-perimeter" role="note">
          <strong>{tp('1 impiego è entrato in esercizio dopo la generazione del piano|{count} impieghi sono entrati in esercizio dopo la generazione del piano', p.missingFromPerimeter.length)}</strong>: {missingNames.join(', ')}.{' '}
          {p.permissions.canRefreshPerimeter
            ? t('Aggiorna il perimetro per aggiungerli: vanno in coda all’ordine, poi puoi spostarli motivando. Finché mancano, il piano non si può proporre.')
            : t('Chi prepara il piano deve aggiornare il perimetro prima di proporlo.')}
          {p.permissions.canRefreshPerimeter && ns?.primaryAction?.kind !== 'refresh_perimeter' && (
            <div><button type="button" className="btn btn--sm" onClick={doRefresh} disabled={refresh.isPending}>{refresh.isPending ? t('Aggiornamento…') : t('Aggiorna il perimetro')}</button></div>
          )}
        </div>
      )}
      {refresh.error && <div className="notice notice--warn" role="alert">{auditError(refresh.error)}</div>}
      {added && added.length > 0 && !refresh.error && (
        <div className="notice" role="status">{tp('Perimetro aggiornato: {list} è nel piano, in fondo all’ordine. Controlla trimestre e verificatore, poi proponi il piano.|Perimetro aggiornato: {list} sono nel piano, in fondo all’ordine. Controlla trimestre e verificatore, poi proponi il piano.', added.length, { list: added.join(', ') })}</div>
      )}

      {p.workflow && p.workflow.currentStep && (
        <div className="card ovs-section">
          <Stepper steps={p.workflow.steps as WorkflowStep[]} label={t('Passi del piano')} currentStep={p.workflow.currentStep} currentText={p.permissions.canEdit ? t('Tocca a te: questo passo') : t('In corso')} />
        </div>
      )}

      <Section id="aud-cov-h" title={t('Copertura e divario')} hint={t('Il divario non si nasconde: se le giornate non bastano, lo decide il vertice.')}>
        {p.resources && <p className="ovs-tight"><strong>{p.coverageSentence}</strong></p>}
        <CoverageLine c={p.coverage} year={p.year} gapDecisionLabel={p.gapDecisionLabel} />
        {p.permissions.canEdit ? (
          <Resources p={p} />
        ) : p.resources ? (
          <p className="small">{t('Giornate disponibili:')} {p.resources.internalDays} interne, {p.resources.externalDays} esterne.</p>
        ) : null}
        {p.approvedAt && (
          <div className="aud-approval">
            <p style={{ margin: 0 }}>
              <strong>{p.approvedByName ? t('Approvato da {name} il {date}', { name: p.approvedByName, date: longDate(p.approvedAt) }) : t('Approvato il {date}', { date: longDate(p.approvedAt) })}</strong>{p.gapDecisionLabel ? `: ${p.gapDecisionLabel}.` : '.'}
              {p.approvalMode === 'caio_reduced_independence' && ` ${t('Approvato dal CAIO: indipendenza ridotta.')}`}
            </p>
            {p.approvalRationale && <p className="small muted" style={{ margin: '4px 0 0' }}>«{p.approvalRationale}»</p>}
            {p.approvalConditions.length > 0 && <ul className="plain-list small">{p.approvalConditions.map((c) => <li key={c}>{c}</li>)}</ul>}
          </div>
        )}
      </Section>

      <Section id="aud-items-h" title={t('Impieghi in ordine di priorità')} hint={t('Tutti gli impieghi in esercizio, nessuno escluso. Per ognuno i motivi della priorità in parole.')}>
        <ol className="aud-items" aria-label={t('Impieghi del piano')}>
          {p.items.map((it, i) => {
            const firstOut = p.resources && !it.inAchievableSet && (i === 0 || p.items[i - 1].inAchievableSet);
            return (
              <FragmentRow key={it.id} divider={firstOut ? t('Oltre le giornate disponibili') : null}>
                <ItemRow p={p} it={it} onEdit={() => setEditing(it)} onStart={() => setStarting(it)} />
              </FragmentRow>
            );
          })}
        </ol>
      </Section>

      {p.checks.length > 0 && (
        <details className="collapsible">
          <summary>{t('Controlli del piano')} <span className="inc-details__hint">{p.checks.filter((c) => !c.satisfied).length ? `${p.checks.filter((c) => !c.satisfied).length} da guardare` : t('tutto in ordine')}</span></summary>
          <ul className="ovs-conds">
            {p.checks.map((c) => (
              <li key={c.key} className="ovs-conds__item">
                <span aria-hidden="true">{c.satisfied ? '✓' : '!'}</span> {c.label}{c.detail ? <span className="small muted"> · {c.detail}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      )}

      <HistoryBox history={p.history} />

      {editing && <ItemDialog p={p} it={editing} onClose={() => setEditing(null)} />}
      {starting && (
        <StartEngagementDialog
          title={t('Avvia la verifica: {system}', { system: sn(starting.systemId, starting.systemName, starting.systemShortName) || t('impiego') })}
          sentence={t('Dal piano {year}, {quarter}. Conduce {name}.', { year: p.year, quarter: quarterText(starting.quarter), name: starting.leadAuditorName ?? t('chi indicherai') })}
          planItemId={starting.id}
          onClose={() => setStarting(null)}
        />
      )}
    </div>
  );
}

function FragmentRow({ divider, children }: { divider: string | null; children: ReactNode }) {
  return (
    <>
      {divider && <li className="aud-items__divider" aria-hidden="true">{divider}</li>}
      {children}
    </>
  );
}
