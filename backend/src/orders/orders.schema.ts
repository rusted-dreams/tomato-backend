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
import {
  actorRoleEnum,
  actors,
  menuItems,
  restaurants,
  riders,
} from '../actors/actors.schema.js';

export const orderStatusEnum = pgEnum('order_status', [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);

export const paymentStatusEnum = pgEnum('payment_status', [
  'PENDING',
  'SUCCEEDED',
  'REFUND_REQUIRED',
  'REFUNDED',
]);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => actors.id),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    status: orderStatusEnum('status').notNull().default('PLACED'),
    paymentStatus: paymentStatusEnum('payment_status')
      .notNull()
      .default('PENDING'),
    totalMinor: integer('total_minor').notNull(),
    currency: text('currency').notNull().default('INR'),
    deliveryLat: doublePrecision('delivery_lat').notNull(),
    deliveryLng: doublePrecision('delivery_lng').notNull(),
    deliveryAddress: text('delivery_address'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    assignedRiderId: uuid('assigned_rider_id').references(() => riders.id),
    etaSeconds: integer('eta_seconds'),
    etaUpdatedAt: timestamp('eta_updated_at', { withTimezone: true }),
    placedAt: timestamp('placed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    pickedUpAt: timestamp('picked_up_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by').references(() => actors.id),
    cancelReason: text('cancel_reason'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // DB-enforced uniqueness guarantees concurrent retries produce at most one order.
    uniqueIndex('orders_customer_idempotency_key_unique').on(
      t.customerId,
      t.idempotencyKey,
    ),
    index('orders_customer_placed_idx').on(t.customerId, t.placedAt),
    index('orders_restaurant_status_idx').on(t.restaurantId, t.status),
    index('orders_status_ready_idx').on(t.status, t.readyAt),
    check('orders_total_nonneg', sql`${t.totalMinor} >= 0`),
    check('orders_delivery_lat_range', sql`${t.deliveryLat} BETWEEN -90 AND 90`),
    check(
      'orders_delivery_lng_range',
      sql`${t.deliveryLng} BETWEEN -180 AND 180`,
    ),
    check('orders_version_positive', sql`${t.version} >= 1`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    menuItemId: uuid('menu_item_id').references(() => menuItems.id, {
      onDelete: 'set null',
    }),
    // Snapshot name and price so later menu edits never change historical orders.
    nameSnapshot: text('name_snapshot').notNull(),
    unitPriceMinor: integer('unit_price_minor').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalMinor: integer('line_total_minor').notNull(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    check('order_items_price_nonneg', sql`${t.unitPriceMinor} >= 0`),
    check('order_items_qty_positive', sql`${t.quantity} > 0`),
    check('order_items_line_total_nonneg', sql`${t.lineTotalMinor} >= 0`),
  ],
);

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: orderStatusEnum('from_status'),
    toStatus: orderStatusEnum('to_status').notNull(),
    actorId: uuid('actor_id').references(() => actors.id),
    actorRole: actorRoleEnum('actor_role'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('order_status_history_order_idx').on(t.orderId, t.createdAt)],
);

export type OrderStatus = (typeof orderStatusEnum.enumValues)[number];
export type PaymentStatus = (typeof paymentStatusEnum.enumValues)[number];
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
