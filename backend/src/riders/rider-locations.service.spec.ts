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
    const exec = vi.fn().mockResolvedValue([]);
    const pipeline = {
      geoadd: vi.fn().mockReturnThis(),
      zadd: vi.fn().mockReturnThis(),
      exec,
    };
    const client = {
      pipeline: vi.fn().mockReturnValue(pipeline),
      call: vi.fn(),
      geopos: vi.fn(),
      zscore: vi.fn(),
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
      pipeline,
    };
  }

  it('writes lng before lat to Redis GEO and records server timestamp', async () => {
    const { service, pipeline } = makeService();
    const res = await service.updateLocation('r1', 12.9716, 77.5946, now);

    expect(pipeline.geoadd).toHaveBeenCalledWith(RIDER_GEO_KEY, 77.5946, 12.9716, 'r1');
    expect(pipeline.zadd).toHaveBeenCalledWith(RIDER_LAST_SEEN_KEY, now, 'r1');
    expect(res.online).toBe(true);
  });

  it('excludes riders silent for 60 seconds or more from nearby search', async () => {
    const { service, client } = makeService();
    client.call
      .mockResolvedValueOnce([
        ['r-fresh', '120.5'],
        ['r-stale', '200.0'],
        ['r-missing', '300.0'],
      ])
      .mockResolvedValueOnce([
        String(now - 59_999),
        String(now - 60_000),
        null,
      ]);

    const result = await service.findNearbyOnlineRiders(12.9716, 77.5946, 5000, 10, now);
    expect(result).toEqual([
      { riderId: 'r-fresh', distanceMeters: 120.5, lastSeenMs: now - 59_999 },
    ]);
  });
});
