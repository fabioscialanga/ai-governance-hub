import { useState } from 'react';
import { Link } from 'react-router';
import { errorMessage } from '../../api/client';
import { useMe, useUpdateSystem } from '../../api/hooks';
import type { Declaration } from '../../api/types';
import { DeclarationSummary } from '../../components/DeclarationSummary';
import { RationaleDialog } from '../../components/RationaleDialog';
import { t, tc } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Corpo del PATCH che ritira la proposta: si rimandano i valori correnti dei campi dichiarati. */
export function withdrawBody(d: Declaration): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const profile: Record<string, unknown> = {};
  for (const c of d.changes) {
    if (c.field.startsWith('profile.')) profile[c.field.slice(8)] = c.before;
    else body[c.field] = c.before;
  }
  if (Object.keys(profile).length) body.profile = profile;
  return body;
}

/**
 * Dichiarazione in attesa di conferma: spiega che è registrata ma non vale ancora,
 * chi deve confermare e che cosa vale intanto. Chi l'ha fatta può ritirarla.
 */
export function PendingDeclarationCard({ systemId, d }: { systemId: string; d: Declaration }) {
  const me = useMe();
  const update = useUpdateSystem(systemId);
  const [withdrawing, setWithdrawing] = useState(false);
  const [done, setDone] = useState('');
  const mine = !!me.data && me.data.id === d.declaredBy;
  const toConfirm = !!me.data && !mine && me.data.name === d.confirmerName;

  return (
    <section className="pending-card" aria-labelledby="pend-h">
      <div className="pending-card__label">{t('In attesa di conferma')}</div>
      <h2 id="pend-h" className="card__title">
        {mine
          ? t('La tua dichiarazione aspetta la conferma di {name}', { name: d.confirmerName ?? t('un’altra persona') })
          : toConfirm
            ? t('{name} ha fatto una dichiarazione: tocca a te confermarla', { name: d.declaredByName ?? t('Un collega') })
            : t('{name} ha fatto una dichiarazione che aspetta la conferma di {who}', { name: d.declaredByName ?? t('Un collega'), who: d.confirmerName ?? t('un’altra persona') })}
      </h2>
      <p style={{ margin: 0 }}>
        {tx('È registrata ma <b>non vale ancora</b>: riduce o rinvia degli obblighi (o cambia ruolo, categoria, responsabile o durata della sperimentazione), quindi serve una seconda persona.', { b: (c) => <strong>{c}</strong> })}{' '}
        {d.changes.every((c) => c.before === null || c.before === undefined)
          ? t('Intanto valgono gli obblighi del caso più prudente, come se la risposta non ci fosse ancora.')
          : t('Intanto valgono le risposte e gli obblighi di prima.')}
      </p>
      <DeclarationSummary d={d} />
      <div className="proposal__actions">
        {toConfirm && d.taskId && (
          <Link className="btn btn--primary" to={`/attivita/${d.taskId}`}>
            {tc('revisione', 'Apri la verifica')}
          </Link>
        )}
        {mine && (
          <button type="button" className="btn" onClick={() => { update.reset(); setWithdrawing(true); }}>
            {t('Ritira la dichiarazione')}
          </button>
        )}
      </div>
      <div role="status" aria-live="polite" className="task-actions__announce">{done}</div>
      {withdrawing && (
        <RationaleDialog
          title={t('Ritira la dichiarazione')}
          description={t('Le risposte tornano quelle di prima e la verifica assegnata a chi doveva confermare si chiude.')}
          confirmLabel={t('Ritira e registra')}
          pending={update.isPending}
          serverError={update.isError ? errorMessage(update.error) : undefined}
          onClose={() => setWithdrawing(false)}
          onSubmit={(rationale) =>
            update.mutate(
              { ...withdrawBody(d), rationale },
              {
                onSuccess: () => {
                  setDone(t('Dichiarazione ritirata.'));
                  setWithdrawing(false);
                },
              },
            )
          }
        />
      )}
    </section>
  );
}
