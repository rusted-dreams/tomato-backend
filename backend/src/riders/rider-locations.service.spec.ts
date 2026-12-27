import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { RedisService } from '../redis/redis.service.js';
import {
  RIDER_GEO_KEY,
  RIDER_LAST_SEEN_KEY,
  RiderLocationsService,
} from './rider-locations.service.js';

describe('RiderLocationsService', () => {
  const now = 1_700_000_000_000;

  function makeService() {
    const client = {
      eval: vi.fn().mockResolvedValue(0),
      call: vi.fn(),
      geopos: vi.fn(),
      zscore: vi.fn(),
      zmscore: vi.fn(),
    };
    const redis = {
      ensureConnected: vi.fn().mockResolvedValue(client),
    } as unknown as RedisService;
    const config = {
      get: vi.fn().mockReturnValue(60),
    } as unknown as ConfigService<EnvConfig, true>;

    return {
      service: new RiderLocationsService(redis, config),
      client,
    };
  }

  it('writes lng before lat to Redis GEO and records server timestamp', async () => {
    const { service, client } = makeService();
    const res = await service.updateLocation('r1', 12.9716, 77.5946, now);

    expect(client.eval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      RIDER_GEO_KEY,
      RIDER_LAST_SEEN_KEY,
      now,
      77.5946,
      12.9716,
      'r1',
    );
    expect(res.online).toBe(true);
  });

  it.each([88, -86, NaN])(
    'rejects latitude %s before writing any rider',
    async (lat) => {
      const { service, client } = makeService();
      await expect(
        service.seedLocations([
          { riderId: 'valid', lat: 12, lng: 77 },
          { riderId: 'invalid', lat, lng: 77 },
        ]),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.eval).not.toHaveBeenCalled();
    },
  );

  it('does not report a rider online when Redis rejects the write', async () => {
    const { service, client } = makeService();
    client.eval.mockRejectedValueOnce(new Error('WRONGTYPE'));
    await expect(
      service.updateLocation('r1', 12, 77, now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('excludes riders silent for 60 seconds or more from nearby search', async () => {
    const { service, client } = makeService();
    client.call.mockResolvedValueOnce([
      ['r-fresh', '120.5'],
      ['r-stale', '200.0'],
      ['r-missing', '300.0'],
    ]);
    client.zmscore.mockResolvedValueOnce([
      String(now - 59_999),
      String(now - 60_000),
      null,
    ]);

    const result = await service.findNearbyOnlineRiders(
      12.9716,
      77.5946,
      5000,
      10,
      now,
    );
    expect(result).toEqual([
      { riderId: 'r-fresh', distanceMeters: 120.5, lastSeenMs: now - 59_999 },
    ]);
  });

  it('finds the 51st rider when the nearest 50 are offline', async () => {
    const { service, client } = makeService();
    const positions = Array.from({ length: 50 }, (_, i) => [
      `offline-${i}`,
      String(i),
    ]);
    positions.push(['available', '120']);
    client.call.mockImplementation((...args: string[]) => {
      const count = Number(args[args.indexOf('COUNT') + 1]);
      return positions.slice(0, count);
    });
    client.zmscore.mockImplementation((_key: string, ids: string[]) =>
      ids.map((id) => String(id === 'available' ? now : now - 60_000)),
    );

    const result = await service.findNearbyOnlineRiders(12, 77, 5000, 50, now);

    expect(result).toEqual([
      { riderId: 'available', distanceMeters: 120, lastSeenMs: now },
    ]);
  });

  it('keeps only the nearest online riders after widening the search', async () => {
    const { service, client } = makeService();
    const nearest = [
      ['a', '10'],
      ['missing', '20'],
    ];
    client.call
      .mockResolvedValueOnce(nearest)
      .mockResolvedValueOnce([...nearest, ['b', '30'], ['c', '40']]);
    client.zmscore
      .mockResolvedValueOnce([String(now), null])
      .mockResolvedValueOnce([String(now), null, String(now), String(now)]);

    const result = await service.findNearbyOnlineRiders(12, 77, 5000, 2, now);

    expect(result.map((rider) => rider.riderId)).toEqual(['a', 'b']);
  });

  it('stops when all positions in the radius have been checked', async () => {
    const { service, client } = makeService();
    const positions = [['offline', '10']];
    client.call.mockResolvedValue(positions);
    client.zmscore.mockResolvedValue([String(now - 60_000)]);

    const result = await service.findNearbyOnlineRiders(12, 77, 5000, 1, now);

    expect(result).toEqual([]);
    expect(client.call).toHaveBeenCalledTimes(2);
  });
});
