import { useId, useState, type FormEvent } from 'react';
import { assignmentErrorText, errorField } from '../../api/client';
import {
  useAddAssignment, useCompleteStep, useEndAssignment, useSaveAssessment, useSaveDesign, useUpdatePoint,
  type Assignment, type ConditionResult, type DesignInput, type PointDetail, type Tiers,
} from '../../api/oversight';
import { mediumDate } from '../../lib/format';
import { checkDraft, draftToInput, IdentifyFields, type IdentifyDraft } from './PointDialogs';
import { Choice } from './OversightShared';
import { CONDITION_QUESTIONS, CONDITION_TITLE, MODEL_CARDS, oversightError, ROLE_OPTIONS, romeToday, TIER_TEXT } from './oversightText';
import { locale, t } from '../../i18n';

/** Il giorno degli incarichi è quello del server (Europe/Rome): un incarico «da oggi» conta subito. */
const today = () => romeToday();
const CATEGORY_OPTIONS = [
  { value: 'A', label: t('A – critica per legge') },
  { value: 'B', label: t('B – critica per criteri interni') },
  { value: 'C', label: t('C – non critica') },
  { value: 'D', label: t('D – da approfondire (trattata come A)') },
] as const;
const strict = (c: string | null | undefined) => c === 'A' || c === 'D';

/** Esito di «salva e vai avanti»: se il passo non si chiude, si dice perché, con le parole del gate. */
function StepError({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="notice notice--warn" role="alert">{oversightError(error)}</div>;
}

/* ---------- Passo 1: quale decisione ---------- */

export function IdentifyStep({ p, taskId }: { p: PointDetail; taskId: string | null }) {
  const update = useUpdatePoint(p.id);
  const complete = useCompleteStep();
  const rationaleId = useId();
  const proposal = p.categoryProposal;
  const [d, setD] = useState<IdentifyDraft>({
    name: p.name, whereFormed: p.whereFormed, affects: p.affects, effectType: p.effectType, reversibility: p.reversibility,
    volumePerMonth: p.volumePerMonth === null ? '' : String(p.volumePerMonth), automatedWithoutReview: p.automatedWithoutReview, subjectMatter: p.subjectMatter ?? 'other',
  });
  const [category, setCategory] = useState<string | null>(p.category ?? proposal?.category ?? null);
  const [rationale, setRationale] = useState(p.categoryRationale ?? (proposal && !p.category ? proposal.explanation : ''));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (x: Partial<IdentifyDraft>) => setD((o) => ({ ...o, ...x }));
  const lessStrict = !!proposal && strict(proposal.category) && !!category && !strict(category);
  const busy = update.isPending || complete.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs = checkDraft(d);
    if (!category) errs.category = t('Scegli la categoria.');
    else if (category === 'C' && d.effectType === 'legal_or_similar') errs.category = t('Una decisione con effetti giuridici o simili non può essere «non critica».');
    if (rationale.trim().length < 10) errs.rationale = t('Spiega in una frase perché questa categoria.');
    else if (lessStrict && rationale.trim().length < 200) errs.rationale = t('Scegli una categoria meno prudente della proposta ({category}): serve una motivazione di almeno 200 caratteri (ora {n}).', { category: proposal?.category ?? '', n: rationale.trim().length });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    update.mutate({ ...draftToInput(d), category: category!, categoryRationale: rationale.trim() }, {
      onSuccess: () => { if (taskId) complete.mutate({ taskId }); },
    });
  }

  return (
    <form onSubmit={submit} noValidate className="report-form ovs-step">
      <IdentifyFields d={d} set={set} errors={errors} />
      {proposal && (
        <div className="ovs-proposal" role="note">
          <div className="ovs-proposal__label">{t('La piattaforma propone')}</div>
          <p style={{ margin: 0 }}><strong>{proposal.categoryLabel ?? proposal.category}</strong>. {proposal.explanation}</p>
          <p className="small muted" style={{ margin: '4px 0 0' }}>{t('La proposta si aggiorna quando salvi la descrizione. Decidi tu: scegliere una categoria meno prudente richiede una motivazione più lunga.')}</p>
        </div>
      )}
      <p className="small muted" style={{ margin: 0 }}>{t('La categoria dice quanto è delicata la decisione: A e D sono le più delicate (ogni caso va esaminato da una persona prima che abbia effetto), C la meno delicata.')}</p>
      <Choice
        legend={t('Categoria')}
        name="category"
        options={CATEGORY_OPTIONS.map((o) => ({ ...o, disabled: o.value === 'C' && d.effectType === 'legal_or_similar', note: o.value === 'C' && d.effectType === 'legal_or_similar' ? t('non ammessa con effetti giuridici') : undefined }))}
        value={category}
        onChange={setCategory}
        error={errors.category}
      />
      <div className="field">
        <label htmlFor={rationaleId} className="field__label">{t('Perché questa categoria')}</label>
        {lessStrict && <span className="field__help small">{t('Meno prudente della proposta: almeno 200 caratteri ({n} ora).', { n: rationale.trim().length })}</span>}
        <textarea id={rationaleId} className="input" rows={3} value={rationale} onChange={(e) => setRationale(e.target.value)} aria-invalid={errors.rationale ? 'true' : 'false'} />
        {errors.rationale && <span className="field__error" role="alert">{errors.rationale}</span>}
      </div>
      <StepError error={update.error ?? complete.error} />
      <div className="ovs-step__actions">
        {/* sorv-0.2.1: senza l'attività del passo chi guarda può solo correggere; chi chiude il passo lo dice già il prossimo passo */}
        <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Salvataggio…') : taskId ? t('Conferma e vai avanti') : t('Salva la correzione')}</button>
      </div>
    </form>
  );
}

