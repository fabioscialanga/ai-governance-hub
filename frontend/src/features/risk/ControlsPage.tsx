import { useId, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { usePortfolioCompliance } from '../../api/compliance';
import { useShortNameOf, useTasks } from '../../api/hooks';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { Term } from '../../components/Term';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { longDate, mediumDate } from '../../lib/format';
import { EVIDENCE_TASK_CATEGORIES, ISSUE_ORDER, evidenceItems, samePerson, todayIso, whoDoesWhat, type EvidenceIssue, type EvidenceItem } from './riskModel';
import type { TaskListItem } from '../../api/types';
import { canUpload, LegalNote, NudgeHint, Obligation, PartialNotice, ScopeNote, SourceNote, SummaryOnlyPage, SystemLink, useRowUpload, type UploadTarget } from './RiskShared';
import type { TodoItem } from './RiskPage';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const ISSUE_TEXT: Record<EvidenceIssue, { title: string; hint: string; empty: string }> = {
  no_evidence: {
    title: t('Controlli senza prova'),
    hint: t('La misura c’è, ma manca il documento che dimostra che funziona. Lo carica chi segue il controllo.'),
    empty: t('Ogni controllo in vigore ha il suo documento.'),
  },
  expired: {
    title: t('Prove scadute o respinte'),
    hint: t('Il documento c’era, ma non vale più: va caricata una versione nuova.'),
    empty: t('Nessuna prova scaduta o respinta.'),
  },
  awaiting: {
    title: t('In attesa di decisione'),
    hint: t('Il documento è caricato: deve approvarlo una persona diversa da chi l’ha preparato.'),
    empty: t('Nessuna prova aspetta una decisione.'),
  },
  expiring: {
    title: t('In scadenza entro 30 giorni'),
    hint: t('Oggi valgono, ma tra poco no: conviene preparare la nuova versione.'),
    empty: t('Nessuna prova scade nei prossimi 30 giorni.'),
  },
  no_control: {
    title: t('Obblighi senza controllo'),
    hint: t('Nessuna misura è stata ancora stabilita: la definisce Compliance con il responsabile dell’impiego.'),
    empty: t('Ogni obbligo in vigore ha la sua misura.'),
  },
};

function whoText(i: EvidenceItem): string {
  if (i.issue === 'awaiting') return i.who ? t('Decide {who}', { who: i.who }) : t('Chi decide non è ancora indicato');
  if (i.issue === 'no_control') return t('Tocca a Compliance');
  return i.who ? t('Tocca a {who}', { who: i.who }) : t('Nessuno indicato');
}

function dateText(i: EvidenceItem): string | null {
  if (!i.date) return null;
  if (i.issue === 'awaiting') return t('in attesa dal {date}', { date: mediumDate(i.date) });
  if (i.issue === 'expired') return i.row.evidence?.status === 'rejected' ? t('respinta') : t('scaduta il {date}', { date: mediumDate(i.date) });
  if (i.issue === 'expiring') return t('scade il {date}', { date: mediumDate(i.date) });
  return t('entro il {date}', { date: mediumDate(i.date) });
}

function ItemAction({ i, mine, uploader, reviewTask, onUpload }: { i: EvidenceItem; mine: boolean; uploader: boolean; reviewTask: TaskListItem | null; onUpload: (t: UploadTarget) => void }) {
  const r = i.row;
  if (i.issue === 'no_control') {
    return (
      <p className="small risk-tight">
        <Link to={`/sistemi/${i.system.id}`}>{t('Apri gli obblighi di {name}', { name: i.system.shortName })}</Link>{t(': la misura la stabilisce Compliance con il responsabile.')}
      </p>
    );
  }
  if (i.issue === 'awaiting') {
    return reviewTask ? (
      <Link className="btn btn--sm btn--outline-blue" to={`/attivita/${reviewTask.id}`}>
        {t('Apri l’approvazione')}<span className="sr-only">: {r.evidence?.title}, {i.system.shortName}</span>
      </Link>
    ) : (
      <p className="small risk-tight">{mine ? t('L’approvazione è tra Le mie attività.') : t('Chi ha caricato il documento non deve fare altro: ora decide chi è indicato.')}</p>
    );
  }
  if (!r.control) return null;
  const target: UploadTarget = { systemId: i.system.id, systemName: i.system.shortName, control: { id: r.control.id, title: r.control.title }, what: r.requirement.title };
  const label = i.issue === 'no_evidence' ? t('Carica il documento') : t('Carica la nuova versione');
  if (mine) {
    return (
      <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => onUpload(target)}>
        {label}<span className="sr-only">: {r.control.title}, {i.system.shortName}</span>
      </button>
    );
  }
  return (
    <p className="small risk-tight">
      {t('Tu non devi fare nulla.')} <NudgeHint who={i.who} />{' '}
      {uploader && (
        <button type="button" className="link-btn small" onClick={() => onUpload(target)}>
          {t('Hai tu il documento? Caricalo al posto suo')}<span className="sr-only">: {r.control.title}, {i.system.shortName}</span>
        </button>
      )}
    </p>
  );
}

