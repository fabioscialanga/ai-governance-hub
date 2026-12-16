import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, proposals, workflowInstances } from '../db/schema.js';
import { loadDefinitionById, type TaskRow } from '../workflow/engine.js';
import { iso } from '../util/dates.js';

/**
 * Segnalazione del frontend: un titolo composto con un valore mancante (righe scritte prima della correzione del
 * motore: «Decidere se  è adeguato per ») non si mostra: vale il titolo generico dell'attività.
 */
export function cleanTitle(s: string | null | undefined): string | null {
  if (!s) return null;
  if (/\s{2,}|«\s*»|\(\s*\)|\s(per|a|di|con|su|da|del|della|tra)\s*$|:\s*$|\s[,.;:]/.test(s)) return null;
  return s;
}

/** Titolo generico di un'attività quando quello composto ha un segnaposto vuoto: mai «Decidere se  è adeguato per ». */
export function genericTaskTitle(t: Pick<TaskRow, 'kind' | 'module'>): string {
  const what = t.kind === 'decision' ? 'Una decisione da prendere' : 'Un’attività da completare';
  const where: Record<string, string> = { vendors: ' su un fornitore', incidents: ' su un incidente', oversight: ' sulla sorveglianza umana', assurance: ' in una verifica indipendente' };
  return what + (where[t.module ?? ''] ?? '');
}

/** Etichette di contesto ("Modifica rilevante · Analisi Documenti") per un insieme di task. */
export async function taskContexts(db: Executor, tenantId: string, list: TaskRow[]) {
  const sysIds = [...new Set(list.map((t) => t.systemId).filter(Boolean))] as string[];
  const instIds = [...new Set(list.map((t) => t.workflowInstanceId).filter(Boolean))] as string[];
  const systems = sysIds.length
    ? await db.select({ id: aiSystems.id, name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, sysIds)))
    : [];
  const insts = instIds.length
    ? await db.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, tenantId), inArray(workflowInstances.id, instIds)))
    : [];
  const sysName = new Map(systems.map((s) => [s.id, s.name]));
  const instMap = new Map(insts.map((i) => [i.id, i]));
  const out = new Map<string, { context: string | null; systemName: string | null; inst: (typeof insts)[number] | null; defShort: string | null; totalSteps: number | null; stepIndex: number | null; stepLabel: string | null; workflowType: string | null }>();
  for (const t of list) {
    const inst = t.workflowInstanceId ? instMap.get(t.workflowInstanceId) ?? null : null;
    const def = inst ? await loadDefinitionById(db, tenantId, inst.definitionId) : null;
    const sname = t.systemId ? sysName.get(t.systemId) ?? null : null;
    const stepIdx = def && t.stepKey ? def.steps.findIndex((s) => s.key === t.stepKey) : -1;
    // 0.9.2: senza impiego né oggetto il contesto è il solo nome del percorso (niente «Contestazione ·» vuoto)
    const tail = sname ?? (typeof inst?.subject === 'string' ? inst.subject : '') ?? '';
    const context = t.contextLabel ?? (def ? (tail ? `${def.shortName} · ${tail}` : def.shortName) : sname);
    out.set(t.id, {
      context,
      systemName: sname,
      inst,
      defShort: def?.shortName ?? null,
      totalSteps: def ? def.steps.length : null,
      stepIndex: stepIdx >= 0 ? stepIdx : null,
      stepLabel: def && stepIdx >= 0 ? def.steps[stepIdx].label : null,
      workflowType: def?.key ?? null,
    });
  }
  return out;
}

export function proposalView(p: typeof proposals.$inferSelect) {
  return {
    id: p.id,
    title: p.title,
    body: p.body,
    sources: p.sources,
    status: p.status,
    systemId: p.systemId,
    taskId: p.taskId,
    generatedBy: p.generatedBy,
    createdAt: iso(p.createdAt),
    resolvedAt: iso(p.resolvedAt),
  };
}
