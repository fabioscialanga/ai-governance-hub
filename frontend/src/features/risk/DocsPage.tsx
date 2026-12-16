import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { downloadEvidenceFile, errorMessage } from '../../api/client';
import { usePortfolioCompliance } from '../../api/compliance';
import { useActiveModules, useTasks } from '../../api/hooks';
import type { SystemListItem, TaskListItem } from '../../api/types';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { longDate, mediumDate } from '../../lib/format';
import { isVisible, NAV_GROUPS } from '../../routes';
import { useSession } from '../../session/SessionContext';
import { guideFor, UPLOAD_FORMATS, UPLOAD_MAX_MB, WHO_APPROVES } from './docGuide';
import { DOC_STATE_LABEL, docCounts, requiredDocs, samePerson, type RequiredDoc } from './riskModel';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { canUpload, NudgeHint, PartialNotice, ScopeNote, SourceNote, SourceText, SummaryOnlyPage, SystemLink, useRowUpload, type UploadTarget } from './RiskShared';

const STATE_FILTERS = [
  { value: '', label: t('Da produrre o aggiornare') },
  { value: 'approvare', label: t('Da approvare') },
  { value: 'tutti', label: t('Tutti i documenti richiesti') },
];

/** «Che cos'è e che cosa deve contenere»: si apre sulla riga. */
function DocGuideBox({ d }: { d: RequiredDoc }) {
  const g = guideFor(d.kind, d.controlTitle, d.expected);
  const laws = d.obligations.filter((o) => o.source.kind === 'law');
  return (
    <details className="risk-guide">
      <summary>{t('Che cos’è e che cosa deve contenere')}<span className="sr-only"> — {d.name}</span></summary>
      <p className="risk-tight">{g.purpose}</p>
      <p className="risk-tight"><strong>{t('Deve contenere almeno:')}</strong></p>
      <ul className="plain-list">
        {g.contents.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <p className="risk-tight"><strong>{t('Formato:')}</strong> {t('{formats}, al massimo {mb} MB, un file per volta.', { formats: UPLOAD_FORMATS, mb: UPLOAD_MAX_MB })}</p>
      <p className="risk-tight"><strong>{t('Chi lo approva:')}</strong> {WHO_APPROVES}</p>
      {laws.length > 0 && (
        <p className="risk-tight small muted">
          {t('Riferimenti di legge: {refs} — da verificare con un legale.', { refs: laws.map((o) => o.source.label).join(', ') })}
        </p>
      )}
    </details>
  );
}

interface RowProps {
  d: RequiredDoc;
  s: SystemListItem;
  mine: boolean;
  /** chi guarda può caricare evidenze (permesso del server) */
  uploader: boolean;
  /** attività di approvazione di chi guarda per questo documento, se c'è */
  reviewTask: TaskListItem | null;
  onUpload: (t: UploadTarget) => void;
  onDownload: (d: RequiredDoc) => void;
}

function DocRow({ d, s, mine, uploader, reviewTask, onUpload, onDownload }: RowProps) {
  const ev = d.evidence;
  const needsFile = d.state === 'missing' || d.state === 'old';
  const target: UploadTarget | null = d.control ? { systemId: s.id, systemName: s.shortName, control: d.control, what: d.name } : null;
  const uploadLabel = d.state === 'old' || ev?.status === 'rejected' ? t('Carica la nuova versione') : t('Carica il documento');
  return (
    <li className={`risk-doc risk-doc--${d.state}${mine && needsFile ? ' risk-ev--mine' : ''}`}>
      <div className="risk-doc__head">
        <span className="risk-doc__name">{d.name}</span>
        <span className="risk-doc__tags">
          {mine && needsFile && <span className="badge badge--brand">{t('Da caricare da te')}</span>}
          <span className={`risk-docstate risk-docstate--${d.state}`}>{DOC_STATE_LABEL[d.state]}</span>
        </span>
      </div>
      <div className="small muted">{d.family}</div>
      <div className="small">
        {t('Serve per:')}{' '}
        {d.obligations.map((o, i) => (
          <span key={o.title}>
            {i > 0 ? '; ' : ''}
            {o.title} <SourceText source={o.source} />
          </span>
        ))}
      </div>

      {needsFile && (
        <div className="risk-doc__what">
          {!target ? (
            <p className="small risk-tight">
              {t('Prima va stabilita la misura che questo documento deve provare: se ne occupa Compliance.')}{' '}
              <Link to={`/sistemi/${s.id}`}>{t('Apri gli obblighi di {name}', { name: s.shortName })}</Link>
            </p>
          ) : mine ? (
            <>
              <p className="small risk-tight">
                {d.state === 'old'
                  ? ev?.validity === 'expired'
                    ? ev?.validUntil ? t('Il documento attuale è scaduto il {date}: carica la versione aggiornata.', { date: mediumDate(ev.validUntil) }) : t('Il documento attuale è scaduto: carica la versione aggiornata.')
                    : ev?.validUntil ? t('Il documento attuale scade il {date}: carica la versione aggiornata.', { date: mediumDate(ev.validUntil) }) : t('Il documento attuale scade: carica la versione aggiornata.')
                  : ev?.status === 'rejected'
                    ? t('La versione caricata è stata respinta: carica quella corretta.')
                    : t('Preparalo e caricalo qui: poi lo approverà una seconda persona.')}
                {d.dueDate ? ` ${t('Entro il {date}.', { date: mediumDate(d.dueDate) })}` : ''}
              </p>
              <button type="button" className="btn btn--sm btn--outline-blue risk-doc__btn" onClick={() => onUpload(target)}>
                {uploadLabel}<span className="sr-only">: {t('{doc} di {system}', { doc: d.name, system: s.shortName })}</span>
              </button>
            </>
          ) : (
            <>
              <p className="small risk-tight">
                <strong>{d.who ? (d.state === 'old' ? t('Lo aggiorna {who}.', { who: d.who }) : t('Lo produce {who}.', { who: d.who })) : t('Nessuno è indicato per produrlo: lo assegna Compliance.')}</strong>{' '}
                {t('Tu non devi fare nulla: quando lo caricherà, l’approvazione arriverà a chi la deve dare.')} <NudgeHint who={d.who} />
                {d.dueDate ? ` ${t('Termine: {date}.', { date: mediumDate(d.dueDate) })}` : ''}
              </p>
              {uploader && (
                <button type="button" className="link-btn small risk-doc__btn" onClick={() => onUpload(target)}>
                  {t('Hai tu il documento? Caricalo al posto suo')}<span className="sr-only">: {t('{doc} di {system}', { doc: d.name, system: s.shortName })}</span>
                </button>
              )}
            </>
          )}
        </div>
      )}

      {d.state === 'review' && (
        <p className="small risk-tight">
          {ev?.date ? t('Caricato il {date}.', { date: mediumDate(ev.date) }) : t('Caricato.')} {tx('In attesa di approvazione da <b>{who}</b>.', { who: d.approverName ?? 'Compliance', b: (c) => <strong>{c}</strong> })}{' '}
          {reviewTask ? <Link to={`/attivita/${reviewTask.id}`}>{t('Tocca a te: apri l’approvazione')}</Link> : t('Non serve altro da chi l’ha caricato.')}
        </p>
      )}
      {d.state === 'present' && <p className="small risk-tight">{ev?.validUntil ? t('Approvato, valido fino al {date}. Non serve fare nulla.', { date: mediumDate(ev.validUntil) }) : t('Approvato. Non serve fare nulla.')}</p>}
      {d.state === 'later' && <p className="small risk-tight">{d.who ? t('Servirà dal {date}: lo produrrà {who}. Per ora non serve fare nulla.', { date: d.appliesFrom ? longDate(d.appliesFrom) : '—', who: d.who }) : t('Servirà dal {date}. Per ora non serve fare nulla.', { date: d.appliesFrom ? longDate(d.appliesFrom) : '—' })}</p>}

      <DocGuideBox d={d} />
      {ev && ev.status !== 'rejected' && (
        <button type="button" className="link-btn small risk-doc__file" onClick={() => onDownload(d)}>
          {t('Scarica il file attuale «{title}»', { title: ev.title })}{ev.version ? ` (v${ev.version})` : ''}
        </button>
      )}
    </li>
  );
}

/**
 * «Documentazione»: per ogni impiego, quali documenti richiesti esistono, mancano o sono da aggiornare, e chi li deve
 * produrre. Non è un archivio: si parte da ciò che manca. I documenti richiesti sono quelli attesi dai controlli degli
 * obblighi applicabili (tipo di evidenza del catalogo); si caricano dalla riga e i file già caricati si scaricano da qui.
 */
export function DocsPage() {
  const p = usePortfolioCompliance({ withControls: true });
  const active = useActiveModules();
  const tasks = useTasks('todo');
  const { isAdmin } = useSession();
  const [params, setParams] = useSearchParams();
  const [announce, setAnnounce] = useState('');
  const upload = useRowUpload();
  const ids = { sys: useId(), state: useId(), fam: useId() };
  const sysF = params.get('impiego') ?? '';
  const stateF = params.get('stato') ?? '';
  const famF = params.get('tipo') ?? '';
  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const { data, scope, me } = p;
  const header = (lead: string, cta?: { label: string; onClick: () => void } | null, actor?: Actor) => (
    <StatusHeader
      title={t('Documentazione')}
      status={lead}
      actor={actor ?? { who: 'none', label: t('Niente da fare per te qui'), meanwhile: t('ti avvisiamo quando un documento chiede un tuo passo.') }}
      action={
        cta ? (
          <button type="button" className="btn btn--primary btn--cta" onClick={cta.onClick}>
            {cta.label}
          </button>
        ) : undefined
      }
    />
  );
  const intro = t('I documenti che ogni impiego deve avere: che cosa manca, che cosa va aggiornato e chi lo deve produrre.');

  if (scope.summaryOnly) return <SummaryOnlyPage title={t('Documentazione')} />;
  if (p.isPending) return <div className="inc-page risk-page">{header(intro)}<Loading label={t('Caricamento dei documenti…')} lines={6} /></div>;
  if (p.isError) return <div className="inc-page risk-page">{header(intro)}<ErrorState error={p.error} onRetry={p.refetch} /></div>;

  if (data.systems.length === 0) {
    return (
      <div className="inc-page risk-page">
        {header(intro)}
        <EmptyState title={scope.ownerId ? t('Non sei responsabile di nessun impiego.') : t('Il registro non ha ancora impieghi.')}>
          {t('I documenti richiesti dipendono dagli obblighi di ciascun impiego: quando ce ne sarà uno, qui vedrai che cosa manca.')}
          {' '}{tx('Per cominciare, apri il <link>registro degli impieghi</link>.', { link: (c) => <Link to="/sistemi">{c}</Link> })}
        </EmptyState>
      </div>
    );
  }

  const isMine = (d: RequiredDoc) => samePerson(d.who, me?.name);
  const needsFile = (d: RequiredDoc) => d.state === 'missing' || d.state === 'old';
  const mineFirst = (a: RequiredDoc, b: RequiredDoc) => Number(isMine(b) && needsFile(b)) - Number(isMine(a) && needsFile(a));
  // il responsabile vede i suoi impieghi più quelli di altri dove un documento è affidato a lui
  const inScope = new Set(data.systems.map((s) => s.id));
  const visible = data.allSystems.filter(
    (s) => inScope.has(s.id) || requiredDocs(data.chains.get(s.id), data.controls.get(s.id), s.ownerName).some((d) => isMine(d) && needsFile(d)),
  );
  const perSystem = visible.map((s) => {
    const docs = requiredDocs(data.chains.get(s.id), data.controls.get(s.id), s.ownerName);
    return { s, docs, counts: docCounts(docs), read: data.chains.has(s.id) };
  });
  const families = [...new Set(perSystem.flatMap((x) => x.docs.map((d) => d.family)))].sort((a, b) => a.localeCompare(b, locale()));
  const wanted = (d: RequiredDoc) =>
    (!famF || d.family === famF) &&
    (stateF === 'tutti' ? true : stateF === 'approvare' ? d.state === 'review' : needsFile(d));
  const shown = perSystem
    .filter((x) => !sysF || x.s.id === sysF)
    .map((x) => ({ ...x, list: x.docs.filter(wanted).sort(mineFirst), mine: x.docs.filter((d) => isMine(d) && needsFile(d)).length }))
    .filter((x) => x.list.length > 0)
    // prima gli impieghi dove qualcosa tocca a chi guarda, poi quelli con più mancanze
    .sort((a, b) => b.mine - a.mine || b.counts.missing - a.counts.missing || b.counts.old - a.counts.old || a.s.code.localeCompare(b.s.code));
  const totals = perSystem.reduce((a, x) => ({ missing: a.missing + x.counts.missing, old: a.old + x.counts.old, review: a.review + x.counts.review, present: a.present + x.counts.present }), { missing: 0, old: 0, review: 0, present: 0 });
  const myDocs = perSystem.flatMap((x) => x.docs.filter((d) => needsFile(d) && isMine(d) && d.control).map((d) => ({ s: x.s, d })));
  const uploader = canUpload(me?.role);
  const reviewTasks = (tasks.data ?? []).filter((x) => x.category === 'evidence_review');
  const reviewTaskFor = (s: SystemListItem, d: RequiredDoc) =>
    d.state === 'review' && d.evidence ? reviewTasks.find((x) => x.systemId === s.id && x.title.includes(d.evidence!.title)) ?? null : null;

  const tally = [
    totals.missing ? tp('manca un documento|mancano {count} documenti', totals.missing) : '',
    totals.old ? tp('uno va aggiornato|{count} vanno aggiornati', totals.old) : '',
  ].filter(Boolean).join(t(' e '));
  const lead = myDocs.length
    ? `${tp('Un documento tocca a te: è in cima all’elenco.|{count} documenti toccano a te: sono in cima all’elenco.', myDocs.length)}${tally ? ` ${t('In tutto {tally}.', { tally })}` : ''}`
    : totals.missing + totals.old > 0
      ? `${tp('Mancano {count} documento|Mancano {count} documenti', totals.missing)} ${tp('e {count} va aggiornato,|e {count} vanno aggiornati,', totals.old)} ${tp('su {count} impiego. Nessuno tocca a te.|su {count} impieghi. Nessuno tocca a te.', perSystem.length)}`
      : totals.review
        ? t('Nessun documento manca sui {n} impieghi; {r} aspettano l’approvazione.', { n: perSystem.length, r: totals.review })
        : t('Nessun documento manca sui {n} impieghi.', { n: perSystem.length });
  const first = myDocs[0];
  const cta = first ? { label: t('Carica il primo che ti spetta'), onClick: () => upload.open({ systemId: first.s.id, systemName: first.s.shortName, control: first.d.control!, what: first.d.name }) } : null;

  const download = (d: RequiredDoc) => {
    if (!d.evidence) return;
    setAnnounce('');
    void downloadEvidenceFile(d.evidence.id, d.evidence.title).catch((err) => setAnnounce(errorMessage(err)));
  };

  // altri documenti stanno nei presidi che li gestiscono: si indicano solo quelli che l'utente può aprire
  const role = me?.role ?? null;
  const navItem = (to: string) => NAV_GROUPS.flatMap((g) => g.items).find((i) => i.to === to);
  const elsewhere = [
    { to: '/fornitori', text: t('contratti, accordi sul trattamento dei dati (DPA) e verifiche dei fornitori') },
    { to: '/verifiche', text: t('rapporti delle verifiche indipendenti e dei rilievi') },
    { to: '/incidenti', text: t('analisi delle cause e notifiche degli incidenti') },
    { to: '/sorveglianza', text: t('registri della sorveglianza umana') },
  ].filter((x) => {
    const it = navItem(x.to);
    return !!it && isVisible(it, active, role, isAdmin);
  });

  return (
    <div className="inc-page risk-page">
      {header(
        lead,
        cta,
        first
          ? { who: 'you', does: t('caricare «{doc}» per {system}', { doc: first.d.name, system: first.s.shortName }) }
          : { who: 'none', label: t('Niente da caricare per te'), meanwhile: t('chi deve produrre ogni documento è scritto sulla sua riga.') },
      )}
      <ScopeNote scope={scope} count={data.systems.length} />
      <PartialNotice failed={data.failed} onRetry={p.refetch} />
      {upload.notice}
      {announce && <p className="notice notice--warn" role="alert">{announce}</p>}

      <section className="card risk-steps" aria-labelledby="docs-how-h">
        <h2 id="docs-how-h" className="risk-steps__title">{t('Come si fa')}</h2>
        <ol className="risk-steps__list">
          <li>{tx('<b>Trova il documento che manca.</b> Quelli che toccano a te sono in cima, con «Da caricare da te». «Che cos’è e che cosa deve contenere» spiega che cosa preparare.', { b: (c) => <strong>{c}</strong> })}</li>
          <li>{tx('<b>Premi «Carica il documento»</b> sulla riga e scegli il file ({formats}, al massimo {mb} MB).', { b: (c) => <strong>{c}</strong>, formats: UPLOAD_FORMATS, mb: UPLOAD_MAX_MB })}</li>
          <li>{tx('<b>Lo approva una seconda persona</b> (Compliance o il CAIO, mai chi lo carica). Fino ad allora il documento risulta «Da approvare».', { b: (c) => <strong>{c}</strong> })}</li>
        </ol>
        {!uploader && <p className="small muted risk-tight">{t('Il tuo ruolo legge i documenti ma non ne carica.')}</p>}
      </section>

      <ul className="risk-doc-totals" aria-label={t('Riepilogo dei documenti')}>
        <li><span className="risk-over__n">{totals.missing}</span> {t('mancano')}</li>
        <li><span className="risk-over__n">{totals.old}</span> {t('da aggiornare')}</li>
        <li><span className="risk-over__n">{totals.review}</span> {t('da approvare')}</li>
        <li><span className="risk-over__n">{totals.present}</span> {t('ci sono')}</li>
      </ul>

      <form className="filters card" role="search" aria-label={t('Filtra i documenti')} onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label htmlFor={ids.state} className="field__label">{t('Mostra')}</label>
          <select id={ids.state} className="select" value={stateF} onChange={(e) => update('stato', e.target.value)}>
            {STATE_FILTERS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.sys} className="field__label">{t('Impiego')}</label>
          <select id={ids.sys} className="select" value={sysF} onChange={(e) => update('impiego', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {perSystem.map((x) => (
              <option key={x.s.id} value={x.s.id}>{x.s.shortName}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.fam} className="field__label">{t('Tipo di documento')}</label>
          <select id={ids.fam} className="select" value={famF} onChange={(e) => update('tipo', e.target.value)}>
            <option value="">{t('Tutti')}</option>
            {families.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        </div>
      </form>

      <section aria-labelledby="docs-h" className="risk-groups">
        <h2 id="docs-h" className="sr-only">{t('Documenti per impiego')}</h2>
        {shown.length === 0 ? (
          <div className="notice" role="status">
            {stateF === 'tutti'
              ? t('Nessun documento richiesto con questi filtri.')
              : stateF === 'approvare'
                ? t('Nessun documento aspetta l’approvazione con questi filtri.')
                : tx('<b>Niente da produrre o aggiornare</b> con questi filtri. Scegli «Tutti i documenti richiesti» per vedere anche quelli che ci sono già.', { b: (c) => <strong>{c}</strong> })}
          </div>
        ) : (
          shown.map((x) => (
            <article key={x.s.id} className="card risk-docsys" aria-label={t('Documenti di {name}', { name: x.s.shortName })}>
              <div className="risk-group__head">
                <h3 className="risk-group__title"><SystemLink s={x.s} /></h3>
                <span className="small">
                  {tp('{count} manca|{count} mancano', x.counts.missing)} · {t('{n} da aggiornare', { n: x.counts.old })} · {t('{n} da approvare', { n: x.counts.review })} · {t('{n} ci sono', { n: x.counts.present })}
                </span>
              </div>
              <div className="small muted">{x.s.ownerName ? t('Responsabile {name}', { name: x.s.ownerName }) : t('Senza responsabile')}</div>
              <ul className="risk-doc-list">
                {x.list.map((d) => (
                  <DocRow key={d.key} d={d} s={x.s} mine={isMine(d)} uploader={uploader} reviewTask={reviewTaskFor(x.s, d)} onUpload={upload.open} onDownload={download} />
                ))}
              </ul>
            </article>
          ))
        )}
        {perSystem.some((x) => !x.read) && (
          <p className="small muted">{t('Per {names} l’elenco dei documenti non si è potuto leggere.', { names: perSystem.filter((x) => !x.read).map((x) => x.s.shortName).join(', ') })}</p>
        )}
      </section>

      {elsewhere.length > 0 && (
        <section className="card" aria-labelledby="docs-else-h">
          <h2 id="docs-else-h" className="card__title">{t('Altri documenti, nei presidi che li gestiscono')}</h2>
          <ul className="plain-list small">
            {elsewhere.map((x) => (
              <li key={x.to}>
                <Link to={x.to}>{navItem(x.to)?.label}</Link>: {x.text}.
              </li>
            ))}
          </ul>
        </section>
      )}

      <SourceNote readAt={p.readAt} catalogVersion={data.catalogVersion} rulesVersion={data.rulesVersion}>
        {t('i documenti attesi dai controlli degli obblighi di ogni impiego e le prove caricate')}
      </SourceNote>
      {upload.dialog}
    </div>
  );
}
