import { useState } from 'react';
import { Link } from 'react-router';
import { useActiveModules } from '../../api/hooks';
import { useIncidents } from '../../api/incidents';
import { ReportDialog } from './ReportDialog';
import { t, tp } from '../../i18n';

/** Nella scheda dell'impiego (01 §7.12): una riga sugli incidenti aperti e «Segnala un problema» già sul sistema giusto. */
export function SystemIncidents({ systemId, systemName }: { systemId: string; systemName: string }) {
  const active = useActiveModules();
  const on = !!active?.has('incidents');
  const q = useIncidents('open', on, systemId);
  const [open, setOpen] = useState(false);
  if (!on) return null;
  const list = q.data ?? [];
  const top = list[0];
  return (
    <div className="sys-incidents">
      <p className="small">
        {q.isPending ? (
          t('Incidenti: verifica in corso…')
        ) : list.length === 0 ? (
          t('Incidenti: nessuno aperto su questo impiego.')
        ) : (
          <>
            {tp('Incidenti: {count} aperto|Incidenti: {count} aperti', list.length)}
            {top.severity ? ` (${top.severity.toUpperCase()})` : ''} ·{' '}
            <Link to={`/incidenti/${top.id}`}>«{top.title}»</Link>
            {top.nextStep?.label ? `, ${top.nextStep.label.charAt(0).toLowerCase()}${top.nextStep.label.slice(1)}` : ''}
          </>
        )}
      </p>
      <button type="button" className="btn btn--sm" onClick={() => setOpen(true)} aria-label={t('Segnala un problema su {name}', { name: systemName })}>
        {t('Segnala un problema')}
      </button>
      {open && <ReportDialog systemId={systemId} onClose={() => setOpen(false)} />}
    </div>
  );
}
