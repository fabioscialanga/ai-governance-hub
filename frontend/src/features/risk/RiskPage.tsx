import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { usePortfolioCompliance } from '../../api/compliance';
import { useShortNameOf, useTasks } from '../../api/hooks';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { dayCountdown } from '../../lib/countdown';
import { longDate, mediumDate, statusLabel } from '../../lib/format';
import { useVocabulary } from '../../lib/useVocabulary';
import { CATEGORY_VS_RISK } from '../../lib/vocabulary';
import {
  GROUP_LABEL,
  RISK_GROUPS,
  RISK_TASK_CATEGORIES,
  RISK_TASK_MODULES,
  gapsOf,
  groupRisks,
  matrixOf,
  samePerson,
  systemRisks,
  todayIso,
  upcomingLaw,
  type Gap,
  type GroupSummary,
  type RiskGroupKey,
  type SystemRisk,
} from './riskModel';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { LawRef, canUpload, CellTag, CountChips, LegalNote, NudgeHint, Obligation, PartialNotice, ScopeNote, SourceNote, SystemLink, useRowUpload, type UploadTarget } from './RiskShared';

export interface TodoItem {
  key: string;
  title: string;
  sentence: string | null;
  to: string;
  action: string;
  dueDate: string | null;
  /** azione sulla riga stessa (es. aprire il caricamento di quel documento) al posto del collegamento */
  onAction?: () => void;
}

/** Destinazione di un caricamento dalla riga di uno scoperto (null = non è un documento da caricare). */
export function uploadTargetOf(g: Gap): UploadTarget | null {
  if (!g.row.control || !['no_evidence', 'rejected', 'expired'].includes(g.kind)) return null;
  return { systemId: g.system.id, systemName: g.system.shortName, control: { id: g.row.control.id, title: g.row.control.title }, what: g.row.requirement.title };
}

interface Viewer {
  name: string | null;
  id: string | null;
  role: string | null;
}

/** Che cosa può fare chi guarda su uno scoperto: un clic per agire, o una frase se tocca ad altri. */
function GapAction({ g, viewer, onUpload }: { g: Gap; viewer: Viewer; onUpload: (t: UploadTarget) => void }) {
  const target = uploadTargetOf(g);
  const mine = samePerson(g.who, viewer.name);
  const canAnswer = viewer.role === 'caio' || viewer.role === 'compliance' || (!!viewer.id && g.system.ownerId === viewer.id);
  if (g.kind === 'undetermined') {
    return canAnswer ? (
      <Link className="btn btn--sm btn--outline-blue" to={`/sistemi/${g.system.id}?rispondi=1`}>
        {t('Rispondi alle domande')}<span className="sr-only"> {t('su {name}', { name: g.system.shortName })}</span>
      </Link>
    ) : (
      <p className="small risk-tight">{t('Rispondono il responsabile dell’impiego o Compliance: tu non devi fare nulla.')}</p>
    );
  }
  if (g.kind === 'no_control') {
    return (
      <p className="small risk-tight">
        {t('La misura la stabilisce Compliance con il responsabile.')}{' '}
        <Link to={`/sistemi/${g.system.id}`}>{t('Apri gli obblighi di {name}', { name: g.system.shortName })}</Link>
      </p>
    );
  }
  if (!target) return null;
  const label = g.kind === 'no_evidence' ? t('Carica il documento') : t('Carica la nuova versione');
  if (mine) {
    return (
      <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => onUpload(target)}>
        {label}<span className="sr-only">: {g.row.requirement.title}, {g.system.shortName}</span>
      </button>
    );
  }
  return (
    <p className="small risk-tight">
      {t('Tu non devi fare nulla.')} <NudgeHint who={g.who} />{' '}
      {canUpload(viewer.role) && (
        <button type="button" className="link-btn small" onClick={() => onUpload(target)}>
          {t('Hai tu il documento? Caricalo al posto suo')}<span className="sr-only">: {g.row.requirement.title}, {g.system.shortName}</span>
        </button>
      )}
    </p>
  );
}

