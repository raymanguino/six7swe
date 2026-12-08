CREATE TYPE "public"."refresh_kind" AS ENUM('REFRESH', 'RESCORE');--> statement-breakpoint
ALTER TABLE "refresh_status" ADD COLUMN "kind" "refresh_kind" DEFAULT 'REFRESH' NOT NULL;