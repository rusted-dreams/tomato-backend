import { EventEmitter } from 'node:events';
import type { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { vi } from 'vitest';
import type { PublicActor } from '../actors/actors.repository.js';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import type { OrderStatus } from '../orders/orders.schema.js';
import type { RedisService } from '../redis/redis.service.js';
import { TrackingService } from './tracking.service.js';

const customer: PublicActor = {
  id: 'customer',
  role: 'customer',
  name: 'Customer',
  email: null,
};

function setup(
  status: OrderStatus,
  latestStatus = status,
  activeRiderId: string | null = 'rider',
) {
  const route = {
    orderId: 'order',
    orderStatus: latestStatus,
    restaurantId: 'kitchen',
    restaurantLocation: { lat: 12.98, lng: 77.59 },
    deliveryLocation: { lat: 12.99, lng: 77.59 },
  };
  const db = {
    orderBy: vi
      .fn()
      .mockResolvedValue(activeRiderId === 'rider' ? [route] : []),
    select: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    returning: vi.fn(),
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi
      .fn()
      .mockResolvedValueOnce([
        {
          order: {
            id: 'order',
            customerId: customer.id,
            status,
            assignedRiderId: 'rider',
            etaSeconds: 123,
          },
        },
      ])
      .mockResolvedValueOnce([{ status: latestStatus, activeRiderId }]),
  };
  const sub = Object.assign(new EventEmitter(), {
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue(1),
    disconnect: vi.fn(),
  });
  const redis = {
    ensureConnected: vi.fn().mockResolvedValue({
      geopos: vi.fn().mockResolvedValue([['77.59', '12.97']]),
      zscore: vi.fn().mockResolvedValue(String(Date.now())),
    }),
    createSubscriber: vi.fn().mockReturnValue(sub),
  };
  const service = new TrackingService(
    db as unknown as Database,
    redis as unknown as RedisService,
    { get: () => 60 } as unknown as ConfigService<EnvConfig, true>,
  );
  return { service, redis, sub, db, route };
}

describe('Order tracking', () => {
  it('uses the same batch ETA for assignment, GPS and reconnect without sharing other stops', async () => {
    const { service, db, route } = setup('READY');
    const first = { ...route, orderId: 'first' };
    db.orderBy.mockResolvedValue([first, route]);
    db.returning.mockResolvedValue([{ id: 'order' }]);
    const publish = vi.spyOn(service, 'publish').mockResolvedValue(undefined);
    const stream = await service.createOrderStream(customer, 'order');
    const snapshot = await firstValueFrom(stream);
    const eta = (snapshot.data as { eta_seconds: number }).eta_seconds;
    expect(eta).toBeGreaterThan(180);
    expect(JSON.stringify(snapshot.data)).not.toContain('first');
    await service.publishAssignment('order', 'rider');
    await service.publishRiderLocation(
      'rider',
      12.97,
      77.59,
      new Date().toISOString(),
    );
    for (const type of ['assignment', 'location']) {
      expect(publish).toHaveBeenCalledWith('order', {
        type,
        data: expect.objectContaining({ eta_seconds: eta }),
      });
    }
    db.orderBy.mockResolvedValue([route]);
    await service.publishStatusChange('first', 'DELIVERED', 'rider');
    expect(publish).toHaveBeenCalledWith('order', {
      type: 'eta',
      data: expect.objectContaining({ eta_seconds: eta - 180 }),
    });
  });

  it.each(['assignment', 'location'])(
    'does not publish a stale %s when the ETA update no longer matches an active order',
    async (event) => {
      const { service, db } = setup('READY');
      db.returning.mockResolvedValue([]);
      const publish = vi.spyOn(service, 'publish').mockResolvedValue(undefined);
      if (event === 'assignment') {
        await service.publishAssignment('order', 'rider');
      } else {
        await service.publishRiderLocation(
          'rider',
          12.97,
          77.59,
          new Date().toISOString(),
        );
      }
      expect(db.returning).toHaveBeenCalledOnce();
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it.each(['DELIVERED', 'CANCELLED'])(
    'clears the live ETA in the final %s event',
    async (status) => {
      const { service } = setup('READY');
      const publish = vi.spyOn(service, 'publish').mockResolvedValue(undefined);
      await service.publishStatusChange('order', status);
      expect(publish).toHaveBeenCalledWith('order', {
        type: 'status',
        data: expect.objectContaining({ status, eta_seconds: null }),
      });
    },
  );

  it.each(['DELIVERED', 'CANCELLED'] as const)(
    'returns a final snapshot without reading rider presence for %s',
    async (status) => {
      const { service, redis } = setup(status);
      const stream = await service.createOrderStream(customer, 'order');
      const snapshot = await firstValueFrom(stream);
      expect(snapshot.data).toMatchObject({
        status,
        location: null,
        location_stale: true,
        eta_seconds: null,
      });
      expect(redis.ensureConnected).not.toHaveBeenCalled();
      expect(redis.createSubscriber).not.toHaveBeenCalled();
    },
  );

  it('discards coordinates if delivery completes during the presence lookup', async () => {
    const { service } = setup('PICKED_UP', 'DELIVERED', null);
    const stream = await service.createOrderStream(customer, 'order');
    expect((await firstValueFrom(stream)).data).toMatchObject({
      status: 'DELIVERED',
      location: null,
    });
  });

  it('requires a matching active assignment before sharing coordinates', async () => {
    const { service } = setup('READY', 'READY', null);
    const stream = await service.createOrderStream(customer, 'order');
    expect((await firstValueFrom(stream)).data).toMatchObject({
      location: null,
      location_stale: true,
      eta_seconds: null,
    });
  });

  it('sends the final status and ignores subsequent location events', async () => {
    const { service, sub } = setup('PICKED_UP');
    const stream = await service.createOrderStream(customer, 'order');
    const next = vi.fn();
    const subscription = stream.subscribe(next);
    try {
      expect(next).toHaveBeenCalledWith({
        type: 'snapshot',
        data: expect.objectContaining({ location: { lat: 12.97, lng: 77.59 } }),
      });
      const final = { type: 'status', data: { status: 'DELIVERED' } };
      sub.emit('message', 'channel', JSON.stringify(final));
      sub.emit(
        'message',
        'channel',
        JSON.stringify({ type: 'location', data: { lat: 13 } }),
      );
      expect(next).toHaveBeenLastCalledWith(final);
      expect(subscription.closed).toBe(true);
      expect(sub.disconnect).toHaveBeenCalled();
    } finally {
      subscription.unsubscribe();
    }
  });
});
