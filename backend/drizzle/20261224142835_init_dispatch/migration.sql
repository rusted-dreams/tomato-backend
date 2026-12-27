CREATE TYPE "assignment_status" AS ENUM('ACTIVE', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "dispatch_job_status" AS ENUM('PENDING', 'PROCESSING', 'DONE', 'FAILED');--> statement-breakpoint
CREATE TYPE "offer_status" AS ENUM('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "dispatch_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL,
	"status" "dispatch_job_status" DEFAULT 'PENDING'::"dispatch_job_status" NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 500 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispatch_jobs_attempt_nonneg" CHECK ("attempt" >= 0),
	CONSTRAINT "dispatch_jobs_max_attempts_positive" CHECK ("max_attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "dispatch_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL,
	"rider_id" uuid NOT NULL,
	"status" "offer_status" DEFAULT 'PENDING'::"offer_status" NOT NULL,
	"distance_meters" double precision NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"responded_at" timestamp with time zone,
	CONSTRAINT "dispatch_offers_distance_nonneg" CHECK ("distance_meters" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL UNIQUE,
	"rider_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL UNIQUE,
	"status" "assignment_status" DEFAULT 'ACTIVE'::"assignment_status" NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_jobs_order_active_unique" ON "dispatch_jobs" ("order_id") WHERE "status" IN ('PENDING', 'PROCESSING');--> statement-breakpoint
CREATE INDEX "dispatch_jobs_claim_idx" ON "dispatch_jobs" ("status","available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_offers_one_pending_per_order" ON "dispatch_offers" ("order_id") WHERE "status" = 'PENDING';--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_offers_one_accepted_per_order" ON "dispatch_offers" ("order_id") WHERE "status" = 'ACCEPTED';--> statement-breakpoint
CREATE INDEX "dispatch_offers_rider_status_idx" ON "dispatch_offers" ("rider_id","status");--> statement-breakpoint
CREATE INDEX "dispatch_offers_expiry_idx" ON "dispatch_offers" ("status","expires_at");--> statement-breakpoint
CREATE INDEX "order_assignments_rider_status_idx" ON "order_assignments" ("rider_id","status");--> statement-breakpoint
ALTER TABLE "dispatch_jobs" ADD CONSTRAINT "dispatch_jobs_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_rider_id_riders_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "riders"("id");--> statement-breakpoint
ALTER TABLE "order_assignments" ADD CONSTRAINT "order_assignments_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "order_assignments" ADD CONSTRAINT "order_assignments_rider_id_riders_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "riders"("id");--> statement-breakpoint
ALTER TABLE "order_assignments" ADD CONSTRAINT "order_assignments_offer_id_dispatch_offers_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "dispatch_offers"("id");