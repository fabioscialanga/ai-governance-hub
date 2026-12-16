import { useId, useState } from 'react';
import { useUpdateSystem } from '../../api/hooks';
import { errorMessage } from '../../api/client';
import { RationaleDialog } from '../../components/RationaleDialog';
import { shortNameLooksPoor } from '../../lib/shortName';
import { t } from '../../i18n';

/**
 * 0.10.0 (voce 14): accanto al nome dell'impiego, per chi può modificarlo, un collegamento discreto per dare un nome
 * breve più chiaro (2–60 caratteri). Il nome completo resta nel dettaglio; il nome breve è quello di elenchi e titoli.
 */
export function ShortNameEdit({ systemId, shortName, fullName }: { systemId: string; shortName: string; fullName: string }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(shortName);
  const [done, setDone] = useState<string | null>(null);
  const update = useUpdateSystem(systemId);
  const id = useId();
  const poor = shortNameLooksPoor(shortName);
  return (
    <>
      <button type="button" className="link-btn small" onClick={() => { setValue(poor ? '' : shortName); update.reset(); setOpen(true); }}>
        {poor ? t('Dai un nome più chiaro') : t('Cambia il nome breve')}
      </button>
      {done && (
        <span className="small" role="status">
          {' '}{t('Nome breve salvato: «{name}».', { name: done })}
        </span>
      )}
      {open && (
        <RationaleDialog
          title={t('Nome breve dell’impiego')}
          description={
            <>
              {t('È il nome che si legge negli elenchi, nei titoli delle attività e negli avvisi. Il nome completo resta nella scheda')}
              {fullName !== shortName ? <> («{fullName}»)</> : null}{t('. Scegli poche parole che dicano che cosa fa, per esempio «Riassunto delle riunioni».')}
            </>
          }
          confirmLabel={t('Salva il nome')}
          pending={update.isPending}
          serverError={update.error ? errorMessage(update.error) : null}
          validateExtra={() => {
            const v = value.trim();
            if (v.length < 2) return t('Scrivi un nome breve di almeno 2 caratteri.');
            if (v.length > 60) return t('Il nome breve può avere al massimo 60 caratteri.');
            return null;
          }}
          onSubmit={(rationale) =>
            update.mutate(
              { shortName: value.trim(), rationale },
              {
                onSuccess: () => {
                  setDone(value.trim());
                  setOpen(false);
                },
              },
            )
          }
          onClose={() => setOpen(false)}
        >
          <div className="field">
            <label htmlFor={id} className="field__label">
              {t('Nome breve (da 2 a 60 caratteri)')}
            </label>
            <input id={id} className="input" value={value} maxLength={60} onChange={(e) => setValue(e.target.value)} />
          </div>
        </RationaleDialog>
      )}
    </>
  );
}
