import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { vi } from 'vitest';
import { actors, restaurants, riders } from '../src/actors/actors.schema.js';
import type { EnvConfig } from '../src/config/env.schema.js';
import {
  dispatchJobs,
  dispatchOffers,
  orderAssignments,
} from '../src/dispatch/dispatch.schema.js';
import { DispatchService } from '../src/dispatch/dispatch.service.js';
import type { SurgeService } from '../src/dispatch/surge.service.js';
import { orders } from '../src/orders/orders.schema.js';
import type { RiderLocationsService } from '../src/riders/rider-locations.service.js';
import type { TrackingService } from '../src/tracking/tracking.service.js';

const connectionString = process.env.TEST_DATABASE_URL;

// Real transactions and row locks. Each test has its own queue, including
// when the test database already contains unrelated dispatch jobs.
describe.skipIf(!connectionString)('Parallel dispatch (PostgreSQL)', () => {
  async function setup(deliveryLats: number[], capacity = 2) {
    const schema = 'race_' + randomUUID().replaceAll('-', '');
    const pool = new Pool({
      connectionString,
      options: '-c search_path=' + schema,
    });
    const db = drizzle({ client: pool });
    onTestFinished(async () => {
      try {
        await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      } finally {
        await pool.end();
      }
    });
    await migrate(db, {
      migrationsFolder: './drizzle',
      migrationsSchema: schema,
    });
    const [actor, owner, customer] = await db
      .insert(actors)
      .values([
        { role: 'rider', name: 'Rider' },
        { role: 'restaurant', name: 'Owner' },
        { role: 'customer', name: 'Customer' },
      ])
      .returning();
    const [rider] = await db
      .insert(riders)
      .values({ actorId: actor.id, capacity })
      .returning();
    const [restaurant] = await db
      .insert(restaurants)
      .values({
        ownerActorId: owner.id,
        name: 'Kitchen',
        lat: 12,
        lng: 77,
      })
      .returning();
    const ready = await db
      .insert(orders)
      .values(
        deliveryLats.map((deliveryLat) => ({
          restaurantId: restaurant.id,
          customerId: customer.id,
          totalMinor: 100,
          idempotencyKey: randomUUID(),
          requestHash: 'test',
          deliveryLat,
          deliveryLng: 77,
          status: 'READY' as const,
          paymentStatus: 'SUCCEEDED' as const,
        })),
      )
      .returning();
    await db
      .insert(dispatchJobs)
      .values(ready.map((order) => ({ orderId: order.id })));

    const service = new DispatchService(
      db,
      new ConfigService<EnvConfig, true>({ DISPATCH_OFFER_TTL_SECONDS: 30 }),
      {
        findNearbyOnlineRiders: async () => [
          { riderId: rider.id, distanceMeters: 10 },
        ],
      } as unknown as RiderLocationsService,
      { publishAssignment: vi.fn() } as unknown as TrackingService,
      {
        getSurgeNear: async () => ({ effective_radius_meters: 5000 }),
      } as unknown as SurgeService,
    );

    const claimed = await Promise.all(
      ready.map((order) => service.processPendingJobs(order.id, 1)),
    );
    expect(claimed).toEqual(ready.map(() => 1));
    const offers = await db.select().from(dispatchOffers);
    const accept = (offer: (typeof offers)[number]) =>
      service.acceptOffer(actor, rider.id, offer.id);
    return { db, offers, accept };
  }

  it('keeps incompatible dropoffs off the same rider before either offer is accepted', async () => {
    const { db, offers } = await setup([12.02, 11.98]);
    expect(offers).toHaveLength(1);
    expect(await db.select().from(riders)).toMatchObject([
      { reservedSlots: 1, activeSlots: 0 },
    ]);
    expect(
      await db
        .select()
        .from(dispatchJobs)
        .where(eq(dispatchJobs.status, 'PENDING')),
    ).toHaveLength(1);
  });

  it('allows compatible offers up to capacity and assigns each only once', async () => {
    const { db, offers, accept } = await setup([12.001, 12.002, 12.003]);
    expect(offers).toHaveLength(2);
    const results = await Promise.allSettled([
      accept(offers[0]),
      accept(offers[0]),
      accept(offers[1]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const assignments = await db.select().from(orderAssignments);
    expect(new Set(assignments.map((a) => a.orderId)).size).toBe(2);
    expect(await db.select().from(riders)).toMatchObject([
      { reservedSlots: 0, activeSlots: 2 },
    ]);
  });

  it('releases and requeues a legacy incompatible offer at acceptance', async () => {
    const { db, offers, accept } = await setup([12.001, 12.002]);
    expect(offers).toHaveLength(2);
    await accept(offers[0]);
    const second = offers[1];
    await db
      .update(orders)
      .set({ deliveryLat: 13 })
      .where(eq(orders.id, second.orderId));
    await expect(accept(second)).rejects.toMatchObject({
      code: 'INCOMPATIBLE_ROUTE',
    });
    expect(await db.select().from(riders)).toMatchObject([
      { reservedSlots: 0, activeSlots: 1 },
    ]);
    expect(
      await db
        .select()
        .from(dispatchJobs)
        .where(eq(dispatchJobs.status, 'PENDING')),
    ).toMatchObject([{ orderId: second.orderId }]);
  });
});
