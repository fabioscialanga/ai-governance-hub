import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { cachedRead } from '../db/read-cache.js';
import { aiSystems, controls, evidence, systemRequirements, tasks, workflowInstances, type ConditionSpec } from '../db/schema.js';
import { computeChains, isVerified, latestByControl, validityOf, type SystemChains } from '../domain/compliance.js';
import { itDate, toDay } from '../util/dates.js';
import { evalWhen } from './when.js';
import type { When } from './definition-schema.js';
import { COMMON_CONDITIONS } from './conditions/common.js';
import { INCIDENT_CONDITIONS } from './conditions/incidents.js';
import { VENDOR_CONDITIONS } from './conditions/vendors.js'; // MVP 2, tappa 2
import { OVERSIGHT_CONDITIONS } from './conditions/oversight.js'; // MVP 2, Sorveglianza umana
import { ASSURANCE_CONDITIONS } from './conditions/assurance.js'; // MVP 2, Verifiche indipendenti

export type SystemRow = typeof aiSystems.$inferSelect;
export type InstanceRow = typeof workflowInstances.$inferSelect;

export type ConditionResult = {
  key: string;
  type: string;
  label: string;
  satisfied: boolean;
  /** true = condizionabile (C): può diventare condizione di una approve_with_conditions */
  waivable: boolean;
  detail: string | null;
  evidenceId: string | null;
  /** breve sintesi per gli elenchi (es. "mancano 2 evidenze") */
  summary?: string;
  /** MVP 2 (E5): la condizione non è richiesta in questo caso (`when` falso) e non blocca */
  notRequired?: boolean;
};

export type GateContext = {
  db: Executor;
  tenantId: string;
  system: SystemRow | null;
  instance: InstanceRow | null;
  /** inizio del periodo di riferimento per le condizioni "dopo l'avvio" */
  since: Date;
  /** utente per cui si valuta la segregazione (chi decide o chi guarda) */
  actorId: string | null;
  /** utenti esclusi dalla decisione per segregazione dei compiti */
  segregationExcluded: { has(id: string | null | undefined): boolean; get?(id: string): string | undefined };
  names: Map<string, string>;
  /** MVP 2 (E1): oggetto del percorso caricato dal registro degli oggetti (campi in camelCase), se non è l'impiego */
  subjectType?: string | null;
  subject?: Record<string, unknown> | null;
  /** MVP 2 (E5): modalità di governo del tenant */
  tenantMode?: 'light' | 'enterprise';
};

export type Evaluator = (spec: ConditionSpec, ctx: GateContext, cache: Cache) => Promise<Omit<ConditionResult, 'key' | 'type' | 'label' | 'waivable'>>;
export type Cache = {
  chains?: SystemChains | null;
  evidence?: (typeof evidence.$inferSelect)[];
  controls?: { id: string; evidenceKind: string }[];
};

async function systemEvidence(ctx: GateContext, cache: Cache) {
  if (!ctx.system) return [];
  if (!cache.evidence) {
    cache.evidence = await ctx.db
      .select()
      .from(evidence)
      .where(and(eq(evidence.tenantId, ctx.tenantId), eq(evidence.systemId, ctx.system.id)));
  }
  return cache.evidence;
}

async function systemChains(ctx: GateContext, cache: Cache) {
  if (!ctx.system) return null;
  if (cache.chains === undefined) {
    const m = await computeChains(ctx.db, ctx.tenantId, [ctx.system.id]);
    cache.chains = m.get(ctx.system.id) ?? null;
  }
  return cache.chains;
}

async function resolvingTaskNote(ctx: GateContext, conditionKey: string): Promise<string | null> {
  if (!ctx.instance) return null;
  const open = await ctx.db
    .select({ assigneeId: tasks.assigneeId })
    .from(tasks)
    .where(
      and(
        eq(tasks.tenantId, ctx.tenantId),
        eq(tasks.workflowInstanceId, ctx.instance.id),
        eq(tasks.resolvesCondition, conditionKey),
        eq(tasks.status, 'open'),
      ),
    );
  if (open.length === 0) return null;
  const a = open[0].assigneeId;
  return a ? `Assegnata a ${ctx.names.get(a) ?? 'utente'}, non ancora completata.` : 'Nessun responsabile assegnato.';
}

