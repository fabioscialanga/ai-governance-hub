import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import {
  DATA_OPTIONS, MEASURE_OPTIONS, OUTPUT_OPTIONS, useAssessPlane, useCloseCase, useDecideBlock, useLinkSystem, useResolve, useSaveContainment, useSaveNeed, useSaveRisk, useShadowCase, useSignSource,
  type CaseDetail, type PlaneView,
} from '../../api/shadow';
import { ErrorState, Loading } from '../../components/States';
import { RationaleDialog } from '../../components/RationaleDialog';
import { mediumDate } from '../../lib/format';
import { Choice } from '../oversight/OversightShared';
import { CondList, dueText, Explain, MultiChoice, NoNamesNotice, ServerError } from './ShadowShared';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { historyText } from '../../lib/auditText';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const TRI = [
  { value: 'no', label: t('No') },
  { value: 'yes', label: t('Sì') },
  { value: 'unclear', label: t('Non è chiaro') },
] as const;
const RISK = [
  { value: 'high', label: t('Alto') },
  { value: 'medium', label: t('Medio') },
  { value: 'low', label: t('Basso') },
] as const;
const VENDOR = [
  { value: 'eu', label: t('Nell’Unione europea') },
  { value: 'non_eu', label: t('Fuori dall’Unione europea') },
  { value: 'unknown', label: t('Non si sa ancora') },
] as const;
const PERSONAL = ['customer_personal_data', 'employee_data', 'special_categories'];
const TRADE = ['confidential_business', 'source_code'];
const PATENT = ['research_results', 'source_code'];

/**
 * Ogni scrittura porta la versione letta: dopo un 409 (caso cambiato, passo chiuso, o bozza salvata con un gate non
 * soddisfatto) si rilegge il caso, così il tentativo successivo parte dalla versione giusta (transizioni atomiche).
 */
function useRefetchOnStale(error: unknown, refetch: () => void) {
  useEffect(() => {
    if (error instanceof ApiError && error.status === 409) refetch();
  }, [error]);
}

function StepCard({ id, title, children, explain }: { id: string; title: string; children: ReactNode; explain?: ReactNode }) {
  return (
    <section id={`passo-${id}`} className="card sh-step" aria-labelledby={`passo-${id}-h`} tabIndex={-1}>
      <h2 id={`passo-${id}-h`} className="card__title">{title}</h2>
      {explain && <Explain>{explain}</Explain>}
      {children}
    </section>
  );
}

/* ---------- Passo 1: verifica della fonte ---------- */

function SourceForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useSignSource(c.id);
  const [pending, setPending] = useState<'cleared' | 'not_cleared' | null>(null);
  useRefetchOnStale(m.error, refetch);
  const sc = c.sourceCheck!;
  return (
    <StepCard id="source_check" title={t('Verifica della fonte')} explain={<p className="sh-tight">{t('Il caso nasce da una rilevazione tecnica (per esempio dal proxy aziendale). Prima di usarla bisogna sapere che è legittima: c’è una scheda di rilevazione attiva, le persone sono state informate, l’esito sullo Statuto dei lavoratori è registrato (da verificare con un legale). Firmano una persona di HR e il DPO, due persone diverse.')}</p>}>
      {!sc.collection.active && (
        <div className="notice notice--warn">
          <strong>{t('Il caso è fermo.')}</strong> {sc.missing.join(' ')} {t('Finché la scheda non è attiva la fonte non si può verificare. Puoi però dichiararla non utilizzabile: il caso prosegue solo con misure d’uso.')}
        </div>
      )}
      <p className="small">{t('Firme: HR {hr}; DPO {dpo}.', { hr: sc.signatures.hr ? `— ${sc.signatures.hr.name}, ${mediumDate(sc.signatures.hr.on)}` : t('— manca'), dpo: sc.signatures.dpo ? `— ${sc.signatures.dpo.name}, ${mediumDate(sc.signatures.dpo.on)}` : t('— manca') })}</p>
      <div className="sh-actions">
        <button type="button" className="btn btn--primary" disabled={!sc.collection.active} onClick={() => setPending('cleared')}>{t('La fonte è legittima: firmo')}</button>
        <button type="button" className="btn" onClick={() => setPending('not_cleared')}>{t('La fonte non è utilizzabile')}</button>
      </div>
      {!sc.collection.active && <p className="small muted sh-tight">{t('«Firmo» si attiva quando la scheda è attiva.')}</p>}
      {pending && (
        <RationaleDialog
          title={pending === 'cleared' ? t('Firma la verifica della fonte') : t('Dichiara la fonte non utilizzabile')}
          description={pending === 'cleared' ? t('Firmi come {role}.', { role: c.permissions.canSignSource === 'hr' ? 'HR' : 'DPO' }) : t('I conteggi tecnici si scartano; il caso prosegue con le sole misure d’uso.')}
          confirmLabel={pending === 'cleared' ? t('Firma') : t('Conferma')}
          pending={m.isPending}
          serverError={m.error ? <ServerError error={m.error} /> : null}
          onSubmit={(rationale) => m.mutate({ outcome: pending, rationale, version: c.version }, { onSuccess: () => setPending(null) })}
          onClose={() => setPending(null)}
        />
      )}
    </StepCard>
  );
}

