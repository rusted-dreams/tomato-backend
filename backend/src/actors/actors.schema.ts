import { sql } from 'drizzle-orm';
import {
  boolean,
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

export const actorRoleEnum = pgEnum('actor_role', [
  'customer',
  'restaurant',
  'rider',
  'admin',
]);

export const actors = pgTable(
  'actors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    role: actorRoleEnum('role').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    passwordHash: text('password_hash'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Synthetic eval actors have no email, so uniqueness only applies when present.
    uniqueIndex('actors_email_unique_idx')
      .on(t.email)
      .where(sql`${t.email} IS NOT NULL`),
    index('actors_role_idx').on(t.role),
  ],
);

export const restaurants = pgTable(
  'restaurants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerActorId: uuid('owner_actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('restaurants_owner_idx').on(t.ownerActorId),
    check('restaurants_lat_range', sql`${t.lat} BETWEEN -90 AND 90`),
    check('restaurants_lng_range', sql`${t.lng} BETWEEN -180 AND 180`),
  ],
);

export const menuItems = pgTable(
  'menu_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    priceMinor: integer('price_minor').notNull(),
    available: boolean('available').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('menu_items_restaurant_idx').on(t.restaurantId),
    check('menu_items_price_positive', sql`${t.priceMinor} > 0`),
  ],
);

export const riders = pgTable(
  'riders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id')
      .notNull()
      .unique()
      .references(() => actors.id, { onDelete: 'cascade' }),
    capacity: integer('capacity').notNull().default(2),
    reservedSlots: integer('reserved_slots').notNull().default(0),
    activeSlots: integer('active_slots').notNull().default(0),
    lastLat: doublePrecision('last_lat'),
    lastLng: doublePrecision('last_lng'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('riders_capacity_positive', sql`${t.capacity} > 0`),
    check('riders_reserved_nonneg', sql`${t.reservedSlots} >= 0`),
    check('riders_active_nonneg', sql`${t.activeSlots} >= 0`),
    // Hard DB guard so concurrent dispatch can never exceed rider capacity.
    check(
      'riders_slots_within_capacity',
      sql`${t.reservedSlots} + ${t.activeSlots} <= ${t.capacity}`,
    ),
  ],
);

export type ActorRole = (typeof actorRoleEnum.enumValues)[number];
export type Actor = typeof actors.$inferSelect;
export type Restaurant = typeof restaurants.$inferSelect;
export type MenuItem = typeof menuItems.$inferSelect;
export type Rider = typeof riders.$inferSelect;
