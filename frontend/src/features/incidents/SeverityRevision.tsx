import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, errorMessage } from '../../api/client';
import { useMe } from '../../api/hooks';
import { useReviseSeverity, type IncidentDetail } from '../../api/incidents';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { WhyItMatters } from '../../components/WhyItMatters';
import { mayReopen, ReopenReductions } from '../../components/ReopenReductions';
import { lapsedText, MEANWHILE } from '../../lib/pendingReduction';
import { mediumDate } from '../../lib/format';
import { computeSeverity, EXTENT_OPTIONS, HARM_OPTIONS, REVERSIBILITY_OPTIONS, SEVERITY_LABEL, severityRank, type Answer3 } from '../../lib/severity';
import { ANSWER3 } from './incidentText';
import { Choice } from './TriagePanel';
import { t } from '../../i18n';

/** Perché chi guarda non decide la gravità più bassa (parte in causa), oppure null. */
function whyNotYou(inc: IncidentDetail, meId: string | undefined, requestedById: string | null): string | null {
  if (!meId) return null;
  if (requestedById && requestedById === meId) return t('l’hai chiesta tu');
  if (inc.system.ownerId === meId) return t('sei responsabile dell’impiego coinvolto');
  if (inc.people.reporter?.id === meId) return t('hai segnalato l’incidente');
  return null;
}

type Outcome = { kind: 'applied' | 'pending' | 'lapsed' | 'same'; text: string; taskId?: string | null };

/**
 * Revisione della gravità (AC.2, `POST /incidents/:id/severity-revisions`). Alzarla vale subito; abbassarla è una
 * riduzione della tutela: la decide un'altra persona non coinvolta e nel frattempo vale la gravità più alta. Le tre
 * domande sono quelle della classificazione, in parole semplici con un esempio per risposta.
 */
