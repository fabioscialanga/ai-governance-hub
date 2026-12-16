import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Term } from '../../components/Term';
import { StatusHeader } from '../../components/StatusHeader';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { type SystemFilters, useApplications, useMe, useShortNameOf, useSystems, useTasks } from '../../api/hooks';
import { RiskTag } from '../../components/RiskTag';
import type { SystemListItem, TaskListItem } from '../../api/types';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { daysUntil, mediumDate, onDate, STATUS_LABEL, statusLabel } from '../../lib/format';
import { CATEGORY_VS_RISK, USE_VS_APP } from '../../lib/vocabulary';
import { useVocabulary } from '../../lib/useVocabulary';
import { NewSystemDialog } from './NewSystemDialog';
import { useWizardAccess } from '../wizard/wizardAccess';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const RISK_OPTIONS = [
  { value: 'high', label: t('Alto') },
  { value: 'medium', label: t('Medio') },
  { value: 'low', label: t('Basso') },
];

/** Obblighi in parole: "2 da sistemare", "1 da chiarire", "tutti in regola". */
function ObligationsCell({ c, id }: { c: SystemListItem['compliance']; id: string }) {
  if (!c || c.total === 0) return <span className="muted">{t('da calcolare')}</span>;
  const missing = c.broken - c.undetermined;
  const parts: ReactNode[] = [];
  if (missing > 0) parts.push(<span key="m" className="proof proof--missing">{t('{n} da sistemare', { n: missing })}</span>);
  if (c.undetermined > 0) parts.push(<span key="u" className="proof proof--ask">{t('{n} da chiarire', { n: c.undetermined })}</span>);
  if (parts.length === 0 && c.inReview > 0) parts.push(<span key="r" className="proof">{t('{n} in verifica', { n: c.inReview })}</span>);
  if (parts.length === 0) parts.push(<span key="o" className="proof proof--ok">{t('tutti in regola')}</span>);
  const something = missing > 0 || c.undetermined > 0 || c.inReview > 0;
  return (
    <span className="obl-cell">
      {something ? (
        <Link to={`/sistemi/${id}?sezione=manca`} className="obl-cell__link">
          {parts}
          <span className="sr-only">{t(': apri che cosa manca')}</span>
        </Link>
      ) : (
        parts
      )}
      <span className="small muted">{t('{n} obblighi in vigore', { n: c.total - c.notDue })}</span>
    </span>
  );
}