/* ---------- Passo 2: rischio e tutele ---------- */

function RiskForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useSaveRisk(c.id);
  useRefetchOnStale(m.error, refetch);
  const r = c.risk;
  const [orgUnitId, setOrgUnitId] = useState(c.orgUnit.id);
  const [areaRationale, setAreaRationale] = useState('');
  const [data, setData] = useState<string[]>(r.dataInvolved);
  const [outputs, setOutputs] = useState<string[]>(r.outputsUsedFor);
  const [vendor, setVendor] = useState<string | null>(r.vendorLocation);
  const [risk, setRisk] = useState<string | null>(r.specificRisk);
  const [prohibited, setProhibited] = useState<string | null>(r.noMarginChecks.prohibitedPractice);
  const [highRisk, setHighRisk] = useState<string | null>(r.noMarginChecks.highRiskWithRiskInUse);
  const [planes, setPlanes] = useState<Record<string, string>>(r.protectionPlanes);
  const [saved, setSaved] = useState(false);
  const areaId = useId();
  const relevant = {
    personalData: data.some((d) => PERSONAL.includes(d)),
    tradeSecret: data.some((d) => TRADE.includes(d)),
    patentability: data.some((d) => PATENT.includes(d)),
  };
  function send(complete: boolean) {
    setSaved(false);
    const pp = Object.fromEntries(Object.entries(planes).filter(([k]) => relevant[k as keyof typeof relevant]));
    m.mutate(
      { orgUnitId, ...(orgUnitId !== c.orgUnit.id || areaRationale ? { areaRationale } : {}), dataInvolved: data, outputsUsedFor: outputs, vendorLocation: vendor, specificRisk: risk, noMarginChecks: { prohibitedPractice: prohibited, highRiskWithRiskInUse: highRisk }, protectionPlanes: pp, complete, version: c.version },
      { onSuccess: () => setSaved(!complete) },
    );
  }
  const plane = (key: keyof typeof relevant, question: string, consequence: string) =>
    relevant[key] && (
      <Choice
        legend={question}
        name={`plane-${key}`}
        options={TRI}
        value={planes[key] ?? null}
        onChange={(v) => setPlanes({ ...planes, [key]: v })}
        help={planes[key] && planes[key] !== 'no' ? <p className="small sh-plane-note">{consequence}</p> : null}
      />
    );
  return (
    <StepCard id="risk" title={t('Valuta il rischio e le tutele')} explain={<p className="sh-tight">{t('Indica che cosa è successo davvero: quali dati sono finiti nello strumento, che cosa si è fatto con le risposte, dove ha sede il fornitore. Le domande sulle tutele compaiono solo se pertinenti. Chi valuta il rischio non deciderà l’esito: lo decide un’altra persona.')}</p>}>
      <div className="field">
        <label className="field__label" htmlFor={areaId}>{t('Ufficio (indicato da chi ha segnalato: conferma o correggi)')}</label>
        <select id={areaId} className="select" value={orgUnitId} onChange={(e) => setOrgUnitId(e.target.value)}>
          {c.options.orgUnits.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </div>
      {orgUnitId !== c.orgUnit.id && (
        <div className="field">
          <label className="field__label" htmlFor={`${areaId}-why`}>{t('Perché l’ufficio è diverso?')}</label>
          <textarea id={`${areaId}-why`} className="textarea" rows={2} value={areaRationale} onChange={(e) => setAreaRationale(e.target.value)} />
        </div>
      )}
      <MultiChoice legend={t('Quali dati sono stati inseriti?')} name="risk-data" options={DATA_OPTIONS.filter((d) => d.value !== 'dont_know')} value={data} onChange={setData} />
      <MultiChoice legend={t('Che cosa si è fatto con le risposte?')} name="risk-out" options={OUTPUT_OPTIONS.filter((d) => d.value !== 'dont_know')} value={outputs} onChange={setOutputs} />
      <Choice legend={t('Dove ha sede il fornitore dello strumento?')} name="risk-vendor" options={VENDOR} value={vendor} onChange={setVendor} />
      <Choice legend={t('Lo strumento è usato per una pratica vietata dall’AI Act?')} name="risk-prohibited" options={TRI} value={prohibited} onChange={setProhibited} help={prohibited === 'yes' ? <p className="small sh-plane-note">{t('In questo caso l’unico esito possibile sarà vietarlo.')}</p> : null} />
      <Choice legend={t('È un uso ad alto rischio con un rischio già in atto?')} name="risk-high" options={TRI} value={highRisk} onChange={setHighRisk} help={highRisk === 'yes' ? <p className="small sh-plane-note">{t('Gli esiti possibili saranno solo sospendere o vietare.')}</p> : null} />
      {plane('personalData', t('Sono stati inseriti dati di clienti o colleghi in modo che possano essere esposti?'), t('Valuteremo se è una violazione di dati: il DPO riceve un’attività entro 4 ore.'))}
      {plane('tradeSecret', t('Sono state esposte informazioni riservate o codice dell’azienda?'), t('La funzione proprietà industriale riceve un’attività entro 4 ore.'))}
      {plane('patentability', t('Sono stati esposti risultati di ricerca che potrebbero essere brevettati?'), t('La funzione proprietà industriale riceve un’attività entro 4 ore.'))}
      <Choice legend={t('Rischio specifico di questo uso')} name="risk-level" options={RISK} value={risk} onChange={setRisk} />
      <CondList conds={r.conditions} />
      {m.error && <ServerError error={m.error} />}
      {saved && <p className="small" role="status">{t('Bozza salvata. Chi salva entra tra chi ha valutato il rischio.')}</p>}
      <div className="sh-actions">
        <button type="button" className="btn btn--primary" disabled={m.isPending} onClick={() => send(true)}>{t('Conferma la valutazione')}</button>
        <button type="button" className="link-btn" disabled={m.isPending} onClick={() => send(false)}>{t('Salva la bozza')}</button>
      </div>
    </StepCard>
  );
}