const FIELD_LABELS: Record<string, string> = {
  purpose: 'finalità',
  ownerId: 'owner',
  systemType: 'tipologia',
  providerName: 'fornitore',
  dataCategories: 'categorie di dati',
  modelName: 'modello',
  description: 'descrizione',
};

type EvRow = typeof evidence.$inferSelect;

/**
 * Versioni correnti (la più alta per controllo) delle evidenze di un certo tipo, solo sui controlli
 * di QUESTO sistema con quel tipo di evidenza. Un'evidenza conta solo se legata al controllo giusto.
 */
async function currentVersions(ctx: GateContext, cache: Cache, kind: string): Promise<EvRow[]> {
  if (!ctx.system) return [];
  if (!cache.controls) {
    cache.controls = await ctx.db
      .select({ id: controls.id, evidenceKind: controls.evidenceKind })
      .from(controls)
      .where(and(eq(controls.tenantId, ctx.tenantId), eq(controls.systemId, ctx.system.id)));
  }
  const controlIds = new Set(cache.controls.filter((c) => c.evidenceKind === kind).map((c) => c.id));
  const latest = latestByControl((await systemEvidence(ctx, cache)).filter((e) => controlIds.has(e.controlId)));
  return [...latest.values()].sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime());
}

const evLabel = (e: EvRow) => `${e.title} (v${e.version}, ${itDate(e.evidenceDate ?? e.uploadedAt)})`;
const okDetail = (e: EvRow) => `${e.title} · ${itDate(e.evidenceDate ?? e.uploadedAt)}`;

/** Perché una versione corrente non vale come evidenza verificata. */
function whyNotVerified(e: EvRow, ctx: GateContext): string {
  if (e.status === 'rejected') return `La versione corrente ${evLabel(e)} è stata respinta.`;
  if (e.status === 'submitted') return `La versione corrente ${evLabel(e)} è stata caricata ma non ancora verificata.`;
  if (validityOf(e.validUntil) === 'expired') return `La versione corrente ${evLabel(e)} è scaduta il ${itDate(e.validUntil)}.`;
  if (!e.reviewedBy || e.reviewedBy === e.uploadedBy) {
    return `L'approvazione di ${evLabel(e)} non è valida: manca un revisore diverso da chi l'ha caricata.`;
  }
  return `${evLabel(e)} non soddisfa la condizione.`;
}

async function unmetWithTask(ctx: GateContext, spec: ConditionSpec, parts: string[], evidenceId: string | null) {
  const t = await resolvingTaskNote(ctx, spec.key);
  if (t) parts.push(t);
  return { satisfied: false, detail: parts.join(' '), evidenceId, summary: `manca: ${spec.label.toLowerCase()}` };
}

/**
 * Registro dei tipi di condizione. Le definizioni di workflow li richiamano per nome.
 * Le condizioni basate su documenti valgono solo su dati verificabili: versione corrente del controllo
 * giusto, non respinta né scaduta, e approvata da una persona diversa da chi l'ha caricata
 * (o, per le valutazioni del rischio, firmata dall'owner del sistema: vedi docs/analisi/04-workflow.md).
 */
