CREATE TABLE "integration_credentials" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"steam_api_key" text,
	"spotify_refresh_token" text,
	"share_code_auth_token" text,
	"legacy_location_password" text
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"share_code" text,
	"slot" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"error" text,
	"result" jsonb,
	CONSTRAINT "jobs_slot_unique" UNIQUE("slot"),
	CONSTRAINT "job_state_valid" CHECK ("jobs"."state" in ('pending','running','succeeded','failed')),
	CONSTRAINT "job_kind_valid" CHECK ("jobs"."kind" in ('spotify','steam','cs2'))
);
--> statement-breakpoint
CREATE TABLE "locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"url" text NOT NULL,
	"inserted_date" timestamp with time zone NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"display_name" text NOT NULL,
	"altitude" double precision,
	"street" text,
	"city" text,
	"state" text,
	"zip" text,
	"region" text,
	"phone_number" text,
	"label" text,
	"full" text,
	CONSTRAINT "latitude_range" CHECK ("locations"."latitude" between -90 and 90),
	CONSTRAINT "longitude_range" CHECK ("locations"."longitude" between -180 and 180)
);
--> statement-breakpoint
CREATE TABLE "cs2_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"steam_id" text NOT NULL,
	"share_code" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"demo_url" text,
	"demo_url_status" text,
	"demo_url_last_attempt_at" timestamp with time zone,
	"demo_url_error" text,
	"archive_status" text,
	"archive_last_attempt_at" timestamp with time zone,
	"archive_error" text,
	"match_id" text,
	"match_time" timestamp with time zone,
	"s3_object_key" text,
	"team_scores" integer[],
	"match_result" integer,
	"target_player_team" integer,
	"kills" integer,
	"deaths" integer,
	"assists" integer,
	"headshots" integer,
	"mvps" integer,
	"score" integer,
	CONSTRAINT "match_demo_status" CHECK ("cs2_matches"."demo_url_status" in ('pending','available','missing')),
	CONSTRAINT "match_archive_status" CHECK ("cs2_matches"."archive_status" in ('pending','archived','failed'))
);
--> statement-breakpoint
CREATE TABLE "migration_rows" (
	"source_key" text PRIMARY KEY NOT NULL,
	"dataset" text NOT NULL,
	"source_table" text NOT NULL,
	"source_id" text NOT NULL,
	"target_id" text,
	"source_hash" text NOT NULL,
	"source_encrypted" text NOT NULL,
	"transformed_hash" text NOT NULL,
	"disposition" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "private_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"access_level" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notes_access_valid" CHECK ("private_notes"."access_level" in ('viewer','editor','admin','owner'))
);
--> statement-breakpoint
CREATE TABLE "oauth_states" (
	"hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"verifier" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spotify_data" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"top_artists" jsonb NOT NULL,
	"top_genres" jsonb NOT NULL,
	"recently_played_tracks" jsonb,
	"last_updated" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "steam_data" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"recent_games" jsonb NOT NULL,
	"kills" integer,
	"deaths" integer,
	"time_played" integer,
	"wins" integer,
	"last_updated" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clerk_user_id" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"image" text,
	"onboarding_complete" boolean,
	"role" text DEFAULT 'viewer' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_clerk_user_id_unique" UNIQUE("clerk_user_id"),
	CONSTRAINT "users_role" CHECK ("users"."role" in ('viewer','editor','admin','owner','relatives'))
);
--> statement-breakpoint
CREATE TABLE "website_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"steam_id" text,
	"steam_username" text,
	"last_share_code" text,
	"has_steam_api_key" boolean DEFAULT false NOT NULL,
	"has_share_code_auth_token" boolean DEFAULT false NOT NULL,
	"is_connected" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cs2_matches" ADD CONSTRAINT "cs2_matches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_notes" ADD CONSTRAINT "private_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spotify_data" ADD CONSTRAINT "spotify_data_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steam_data" ADD CONSTRAINT "steam_data_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "website_settings" ADD CONSTRAINT "website_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_active_target" ON "jobs" USING btree ("user_id","kind") WHERE "jobs"."state" in ('pending','running');--> statement-breakpoint
CREATE INDEX "jobs_due" ON "jobs" USING btree ("state","available_at");--> statement-breakpoint
CREATE INDEX "location_owner_time" ON "locations" USING btree ("user_id","inserted_date","id");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_owner_share" ON "cs2_matches" USING btree ("user_id","share_code");--> statement-breakpoint
CREATE INDEX "matches_owner_time" ON "cs2_matches" USING btree ("user_id","fetched_at","id");--> statement-breakpoint
CREATE INDEX "matches_pending" ON "cs2_matches" USING btree ("user_id","demo_url_last_attempt_at") WHERE "cs2_matches"."s3_object_key" is null;--> statement-breakpoint
CREATE INDEX "notes_owner_time" ON "private_notes" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "notes_access" ON "private_notes" USING btree ("access_level");