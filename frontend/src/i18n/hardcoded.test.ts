import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SRC } from '../test/i18nKeys';

/**
 * Schermate già tradotte: qui non devono restare testi italiani scritti a mano fuori da t(), tp(), tx().
 * È un controllo a euristica (lettere accentate, parole italiane frequenti, verbi dei pulsanti): se un testo è
 * italiano ma va lasciato così (per esempio un nome proprio), si aggiunge «i18n-ok» in un commento sulla riga.
 * Quando si traduce una schermata, si aggiunge qui il suo file.
 */
export const TRANSLATED: string[] = [
  'App.tsx',
  'routes.ts',
  'components/Shell.tsx',
  'components/ShellViola.tsx',
  'theme.ts',
  'components/LanguageSwitch.tsx',
  // area: common
  'components/StatusHeader.tsx',
  'components/WhyItMatters.tsx',
  'components/NextStepLine.tsx',
  'components/NextStepBox.tsx',
  'components/NextStepHeader.tsx',
  'components/nextActor.ts',
  'components/PageError.tsx',
  'components/PageCrash.tsx',
  'components/States.tsx',
  'components/Stepper.tsx',
  'components/Notifications.tsx',
  'components/NudgeButton.tsx',
  'components/ReopenReductions.tsx',
  'components/RationaleDialog.tsx',
  'components/ProposalCard.tsx',
  'components/AuditList.tsx',
  'components/DeclarationSummary.tsx',
  'components/Term.tsx',
  'components/RiskTag.tsx',
  'components/Modal.tsx',
  'lib/countdown.ts',
  'lib/pendingReduction.ts',
  'features/GlossaryPage.tsx',
  'features/ComingSoonPage.tsx',
  'api/notifications.ts',
  // area: auth
  'features/auth/LoginPage.tsx',
  'features/auth/PasswordPages.tsx',
  'features/auth/parts.tsx',
  'features/auth/MyAccessPage.tsx',
  'features/auth/MfaSetup.tsx',
  'features/auth/ReauthDialog.tsx',
  'features/auth/RequireAccess.tsx',
  'features/auth/CredentialRequests.tsx',
  'features/auth/RoleProposalsTodo.tsx',
  'features/auth/RoleProposals.tsx',
  'features/auth/UserDialogs.tsx',
  'features/auth/UsersAdminPage.tsx',
  'features/auth/RingMap.tsx',
  'features/demo/DemoWelcome.tsx',
  'session/SessionContext.tsx',
  'api/auth.ts',
  'api/client.ts',
  // area: dashboard e attività
  'features/dashboard/DashboardPage.tsx',
  'features/dashboard/DashboardTodo.tsx',
  'features/dashboard/DashboardViola.tsx',
  'features/dashboard/PortfolioMap.tsx',
  'features/dashboard/mapLayout.ts',
  'features/tasks/TasksPage.tsx',
  'features/tasks/taskText.ts',
  'features/tasks/taskStories.ts',
  'features/tasks/taskStoryKit.ts',
  'features/tasks/TaskDetailPanel.tsx',
  'lib/myTurn.ts',
  // area: wizard
  'features/wizard/WizardHome.tsx',
  'features/wizard/WizardEntry.tsx',
  'features/wizard/WizardSessionPage.tsx',
  'features/wizard/WizardViola.tsx',
  'features/wizard/StoryForm.tsx',
  'features/wizard/StoryDrafts.tsx',
  'features/wizard/UnderstoodPanel.tsx',
  'features/wizard/CardForm.tsx',
  'features/wizard/SameAs.tsx',
  'features/wizard/ProposalView.tsx',
  'features/wizard/DraftPreview.tsx',
  'features/wizard/Assistant.tsx',
  'features/wizard/useDictation.ts',
  'features/wizard/wizardText.ts',
  'features/wizard/wizardAccess.ts',
  'features/wizard/useSessionForTask.ts',
  'api/wizard.ts',
  // area: esame del wizard
  'features/wizard/WizardExamPage.tsx',
  'features/wizard/ExamQuestion.tsx',
  'features/wizard/ExamAttention.tsx',
  'features/wizard/ExamAssistant.tsx',
  'features/wizard/WizardAuditPage.tsx',
  'features/wizard/AssistantSettingsPage.tsx',
  // area: impieghi e scheda impiego
  'features/registry/RegistryPage.tsx',
  'features/registry/NewSystemDialog.tsx',
  'features/system/SystemPage.tsx',
  'features/system/SystemSummary.tsx',
  'features/system/NextStep.tsx',
  'features/system/MissingList.tsx',
  'features/system/ComplianceChainPanel.tsx',
  'features/system/OwnerChange.tsx',
  'features/system/PendingDeclarationCard.tsx',
  'features/system/ShortName.tsx',
  'features/system/ProfileDialog.tsx',
  'features/system/UploadEvidenceDialog.tsx',
  'features/modules/ModulesPage.tsx',
  'lib/vocabulary.ts',
  'lib/useVocabulary.ts',
  // area: altri presidi
  // sorveglianza e vertice
  'features/oversight/oversightText.ts',
  'features/oversight/OversightShared.tsx',
  'features/oversight/OversightPage.tsx',
  'features/oversight/SystemOversight.tsx',
  'features/oversight/InternalPolicy.tsx',
  'features/oversight/DecisionPointPage.tsx',
  'features/oversight/BoardApprovalPage.tsx',
  'features/oversight/PointDialogs.tsx',
  'features/oversight/StepForms.tsx',
  'features/board/boardText.ts',
  'features/board/BoardPage.tsx',
  'features/board/BoardDialogs.tsx',
  'features/board/Composer.tsx',
  'features/board/DashboardBoard.tsx',
  'features/board/ReportDocument.tsx',
  'features/board/ReportPage.tsx',
  'api/oversight.ts',
  'api/board.ts',
  // persone, valore e cultura
  'features/people/peopleText.ts',
  'features/people/PeoplePage.tsx',
  'features/people/PeopleDialogs.tsx',
  'features/people/MyQualificationsPage.tsx',
  'features/people/CollectionPage.tsx',
  'features/people/ImportPage.tsx',
  'features/initiatives/IniShared.tsx',
  'features/initiatives/InitiativesPage.tsx',
  'features/initiatives/InitiativePage.tsx',
  'features/thirdphase/ComparisonPage.tsx',
  'features/thirdphase/CulturePage.tsx',
  'features/thirdphase/ExperiencesPage.tsx',
  'features/thirdphase/IntegrationsPage.tsx',
  'api/people.ts',
  'api/initiatives.ts',
  'api/comparison.ts',
  'api/culture.ts',
  'api/integrations.ts',
  // rischio e usi non autorizzati
  'features/risk/riskModel.ts',
  'features/risk/docGuide.ts',
  'features/risk/RiskShared.tsx',
  'features/risk/RiskPage.tsx',
  'features/risk/ControlsPage.tsx',
  'features/risk/DocsPage.tsx',
  'features/shadow/ShadowShared.tsx',
  'features/shadow/DashboardShadow.tsx',
  'features/shadow/ToolsPage.tsx',
  'features/shadow/ShadowPage.tsx',
  'features/shadow/ReportUsePage.tsx',
  'features/shadow/CasePage.tsx',
  'api/shadow.ts',
  // verifiche e registri
  'features/assurance/AuditPage.tsx',
  'features/assurance/AssuranceShared.tsx',
  'features/assurance/ConflictList.tsx',
  'features/assurance/EngagementPage.tsx',
  'features/assurance/EngagementSteps.tsx',
  'features/assurance/FindingPage.tsx',
  'features/assurance/InvolvementsPage.tsx',
  'features/assurance/PlanPage.tsx',
  'features/assurance/SystemAssurance.tsx',
  'features/assurance/assuranceText.ts',
  'features/platform/AuditChainPage.tsx',
  'features/platform/JobFailuresPage.tsx',
  'features/platform/PlatformAlerts.tsx',
  'features/platform/SecurityAttentionCard.tsx',
  'features/platform/SecurityEventsPage.tsx',
  'features/platform/platformText.ts',
  'features/audit/OrgAuditPage.tsx',
  'api/assurance.ts',
  'api/platform.ts',
  'api/securityEvents.ts',
  // fornitori
  'features/vendors/vendorText.ts',
  'features/vendors/VendorsPage.tsx',
  'features/vendors/VendorPage.tsx',
  'features/vendors/AssessmentPage.tsx',
  'features/vendors/DisputePage.tsx',
  'features/vendors/RenewalPage.tsx',
  'features/vendors/ContractForms.tsx',
  'features/vendors/VendorLinks.tsx',
  'features/vendors/DocumentPicker.tsx',
  'features/vendors/ExitPlanSection.tsx',
  'features/vendors/MeasureDialog.tsx',
  'features/vendors/NewVendorDialog.tsx',
  'features/vendors/OwnTestSection.tsx',
  'features/vendors/VendorEventDialog.tsx',
  'api/vendors.ts',
  // incidenti e azioni
  'features/incidents/incidentText.ts',
  'features/incidents/IncidentsPage.tsx',
  'features/incidents/IncidentPage.tsx',
  'features/incidents/ReportDialog.tsx',
  'features/incidents/TriagePanel.tsx',
  'features/incidents/SeverityRevision.tsx',
  'features/incidents/ContainmentSection.tsx',
  'features/incidents/ObligationsSection.tsx',
  'features/incidents/RcaSection.tsx',
  'features/incidents/IncidentActionsSection.tsx',
  'features/incidents/DashboardIncidents.tsx',
  'features/incidents/SystemIncidents.tsx',
  'features/actions/ActionsPage.tsx',
  'features/actions/ActionPage.tsx',
  'features/actions/PostponementHistory.tsx',
  'lib/severity.ts',
  'api/incidents.ts',
];

