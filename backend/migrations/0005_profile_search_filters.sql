CREATE TYPE "public"."profile_date_posted" AS ENUM('24h', 'week', 'month', 'since_last');--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "date_posted" "profile_date_posted" DEFAULT '24h' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "experience_levels" varchar(8)[] DEFAULT '{"4"}' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "job_types" varchar(8)[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "workplace_types" varchar(8)[] DEFAULT '{"1","2","3"}' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "verified_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "refresh_status" ADD COLUMN "search_window_seconds" integer;