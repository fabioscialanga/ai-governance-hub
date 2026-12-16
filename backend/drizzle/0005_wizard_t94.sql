ALTER TABLE "wizard_reviews" ADD COLUMN "answers_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD COLUMN "story_version" integer;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD COLUMN "story_sha256" text;--> statement-breakpoint
ALTER TABLE "wizard_sessions" ADD COLUMN "story_versions" jsonb DEFAULT '[]'::jsonb NOT NULL;