function ItemRow({ i, mine, uploader, reviewTask, onUpload }: { i: EvidenceItem; mine: boolean; uploader: boolean; reviewTask: TaskListItem | null; onUpload: (t: UploadTarget) => void }) {
  const r = i.row;
  const d = dateText(i);
  return (
    <li className={`risk-ev${mine ? ' risk-ev--mine' : ''}`}>
      <div className="risk-ev__head">
        <SystemLink s={i.system} />
        {mine && <span className="badge badge--brand">{i.issue === 'awaiting' ? t('Decidi tu') : t('Da fare da te')}</span>}
      </div>
      {/* la catena in una riga: requisito → controllo → evidenza → decisione */}
      <ol className="risk-chain" aria-label={t('Catena dell’obbligo')}>
        <li><span className="risk-chain__k">{t('Requisito')}</span> <Obligation req={r.requirement} /></li>
        <li><span className="risk-chain__k">{t('Controllo')}</span> {r.control?.title ?? <em>{t('nessuna misura')}</em>}</li>
        <li>
          <span className="risk-chain__k">{t('Prova')}</span>{' '}
          {r.evidence ? (
            <>
              {r.evidence.title}
              {r.evidence.version ? <span className="muted"> (v{r.evidence.version})</span> : null}
            </>
          ) : (
            <em>{r.gap?.missing ? t('manca: {what}', { what: r.gap.missing }) : t('manca')}</em>
          )}
        </li>
        <li>
          <span className="risk-chain__k">{t('Decisione')}</span>{' '}
          {r.decision?.status === 'approved' ? (r.decision.approverName ? t('approvata da {who}', { who: r.decision.approverName }) : t('approvata')) : r.decision?.status === 'rejected' ? (r.decision.approverName ? t('respinta da {who}', { who: r.decision.approverName }) : t('respinta')) : r.decision?.status === 'in_review' ? t('da prendere') : <em>{t('non ancora possibile')}</em>}
        </li>
      </ol>
      <p className="small risk-tight">
        <strong>{mine ? (i.issue === 'awaiting' ? t('Tocca a te: decidere se la prova basta. Dopo: se la approvi il requisito risulta coperto') : t('Tocca a te: caricare la prova che manca. Dopo: una persona diversa decide se basta')) : whoText(i)}</strong>
        {d ? ` · ${d}` : ''}
        {r.gap?.note ? ` · ${r.gap.note}` : ''}
      </p>
      <ItemAction i={i} mine={mine} uploader={uploader} reviewTask={reviewTask} onUpload={onUpload} />
    </li>
  );
}

/**
 * «Controlli e prove»: la catena requisito → controllo → evidenza → decisione attraverso tutti gli impieghi.
 * Mostra solo gli anelli fermi e chi li deve sbloccare; il caricamento e l'approvazione restano nella scheda
 * dell'impiego e nelle attività (dove il server applica permessi e segregazione).
 */