export const CONDITION_TYPES: Record<string, Evaluator> = {
  /**
   * Evidenza VERIFICATA: la versione corrente di un controllo del tipo indicato è approvata da una persona
   * diversa da chi l'ha caricata e non è scaduta. Con sinceStart=true deve essere stata caricata dopo
   * l'avvio del workflow (es. documento aggiornato dopo una modifica).
   */
  async evidence_approved(spec, ctx, cache) {
    const kind = String(spec.params?.kind ?? '');
    const sinceStart = spec.params?.sinceStart === true;
    const current = await currentVersions(ctx, cache, kind);
    const fresh = (e: EvRow) => !sinceStart || e.uploadedAt.getTime() >= ctx.since.getTime();
    const ok = current.find((e) => isVerified(e) && fresh(e));
    if (ok) return { satisfied: true, detail: okDetail(ok), evidenceId: ok.id };
    const top = current[0];
    if (!top) return unmetWithTask(ctx, spec, ['Nessuna prova caricata.'], null);
    if (!fresh(top)) {
      return unmetWithTask(
        ctx,
        spec,
        [`La versione in archivio (${top.title}, ${itDate(top.evidenceDate ?? top.uploadedAt)}) è precedente all'avvio del workflow del ${itDate(ctx.since)}.`],
        top.id,
      );
    }
    return unmetWithTask(ctx, spec, [whyNotVerified(top, ctx)], top.id);
  },

  /**
   * Valutazione FIRMATA DALL'OWNER: la versione più recente del tipo indicato è stata prodotta (caricata)
   * dall'owner del sistema, non è respinta né scaduta. L'approvazione avviene con la decisione del passo
   * di approvazione (docs/analisi/04-workflow.md §2.2, §3.2: stato "signed" → "approved").
   */
  async evidence_signed_by_owner(spec, ctx, cache) {
    const kind = String(spec.params?.kind ?? '');
    const sinceStart = spec.params?.sinceStart === true;
    const top = (await currentVersions(ctx, cache, kind))[0];
    const owner = ctx.system?.ownerId ?? null;
    // MVP 2: nei percorsi su un oggetto (es. incidente) la frase arriva a schermo nel «Prossimo passo»: parole semplici,
    // che cosa manca e chi deve farlo (niente versioni, «workflow» o date di avvio)
    if (ctx.instance?.subjectType) {
      const ownerName = owner ? ctx.names.get(owner) ?? 'il responsabile del sistema' : 'il responsabile del sistema (da nominare)';
      const what = spec.label.charAt(0).toLowerCase() + spec.label.slice(1);
      const fresh = top && (!sinceStart || top.uploadedAt.getTime() >= ctx.since.getTime());
      const ok = fresh && top!.signedAsOwner && top!.status !== 'rejected' && validityOf(top!.validUntil) !== 'expired';
      if (ok) return { satisfied: true, detail: okDetail(top!), evidenceId: top!.id };
      const why = !top
        ? 'non ne è stata caricata nessuna'
        : !fresh
          ? `quella in archivio è del ${itDate(top.evidenceDate ?? top.uploadedAt)}, prima di questo caso`
          : top.status === 'rejected'
            ? 'quella caricata è stata respinta'
            : validityOf(top.validUntil) === 'expired'
              ? 'quella caricata è scaduta'
              : 'quella caricata non l’ha caricata il responsabile del sistema';
      return { satisfied: false, detail: `Manca: ${what}. La deve caricare ${ownerName} (responsabile del sistema): ${why}.`, evidenceId: top?.id ?? null, summary: `manca: ${what}` };
    }
    if (!top) return unmetWithTask(ctx, spec, ['Nessuna valutazione caricata.'], null);
    if (sinceStart && top.uploadedAt.getTime() < ctx.since.getTime()) {
      return unmetWithTask(
        ctx,
        spec,
        [`La versione in archivio (${top.title}, ${itDate(top.evidenceDate ?? top.uploadedAt)}) è precedente all'avvio del workflow del ${itDate(ctx.since)}.`],
        top.id,
      );
    }
    if (top.status === 'rejected' || validityOf(top.validUntil) === 'expired') return unmetWithTask(ctx, spec, [whyNotVerified(top, ctx)], top.id);
    // la "firma" è legata a chi era owner AL MOMENTO del caricamento (T-75): cambiare owner dopo non la crea
    if (!top.signedAsOwner) {
      const who = ctx.names.get(top.uploadedBy) ?? 'un altro utente';
      const ownerName = owner ? ctx.names.get(owner) ?? 'owner' : 'nessun owner assegnato';
      return unmetWithTask(
        ctx,
        spec,
        [`La versione corrente ${evLabel(top)} è stata caricata da ${who}, non dall'owner del sistema (${ownerName}) al momento del caricamento.`],
        top.id,
      );
    }
    return { satisfied: true, detail: okDetail(top), evidenceId: top.id };
  },

  /**
   * Tutte le catene requisito → controllo → evidenza → decisione sono complete: per ogni requisito
   * applicabile la versione corrente dell'evidenza è verificata (approvata da persona ≠ autore, valida).
   */
  async all_chains_complete(spec, ctx, cache) {
    const full = await systemChains(ctx, cache);
    if (!full || full.summary.total === 0) {
      return { satisfied: false, detail: 'Nessun obbligo applicabile calcolato per l’impiego.', evidenceId: null, summary: 'obblighi non calcolati' };
    }
    // obblighi chiusi dalla decisione stessa (es. BASE-2 classificazione e BASE-3 rischio, approvati al passo 7)
    const excluded = new Set((spec.params?.excludeRequirements as string[] | undefined) ?? []);
    const ch = { rows: full.rows.filter((r) => !excluded.has(r.requirement.code)) };
    // gli obblighi non ancora in vigore (not_due) non bloccano; quelli da determinare sì
    const total = ch.rows.length;
    const notDue = ch.rows.filter((r) => r.status === 'not_due').length;
    const complete = ch.rows.filter((r) => r.status === 'complete').length;
    const inReview = ch.rows.filter((r) => r.status === 'in_review').length;
    const due = total - notDue;
    if (complete === due) return { satisfied: true, detail: `${complete} catene complete su ${due} obblighi in vigore`, evidenceId: null };
    const undetermined = ch.rows.filter((r) => r.applicability === 'undetermined').map((r) => r.requirement.reference);
    const missing = ch.rows.filter((r) => r.status === 'broken' && r.applicability === 'applicable').map((r) => r.requirement.reference);
    const toVerify = ch.rows.filter((r) => r.status === 'in_review').map((r) => r.requirement.reference);
    const parts = [`${complete} catene complete su ${due} obblighi in vigore.`];
    if (missing.length) parts.push(`Senza prova valida: ${missing.join(', ')}.`);
    if (undetermined.length) parts.push(`Applicabilità da determinare: ${undetermined.join(', ')}.`);
    if (toVerify.length) parts.push(`Prova da verificare: ${toVerify.join(', ')}.`);
    const bits: string[] = [];
    if (missing.length) bits.push(missing.length === 1 ? 'manca 1 prova' : `mancano ${missing.length} prove`);
    if (undetermined.length) bits.push(undetermined.length === 1 ? '1 obbligo da determinare' : `${undetermined.length} obblighi da determinare`);
    if (!bits.length) bits.push(inReview === 1 ? '1 prova da verificare' : `${inReview} prove da verificare`);
    return { satisfied: false, detail: parts.join(' '), evidenceId: null, summary: bits.join(', ') };
  },

  async system_fields_present(spec, ctx) {
    const fields = (spec.params?.fields as string[]) ?? [];
    const sys = ctx.system as Record<string, unknown> | null;
    const missing = fields.filter((f) => {
      const v = sys?.[f];
      return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
    });
    if (missing.length === 0) return { satisfied: true, detail: null, evidenceId: null };
    return {
      satisfied: false,
      detail: `Mancano: ${missing.map((f) => FIELD_LABELS[f] ?? f).join(', ')}.`,
      evidenceId: null,
      summary: 'censimento incompleto',
    };
  },

  /** Ruolo AI Act, categoria AI Act e livello di rischio organizzativo proposti (tre dati distinti). */
  async classification_proposed(_spec, ctx) {
    const s = ctx.system;
    const missing: string[] = [];
    if (!s?.aiActRoles || s.aiActRoles.length === 0) missing.push('ruolo AI Act');
    if (!s?.aiActCategory) missing.push('categoria AI Act');
    if (!s?.riskLevel) missing.push('livello di rischio organizzativo');
    return missing.length === 0
      ? { satisfied: true, detail: `Ruolo: ${s!.aiActRoles!.join(', ')} · categoria: ${s!.aiActCategory} · rischio ${s!.riskLevel}`, evidenceId: null }
      : { satisfied: false, detail: `Mancano: ${missing.join(', ')}.`, evidenceId: null, summary: 'classificazione incompleta' };
  },

  /** Nessun fatto del profilo (impiego o tenant) ignoto tra quelli che rendono un obbligo "da determinare". */
  async profile_facts_known(_spec, ctx) {
    if (!ctx.system) return { satisfied: false, detail: null, evidenceId: null };
    const sysId = ctx.system.id;
    const rows = await cachedRead(ctx.db, `undeterminedFacts:${ctx.tenantId}:${sysId}`, () =>
      ctx.db
        .select({ unknownFacts: systemRequirements.unknownFacts })
        .from(systemRequirements)
        .where(
          and(
            eq(systemRequirements.tenantId, ctx.tenantId),
            eq(systemRequirements.systemId, sysId),
            eq(systemRequirements.applicability, 'undetermined'),
          ),
        ),
    );
    const open = [...new Set(rows.flatMap((r) => r.unknownFacts))].filter((f) => !f.startsWith('classification.')).sort();
    return open.length === 0
      ? { satisfied: true, detail: 'Profilo di applicabilità completo', evidenceId: null }
      : {
          satisfied: false,
          detail: `Fatti del profilo da chiarire: ${open.map((f) => f.replace(/^(system|tenant)\./, '')).join(', ')}.`,
          evidenceId: null,
          summary: open.length === 1 ? '1 fatto da chiarire' : `${open.length} fatti da chiarire`,
        };
  },

  async context_flag(spec, ctx) {
    const field = String(spec.params?.field ?? '');
    const ok = ctx.instance?.context?.[field] === true;
    return { satisfied: ok, detail: null, evidenceId: null, summary: ok ? undefined : spec.label.toLowerCase() };
  },

  /** Segregazione dei compiti: chi decide non è tra chi ha valutato. Violazione → 403, non 409. */
  async segregation_of_duties(spec, ctx) {
    if (!ctx.actorId) return { satisfied: true, detail: null, evidenceId: null };
    const conflict = ctx.segregationExcluded.has(ctx.actorId);
    // MVP 2: nei percorsi su un oggetto la frase è quella della condizione (es. «chi decide non ha istruito la verifica»)
    const detail = ctx.subjectType && ctx.subjectType !== 'incident' ? `Non puoi decidere tu: ${spec.label.charAt(0).toLowerCase()}${spec.label.slice(1)}.` : 'Hai eseguito la valutazione: deve approvare un’altra persona.';
    return conflict
      ? { satisfied: false, detail, evidenceId: null, summary: 'segregazione dei ruoli' }
      : { satisfied: true, detail: 'Segregazione dei ruoli rispettata', evidenceId: null };
  },

  // MVP 2: condizioni comuni e degli incidenti (workflow/conditions/*), registrate per nome come le altre
  ...COMMON_CONDITIONS,
  ...INCIDENT_CONDITIONS,
  ...VENDOR_CONDITIONS,
  ...OVERSIGHT_CONDITIONS,
  ...ASSURANCE_CONDITIONS,
};

