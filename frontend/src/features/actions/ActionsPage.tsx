import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { mediumDate } from '../../lib/format';
import { useActions, type ActionFilter } from '../../api/incidents';
import { useMe } from '../../api/hooks';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { ActionRow } from '../incidents/IncidentActionsSection';
import { ACTION_STATUS_TEXT } from '../incidents/incidentText';
import { StatusHeader } from '../../components/StatusHeader';
import type { ActionListItem } from '../../api/incidents';
import { t, tp } from '../../i18n';

/** Che cosa tocca a chi guarda su una riga, e che cosa succede dopo. */
function turnOf(a: ActionListItem, tab: ActionFilter) {
  if (tab === 'to_verify' && a.status === 'declared_done')
    return { what: t('controllare che abbia funzionato'), after: a.whatHappensNext ?? t('se va bene l’azione si chiude, altrimenti torna a chi l’ha eseguita'), verb: t('Verifica') };
  if (tab === 'mine' && a.status === 'open')
    return {
      what: t('eseguirla e dichiararla eseguita'),
      // 0.10.0: il «dopo» dal server; il testo qui sotto è la riserva
      after: a.whatHappensNext ?? (a.verifierName ? t('{name} controlla che abbia funzionato', { name: a.verifierName }) : t('una persona senza legami controlla che abbia funzionato')),
      verb: t('Apri'),
    };
  return undefined;
}

const FINISHED = ['closed', 'withdrawn', 'risk_accepted', 'not_pertinent'];

const TABS: { key: ActionFilter; label: string; empty: string; hint: string }[] = [
  { key: 'mine', label: t('Da fare da me'), empty: t('Nessuna azione da fare per te.'), hint: t('Quando ti assegnano un’azione la trovi qui e in «Le mie attività».') },
  { key: 'to_verify', label: t('Da verificare da me'), empty: t('Nessuna azione da verificare.'), hint: t('Qui arrivano le azioni dichiarate eseguite di cui sei il verificatore.') },
  { key: 'all', label: t('Tutte'), empty: t('Nessuna azione registrata.'), hint: t('Le azioni nascono dagli incidenti (e, più avanti, da verifiche e decisioni del vertice).') },
];

