import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import { applications, proposals, tasks, workflowInstances } from '../db/schema.js';
import { activeModules } from '../domain/modules.js';
import { userNames } from '../domain/compliance.js';
import { computeGovernance, computeComponents } from '../domain/governance.js';
import { attentionBySystem, OK_NOTE } from '../domain/portfolio.js';
import { describeWorkflow } from '../workflow/view.js';
import { cleanTitle, genericTaskTitle, proposalView, taskContexts } from './format.js';
import { actionsDashboard, incidentsDashboard } from '../incidents/metrics.js';
import { vendorsDashboardBlock } from '../vendors/view.js'; // MVP 2, tappa 2
import { oversightDashboardBlock } from '../oversight/view.js'; // MVP 2, Sorveglianza umana
import { consequenceOf } from '../domain/task-texts.js';
import { withReadCache } from '../db/read-cache.js';

const RISK_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };
const STATE_ORDER: Record<string, number> = { blocked: 0, awaiting_you: 1, in_progress: 2 };

export async function dashboardRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/dashboard', async (req) =>
    deps.tx(req, async (db, p) => withReadCache(db, async () => {
      const t = p.tenantId;
      const modules = await activeModules(db, t);
      const decTasks = (
        await db
          .select()
          .from(tasks)
          .where(and(eq(tasks.tenantId, t), eq(tasks.kind, 'decision'), eq(tasks.status, 'open'), eq(tasks.assigneeId, p.userId)))
          .orderBy(asc(tasks.dueDate), asc(tasks.id))
      ).filter((x) => modules.has(x.module));
      const ctx = await taskContexts(db, t, decTasks);
      const decisions = decTasks.map((x) => ({
        taskId: x.id,
        kind: x.category,
        title: cleanTitle(x.summaryTitle) ?? cleanTitle(x.title) ?? genericTaskTitle(x),
        context: ctx.get(x.id)?.context ?? null,
        consequenceIfIgnored: consequenceOf(x),
        dueDate: x.dueDate,
        systemId: x.systemId,
      }));

      // conteggi coerenti con GET /tasks (stesso perimetro: aperte, assegnate a me, presidi attivi) (SEC-68)
      const mine = (
        await db
          .select({ kind: tasks.kind, category: tasks.category, module: tasks.module })
          .from(tasks)
          .where(and(eq(tasks.tenantId, t), eq(tasks.status, 'open'), eq(tasks.assigneeId, p.userId)))
      ).filter((x) => modules.has(x.module));
      const byCategory: Record<string, number> = {};
      for (const x of mine) byCategory[x.category] = (byCategory[x.category] ?? 0) + 1;
      const taskCounts = { todo: mine.length, decisions: mine.filter((x) => x.kind === 'decision').length, byCategory };

      const comps = await computeComponents(db, t, modules);
      const governance = await computeGovernance(db, t, modules, comps);

      const insts = await db
        .select()
        .from(workflowInstances)
        .where(and(eq(workflowInstances.tenantId, t), eq(workflowInstances.status, 'active')))
        .orderBy(asc(workflowInstances.startedAt));
      const views = [];
      for (const i of insts) if (modules.has(i.module)) views.push(await describeWorkflow(db, t, i, p.userId));
      views.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
      const workflows = views.map((v) => ({
        id: v.id,
        type: v.type,
        title: v.title,
        systemId: v.systemId,
        currentStep: v.currentStep,
        totalSteps: v.totalSteps,
        stepLabel: v.stepLabel,
        state: v.state,
        note: v.note,
      }));

      const { systems, chains } = comps;
      const attention = await attentionBySystem(db, t, p.userId, chains, modules);
      const names = await userNames(db, t);
      const apps = await db.select().from(applications).where(eq(applications.tenantId, t));
      const portfolio = systems
        .sort((a, b) => (RISK_ORDER[a.riskLevel ?? ''] ?? 3) - (RISK_ORDER[b.riskLevel ?? ''] ?? 3) || a.code.localeCompare(b.code))
        .map((s) => {
          const a = attention.get(s.id);
          return {
            systemId: s.id,
            code: s.code,
            name: s.name,
            riskLevel: s.riskLevel,
            aiActCategory: s.aiActCategory,
            applicationName: apps.find((x) => x.id === s.applicationId)?.name ?? null,
            attention: a?.attention ?? 'ok',
            ownerName: s.ownerId ? names.get(s.ownerId) ?? null : null,
            note: a?.note ?? OK_NOTE,
            lifecycleStatus: s.lifecycleStatus,
          };
        });

      const props = !modules.has('navigator')
        ? []
        : await db
        .select()
        .from(proposals)
        .where(and(eq(proposals.tenantId, t), eq(proposals.status, 'draft'), isNull(proposals.systemId), isNull(proposals.taskId)))
        .orderBy(asc(proposals.createdAt));

      // MVP 2 (0.7.0): riquadri Incidenti (null se il presidio non è attivo) e Azioni
      const incidentsBlock = modules.has('incidents') ? await incidentsDashboard(db, t) : null;
      const actionsBlock = await actionsDashboard(db, t);
      // MVP 2, tappa 2 (0.9.0): riquadro Fornitori (null se il presidio non è attivo o il ruolo non vede il presidio)
      const vendorsBlock = modules.has('vendors') && p.role !== 'hr' ? await vendorsDashboardBlock(db, t) : null;

      // MVP 2, Sorveglianza umana (S.7): null a presidio spento, per HR e Procurement
      const oversightBlock = modules.has('oversight') ? await oversightDashboardBlock(db, p) : null;

      // MVP 2, Verifiche indipendenti (V.8): null a presidio spento, per HR e Procurement
      let assuranceBlock = null;
      if (modules.has('assurance') && !['hr', 'procurement'].includes(p.role)) {
        const { loadWorld } = await import('../assurance/model.js');
        const { dashboardBlock } = await import('../assurance/view.js');
        assuranceBlock = dashboardBlock(await loadWorld(db, t), p);
      }

      // Relazione al vertice (0041): null a presidio spento o per chi non legge le relazioni
      const { boardDashboardBlock } = await import('../domain/board-report.js');
      const boardBlock = await boardDashboardBlock(db, p, modules);
      // Usi non autorizzati (shadow-0.1.0, SH.7): null a presidio spento
      const shadowAi = modules.has('shadow_ai') ? await (await import('../domain/shadow-view.js')).dashboardBlock(db, p) : null;
      return { decisions, taskCounts, governance, workflows, portfolio, proposals: props.map(proposalView), incidents: incidentsBlock, actions: actionsBlock, vendors: vendorsBlock, oversight: oversightBlock, assurance: assuranceBlock, board: boardBlock, shadowAi };
    })),
  );
}
