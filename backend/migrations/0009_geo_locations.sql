CREATE TABLE "geo_locations" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"geo_id" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "geo_locations_user_geo_id_unique" UNIQUE("user_id","geo_id"),
	CONSTRAINT "geo_locations_user_name_unique" UNIQUE("user_id","name")
);
--> statement-breakpoint
ALTER TABLE "geo_locations" ADD CONSTRAINT "geo_locations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;