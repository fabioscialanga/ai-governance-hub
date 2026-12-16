import { eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { controlTemplates, evidenceTypes, requirements, tenants } from '../db/schema.js';
import { expandRefs } from '../domain/applicability.js';
import { formatReference, OVERSIGHT_CONTROLS, type Condition, type Taxonomy } from './taxonomy.js';

/** Requisito di policy interna del tenant (framework INTERNAL_POLICY, origin = tenant). */
export type InternalPolicy = {
  code: string;
  reference: string;
  title: string;
  summary: string;
  category: string;
  applicability: Condition;
  control: { code: string; title: string; defaultOwnerRole: string; evidenceType: string };
};

function categoryOf(framework: string, controlCodes: string[]): string {
  if (controlCodes.some((c) => OVERSIGHT_CONTROLS.has(c))) return 'human_oversight';
  return framework.toLowerCase();
}

/**
 * Carica il catalogo nel tenant (doc 02 §2.3): tipi di evidenza, modelli di controllo e requisiti, con le
 * regole già espanse (nessun `ref`) e i preset di decorrenza risolti. Registra versione del catalogo e delle regole.
 */
export async function installCatalog(db: Executor, tenantId: string, t: Taxonomy, internal: InternalPolicy[] = []): Promise<void> {
  await db.insert(evidenceTypes).values(
    t.evidenceTypes.map((e) => ({
      tenantId,
      code: e.code,
      name: e.name,
      description: e.description,
      defaultValidityMonths: e.defaultValidityMonths,
      reviewerRole: e.reviewerRole,
    })),
  );
  await db.insert(controlTemplates).values([
    ...t.controls.map((c) => ({
      tenantId,
      code: c.code,
      title: c.title,
      description: c.description,
      defaultOwnerRole: c.defaultOwnerRole,
      frequency: c.frequency,
      testMethod: c.testMethod,
      lightMode: c.lightMode,
      evidenceTypes: c.evidenceTypes,
      origin: 'seed',
      catalogVersion: t.taxonomyVersion,
    })),
    ...internal.map((p) => ({
      tenantId,
      code: p.control.code,
      title: p.control.title,
      description: null,
      defaultOwnerRole: p.control.defaultOwnerRole,
      frequency: 'monthly',
      testMethod: null,
      lightMode: 'required',
      evidenceTypes: [{ code: p.control.evidenceType, mandatory: true }],
      origin: 'tenant',
      catalogVersion: t.taxonomyVersion,
    })),
  ]);
  let order = 0;
  await db.insert(requirements).values([
    ...t.requirements.map((r) => ({
      tenantId,
      code: r.code,
      framework: r.framework,
      reference: formatReference(r),
      title: r.title,
      summary: r.summary,
      addressee: r.addressee,
      phase: r.phase,
      category: categoryOf(r.framework, r.controls),
      appliesFrom: 'preset' in r.appliesFrom ? { preset: t.appliesFromPresets[r.appliesFrom.preset], note: r.appliesFrom.note } : r.appliesFrom,
      applicability: expandRefs(r.applicability, t.definitions) as unknown as Record<string, unknown>,
      controlCodes: r.controls,
      verificationStatus: r.verification.status,
      verificationNote: r.verification.note ?? null,
      blocking: r.blocking ?? null,
      mvp: r.mvp,
      origin: 'seed',
      catalogVersion: t.taxonomyVersion,
      sortOrder: order++,
    })),
    ...internal.map((p) => ({
      tenantId,
      code: p.code,
      framework: 'INTERNAL_POLICY',
      reference: p.reference,
      title: p.title,
      summary: p.summary,
      addressee: 'provider_or_deployer',
      phase: 'operation',
      category: p.category,
      appliesFrom: { date: '2026-01-01' },
      applicability: p.applicability as unknown as Record<string, unknown>,
      controlCodes: [p.control.code],
      verificationStatus: 'verified',
      verificationNote: 'Policy interna del tenant.',
      blocking: null,
      mvp: 1,
      origin: 'tenant',
      catalogVersion: t.taxonomyVersion,
      sortOrder: order++,
    })),
  ]);
  await db
    .update(tenants)
    .set({ catalogVersion: t.taxonomyVersion, rulesVersion: t.rulesVersion, profileFacts: t.profileFacts })
    .where(eq(tenants.id, tenantId));
}
