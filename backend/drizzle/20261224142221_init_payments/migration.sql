CREATE TYPE "refund_status" AS ENUM('PENDING', 'PROCESSED');--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" text PRIMARY KEY,
	"order_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"amount_minor" integer NOT NULL,
	"signature_timestamp" integer NOT NULL,
	"raw_body_hash" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_events_amount_nonneg" CHECK ("amount_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL UNIQUE,
	"amount_minor" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"reason" text NOT NULL,
	"status" "refund_status" DEFAULT 'PENDING'::"refund_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "refunds_amount_nonneg" CHECK ("amount_minor" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_events_order_succeeded_unique" ON "payment_events" ("order_id") WHERE "event_type" = 'payment.succeeded';--> statement-breakpoint
CREATE INDEX "payment_events_order_idx" ON "payment_events" ("order_id");--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;