/* ---------- Tutele: DPO e proprietà industriale ---------- */

function PlaneForm({ c, p, refetch }: { c: CaseDetail; p: PlaneView; refetch: () => void }) {
  const m = useAssessPlane(c.id);
  useRefetchOnStale(m.error, refetch);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const due = dueText(null, p.dueAt);
  return (
    <StepCard id={`plane-${p.key}`} title={p.key === 'personalData' ? t('Valuta se c’è una violazione di dati personali') : t('Valuta l’esposizione di segreti o brevetti')}>
      <p className="sh-tight">{p.sentence}{due ? ` ${t('Scadenza: {due}.', { due })}` : ''}</p>
      {p.reserveReason && <p className="small notice">{p.reserveReason}</p>}
      <Choice legend={t('Esito')} name={`plane-out-${p.key}`} options={p.outcomes} value={outcome} onChange={setOutcome} />
      {p.key === 'personalData' && <p className="small muted sh-tight">{t('I criteri per decidere se comunicare una violazione sono da verificare con un legale.')}</p>}
      <button type="button" className="btn btn--primary" disabled={!outcome} onClick={() => setOpen(true)}>{t('Registra la valutazione')}</button>
      {open && outcome && (
        <RationaleDialog
          title={t('Registra la valutazione')}
          confirmLabel={t('Registra')}
          pending={m.isPending}
          serverError={m.error ? <ServerError error={m.error} /> : null}
          onSubmit={(rationale) => m.mutate({ plane: p.key, outcome, rationale, version: c.version }, { onSuccess: () => setOpen(false) })}
          onClose={() => setOpen(false)}
        />
      )}
    </StepCard>
  );
}

/* ---------- Passo 3: contenimento ---------- */

function ContainmentForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useSaveContainment(c.id);
  useRefetchOnStale(m.error, refetch);
  const [measure, setMeasure] = useState<string | null>(c.containment.measure);
  const [note, setNote] = useState(c.containment.note ?? '');
  const [cond, setCond] = useState<string | null>(c.containment.blockCondition);
  const [blockRationale, setBlockRationale] = useState(c.containment.blockRationale ?? '');
  const [alt, setAlt] = useState(c.containment.alternative?.systemId ?? '');
  const noteId = useId();
  const options = MEASURE_OPTIONS.map((o) => (o.value === 'technical_tool_block' && c.containment.onlyUsageMeasures ? { ...o, disabled: true, note: t('non ammesso: la fonte non è utilizzabile') } : o));
  function send() {
    const block = measure === 'technical_tool_block';
    m.mutate({
      measure, note, complete: true, version: c.version,
      ...(block ? { blockCondition: cond, ...(cond === 'risk_not_tolerable' ? { blockRationale } : {}), ...(cond === 'alternative_available' ? { alternativeSystemId: alt } : {}) } : {}),
    });
  }
  return (
    <StepCard id="containment" title={t('Scegli come contenere il rischio')} explain={<p className="sh-tight">{t('La misura riguarda ciò che si è fatto (dati inseriti, testi mandati ai clienti), non il solo uso. Bloccare lo strumento sposta il fenomeno dove non si vede: è l’ultima scelta.')}</p>}>
      <Choice legend={t('Misura')} name="cont-measure" options={options} value={measure} onChange={setMeasure} />
      {measure === 'technical_tool_block' && (
        <div className="sh-block">
          <p className="small sh-tight">{tx('<b>Bloccare lo strumento è ammesso solo se il rischio non può aspettare la soluzione del bisogno, oppure se un’alternativa autorizzata è già disponibile. Altrimenti scegli una misura d’uso.</b> Il blocco lo decide poi il CAIO, non chi lo propone.', { b: (x) => <strong>{x}</strong> })}</p>
          <Choice
            legend={t('Perché bloccare?')}
            name="cont-cond"
            options={[{ value: 'risk_not_tolerable', label: t('Il rischio non può aspettare') }, { value: 'alternative_available', label: t('C’è già un’alternativa autorizzata') }]}
            value={cond}
            onChange={setCond}
          />
          {cond === 'risk_not_tolerable' && (
            <div className="field">
              <label className="field__label" htmlFor={`${noteId}-why`}>{t('Perché il rischio non può aspettare (almeno 50 caratteri)')}</label>
              <textarea id={`${noteId}-why`} className="textarea" rows={3} value={blockRationale} onChange={(e) => setBlockRationale(e.target.value)} />
            </div>
          )}
          {cond === 'alternative_available' && (
            <div className="field">
              <label className="field__label" htmlFor={`${noteId}-alt`}>{t('Strumento autorizzato da usare al posto di questo')}</label>
              <select id={`${noteId}-alt`} className="select" value={alt} onChange={(e) => setAlt(e.target.value)}>
                <option value="">{t('Scegli…')}</option>
                {c.options.catalog.map((x) => <option key={x.systemId} value={x.systemId}>{x.name}</option>)}
              </select>
            </div>
          )}
        </div>
      )}
      <div className="field">
        <label className="field__label" htmlFor={noteId}>{t('Che cosa si comunica all’ufficio')}</label>
        <textarea id={noteId} className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('es. Divieto di inserire dati dei clienti, comunicato all’area')} />
      </div>
      {m.error && <ServerError error={m.error} />}
      <button type="button" className="btn btn--primary" disabled={!measure || m.isPending} onClick={send}>{measure === 'technical_tool_block' ? t('Proponi il blocco') : t('Applica la misura')}</button>
    </StepCard>
  );
}