export function SeverityRevision({ incident: inc, onDone }: { incident: IncidentDetail; onDone: (msg: string) => void }) {
  const me = useMe();
  const revise = useReviseSeverity(inc.id);
  const n = useId();
  const whyId = useId();
  const [open, setOpen] = useState(false);
  const [harm, setHarm] = useState<number | null>(inc.severity.dims.harmLevel);
  const [extent, setExtent] = useState<number | null>(inc.severity.dims.extent);
  const [rev, setRev] = useState<number | null>(inc.severity.dims.reversibility);
  const [sic, setSic] = useState<Answer3 | null>((inc.legal.seriousIncidentCandidate as Answer3 | null) ?? null);
  const [pdb, setPdb] = useState<Answer3 | null>((inc.legal.personalDataBreach as Answer3 | null) ?? null);
  const [rationale, setRationale] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // 0.9.7: dopo «nessuno può deciderla» o il tetto delle riproposte, la richiesta più bassa non si offre più (alzare sì)
  const [lowerBlocked, setLowerBlocked] = useState<string | null>(null);
  // 0.9.8: con il tetto raggiunto il server indica l'ultima proposta; chi governa può riaprire con un motivo
  const [reopenTask, setReopenTask] = useState<string | null>(null);
  const [reopened, setReopened] = useState<string | null>(null);

  const current = inc.severity.value;
  const canRevise = inc.allowedActions.includes('revise_severity') && !inc.readOnly;
  // 0.10.0: la richiesta in attesa la dà il server (`severity.pendingRevision`); prima si leggeva dalla cronologia
  const pending = inc.severity.pendingRevision;
  const notYou = pending ? whyNotYou(inc, me.data?.id, pending.requestedById) : null;
  const meanwhile = pending?.meanwhile ?? t('Nel frattempo vale {meanwhile}', { meanwhile: MEANWHILE.severity_downgrade });

  const next = computeSeverity({ harmLevel: harm, extent, reversibility: rev, seriousIncidentCandidate: sic, personalDataBreach: pdb, art26_5Risk: (inc.legal.art26_5.risk as 'yes' | 'no' | null) ?? null });
  const dir = next && current ? Math.sign(severityRank(next.value) - severityRank(current)) : 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!harm || !extent || !rev) return setErr(t('Rispondi alle tre domande sulla gravità.'));
    if (dir < 0 && lowerBlocked) return setErr(lowerBlocked);
    if (rationale.trim().length < MIN_RATIONALE) return setErr(t('Scrivi almeno {n} caratteri: che cosa è cambiato rispetto alla classificazione.', { n: MIN_RATIONALE }));
    setErr(null);
    revise.mutate(
      { harmLevel: harm, extent, reversibility: rev, ...(sic ? { seriousIncidentCandidate: sic } : {}), ...(pdb ? { personalDataBreach: pdb } : {}), rationale: rationale.trim() },
      {
        onSuccess: (r) => {
          const to = r.toSeverity ? SEVERITY_LABEL[r.toSeverity] : next ? SEVERITY_LABEL[next.value] : t('la nuova gravità');
          let o: Outcome;
          if (r.lapsed) {
            o = { kind: 'lapsed', text: lapsedText('severity_downgrade') };
            setLowerBlocked(lapsedText('severity_downgrade'));
          } else if (!r.applied) o = { kind: 'pending', text: t('Richiesta registrata: la gravità più bassa ({to}) la decide un’altra persona, non coinvolta nel caso. Nel frattempo vale {meanwhile}', { to, meanwhile: MEANWHILE.severity_downgrade }), taskId: r.taskId };
          else if (dir > 0) o = { kind: 'applied', text: t('Gravità alzata a {to}: vale subito. I termini restano quelli fissati alla classificazione.', { to }) };
          else o = { kind: 'same', text: t('Risposte aggiornate: la gravità non cambia.') };
          setOutcome(o);
          setOpen(false);
          setRationale('');
          onDone(o.text);
        },
        onError: (x) => {
          if (x instanceof ApiError && (x.code === 'NO_DECIDER' || x.code === 'REDUCTION_REPEAT_LIMIT')) setLowerBlocked(errorMessage(x));
          if (x instanceof ApiError && x.code === 'REDUCTION_REPEAT_LIMIT' && typeof x.details.lastTaskId === 'string') setReopenTask(x.details.lastTaskId);
        },
      },
    );
  }

  const submitLabel = dir > 0 ? t('Alza la gravità') : dir < 0 ? t('Chiedi la gravità più bassa') : t('Aggiorna le risposte');

  return (
    <div className="sev-rev">
      {pending && !outcome && (
        <div className="notice" role="note">
          <p style={{ margin: 0 }}>
            <strong>
              {t('È stata chiesta una gravità più bassa{to}{by}{on}: decide {decider}, non coinvolta nel caso{due}.', {
                to: pending.toLabel ? ` (${pending.toLabel}${pending.fromLabel ? t(' invece di {name}', { name: pending.fromLabel }) : ''})` : '',
                by: pending.requestedByName ? t(' da {name}', { name: pending.requestedByName }) : '',
                on: pending.submittedAt ? t(' il {date}', { date: mediumDate(pending.submittedAt) }) : '',
                decider: pending.deciderName ?? t('un’altra persona'),
                due: pending.dueAt ? t(', entro il {date}', { date: mediumDate(pending.dueAt) }) : '',
              })}
            </strong>
          </p>
          {pending.rationale && <p style={{ margin: '4px 0 0' }}>{t('Il motivo: «{text}»', { text: pending.rationale })}</p>}
          <p style={{ margin: '4px 0 0' }}>{meanwhile}</p>
          {pending.taskId && (
            <p style={{ margin: '4px 0 0' }}>
              <Link to={`/attivita/${pending.taskId}`}>{t('Vedi l’attività di chi decide')}</Link>
            </p>
          )}
          {notYou && (
            <p className="who-decides" style={{ margin: '4px 0 0' }}>
              {t('Perché tu no: {reason}. Abbassare la gravità riduce la tutela, quindi la decide chi non ha legami con il caso (di solito il CAIO; se l’ha chiesta il CAIO, il vertice). Puoi sempre alzarla o disporre una misura.', { reason: notYou })}
            </p>
          )}
        </div>
      )}

      {outcome && (
        <div className={`notice${outcome.kind === 'lapsed' ? ' notice--warn' : ''}`} role="note">
          {outcome.text}
          {outcome.kind === 'pending' && outcome.taskId && (
            <>
              {' '}
              <Link to={`/attivita/${outcome.taskId}`}>{t('Vedi chi decide')}</Link>
            </>
          )}
        </div>
      )}

      {canRevise && !open && (
        <div>
          <button type="button" className="btn" onClick={() => { revise.reset(); setErr(null); setOpen(true); }}>
            {t('Rivedi la gravità')}
          </button>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            {t('Se dopo la classificazione hai capito che è più grave, o meno grave, rispondi di nuovo alle domande: più alta vale subito, più bassa la decide un’altra persona.')}
          </p>
        </div>
      )}

      {canRevise && open && (
        <form className="triage sev-rev__form" onSubmit={submit} noValidate aria-label={t('Rivedi la gravità')}>
          <p className="small" style={{ margin: 0 }}>
            {t('Le risposte di oggi sono già segnate: cambia solo quelle che non sono più vere.')}
          </p>
          <div className="triage__questions">
            <Choice legend={t('1. Quanto è grave per le persone?')} name={`${n}h`} options={HARM_OPTIONS} value={harm} onChange={setHarm} />
            <Choice legend={t('2. Quante persone o casi tocca?')} name={`${n}e`} options={EXTENT_OPTIONS} value={extent} onChange={setExtent} />
            <Choice legend={t('3. Si può rimediare?')} name={`${n}r`} options={REVERSIBILITY_OPTIONS} value={rev} onChange={setRev} />
            <Choice legend={t('4. Potrebbe essere un incidente grave secondo l’AI Act?')} name={`${n}s`} options={ANSWER3} value={sic} onChange={setSic} />
            <Choice legend={t('5. Dati personali persi, esposti, alterati o non disponibili?')} name={`${n}p`} options={ANSWER3} value={pdb} onChange={setPdb} />
          </div>

          <aside className="triage__result" aria-live="polite" aria-label={t('Gravità con le nuove risposte')}>
            <div className="eyebrow">{t('Con queste risposte')}</div>
            {next ? (
              <>
                <p className="triage__sev">
                  {t('Gravità: ')}<strong>{SEVERITY_LABEL[next.value]}</strong>
                  {current ? (dir > 0 ? t(', più alta di oggi ({level})', { level: SEVERITY_LABEL[current] }) : dir < 0 ? t(', più bassa di oggi ({level})', { level: SEVERITY_LABEL[current] }) : t(', uguale a oggi')) : ''}.
                </p>
                {dir > 0 && <p className="small">{t('Vale subito. Se diventa alta o critica, il CAIO (e per la critica il vertice) ricevono un avviso. I termini restano quelli fissati alla classificazione.')}</p>}
                {dir < 0 && (
                  lowerBlocked ? (
                    <>
                      <p className="small notice notice--warn" role="note">{lowerBlocked}</p>
                      {reopenTask && mayReopen(me.data?.role, false) && (
                        <ReopenReductions taskId={reopenTask} onDone={(msg) => { setLowerBlocked(null); setReopenTask(null); setReopened(msg); }} />
                      )}
                    </>
                  ) : (
                    <p className="small">
                      {reopened && <><strong>{reopened}</strong> </>}
                      {t('Abbassarla riduce la tutela: la decide un’altra persona, non coinvolta nel caso. Nel frattempo vale {meanwhile} I termini non cambiano in nessun caso.', { meanwhile: MEANWHILE.severity_downgrade })}
                    </p>
                  )
                )}
                {dir === 0 && <p className="small">{t('La gravità resta la stessa: si aggiornano solo le risposte.')}</p>}
              </>
            ) : (
              <p className="small muted">{t('Rispondi alle prime tre domande: qui compare la gravità.')}</p>
            )}
            <WhyItMatters
              why={t('La gravità decide quanto in fretta va limitato il danno e chi va avvisato. Per questo alzarla è sempre possibile e vale subito, mentre abbassarla la conferma una persona senza legami con il caso.')}
              example={t('dopo il controllo i clienti toccati sono 12 e non 340: la gravità può scendere, ma lo decide il CAIO.')}
            />
          </aside>

          <div className="field triage__why">
            <label htmlFor={whyId} className="field__label">{t('Che cosa è cambiato (obbligatorio)')}</label>
            <textarea id={whyId} className="textarea" value={rationale} onChange={(e) => setRationale(e.target.value)} />
          </div>

          {(err || revise.isError) && (
            <div className="notice notice--warn" role="alert">
              {err ?? errorMessage(revise.error)}
            </div>
          )}
          <div className="triage__actions">
            <button type="button" className="btn" onClick={() => setOpen(false)} disabled={revise.isPending}>
              {t('Annulla')}
            </button>{' '}
            <button type="submit" className="btn btn--primary" disabled={revise.isPending || (dir < 0 && !!lowerBlocked)}>
              {revise.isPending ? t('Invio…') : submitLabel}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
