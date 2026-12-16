import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import {
  COST_CATEGORIES, COST_LABEL, useAddBenefit, useAddPlannedCost, useDecideInitiative, useInitiative, usePatchInitiative, useRecordBaseline, useRecordMeasure,
  useReviewInitiative, useSubmitInitiative, useZeroReason, type BenefitView, type CostCategory, type InitiativeDetail, type ReviewInput,
} from '../../api/initiatives';
import { RationaleDialog } from '../../components/RationaleDialog';
import { StatusHeader, type Actor, type StatusStep } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';
import { Choice } from '../oversight/OversightShared';
import { dayText, euro, Field, FormDialog, IniError, lowerFirst, monthsFromNow, numText, parseNumber, TITLE, whyText } from './IniShared';

type Dialog =
  | { kind: 'withoutAi' }
  | { kind: 'cost'; category?: CostCategory }
  | { kind: 'benefit' }
  | { kind: 'baseline'; benefit: BenefitView }
  | { kind: 'decide' }
  | { kind: 'measure'; benefit: BenefitView }
  | { kind: 'review' }
  | null;

const STEP_LABELS = [t('Preparazione'), t('Decisione'), t('Misura'), t('Riesame')];
function stepsFor(status: string): StatusStep[] {
  const at = { draft: 0, awaiting_decision: 1, approved: 2, in_review: 3 }[status] ?? 4;
  return STEP_LABELS.map((label, i) => ({ label, state: i < at ? 'done' : i === at ? 'current' : 'todo' }));
}

/* ---------- Finestre ---------- */

function WithoutAiDialog({ d, onClose }: { d: InitiativeDetail; onClose: () => void }) {
  const m = usePatchInitiative(d.id);
  const [v, setV] = useState(d.withoutAi ?? '');
  return (
    <FormDialog
      title={t('Che cosa faremmo senza AI')}
      description={t('È il confronto onesto: l’AI conviene solo se rende più di questa alternativa.')}
      confirmLabel={t('Salva')}
      pending={m.isPending}
      error={m.error}
      onClose={onClose}
      onSubmit={() => {
        if (v.trim().length < 10) return t('Scrivi almeno 10 caratteri, es. «Assumeremmo una persona nei mesi di picco».');
        m.mutate({ withoutAi: v.trim(), version: d.version }, { onSuccess: onClose });
        return null;
      }}
    >
      <Field label={t('Senza AI…')} value={v} onChange={setV} area help={t('es. Assumeremmo due persone a tempo determinato nei mesi di picco.')} />
    </FormDialog>
  );
}

function CostDialog({ d, first, onClose }: { d: InitiativeDetail; first?: CostCategory; onClose: () => void }) {
  const add = useAddPlannedCost(d.id);
  const zero = useZeroReason(d.id);
  const open = (d.costs ?? []).filter((c) => c.plannedEur === null && !c.zeroReason).map((c) => c.category);
  const [category, setCategory] = useState<CostCategory>(first ?? open[0] ?? 'compute');
  const [mode, setMode] = useState<'amount' | 'zero'>('amount');
  const [amount, setAmount] = useState('');
  const [nature, setNature] = useState<'one_off' | 'recurring'>('one_off');
  const [reason, setReason] = useState('');
  const pending = add.isPending || zero.isPending;
  return (
    <FormDialog
      title={t('Aggiungi una voce di costo')}
      description={t('Una stima basta. Se una voce non costa nulla, scrivi perché: anche lo zero va spiegato.')}
      confirmLabel={mode === 'zero' ? t('Salva il motivo') : t('Aggiungi il costo')}
      pending={pending}
      error={add.error ?? zero.error}
      onClose={onClose}
      onSubmit={() => {
        if (mode === 'zero') {
          if (reason.trim().length < 10) return t('Una riga basta, ma almeno 10 caratteri.');
          zero.mutate({ category, reason: reason.trim() }, { onSuccess: onClose });
          return null;
        }
        const n = parseNumber(amount);
        if (n === null || n < 0) return t('Scrivi l’importo in euro con un numero, es. 12.000.');
        add.mutate({ category, nature, amountEur: n, period: String(new Date().getFullYear()) }, { onSuccess: onClose });
        return null;
      }}
    >
      <div className="field">
        <label className="field__label" htmlFor="ini-cat">{t('Voce')}</label>
        <select id="ini-cat" className="select" value={category} onChange={(e) => setCategory(e.target.value as CostCategory)}>
          {COST_CATEGORIES.map((c) => (
            <option key={c} value={c}>{COST_LABEL[c]}{open.includes(c) ? t(' (manca)') : ''}</option>
          ))}
        </select>
      </div>
      <Choice
        legend={t('Questa voce…')}
        name="ini-mode"
        value={mode}
        onChange={setMode}
        options={[{ value: 'amount', label: t('costa') }, { value: 'zero', label: t('non costa nulla') }]}
      />
      {mode === 'amount' ? (
        <>
          <Field label={t('Quanto (euro)')} value={amount} onChange={setAmount} inputMode="decimal" help={t('Una stima: si corregge con i costi veri dopo l’approvazione.')} />
          <Choice
            legend={t('Una volta o ogni anno?')}
            name="ini-nature"
            value={nature}
            onChange={setNature}
            options={[{ value: 'one_off', label: t('Una volta') }, { value: 'recurring', label: t('Ogni anno'), note: t('conta per {years} anni', { years: d.horizonYears ?? 3 }) }]}
          />
        </>
      ) : (
        <Field label={t('Perché non costa nulla')} value={reason} onChange={setReason} help={t('es. I dati sono quelli che arrivano già oggi dal sito.')} />
      )}
    </FormDialog>
  );
}