function BlockDecision({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useDecideBlock(c.id);
  useRefetchOnStale(m.error, refetch);
  const [pending, setPending] = useState<'approve' | 'reject' | null>(null);
  return (
    <StepCard id="block_decision" title={t('Bloccare {tool} per {unit}?', { tool: c.toolName, unit: c.orgUnit.name })}>
      <p className="sh-tight">
        {c.containment.blockCondition === 'alternative_available' ? t('Condizione indicata: c’è già un’alternativa autorizzata ({name}).', { name: c.containment.alternative?.name ?? '—' }) : t('Condizione indicata: il rischio non può aspettare — «{why}».', { why: c.containment.blockRationale ?? '' })}
      </p>
      <p className="small muted sh-tight">{t('Se non decidi, resta in vigore solo la misura d’uso e lo strumento resta raggiungibile.')}</p>
      <div className="sh-actions">
        {!c.permissions.blockCustodian && <button type="button" className="btn btn--primary" onClick={() => setPending('approve')}>{t('Blocca lo strumento')}</button>}
        <button type="button" className="btn" onClick={() => setPending('reject')}>{t('Non bloccare: scegliere un’altra misura')}</button>
      </div>
      {pending && (
        <RationaleDialog
          title={pending === 'approve' ? t('Blocca lo strumento') : t('Non bloccare')}
          confirmLabel={t('Registra la decisione')}
          pending={m.isPending}
          serverError={m.error ? <ServerError error={m.error} /> : null}
          onSubmit={(rationale) => m.mutate({ decision: pending, rationale, version: c.version }, { onSuccess: () => setPending(null) })}
          onClose={() => setPending(null)}
        />
      )}
    </StepCard>
  );
}

/* ---------- Passo 4: bisogno ---------- */

function NeedForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useSaveNeed(c.id);
  useRefetchOnStale(m.error, refetch);
  const [activity, setActivity] = useState(c.need.activity ?? '');
  const [frequency, setFrequency] = useState(c.need.frequency ?? '');
  const [benefit, setBenefit] = useState(c.need.expectedBenefit ?? '');
  const [hr, setHr] = useState(c.need.hrConsulted);
  const [saved, setSaved] = useState(false);
  const id = useId();
  const send = (complete: boolean) => m.mutate({ activity, frequency, expectedBenefit: benefit, hrConsulted: hr, complete, version: c.version }, { onSuccess: () => setSaved(!complete) });
  return (
    <StepCard id="need" title={t('Descrivi di che cosa c’è bisogno')} explain={<p className="sh-tight">{t('Serve a trovare un’alternativa, non a sanzionare. Descrivi il lavoro, non le persone: niente nomi. HR è consultata, ma il bisogno lo conosce chi guida l’ufficio.')}</p>}>
      {c.need.hint && <p className="small sh-tight">{t('Chi ha segnalato ha scritto: «{hint}».', { hint: c.need.hint })}</p>}
      <div className="field">
        <label className="field__label" htmlFor={`${id}-a`}>{t('Quale attività si vuole fare con lo strumento?')}</label>
        <textarea id={`${id}-a`} className="textarea" rows={2} value={activity} onChange={(e) => setActivity(e.target.value)} />
        <span className="field__hint">{t('Almeno 20 caratteri. Per esempio: bozze di risposta alle richieste dei clienti.')}</span>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={`${id}-f`}>{t('Quanto spesso?')}</label>
        <input id={`${id}-f`} className="input" value={frequency} onChange={(e) => setFrequency(e.target.value)} placeholder={t('es. ogni giorno, decine di volte')} />
      </div>
      <div className="field">
        <label className="field__label" htmlFor={`${id}-b`}>{t('Che cosa migliora?')}</label>
        <textarea id={`${id}-b`} className="textarea" rows={2} value={benefit} onChange={(e) => setBenefit(e.target.value)} />
      </div>
      <label className="sh-check"><input type="checkbox" checked={hr} onChange={(e) => setHr(e.target.checked)} /> <span>{t('Ho sentito HR')}</span></label>
      <CondList conds={c.need.conditions} />
      {m.error && <ServerError error={m.error} />}
      {saved && <p className="small" role="status">{t('Bozza salvata.')}</p>}
      <div className="sh-actions">
        <button type="button" className="btn btn--primary" disabled={m.isPending} onClick={() => send(true)}>{t('Invia l’analisi del bisogno')}</button>
        <button type="button" className="link-btn" disabled={m.isPending} onClick={() => send(false)}>{t('Salva la bozza')}</button>
      </div>
    </StepCard>
  );
}

/* ---------- Passo 5: esito ---------- */

function ResolutionForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useResolve(c.id);
  useRefetchOnStale(m.error, refetch);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [rules, setRules] = useState('');
  const [alt, setAlt] = useState('');
  const [trialEndsOn, setTrialEndsOn] = useState('');
  const [needCoveredHow, setNeedCoveredHow] = useState('');
  const [pending, setPending] = useState<'decide' | 'return_to_need' | null>(null);
  const id = useId();
  const custodian = c.permissions.decisionCustodian;
  const options = c.outcomes.map((o) => ({ value: o.value, label: o.label, disabled: !o.allowed, note: o.allowed ? o.help : o.reason ?? undefined }));
  function submit(rationale: string) {
    if (pending === 'return_to_need') {
      m.mutate({ action: 'return_to_need', rationale, version: c.version }, { onSuccess: () => setPending(null) });
      return;
    }
    const conditions = rules.split('\n').map((x) => x.trim()).filter(Boolean);
    m.mutate(
      {
        action: 'decide', outcome, rationale, version: c.version,
        ...(conditions.length ? { conditions } : {}),
        ...(outcome === 'authorised_alternative' ? { alternativeSystemId: alt } : {}),
        ...(outcome === 'trial' ? { trialEndsOn } : {}),
        ...(outcome === 'discontinued' ? { needCoveredHow } : {}),
      },
      { onSuccess: () => setPending(null) },
    );
  }
  return (
    <StepCard id="resolution" title={t('Decidi come coprire il bisogno di {unit}', { unit: c.orgUnit.name })} explain={<p className="sh-tight">{t('Gli esiti che non sono coerenti con il rischio e i dati coinvolti sono spenti, con il motivo. «Autorizzare» o «sperimentare» aprono un nuovo progetto nel Wizard; «indicare uno strumento già autorizzato» lo fa comparire per quest’ufficio in «Strumenti che puoi usare».')}</p>}>
      <dl className="sh-dl">
        <dt>{t('Bisogno')}</dt>
        <dd>{c.need.activity ?? '—'}{c.need.frequency ? ` (${c.need.frequency})` : ''}</dd>
        <dt>{t('Beneficio atteso')}</dt>
        <dd>{c.need.expectedBenefit ?? '—'}</dd>
        <dt>{t('Rischio')}</dt>
        <dd>{c.summary.risk}</dd>
      </dl>
      <CondList conds={c.resolutionConditions} />
      {custodian ? (
        <p className="notice">{c.nextStep.why}</p>
      ) : (
        <>
          <Choice legend={t('Esito')} name="res-outcome" options={options} value={outcome} onChange={setOutcome} />
          {(outcome === 'regularised_with_conditions' || outcome === 'trial' || outcome === 'regularised') && (
            <div className="field">
              <label className="field__label" htmlFor={`${id}-r`}>{outcome === 'regularised' ? t('Regole d’uso (facoltative) — una per riga') : t('Regole d’uso — una per riga')}</label>
              <textarea id={`${id}-r`} className="textarea" rows={3} value={rules} onChange={(e) => setRules(e.target.value)} />
            </div>
          )}
          {outcome === 'trial' && (
            <div className="field">
              <label className="field__label" htmlFor={`${id}-t`}>{t('Fino a quando (al massimo 6 mesi)')}</label>
              <input id={`${id}-t`} type="date" className="input" value={trialEndsOn} onChange={(e) => setTrialEndsOn(e.target.value)} />
            </div>
          )}
          {outcome === 'authorised_alternative' && (
            <div className="field">
              <label className="field__label" htmlFor={`${id}-alt`}>{t('Strumento autorizzato')}</label>
              <select id={`${id}-alt`} className="select" value={alt} onChange={(e) => setAlt(e.target.value)}>
                <option value="">{t('Scegli…')}</option>
                {c.options.catalog.map((x) => <option key={x.systemId} value={x.systemId}>{x.name}</option>)}
              </select>
            </div>
          )}
          {outcome === 'discontinued' && (
            <div className="field">
              <label className="field__label" htmlFor={`${id}-n`}>{t('Come si copre il bisogno senza lo strumento?')}</label>
              <textarea id={`${id}-n`} className="textarea" rows={2} value={needCoveredHow} onChange={(e) => setNeedCoveredHow(e.target.value)} />
            </div>
          )}
        </>
      )}
      {m.error && !pending && <ServerError error={m.error} />}
      <div className="sh-actions">
        {!custodian && <button type="button" className="btn btn--primary" disabled={!outcome} onClick={() => setPending('decide')}>{t('Registra la decisione')}</button>}
        <button type="button" className={custodian ? 'btn btn--primary' : 'link-btn'} onClick={() => setPending('return_to_need')}>{t('Rimanda all’analisi del bisogno')}</button>
      </div>
      {pending && (
        <RationaleDialog
          title={pending === 'decide' ? t('Decisione: {outcome}', { outcome: c.outcomes.find((o) => o.value === outcome)?.label ?? '' }) : t('Rimanda all’analisi del bisogno')}
          confirmLabel={pending === 'decide' ? t('Registra la decisione') : t('Rimanda')}
          pending={m.isPending}
          serverError={m.error ? <ServerError error={m.error} /> : null}
          onSubmit={submit}
          onClose={() => setPending(null)}
        />
      )}
    </StepCard>
  );
}

/* ---------- Passo 6: progetto; passo 8: chiusura ---------- */

function RegularisationForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useLinkSystem(c.id);
  useRefetchOnStale(m.error, refetch);
  const [systemId, setSystemId] = useState('');
  const id = useId();
  return (
    <StepCard id="regularisation" title={t('Avvia il progetto per {tool}', { tool: c.toolName })}>
      <p className="sh-tight">{c.resolution?.conditions.length ? t('Lo strumento è stato autorizzato con queste regole: {rules}.', { rules: c.resolution.conditions.join('; ') }) : t('Lo strumento è stato autorizzato.')} {t('Racconta il progetto al Wizard (strumento, finalità, dati coinvolti): decide lui se basta il percorso rapido. Poi collega qui l’impiego.')}</p>
      <Link className="btn btn--primary" to={c.regularisation?.wizardHref ?? '/wizard'}>{t('Nuovo progetto')}</Link>
      <div className="field">
        <label className="field__label" htmlFor={id}>{t('Impiego nato dal progetto')}</label>
        <select id={id} className="select" value={systemId} onChange={(e) => setSystemId(e.target.value)}>
          <option value="">{t('Scegli…')}</option>
          {c.options.systems.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>
      {m.error && <ServerError error={m.error} />}
      <button type="button" className="btn" disabled={!systemId || m.isPending} onClick={() => m.mutate({ systemId, version: c.version })}>{t('Collega l’impiego')}</button>
    </StepCard>
  );
}

