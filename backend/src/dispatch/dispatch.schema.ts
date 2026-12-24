import { sql } from 'drizzle-orm';
import {
  check,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { riders } from '../actors/actors.schema.js';
import { orders } from '../orders/orders.schema.js';

export const dispatchJobStatusEnum = pgEnum('dispatch_job_status', [
  'PENDING',
  'PROCESSING',
  'DONE',
  'FAILED',
]);

export const offerStatusEnum = pgEnum('offer_status', [
  'PENDING',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);

export const assignmentStatusEnum = pgEnum('assignment_status', [
  'ACTIVE',
  'COMPLETED',
  'CANCELLED',
]);

export const dispatchJobs = pgTable(
  'dispatch_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: dispatchJobStatusEnum('status').notNull().default('PENDING'),
    attempt: integer('attempt').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(500),
    availableAt: timestamp('available_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Prevents duplicate active dispatch jobs for the same order.
    uniqueIndex('dispatch_jobs_order_active_unique')
      .on(t.orderId)
      .where(sql`${t.status} IN ('PENDING', 'PROCESSING')`),
    index('dispatch_jobs_claim_idx').on(t.status, t.availableAt),
    check('dispatch_jobs_attempt_nonneg', sql`${t.attempt} >= 0`),
    check('dispatch_jobs_max_attempts_positive', sql`${t.maxAttempts} > 0`),
  ],
);

export const dispatchOffers = pgTable(
  'dispatch_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    riderId: uuid('rider_id')
      .notNull()
      .references(() => riders.id),
    status: offerStatusEnum('status').notNull().default('PENDING'),
    distanceMeters: doublePrecision('distance_meters').notNull(),
    offeredAt: timestamp('offered_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
  },
  (t) => [
    // DB-level defense in depth: at most one pending and one accepted offer per order.
    uniqueIndex('dispatch_offers_one_pending_per_order')
      .on(t.orderId)
      .where(sql`${t.status} = 'PENDING'`),
    uniqueIndex('dispatch_offers_one_accepted_per_order')
      .on(t.orderId)
      .where(sql`${t.status} = 'ACCEPTED'`),
    index('dispatch_offers_rider_status_idx').on(t.riderId, t.status),
    index('dispatch_offers_expiry_idx').on(t.status, t.expiresAt),
    check('dispatch_offers_distance_nonneg', sql`${t.distanceMeters} >= 0`),
  ],
);

export const orderAssignments = pgTable(
  'order_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: 'cascade' }),
    riderId: uuid('rider_id')
      .notNull()
      .references(() => riders.id),
    offerId: uuid('offer_id')
      .notNull()
      .unique()
      .references(() => dispatchOffers.id),
    status: assignmentStatusEnum('status').notNull().default('ACTIVE'),
    assignedAt: timestamp('assigned_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [index('order_assignments_rider_status_idx').on(t.riderId, t.status)],
);

export type DispatchJob = typeof dispatchJobs.$inferSelect;
export type DispatchOffer = typeof dispatchOffers.$inferSelect;
export type OrderAssignment = typeof orderAssignments.$inferSelect;
