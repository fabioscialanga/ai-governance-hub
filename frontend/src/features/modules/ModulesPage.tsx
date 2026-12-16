import { useState } from 'react';
import { Term } from '../../components/Term';
import { StatusHeader } from '../../components/StatusHeader';
import { ApiError, errorMessage } from '../../api/client';
import { useMe, useModules, useSetModule } from '../../api/hooks';
import type { Module } from '../../api/types';
import { RationaleDialog } from '../../components/RationaleDialog';
import { ErrorState, Loading } from '../../components/States';
import { mediumDate } from '../../lib/format';
import { MODULE_TEXT } from '../../lib/vocabulary';
import { useSession } from '../../session/SessionContext';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

function moduleError(err: unknown) {
  if (err instanceof ApiError) {
    if (err.code === 'MODULE_CHANGE_NOT_PENDING') return errorMessage(err);
    if (err.code === 'MODULE_ALWAYS_ON') return t('Questo presidio è la base della piattaforma e resta sempre attivo.');
    if (err.status === 403) return t('Solo il CAIO può attivare o disattivare i presidi.');
  }
  return errorMessage(err);
}

/** Pagina per il CAIO: quali presidi sono attivi, a che cosa servono, attivarli o disattivarli. */
export function ModulesPage() {
  const me = useMe();
  const modules = useModules();
  const setModule = useSetModule();
  const [pending, setPending] = useState<(Module & { withdraw?: boolean }) | null>(null);
  const { users } = useSession();
  const userName = (id: string | null) => users.find((u) => u.id === id)?.name ?? t('un collega');
  const [done, setDone] = useState('');

  if (me.isPending || modules.isPending) return <Loading lines={5} label={t('Caricamento dei presidi…')} />;
  if (modules.isError) return <ErrorState error={modules.error} onRetry={() => void modules.refetch()} />;
  const isCaio = me.data?.role === 'caio';
  const list = modules.data ?? [];
  const optional = list.filter((m) => !m.alwaysOn);
  const base = list.filter((m) => m.alwaysOn);

  const card = (m: Module) => {
    const text = MODULE_TEXT[m.key];
    return (
      <li key={m.key} className={`module${m.active ? ' module--on' : ''}`}>
        <div className="module__main">
          <h3 className="module__title">{text?.label ?? m.label}</h3>
          <p className="module__purpose">{text?.purpose ?? m.description}</p>
          {m.requiresSecondApproval && m.active && !m.pendingChange && (
            <p className="small" style={{ margin: '0 0 4px' }}>
              {t('Spegnerlo nasconde attività di controllo: per questo serve la conferma di una seconda persona (Compliance o un altro CAIO).')}
            </p>
          )}
          {m.activationRequiresSecondApproval && !m.active && !m.pendingChange && (
            <p className="small" style={{ margin: '0 0 4px' }}>
              {t('Accenderlo assegna attività a più persone e cambia il punteggio di governo: per questo serve la conferma di una seconda persona (Compliance o un altro CAIO).')}
            </p>
          )}
          {m.pendingChange && (
            <p className="pending-tag" style={{ margin: '0 0 4px' }}>
              {m.pendingChange.active ? t('Attivazione richiesta da {name}', { name: m.pendingChange.requestedByName ?? userName(m.pendingChange.requestedBy) }) : t('Disattivazione richiesta da {name}', { name: m.pendingChange.requestedByName ?? userName(m.pendingChange.requestedBy) })}
              {m.pendingChange.requestedAt ? t(' il {date}', { date: mediumDate(m.pendingChange.requestedAt) }) : ''}{m.active ? t(': in attesa della conferma di una seconda persona. Intanto il presidio resta attivo.') : t(': in attesa della conferma di una seconda persona. Intanto il presidio resta spento.')}
            </p>
          )}
          <p className="small muted" style={{ margin: 0 }}>
            {m.alwaysOn ? t('Sempre attivo: è la base della piattaforma.') : m.active ? t('Attivo') : t('Non attivo')}
            {!m.alwaysOn && m.changedAt ? ` · ${t('ultima modifica il {date}', { date: mediumDate(m.changedAt) })}` : ''}
          </p>
        </div>
        {!m.alwaysOn && isCaio && m.pendingChange && m.pendingChange.requestedBy === me.data?.id && (
          <button
            type="button"
            className="btn"
            aria-label={t('Ritira la richiesta su {name}', { name: text?.label ?? m.label })}
            onClick={() => {
              setModule.reset();
              setPending({ ...m, withdraw: true });
            }}
          >
            {t('Ritira la richiesta')}
          </button>
        )}
        {!m.alwaysOn && isCaio && !m.pendingChange && (
          <button
            type="button"
            className={m.active ? 'btn' : 'btn btn--outline-blue'}
            aria-label={m.active ? t('Disattiva {name}', { name: text?.label ?? m.label }) : t('Attiva {name}', { name: text?.label ?? m.label })}
            onClick={() => {
              setModule.reset();
              setPending(m);
            }}
          >
            {m.active ? t('Disattiva') : t('Attiva')}
          </button>
        )}
      </li>
    );
  };

  return (
    <>
      <StatusHeader
        title={t('Presidi attivi')}
        status={tx('Ogni <term>presidio</term> aggiunge un’area di lavoro (incidenti, fornitori, relazioni…). Attiva solo quelli che vi servono: ciò che non è attivo non compare nei menu né tra le attività.', { term: (c) => <Term k="presidio">{c}</Term> })}
        actor={
          isCaio
            ? { who: 'none', label: t('Decidi tu quali presidi attivare'), meanwhile: t('per attivarne o spegnerne uno usa il pulsante sulla sua riga: ti chiediamo il perché, che resta nella storia.'), meanwhileLabel: t('Come:') }
            : { who: 'none', label: t('Puoi vedere quali presidi sono attivi; solo il CAIO può cambiarli'), meanwhile: t('se te ne serve uno, chiedilo al CAIO.') }
        }
      />
      <div role="status" aria-live="polite" className="task-actions__announce">
        {done}
      </div>
      <section aria-labelledby="opt-h" className="card">
        <h2 id="opt-h" className="card__title">{t('Da attivare secondo le necessità')}</h2>
        <ul className="modules">{optional.map(card)}</ul>
      </section>
      <section aria-labelledby="base-h" className="card">
        <h2 id="base-h" className="card__title">{t('Sempre attivi')}</h2>
        <ul className="modules">{base.map(card)}</ul>
      </section>

      {pending && (
        <RationaleDialog
          title={
            pending.withdraw
              ? t('Ritira la richiesta su «{name}»', { name: MODULE_TEXT[pending.key]?.label ?? pending.label })
              : pending.active
                ? t('Disattiva «{name}»', { name: MODULE_TEXT[pending.key]?.label ?? pending.label })
                : t('Attiva «{name}»', { name: MODULE_TEXT[pending.key]?.label ?? pending.label })
          }
          description={
            pending.withdraw
              ? t('La richiesta viene annullata e la verifica assegnata alla seconda persona si chiude.')
              : pending.active && pending.requiresSecondApproval
                ? `${t('La richiesta va confermata da una seconda persona (Compliance o un altro CAIO): fino ad allora il presidio resta attivo. Dopo la conferma, le sue attività e i suoi percorsi spariranno da elenchi e dashboard (non vengono cancellati).')}${pending.key === 'change_management' ? t(' Fanno eccezione le verifiche di modifica rilevante già aperte: passano al registro e restano visibili e decidibili.') : ''}`
                : pending.active
                  ? t('Le attività e i percorsi di questo presidio spariranno da elenchi e dashboard (non vengono cancellati).')
                  : pending.activationRequiresSecondApproval
                    ? t('La richiesta va confermata da una seconda persona (Compliance o un altro CAIO): fino ad allora il presidio resta spento. Dopo la conferma, le sue attività e i suoi percorsi compariranno negli elenchi e nella dashboard.')
                    : t('Le sue attività e i suoi percorsi compariranno negli elenchi e nella dashboard.')
          }
          confirmLabel={
            pending.withdraw
              ? t('Ritira e registra')
              : pending.active
                ? pending.requiresSecondApproval ? t('Chiedi la disattivazione') : t('Disattiva e registra')
                : pending.activationRequiresSecondApproval ? t('Chiedi l’attivazione') : t('Attiva e registra')
          }
          danger={pending.active && !pending.withdraw}
          pending={setModule.isPending}
          serverError={setModule.isError ? moduleError(setModule.error) : undefined}
          onClose={() => setPending(null)}
          onSubmit={(rationale) => {
            const name = MODULE_TEXT[pending.key]?.label ?? pending.label;
            // Ritirare = rimandare lo stato corrente.
            const target = pending.withdraw ? pending.active : !pending.active;
            setModule.mutate(
              { key: pending.key, active: target, rationale },
              {
                onSuccess: (m) => {
                  const stays = (m?.active ?? pending.active) ? t('attivo') : t('spento');
                  setDone(
                    pending.withdraw
                      ? t('Richiesta su «{name}» ritirata.', { name })
                      : pending.pendingChange && m?.pendingChange?.taskId === pending.pendingChange.taskId
                        ? t('La richiesta su «{name}» era già in attesa: resta {stays} finché una seconda persona non conferma.', { name, stays })
                        : m?.pendingChange
                        ? t('Richiesta registrata: «{name}» resta {stays} finché una seconda persona non conferma {what}. La trova tra le sue attività.', { name, stays, what: m.pendingChange.active ? t('l’attivazione') : t('la disattivazione') })
                        : target ? t('«{name}» attivato.', { name }) : t('«{name}» disattivato.', { name }),
                  );
                  setPending(null);
                },
              },
            );
          }}
        />
      )}    </>
  );
}