export function ControlsPage() {
  const sn = useShortNameOf();
  const p = usePortfolioCompliance();
  const tasks = useTasks('todo');
  const [params, setParams] = useSearchParams();
  const ids = { sys: useId(), who: useId() };
  const upload = useRowUpload();
  const today = todayIso();
  const sysF = params.get('impiego') ?? '';
  const whoF = params.get('chi') ?? '';
  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const { data, scope, me } = p;
  const header = (lead: ReactNode, cta?: { to: string; label: string; onClick?: () => void } | null, actor?: Actor) => (
    <StatusHeader
      title={t('Controlli e prove')}
      status={lead}
      actor={actor ?? { who: 'none', label: t('Niente da fare per te qui'), meanwhile: t('ti avvisiamo quando una prova chiede un tuo passo.') }}
      action={cta ? (cta.onClick ? <button type="button" className="btn btn--primary btn--cta" onClick={cta.onClick}>{cta.label}</button> : <Link className="btn btn--primary btn--cta" to={cta.to}>{cta.label}</Link>) : undefined}
    />
  );
  const intro = t('Per ogni obbligo: una misura (controllo), un documento che la dimostra (la prova) e l’approvazione di una seconda persona (decisione).');

  if (scope.summaryOnly) return <SummaryOnlyPage title={t('Controlli e prove')} />;
  if (p.isPending) return <div className="inc-page risk-page">{header(intro)}<Loading label={t('Caricamento di controlli e prove…')} lines={6} /></div>;
  if (p.isError) return <div className="inc-page risk-page">{header(intro)}<ErrorState error={p.error} onRetry={p.refetch} /></div>;

  if (data.systems.length === 0) {
    return (
      <div className="inc-page risk-page">
        {header(intro)}
        <EmptyState title={scope.ownerId ? t('Non sei responsabile di nessun impiego.') : t('Il registro non ha ancora impieghi.')}>
          {t('I controlli nascono dagli obblighi di ciascun impiego: quando ce ne sarà uno, qui vedrai quali prove mancano e chi le deve portare.')}
          {' '}{tx('Per cominciare, apri il <link>registro degli impieghi</link>.', { link: (c) => <Link to="/sistemi">{c}</Link> })}
        </EmptyState>
      </div>
    );
  }

  const allItems = evidenceItems(data.systems, data.chains, today);
  const items = allItems.filter((i) => (!sysF || i.system.id === sysF) && (!whoF || (i.who ?? t('Non assegnato')) === whoF));
  const people = whoDoesWhat(allItems);
  const reviewTasks = (tasks.data ?? []).filter((x) => x.category && EVIDENCE_TASK_CATEGORIES.has(x.category));
  const mine = (i: EvidenceItem) => samePerson(i.who, me?.name);
  // anche le cose affidate a chi guarda su impieghi di altri responsabili
  const myItems = evidenceItems(data.allSystems, data.chains, today).filter(mine);
  const todo: TodoItem[] = [
    ...reviewTasks.map((x) => ({ key: `t-${x.id}`, title: x.summaryTitle ?? x.title, sentence: x.systemName ? t('Impiego: {name}', { name: sn(x.systemId, x.systemName, x.systemShortName) }) : x.context, to: `/attivita/${x.id}`, action: t('Apri l’attività'), dueDate: x.dueDate })),
    // le approvazioni hanno già la loro attività: dalla catena si aggiungono solo le prove da caricare o rinnovare
    ...myItems
      .filter((i) => i.issue === 'no_evidence' || i.issue === 'expired' || i.issue === 'expiring')
      .map((i) => ({
        key: `c-${i.system.id}-${i.row.requirement.id}`,
        title: `${i.row.control?.title ?? i.row.requirement.title} · ${i.system.shortName}`,
        sentence: i.issue === 'no_evidence' ? t('Manca il documento che prova questa misura.') : t('Il documento non vale più: serve la versione aggiornata.'),
        to: `/sistemi/${i.system.id}`,
        action: i.issue === 'no_evidence' ? t('Carica il documento') : t('Carica la nuova versione'),
        dueDate: i.issue === 'no_evidence' ? i.date : null,
        onAction: i.row.control ? () => upload.open({ systemId: i.system.id, systemName: i.system.shortName, control: { id: i.row.control!.id, title: i.row.control!.title }, what: i.row.requirement.title }) : undefined,
      })),
  ];
  const count = (k: EvidenceIssue) => allItems.filter((i) => i.issue === k).length;
  const stuck = count('no_evidence') + count('expired') + count('no_control');
  const lead = todo.length
    ? tp('Una cosa tocca a te: ogni riga dice che cosa fare e perché.|{count} cose toccano a te: ogni riga dice che cosa fare e perché.', todo.length)
    : stuck > 0
      ? <>{stuck === 1 ? tx('{n} catena è ferma per una <term>prova</term> mancante o non più valida,', { n: stuck, term: (c) => <Term k="prova">{c}</Term> }) : tx('{n} catene sono ferme per una <term>prova</term> mancante o non più valida,', { n: stuck, term: (c) => <Term k="prova">{c}</Term> })} {tp('{count} aspetta una decisione.|{count} aspettano una decisione.', count('awaiting'))}</>
      : count('awaiting') > 0
        ? tp('Nessuna prova manca: {count} aspetta la decisione di una seconda persona.|Nessuna prova manca: {count} aspettano la decisione di una seconda persona.', count('awaiting'))
        : tx('Tutte le catene sono complete: ogni obbligo in vigore ha misura, <term>prova</term> e approvazione.', { term: (c) => <Term k="prova">{c}</Term> });
  const cta = todo[0] ? { to: todo[0].to, onClick: todo[0].onAction, label: todo[0].onAction ? todo[0].action : t('Apri la prima attività') } : null;
  const uploader = canUpload(me?.role);
  const reviewTaskFor = (i: EvidenceItem) =>
    i.issue === 'awaiting' && i.row.evidence ? reviewTasks.find((x) => x.category === 'evidence_review' && x.systemId === i.system.id && x.title.includes(i.row.evidence!.title)) ?? null : null;
  const systemsWithItems = data.systems.filter((s) => allItems.some((i) => i.system.id === s.id));
  const hasFilters = !!(sysF || whoF);

  return (
    <div className="inc-page risk-page">
      {header(
        lead,
        cta,
        todo[0]
          ? { who: 'you', does: `${todo[0].action.charAt(0).toLowerCase()}${todo[0].action.slice(1)} («${todo[0].title}»)` }
          : { who: 'none', label: t('Niente da fare per te'), meanwhile: t('chi deve portare ogni prova è scritto sulla sua riga.') },
      )}
      <p className="small muted risk-tight">{intro}</p>
      <ScopeNote scope={scope} count={data.systems.length} />
      <PartialNotice failed={data.failed} onRetry={p.refetch} />
      {upload.notice}

      {todo.length > 0 && (
        <section className="inc-todo has-items" aria-labelledby="ctl-todo-h">
          <h2 id="ctl-todo-h" className="card__title">{t('Da fare per te')}</h2>
          <ul className="inc-list" aria-label={t('Da fare per te')}>
            {todo.slice(0, 6).map((it) => (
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
                {it.dueDate && <span className="inc-row__due">{t('entro il {date}', { date: mediumDate(it.dueDate) })}</span>}
              </li>
            ))}
          </ul>
          {todo.length > 6 && <p className="small" style={{ margin: '10px 0 0' }}>{tx('Altre {n} in <link>Le mie attività</link>.', { n: todo.length - 6, link: (c) => <Link to="/attivita">{c}</Link> })}</p>}
        </section>
      )}

      {people.length > 0 && (
        <section className="card" aria-labelledby="ctl-who-h">
          <h2 id="ctl-who-h" className="card__title">{t('Chi deve fare cosa')}</h2>
          <p className="small muted risk-tight">{t('Scegli una persona per vedere solo le sue cose.')}</p>
          <ul className="risk-people">
            {people.map((pp) => {
              const parts = [
                pp.upload ? t('{n} da caricare', { n: pp.upload }) : null,
                pp.renew ? t('{n} da rinnovare', { n: pp.renew }) : null,
                pp.decide ? t('{n} da approvare', { n: pp.decide }) : null,
                pp.define ? tp('{count} misure da stabilire|{count} misure da stabilire', pp.define) : null,
              ].filter(Boolean);
              const isMe = samePerson(pp.name, me?.name);
              return (
                <li key={pp.name}>
                  <button type="button" className="risk-person" aria-pressed={whoF === pp.name} onClick={() => update('chi', whoF === pp.name ? '' : pp.name)}>
                    <span className="risk-person__name">{pp.name}{isMe ? ` ${t('(tu)')}` : ''}</span>
                    <span className="small">{parts.join(' · ')}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {allItems.length > 0 && (
        <form className="filters card" role="search" aria-label={t('Filtra controlli e prove')} onSubmit={(e) => e.preventDefault()}>
          <div className="field">
            <label htmlFor={ids.sys} className="field__label">{t('Impiego')}</label>
            <select id={ids.sys} className="select" value={sysF} onChange={(e) => update('impiego', e.target.value)}>
              <option value="">{t('Tutti')}</option>
              {systemsWithItems.map((s) => (
                <option key={s.id} value={s.id}>{s.shortName}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={ids.who} className="field__label">{t('Chi deve intervenire')}</label>
            <select id={ids.who} className="select" value={whoF} onChange={(e) => update('chi', e.target.value)}>
              <option value="">{t('Tutti')}</option>
              {people.map((pp) => (
                <option key={pp.name} value={pp.name}>{pp.name}</option>
              ))}
            </select>
          </div>
          {hasFilters && (
            <button type="button" className="btn filters__reset" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
              {t('Azzera filtri')}
            </button>
          )}
        </form>
      )}

      {allItems.length === 0 ? (
        <div className="notice" role="status">
          <strong>{t('Tutte le catene sono complete.')}</strong> {t('Ogni obbligo in vigore ha la sua misura, un documento valido e l’approvazione di una seconda persona.')}
        </div>
      ) : (
        ISSUE_ORDER.map((k) => {
          const list = items.filter((i) => i.issue === k);
          if (list.length === 0 && (hasFilters || count(k) === 0)) return null;
          const txt = ISSUE_TEXT[k];
          return (
            <section key={k} className="card risk-issue" aria-labelledby={`ctl-${k}`}>
              <h2 id={`ctl-${k}`} className="risk-issue__title">
                {txt.title} <span className="risk-issue__n">({list.length})</span>
              </h2>
              <p className="small muted risk-tight">{txt.hint}</p>
              {list.length === 0 ? (
                <p className="small">{txt.empty}</p>
              ) : (
                <ul className="risk-ev-list">
                  {list.map((i) => (
                    <ItemRow key={`${i.system.id}-${i.row.requirement.id}`} i={i} mine={mine(i)} uploader={uploader} reviewTask={reviewTaskFor(i)} onUpload={upload.open} />
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}

      <p className="small muted risk-tight">
        {tx('Per caricare o rinnovare un documento usa il pulsante sulla riga (o la scheda dell’impiego, sezione «Obblighi e prove»). Le approvazioni arrivano come attività a chi deve decidere (<link>Le mie attività</link>). Le prove si considerano «in scadenza» nei 30 giorni prima della data di validità, come le conta il server; oggi è il {today}.', { today: longDate(today), link: (c) => <Link to="/attivita">{c}</Link> })}
      </p>
      <SourceNote readAt={p.readAt} catalogVersion={data.catalogVersion} rulesVersion={data.rulesVersion} />
      <LegalNote />
      {upload.dialog}
    </div>
  );
}