const ITALIAN = new RegExp(
  [
    '[àèéìòù]',
    '\\b(il|lo|gli|della|delle|dello|dei|degli|del|che|per|non|una|uno|con|sono|questo|questa|questi|alla|alle|nel|nella|anche|ancora|tuo|tua|tuoi|tue|chi|cosa|dove|quando|perché|oppure|nessun|nessuna|ogni|tutti|tutte)\\b',
    '^(Apri|Chiudi|Salva|Annulla|Invia|Avanti|Indietro|Conferma|Scegli|Caricamento|Esci|Accedi|Riprova|Modifica|Elimina|Aggiungi|Cerca|Mostra|Nascondi|Fatto|Bozza|Sì|Altro|Dettagli)\\b',
  ].join('|'),
  'i',
);

/** Toglie i commenti, lasciando le righe al loro posto (per i numeri di riga). */
function stripComments(src: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  return src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre: string) => pre + blank(m.slice(pre.length)));
}

/** Toglie il testo già tradotto: le chiavi di t(), tp(), tx(). */
function stripKeys(src: string): string {
  return src
    .replace(/(?<![\w.$])tc\(\s*'[^'\\]+'\s*,\s*(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(?<![\w.$])(t|tp|tx)\(\s*(['"`])((?:\\[\s\S]|(?!\2)[^\\])*)\2/g, (m) => m.replace(/[^\n]/g, ' '));
}

function suspects(file: string, raw = readFileSync(join(SRC, file), 'utf8')): string[] {
  const rawLines = raw.split('\n');
  const src = stripKeys(stripComments(raw));
  const out: string[] = [];
  const report = (at: number, text: string, literal: boolean) => {
    const line = src.slice(0, at).split('\n').length;
    const ctx = rawLines[line - 1] ?? '';
    if (/i18n-ok/.test(ctx) || /^\s*(import|export \* from)\b/.test(ctx)) return;
    const s = text.trim();
    if (literal && /className=|data-[\w-]+=|\bkey=|\bpath=|\bto=|localStorage|sessionStorage|console\./.test(ctx) && !/[àèéìòù]/.test(s)) return;
    // percorsi, chiavi e identificatori (agh.lang, il-mio-accesso, system_owner)
    if (!s || /^[/#.@]/.test(s) || /^[a-z0-9_.-]+$/.test(s)) return;
    if (ITALIAN.test(s)) out.push(`${file}:${line}: ${s.slice(0, 90)}`);
  };
  // stringhe letterali
  for (const m of src.matchAll(/(['"`])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1/g)) report(m.index ?? 0, m[2]!, true);
  // testo dentro il JSX: tra un > e un <, senza codice
  for (const m of src.matchAll(/>([^<>{}]*[A-Za-zÀ-ú][^<>{}]*)</g)) {
    const text = m[1]!;
    if (/[=;()]|=>|&&|\|\|/.test(text)) continue;
    report((m.index ?? 0) + 1, text, false);
  }
  return out;
}

describe('schermate tradotte: niente italiano scritto a mano', () => {
  it('il controllo trova davvero i testi italiani rimasti (e ignora quelli tradotti e i commenti)', () => {
    const sample = [
      "const a = t('Apri la scheda');",
      '// commento in italiano: non conta',
      "const b = 'Nessun dato per questo impiego';",
      'const c = <p className="x">Apri la decisione</p>;',
      "const d = <span>{t('Esci')}</span>;",
      "const e = 'agh.lang';",
    ].join('\n');
    expect(suspects('esempio.tsx', sample)).toEqual(['esempio.tsx:3: Nessun dato per questo impiego', 'esempio.tsx:4: Apri la decisione']);
  });

  for (const file of TRANSLATED) {
    it(file, () => {
      const found = suspects(file);
      expect(found, `testi italiani fuori da t()/tp()/tx():\n${found.join('\n')}`).toEqual([]);
    });
  }
});