function TodoList({ items, label }: { items: TodoItem[]; label: string }) {
  const shown = items.slice(0, 6);
  return (
    <section className="inc-todo has-items" aria-labelledby="risk-todo-h">
      <h2 id="risk-todo-h" className="card__title">{label}</h2>
      <ul className="inc-list" aria-label={label}>
        {shown.map((it) => {
          const due = dayCountdown(it.dueDate);
          return (
            <li key={it.key} className="inc-row">
              {it.onAction ? (
                <button type="button" className="inc-row__link ovs-rowbtn" onClick={it.onAction} aria-label={`${it.title}: ${it.action}`}>
                  <span className="inc-row__title">{it.title}</span>
                  {it.sentence && <span className="ven-row__sentence">{it.sentence}</span>}
                  <span className="risk-row-action">{it.action}</span>
                </button>
              ) : (
                <Link to={it.to} className="inc-row__link" aria-label={`${it.title}: ${it.action}`}>
                  <span className="inc-row__title">{it.title}</span>
                  {it.sentence && <span className="ven-row__sentence">{it.sentence}</span>}
                  <span className="risk-row-action">{it.action}</span>
                </Link>
              )}
              {it.dueDate && due && <span className={`inc-row__due${due.overdue ? ' is-overdue' : due.urgent ? ' is-urgent' : ''}`}>{t('entro il {date}', { date: mediumDate(it.dueDate) })}</span>}
            </li>
          );
        })}
      </ul>
      {items.length > shown.length && (
        <p className="small" style={{ margin: '10px 0 0' }}>
          {tx('Altre {n} in <link>Le mie attività</link>.', { n: items.length - shown.length, link: (c) => <Link to="/attivita">{c}</Link> })}
        </p>
      )}
    </section>
  );
}

function GapCard({ g, viewer, onUpload }: { g: Gap; viewer: Viewer; onUpload: (t: UploadTarget) => void }) {
  return (
    <li className={`card risk-gap risk-gap--${g.group}`}>
      <div className="risk-gap__head">
        <SystemLink s={g.system} />
        <span className={`risk-level risk-level--${g.group}`}>{GROUP_LABEL[g.group]}</span>
      </div>
      <div className="risk-gap__req">
        <Obligation req={g.row.requirement} />
      </div>
      {!samePerson(g.who, viewer.name) && (
        <p className="risk-gap__next">
          <span className="risk-gap__label">{t('Prossimo passo:')}</span> {g.nextStep}
        </p>
      )}
      <p className="small risk-tight">
        <strong>{samePerson(g.who, viewer.name) ? t('Tocca a te: {what}', { what: `${g.nextStep.charAt(0).toLowerCase()}${g.nextStep.slice(1).replace(/\.$/, '')}` }) : g.who ? t('Tocca a {who}: tu non devi fare niente', { who: g.who }) : t('Nessuno indicato: lo assegna Compliance')}</strong>
        {g.row.gap?.dueDate ? ` · ${t('entro il {date}', { date: mediumDate(g.row.gap.dueDate) })}` : ''}
      </p>
      <GapAction g={g} viewer={viewer} onUpload={onUpload} />
    </li>
  );
}

function SystemCard({ r, categoryLabel }: { r: SystemRisk; categoryLabel: string }) {
  const s = r.system;
  const next = r.deadlines[0];
  return (
    <li className="risk-sys">
      <div className="risk-sys__head">
        <SystemLink s={s} />
        <span className="small muted">{statusLabel(s.status)}</span>
      </div>
      <div className="small muted">
        {categoryLabel}
        {s.ownerName ? ` · ${t('responsabile {name}', { name: s.ownerName })}` : ` · ${t('senza responsabile')}`}
      </div>
      <CountChips c={r.counts} />
      {next && (
        <div className="small risk-sys__deadline">
          {next.kind === 'law'
            ? t('Dal {date} vale anche {title}', { date: longDate(next.date), title: next.title })
            : next.kind === 'expiry'
              ? t('Il {date} scade la prova per {title}', { date: longDate(next.date), title: next.title })
              : t('Entro il {date}: {title}', { date: longDate(next.date), title: next.title })}
          {r.deadlines.length > 1 ? ` ${tp('(e altre {count} scadenze)|(e altre {count} scadenze)', r.deadlines.length - 1)}` : ''}
        </div>
      )}
      {r.fromSummary && <div className="small muted">{t('Numeri dal riepilogo del registro: il dettaglio non è stato letto.')}</div>}
    </li>
  );
}

