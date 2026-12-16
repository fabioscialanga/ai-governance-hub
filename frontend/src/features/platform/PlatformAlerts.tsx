import { Link } from 'react-router';
import { useAuditChain, useJobFailures } from '../../api/platform';
import { useSession } from '../../session/SessionContext';
import { canSeeChain } from './AuditChainPage';
import { canSeeJobs } from './JobFailuresPage';
import { chainHeadline, chainState, failuresHeadline } from './platformText';

import { t } from '../../i18n';
/**
 * Dashboard (0.9.8): una riga solo quando serve. Oggetti non elaborati dal giro automatico (CAIO, amministratore);
 * registro alterato (CAIO, auditor, amministratore). Quando va tutto bene non si mostra niente.
 */
export function PlatformAlerts({ role }: { role: string | null | undefined }) {
  const { isAdmin } = useSession();
  const jobs = useJobFailures(canSeeJobs(role, isAdmin));
  const chain = useAuditChain(canSeeChain(role, isAdmin));
  const st = chain.data ? chainState(chain.data) : null;
  const open = jobs.data?.items.filter((i) => i.open) ?? [];
  const showJobs = !!jobs.data && jobs.data.open > 0;
  if (!showJobs && st?.kind !== 'broken') return null;
  return (
    <section className="card" aria-label={t('Avvisi sulla piattaforma')}>
      {st?.kind === 'broken' && (
        <p className="notice notice--warn" role="alert" style={{ margin: 0 }}>
          <strong>{chainHeadline(st)}</strong> {t('Non toccare nulla e avvisa chi amministra la piattaforma.')} <Link to="/registro">{t('Che cosa fare')}</Link>
        </p>
      )}
      {showJobs && (
        <p className={`notice${jobs.data!.persistent ? ' notice--warn' : ''}`} style={{ margin: st?.kind === 'broken' ? '8px 0 0' : 0 }}>
          <strong>{failuresHeadline(jobs.data!.open, jobs.data!.persistent, open[0])}</strong>{' '}
          {jobs.data!.persistent
            ? t('Un oggetto non si elabora da più giri: avvisa chi amministra la piattaforma, va corretto un dato.')
            : t('Di solito si sistema al giro successivo; se resta, avvisa chi amministra la piattaforma.')}{' '}
          <Link to="/giro-automatico">{t('Vedi quali')}</Link>
        </p>
      )}
    </section>
  );
}
