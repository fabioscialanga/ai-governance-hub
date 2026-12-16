import { useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { useActiveModules, useAuditTrail, useComplianceChain, useMe, useProposals, useShortNameOf, useSystem } from '../../api/hooks';
import { useSystemOversight } from '../../api/oversight';
import { useSystemAssurance } from '../../api/assurance';
import type { ProfileFact, Proposal, SystemDetail } from '../../api/types';
import { ProposalCard } from '../../components/ProposalCard';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { StatusHeader } from '../../components/StatusHeader';
import { mediumDate, statusLabel } from '../../lib/format';
import { USE_VS_APP } from '../../lib/vocabulary';
import { WhyItMatters } from '../../components/WhyItMatters';
import { useVocabulary, type Vocabulary } from '../../lib/useVocabulary';
import { ProfileDialog } from './ProfileDialog';
import { AuditList } from '../../components/AuditList';
import { PendingDeclarationCard } from './PendingDeclarationCard';
import { ComplianceChainPanel } from './ComplianceChainPanel';
import { useSystemPlan } from './NextStep';
import { MissingList, missingItems } from './MissingList';
import { SystemSummary } from './SystemSummary';
import { OwnerChange } from './OwnerChange';
import { ShortNameEdit } from './ShortName';
import { UploadEvidenceDialog } from './UploadEvidenceDialog';
import { UpdateWithWizard } from '../wizard/WizardEntry';
import { SystemOversight } from '../oversight/SystemOversight';
import { SystemAssurance } from '../assurance/SystemAssurance';
import { canUpload } from '../risk/RiskShared';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

/**
 * Schede raggruppate per ciò che si vuole fare. «Riepilogo» è la pagina di atterraggio;
 * le schede vuote o non pertinenti al ruolo non compaiono.
 */
const ALL_TABS = [
  { key: 'riepilogo', label: t('Riepilogo') },
  { key: 'manca', label: t('Che cosa manca') },
  { key: 'prove', label: t('Prove e documenti') },
  { key: 'controlli', label: t('Controlli umani e verifiche') },
  { key: 'scheda', label: t('Che cos’è') },
  { key: 'storia', label: t('Storia') },
] as const;
type TabKey = (typeof ALL_TABS)[number]['key'];
/** Indirizzi di prima (?sezione=obblighi|panoramica|registro) restano validi. */
const OLD_TAB: Record<string, TabKey> = { obblighi: 'prove', panoramica: 'scheda', registro: 'storia' };

function UploadCard({ systemId }: { systemId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card aside-card" aria-labelledby="up-h">
      <h2 id="up-h" className="card__title">{t('Hai un documento da caricare?')}</h2>
      <p className="small muted" style={{ margin: 0 }}>
        {t('Per esempio una valutazione del rischio o un registro. Se sai a quale obbligo serve, caricalo dalla sua riga in «Che cosa manca»; altrimenti da qui. Vale dopo l’approvazione di una seconda persona.')}
      </p>
      <button type="button" className="btn btn--outline-blue" onClick={() => setOpen(true)}>
        {t('Carica un documento')}
      </button>
      {open && <UploadEvidenceDialog systemId={systemId} onClose={() => setOpen(false)} />}
    </section>
  );
}

function AuditPanel({ systemId }: { systemId: string }) {
  const { data, isPending, isError, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useAuditTrail(systemId, 50);
  if (isPending) return <Loading lines={6} />;
  if (isError) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const items = data.pages.flatMap((p) => p.items);
  if (items.length === 0) return <EmptyState title={t('Nessun evento registrato.')} />;
  return (
    <div className="chain">
      <h2 className="card__title">{t('Storia')}</h2>
      <p className="small muted" style={{ margin: 0 }}>
        {t('Tutto ciò che è successo su questo impiego: chi, quando, che cosa e perché. Non si può modificare né cancellare. I fatti più recenti sono in alto.')}
      </p>
      <AuditList items={items} />
      {hasNextPage && (
        <button type="button" className="btn" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
          {isFetchingNextPage ? t('Caricamento…') : t('Mostra i fatti precedenti')}
        </button>
      )}
    </div>
  );
}

function answerText(f: ProfileFact, voc: Vocabulary): string {
  if (f.value === null) return t('non lo sappiamo ancora');
  if (typeof f.value === 'boolean') return f.value ? t('sì') : t('no');
  return voc.valueText(f.key, f.value);
}

function OverviewPanel({ s, canAnswer, onAnswer }: { s: SystemDetail; canAnswer: boolean; onAnswer: () => void }) {
  const sn = useShortNameOf();
  const voc = useVocabulary();
  const rows: [string, string | null][] = [
    [t('A che cosa serve'), s.purpose.purpose ?? s.description],
    [t('Processo supportato'), s.purpose.process],
    [t('Chi lo usa'), s.purpose.users],
    [t('Utenti stimati'), s.purpose.estimatedUsers !== null ? t('circa {n}', { n: s.purpose.estimatedUsers }) : null],
    [t('Su chi ha effetto'), s.purpose.impactedPersons],
    [t('Quanto decide da solo'), s.purpose.autonomy],
    [t('Responsabile dell’impiego'), s.ownerName],
    [t('Responsabile per il business'), s.businessOwnerName],
    [t('Software che lo ospita (applicativo)'), s.application ? `${s.application.name}${s.application.vendorName ? ` · ${s.application.vendorName}` : ''}` : s.applicationName],
    [t('Tipo di AI'), s.technology.type ?? s.systemType],
    [t('Modello'), [s.technology.model, s.technology.version].filter(Boolean).join(' ') || null],
    [t('Chi fornisce la tecnologia'), s.technology.provider ?? s.providerName],
    [t('Dove gira (hosting)'), s.technology.hosting],
    [t('Dati che usa'), s.data.categories.length ? s.data.categories.join(', ') : null],
    [t('Base giuridica per i dati personali'), s.data.legalBasis],
    [t('Dove sono i dati'), s.data.location],
    [t('Limiti d’uso decisi'), s.classification.scopeRestriction],
    [t('Sostituisce'), s.replacesSystem ? t('impiego {code} · {name}', { code: s.replacesSystem.code, name: sn(s.replacesSystem.id, s.replacesSystem.name) }) : null],
    [t('Sostituito da'), s.replacedBy ? t('impiego {code} · {name}', { code: s.replacedBy.code, name: sn(s.replacedBy.id, s.replacedBy.name) }) : null],
    [
      t('Sostituzione in attesa'),
      s.pendingReplacement
        ? (s.pendingReplacement.role === 'replaces' ? t('sostituirà {code} · {name}: la conferma Compliance', { code: s.pendingReplacement.other.code, name: sn(s.pendingReplacement.other.id, s.pendingReplacement.other.name) }) : t('sarà sostituito da {code} · {name}: la conferma Compliance', { code: s.pendingReplacement.other.code, name: sn(s.pendingReplacement.other.id, s.pendingReplacement.other.name) }))
        : null,
    ],
    [t('Stato'), statusLabel(s.status)],
    [t('Ultima revisione'), s.lastReviewAt ? mediumDate(s.lastReviewAt) : null],
    [t('Codice nel registro'), s.code],
  ];
  const shown = rows.filter(([, v]) => v);
  const facts = s.profile.facts.filter((f) => f.key.startsWith('system.') && f.key !== 'system.aiActRoles');
  return (
    <div className="chain">
      <div className="chain__head">
        <h2 className="card__title">{t('Che cos’è')}</h2>
        {!s.replacedBy && s.status !== 'retired' && <UpdateWithWizard systemId={s.id} systemName={s.shortName} />}
      </div>
      <WhyItMatters label={t('Impiego e applicativo: che differenza c’è')} why={USE_VS_APP} />
      {shown.length === 0 ? (
        <EmptyState title={t('Scheda ancora da completare.')}>
          {t('Mancano le informazioni di base. Le aggiunge il responsabile dell’impiego, anche con il Wizard.')}
        </EmptyState>
      ) : (
        <dl className="overview">
          {shown.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {facts.length > 0 && (
        <section aria-labelledby="facts-h" className="chain">
          <div className="chain__head">
            <h3 id="facts-h" className="chain-group-title">{t('Le risposte che decidono gli obblighi')}</h3>
            {canAnswer && (
              <button type="button" className="btn btn--sm btn--outline-blue" onClick={onAnswer}>
                {t('Modifica le risposte')}
              </button>
            )}
          </div>
          <dl className="overview">
            {facts.map((f) => (
              <div key={f.key}>
                <dt>{f.question ?? voc.factText(f.key).question}</dt>
                <dd className={f.value === null ? 'fact-open' : undefined}>
                  {answerText(f, voc)}
                  {f.pendingValue !== undefined && (
                    <div className="pending-tag">{t('proposta: «{value}», in attesa di conferma', { value: voc.valueText(f.key, f.pendingValue) })}</div>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}

/** Lo stato in parole: «In esercizio», «In sperimentazione fino al …». */
function stateBadge(s: SystemDetail): string {
  let b = statusLabel(s.status);
  if (s.status === 'pilot' && s.pilotStartedOn) b += ` ${t('dal {date}', { date: mediumDate(s.pilotStartedOn) })}`;
  if (s.status === 'pilot' && s.pilotEndsOn) b += ` ${s.pilotStartedOn ? t('al {date}', { date: mediumDate(s.pilotEndsOn) }) : t('fino al {date}', { date: mediumDate(s.pilotEndsOn) })}`;
  if (s.classification.scopeRestriction) b += t(' · uso limitato');
  return b;
}

export function SystemPage() {
  const { systemId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const sys = useSystem(systemId);
  const proposals = useProposals(systemId);
  const me = useMe();
  const role = me.data?.role ?? null;
  const activeModules = useActiveModules();
  const oversightOn = !!activeModules?.has('oversight') && !!role && !['hr', 'procurement'].includes(role);
  const assuranceOn = !!activeModules?.has('assurance') && !!role && !['hr', 'procurement'].includes(role);
  const oversight = useSystemOversight(systemId, oversightOn);
  const assurance = useSystemAssurance(systemId, assuranceOn);
  const chain = useComplianceChain(systemId);
  // «?rispondi=1»: arrivando da Rischio e conformità si apre subito la finestra delle domande sull'impiego
  const [profileOpen, setProfileOpen] = useState(() => params.get('rispondi') === '1');
  const created = (useLocation().state as { justCreated?: boolean; pending?: boolean } | null) ?? null;
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const s = sys.data;
  // Può rispondere alle domande: CAIO, Compliance o il responsabile dell'impiego.
  const canAnswer = !!me.data && !!s && (me.data.role === 'caio' || me.data.role === 'compliance' || me.data.id === s.ownerId);
  const openAnswers = () => setProfileOpen(true);

  const oversightData = oversightOn && oversight.data?.required ? oversight.data : null;
  // le verifiche indipendenti contano se ce n'è una pianificata, fatta, in corso o con rilievi aperti
  const a = assurance.data;
  const assuranceData = assuranceOn && a && (a.planItem || a.engagements.length > 0 || a.openFindings > 0 || a.lastCountableVerification?.date) ? a : null;
  const missingCount = chain.data ? missingItems(chain.data.rows).length : 0;
  // schede vuote o non pertinenti: nascoste
  const tabs = ALL_TABS.filter((x) => {
    if (x.key === 'manca') return missingCount > 0;
    if (x.key === 'controlli') return !!oversightData || !!assuranceData;
    return true;
  });
  const rawTab = params.get('sezione');
  const wanted = (rawTab && OLD_TAB[rawTab]) || rawTab;
  const tab: TabKey = tabs.some((t) => t.key === wanted) ? (wanted as TabKey) : 'riepilogo';

  function selectTab(key: TabKey, focus = false) {
    const next = new URLSearchParams(params);
    if (key === 'riepilogo') next.delete('sezione');
    else next.set('sezione', key);
    setParams(next, { replace: true });
    if (focus) tabRefs.current[tabs.findIndex((t) => t.key === key)]?.focus();
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    let n = i;
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = tabs.length - 1;
    else return;
    e.preventDefault();
    selectTab(tabs[n].key, true);
  }

  if (sys.isPending) {
    return (
      <>
        <h1 className="sr-only">{t('Scheda dell’impiego')}</h1>
        <Loading label={t('Caricamento della scheda dell’impiego…')} lines={5} />
      </>
    );
  }
  if (sys.isError || !s) {
    return (
      <>
        <nav aria-label={t('Percorso')} className="small muted">
          <Link to="/sistemi">{t('Impieghi AI')}</Link>
        </nav>
        <h1 className="page-title">{t('Scheda dell’impiego')}</h1>
        <ErrorState error={sys.error} onRetry={() => void sys.refetch()} />
        <p className="small">
          {tx('Se l’indirizzo è giusto, forse l’impiego è di un’altra organizzazione o non puoi vederlo: torna a <link>Impieghi AI</link> e cercalo per nome.', { link: (c) => <Link to="/sistemi">{c}</Link> })}
        </p>
      </>
    );
  }

  return <SystemPageBody s={s} canAnswer={canAnswer} openAnswers={openAnswers} profileOpen={profileOpen} closeAnswers={() => setProfileOpen(false)}
    created={created} tabs={tabs} tab={tab} selectTab={selectTab} onTabKey={onTabKey} tabRefs={tabRefs} role={role}
    oversight={oversightData} assurance={assuranceData} proposal={proposals.data?.find((p) => p.status === 'draft') ?? proposals.data?.[0]} />;
}

interface BodyProps {
  s: SystemDetail;
  canAnswer: boolean;
  openAnswers: () => void;
  profileOpen: boolean;
  closeAnswers: () => void;
  created: { justCreated?: boolean; pending?: boolean } | null;
  tabs: { key: TabKey; label: string }[];
  tab: TabKey;
  selectTab: (k: TabKey, focus?: boolean) => void;
  onTabKey: (e: KeyboardEvent<HTMLButtonElement>, i: number) => void;
  tabRefs: MutableRefObject<(HTMLButtonElement | null)[]>;
  role: string | null;
  oversight: Parameters<typeof SystemSummary>[0]['oversight'];
  assurance: Parameters<typeof SystemSummary>[0]['assurance'];
  proposal: Proposal | undefined;
}

function SystemPageBody({ s, canAnswer, openAnswers, profileOpen, closeAnswers, created, tabs, tab, selectTab, onTabKey, tabRefs, role, oversight, assurance, proposal }: BodyProps) {
  const plan = useSystemPlan({ system: s, canAnswer, onAnswer: openAnswers, onShowMissing: () => selectTab(tabs.some((x) => x.key === 'manca') ? 'manca' : 'prove', true) });
  // Compliance, CAIO e chi verifica partono dalla griglia completa aperta; gli altri dall'elenco semplice
  const expert = role === 'compliance' || role === 'caio' || role === 'auditor';
  const tone = plan.tone === 'calm' ? 'done' : plan.tone === 'fix' ? 'warn' : 'default';

  return (
    <>
      <section aria-label={t('Situazione e prossimo passo')}>
        <StatusHeader
          crumbs={
            <>
              <Link to="/sistemi">{t('Impieghi AI')}</Link> / <span aria-current="page">{s.shortName}</span>
            </>
          }
          badge={{ text: stateBadge(s), tone: s.status === 'suspended' ? 'warn' : 'calm' }}
          title={s.shortName}
          status={s.description && s.description !== s.name ? s.description : s.name !== s.shortName ? s.name : s.description || t('Impiego dell’AI censito nel registro: la descrizione non c’è ancora.')}
          actor={plan.actor}
          action={plan.action}
          tone={tone}
        >
          {(s.name !== s.shortName || canAnswer) && (
            <p className="small muted" style={{ margin: 0 }}>
              {s.name !== s.shortName && s.description && s.description !== s.name ? <>{t('Nome completo: «{name}». ', { name: s.name })}</> : null}
              {canAnswer && <ShortNameEdit systemId={s.id} shortName={s.shortName} fullName={s.name} />}
              {canAnswer && s.status !== 'retired' && (
                <>
                  {' · '}
                  <OwnerChange systemId={s.id} shortName={s.shortName} ownerId={s.ownerId} ownerName={s.ownerName} draft={s.status === 'draft'} />
                </>
              )}
            </p>
          )}
          {plan.lines.length > 0 && (
            <div className="sys-next__lines">
              {plan.lines.map((l) => (
                <p key={l}>{l}</p>
              ))}
            </div>
          )}
        </StatusHeader>
      </section>
      {created?.justCreated && (
        <div className="notice" role="status">
          <strong>{t('Impiego registrato.')}</strong>{' '}
          {s.pendingDeclaration
            ? t('Alcune risposte toglierebbero obblighi: valgono dopo la conferma di {name}. Intanto l’impiego parte con gli obblighi del caso più prudente, e puoi lavorarci normalmente.', { name: s.pendingDeclaration.confirmerName ?? 'Compliance' })
            : t('Il prossimo passo è qui sopra.')}
        </div>
      )}
      {s.pendingDeclaration && <PendingDeclarationCard systemId={s.id} d={s.pendingDeclaration} />}
      {profileOpen && canAnswer && <ProfileDialog systemId={s.id} facts={s.profile.facts} openFacts={s.profile.openFacts} onClose={closeAnswers} />}

      <div role="tablist" aria-label={t('Sezioni dell’impiego')} className="tabs">
        {tabs.map((x, i) => (
          <button
            key={x.key}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${x.key}`}
            aria-selected={tab === x.key}
            aria-controls={`panel-${x.key}`}
            tabIndex={tab === x.key ? 0 : -1}
            className="tab"
            onClick={() => selectTab(x.key)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {x.label}
          </button>
        ))}
      </div>

      <section role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0} className="card sys-panel">
        {tab === 'riepilogo' ? (
          <SystemSummary
            s={s}
            oversight={oversight}
            assurance={assurance}
            onShowMissing={() => selectTab('manca', true)}
            onShowControls={() => selectTab('controlli', true)}
            onShowProofs={() => selectTab('prove', true)}
          >
            {proposal && <ProposalCard proposal={proposal} verifyLabel={t('Rivedi la bozza')} qualifier="" />}
          </SystemSummary>
        ) : tab === 'manca' ? (
          <MissingList systemId={s.id} ownerName={s.ownerName} canAnswer={canAnswer} onAnswer={openAnswers} onShowFull={() => selectTab('prove', true)} />
        ) : tab === 'prove' ? (
          <div className="chain">
            {expert ? (
              <ComplianceChainPanel systemId={s.id} canAnswer={canAnswer} onAnswer={openAnswers} />
            ) : (
              <>
                <h2 className="card__title">{t('Prove e documenti')}</h2>
                <p className="small muted" style={{ margin: 0 }}>
                  {t('Per sapere che cosa fare basta «Che cosa manca». Qui sotto c’è il quadro completo obbligo per obbligo, utile a Compliance e a chi verifica.')}
                </p>
                <details className="collapsible">
                  <summary>{t('Mostra la vista completa (obbligo, misura, documento, approvazione)')}</summary>
                  <ComplianceChainPanel systemId={s.id} canAnswer={canAnswer} onAnswer={openAnswers} />
                </details>
              </>
            )}
            {role !== 'board' && (
              <p className="small" style={{ margin: 0 }}>
                {t('Tutti i documenti richiesti per questo impiego, con che cosa deve contenere ciascuno:')}{' '}
                <Link to={`/documentazione?impiego=${encodeURIComponent(s.id)}&stato=tutti`}>{t('apri la Documentazione')}</Link>.
              </p>
            )}
            {canUpload(role) && <UploadCard systemId={s.id} />}
          </div>
        ) : tab === 'controlli' ? (
          <div className="chain">
            <h2 className="sr-only">{t('Controlli umani e verifiche')}</h2>
            <SystemOversight systemId={s.id} />
            <SystemAssurance systemId={s.id} />
          </div>
        ) : tab === 'storia' ? (
          <AuditPanel systemId={s.id} />
        ) : (
          <OverviewPanel s={s} canAnswer={canAnswer} onAnswer={openAnswers} />
        )}
      </section>
    </>
  );
}
