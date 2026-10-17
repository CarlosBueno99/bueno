CREATE TABLE "youtube_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"channel_id" text NOT NULL,
	"channel_title" text NOT NULL,
	"credential" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "youtube_account_kind" CHECK ("youtube_accounts"."kind" in ('oauth','api_key'))
);
--> statement-breakpoint
CREATE TABLE "youtube_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source_account_id" uuid,
	"target_account_id" uuid,
	"mode" text NOT NULL,
	"existing_policy" text DEFAULT 'keep' NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"steps" jsonb,
	"resume_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "youtube_sync_mode" CHECK ("youtube_syncs"."mode" in ('full','one_way')),
	CONSTRAINT "youtube_sync_policy" CHECK ("youtube_syncs"."existing_policy" in ('keep','delete')),
	CONSTRAINT "youtube_sync_state" CHECK ("youtube_syncs"."state" in ('pending','running','waiting_quota','succeeded','failed'))
);
--> statement-breakpoint
ALTER TABLE "jobs" DROP CONSTRAINT "job_kind_valid";--> statement-breakpoint
ALTER TABLE "youtube_accounts" ADD CONSTRAINT "youtube_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_syncs" ADD CONSTRAINT "youtube_syncs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_syncs" ADD CONSTRAINT "youtube_syncs_source_account_id_youtube_accounts_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "public"."youtube_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "youtube_syncs" ADD CONSTRAINT "youtube_syncs_target_account_id_youtube_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."youtube_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "youtube_accounts_owner_channel" ON "youtube_accounts" USING btree ("user_id","kind","channel_id");--> statement-breakpoint
CREATE INDEX "youtube_syncs_owner_time" ON "youtube_syncs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "youtube_syncs_one_active" ON "youtube_syncs" USING btree ("user_id") WHERE "youtube_syncs"."state" in ('pending','running','waiting_quota');--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "job_kind_valid" CHECK ("jobs"."kind" in ('spotify','steam','cs2','youtube'));