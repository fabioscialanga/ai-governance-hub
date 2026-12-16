import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { Shell } from './components/Shell';
import { HomeEntry } from './features/demo/DemoWelcome';
import { ComingSoonPage, ModuleGate, NotFoundPage } from './features/ComingSoonPage';
import { ModulesPage } from './features/modules/ModulesPage';
import { OrgAuditPage } from './features/audit/OrgAuditPage';
import { AuditChainPage } from './features/platform/AuditChainPage';
import { JobFailuresPage } from './features/platform/JobFailuresPage';
import { SecurityEventsPage } from './features/platform/SecurityEventsPage';
import { InitiativesPage } from './features/initiatives/InitiativesPage';
import { InitiativePage } from './features/initiatives/InitiativePage';
import { ComparisonPage } from './features/thirdphase/ComparisonPage';
import { CulturePage } from './features/thirdphase/CulturePage';
import { ExperiencesPage } from './features/thirdphase/ExperiencesPage';
import { IntegrationsPage } from './features/thirdphase/IntegrationsPage';
import { RegistryPage } from './features/registry/RegistryPage';
import { SystemPage } from './features/system/SystemPage';
import { TasksPage } from './features/tasks/TasksPage';
import { OnboardingPage } from './features/onboarding/OnboardingPage';
import { AssistantKeyPage, ConfigIndex, ConfigLayout, MailSettingsPage } from './features/config/ConfigPages';
import { COMING_SOON_ITEMS } from './routes';
import { t } from './i18n';
import { Loading } from './components/States';
import { IncidentsPage } from './features/incidents/IncidentsPage';
import { IncidentPage } from './features/incidents/IncidentPage';
import { ActionsPage } from './features/actions/ActionsPage';
import { ActionPage } from './features/actions/ActionPage';
import { PeoplePage } from './features/people/PeoplePage';
import { CollectionPage } from './features/people/CollectionPage';
import { ImportPage } from './features/people/ImportPage';
import { MyQualificationsPage } from './features/people/MyQualificationsPage';
import { VendorsPage } from './features/vendors/VendorsPage';
import { VendorPage } from './features/vendors/VendorPage';
import { AssessmentPage } from './features/vendors/AssessmentPage';
import { DisputePage } from './features/vendors/DisputePage';
import { RenewalPage } from './features/vendors/RenewalPage';
import { VendorRedirect } from './features/vendors/VendorLinks';
import { OversightPage } from './features/oversight/OversightPage';
import { DecisionPointPage } from './features/oversight/DecisionPointPage';
import { AuditPage } from './features/assurance/AuditPage';
import { PlanPage } from './features/assurance/PlanPage';
import { EngagementPage } from './features/assurance/EngagementPage';
import { FindingPage } from './features/assurance/FindingPage';
import { InvolvementsPage } from './features/assurance/InvolvementsPage';
import { BoardApprovalPage } from './features/oversight/BoardApprovalPage';
import { BoardPage } from './features/board/BoardPage';
import { ReportPage } from './features/board/ReportPage';
import { LoginPage } from './features/auth/LoginPage';
import { ForcedChangePasswordPage, ForgotPasswordPage, SetPasswordPage } from './features/auth/PasswordPages';
import { RequireAccess } from './features/auth/RequireAccess';
import { MyAccessPage } from './features/auth/MyAccessPage';
import { UsersAdminPage } from './features/auth/UsersAdminPage';
import { GlossaryPage } from './features/GlossaryPage';
import { RiskPage } from './features/risk/RiskPage';
import { ControlsPage } from './features/risk/ControlsPage';
import { DocsPage } from './features/risk/DocsPage';
import { ShadowPage } from './features/shadow/ShadowPage';
import { ReportUsePage } from './features/shadow/ReportUsePage';
import { CasePage } from './features/shadow/CasePage';
import { ToolsPage } from './features/shadow/ToolsPage';

// Il Wizard si carica a parte: il resto dell'app non ne paga il peso.
const WizardHome = lazy(() => import('./features/wizard/WizardHome').then((m) => ({ default: m.WizardHome })));
const WizardSessionPage = lazy(() => import('./features/wizard/WizardSessionPage').then((m) => ({ default: m.WizardSessionPage })));
const WizardExamPage = lazy(() => import('./features/wizard/WizardExamPage').then((m) => ({ default: m.WizardExamPage })));
const AssistantSettingsPage = lazy(() => import('./features/wizard/AssistantSettingsPage').then((m) => ({ default: m.AssistantSettingsPage })));
const WizardAuditPage = lazy(() => import('./features/wizard/WizardAuditPage').then((m) => ({ default: m.WizardAuditPage })));
const wz = (el: ReactNode) => <Suspense fallback={<Loading lines={5} label={t('Caricamento del Wizard…')} />}>{el}</Suspense>;

