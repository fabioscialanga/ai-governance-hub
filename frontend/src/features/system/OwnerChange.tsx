import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { errorMessage } from '../../api/client';
import { useUpdateSystem } from '../../api/hooks';
import { usePeople } from '../../api/incidents';
import { lowerFirst } from '../../lib/format';
import { RationaleDialog } from '../../components/RationaleDialog';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

/**
 * «Affida a un’altra persona»: cambia il responsabile dell’impiego (`PATCH /systems/:id` con `ownerId`, contratto 0.3.0).
 * Su un impiego non in bozza il cambio è una proposta: lo conferma Compliance o il CAIO, sempre una persona diversa da
 * chi lo chiede; fino ad allora il responsabile resta quello di oggi. Il server rifiuta chi non può esserlo (auditor,
 * chi verifica l’impiego in una verifica aperta): l’elenco segnala già chi è escluso e perché.
 * Con `?affida=1` nell’indirizzo il dialogo si apre da solo (arriva da «Cambia ruolo» verso auditor).
 */
export function OwnerChange({ systemId, shortName, ownerId, ownerName, draft }: { systemId: string; shortName: string; ownerId: string | null; ownerName: string | null; draft: boolean }) {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const update = useUpdateSystem(systemId);
  // 0.10.2: il server dice chi può rispondere di questo impiego e perché gli altri no (auditor, chi lo verifica)
  const people = usePeople('system_owner', { systemId }, open);
  const id = useId();

  useEffect(() => {
    if (params.get('affida') === '1') {
      setOpen(true);
      const next = new URLSearchParams(params);
      next.delete('affida');
      setParams(next, { replace: true });
    }
  }, [params, setParams]);

  // il motivo è quello del server (scopo `system_owner`); le parole nostre restano solo come riserva
  const why = (p: { role: string; excludedReason: string | null }) =>
    p.excludedReason ? lowerFirst(p.excludedReason.replace(/[.\s]+$/, '')) : p.role === 'auditor' ? t('un auditor non può essere responsabile di impieghi') : t('il server la escluderebbe');
  const options = (people.data ?? []).filter((p) => p.id !== ownerId);
  const chosen = options.find((p) => p.id === to);
  return (
    <>
      <button type="button" className="link-btn small" onClick={() => { update.reset(); setTo(''); setOpen(true); }}>
        {t('Affida a un’altra persona')}
      </button>
      {done && <span className="small" role="status"> {done}</span>}
      {open && (
        <RationaleDialog
          title={t('Affida «{name}» a un’altra persona', { name: shortName })}
          description={
            <>
              {t('Oggi il responsabile è {name}.', { name: ownerName ?? t('nessuno') })}{' '}
              {draft
                ? t('L’impiego è in bozza: il cambio vale subito.')
                : t('Il cambio è una proposta: lo conferma Compliance o il CAIO, una persona diversa da te. Fino ad allora il responsabile resta quello di oggi.')}{' '}
              {t('Il nuovo responsabile riceve le attività dell’impiego e ne risponde da quel momento.')}
            </>
          }
          confirmLabel={draft ? t('Affida') : t('Proponi il cambio')}
          pending={update.isPending}
          serverError={update.error ? errorMessage(update.error) : null}
          validateExtra={() => (!to ? t('Scegli la persona a cui affidare l’impiego.') : chosen?.excluded ? t('Non si può: {why}.', { why: why(chosen) }) : null)}
          onSubmit={(rationale) =>
            update.mutate(
              { ownerId: to, rationale },
              {
                onSuccess: (r) => {
                  setDone(
                    r.declaration
                      ? t('Proposta registrata: «{name}» passa a {to} quando la conferma {who}. Ti avvisiamo quando decide.', { name: shortName, to: chosen?.name ?? t('la persona scelta'), who: r.declaration.confirmerName ?? t('Compliance o il CAIO') })
                      : t('Fatto: ora il responsabile di «{name}» è {to}.', { name: shortName, to: chosen?.name ?? t('la persona scelta') }),
                  );
                  setOpen(false);
                },
              },
            )
          }
          onClose={() => setOpen(false)}
        >
          <div className="field">
            <label htmlFor={id} className="field__label">{t('Nuovo responsabile')}</label>
            <select id={id} className="select" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">{people.isPending ? t('Sto leggendo le persone…') : t('Scegli…')}</option>
              {options.map((p) => (
                <option key={p.id} value={p.id} disabled={p.excluded}>
                  {p.name}
                  {p.jobTitle ? ` · ${p.jobTitle}` : ''}
                  {p.excluded ? ` ${t('(non può: {why})', { why: why(p) })}` : ''}
                </option>
              ))}
            </select>
            <span className="field__hint">
              {tx('Non può esserlo un auditor, né chi verifica questo impiego in una verifica aperta o in programma. Se la persona non c’è, invitala da <link>Utenti e accessi</link> (lo fa l’amministratore).', { link: (c) => <Link to="/utenti">{c}</Link> })}
            </span>
          </div>
        </RationaleDialog>
      )}
    </>
  );
}