/* ---------- Chi esamina (assegnazioni) ---------- */

export function AssignmentsBox({ p, canAssign }: { p: PointDetail; canAssign: boolean }) {
  const add = useAddAssignment(p.id);
  const end = useEndAssignment();
  const ids = { who: useId(), role: useId(), tier: useId(), auth: useId() };
  const [adding, setAdding] = useState(false);
  const [who, setWho] = useState('');
  const [role, setRole] = useState('primary_reviewer');
  const [tier, setTier] = useState('all');
  const [authority, setAuthority] = useState(t('Conferma, modifica o annulla l’esito prima che abbia effetto'));
  const [training, setTraining] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  // sorv-0.2.0 (S.12 punto 5): un incarico che inizia più avanti non conta ancora, ma si mostra come «dal …»
  // sorv-0.2.1 (T-175): un incarico chiuso (fine ≤ oggi) non si riapre né si allunga: si mostra soltanto
  const closed = (a: Assignment) => !!a.validUntil && a.validUntil <= today();
  const active = p.assignments.filter((a) => !closed(a) && (a.active || a.userActive === false || (!!a.validFrom && a.validFrom > today() && (!a.validUntil || a.validUntil > a.validFrom))));
  const ended = p.assignments.filter((a) => closed(a) && (!a.validFrom || a.validUntil! > a.validFrom));
  const tiers = p.controlModel === 'mixed' ? ['all', 'threshold', 'sample', 'uncertainty'] : p.controlModel === 'sampling' ? ['sample', 'all'] : ['all'];
  const whoErr = errorField(add.error) === 'userId' || !errorField(add.error) ? assignmentErrorText(add.error) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!who) return setErr(t('Scegli la persona.'));
    if (authority.trim().length < 3) return setErr(t('Scrivi che cosa può fare questa persona.'));
    setErr(null);
    add.mutate({ userId: who, oversightRole: role, tier: tiers.includes(tier) ? tier : tiers[0], authority: authority.trim(), validFrom: today(), qualificationRequired: training }, {
      onSuccess: () => { setAdding(false); setWho(''); },
    });
  }

  return (
    <div className="ovs-assign">
      {active.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>{t('Nessuno assegnato: serve almeno una persona che esamina.')}</p>
      ) : (
        <ul className="ovs-people">
          {active.map((a: Assignment) => (
            <li key={a.id}>
              <span>
                <strong>{a.userName ?? t('Persona')}</strong> · {a.oversightRoleLabel ?? a.oversightRole}
                {p.controlModel === 'mixed' || a.tier !== 'all' ? ` · ${TIER_TEXT[a.tier] ?? a.tier}` : ''}
                <span className="small muted"> · {a.authority}{a.qualificationRequired ? t(' · formazione richiesta') : ''}{a.validFrom ? ` · ${t('dal {date}', { date: mediumDate(a.validFrom) })}` : ''}{a.validUntil ? ` · ${t('fino al {date} escluso', { date: mediumDate(a.validUntil) })}` : ''}{!a.active ? (a.userActive === false ? '' : t(' · non ancora in vigore')) : ''}</span>
                {a.userActive === false && <span className="aud-warn-text small"> {t('· persona disattivata: il suo incarico non conta')}</span>}
              </span>
              {canAssign && (
                <button type="button" className="btn btn--sm" disabled={end.isPending} onClick={() => end.mutate({ id: a.id, validUntil: a.validFrom && a.validFrom > today() ? a.validFrom : today() })} aria-label={t('Togli l’incarico a {name}', { name: a.userName ?? t('questa persona') })}>
                  {t('Togli l’incarico')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {end.isError && <p className="field__error" role="alert">{oversightError(end.error)}</p>}
      {ended.length > 0 && (
        <details className="collapsible">
          <summary>{t('Incarichi chiusi')} <span className="inc-details__hint">{ended.length}</span></summary>
          <ul className="plain-list small">
            {ended.map((a) => (
              <li key={a.id}>
                {a.userName ?? t('Persona')} · {a.oversightRoleLabel ?? a.oversightRole}
                <span className="muted">{a.validFrom ? ` · ${t('dal {date}', { date: mediumDate(a.validFrom) })}` : ''} · {t('chiuso dal {date}', { date: mediumDate(a.validUntil) })}</span>
              </li>
            ))}
          </ul>
          <p className="small muted ovs-tight">
            {t('Un incarico chiuso non si riapre e non si allunga.')}{canAssign ? t(' Per incaricare di nuovo una persona usa «Assegna una persona»: nasce un incarico nuovo.') : ''}
          </p>
        </details>
      )}
      {canAssign && !adding && (
        <button type="button" className="btn btn--sm" onClick={() => setAdding(true)}>{t('Assegna una persona')}</button>
      )}
      {canAssign && adding && (
        <form onSubmit={submit} noValidate className="ovs-assign__form" aria-label={t('Assegna una persona')}>
          <div className="ovs-grid2">
            <div className="field">
              <label htmlFor={ids.who} className="field__label">{t('Persona')}</label>
              <select id={ids.who} className="input" value={who} onChange={(e) => { setWho(e.target.value); add.reset(); }} aria-invalid={whoErr ? 'true' : 'false'}>
                <option value="">{t('Scegli…')}</option>
                {p.candidates.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              {/* sorv-0.3.1 (T-192): chi verifica non riceve incarichi — accanto al campo, con che cosa fare */}
              {whoErr && <span className="field__error" role="alert">{whoErr}</span>}
            </div>
            <div className="field">
              <label htmlFor={ids.role} className="field__label">{t('Che cosa fa')}</label>
              <select id={ids.role} className="input" value={role} onChange={(e) => setRole(e.target.value)}>
                {ROLE_OPTIONS.filter((r) => r.value !== 'second_reviewer' || p.doubleValidation).map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>
            {tiers.length > 1 && (
              <div className="field">
                <label htmlFor={ids.tier} className="field__label">{t('Su quali casi')}</label>
                <select id={ids.tier} className="input" value={tier} onChange={(e) => setTier(e.target.value)}>
                  {tiers.map((x) => (
                    <option key={x} value={x}>{TIER_TEXT[x]}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="field">
            <label htmlFor={ids.auth} className="field__label">{t('Che cosa può fare sull’esito')}</label>
            <input id={ids.auth} className="input" value={authority} onChange={(e) => setAuthority(e.target.value)} />
          </div>
          <label className="check">
            <input type="checkbox" checked={training} onChange={(e) => setTraining(e.target.checked)} /> {t('Serve una formazione specifica per questo incarico')}
          </label>
          {(err || (add.isError && !whoErr)) && <p className="field__error" role="alert">{err ?? oversightError(add.error)}</p>}
          <div className="ovs-step__actions">
            <button type="submit" className="btn btn--sm btn--primary" disabled={add.isPending}>{add.isPending ? t('Salvataggio…') : t('Assegna')}</button>
            <button type="button" className="btn btn--sm" onClick={() => setAdding(false)}>{t('Annulla')}</button>
          </div>
        </form>
      )}
    </div>
  );
}

/* ---------- Passo 2: come si controlla ---------- */

const pct = (x: number | null) => (x === null ? '' : Number((x * 100).toFixed(2)).toLocaleString(locale(), { maximumFractionDigits: 2, useGrouping: false }));

export function DesignStep({ p, taskId }: { p: PointDetail; taskId: string | null }) {
  const save = useSaveDesign(p.id);
  const complete = useCompleteStep();
  const ids = { holder: useId(), min: useId(), minSrc: useId(), err: useId(), errSrc: useId(), thr: useId(), freq: useId(), size: useId(), unc: useId() };
  const [model, setModel] = useState<string | null>(p.controlModel ?? (p.allowedModels.length === 1 ? p.allowedModels[0] : p.recommendedModel));
  const [doubleValidation, setDouble] = useState<boolean>(p.doubleValidation);
  const [holder, setHolder] = useState(p.suspensionHolderId ?? '');
  // sorv-0.3.1 (T-192): titolare della sospensione non assegnabile → accanto al campo
  const holderErr = errorField(save.error) === 'suspensionHolderId' ? assignmentErrorText(save.error) : null;
  const [disable, setDisable] = useState<string | null>(p.technicalDisableAvailable);
  const [minSec, setMinSec] = useState(p.minReviewSeconds === null ? '' : String(p.minReviewSeconds));
  const [minSrc, setMinSrc] = useState(p.minReviewSource ?? '');
  const [errRate, setErrRate] = useState(pct(p.knownErrorRate));
  const [errSrc, setErrSrc] = useState(p.knownErrorSource ?? '');
  const tv: Tiers = p.tiers ?? {};
  const [thr, setThr] = useState(tv.threshold?.rule ?? '');
  const [freq, setFreq] = useState(tv.sample?.frequency ?? '');
  const [size, setSize] = useState(tv.sample?.size ? String(tv.sample.size) : '');
  const [uncAvail, setUncAvail] = useState<string | null>(tv.uncertainty?.available === true ? 'yes' : tv.uncertainty?.available === false ? 'no' : null);
  const [uncText, setUncText] = useState(tv.uncertainty?.rule ?? tv.uncertainty?.note ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const busy = save.isPending || complete.isPending;

  function submit(e: FormEvent, andContinue: boolean) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!model) errs.model = t('Scegli come una persona controlla.');
    if (minSec.trim() && !/^\d+$/.test(minSec.trim())) errs.min = t('Scrivi i secondi come numero intero.');
    const rate = errRate.trim() ? Number(errRate.trim().replace(',', '.')) : null;
    if (rate !== null && (Number.isNaN(rate) || rate < 0 || rate > 100)) errs.err = t('Scrivi una percentuale tra 0 e 100.');
    if (size.trim() && !/^\d+$/.test(size.trim())) errs.size = t('Scrivi un numero intero.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const body: DesignInput = {
      controlModel: model!, doubleValidation, suspensionHolderId: holder || null, technicalDisableAvailable: disable,
      minReviewSeconds: minSec.trim() ? { ordinary: Number(minSec.trim()) } : null, minReviewSource: minSrc.trim() || null,
      knownErrorRate: rate === null ? null : Number((rate / 100).toFixed(4)), knownErrorSource: errSrc.trim() || null,
      tiers: model === 'mixed' ? {
        threshold: { rule: thr.trim() }, sample: { frequency: freq.trim(), size: size.trim() ? Number(size.trim()) : 0 },
        uncertainty: uncAvail === 'yes' ? { available: true, rule: uncText.trim() } : uncAvail === 'no' ? { available: false, note: uncText.trim() } : {},
      } : null,
    };
    save.mutate(body, { onSuccess: () => { if (andContinue && taskId) complete.mutate({ taskId }); } });
  }

  return (
    <div className="ovs-step">
      <h3 className="ovs-sub">{t('Chi esamina')}</h3>
      <AssignmentsBox p={p} canAssign={p.permissions.canAssign} />

      <form onSubmit={(e) => submit(e, true)} noValidate className="report-form">
        <fieldset className="field choice">
          <legend className="field__label">{t('Come si controlla')}</legend>
          {strict(p.category) && <p className="small" style={{ margin: '0 0 6px' }}>{t('Categoria {category}: ogni caso va esaminato da una persona prima che abbia effetto. Le altre forme non sono ammesse.', { category: p.category ?? '' })}</p>}
          <div className="ovs-cards">
            {MODEL_CARDS.map((m) => {
              const allowed = p.allowedModels.includes(m.value);
              return (
                <label key={m.value} className={`ovs-card${model === m.value ? ' is-on' : ''}${allowed ? '' : ' is-disabled'}`}>
                  <input type="radio" name="controlModel" value={m.value} checked={model === m.value} disabled={!allowed} onChange={() => setModel(m.value)} />
                  <span className="ovs-card__title">{m.title}{p.recommendedModel === m.value && allowed ? <span className="badge badge--brand">{t('consigliato')}</span> : null}</span>
                  <span className="ovs-card__text">{m.text}</span>
                  {!allowed && <span className="small muted">{t('Non ammesso per la categoria {category}.', { category: p.category ?? '' })}</span>}
                </label>
              );
            })}
          </div>
          {errors.model && <span className="field__error" role="alert">{errors.model}</span>}
        </fieldset>

        {model === 'mixed' && (
          <fieldset className="field ovs-tiers">
            <legend className="field__label">{t('Le tre fasce del controllo misto')}</legend>
            <div className="field">
              <label htmlFor={ids.thr} className="field__label">{t('Sempre esaminati: quali casi (la soglia)')}</label>
              <input id={ids.thr} className="input" value={thr} onChange={(e) => setThr(e.target.value)} placeholder={t('Es. punteggio sotto 40 su 100')} />
            </div>
            <div className="ovs-grid2">
              <div className="field">
                <label htmlFor={ids.freq} className="field__label">{t('Campione: ogni quanto')}</label>
                <input id={ids.freq} className="input" value={freq} onChange={(e) => setFreq(e.target.value)} placeholder={t('Es. ogni settimana')} />
              </div>
              <div className="field">
                <label htmlFor={ids.size} className="field__label">{t('Campione: quanti casi')}</label>
                <input id={ids.size} className="input ovs-narrow" inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value)} aria-invalid={errors.size ? 'true' : 'false'} />
                {errors.size && <span className="field__error" role="alert">{errors.size}</span>}
              </div>
            </div>
            <Choice legend={t('Il sistema segnala i casi incerti?')} name="uncAvail" options={[{ value: 'yes', label: t('Sì') }, { value: 'no', label: t('No') }]} value={uncAvail} onChange={setUncAvail} />
            {uncAvail && (
              <div className="field">
                <label htmlFor={ids.unc} className="field__label">{uncAvail === 'yes' ? t('Quali casi sono incerti') : t('Annota perché manca e come si rimedia')}</label>
                <input id={ids.unc} className="input" value={uncText} onChange={(e) => setUncText(e.target.value)} />
              </div>
            )}
          </fieldset>
        )}

        <Choice
          legend={t('Serve una seconda persona su ogni caso (doppia validazione)?')}
          name="doubleValidation"
          options={[{ value: 'no', label: t('No') }, { value: 'yes', label: t('Sì, due persone diverse') }]}
          value={doubleValidation ? 'yes' : 'no'}
          onChange={(v) => setDouble(v === 'yes')}
        />

        <div className="field">
          <label htmlFor={ids.holder} className="field__label">{t('Chi può sospendere l’uso del sistema per questa decisione')}</label>
          <select id={ids.holder} className="input" value={holder} onChange={(e) => { setHolder(e.target.value); if (holderErr) save.reset(); }} aria-invalid={holderErr ? 'true' : 'false'}>
            <option value="">{t('Scegli…')}</option>
            {p.candidates.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          {holderErr && <span className="field__error" role="alert">{holderErr}</span>}
        </div>
        <Choice
          legend={t('Il sistema si può spegnere tecnicamente per questa decisione?')}
          name="technicalDisable"
          options={[{ value: 'yes', label: t('Sì') }, { value: 'no', label: t('No') }, { value: 'unknown', label: t('Non si sa') }]}
          value={disable}
          onChange={setDisable}
        />

        <div className="ovs-grid2">
          <div className="field">
            <label htmlFor={ids.min} className="field__label">{t('Tempo minimo per un esame reale, in secondi')}</label>
            <input id={ids.min} className="input ovs-narrow" inputMode="numeric" value={minSec} onChange={(e) => setMinSec(e.target.value)} aria-invalid={errors.min ? 'true' : 'false'} />
            {errors.min && <span className="field__error" role="alert">{errors.min}</span>}
          </div>
          <div className="field">
            <label htmlFor={ids.minSrc} className="field__label">{t('Come l’avete stimato')}</label>
            <input id={ids.minSrc} className="input" value={minSrc} onChange={(e) => setMinSrc(e.target.value)} placeholder={t('Es. prova su 30 casi con due revisori')} />
          </div>
          <div className="field">
            <label htmlFor={ids.err} className="field__label">{t('Errori noti del sistema, in %')}</label>
            <input id={ids.err} className="input ovs-narrow" inputMode="decimal" value={errRate} onChange={(e) => setErrRate(e.target.value)} aria-invalid={errors.err ? 'true' : 'false'} />
            {errors.err && <span className="field__error" role="alert">{errors.err}</span>}
          </div>
          <div className="field">
            <label htmlFor={ids.errSrc} className="field__label">{t('Da dove viene il dato')}</label>
            <input id={ids.errSrc} className="input" value={errSrc} onChange={(e) => setErrSrc(e.target.value)} placeholder={t('Es. scheda tecnica del fornitore, versione 3')} />
          </div>
        </div>
        <p className="small muted ovs-tight">{t('Tempo minimo ed errori noti servono a leggere i dati di ogni mese: senza, l’approvazione resta possibile ma con un’eccezione motivata.')}</p>

        <StepError error={holderErr ? complete.error : save.error ?? complete.error} />
        <div className="ovs-step__actions">
          {taskId ? (
            <>
              <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Salvataggio…') : t('Salva e manda alla verifica')}</button>
              <button type="button" className="btn" disabled={busy} onClick={(e) => submit(e as unknown as FormEvent, false)}>{t('Salva soltanto')}</button>
            </>
          ) : (
            <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Salvataggio…') : t('Salva la correzione')}</button>
          )}
        </div>
      </form>
    </div>
  );
}

/* ---------- Passo 3: le quattro condizioni ---------- */

type CondState = { result: ConditionResult | null; note: string };
const FIELD: Record<string, 'competence' | 'authority' | 'timeAndLoad' | 'traceability'> = { competence: 'competence', authority: 'authority', time_and_load: 'timeAndLoad', traceability: 'traceability' };

export function ConditionsStep({ p, taskId }: { p: PointDetail; taskId: string | null }) {
  const save = useSaveAssessment(p.id);
  const complete = useCompleteStep();
  const shiftId = useId();
  const targetId = useId();
  const prev = p.assessment;
  const questions: [string, string][] = prev?.conditions.length ? prev.conditions.map((c) => [c.key, c.question]) : CONDITION_QUESTIONS;
  const [state, setState] = useState<Record<string, CondState>>(() =>
    Object.fromEntries(questions.map(([k]) => {
      const c = prev?.conditions.find((x) => x.key === k);
      return [k, { result: c?.result ?? null, note: c?.note ?? '' }];
    })),
  );
  const tl = prev?.conditions.find((c) => c.key === 'time_and_load');
  const [shift, setShift] = useState(tl?.shiftMinutes ? String(tl.shiftMinutes) : '');
  const [target, setTarget] = useState(tl?.targetPerShift ? String(tl.targetPerShift) : '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const busy = save.isPending || complete.isPending;
  const capacity = shift && p.minReviewSeconds && /^\d+$/.test(shift) ? Math.floor((Number(shift) * 60) / p.minReviewSeconds) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    for (const [k] of questions) {
      const c = state[k];
      if (!c.result) errs[k] = t('Scegli Sì, In parte o No.');
      else if (c.note.trim().length < (c.result === 'not_satisfied' ? 10 : 50)) errs[k] = t('Scrivi il riscontro: almeno {min} caratteri (ora {n}).', { min: c.result === 'not_satisfied' ? 10 : 50, n: c.note.trim().length });
    }
    if (shift.trim() && !/^\d+$/.test(shift.trim())) errs.shift = t('Minuti, numero intero.');
    if (target.trim() && !/^\d+$/.test(target.trim())) errs.target = t('Numero intero.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const c = (k: string) => ({ result: state[k].result!, note: state[k].note.trim() });
    save.mutate({
      competence: c('competence'), authority: c('authority'), traceability: c('traceability'),
      timeAndLoad: { ...c('time_and_load'), shiftMinutes: shift.trim() ? Number(shift) : undefined, targetPerShift: target.trim() ? Number(target) : undefined },
    }, { onSuccess: () => { if (taskId) complete.mutate({ taskId }); } });
  }

  return (
    <form onSubmit={submit} noValidate className="report-form ovs-step">
      <p className="small muted ovs-tight">{t('Per ogni domanda un esito e un riscontro: che cosa hai visto, con quale documento. Un «In parte» diventa un’azione con scadenza; un «No» blocca l’approvazione.')}</p>
      {questions.map(([k, q]) => (
        <div key={k} className="ovs-cond">
          <Choice
            legend={`${CONDITION_TITLE[k] ?? k}: ${q}`}
            name={`cond-${k}`}
            options={[{ value: 'satisfied', label: t('Sì') }, { value: 'partial', label: t('In parte') }, { value: 'not_satisfied', label: t('No') }] as const}
            value={state[k].result}
            onChange={(v) => setState((s) => ({ ...s, [k]: { ...s[k], result: v } }))}
          />
          <label className="sr-only" htmlFor={`note-${FIELD[k]}`}>{t('Riscontro: {title}', { title: CONDITION_TITLE[k] ?? k })}</label>
          <textarea id={`note-${FIELD[k]}`} className="input" rows={2} placeholder={t('Riscontro')} value={state[k].note} onChange={(e) => setState((s) => ({ ...s, [k]: { ...s[k], note: e.target.value } }))} aria-invalid={errors[k] ? 'true' : 'false'} />
          {errors[k] && <span className="field__error" role="alert">{errors[k]}</span>}
          {k === 'time_and_load' && (
            <div className="ovs-grid2">
              <div className="field">
                <label htmlFor={shiftId} className="field__label">{t('Durata del turno, in minuti')}</label>
                <input id={shiftId} className="input ovs-narrow" inputMode="numeric" value={shift} onChange={(e) => setShift(e.target.value)} />
                {errors.shift && <span className="field__error" role="alert">{errors.shift}</span>}
              </div>
              <div className="field">
                <label htmlFor={targetId} className="field__label">{t('Casi per turno chiesti a chi esamina')}</label>
                <input id={targetId} className="input ovs-narrow" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} />
                {errors.target && <span className="field__error" role="alert">{errors.target}</span>}
              </div>
              {capacity !== null && (
                <p className={`small ovs-capacity${target && Number(target) > capacity ? ' is-warn' : ''}`} role="status">
                  {t('Con un minimo di {n} secondi, in un turno si esaminano davvero al massimo {capacity} casi.', { n: p.minReviewSeconds, capacity })}
                  {target && Number(target) > capacity ? ` ${t('L’obiettivo di {target} non è compatibile con un esame reale.', { target })}` : ''}
                </p>
              )}
            </div>
          )}
        </div>
      ))}
      <StepError error={save.error ?? complete.error} />
      <div className="ovs-step__actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Salvataggio…') : taskId ? t('Salva e manda all’approvazione') : t('Salva la valutazione')}</button>
      </div>
    </form>
  );
}
