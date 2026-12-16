import { useState } from 'react';
import { RationaleDialog } from './RationaleDialog';
import { errorMessage } from '../api/client';
import { useReopenReductions } from '../api/platform';
import { t } from '../i18n';

export const MIN_REOPEN_RATIONALE = 20;

/** Chi può riaprire (0.9.8): il CAIO non parte in causa, il vertice se nessun CAIO è ammesso, mai chi ha proposto. Decide il server. */
export const mayReopen = (role: string | null | undefined, isProposer: boolean) => !isProposer && (role === 'caio' || role === 'board');

/**
 * Riapre il tetto delle proposte di riduzione su un oggetto (POST /reductions/reopen). Si mostra solo a chi è ammesso
 * per ruolo; il server decide il resto (parte in causa, vertice di riserva, una volta ogni 30 giorni).
 */
export function ReopenReductions({ taskId, onDone }: { taskId: string; onDone?: (text: string) => void }) {
  const reopen = useReopenReductions();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  if (done) return <p className="small notice" role="status">{done}</p>;
  return (
    <>
      <p className="small" style={{ margin: 0 }}>
        {t('La richiesta è fondata e va ridiscussa?')}{' '}
        <button type="button" className="link-btn" onClick={() => { reopen.reset(); setOpen(true); }}>
          {t('Riapri le proposte su questo oggetto')}
        </button>
      </p>
      {open && (
        <RationaleDialog
          title={t('Riapri le proposte')}
          description={
            <>
              {t('Il conteggio delle proposte non approvate riparte da zero, solo per questo oggetto: chi lo segue potrà proporre di nuovo la riduzione, e la deciderà come sempre una persona senza legami con il caso. Finché nessuno la approva resta la tutela di oggi. Si riapre al massimo una volta ogni 30 giorni; la riapertura resta nella storia con il tuo nome e il motivo. Scrivi almeno {min} caratteri: perché la richiesta va ridiscussa.', { min: MIN_REOPEN_RATIONALE })}
            </>
          }
          confirmLabel={t('Riapri e registra')}
          pending={reopen.isPending}
          serverError={reopen.isError ? errorMessage(reopen.error) : undefined}
          minLength={MIN_REOPEN_RATIONALE}
          onClose={() => setOpen(false)}
          onSubmit={(rationale) =>
            reopen.mutate(
              { taskId, rationale },
              {
                onSuccess: () => {
                  const msg = t('Proposte riaperte: il conteggio riparte da zero. Chi segue il caso può proporre di nuovo la riduzione.');
                  setOpen(false);
                  setDone(msg);
                  onDone?.(msg);
                },
              },
            )
          }
        />
      )}
    </>
  );
}