const TITLES: [RegExp, string][] = [
  [/^\/$/, t('Dashboard')],
  [/^\/attivita/, t('Le mie attività')],
  [/^\/sistemi\/.+/, t('Scheda impiego')],
  [/^\/sistemi/, t('Impieghi AI')],
  [/^\/presidi/, t('Presidi attivi')],
  [/^\/rischio/, t('Rischio e conformità')],
  [/^\/controlli/, t('Controlli e prove')],
  [/^\/documentazione/, t('Documentazione')],
  [/^\/incidenti\/.+/, t('Incidente')],
  [/^\/incidenti/, t('Incidenti')],
  [/^\/azioni\/.+/, t('Azione')],
  [/^\/azioni/, t('Azioni')],
  [/^\/fornitori\/[^/]+\/contestazioni\//, t('Contestazione al fornitore')],
  [/^\/fornitori\/[^/]+\/verifiche\//, t('Verifica del fornitore')],
  [/^\/fornitori\/[^/]+\/rinnovo/, t('Rinnovo del contratto')],
  [/^\/fornitori\/.+/, t('Fornitore')],
  [/^\/fornitori/, t('Fornitori')],
  [/^\/verifiche\/piano\//, t('Piano delle verifiche')],
  [/^\/verifiche\/incarichi\//, t('Verifica')],
  [/^\/verifiche\/rilievi\//, t('Rilievo')],
  [/^\/verifiche\/coinvolgimenti/, t('Coinvolgimenti registrati')],
  [/^\/verifiche/, t('Verifiche indipendenti')],
  [/^\/shadow-ai\/segnala/, t('Segnala un uso')],
  [/^\/shadow-ai\/casi\//, t('Uso non autorizzato')],
  [/^\/shadow-ai/, t('Usi non autorizzati')],
  [/^\/strumenti/, t('Strumenti che puoi usare')],
  [/^\/board\/report\//, t('Relazione al vertice')],
  [/^\/board/, t('Relazione al vertice')],
  [/^\/sorveglianza\/punti\//, t('Punto decisionale')],
  [/^\/sorveglianza/, t('Sorveglianza umana')],
  [/^\/persone\/scheda/, t('Scheda di rilevazione')],
  [/^\/persone\/importa/, t('Importa da file')],
  [/^\/persone/, t('Persone e competenze')],
  [/^\/mie-qualificazioni/, t('Le mie qualificazioni')],
  [/^\/storia/, t('Storia dell’organizzazione')],
  [/^\/registro/, t('Registro non alterabile')],
  [/^\/giro-automatico/, t('Giro automatico')],
  [/^\/sicurezza/, t('Sicurezza degli accessi')],
  [/^\/iniziative/, t('Iniziative e valore')],
  [/^\/confronto/, t('Confronto')],
  [/^\/esperienze/, t('Esperienze d’uso')],
  [/^\/cultura/, t('Cultura e adesione')],
  [/^\/collegamenti/, t('Collegamenti con altri sistemi')],
  [/^\/il-mio-accesso/, t('Il mio accesso')],
  [/^\/accedi/, t('Accedi')],
  [/^\/password\/dimenticata/, t('Password dimenticata')],
  [/^\/password\/imposta/, t('Scegli la password')],
  [/^\/password\/cambia/, t('Scegli la tua password')],
  [/^\/utenti/, t('Utenti e accessi')],
  [/^\/primi-passi/, t('Primi passi')],
  [/^\/configurazione\/posta/, t('Posta in uscita')],
  [/^\/configurazione/, t('Assistente del Wizard: la chiave')],
  [/^\/wizard\/campione\/.+/, t('Esame del Wizard in sola lettura')],
  [/^\/wizard\/campione/, t('Campione degli esami del Wizard')],
  [/^\/wizard\/assistente/, t('Assistente del Wizard')],
  [/^\/wizard\/.+\/esame/, t('Esame della proposta del Wizard')],
  [/^\/wizard/, t('Wizard')],
];

/** Titolo del documento per ogni vista (utile a screen reader e cronologia). */
function useDocumentTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    const title =
      TITLES.find(([re]) => re.test(pathname))?.[1] ??
      COMING_SOON_ITEMS.find((i) => i.to === pathname)?.label ??
      (pathname === '/navigator' ? t('Chiedi all’assistente') : null);
    document.title = title ? `${title} — AI Governance Hub` : 'AI Governance Hub';
  }, [pathname]);
}

export function App() {
  useDocumentTitle();
  return (
    <Routes>
      {/* Pagine dell'accesso: fuori dal guscio, raggiungibili senza sessione. */}
      <Route path="accedi" element={<LoginPage />} />
      <Route path="password/dimenticata" element={<ForgotPasswordPage />} />
      <Route path="password/imposta/:token" element={<SetPasswordPage />} />
      <Route path="password/cambia" element={<ForcedChangePasswordPage />} />
      <Route
        element={
          <RequireAccess>
            <Shell />
          </RequireAccess>
        }
      >
        {/* con i dati inventati, alla prima apertura: tre percorsi invece della Dashboard del CAIO (M18) */}
        <Route index element={<HomeEntry />} />
        <Route path="attivita" element={<TasksPage />} />
        <Route path="attivita/:taskId" element={<TasksPage />} />
        <Route path="sistemi" element={<RegistryPage />} />
        <Route path="sistemi/:systemId" element={<SystemPage />} />
        {/* Viste trasversali (bozza rischio-0.1.0): presidi sempre attivi, composte dalle API esistenti. */}
        <Route path="rischio" element={<ModuleGate module="classification" title={t('Rischio e conformità')}><RiskPage /></ModuleGate>} />
        <Route path="controlli" element={<ModuleGate module="evidence" title={t('Controlli e prove')}><ControlsPage /></ModuleGate>} />
        <Route path="documentazione" element={<ModuleGate module="evidence" title={t('Documentazione')}><DocsPage /></ModuleGate>} />
        {COMING_SOON_ITEMS.map((i) => {
          const page = <ComingSoonPage title={i.label} module={i.comingSoon?.module} release={i.comingSoon?.release} />;
          return (
            <Route
              key={i.to}
              path={i.to.slice(1)}
              element={i.module ? <ModuleGate module={i.module} title={i.label}>{page}</ModuleGate> : page}
            />
          );
        })}
        <Route
          path="navigator"
          element={
            <ModuleGate module="navigator" title={t('Chiedi all’assistente')}>
              <ComingSoonPage title={t('Chiedi all’assistente')} module={t('Assistente (domande e risposte)')} release={t('una versione successiva')} />
            </ModuleGate>
          }
        />
        <Route path="wizard" element={wz(<WizardHome />)} />
        <Route path="wizard/campione" element={wz(<WizardAuditPage />)} />
        <Route path="wizard/assistente" element={wz(<AssistantSettingsPage />)} />
        <Route path="wizard/campione/:sessionId" element={wz(<WizardExamPage audit />)} />
        <Route path="wizard/:sessionId" element={wz(<WizardSessionPage />)} />
        <Route path="wizard/:sessionId/esame" element={wz(<WizardExamPage />)} />
        <Route path="incidenti" element={<ModuleGate module="incidents" title={t('Incidenti')}><IncidentsPage /></ModuleGate>} />
        {/* Il singolo incidente e le azioni restano leggibili anche a presidio spento (contratto 0.7.0, sola lettura). */}
        <Route path="incidenti/:incidentId" element={<IncidentPage />} />
        <Route path="azioni" element={<ActionsPage />} />
        <Route path="azioni/:actionId" element={<ActionPage />} />
        {/* Presidio Fornitori (contratto 0.9.0, AF): anche le letture richiedono il presidio attivo. */}
        <Route path="fornitori" element={<ModuleGate module="vendors" title={t('Fornitori')}><VendorsPage /></ModuleGate>} />
        <Route path="fornitori/apri/:kind/:id" element={<ModuleGate module="vendors" title={t('Fornitori')}><VendorRedirect /></ModuleGate>} />
        <Route path="fornitori/:vendorId" element={<ModuleGate module="vendors" title={t('Fornitore')}><VendorPage /></ModuleGate>} />
        <Route path="fornitori/:vendorId/verifiche/:assessmentId" element={<ModuleGate module="vendors" title={t('Verifica del fornitore')}><AssessmentPage /></ModuleGate>} />
        <Route path="fornitori/:vendorId/contestazioni/:disputeId" element={<ModuleGate module="vendors" title={t('Contestazione al fornitore')}><DisputePage /></ModuleGate>} />
        <Route path="fornitori/:vendorId/rinnovo" element={<ModuleGate module="vendors" title={t('Rinnovo del contratto')}><RenewalPage /></ModuleGate>} />
        {/* Presidio Sorveglianza umana (bozza sorv-0.1.0): anche le letture richiedono il presidio attivo. */}
        <Route path="sorveglianza" element={<ModuleGate module="oversight" title={t('Sorveglianza umana')}><OversightPage /></ModuleGate>} />
        <Route path="sorveglianza/punti/:pointId" element={<ModuleGate module="oversight" title={t('Punto decisionale')}><DecisionPointPage /></ModuleGate>} />
        <Route path="sorveglianza/punti/:pointId/approvazione" element={<ModuleGate module="oversight" title={t('Approvazione del controllo umano')}><BoardApprovalPage /></ModuleGate>} />
        {/* Presidio Verifiche indipendenti (bozza audit-0.1.0): anche le letture richiedono il presidio attivo. */}
        <Route path="verifiche" element={<ModuleGate module="assurance" title={t('Verifiche indipendenti')}><AuditPage /></ModuleGate>} />
        <Route path="verifiche/piano/:planId" element={<ModuleGate module="assurance" title={t('Piano delle verifiche')}><PlanPage /></ModuleGate>} />
        <Route path="verifiche/incarichi/:engagementId" element={<ModuleGate module="assurance" title={t('Verifica')}><EngagementPage /></ModuleGate>} />
        <Route path="verifiche/rilievi/:findingId" element={<ModuleGate module="assurance" title={t('Rilievo')}><FindingPage /></ModuleGate>} />
        <Route path="verifiche/coinvolgimenti" element={<ModuleGate module="assurance" title={t('Coinvolgimenti registrati')}><InvolvementsPage /></ModuleGate>} />
        <Route path="audit" element={<Navigate to="/verifiche" replace />} />
        <Route path="board" element={<ModuleGate module="board_reporting" feature="board_reports" title={t('Relazione al vertice')}><BoardPage /></ModuleGate>} />
        <Route path="board/report/:reportId" element={<ModuleGate module="board_reporting" feature="board_reports" title={t('Relazione al vertice')}><ReportPage /></ModuleGate>} />
        <Route path="iniziative" element={<ModuleGate module="value" feature="initiatives" title={t('Iniziative e valore')}><InitiativesPage /></ModuleGate>} />
        <Route path="iniziative/:id" element={<ModuleGate module="value" feature="initiatives" title={t('Iniziative e valore')}><InitiativePage /></ModuleGate>} />
        {/* Terza fase (M19): Confronto, Cultura e adesione, Collegamenti — contratti conf-0.1.0, cul-0.1.2, col-0.1.0. */}
        <Route path="confronto" element={<ModuleGate module="benchmark" feature="internal_comparison" title={t('Confronto')}><ComparisonPage /></ModuleGate>} />
        <Route path="esperienze" element={<ModuleGate module="culture" feature="experiences" title={t('Esperienze d’uso')}><ExperiencesPage /></ModuleGate>} />
        <Route path="cultura" element={<ModuleGate module="culture" feature="survey_import" title={t('Cultura e adesione')}><CulturePage /></ModuleGate>} />
        {/* Le letture dei collegamenti restano ammesse a presidio spento (col-0.1.0 §15.4): la pagina lo dice. */}
        <Route path="collegamenti" element={<IntegrationsPage />} />
        <Route path="shadow-ai" element={<ModuleGate module="shadow_ai" feature="shadow_cases" title={t('Usi non autorizzati')}><ShadowPage /></ModuleGate>} />
        <Route path="shadow-ai/segnala" element={<ModuleGate module="shadow_ai" feature="shadow_cases" title={t('Segnala un uso')}><ReportUsePage /></ModuleGate>} />
        <Route path="shadow-ai/casi/:caseId" element={<ModuleGate module="shadow_ai" feature="shadow_cases" title={t('Uso non autorizzato')}><CasePage /></ModuleGate>} />
        <Route path="strumenti" element={<ModuleGate module="shadow_ai" feature="shadow_cases" title={t('Strumenti che puoi usare')}><ToolsPage /></ModuleGate>} />
        <Route path="persone" element={<ModuleGate module="people" title={t('Persone e competenze')}><PeoplePage /></ModuleGate>} />
        <Route path="persone/scheda/:collectionId" element={<CollectionPage />} />
        <Route path="persone/importa" element={<ModuleGate module="people" title={t('Importa da file')}><ImportPage /></ModuleGate>} />
        {/* «Le mie qualificazioni» funziona anche a presidio spento (contratto mvp3 §2.8) */}
        <Route path="mie-qualificazioni" element={<MyQualificationsPage />} />
        <Route path="presidi" element={<ModulesPage />} />
        <Route path="storia" element={<OrgAuditPage />} />
        <Route path="registro" element={<AuditChainPage />} />
        <Route path="giro-automatico" element={<JobFailuresPage />} />
        <Route path="sicurezza" element={<SecurityEventsPage />} />
        <Route path="il-mio-accesso" element={<MyAccessPage />} />
        <Route path="utenti" element={<UsersAdminPage />} />
        <Route path="primi-passi" element={<OnboardingPage />} />
        <Route path="configurazione" element={<ConfigLayout />}>
          <Route index element={<ConfigIndex />} />
          <Route path="assistente" element={<AssistantKeyPage />} />
          <Route path="posta" element={<MailSettingsPage />} />
        </Route>
        <Route path="parole" element={<GlossaryPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
