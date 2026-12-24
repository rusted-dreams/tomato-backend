import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { orders } from '../orders/orders.schema.js';

export const refundStatusEnum = pgEnum('refund_status', [
  'PENDING',
  'PROCESSED',
]);

export const paymentEvents = pgTable(
  'payment_events',
  {
    // Provider event ID (evt_...) is the primary key for persistent replay rejection.
    id: text('id').primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    signatureTimestamp: integer('signature_timestamp').notNull(),
    rawBodyHash: text('raw_body_hash').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Ensures at most one payment.succeeded can ever commit for an order.
    uniqueIndex('payment_events_order_succeeded_unique')
      .on(t.orderId)
      .where(sql`${t.eventType} = 'payment.succeeded'`),
    index('payment_events_order_idx').on(t.orderId),
    check('payment_events_amount_nonneg', sql`${t.amountMinor} >= 0`),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: 'cascade' }),
    amountMinor: integer('amount_minor').notNull(),
    currency: text('currency').notNull().default('INR'),
    reason: text('reason').notNull(),
    status: refundStatusEnum('status').notNull().default('PENDING'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [check('refunds_amount_nonneg', sql`${t.amountMinor} >= 0`)],
);

export type PaymentEvent = typeof paymentEvents.$inferSelect;
export type Refund = typeof refunds.$inferSelect;