/** Registro unico delle azioni (§7.10): chi, entro quando, chi verifica, stato. */
export function ActionsPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('vista');
  const tab: ActionFilter = raw === 'to_verify' || raw === 'all' ? raw : 'mine';
  const [status, setStatus] = useState('');
  const q = useActions(tab, tab === 'all' && status ? { status } as Record<string, string> : {});
  const mine = useActions('mine');
  const me = useMe();
  const toVerify = useActions('to_verify');
  // «Da fare da me» dal server comprende anche le azioni già chiuse di cui sei responsabile: si contano solo quelle aperte
  const isDone = (a: ActionListItem) => FINISHED.includes(a.status);
  const counts: Partial<Record<ActionFilter, number>> = { mine: mine.data?.filter((a) => !isDone(a)).length, to_verify: toVerify.data?.length };
  const cur = TABS.find((x) => x.key === tab)!;
  const items = q.data ?? [];
  const fold = tab === 'mine' || (tab === 'all' && !status);
  const active = fold ? items.filter((a) => !isDone(a)) : items;
  const finished = fold ? items.filter(isDone) : [];

  return (
    <div className="inc-page">
      {(() => {
        const byDue = (a: { dueDate?: string | null }, b: { dueDate?: string | null }) => String(a.dueDate).localeCompare(String(b.dueDate));
        // 0.9.9: «da fare da me» comprende le azioni di cui sei responsabile, quelle in cui un'attività aperta aspetta te
        // (rilievo da decidere, riesame al terzo rinvio) e quelle dichiarate eseguite di cui sei il verificatore nominato
        const meId = me.data?.id ?? null;
        const all = mine.data ?? [];
        const owned = (a: (typeof all)[number]) => !!meId && a.ownerId === meId;
        const todo = all.filter((a) => owned(a) && (a.status === 'open' || a.status === 'under_review')).sort(byDue);
        const decide = all.filter((a) => a.status === 'awaiting_decision' || (a.status === 'under_review' && !owned(a))).sort(byDue);
        const waiting = all.filter((a) => owned(a) && a.status === 'declared_done');
        const verify = [...(toVerify.data ?? []), ...all.filter((a) => a.status === 'declared_done' && !!meId && a.verifierId === meId)].filter(
          (a, i, arr) => arr.findIndex((x) => x.id === a.id) === i,
        );
        const loading = mine.isPending || toVerify.isPending || me.isPending;
        const first = verify[0] ?? decide[0] ?? todo[0];
        const status = loading
          ? t('Sto leggendo le azioni…')
          : todo.length + verify.length + decide.length === 0
            ? waiting.length
              ? tp('La tua azione aspetta la verifica di un’altra persona.|{count} tue azioni aspettano la verifica di un’altra persona.', waiting.length)
              : t('Non hai azioni da eseguire né da verificare.')
            : (() => {
                const parts = [
                  (() => {
                    const f = decide.filter((a) => a.status === 'awaiting_decision').length;
                    const r = decide.length - f;
                    return [f ? tp('un rilievo da decidere|{count} rilievi da decidere', f) : null, r ? tp('un riesame da decidere|{count} riesami da decidere', r) : null].filter(Boolean).join(', ') || null;
                  })(),
                  todo.length ? `${tp('un’azione da eseguire|{count} azioni da eseguire', todo.length)}${todo[0].dueDate ? t(' (la prima entro il {date})', { date: mediumDate(todo[0].dueDate) }) : ''}` : null,
                  verify.length ? tp('una da verificare|{count} da verificare', verify.length) : null,
                ].filter(Boolean) as string[];
                return t('Hai {list}.', { list: parts.length > 1 ? `${parts.slice(0, -1).join(', ')}${t(' e ')}${parts[parts.length - 1]}` : parts[0] });
              })();
        // l'intestazione dice anche che cosa mostra la scheda aperta
        const tabLine =
          tab === 'to_verify'
            ? loading ? '' : verify.length ? tp('In questa scheda: un’azione dichiarata eseguita aspetta il tuo controllo.|In questa scheda: {count} azioni dichiarate eseguite aspettano il tuo controllo.', verify.length) : t('In questa scheda: nessuna azione aspetta il tuo controllo.')
            : tab === 'all'
              ? t('In questa scheda: tutte le azioni dell’organizzazione{n}, anche quelle di altri e quelle chiuse.', { n: q.data ? ` (${q.data.length})` : '' })
              : '';
        return (
          <StatusHeader
            title={t('Azioni')}
            status={tabLine ? `${tabLine} ${status}` : status}
            actor={
              first
                ? { who: 'you', does: verify[0] ? t('controllare che «{title}» abbia funzionato', { title: verify[0].title }) : decide[0] ? t('decidere su «{title}»', { title: decide[0].title }) : t('eseguire «{title}»', { title: todo[0].title }) }
                : { who: 'none', label: t('Niente da fare per te'), meanwhile: waiting.length ? t('quando la verifica è fatta ti avvisiamo.') : t('quando ti assegnano un’azione ti avvisiamo.') }
            }
            action={
              first ? (
                <Link className="btn btn--primary btn--cta" to={`/azioni/${first.id}`}>
                  {verify[0] ? t('Verifica') : decide[0] ? t('Apri la decisione') : t('Apri la più urgente')}
                </Link>
              ) : undefined
            }
          >
            <p className="small muted">{t('Un solo posto per tutto ciò che va fatto e verificato: chi la esegue, entro quando, chi controlla che abbia funzionato.')}</p>
          </StatusHeader>
        );
      })()}

      <div className="segmented" role="group" aria-label={t('Quali azioni')}>
        {TABS.map((tb) => (
          <button
            key={tb.key}
            type="button"
            className="segmented__btn"
            aria-pressed={tab === tb.key}
            onClick={() => {
              const next = new URLSearchParams(params);
              if (tb.key === 'mine') next.delete('vista');
              else next.set('vista', tb.key);
              setParams(next);
            }}
          >
            {tb.label}
            {counts[tb.key] !== undefined && ` · ${counts[tb.key]}`}
          </button>
        ))}
      </div>

      {tab === 'all' && (
        <details className="collapsible">
          <summary>{t('Filtri')}</summary>
          <label className="field">
            <span className="field__label">{t('Stato')}</span>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t('Tutti')}</option>
              {Object.entries(ACTION_STATUS_TEXT).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
        </details>
      )}

      {q.isPending ? (
        <Loading label={t('Caricamento delle azioni…')} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={cur.empty}>{cur.hint}</EmptyState>
      ) : (
        <>
          {active.length > 0 ? (
            <ul className="act-list" aria-label={cur.label}>
              {active.map((a) => (
                <ActionRow key={a.id} a={a} turn={turnOf(a, tab)} />
              ))}
            </ul>
          ) : (
            <EmptyState title={cur.empty}>{cur.hint}</EmptyState>
          )}
          {finished.length > 0 && (
            <details className="collapsible">
              <summary>{t('Chiuse o non più da fare ({n})', { n: finished.length })}</summary>
              <ul className="act-list">
                {finished.map((a) => (
                  <ActionRow key={a.id} a={a} />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}
