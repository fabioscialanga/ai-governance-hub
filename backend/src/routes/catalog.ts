import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import { requirements, tenants } from '../db/schema.js';
import { PRODUCT_RELEASE } from '../domain/applicability.js';
import { FACT_TEXT, valueText } from '../domain/vocabulary.js';

/** Catalogo caricato per il tenant (sola lettura): vocabolario dei fatti e requisiti con le loro regole. */
export async function catalogRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/catalog/profile-facts', async (req) =>
    deps.tx(req, async (db, p) => {
      const [t] = await db.select().from(tenants).where(eq(tenants.id, p.tenantId));
      return {
        catalogVersion: t.catalogVersion,
        rulesVersion: t.rulesVersion,
        // domande in parole semplici e "chi di solito conosce la risposta" (servono a schede e Wizard)
        facts: t.profileFacts.map((f) => ({
          ...f,
          values: f.values ?? null,
          label: FACT_TEXT[f.key]?.label ?? null,
          question: FACT_TEXT[f.key]?.question ?? f.description,
          askWho: FACT_TEXT[f.key]?.askWho ?? 'Compliance',
          reference: FACT_TEXT[f.key]?.reference ?? null,
          valueLabels: f.values ? Object.fromEntries(f.values.map((v) => [v, valueText(f.key, v)])) : null,
        })),
        tenantFacts: {
          isPublicBody: t.isPublicBody,
          providesPublicServices: t.providesPublicServices,
          employeeCountBand: t.employeeCountBand,
        },
      };
    }),
  );

  app.get('/catalog/requirements', async (req) =>
    deps.tx(req, async (db, p) => {
      const rows = await db.select().from(requirements).where(eq(requirements.tenantId, p.tenantId)).orderBy(asc(requirements.sortOrder));
      return rows.map((r) => ({
        id: r.id,
        code: r.code,
        framework: r.framework,
        reference: r.reference,
        title: r.title,
        summary: r.summary,
        addressee: r.addressee,
        phase: r.phase,
        category: r.category,
        appliesFrom: r.appliesFrom,
        applicability: r.applicability,
        controlCodes: r.controlCodes,
        verificationStatus: r.verificationStatus,
        verificationNote: r.verificationNote,
        blocking: r.blocking,
        origin: r.origin,
        catalogVersion: r.catalogVersion,
        activeInProduct: r.mvp <= PRODUCT_RELEASE,
      }));
    }),
  );
}