function BenefitDialog({ d, onClose }: { d: InitiativeDetail; onClose: () => void }) {
  const m = useAddBenefit(d.id);
  const [metric, setMetric] = useState('');
  const [unit, setUnit] = useState('');
  const [direction, setDirection] = useState<'decrease' | 'increase'>('decrease');
  const [target, setTarget] = useState('');
  const [definition, setDefinition] = useState('');
  const [method, setMethod] = useState<'control_group' | 'adjusted_periods' | 'expert_estimate'>('adjusted_periods');
  const [note, setNote] = useState('');
  const [firstOn, setFirstOn] = useState(monthsFromNow(6));
  const [staff, setStaff] = useState(false);
  const [economic, setEconomic] = useState(false);
  const [realising, setRealising] = useState('');
  return (
    <FormDialog
      title={t('Aggiungi il beneficio principale')}
      description={t('Che cosa migliora nel lavoro, di quanto, e con che cosa lo confronterete. Il valore di partenza lo rileva poi un’altra persona.')}
      confirmLabel={t('Aggiungi il beneficio')}
      pending={m.isPending}
      error={m.error}
      onClose={onClose}
      onSubmit={() => {
        const target_ = parseNumber(target);
        if (metric.trim().length < 3) return t('Scrivi che cosa si misura, es. «Tempo medio per lavorare una pratica».');
        if (!unit.trim()) return t('Scrivi l’unità: minuti, giorni, euro…');
        if (target_ === null) return t('Scrivi l’obiettivo con un numero.');
        if (definition.trim().length < 10) return t('Scrivi come si misura e da dove viene il dato.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(firstOn)) return t('Scegli la data della prima misura.');
        if (economic && realising.trim().length < 10) return t('Per un risparmio in euro scrivi la decisione che lo rende vero (es. rivedere i turni).');
        m.mutate(
          {
            family: economic ? 'economic' : 'operational', metric: metric.trim(), unit: unit.trim(), definition: definition.trim(), direction, targetValue: target_, comparisonMethod: method,
            ...(note.trim() ? { comparisonNote: note.trim() } : {}), firstMeasureOn: firstOn, measuredOnStaff: staff, ...(economic ? { realisingDecision: realising.trim() } : {}), isPrimary: true,
          },
          { onSuccess: onClose },
        );
        return null;
      }}
    >
      <Field label={t('Che cosa si misura')} value={metric} onChange={setMetric} help={t('Qualcosa che migliora nel lavoro, non gli accessi allo strumento.')} />
      <Field label={t('Unità')} value={unit} onChange={setUnit} help={t('minuti, giorni, euro…')} />
      <Choice legend={t('Meglio vuol dire…')} name="ini-dir" value={direction} onChange={setDirection} options={[{ value: 'decrease', label: t('meno') }, { value: 'increase', label: t('di più') }]} />
      <Field label={t('Obiettivo')} value={target} onChange={setTarget} inputMode="decimal" help={t('Il valore da raggiungere, es. 30.')} />
      <Field label={t('Come si misura')} value={definition} onChange={setDefinition} area help={t('es. Media mensile dal gestionale, solo pratiche chiuse.')} />
      <div className="field">
        <label className="field__label" htmlFor="ini-first">{t('Prima misura')}</label>
        <span className="field__hint">{t('Almeno tre mesi dopo l’approvazione: prima i numeri non dicono ancora niente.')}</span>
        <input id="ini-first" className="input" type="date" value={firstOn} onChange={(e) => setFirstOn(e.target.value)} />
      </div>
      <label className="field">
        <span><input type="checkbox" checked={staff} onChange={(e) => setStaff(e.target.checked)} /> {t('La misura riguarda il lavoro delle persone (tempi, carichi)')}</span>
      </label>
      <details className="collapsible">
        <summary>{t('Mostra di più')} <span className="inc-details__hint">{t('confronto, risparmio in euro')}</span></summary>
        <Choice
          legend={t('Con che cosa si confronta')}
          name="ini-method"
          value={method}
          onChange={setMethod}
          options={[
            { value: 'adjusted_periods', label: t('Stesso periodo dell’anno prima'), example: t('corretto per i volumi') },
            { value: 'control_group', label: t('Un ufficio che non usa l’AI') },
            { value: 'expert_estimate', label: t('Una stima di chi conosce il lavoro'), note: t('vale meno di un confronto misurato') },
          ]}
        />
        <Field label={t('Nota sul confronto (facoltativa)')} value={note} onChange={setNote} />
        <label className="field">
          <span><input type="checkbox" checked={economic} onChange={(e) => setEconomic(e.target.checked)} /> {t('È un risparmio in euro')}</span>
        </label>
        {economic && <Field label={t('Quale decisione rende vero il risparmio')} value={realising} onChange={setRealising} help={t('es. Rivedere il piano dei turni nei mesi di picco.')} />}
      </details>
    </FormDialog>
  );
}

function BaselineDialog({ d, b, onClose }: { d: InitiativeDetail; b: BenefitView; onClose: () => void }) {
  const m = useRecordBaseline(d.id);
  const [value, setValue] = useState('');
  const [period, setPeriod] = useState('');
  const [source, setSource] = useState('');
  return (
    <FormDialog
      title={t('Rileva il valore di partenza')}
      description={t('«{metric}», in {unit}. Lo rilevi tu perché non hai proposto l’iniziativa: così il confronto resta credibile.', { metric: b.metric, unit: b.unit })}
      confirmLabel={t('Registra il valore')}
      pending={m.isPending}
      error={m.error}
      onClose={onClose}
      onSubmit={() => {
        const n = parseNumber(value);
        if (n === null) return t('Scrivi il valore con un numero.');
        if (period.trim().length < 2) return t('Scrivi il periodo, es. «novembre 2026».');
        if (source.trim().length < 3) return t('Scrivi da dove viene il dato.');
        m.mutate({ benefitId: b.id, value: n, period: period.trim(), source: source.trim() }, { onSuccess: onClose });
        return null;
      }}
    >
      <Field label={t('Valore ({unit})', { unit: b.unit })} value={value} onChange={setValue} inputMode="decimal" />
      <Field label={t('Periodo')} value={period} onChange={setPeriod} help={t('es. novembre 2026')} />
      <Field label={t('Da dove viene il dato')} value={source} onChange={setSource} help={b.definition || t('es. Gestionale delle pratiche')} />
    </FormDialog>
  );
}

function DecideDialog({ d, onClose }: { d: InitiativeDetail; onClose: () => void }) {
  const m = useDecideInitiative(d.id);
  const [decision, setDecision] = useState<'approve' | 'defer' | 'reject' | null>(null);
  const [missing, setMissing] = useState('');
  const [until, setUntil] = useState(monthsFromNow(1));
  return (
    <RationaleDialog
      title={t('Decidi su «{title}»', { title: d.title })}
      description={t('Se approvi, obiettivo, costi previsti e valore di partenza si fissano e non si cambiano più.')}
      confirmLabel={t('Conferma la decisione')}
      pending={m.isPending}
      serverError={m.error ? <IniError error={m.error} /> : undefined}
      validateExtra={() => (!decision ? t('Scegli una decisione.') : decision === 'defer' && missing.trim().length < 10 ? t('Scrivi che cosa manca, in almeno 10 caratteri.') : null)}
      onSubmit={(rationale) => {
        if (!decision) return;
        m.mutate({ decision, rationale, ...(decision === 'defer' ? { missingElement: missing.trim(), deferUntil: until } : {}) }, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      <Choice
        legend={t('La tua decisione')}
        name="ini-decision"
        value={decision}
        onChange={setDecision}
        options={[
          { value: 'approve', label: t('Approva') },
          { value: 'defer', label: t('Rinvia'), note: t('dici che cosa manca e per quando') },
          { value: 'reject', label: t('Non approvare') },
        ]}
      />
      {decision === 'defer' && (
        <>
          <Field label={t('Che cosa manca')} value={missing} onChange={setMissing} />
          <div className="field">
            <label className="field__label" htmlFor="ini-until">{t('Entro quando')}</label>
            <input id="ini-until" className="input" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
          </div>
        </>
      )}
    </RationaleDialog>
  );
}

function MeasureDialog({ d, b, onClose }: { d: InitiativeDetail; b: BenefitView; onClose: () => void }) {
  const m = useRecordMeasure(d.id);
  const [period, setPeriod] = useState('');
  const [on, setOn] = useState(new Date().toISOString().slice(0, 10));
  const [observed, setObserved] = useState('');
  const [comparison, setComparison] = useState('');
  const [source, setSource] = useState('');
  const [provenance, setProvenance] = useState<'fact' | 'estimate'>('fact');
  const [aggregation, setAggregation] = useState<'organisation' | 'org_unit' | 'process'>('org_unit');
  return (
    <FormDialog
      title={t('Registra la misura')}
      description={t('«{metric}», in {unit}. Si misura per ufficio o processo, mai per persona.', { metric: b.metric, unit: b.unit })}
      confirmLabel={t('Registra la misura')}
      pending={m.isPending}
      error={m.error}
      onClose={onClose}
      onSubmit={() => {
        const o = parseNumber(observed);
        const c = parseNumber(comparison);
        if (period.trim().length < 2) return t('Scrivi il periodo misurato, es. «terzo trimestre 2026».');
        if (o === null) return t('Scrivi il valore osservato con un numero.');
        if (c === null) return t('Scrivi il valore di confronto con un numero.');
        if (source.trim().length < 3) return t('Scrivi da dove viene il dato.');
        m.mutate({ benefitId: b.id, period: period.trim(), measuredOn: on, observedValue: o, comparisonValue: c, provenance, aggregation, source: source.trim() }, { onSuccess: onClose });
        return null;
      }}
    >
      <Field label={t('Periodo misurato')} value={period} onChange={setPeriod} help={t('es. terzo trimestre 2026')} />
      <Field label={t('Valore osservato ({unit})', { unit: b.unit })} value={observed} onChange={setObserved} inputMode="decimal" help={t('Dove si usa l’AI.')} />
      <Field label={t('Valore di confronto ({unit})', { unit: b.unit })} value={comparison} onChange={setComparison} inputMode="decimal" help={b.comparisonNote ?? t('Che cosa sarebbe successo comunque.')} />
      <Field label={t('Da dove viene il dato')} value={source} onChange={setSource} />
      <details className="collapsible">
        <summary>{t('Mostra di più')} <span className="inc-details__hint">{t('data, stima o fatto, su che cosa')}</span></summary>
        <div className="field">
          <label className="field__label" htmlFor="ini-on">{t('Data della misura')}</label>
          <input id="ini-on" className="input" type="date" value={on} onChange={(e) => setOn(e.target.value)} />
        </div>
        <Choice legend={t('È…')} name="ini-prov" value={provenance} onChange={setProvenance} options={[{ value: 'fact', label: t('un dato misurato') }, { value: 'estimate', label: t('una stima') }]} />
        <Choice
          legend={t('Misurato su')}
          name="ini-agg"
          value={aggregation}
          onChange={setAggregation}
          options={[{ value: 'org_unit', label: t('un ufficio') }, { value: 'process', label: t('un processo') }, { value: 'organisation', label: t('tutta l’organizzazione') }]}
        />
      </details>
    </FormDialog>
  );
}

function ReviewDialog({ d, onClose }: { d: InitiativeDetail; onClose: () => void }) {
  const m = useReviewInitiative(d.id);
  const [answer, setAnswer] = useState<ReviewInput['prospectiveAnswer'] | null>(null);
  const [outcome, setOutcome] = useState<ReviewInput['outcome'] | null>(null);
  const [changes, setChanges] = useState('');
  const [next, setNext] = useState(monthsFromNow(6));
  const [stops, setStops] = useState('');
  const correcting = outcome === 'correct' || outcome === 'downsize';
  return (
    <RationaleDialog
      title={t('Riesame di «{title}»', { title: d.title })}
      description={t('Guarda avanti: i soldi già spesi non tornano e non contano per questa scelta.')}
      confirmLabel={t('Conferma l’esito')}
      pending={m.isPending}
      serverError={m.error ? <IniError error={m.error} /> : undefined}
      validateExtra={() => {
        if (!answer) return t('Rispondi prima: la avvieremmo oggi?');
        if (!outcome) return t('Scegli un esito.');
        if (correcting && changes.trim().length < 10) return t('Scrivi che cosa cambia, in almeno 10 caratteri.');
        if (outcome === 'stop' && stops.trim().length < 10) return t('Scrivi che cosa si ferma, in almeno 10 caratteri.');
        return null;
      }}
      onSubmit={(rationale) => {
        if (!answer || !outcome) return;
        m.mutate(
          {
            prospectiveAnswer: answer, outcome, rationale,
            ...(correcting ? { whatChanges: changes.trim(), nextMeasureOn: next } : {}),
            ...(outcome === 'stop' ? { stopPlan: { whatStops: stops.trim(), systemsToConsiderRetiring: d.systems.map((s) => s.id), afterStopCostEur: 0 } } : {}),
          },
          { onSuccess: onClose },
        );
      }}
      onClose={onClose}
    >
      <Choice
        legend={t('Sapendo quello che sai oggi, la avvieresti?')}
        name="ini-answer"
        value={answer}
        onChange={setAnswer}
        options={[{ value: 'yes', label: t('Sì') }, { value: 'yes_smaller', label: t('Sì, ma più piccola') }, { value: 'no', label: t('No') }]}
      />
      <Choice
        legend={t('Esito')}
        name="ini-outcome"
        value={outcome}
        onChange={setOutcome}
        options={[
          { value: 'continue', label: t('Prosegui') },
          { value: 'correct', label: t('Correggi la strada') },
          { value: 'downsize', label: t('Ridimensiona') },
          { value: 'stop', label: t('Ferma'), note: t('gli impieghi collegati non si spengono da soli') },
        ]}
      />
      {correcting && (
        <>
          <Field label={t('Che cosa cambia')} value={changes} onChange={setChanges} />
          <div className="field">
            <label className="field__label" htmlFor="ini-next">{t('Prossima misura')}</label>
            <input id="ini-next" className="input" type="date" value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
        </>
      )}
      {outcome === 'stop' && <Field label={t('Che cosa si ferma')} value={stops} onChange={setStops} />}
    </RationaleDialog>
  );
}

/* ---------- Parti della pagina ---------- */

function BenefitCard({ b, canBaseline, canMeasure, onBaseline, onMeasure }: { b: BenefitView; canBaseline: boolean; canMeasure: boolean; onBaseline: () => void; onMeasure: () => void }) {
  const last = b.measurements[0];
  const better = b.direction === 'decrease' ? t('in meno') : t('in più');
  return (
    <li className="card ini-benefit">
      <p className="eyebrow">{b.isPrimary ? t('Beneficio principale') : t('Beneficio secondario')}{b.isEstimate ? t(' · stima') : ''}</p>
      <h3 className="card__title">{b.metric}</h3>
      <p>
        {b.baselineValue === null
          ? tx('Valore di partenza: <b>non ancora rilevato</b>. Obiettivo: {target} {unit}.', { b: (c) => <strong>{c}</strong>, target: numText(b.targetValue), unit: b.unit })
          : <>{t('Da {from} a {to} {unit}', { from: numText(b.baselineValue), to: numText(b.targetValue), unit: b.unit })}{b.baselinePeriod ? t(' (partenza: {period}', { period: b.baselinePeriod }) : ''}{b.baselineRecordedBy ? t(', rilevata da {name}', { name: b.baselineRecordedBy }) : ''}{b.baselinePeriod ? ')' : ''}.</>}
      </p>
      {last ? (
        <p>
          <strong>{last.period}:</strong> {t('{value} {unit} {better} rispetto al confronto', { value: numText(last.attributableEffect), unit: b.unit, better })}
          {last.pctOfTarget !== null ? tx(', il <b>{pct}%</b> dell’obiettivo', { b: (c) => <strong>{c}</strong>, pct: last.pctOfTarget }) : ''} ({last.provenanceLabel}).
        </p>
      ) : (
        <p className="small muted">{t('Prima misura: {date}.', { date: dayText(b.firstMeasureOn) })}</p>
      )}
      {b.realisingDecision && <p className="small">{t('Diventa un risparmio solo se si decide: {decision}.', { decision: lowerFirst(b.realisingDecision) })}</p>}
      {(canBaseline || canMeasure) && (
        <p>
          {canBaseline && <button type="button" className="btn btn--sm btn--outline-blue" onClick={onBaseline}>{t('Rileva il valore di partenza')}<span className="sr-only">: {b.metric}</span></button>}
          {canMeasure && <button type="button" className="btn btn--sm btn--outline-blue" onClick={onMeasure}>{t('Registra la misura')}<span className="sr-only">: {b.metric}</span></button>}
        </p>
      )}
      <details className="collapsible">
        <summary>{t('Come si misura')}</summary>
        <p className="small">{b.definition}</p>
        {b.comparisonNote && <p className="small">{t('Confronto: {note}.', { note: b.comparisonNote })}</p>}
        {b.measuredOnStaff && <p className="small">{t('Riguarda il lavoro delle persone: si misura per ufficio o processo, mai per persona.')}</p>}
      </details>
    </li>
  );
}

/** Scheda di un’iniziativa (§10.2): chi agisce, il caso in tre domande, che cosa manca. */
export function InitiativePage() {
  const { id } = useParams();
  const q = useInitiative(id);
  const submit = useSubmitInitiative(id ?? '');
  const [dialog, setDialog] = useState<Dialog>(null);
  const crumbs = <Link to="/iniziative">{TITLE}</Link>;

  if (q.isPending) return <div className="inc-page"><Loading label={t('Caricamento dell’iniziativa…')} /></div>;
  if (q.isError && serverNotReady(q.error) && !(q.error instanceof ApiError && q.error.code === 'NOT_FOUND')) return <NotReadyYet title={TITLE} />;
  if (q.isError) {
    const missing = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div className="inc-page">
        <StatusHeader
          crumbs={crumbs}
          title={missing ? t('Iniziativa non trovata') : t('Non riesco a leggere l’iniziativa')}
          status={missing ? t('Questa iniziativa non esiste o non è tra quelle che puoi vedere.') : t('Riprova tra poco.')}
          actor={{ who: 'none', label: missing ? t('Torna all’elenco delle iniziative') : t('Riprova con il pulsante qui sotto') }}
          action={missing ? <Link className="btn btn--primary btn--cta" to="/iniziative">{t('Vai alle iniziative')}</Link> : undefined}
        />
        {!missing && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      </div>
    );
  }
  const d = q.data;
  const p = d.permissions;
  const ns = d.nextStep;
  const kind = ns.primaryAction?.kind ?? null;
  const baselineFor = d.benefits.find((b) => p.canRecordBaseline[b.id]);
  const measureFor = d.benefits.find((b) => p.canRecordMeasure[b.id]);
  const draft = d.status === 'draft';

  const doSubmit = () => submit.mutate({ version: d.version });
  const primary = (() => {
    const label = ns.primaryAction?.label ?? '';
    const cls = 'btn btn--primary btn--cta';
    switch (kind) {
      // M19: nomi del server vero (`complete`, `decide`, `review`) accanto a quelli del mock di prima
      case 'complete':
      case 'complete_draft': return <a className={cls} href="#completa">{label}</a>;
      case 'submit': return <button type="button" className={cls} onClick={doSubmit} disabled={submit.isPending}>{submit.isPending ? t('Un attimo…') : label}</button>;
      case 'record_baseline': return baselineFor ? <button type="button" className={cls} onClick={() => setDialog({ kind: 'baseline', benefit: baselineFor })}>{label}</button> : undefined;
      case 'decide':
      case 'decide_approval': return <button type="button" className={cls} onClick={() => setDialog({ kind: 'decide' })}>{label}</button>;
      case 'record_measure': return measureFor ? <button type="button" className={cls} onClick={() => setDialog({ kind: 'measure', benefit: measureFor })}>{label}</button> : undefined;
      case 'review':
      case 'decide_review': return <button type="button" className={cls} onClick={() => setDialog({ kind: 'review' })}>{label}</button>;
      default: return undefined;
    }
  })();
  const actor: Actor = ns.primaryAction
    ? { who: 'you', does: lowerFirst(ns.primaryAction.label) }
    : ns.waitingFor
      ? { who: 'other', name: `${ns.waitingFor.name} (${ns.waitingFor.roleLabel})`, meanwhile: d.whatHappensNext || t('non serve che tu faccia nulla.') }
      : { who: 'none', label: d.statusLabel || t('Niente da fare per te'), meanwhile: d.whatHappensNext || undefined, meanwhileLabel: t('Che cosa succede ora:') };

  // «Chi propone non approva»: sempre a schermo, con i nomi
  const sod = (
    <p className="small ini-sod">
      {d.proposedBy ? <>{tx('Proposta da <b>{name}</b>.', { b: (c) => <strong>{c}</strong>, name: d.proposedBy.name })} </> : null}
      {d.decider ? <>{tx('Decide <b>{name}</b>', { b: (c) => <strong>{c}</strong>, name: d.decider.name })}{d.decider.roleLabel ? ` (${d.decider.roleLabel})` : ''}: </> : t('Decide una persona che non ne fa parte: ')}
      {t('chi propone non approva; valore di partenza e misure li registra un’altra persona.')}
    </p>
  );

  const openChecks = d.checks.filter((c) => !c.satisfied);
  const fix = (key: string) => {
    if (!p.canEdit) return null;
    if (key === 'without_ai') return <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setDialog({ kind: 'withoutAi' })}>{t('Scrivilo')}</button>;
    if (key === 'eight_categories' || key === 'exit_cost')
      return <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setDialog({ kind: 'cost', category: key === 'exit_cost' ? 'decommissioning' : undefined })}>{t('Aggiungi un costo')}</button>;
    if (key === 'primary_benefit') return <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setDialog({ kind: 'benefit' })}>{t('Aggiungi il beneficio')}</button>;
    return null;
  };

  return (
    <div className="inc-page ini-page">
      <StatusHeader crumbs={crumbs} title={d.title} status={d.sentence || d.statusLabel} actor={actor} action={primary} steps={stepsFor(d.status)} tone={d.status === 'stopped' || d.status === 'rejected' ? 'done' : 'default'}>
        {ns.primaryAction && <p className="small muted">{whyText(ns.sentence)}</p>}
        {sod}
      </StatusHeader>
      <IniError error={submit.error} />

      {draft && d.checks.length > 0 && (
        <section id="completa" className="card" aria-labelledby="ini-checks-h">
          <h2 id="ini-checks-h" className="card__title">{openChecks.length ? t('Che cosa serve per inviare') : t('Il caso è completo')}</h2>
          {d.deferNote && <p className="notice notice--warn">{t('Rinviata: {note}.', { note: d.deferNote })}</p>}
          <ul className="sh-todos" aria-label={t('Che cosa serve per inviare')}>
            {d.checks.map((c) => (
              <li key={c.key} className="sh-todo">
                <div className="sh-todo__text">
                  <span className="sh-todo__title">{c.satisfied ? '✓ ' : '○ '}{c.label}</span>
                  {!c.satisfied && c.detail && <span className="small muted">{c.detail}</span>}
                </div>
                {!c.satisfied && fix(c.key)}
              </li>
            ))}
          </ul>
          {!openChecks.length && !p.canSubmit && <p className="small">{t('Lo invia chi ha proposto l’iniziativa.')}</p>}
        </section>
      )}

      <section className="card" aria-labelledby="ini-why-h">
        <h2 id="ini-why-h" className="card__title">{t('Perché la facciamo')}</h2>
        <p>{d.objectiveText}</p>
        <p className="small"><strong>{t('Senza AI:')}</strong> {d.withoutAi ?? <span className="muted">{t('non ancora scritto.')}</span>}</p>
        <p className="small muted">
          {t('Processo: {name}', { name: d.processName })}{d.systems.length ? ` · ${d.systems.length === 1 ? t('impiego') : t('impieghi')}: ${d.systems.map((s) => s.name).join(', ')}` : ''}
        </p>
      </section>

      <section aria-labelledby="ini-ben-h">
        <h2 id="ini-ben-h" className="eyebrow">{t('Che cosa rende')}</h2>
        {d.benefits.length ? (
          <ul className="plain-list ini-benefits">
            {d.benefits.map((b) => (
              <BenefitCard
                key={b.id} b={b}
                canBaseline={!!p.canRecordBaseline[b.id]}
                canMeasure={!!p.canRecordMeasure[b.id]}
                onBaseline={() => setDialog({ kind: 'baseline', benefit: b })}
                onMeasure={() => setDialog({ kind: 'measure', benefit: b })}
              />
            ))}
          </ul>
        ) : (
          <p className="small">
            {t('Nessun beneficio dichiarato.')}{' '}
            {p.canEdit ? <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setDialog({ kind: 'benefit' })}>{t('Aggiungi il beneficio principale')}</button> : t('Lo aggiunge chi ha proposto l’iniziativa.')}
          </p>
        )}
      </section>

      {d.costs && (
        <details className="collapsible">
          <summary>
            {t('Quanto costa')} <span className="inc-details__hint">{t('previsto {amount}', { amount: euro(d.costs.reduce((s, c) => s + (c.plannedEur ?? 0), 0)) })}{d.horizonYears ? t(' in {years} anni', { years: d.horizonYears }) : ''}</span>
          </summary>
          <ul className="plain-list ini-costs" aria-label={t('Voci di costo')}>
            {d.costs.map((c) => (
              <li key={c.category}>
                <strong>{c.label}:</strong>{' '}
                {c.plannedEur !== null ? t('previsto {amount}', { amount: euro(c.plannedEur) }) : c.zeroReason ? t('zero ({reason})', { reason: c.zeroReason }) : <span className="muted">{t('manca')}</span>}
                {c.actualEur !== null ? t(' · speso {amount}', { amount: euro(c.actualEur) }) : ''}
              </li>
            ))}
          </ul>
          {draft && p.canEdit && <p><button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'cost' })}>{t('Aggiungi un costo')}</button></p>}
        </details>
      )}

      {(d.history.length > 0 || d.packageHash) && (
        <details className="collapsible">
          <summary>{t('Cronologia')} <span className="inc-details__hint">{t('chi ha fatto che cosa')}</span></summary>
          <ul className="plain-list small">
            {d.history.map((h, i) => <li key={`${h.at}-${i}`}><span className="muted">{dayText(h.at)}:</span> {h.text}</li>)}
          </ul>
          {d.frozenAt && <p className="small muted">{t('Fissata il {date} · codice {code}', { date: dayText(d.frozenAt), code: d.code })}{d.packageHash ? t(' · impronta {hash}', { hash: d.packageHash.slice(0, 12) }) : ''}</p>}
        </details>
      )}

      <WhyItMatters
        why={t('Chi propone un progetto tende a vederlo bene. Per questo decide un’altra persona, e il valore di partenza e le misure li registra chi non l’ha proposto.')}
        example={t('Se il tempo per pratica scende da 42 a 31 minuti ma l’ufficio senza AI è sceso a 40, l’effetto dell’AI è 9 minuti, non 11.')}
        law={t('Nessuna norma specifica; per le misure sul lavoro delle persone, Statuto dei lavoratori (controlli a distanza) e GDPR')}
        checkWithLawyer
      />

      {dialog?.kind === 'withoutAi' && <WithoutAiDialog d={d} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'cost' && <CostDialog d={d} first={dialog.category} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'benefit' && <BenefitDialog d={d} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'baseline' && <BaselineDialog d={d} b={dialog.benefit} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'decide' && <DecideDialog d={d} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'measure' && <MeasureDialog d={d} b={dialog.benefit} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'review' && <ReviewDialog d={d} onClose={() => setDialog(null)} />}
    </div>
  );
}

