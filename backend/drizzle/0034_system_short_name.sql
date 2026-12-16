-- giro 18 (voce 14): nome breve dell'impiego, separato dalla descrizione.
ALTER TABLE "ai_systems" ADD COLUMN IF NOT EXISTS "short_name" text;--> statement-breakpoint
ALTER TABLE "ai_systems" DROP CONSTRAINT IF EXISTS "ai_systems_short_name_chk";--> statement-breakpoint
ALTER TABLE "ai_systems" ADD CONSTRAINT "ai_systems_short_name_chk" CHECK ("short_name" IS NULL OR (char_length("short_name") BETWEEN 2 AND 60));--> statement-breakpoint
-- riempimento: stessa regola di src/domain/short-name.ts (fino a 40 caratteri il nome; oltre, la parte dopo l'ultimo « · »,
-- tagliata a 40 caratteri sull'ultima parola intera, con «…»). Le descrizioni vuote dei nomi lunghi ricevono il nome intero.
WITH src AS (
  SELECT id, tenant_id, btrim(regexp_replace(name, '\s+', ' ', 'g')) AS n FROM "ai_systems" WHERE "short_name" IS NULL
), tail AS (
  SELECT id, tenant_id, n, btrim(coalesce(nullif((regexp_split_to_array(n, ' · '))[array_length(regexp_split_to_array(n, ' · '), 1)], ''), n)) AS t FROM src
), cut AS (
  SELECT id, tenant_id, n, t, left(t, 39) AS c FROM tail
)
UPDATE "ai_systems" s SET "short_name" = CASE
    WHEN char_length(cut.n) <= 40 THEN cut.n
    WHEN char_length(cut.t) <= 40 THEN cut.t
    ELSE regexp_replace(
           CASE WHEN length(cut.c) - strpos(reverse(cut.c), ' ') + 1 >= 21 AND strpos(cut.c, ' ') > 0
                THEN left(cut.c, length(cut.c) - strpos(reverse(cut.c), ' '))
                ELSE cut.c END,
           '[\s,;:.·-]+$', '') || '…'
  END
FROM cut WHERE s.id = cut.id AND s.tenant_id = cut.tenant_id AND char_length(cut.n) >= 2;--> statement-breakpoint
UPDATE "ai_systems" SET "description" = "name" WHERE "description" IS NULL AND char_length("name") > 40;