function CloseForm({ c, refetch }: { c: CaseDetail; refetch: () => void }) {
  const m = useCloseCase(c.id);
  useRefetchOnStale(m.error, refetch);
  const [open, setOpen] = useState(false);
  return (
    <StepCard id="closure" title={t('Verifica e chiudi')}>
      <p className="sh-tight">{c.monitoring ? t('L’osservazione è finita ({n}).', { n: c.monitoring.recurrences ? tp('{count} ricaduta|{count} ricadute', c.monitoring.recurrences) : t('nessuna ricaduta') }) : t('L’osservazione è finita.')} {t('Chiudi se nello stesso ufficio lo strumento non è stato più segnalato.')}</p>
      <button type="button" className="btn btn--primary" onClick={() => setOpen(true)}>{t('Chiudi il caso')}</button>
      {open && (
        <RationaleDialog title={t('Chiudi il caso')} confirmLabel={t('Chiudi')} pending={m.isPending} serverError={m.error ? <ServerError error={m.error} /> : null} onSubmit={(rationale) => m.mutate({ rationale, version: c.version }, { onSuccess: () => setOpen(false) })} onClose={() => setOpen(false)} />
      )}
    </StepCard>
  );
}

/* ---------- Pagina ---------- */

const STATE_LABEL: Record<string, string> = { done: t('fatto'), current: t('adesso'), todo: t('da fare'), skipped: t('non serve') };

