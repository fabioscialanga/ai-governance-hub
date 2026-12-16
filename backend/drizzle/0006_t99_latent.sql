ALTER TABLE "tasks" ADD COLUMN "latent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Dati esistenti: sono latenti le attività aperte di un presidio attivabile oggi spento (es. il report al board di Beta).
UPDATE "tasks" t SET "latent" = true
WHERE t."status" = 'open'
  AND t."module" NOT IN ('registry', 'classification', 'evidence')
  AND NOT EXISTS (SELECT 1 FROM "tenant_modules" m WHERE m."tenant_id" = t."tenant_id" AND m."module" = t."module" AND m."active");