function GroupSection({ g, categoryLabel }: { g: GroupSummary; categoryLabel: (r: SystemRisk) => string }) {
  const id = `risk-g-${g.key}`;
  return (
    <section className={`card risk-group risk-group--${g.key}`} aria-labelledby={id}>
      <div className="risk-group__head">
        <h3 id={id} className="risk-group__title">
          <span className={`risk-level risk-level--${g.key}`}>{g.label}</span>
          <span className="small muted"> {tp('{count} impiego|{count} impieghi', g.systems.length)}</span>
        </h3>
        <CountChips c={g.counts} compact />
      </div>
      <p className="small muted risk-tight">{g.hint}</p>
      <ul className="risk-sys-list">
        {g.systems.map((r) => (
          <SystemCard key={r.system.id} r={r} categoryLabel={categoryLabel(r)} />
        ))}
      </ul>
    </section>
  );
}

/** Quadro sintetico per il vertice: solo numeri per livello di rischio, senza dettaglio per impiego. */
function BoardSummary({ groups, total }: { groups: GroupSummary[]; total: number }) {
  return (
    <section className="card" aria-labelledby="risk-board-h">
      <h2 id="risk-board-h" className="card__title">{t('Il quadro d’insieme')}</h2>
      <p className="small muted risk-tight">{tp('Numeri per livello di rischio AI Act su {count} impiego. Il dettaglio per impiego lo seguono CAIO e Compliance.|Numeri per livello di rischio AI Act su {count} impieghi. Il dettaglio per impiego lo seguono CAIO e Compliance.', total)}</p>
      <ul className="risk-board">
        {groups.map((g) => (
          <li key={g.key} className={`risk-board__item risk-group--${g.key}`}>
            <span className={`risk-level risk-level--${g.key}`}>{g.label}</span>
            <span className="risk-board__n">{g.systems.length}</span>
            <span className="small">{tp('impiego|impieghi', g.systems.length)}{g.withUncovered > 0 ? t(', {n} con obblighi scoperti', { n: g.withUncovered }) : t(', nessuno con obblighi scoperti')}</span>
            <CountChips c={g.counts} compact />
          </li>
        ))}
      </ul>
    </section>
  );
}

const STATE_FILTERS = [
  { value: '', label: t('Tutti') },
  { value: 'scoperti', label: t('Con obblighi scoperti o da chiarire') },
  { value: 'regola', label: t('Senza scoperti') },
];

/**
 * «Rischio e conformità»: dove l'organizzazione è esposta e che cosa manca per essere a posto.
 * Si compone dalle catene degli impieghi (api/compliance.ts): funziona sul backend vero senza rotte nuove.
 */
