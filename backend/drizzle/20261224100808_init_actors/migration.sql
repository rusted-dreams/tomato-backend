CREATE TYPE "actor_role" AS ENUM('customer', 'restaurant', 'rider', 'admin');--> statement-breakpoint
CREATE TABLE "actors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"role" "actor_role" NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"password_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"restaurant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"price_minor" integer NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_items_price_positive" CHECK ("price_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "restaurants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"owner_actor_id" uuid NOT NULL,
	"name" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "restaurants_lat_range" CHECK ("lat" BETWEEN -90 AND 90),
	CONSTRAINT "restaurants_lng_range" CHECK ("lng" BETWEEN -180 AND 180)
);
--> statement-breakpoint
CREATE TABLE "riders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"actor_id" uuid NOT NULL UNIQUE,
	"capacity" integer DEFAULT 2 NOT NULL,
	"reserved_slots" integer DEFAULT 0 NOT NULL,
	"active_slots" integer DEFAULT 0 NOT NULL,
	"last_lat" double precision,
	"last_lng" double precision,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "riders_capacity_positive" CHECK ("capacity" > 0),
	CONSTRAINT "riders_reserved_nonneg" CHECK ("reserved_slots" >= 0),
	CONSTRAINT "riders_active_nonneg" CHECK ("active_slots" >= 0),
	CONSTRAINT "riders_slots_within_capacity" CHECK ("reserved_slots" + "active_slots" <= "capacity")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "actors_email_unique_idx" ON "actors" ("email") WHERE "email" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "actors_role_idx" ON "actors" ("role");--> statement-breakpoint
CREATE INDEX "menu_items_restaurant_idx" ON "menu_items" ("restaurant_id");--> statement-breakpoint
CREATE INDEX "restaurants_owner_idx" ON "restaurants" ("owner_actor_id");--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_restaurant_id_restaurants_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_owner_actor_id_actors_id_fkey" FOREIGN KEY ("owner_actor_id") REFERENCES "actors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "riders" ADD CONSTRAINT "riders_actor_id_actors_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "actors"("id") ON DELETE CASCADE;