/** «Che cosa aspetta te»: le attività di chi guarda, impiego per impiego, con il pulsante per farle. */
function WaitingForYou({ tasks, systems }: { tasks: TaskListItem[]; systems: SystemListItem[] }) {
  const sn = useShortNameOf();
  const mine = tasks.filter((x) => x.systemId && systems.some((s) => s.id === x.systemId));
  // una classificazione che è già un passo tuo qui sopra non si ripete
  const proposed = systems.filter((s) => s.aiActClassStatus === 'proposed' && !mine.some((x) => x.systemId === s.id));
  if (mine.length === 0 && proposed.length === 0) {
    return (
      <section className="card reg-you reg-you--calm" aria-labelledby="reg-you-h">
        <h2 id="reg-you-h" className="card__title">{t('Niente aspetta te sugli impieghi')}</h2>
        <p className="small" style={{ margin: 0 }}>{t('Qui sotto c’è il registro completo: apri un impiego per vedere a che punto è.')}</p>
      </section>
    );
  }
  // un gruppo per impiego, nell'ordine delle attività; al più sei righe in tutto
  const shown = mine.slice(0, 6);
  const groups: { id: string; name: string; tasks: TaskListItem[] }[] = [];
  for (const x of shown) {
    const g = groups.find((y) => y.id === x.systemId);
    if (g) g.tasks.push(x);
    else groups.push({ id: x.systemId!, name: sn(x.systemId, x.systemName, x.systemShortName), tasks: [x] });
  }
  // il titolo conta gli impieghi di tutte le attività, non solo di quelle mostrate
  const allSystems = new Set(mine.map((x) => x.systemId)).size;
  // scadenza su una riga sua, sotto il titolo: in rosso se è già passata
  const due = (x: TaskListItem) => {
    if (!x.dueDate) return null;
    const d = daysUntil(x.dueDate);
    const late = d !== null && d < 0;
    return { late, text: late ? t('scaduta {date}', { date: onDate(x.dueDate) }) : t('entro {date}', { date: onDate(x.dueDate) }) };
  };
  return (
    <section className="card reg-you" aria-labelledby="reg-you-h">
      {mine.length > 0 && (
        // UX-18: il gruppo si richiude; il titolo, con il conteggio, resta visibile
        <details className="reg-you__fold" open>
          <summary>
          {/* UX-17: due totali calcolati a parte (attività e impieghi); il nome dell'impiego non si ripete nel suo gruppo */}
          <h2 id="reg-you-h" className="card__title">
            {allSystems === 1
              ? tp('{name} · {count} attività|{name} · {count} attività', mine.length, { name: groups[0].name })
              : t('{tasks} su {systems}', { tasks: tp('{count} attività|{count} attività', mine.length), systems: tp('{count} impiego|{count} impieghi', allSystems) })}
          </h2>
          </summary>
          {groups.map((g) => (
            <div key={g.id} className="reg-you__group">
              {groups.length > 1 && <h3 className="chain-group-title">{g.name}</h3>}
              <ul className="reg-you__list" aria-label={groups.length > 1 ? g.name : undefined}>
                {g.tasks.map((x) => (
                  <li key={x.id}>
                    <span className="reg-you__text">
                      <span className="reg-you__what">{(x.summaryTitle ?? x.title).replace(/\s*\b[A-Z]{2,5}-\d{4}-\d+\b/g, '').replace(/\s+([:·,])/g, '$1').replace(/^[·:\s]+/, '')}</span>
                      {due(x) && (
                        <span className={`reg-you__when${due(x)!.late ? ' reg-you__when--late' : ''}`}>
                          <span className="reg-you__sep"> · </span>{due(x)!.text}
                        </span>
                      )}
                    </span>
                    <Link className="btn btn--sm btn--outline-blue" to={`/attivita/${x.id}`}>
                      {t('Apri')}<span className="sr-only"> {t('{what}, su {name}', { what: x.summaryTitle ?? x.title, name: g.name })}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {mine.length > 6 && (
            <p className="small" style={{ margin: 0 }}>
              {tp('E un’altra|E altre {count}', mine.length - 6)}: <Link to="/attivita">{t('le trovi in «Le mie attività»')}</Link>.
            </p>
          )}
        </details>
      )}
      {proposed.length > 0 && (
        <div className="reg-you__proposed">
          <h3 className="chain-group-title" id={mine.length ? undefined : 'reg-you-h'}>
            {t('Classificazione da confermare ({n})', { n: proposed.length })}
          </h3>
          <p className="small muted" style={{ margin: 0 }}>
            {t('Il rischio per la legge è stato proposto (spesso dal Wizard) ma Compliance non l’ha ancora confermato: intanto valgono gli obblighi del caso più prudente.')}
          </p>
          <ul className="reg-you__list">
            {proposed.map((s) => (
              <li key={s.id}>
                <span className="reg-you__text">
                  <Link className="reg-you__what" to={`/sistemi/${s.id}`} title={s.shortName !== s.name ? s.name : undefined}>{s.shortName}</Link>{' '}
                  <span className="reg-you__when"><span className="reg-you__sep">· </span>{statusLabel(s.status)} · {t('responsabile {name}', { name: s.ownerName ?? t('non assegnato') })}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export function RegistryPage() {
  const voc = useVocabulary();
  const wizard = useWizardAccess();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const ids = { risk: useId(), status: useId(), owner: useId(), q: useId(), cat: useId(), app: useId() };

  const filters: SystemFilters = {
    risk: params.get('rischio') ?? '',
    status: params.get('stato') ?? '',
    category: params.get('categoria') ?? '',
    applicationId: params.get('applicativo') ?? '',
    ownerId: params.get('owner') ?? '',
    q: params.get('q') ?? '',
  };
  const [search, setSearch] = useState(filters.q ?? '');

  // Ricerca con un breve ritardo per non interrogare il server a ogni tasto.
  useEffect(() => {
    const h = window.setTimeout(() => {
      if ((params.get('q') ?? '') !== search.trim()) update('q', search.trim());
    }, 300);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const list = useSystems(filters);
  const all = useSystems({});
  const apps = useApplications();
  const owners = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of all.data ?? []) if (s.ownerId) m.set(s.ownerId, s.ownerName ?? s.ownerId);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], locale()));
  }, [all.data]);

  const tasks = useTasks('todo');
  const me = useMe();
  const creating = params.get('nuovo') === '1';
  const moreFilters = !!(filters.category || filters.risk || filters.applicationId || filters.ownerId);
  const hasFilters = Object.values(filters).some(Boolean);
  const resetFilters = () => {
    setSearch('');
    setParams(new URLSearchParams(), { replace: true });
  };
  const rows = list.data ?? [];
  const mineOnSystems = (tasks.data ?? []).filter((t) => t.systemId && (all.data ?? []).some((x) => x.id === t.systemId));
  const myOnSystems = mineOnSystems.length;
  // come nella Dashboard: la prima cosa concreta da fare, con il suo pulsante (non «fai i passi elencati»)
  const first = mineOnSystems[0] ?? null;

  return (
    <>
      <StatusHeader
        title={t('Impieghi AI')}
        status={
          all.data
            ? all.data.length === 1
              ? tx('Un <term>impiego dell’AI</term> è registrato nell’organizzazione. Apri un impiego per vedere che cosa manca e chi deve intervenire.', { term: (c) => <Term k="impiego">{c}</Term> })
              : tx('{count} <term>impieghi dell’AI</term> sono registrati nell’organizzazione. Apri un impiego per vedere che cosa manca e chi deve intervenire.', { count: all.data.length, term: (c) => <Term k="impiego">{c}</Term> })
            : t('Tutti gli usi dell’AI nell’organizzazione. Apri un impiego per vedere che cosa manca e chi deve intervenire.')
        }
        actor={
          // il compito si dice una volta sola, nella lista «Tocca a te» qui sotto: l'intestazione dà solo il riassunto
          first
            ? { who: 'none', label: tp('Un’attività aspetta te: è nell’elenco qui sotto|{count} attività aspettano te: sono nell’elenco qui sotto', myOnSystems) }
            : { who: 'none', label: t('Niente aspetta te sugli impieghi'), meanwhile: wizard?.canStart ? t('se c’è un progetto nuovo, raccontalo al Wizard.') : t('apri un impiego per vedere a che punto è.') }
        }
        action={
          wizard?.canStart ? (
            <Link className={`btn ${first ? 'btn--outline-blue' : 'btn--primary btn--cta'}`} to="/wizard">
              {t('Nuovo progetto con il Wizard')}
            </Link>
          ) : (
            <button type="button" className="btn" onClick={() => update('nuovo', '1')}>
              {t('Registra un impiego')}
            </button>
          )
        }
      >
        {wizard?.canStart && (
          <p className="small">
            {t('Conosci già tutti i dati?')} <button type="button" className="link-btn" onClick={() => update('nuovo', '1')}>{t('Inserimento manuale')}</button>
            {first ? '.' : t('; il Wizard è la via consigliata perché fa le domande giuste.')}
          </p>
        )}
        {/* UX-18: anche con attività urgenti la ricerca nel registro è a un passo */}
        {all.data && all.data.length > 0 && (
          <p className="small">
            <button type="button" className="link-btn" onClick={() => document.getElementById(ids.q)?.focus()}>
              {t('Vai al registro · {count}', { count: all.data.length })}
            </button>
          </p>
        )}
      </StatusHeader>
      {all.data && tasks.data && me.data && <WaitingForYou tasks={tasks.data} systems={all.data} />}
      <details className="collapsible explainer">
        <summary>{t('Impiego, applicativo, categoria e rischio: che differenza c’è?')}</summary>
        <p className="explain">{USE_VS_APP}</p>
        <p className="explain">{CATEGORY_VS_RISK}</p>
      </details>

      <form className="filters card" role="search" aria-label={t('Filtra il registro')} onSubmit={(e) => e.preventDefault()}>
        <div className="field filters__q">
          <label htmlFor={ids.q} className="field__label">{t('Cerca')}</label>
          <input
            id={ids.q}
            className="input"
            type="search"
            placeholder={t('Nome, codice o fornitore')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={ids.status} className="field__label">{t('Stato')}</label>
          <select id={ids.status} className="select" value={filters.status} onChange={(e) => update('stato', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {Object.entries(STATUS_LABEL).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </div>
        <details className="filters__more" open={moreFilters || undefined}>
          <summary>{t('Altri filtri: rischio, applicativo, responsabile')}</summary>
          <div className="filters__more-body">
        <div className="field">
          <label htmlFor={ids.cat} className="field__label">{t('Categoria AI Act')}</label>
          <select id={ids.cat} className="select" value={filters.category} onChange={(e) => update('categoria', e.target.value)}>
            <option value="">{t('Tutte')}</option>
            {voc.categoryOptions.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.risk} className="field__label">{t('Rischio organizzativo')}</label>
          <select id={ids.risk} className="select" value={filters.risk} onChange={(e) => update('rischio', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {RISK_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.app} className="field__label">{t('Applicativo')}</label>
          <select id={ids.app} className="select" value={filters.applicationId} onChange={(e) => update('applicativo', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {(apps.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.owner} className="field__label">{t('Responsabile')}</label>
          <select id={ids.owner} className="select" value={filters.ownerId} onChange={(e) => update('owner', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {owners.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        </div>
          </div>
        </details>
        {hasFilters && (
          <button
            type="button"
            className="btn filters__reset"
            onClick={resetFilters}
          >
            {t('Azzera i filtri')}
          </button>
        )}
      </form>

      <section aria-labelledby="reg-title" className="card registry">
        <div className="registry__head">
          <h2 id="reg-title" className="card__title">{t('Registro')}</h2>
          {list.data && (
            <span className="muted" role="status" aria-live="polite">
              {tp('{count} impiego|{count} impieghi', rows.length)}
              {hasFilters ? t(' con i filtri attivi') : ''}
              {list.isFetching ? t(' · aggiornamento…') : ''}
            </span>
          )}
        </div>
        {list.isPending ? (
          <Loading label={t('Caricamento del registro…')} lines={6} />
        ) : list.isError ? (
          // UX-31: «Riprova» ricarica con gli stessi filtri (stanno nell'indirizzo)
          <ErrorState error={list.error} title={t('Impossibile caricare il registro.')} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title={hasFilters ? t('Nessun risultato per questi filtri.') : t('Il registro è vuoto.')}>
            {hasFilters ? (
              <>
                {t('Prova ad allargare la ricerca.')}{' '}
                <button type="button" className="link-btn" onClick={resetFilters}>{t('Azzera i filtri')}</button>
              </>
            ) : wizard?.canStart ? t('Il modo più semplice per aggiungere il primo uso dell’AI è raccontarlo al Wizard.') : t('Usa «Registra un impiego» per aggiungere il primo uso dell’AI.')}
            {!hasFilters && wizard?.canStart && (
              <div style={{ marginTop: 10 }}>
                <Link className="btn btn--primary btn--cta" to="/wizard">
                  {t('Racconta il primo progetto')}
                </Link>
              </div>
            )}
          </EmptyState>
        ) : (
          <div className="scroll-x" tabIndex={0} role="region" aria-label={t('Tabella degli impieghi, scorrevole in orizzontale')}>
            <table className="table table--stack">
              <caption className="sr-only">{t('Impieghi dell’AI censiti')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('Impiego')}</th>
                  <th scope="col">{t('Rischio per la legge (AI Act)')}</th>
                  <th scope="col">{t('Rischio per noi')}</th>
                  <th scope="col">{t('Stato')}</th>
                  <th scope="col">{t('Che cosa manca')}</th>
                  <th scope="col">{t('Responsabile')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">
                      <Link to={`/sistemi/${s.id}`} title={s.shortName !== s.name ? s.name : undefined}>{s.shortName}</Link>
                      {s.applicationName && (
                        <div className="small muted" style={{ fontWeight: 400 }}>
                          {t('in {app}', { app: s.applicationName })}
                        </div>
                      )}
                    </th>
                    <td data-label={t('Rischio per la legge')}>
                      {voc.aiActCategoryLabel(s.aiActCategory, s.aiActClassStatus)}
                      <div className="small muted">{t('ruolo: {roles}', { roles: voc.rolesLabel(s.aiActRoles) })}</div>
                    </td>
                    <td data-label={t('Rischio per noi')}><RiskTag level={s.riskLevel} /></td>
                    <td data-label={t('Stato')}>
                      {statusLabel(s.status)}
                      {s.status === 'pilot' && s.pilotEndsOn && <div className="small muted">{t('fino al {date}', { date: mediumDate(s.pilotEndsOn) })}</div>}
                    </td>
                    <td data-label={t('Che cosa manca')}>
                      <ObligationsCell c={s.compliance} id={s.id} />
                    </td>
                    <td data-label={t('Responsabile')}>{s.ownerName ?? <span className="muted">{t('non assegnato')}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {creating && (
        <NewSystemDialog onClose={() => update('nuovo', '')} onCreated={(id, pending) => navigate(`/sistemi/${id}`, { state: { justCreated: true, pending } })} />
      )}
    </>
  );
}