/** Scheda del caso (§8.3): prossimo passo, tre righe, passi con gate; il resto ripiegato. */
export function CasePage() {
  const { caseId } = useParams();
  const q = useShadowCase(caseId);
  const focusRef = useRef(false);
  if (q.isPending) return <div className="inc-page"><Loading label={t('Caricamento del caso…')} /></div>;
  if (q.isError) {
    const st = q.error instanceof ApiError ? q.error.status : 0;
    return (
      <div className="inc-page">
        <h1 className="page-title">{t('Uso non autorizzato')}</h1>
        {st === 404 || st === 403 ? (
          <div className="state">
            <div className="state__title">{st === 403 ? t('Il dettaglio dei casi non è per il tuo ruolo.') : t('Caso non trovato.')}</div>
            <div>{st === 403 ? tx('Il quadro d’insieme è in <link>Usi non autorizzati</link>.', { link: (x) => <Link to="/shadow-ai">{x}</Link> }) : tx('Forse non è tra quelli che puoi vedere. Torna a <link>Usi non autorizzati</link>.', { link: (x) => <Link to="/shadow-ai">{x}</Link> })}</div>
          </div>
        ) : (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        )}
      </div>
    );
  }
  const c = q.data;
  const refetch = () => void q.refetch();
  const p = c.permissions;
  const act = c.nextStep.primaryAction;
  const target = act ? (act.step === 'planes' ? `plane-${c.planes.find((x) => x.canAssess)?.key ?? 'personalData'}` : act.step ?? c.step) : null;
  const goTo = () => {
    const el = target ? document.getElementById(`passo-${target}`) : null;
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el?.focus();
    focusRef.current = true;
  };
  return (
    <div className="inc-page sh-page">
      <StatusHeader
        crumbs={<Link to="/shadow-ai">{t('Usi non autorizzati')}</Link>}
        badge={{ text: c.stepLabel, tone: 'calm' }}
        title={c.toolName}
        status={
          <>
            {c.nextStep.sentence}
            {c.nextStep.why && c.nextStep.primaryAction ? <> <strong>{t('Perché tocca a te:')}</strong> {c.nextStep.why.replace(/^Tocca a te perché /, '').replace(/^Your turn because /, '')}</> : null}
            {c.nextStep.primaryAction && dueText(c.nextStep.dueDate, c.nextStep.dueAt) ? ` ${t('Scadenza: {due}.', { due: dueText(c.nextStep.dueDate, c.nextStep.dueAt) })}` : ''}
          </>
        }
        actor={nextActor(c.nextStep.heading, !!c.nextStep.primaryAction, c.nextStep.meanwhile ?? (c.nextStep.primaryAction ? null : t('non devi fare niente: ti avvisiamo se serve.')))}
        action={act ? <button type="button" className="btn btn--primary btn--cta" onClick={goTo}>{act.label}</button> : undefined}
      >
        <p className="small muted" style={{ margin: 0 }}>{c.orgUnit.name}{c.orgUnit.confirmed ? '' : ` ${t('(ufficio indicato da chi ha segnalato)')}`}</p>
      </StatusHeader>
      <NoNamesNotice />

      <section className="card sh-summary" aria-label={t('In breve')}>
        <p className="sh-tight"><strong>{t('Che cosa è successo.')}</strong> {c.summary.what}</p>
        <p className="sh-tight"><strong>{t('Rischio e misure.')}</strong> {c.summary.risk}</p>
        <p className="sh-tight"><strong>{t('Bisogno.')}</strong> {c.summary.need}</p>
        {c.resolution && (
          <p className="sh-tight">
            <strong>{t('Decisione.')}</strong> {c.resolution.outcomeLabel}{c.resolution.alternative ? `: ${c.resolution.alternative.name}` : ''}{c.resolution.trialEndsOn ? ` ${t('fino al {date}', { date: mediumDate(c.resolution.trialEndsOn) })}` : ''} ({c.resolution.decidedByName}{c.resolution.decidedOn ? `, ${mediumDate(c.resolution.decidedOn)}` : ''}).
            {c.resolution.reserveReason && <span className="small muted"> {c.resolution.reserveReason}</span>}
          </p>
        )}
      </section>

      <ol className="sh-steps" aria-label={t('Passi del caso')}>
        {c.steps.map((s) => (
          <li key={s.key} className={`sh-steps__item is-${s.state}`}>
            <span className="sh-steps__label">{s.label}</span>
            <span className="sh-steps__state">{STATE_LABEL[s.state] ?? s.state}</span>
          </li>
        ))}
      </ol>

      {p.canSignSource && <SourceForm c={c} refetch={refetch} />}
      {p.canAssessRisk && <RiskForm key={c.id} c={c} refetch={refetch} />}
      {c.planes.filter((x) => p.canAssessPlane.includes(x.key)).map((x) => <PlaneForm key={x.key} c={c} p={x} refetch={refetch} />)}
      {p.canContain && <ContainmentForm c={c} refetch={refetch} />}
      {(p.canDecideBlock || p.blockCustodian) && <BlockDecision c={c} refetch={refetch} />}
      {p.canDescribeNeed && <NeedForm c={c} refetch={refetch} />}
      {(p.canDecide || p.decisionCustodian) && <ResolutionForm c={c} refetch={refetch} />}
      {p.canLinkSystem && <RegularisationForm c={c} refetch={refetch} />}
      {p.canClose && <CloseForm c={c} refetch={refetch} />}

      <details className="collapsible">
        <summary>{t('Tutele')} <span className="inc-details__hint">{t('dati personali, segreti, brevetti')}</span></summary>
        <ul className="plain-list">
          {c.planes.map((x) => (
            <li key={x.key}><strong>{x.label}:</strong> {x.sentence}{x.reserveReason ? <span className="small muted"> {x.reserveReason}</span> : null}</li>
          ))}
        </ul>
      </details>
      {c.sourceCheck && !p.canSignSource && (
        <details className="collapsible">
          <summary>{t('Verifica della fonte')} <span className="inc-details__hint">{c.sourceCheck.collection.active ? t('scheda attiva') : t('scheda non attiva')}</span></summary>
          <p className="small">{c.sourceCheck.collection.active ? t('Scheda di rilevazione attiva.') : c.sourceCheck.missing.join(' ')}</p>
        </details>
      )}
      <details className="collapsible">
        <summary>{t('Segnalazioni collegate')} <span className="inc-details__hint">{t('senza autore')}</span></summary>
        <ul className="plain-list small">
          {c.reports.map((r, i) => (
            <li key={i}>{r.channelLabel}{r.receivedOn ? `, ${mediumDate(r.receivedOn)}` : ''}{r.usersLabel ? ` · ${r.usersLabel}` : ''}{r.needHint ? ` · «${r.needHint}»` : ''}</li>
          ))}
        </ul>
      </details>
      <details className="collapsible">
        <summary>{t('Storia del caso')} <span className="inc-details__hint">{tp('{count} voce, solo il giorno|{count} voci, solo il giorno', c.history.length)}</span></summary>
        <ul className="plain-list small">
          {c.history.map((h, i) => (
            <li key={i}>{mediumDate(h.occurredOn)} · {h.actorName}: {historyText(h)}{h.rationale ? ` — «${h.rationale}»` : ''}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
