import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, evidence, roleQualifications, tasks, workflowInstances } from '../db/schema.js';
import { addDays, itDate, today } from '../util/dates.js';
import { describeWorkflow } from '../workflow/view.js';
import { EXPIRING_WINDOW_DAYS, latestByControl, type SystemChains } from './compliance.js';
import { moduleOfDefinition } from './modules.js';

export type Attention = 'decision' | 'attention' | 'ok';
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Stato di attenzione di ogni impiego per l'utente che guarda, calcolato dai dati e solo sui presidi attivi:
 * decisione che attende l'utente → workflow attivo → sperimentazione in scadenza → obblighi da determinare
 * o catene interrotte/in revisione → scadenze entro 30 giorni.
 */
export async function attentionBySystem(
  db: Executor,
  tenantId: string,
  viewerId: string,
  chains: Map<string, SystemChains>,
  modules: Set<string>,
): Promise<Map<string, { attention: Attention; note: string }>> {
  const ref = today();
  const horizon = addDays(ref, EXPIRING_WINDOW_DAYS);
  const decTasks = (
    await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.tenantId, tenantId), eq(tasks.kind, 'decision'), eq(tasks.status, 'open'), eq(tasks.assigneeId, viewerId)))
  ).filter((t) => modules.has(t.module));
  const instances = (
    await db.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.status, 'active')))
  ).filter((i) => modules.has(i.module));
  const pilots = await db
    .select({ id: aiSystems.id, pilotEndsOn: aiSystems.pilotEndsOn })
    .from(aiSystems)
    .where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.lifecycleStatus, ['pilot'])));
  const evRows = await db.select().from(evidence).where(eq(evidence.tenantId, tenantId));
  const quals = modules.has('people') ? await db.select().from(roleQualifications).where(eq(roleQualifications.tenantId, tenantId)) : [];
  const latest = [...latestByControl(evRows).values()];
  const out = new Map<string, { attention: Attention; note: string }>();

  const set = (id: string, attention: Attention, note: string) => {
    if (!out.has(id)) out.set(id, { attention, note });
  };

  for (const t of decTasks.sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9'))) {
    if (t.systemId) set(t.systemId, 'decision', `Attende la tua decisione: ${lowerFirst(t.title)}.`);
  }
  for (const inst of instances) {
    if (!inst.systemId || out.has(inst.systemId)) continue;
    const v = await describeWorkflow(db, tenantId, inst, viewerId);
    const shortName = v.title.split(' · ')[0];
    if (v.state === 'blocked') {
      const what = v.blockers.map((b) => lowerFirst(b.title)).join(' e ');
      set(inst.systemId, 'attention', `${shortName} bloccato al passo ${v.currentStep}: ${what || v.note}.`);
    } else {
      set(inst.systemId, 'attention', `${shortName}: passo ${v.currentStep} di ${v.totalSteps} · ${v.note}.`);
    }
  }
  for (const pl of pilots) {
    if (!pl.pilotEndsOn || out.has(pl.id)) continue;
    if (pl.pilotEndsOn < ref) set(pl.id, 'attention', `Sperimentazione scaduta il ${itDate(pl.pilotEndsOn)} senza autorizzazione all'esercizio.`);
    else if (pl.pilotEndsOn <= horizon) set(pl.id, 'attention', `Sperimentazione in scadenza il ${itDate(pl.pilotEndsOn)}.`);
  }
  for (const [systemId, sc] of chains) {
    if (out.has(systemId)) continue;
    const und = sc.summary.undetermined;
    const missing = sc.summary.broken - und;
    if (und > 0) set(systemId, 'attention', `${und === 1 ? '1 obbligo' : `${und} obblighi`} da determinare: mancano fatti del profilo.`);
    else if (missing > 0) set(systemId, 'attention', `${missing === 1 ? '1 catena di conformità interrotta' : `${missing} catene di conformità interrotte`}.`);
    else if (sc.summary.inReview > 0) set(systemId, 'attention', `${sc.summary.inReview === 1 ? '1 prova' : `${sc.summary.inReview} prove`} in revisione.`);
  }
  for (const e of latest.sort((a, b) => (a.validUntil ?? '').localeCompare(b.validUntil ?? ''))) {
    if (out.has(e.systemId) || !e.validUntil || e.status === 'rejected') continue;
    if (e.validUntil >= ref && e.validUntil <= horizon) set(e.systemId, 'attention', `${e.title}: in scadenza il ${itDate(e.validUntil)}.`);
  }
  for (const q of quals) {
    if (!q.systemId || out.has(q.systemId) || !q.validUntil) continue;
    if (q.validUntil >= ref && q.validUntil <= horizon) {
      set(q.systemId, 'attention', `Qualificazione dei ${q.criticalRole} in scadenza il ${itDate(q.validUntil)}.`);
    }
  }
  return out;
}

export const OK_NOTE = 'Obblighi in vigore coperti, nessuna scadenza nei prossimi 30 giorni.';
