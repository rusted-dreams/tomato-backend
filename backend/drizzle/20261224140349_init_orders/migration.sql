CREATE TYPE "order_status" AS ENUM('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "payment_status" AS ENUM('PENDING', 'SUCCEEDED', 'REFUND_REQUIRED', 'REFUNDED');--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL,
	"menu_item_id" uuid,
	"name_snapshot" text NOT NULL,
	"unit_price_minor" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_minor" integer NOT NULL,
	CONSTRAINT "order_items_price_nonneg" CHECK ("unit_price_minor" >= 0),
	CONSTRAINT "order_items_qty_positive" CHECK ("quantity" > 0),
	CONSTRAINT "order_items_line_total_nonneg" CHECK ("line_total_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL,
	"from_status" "order_status",
	"to_status" "order_status" NOT NULL,
	"actor_id" uuid,
	"actor_role" "actor_role",
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"customer_id" uuid NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"status" "order_status" DEFAULT 'PLACED'::"order_status" NOT NULL,
	"payment_status" "payment_status" DEFAULT 'PENDING'::"payment_status" NOT NULL,
	"total_minor" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"delivery_lat" double precision NOT NULL,
	"delivery_lng" double precision NOT NULL,
	"delivery_address" text,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"assigned_rider_id" uuid,
	"eta_seconds" integer,
	"eta_updated_at" timestamp with time zone,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_total_nonneg" CHECK ("total_minor" >= 0),
	CONSTRAINT "orders_delivery_lat_range" CHECK ("delivery_lat" BETWEEN -90 AND 90),
	CONSTRAINT "orders_delivery_lng_range" CHECK ("delivery_lng" BETWEEN -180 AND 180),
	CONSTRAINT "orders_version_positive" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" ("order_id");--> statement-breakpoint
CREATE INDEX "order_status_history_order_idx" ON "order_status_history" ("order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_customer_idempotency_key_unique" ON "orders" ("customer_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "orders_customer_placed_idx" ON "orders" ("customer_id","placed_at");--> statement-breakpoint
CREATE INDEX "orders_restaurant_status_idx" ON "orders" ("restaurant_id","status");--> statement-breakpoint
CREATE INDEX "orders_status_ready_idx" ON "orders" ("status","ready_at");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_menu_items_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_actor_id_actors_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "actors"("id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_actors_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "actors"("id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_restaurant_id_restaurants_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_assigned_rider_id_riders_id_fkey" FOREIGN KEY ("assigned_rider_id") REFERENCES "riders"("id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_cancelled_by_actors_id_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "actors"("id");