export function assertKnownConditionTypes(specs: ConditionSpec[]): void {
  for (const s of specs) {
    if (!CONDITION_TYPES[s.type]) throw new Error(`Tipo di condizione sconosciuto: ${s.type}`);
  }
}

export async function evaluateConditions(specs: ConditionSpec[], ctx: GateContext): Promise<ConditionResult[]> {
  const cache: Cache = {};
  const out: ConditionResult[] = [];
  for (const spec of specs) {
    const ev = CONDITION_TYPES[spec.type];
    if (!ev) throw new Error(`Tipo di condizione sconosciuto: ${spec.type}`);
    // E5: condizione richiesta solo quando `when` è vero; altrimenti compare come «non richiesta» e non blocca
    if (spec.when && !evalWhen(spec.when as When, { subject: ctx.subject ?? null, systemProfile: ctx.system?.profile ?? null, tenantMode: ctx.tenantMode ?? 'light' })) {
      out.push({ key: spec.key, type: spec.type, label: spec.label, waivable: spec.waivable === true, satisfied: true, notRequired: true, detail: 'Non richiesta in questo caso', evidenceId: null });
      continue;
    }
    const r = await ev(spec, ctx, cache);
    out.push({ key: spec.key, type: spec.type, label: spec.label, waivable: spec.waivable === true, ...r });
  }
  return out;
}

/** Utenti che hanno caricato evidenze dei tipi indicati dopo `since` (per la segregazione). */
export async function uploadersSince(db: Executor, tenantId: string, systemId: string, kinds: string[], since: Date): Promise<string[]> {
  if (kinds.length === 0) return [];
  const rows = await db
    .select({ uploadedBy: evidence.uploadedBy, uploadedAt: evidence.uploadedAt })
    .from(evidence)
    .where(and(eq(evidence.tenantId, tenantId), eq(evidence.systemId, systemId), inArray(evidence.kind, kinds)));
  return rows.filter((r) => r.uploadedAt.getTime() >= since.getTime()).map((r) => r.uploadedBy);
}

export { toDay };
