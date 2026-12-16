import { useId, useState, type ReactNode } from 'react';
import { explainDpiaOnce, retireWords } from '../lib/glossary';
import { useResolveProposal } from '../api/hooks';
import { errorMessage } from '../api/client';
import type { Proposal } from '../api/types';
import { RationaleDialog } from './RationaleDialog';
import { t } from '../i18n';

interface ProposalCardProps {
  proposal: Proposal;
  /** Testo dopo "Proposta dell’assistente · bozza". */
  qualifier?: string;
  compact?: boolean;
  headingLevel?: 2 | 3;
  /** Etichetta del pulsante che apre la verifica (mostra fonti e azioni di accettazione). */
  verifyLabel?: string;
  /** Azione aggiuntiva specifica della vista (es. "Aggiungi come condizione"). */
  extraAction?: { label: string; onClick: () => void };
  note?: ReactNode;
  className?: string;
}

/**
 * Proposta del Navigator: sempre riconoscibile (bordo tratteggiato, dicitura "bozza", fonti)
 * e mai applicata senza un'azione esplicita con motivazione.
 */
export function ProposalCard({
  proposal,
  qualifier = t('da verificare'),
  compact = false,
  headingLevel = 2,
  verifyLabel = t('Verifica le fonti'),
  extraAction,
  note,
  className = '',
}: ProposalCardProps) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [pendingOutcome, setPendingOutcome] = useState<'accepted' | 'dismissed' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const resolve = useResolveProposal();
  const Heading = headingLevel === 2 ? 'h2' : 'h3';

  const resolved = proposal.status !== 'draft';

  return (
    <section
      className={`proposal ${compact ? 'proposal--compact' : ''} ${className}`}
      aria-label={t('Proposta dell’assistente: {title}', { title: proposal.title })}
    >
      <div className="proposal__label">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
          <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 2" />
          <circle cx="7" cy="7" r="2" fill="currentColor" />
        </svg>
        <span>
          {t('Proposta dell’assistente · bozza')}{qualifier ? ` · ${qualifier}` : ''}
        </span>
      </div>
      <div className="proposal__note">{t('Suggerimento automatico dell’assistente: non cambia nulla finché una persona non lo accetta.')}</div>
      <Heading className="proposal__title" style={compact ? { fontSize: 'var(--fs-h3)' } : undefined}>
        {retireWords(proposal.title)}
      </Heading>
      {proposal.body && <p className="proposal__body">{explainDpiaOnce(retireWords(proposal.body))}</p>}
      <div className="proposal__sources">
        {proposal.sources.length > 0 ? (
          <>{t('Fonti:')} {proposal.sources.join(' · ')}</>
        ) : (
          <>{t('Nessuna fonte indicata: trattala con cautela.')}</>
        )}
      </div>

      {resolved ? (
        <div className="proposal__resolved">
          {proposal.status === 'accepted' ? t('Accettata: registrata nel registro delle decisioni.') : t('Scartata.')}
        </div>
      ) : (
        <>
          {open && (
            <div id={panelId} className="notice" style={{ background: 'var(--c-surface)' }}>
              <div style={{ fontWeight: 600 }}>{t('Prima di accettare, controlla le fonti')}</div>
              {proposal.sources.length > 0 ? (
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {proposal.sources.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              ) : (
                <div className="small">{t('La proposta non cita fonti.')}</div>
              )}
              <div className="small" style={{ marginTop: 8 }}>
                {t('Accettare registra la tua decisione con motivazione; la proposta non modifica nulla finché non lo fai.')}
              </div>
              <div className="proposal__actions" style={{ marginTop: 10 }}>
                <button type="button" className="btn btn--outline-blue" onClick={() => setPendingOutcome('accepted')}>
                  {t('Accetta la proposta')}
                </button>
              </div>
            </div>
          )}
          <div className="proposal__actions">
            {extraAction && (
              <button type="button" className="btn btn--outline-blue" onClick={extraAction.onClick}>
                {extraAction.label}
              </button>
            )}
            <button
              type="button"
              className={extraAction ? 'btn' : 'btn btn--outline-blue'}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? t('Chiudi la verifica') : verifyLabel}
            </button>
            <button type="button" className="btn" onClick={() => setPendingOutcome('dismissed')}>
              {t('Scarta')}
            </button>
          </div>
        </>
      )}
      {note && <div className="proposal__note">{note}</div>}
      <div role="status" aria-live="polite" className="proposal__resolved">
        {done}
      </div>

      {pendingOutcome && (
        <RationaleDialog
          title={pendingOutcome === 'accepted' ? t('Accetta la proposta dell’assistente') : t('Scarta la proposta dell’assistente')}
          description={<>«{proposal.title}»</>}
          confirmLabel={pendingOutcome === 'accepted' ? t('Accetta e registra') : t('Scarta e registra')}
          pending={resolve.isPending}
          serverError={resolve.isError ? errorMessage(resolve.error) : undefined}
          onClose={() => {
            setPendingOutcome(null);
            resolve.reset();
          }}
          onSubmit={(rationale) =>
            resolve.mutate(
              { id: proposal.id, outcome: pendingOutcome, rationale },
              {
                onSuccess: () => {
                  setDone(pendingOutcome === 'accepted' ? t('Proposta accettata e registrata.') : t('Proposta scartata e registrata.'));
                  setPendingOutcome(null);
                  setOpen(false);
                },
              },
            )
          }
        />
      )}
    </section>
  );
}
