import { Link, Navigate, useParams } from 'react-router';
import { PageError } from '../../components/PageError';
import { isObj, num } from '../../api/normalize';
import { useAssessment, useContract, useDispute } from '../../api/vendors';
import { ApiError } from '../../api/client';
import { ErrorState, Loading } from '../../components/States';
import { vendorError } from './vendorText';
import { t, tc, tp } from '../../i18n';

const ROLE_TEXT: Record<string, string> = { solution_provider: t('soluzione'), model_provider: t('modello'), hosting: t('ospitalità'), integrator: t('integrazione') };
const OUTCOME_TEXT: Record<string, string> = { fit: t('adeguata'), fit_with_conditions: t('adeguata con condizioni'), fit_for_limited_uses: t('adeguata solo per alcuni usi'), not_fit: t('non adeguata') };

/**
 * Errore di caricamento delle pagine Fornitori: per il 404 il testo del server («Fornitore non trovata») non spiega nulla,
 * e per il responsabile di un impiego il 404 vuol dire «non è tra i fornitori dei tuoi impieghi».
 */
export function VendorErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (error instanceof ApiError && error.status === 404) {
    return (
      <div role="alert" className="state state--error">
        <div className="state__title">{t('Non trovato.')}</div>
        <div>{vendorError(error)}</div>
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

/**
 * Le notifiche (AF.9) portano solo { kind, id }: per verifiche, contestazioni e contratti serve anche il fornitore
 * per costruire l'indirizzo, quindi si legge l'oggetto e si prosegue.
 */
export function VendorRedirect() {
  const { kind, id } = useParams();
  const a = useAssessment(kind === 'verifica' ? id : undefined);
  const d = useDispute(kind === 'contestazione' ? id : undefined);
  const c = useContract(kind === 'contratto' ? id : undefined);
  const q = kind === 'verifica' ? a : kind === 'contestazione' ? d : c;
  if (q.isError) return <PageError title={t('Fornitori')} error={q.error} back={{ to: '/fornitori', label: t('Fornitori') }} />;
  if (kind === 'verifica' && a.data) return <Navigate replace to={`/fornitori/${a.data.vendorId}/verifiche/${a.data.id}`} />;
  if (kind === 'contestazione' && d.data) return <Navigate replace to={`/fornitori/${d.data.vendorId}/contestazioni/${d.data.id}`} />;
  if (kind === 'contratto' && c.data) return <Navigate replace to={`/fornitori/${c.data.vendorId}/rinnovo?contratto=${c.data.id}`} />;
  if (!['verifica', 'contestazione', 'contratto'].includes(kind ?? '')) return <Navigate replace to="/fornitori" />;
  return <Loading lines={2} />;
}

/**
 * Indirizzo della pagina giusta per un'attività del presidio Fornitori (campi additivi di AF.9). Il server valorizza
 * `vendorId` solo per le attività sul fornitore stesso (es. «nuovo uso»): per contestazioni, verifiche e contratti
 * manda solo l'identificativo dell'oggetto, quindi si passa dalla rotta di reindirizzamento, come per le notifiche.
 */
export function vendorTaskHref(task: { vendorId: string | null; vendorAssessmentId: string | null; vendorDisputeId: string | null; contractId: string | null }): { to: string; label: string } | null {
  if (task.vendorDisputeId) return { to: task.vendorId ? `/fornitori/${task.vendorId}/contestazioni/${task.vendorDisputeId}` : `/fornitori/apri/contestazione/${task.vendorDisputeId}`, label: t('Apri la contestazione') };
  if (task.vendorAssessmentId) return { to: task.vendorId ? `/fornitori/${task.vendorId}/verifiche/${task.vendorAssessmentId}` : `/fornitori/apri/verifica/${task.vendorAssessmentId}`, label: tc('fornitore', 'Apri la verifica') };
  if (task.contractId) return { to: task.vendorId ? `/fornitori/${task.vendorId}/rinnovo?contratto=${task.contractId}` : `/fornitori/apri/contratto/${task.contractId}`, label: t('Apri il fascicolo del rinnovo') };
  if (task.vendorId) return { to: `/fornitori/${task.vendorId}`, label: t('Apri il fornitore') };
  return null;
}

/** Riquadro «Fornitori» della dashboard (AF.9): una frase e un link; compare solo se il server manda il blocco. */
export function DashboardVendors({ block }: { block: unknown }) {
  if (!isObj(block)) return null;
  const total = num(block, 'total') ?? 0;
  const breaches = num(block, 'breachesToContest') ?? 0;
  const renewals = num(block, 'renewalsDue') ?? 0;
  const missing = num(block, 'assessmentsMissing') ?? 0;
  const parts = [
    breaches ? tp('un livello violato da contestare|{count} livelli violati da contestare', breaches) : null,
    renewals ? tp('un rinnovo da preparare|{count} rinnovi da preparare', renewals) : null,
    missing ? tp('un impiego servito senza verifica decisa|{count} impieghi serviti senza verifica decisa', missing) : null,
  ].filter(Boolean);
  const sentence = total === 0 ? t('Nessun fornitore registrato.') : parts.length ? tp('Un fornitore: {parts}.|{count} fornitori: {parts}.', total, { parts: parts.join(', ') }) : tp('Un fornitore, nessuna azione aperta.|{count} fornitori, nessuna azione aperta.', total);
  return (
    <section className={`card card--lg dash-inc${breaches ? ' is-warn' : ''}`} aria-labelledby="dven-title">
      <div className="dash-inc__head">
        <div>
          <h2 id="dven-title" className="card__title">{t('Fornitori')}</h2>
          <p style={{ margin: 0 }}>{sentence}</p>
        </div>
        <Link className="btn btn--outline-blue" to="/fornitori">{t('Apri i fornitori')}</Link>
      </div>
    </section>
  );
}

/**
 * Nella scheda dell'impiego (AF.9): chi lo fornisce e se la verifica per questo impiego è decisa e valida.
 * `assessmentOutcome: null` vale sia «mai verificata» sia «in corso» sia «scaduta»: si dice solo ciò che è certo.
 */
export function SystemVendors({ vendors }: { vendors: { vendorId: string; name: string; role: string; assessmentOutcome: string | null; assessmentId?: string | null; assessmentState?: string | null; assessmentStateLabel?: string | null }[] | null }) {
  if (!vendors) return null;
  // 0.9.2: lo stato della verifica lo dà il server (Da fare, In corso, In decisione, Decisa e valida, Scaduta).
  const state = (v: NonNullable<typeof vendors>[number]) =>
    v.assessmentState === 'decided' && v.assessmentOutcome ? t('verifica {outcome}', { outcome: OUTCOME_TEXT[v.assessmentOutcome] ?? v.assessmentOutcome }) : v.assessmentStateLabel ? t('verifica: {state}', { state: v.assessmentStateLabel.toLowerCase() }) : v.assessmentOutcome ? t('verifica {outcome}', { outcome: OUTCOME_TEXT[v.assessmentOutcome] ?? v.assessmentOutcome }) : t('verifica da fare');
  return (
    <div className="sys-incidents">
      <p className="small">
        {vendors.length === 0 ? (
          t('Fornitori: nessuno collegato a questo impiego.')
        ) : (
          <>
            {t('Fornitori:')}{' '}
            {vendors.map((v, i) => (
              <span key={`${v.vendorId}-${v.role}`}>
                {i > 0 && '; '}
                <Link to={`/fornitori/${v.vendorId}`}>{v.name}</Link> ({ROLE_TEXT[v.role] ?? v.role},{' '}
                {v.assessmentId ? <Link to={`/fornitori/${v.vendorId}/verifiche/${v.assessmentId}`}>{state(v)}</Link> : state(v)})
              </span>
            ))}
          </>
        )}
      </p>
    </div>
  );
}
