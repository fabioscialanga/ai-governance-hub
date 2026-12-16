import { useId, useState, type ReactNode } from 'react';
import { Announce } from '../../components/Announce';
import { Link, useParams, useSearchParams } from 'react-router';
import { useCompleteTask } from '../../api/hooks';
import { useContract, useRenewal, useRenewalOpinion, useSaveRenewal, useVendor, useVendorInvalidate, type RenewalDossier } from '../../api/vendors';
import { Stepper } from '../../components/Stepper';
import { type NextTone } from '../../components/NextStepBox';
import { NextStepHeader } from '../../components/NextStepHeader';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { ErrorState, Loading } from '../../components/States';
import { longDate } from '../../lib/format';
import { EXIT_FACTORS, OPINION_OPTIONS, periodText, valueText, vendorError } from './vendorText';
import { formatNumber, t } from '../../i18n';
import { tx } from '../../i18n/rich';

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ven-box ven-box--lg" aria-label={title}>
      <h2 className="ven-box__title">{title}</h2>
      {children}
    </section>
  );
}

function History({ r }: { r: RenewalDossier }) {
  return (
    <>
      {r.slaHistory.length === 0 && <p className="small muted">{t('Nessun livello periodico misurato.')}</p>}
      {r.slaHistory.map((h) => (
        <div key={h.slaId} className="scroll-x">
          <table className="ven-table ven-table--compact">
            <caption>{h.metric}</caption>
            <thead>
              <tr>
                <th scope="col">{t('Mese')}</th>
                <th scope="col">{t('Nostra misura')}</th>
                <th scope="col">{t('Fornitore')}</th>
                <th scope="col">{t('Esito')}</th>
              </tr>
            </thead>
            <tbody>
              {h.periods.map((p) => (
                <tr key={p.period} className={p.breach ? 'is-breach' : undefined}>
                  <td>{periodText(p.period)}</td>
                  <td>{valueText(p.ownValue)}</td>
                  <td>{valueText(p.vendorValue)}</td>
                  <td>{p.breach ? t('Sotto soglia') : t('Nella soglia')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <ul className="plain-list small">
        <li>{t('Mesi con nostre misure: {n} (ne servono 6).', { n: r.ownMeasuresMonths ?? 0 })}</li>
        {r.averageDeviation !== null && (
          <li>
            {r.averageDeviation < 0
              ? t('In media la nostra misura è {n} punti sotto quella del fornitore.', { n: formatNumber(Math.abs(r.averageDeviation)) })
              : t('In media la nostra misura è {n} punti sopra quella del fornitore.', { n: formatNumber(Math.abs(r.averageDeviation)) })}
          </li>
        )}
        <li>
          {t('Contestazioni inviate: {sent}{late}; penali applicate {applied}, rinunciate {waived}.', { sent: r.disputes.sent, late: r.disputes.late ? t(' ({n} oltre il termine)', { n: r.disputes.late }) : '', applied: r.disputes.penaltiesApplied, waived: r.disputes.penaltiesWaived })}
        </li>
        {r.plans.length > 0 && <li>{t('Piani di rientro: {n}.', { n: r.plans.length })}</li>}
      </ul>
    </>
  );
}

function NonWaivable({ r, contractId, editable, notify }: { r: RenewalDossier; contractId: string; editable: boolean; notify: (m: string) => void }) {
  const save = useSaveRenewal(contractId);
  const base = useId();
  const [values, setValues] = useState<Record<string, 'present' | 'absent' | null>>(Object.fromEntries(r.nonWaivable.map((n) => [n.key, n.inProposal])));
  const dirty = r.nonWaivable.some((n) => values[n.key] !== n.inProposal);
  return (
    <>
      <p className="small" style={{ marginTop: 0 }}>{t('Cinque requisiti che non si cedono. Per ciascuno: c’è nel contratto attuale? E nella proposta di rinnovo del fornitore?')}</p>
      <ul className="ven-nonwaivable">
        {r.nonWaivable.map((n) => (
          <li key={n.key}>
            <span className="ven-nonwaivable__label">
              {n.label}
              <span className="small muted"> · contratto attuale: {n.inCurrentContract ? t('sì') : n.inCurrentContract === false ? 'no' : t('non noto')}</span>
            </span>
            {editable ? (
              <fieldset className="choice">
                <legend className="sr-only">{t('Nella proposta: {item}', { item: n.label })}</legend>
                <div className="choice__row">
                  {(['present', 'absent'] as const).map((x) => (
                    <label key={x} className={`choice__pill${values[n.key] === x ? ' is-on' : ''}`}>
                      <input type="radio" name={`${base}-${n.key}`} checked={values[n.key] === x} onChange={() => setValues((v) => ({ ...v, [n.key]: x }))} />
                      {x === 'present' ? t('Nella proposta') : t('Assente')}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : (
              <span className={`badge${n.inProposal === 'absent' ? ' badge--warn' : n.inProposal === 'present' ? ' badge--brand' : ''}`}>
                {n.inProposal === 'present' ? t('Nella proposta') : n.inProposal === 'absent' ? t('Assente dalla proposta') : t('Da controllare')}
              </span>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <div>
          <button
            type="button"
            className="btn btn--sm"
            disabled={!dirty || save.isPending}
            onClick={() =>
              save.mutate(
                { nonWaivable: Object.fromEntries(Object.entries(values).filter((e): e is [string, 'present' | 'absent'] => !!e[1])) },
                { onSuccess: () => notify(t('Esito dei requisiti salvato.')) },
              )
            }
          >
            {t('Salva l’esito sulla proposta')}
          </button>
          {save.isError && <p className="field__error" role="alert">{vendorError(save.error)}</p>}
        </div>
      )}
    </>
  );
}

function Alternatives({ r, contractId, editable, notify }: { r: RenewalDossier; contractId: string; editable: boolean; notify: (m: string) => void }) {
  const save = useSaveRenewal(contractId);
  const id = useId();
  const [why, setWhy] = useState(r.noAlternativesRationale ?? '');
  if (r.alternatives.length > 0)
    return (
      <ul className="plain-list">
        {r.alternatives.map((a) => (
          <li key={a.name}>
            <strong>{a.name}</strong>{' · '}
            <span className="small muted">{[a.coverage && `copertura ${a.coverage}`, a.cost && `costo ${a.cost}`, a.transitionTime && `passaggio in ${a.transitionTime}`].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ul>
    );
  return (
    <>
      <p className="small">{t('Nessuna alternativa valutata. Se davvero non ce ne sono, scrivi perché.')}</p>
      {editable ? (
        <>
          <label htmlFor={id} className="sr-only">{t('Perché non ci sono alternative')}</label>
          <textarea id={id} className="textarea" value={why} onChange={(e) => setWhy(e.target.value)} />
          <button type="button" className="btn btn--sm" disabled={save.isPending || why.trim().length < MIN_RATIONALE} onClick={() => save.mutate({ nonWaivable: {}, noAlternativesRationale: why.trim() }, { onSuccess: () => notify(t('Motivo salvato.')) })}>
            {t('Salva il motivo')}
          </button>
        </>
      ) : (
        r.noAlternativesRationale && <p className="small">«{r.noAlternativesRationale}»</p>
      )}
    </>
  );
}

function OpinionForm({ contractId, notify }: { contractId: string; notify: (m: string) => void }) {
  const send = useRenewalOpinion(contractId);
  const base = useId();
  const [outcome, setOutcome] = useState('');
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      id="parere"
      className="card"
      noValidate
      aria-label={t('Il tuo parere sul rinnovo')}
      onSubmit={(e) => {
        e.preventDefault();
        if (!outcome) return setErr(t('Scegli il tuo parere.'));
        if (text.trim().length < MIN_RATIONALE) return setErr(t('Scrivi le tue osservazioni (almeno {n} caratteri).', { n: MIN_RATIONALE }));
        setErr(null);
        send.mutate({ outcome, text: text.trim() }, { onSuccess: () => notify(t('Parere registrato.')) });
      }}
    >
      <h2 className="card__title">{t('Il tuo parere sul rinnovo')}</h2>
      <fieldset className="field choice">
        <legend className="field__label">{t('Parere')}</legend>
        <div className="choice__row">
          {OPINION_OPTIONS.map((o) => (
            <label key={o.value} className={`choice__pill${outcome === o.value ? ' is-on' : ''}`}>
              <input type="radio" name={base} checked={outcome === o.value} onChange={() => setOutcome(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor={`${base}-t`} className="field__label">{t('Osservazioni')}</label>
        <textarea id={`${base}-t`} className="textarea" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {(err || send.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(send.error)}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={send.isPending}>{t('Registra il parere')}</button></div>
    </form>
  );
}

/** Rinnovo (§7.6): la frase con le date, «Mancano: …», poi i quattro riquadri del fascicolo generato. */
export function RenewalPage() {
  const { vendorId } = useParams();
  const [params] = useSearchParams();
  // cambiando utente, fornitore o contratto la pagina riparte da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[vendorId, params.get('contratto')]}>
      <RenewalView />
    </ResetPerViewer>
  );
}

function RenewalView() {
  const { vendorId } = useParams();
  const [params] = useSearchParams();
  const vendor = useVendor(vendorId);
  const contractId = params.get('contratto') ?? vendor.data?.contracts.find((c) => c.status === 'active' && c.renewalWorkflowId)?.id ?? vendor.data?.contracts[0]?.id ?? null;
  const contract = useContract(contractId);
  const dossier = useRenewal(contractId);
  const invalidate = useVendorInvalidate();
  const [announce, setAnnounce] = useState('');
  // 0.9.2: il fascicolo dice da sé a che punto è il percorso, se chi guarda può modificarlo e qual è il suo prossimo
  // passo (con l'attività): niente più ricerca in GET /tasks né regole sul ruolo.
  const pa = dossier.data?.nextStep?.primaryAction ?? null;
  const complete = useCompleteTask(pa?.kind === 'complete_task' ? pa.taskId ?? '' : '');

  if (vendor.isPending || (contractId && (contract.isPending || dossier.isPending))) return <Loading lines={6} label={t('Caricamento del fascicolo del rinnovo…')} />;
  const error = vendor.error ?? contract.error ?? dossier.error;
  if (error || !contractId || !contract.data || !dossier.data)
    return (
      <div className="inc-page">
        <nav aria-label={t('Percorso')} className="small muted"><Link to="/fornitori">{t('Fornitori')}</Link></nav>
        {error ? <ErrorState error={error} /> : <p className="notice">{t('Per questo fornitore non c’è un contratto da rinnovare.')}</p>}
      </div>
    );
  const v = vendor.data!;
  const c = contract.data;
  const r = dossier.data;
  const editable = r.editable;
  const notify = (m: string) => setAnnounce(m);
  const ns = r.nextStep;

  const heading = ns?.heading ?? t('Rinnovo');
  const sentence = ns?.sentence ?? (r.missing.length ? t('Fascicolo entro il {date}. Mancano: {missing}.', { date: longDate(r.prepDue), missing: r.missing.join(', ') }) : t('Decisione entro il {date}.', { date: longDate(r.referenceDate) }));
  const tone: NextTone = pa ? 'you' : r.workflowStatus && r.workflowStatus !== 'active' ? 'calm' : 'waiting';
  let action: ReactNode = null;
  if (pa?.kind === 'complete_task' && pa.taskId) {
    const ready = r.missing.length === 0;
    action = ready ? (
      <button
        type="button"
        className="btn btn--primary btn--cta"
        disabled={complete.isPending}
        onClick={() =>
          complete.mutate('Fascicolo del rinnovo completato e inviato per i pareri.', { // i18n-ok: nota salvata nel registro
            onSuccess: () => {
              invalidate();
              notify(t('Fascicolo inviato per i pareri di Security, dei responsabili degli impieghi e del DPO.'));
            },
          })
        }
      >
        {pa.label}
      </button>
    ) : (
      <a className="btn btn--primary btn--cta" href="#fascicolo">{pa.label}</a>
    );
  } else if (pa?.kind === 'open_decision' && pa.taskId) action = <Link className="btn btn--primary btn--cta" to={`/attivita/${pa.taskId}`}>{pa.label}</Link>;
  else if (pa?.kind === 'give_opinion') action = <a className="btn btn--primary btn--cta" href="#parere">{pa.label}</a>;
  const lockedWhy =
    editable || !r.workflowStatus
      ? null
      : r.workflowStatus !== 'active'
        ? t('Il percorso di rinnovo è chiuso: il fascicolo non si modifica più.')
        : r.currentStep && !['start', 'dossier'].includes(r.currentStep.key)
          ? t('Il fascicolo è chiuso: il rinnovo è al passo «{step}». Si modifica solo mentre si prepara.', { step: r.currentStep.label })
          : t('Il fascicolo lo preparano {name} o il CAIO.', { name: v.relationshipOwnerName ?? t('Procurement') });

  return (
    <div className="inc-page">
      <NextStepHeader
        crumbs={<><Link to="/fornitori">{t('Fornitori')}</Link> / <Link to={`/fornitori/${v.id}`}>{v.name}</Link> / <span aria-current="page">{t('Rinnovo')}</span></>}
        title={t('Rinnovo con {name}', { name: v.name })}
        heading={heading}
        sentence={sentence}
        tone={tone}
        action={action ?? undefined}
        actionLabel={pa?.label}
      >
        <p className="small muted">{c.renewal.sentence ?? t('Il contratto «{title}» scade il {date}.', { title: c.title, date: longDate(c.endDate) })}</p>
      </NextStepHeader>

      {r.workflow && r.workflow.steps.length > 0 && (
        <div className="inc-steps">
          <Stepper steps={r.workflow.steps} currentStep={r.workflow.currentStep} label={t('Il percorso del rinnovo')} />
        </div>
      )}
      {r.currentStep && <p className="small muted">Passo {r.currentStep.index} di {r.currentStep.total}: {r.currentStep.label}.</p>}
      {lockedWhy && <p className="notice">{lockedWhy}</p>}
      {editable && <p className="small">Chi prepara il fascicolo (esito della proposta, piano d’uscita) non potrà decidere il rinnovo. Inviato per i pareri, il fascicolo si chiude.</p>}
      {complete.isError && <p className="notice notice--warn" role="alert">{vendorError(complete.error)}</p>}
      <Announce text={announce} />

      {pa?.kind === 'give_opinion' && <OpinionForm contractId={c.id} notify={notify} />}

      <div id="fascicolo" className="ven-boxes ven-boxes--two">
        <Box title={t('Come è andata')}>
          <History r={r} />
        </Box>
        <Box title={t('Che cosa manca nel contratto')}>
          <NonWaivable r={r} contractId={c.id} editable={editable} notify={notify} />
        </Box>
        <Box title={t('Alternative')}>
          <Alternatives r={r} contractId={c.id} editable={editable} notify={notify} />
        </Box>
        <Box title={t('Possiamo uscire?')}>
          {r.exitPlan ? (
            <>
              <ul className="plain-list">
                {EXIT_FACTORS.map((f) => (
                  <li key={f.key}>
                    {tx('{factor}: <b>{score}</b> su 4', { factor: f.label, score: r.exitPlan!.factors[f.key] ?? '—', b: (c) => <strong>{c}</strong> })}
                  </li>
                ))}
              </ul>
              <p className="small">
                {r.exitPlan.lastExportTestAt
                  ? t('Prova di esportazione dei dati: {date}.', { date: longDate(r.exitPlan.lastExportTestAt) })
                  : tx('Prova di esportazione dei dati: <b>mai fatta</b>.', { b: (c) => <strong>{c}</strong> })}{' '}
                {t('Piano riesaminato il {date}.', { date: longDate(r.exitPlan.reviewedAt) })}{' '}
                <Link to={`/fornitori/${v.id}`}>{t('Vai al piano d’uscita')}</Link>
              </p>
            </>
          ) : (
            <p className="small">{t('Nessun piano d’uscita: senza, non sappiamo se possiamo davvero cambiare fornitore.')} <Link to={`/fornitori/${v.id}`}>{t('Preparalo dalla pagina del fornitore')}</Link>.</p>
          )}
        </Box>
      </div>
    </div>
  );
}
