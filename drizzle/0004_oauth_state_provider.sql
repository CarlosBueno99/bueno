-- OAuth states are single-use and expire after ten minutes. Existing rows have
-- no provider, so clear them; an in-flight sign-in simply has to be restarted.
DELETE FROM "oauth_states";--> statement-breakpoint
ALTER TABLE "oauth_states" ADD COLUMN "provider" text NOT NULL;--> statement-breakpoint
CREATE INDEX "oauth_states_expiry" ON "oauth_states" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_state_provider" CHECK ("oauth_states"."provider" in ('spotify','youtube'));