export function RiskPage() {
  const sn = useShortNameOf();
  const voc = useVocabulary();
  const p = usePortfolioCompliance();
  const tasks = useTasks('todo');
  const [params, setParams] = useSearchParams();
  const [onlyOpen, setOnlyOpen] = useState(true);
  const ids = { level: useId(), state: useId(), owner: useId(), q: useId(), only: useId() };
  const upload = useRowUpload();
  const today = todayIso();

  const level = (params.get('livello') ?? '') as RiskGroupKey | '';
  const stateF = params.get('stato') ?? '';
  const ownerF = params.get('responsabile') ?? '';
  const q = (params.get('q') ?? '').trim().toLocaleLowerCase(locale());
  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const { data, scope, me } = p;
  const viewer: Viewer = { name: me?.name ?? null, id: me?.id ?? null, role: me?.role ?? null };
  const all = systemRisks(data.systems, data.chains, today);
  const filtered = all.filter(
    (r) =>
      (!level || r.group === level) &&
      (!ownerF || r.system.ownerId === ownerF) &&
      (!q || `${r.system.name} ${r.system.code} ${r.system.applicationName ?? ''}`.toLocaleLowerCase(locale()).includes(q)) &&
      (stateF === 'scoperti' ? r.counts.uncovered + r.counts.toClarify > 0 : stateF === 'regola' ? r.counts.uncovered + r.counts.toClarify === 0 : true),
  );
  const filteredSystems = filtered.map((r) => r.system);
  const groups = groupRisks(filtered);
  const allGroups = groupRisks(all);
  const gaps = gapsOf(filteredSystems, data.chains, today);
  const allGaps = gapsOf(data.systems, data.chains, today);
  // le cose affidate a chi guarda anche su impieghi di altri (il responsabile vede solo i suoi nel resto della pagina)
  const assignedGaps = gapsOf(data.allSystems, data.chains, today);
  const matrix = matrixOf(filteredSystems, data.chains);
  const law = upcomingLaw(filteredSystems, data.chains, today);
  const owners = [...new Map(data.systems.filter((s) => s.ownerId).map((s) => [s.ownerId!, s.ownerName ?? s.ownerId!])).entries()].sort((a, b) => a[1].localeCompare(b[1], locale()));
  const hasFilters = !!(level || stateF || ownerF || q);

  const todo: TodoItem[] = [
    ...(tasks.data ?? [])
      .filter((x) => (x.module && RISK_TASK_MODULES.has(x.module)) || (x.category && RISK_TASK_CATEGORIES.has(x.category)))
      .map((x) => ({ key: `t-${x.id}`, title: x.summaryTitle ?? x.title, sentence: x.systemName ? t('Impiego: {name}', { name: sn(x.systemId, x.systemName, x.systemShortName) }) : x.context, to: `/attivita/${x.id}`, action: t('Apri l’attività'), dueDate: x.dueDate })),
    ...assignedGaps
      .filter((g) => g.kind !== 'undetermined' && g.kind !== 'no_control' && samePerson(g.who, me?.name))
      .map((g) => {
        const target = uploadTargetOf(g);
        return {
          key: `g-${g.system.id}-${g.row.requirement.id}`,
          title: `${g.row.requirement.title} · ${g.system.shortName}`,
          sentence: g.nextStep,
          to: `/sistemi/${g.system.id}`,
          action: target ? (g.kind === 'no_evidence' ? t('Carica il documento') : t('Carica la nuova versione')) : t('Apri la scheda'),
          dueDate: g.row.gap?.dueDate ?? null,
          onAction: target ? () => upload.open(target) : undefined,
        };
      }),
  ];

  const header = (lead: string, cta?: { to: string; label: string; onClick?: () => void } | null, actor?: Actor) => (
    <StatusHeader
      title={t('Rischio e conformità')}
      status={lead}
      actor={actor ?? { who: 'none', label: t('Niente da fare per te qui'), meanwhile: t('ti avvisiamo quando un obbligo chiede un tuo passo.') }}
      action={cta &&
        (cta.onClick ? (
          <button type="button" className="btn btn--primary btn--cta" onClick={cta.onClick}>
            {cta.label}
          </button>
        ) : (
          <Link className="btn btn--primary btn--cta" to={cta.to}>
            {cta.label}
          </Link>
        ))}
    />
  );

  if (p.isPending) return <div className="inc-page risk-page">{header(t('Dove siamo esposti e che cosa manca per essere a posto.'))}<Loading label={t('Caricamento di rischi e obblighi…')} lines={6} /></div>;
  if (p.isError) return <div className="inc-page risk-page">{header(t('Dove siamo esposti e che cosa manca per essere a posto.'))}<ErrorState error={p.error} onRetry={p.refetch} /></div>;

  const total = all.reduce((n, r) => n + r.counts.uncovered, 0);
  const withUncovered = all.filter((r) => r.counts.uncovered > 0).length;
  const clarify = all.reduce((n, r) => n + r.counts.toClarify, 0);
  const inProgress = all.reduce((n, r) => n + r.counts.inProgress, 0);

  if (data.systems.length === 0) {
    return (
      <div className="inc-page risk-page">
        {header(t('Dove siamo esposti e che cosa manca per essere a posto.'))}
        <EmptyState title={scope.ownerId ? t('Non sei responsabile di nessun impiego.') : t('Il registro non ha ancora impieghi.')}>
          {scope.ownerId
            ? t('Qui vedrai rischi e obblighi degli impieghi che ti verranno affidati.')
            : t('Gli obblighi si calcolano impiego per impiego, dalla categoria AI Act e dal ruolo: quando registrerete il primo impiego, qui comparirà dove siete esposti.')}
          <div style={{ marginTop: 10 }}>
            <Link to="/sistemi">{t('Vai agli impieghi')}</Link>
          </div>
        </EmptyState>
      </div>
    );
  }

  if (scope.summaryOnly) {
    const lead = total > 0 ? `${tp('{count} obbligo scoperto|{count} obblighi scoperti', total)} ${tp('in {count} impiego su {all}.|in {count} impieghi su {all}.', withUncovered, { all: all.length })}` : t('Nessun obbligo scoperto sui {n} impieghi.', { n: all.length });
    return (
      <div className="inc-page risk-page">
        {header(lead)}
        <BoardSummary groups={allGroups} total={all.length} />
        <SourceNote readAt={p.readAt}>{t('il riepilogo degli obblighi di ogni impiego nel registro')}</SourceNote>
        <LegalNote />
      </div>
    );
  }

  const worst = allGaps[0];
  const lead = todo.length
    ? tp('Una cosa tocca a te: ogni riga dice che cosa fare e perché.|{count} cose toccano a te: ogni riga dice che cosa fare e perché.', todo.length)
    : total > 0
      ? `${tp('{count} obbligo scoperto|{count} obblighi scoperti', total)} ${tp('in {count} impiego su {all}: parti dal più grave.|in {count} impieghi su {all}: parti dal più grave.', withUncovered, { all: all.length })}`
      : clarify > 0
        ? tp('Nessun obbligo scoperto. Un obbligo è da chiarire: servono risposte sull’impiego.|Nessun obbligo scoperto. {count} obblighi sono da chiarire: servono risposte sull’impiego.', clarify)
        : inProgress
          ? t('Nessun obbligo scoperto sui {n} impieghi; {p} prove aspettano l’approvazione.', { n: all.length, p: inProgress })
          : t('Nessun obbligo scoperto sui {n} impieghi.', { n: all.length });
  const cta = todo[0]
    ? { to: todo[0].to, onClick: todo[0].onAction, label: todo[0].onAction ? todo[0].action : todo[0].to.startsWith('/attivita') ? t('Apri la prima attività') : t('Apri la prima cosa da fare') }
    : worst
      ? { to: `/sistemi/${worst.system.id}`, label: t('Apri lo scoperto più grave') }
      : null;
  const shownMatrix = onlyOpen ? matrix.filter((m) => m.open > 0) : matrix;

  return (
    <div className="inc-page risk-page">
      {header(
        lead,
        cta,
        todo[0]
          ? { who: 'you', does: `${todo[0].action.charAt(0).toLowerCase()}${todo[0].action.slice(1)} («${todo[0].title}»)` }
          : { who: 'none', label: t('Niente da fare per te'), meanwhile: worst ? t('lo scoperto più grave lo segue {who}: puoi aprirlo per vedere che cosa manca.', { who: worst.who ?? 'Compliance' }) : t('ti avvisiamo quando un obbligo chiede un tuo passo.') },
      )}
      <ScopeNote scope={scope} count={data.systems.length} />
      {upload.notice}
      <PartialNotice failed={data.failed} onRetry={p.refetch} />

      {todo.length > 0 && <TodoList items={todo} label={t('Da fare per te')} />}

      <section aria-labelledby="risk-over-h">
        <h2 id="risk-over-h" className="eyebrow">{t('Impieghi per livello di rischio AI Act')}</h2>
        <ul className="risk-overview">
          {allGroups.map((g) => (
            <li key={g.key}>
              <button
                type="button"
                className={`risk-over risk-group--${g.key}`}
                aria-pressed={level === g.key}
                onClick={() => update('livello', level === g.key ? '' : g.key)}
              >
                <span className={`risk-level risk-level--${g.key}`}>{g.label}</span>
                <span className="risk-over__n">{g.systems.length}</span>
                <span className="small">
                  {tp('impiego|impieghi', g.systems.length)} · {g.counts.uncovered === 0 ? t('nessuno scoperto') : tp('{count} obbligo scoperto|{count} obblighi scoperti', g.counts.uncovered)}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <details className="collapsible explainer risk-explainer">
          <summary>{t('Categoria AI Act e rischio organizzativo: che differenza c’è?')}</summary>
          <p className="explain">{CATEGORY_VS_RISK}</p>
          <p className="explain">{t('Qui si raggruppa per categoria AI Act, perché è lei a dire quali obblighi di legge valgono.')}</p>
        </details>
      </section>

      <form className="filters card" role="search" aria-label={t('Filtra rischi e obblighi')} onSubmit={(e) => e.preventDefault()}>
        <div className="field filters__q">
          <label htmlFor={ids.q} className="field__label">{t('Cerca un impiego')}</label>
          <input id={ids.q} className="input" type="search" placeholder={t('Nome, codice o applicativo')} value={params.get('q') ?? ''} onChange={(e) => update('q', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.level} className="field__label">{t('Livello AI Act')}</label>
          <select id={ids.level} className="select" value={level} onChange={(e) => update('livello', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {RISK_GROUPS.map((g) => (
              <option key={g.key} value={g.key}>{g.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.state} className="field__label">{t('Situazione')}</label>
          <select id={ids.state} className="select" value={stateF} onChange={(e) => update('stato', e.target.value)}>
            {STATE_FILTERS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        {!scope.ownerId && (
          <div className="field">
            <label htmlFor={ids.owner} className="field__label">{t('Responsabile')}</label>
            <select id={ids.owner} className="select" value={ownerF} onChange={(e) => update('responsabile', e.target.value)}>
              <option value="">{t('Tutti')}</option>
              {owners.map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </div>
        )}
        {hasFilters && (
          <button type="button" className="btn filters__reset" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
            {t('Azzera filtri')}
          </button>
        )}
      </form>

      {filtered.length === 0 ? (
        <EmptyState title={t('Nessun impiego corrisponde ai filtri.')}>{t('Prova ad allargare la ricerca o azzera i filtri.')}</EmptyState>
      ) : (
        <>
          <section aria-labelledby="risk-gaps-h">
            <h2 id="risk-gaps-h" className="card__title">{t('Che cosa manca, dal più grave')}</h2>
            {gaps.length === 0 ? (
              <div className="notice" role="status">
                <strong>{t('Niente di scoperto')}</strong> {hasFilters ? t('tra gli impieghi filtrati: per ogni obbligo in vigore c’è una prova, approvata o in approvazione.') : t('negli impieghi che vedi: per ogni obbligo in vigore c’è una prova, approvata o in approvazione.')}
              </div>
            ) : (
              <>
                <p className="small muted risk-tight">
                  {t('Ordinati per gravità: prima il livello di rischio AI Act, poi se l’impiego è già in uso, poi se l’obbligo viene dalla legge e se il termine è passato.')}
                </p>
                <ul className="risk-gaps">
                  {gaps.slice(0, 5).map((g) => (
                    <GapCard key={`${g.system.id}-${g.row.requirement.id}`} g={g} viewer={viewer} onUpload={upload.open} />
                  ))}
                </ul>
                {gaps.length > 5 && <p className="small muted risk-tight">{t('Altri {n} nell’elenco per impiego e nella matrice qui sotto.', { n: gaps.length - 5 })}</p>}
              </>
            )}
          </section>

          <section aria-labelledby="risk-groups-h" className="risk-groups">
            <h2 id="risk-groups-h" className="card__title">{t('Impiego per impiego')}</h2>
            {groups.map((g) => (
              <GroupSection key={g.key} g={g} categoryLabel={(r) => voc.aiActCategoryLabel(r.system.aiActCategory, r.system.aiActClassStatus)} />
            ))}
          </section>

          {law.length > 0 && (
            <section className="card" aria-labelledby="risk-law-h">
              <h2 id="risk-law-h" className="card__title">{t('Prossime scadenze di legge')}</h2>
              <p className="small muted risk-tight">{t('Obblighi che entrano in vigore nei prossimi dodici mesi: oggi non sono scoperti, ma conviene prepararsi.')}</p>
              <ul className="risk-law">
                {law.map((l) => (
                  <li key={`${l.date}-${l.reference}`}>
                    <span className="risk-law__date">{longDate(l.date)}</span>
                    <span>
                      <strong>{l.title}</strong>
                      {l.reference ? <LawRef label={l.reference} /> : null}
                      <span className="small muted"> · {t('per {names}', { names: l.systems.map((s) => s.shortName).join(', ') })}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <details className="collapsible risk-matrix-box">
            <summary>
              {t('Obblighi × impieghi')}
              <span className="inc-details__hint">{tp('{count} obbligo|{count} obblighi', matrix.length)} · {t('{n} con qualcosa da fare', { n: matrix.filter((m) => m.open > 0).length })}</span>
            </summary>
            <p className="small muted risk-tight">{t('Per ogni obbligo, lo stato in ciascun impiego dove vale. Gli obblighi che non valgono per un impiego non compaiono.')}</p>
            <label className="risk-check small" htmlFor={ids.only}>
              <input id={ids.only} type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> {t('Solo gli obblighi con qualcosa da fare')}
            </label>
            {shownMatrix.length === 0 ? (
              <p className="small">{t('Nessun obbligo con qualcosa da fare.')}</p>
            ) : (
              <ul className="risk-matrix">
                {shownMatrix.map((m) => (
                  <li key={m.key} className="risk-matrix__row">
                    <div className="risk-matrix__req">
                      <strong>{m.title}</strong>
                      {m.reference ? <span className="small muted"> · {m.reference}</span> : null}
                      <span className="small muted"> · {tp('vale per {count} impiego|vale per {count} impieghi', m.cells.length)}{m.missing ? t(', {n} scoperti', { n: m.missing }) : ''}</span>
                    </div>
                    <ul className="risk-matrix__cells" aria-label={t('Stato di «{title}» per impiego', { title: m.title })}>
                      {m.cells
                        .filter((c) => !onlyOpen || c.state !== 'ok')
                        .map((c) => (
                          <li key={c.system.id}>
                            <Link to={`/sistemi/${c.system.id}`}>{c.system.shortName}</Link> <CellTag state={c.state} />
                            {c.state === 'later' && c.appliesFrom ? <span className="small muted"> {t('dal {date}', { date: mediumDate(c.appliesFrom) })}</span> : null}
                          </li>
                        ))}
                      {onlyOpen && m.cells.some((c) => c.state === 'ok') && (
                        <li className="small muted">{t('e {n} soddisfatti', { n: m.cells.filter((c) => c.state === 'ok').length })}</li>
                      )}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </>
      )}

      <SourceNote readAt={p.readAt} catalogVersion={data.catalogVersion} rulesVersion={data.rulesVersion} />
      <LegalNote />
      {upload.dialog}
    </div>
  );
}
