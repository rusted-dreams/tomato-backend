import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';
import { RedisService } from '../redis/redis.service.js';

export const RIDER_GEO_KEY = 'riders:geo';
export const RIDER_LAST_SEEN_KEY = 'riders:last_seen';

export interface NearbyRider {
  riderId: string;
  distanceMeters: number;
  lastSeenMs: number;
}

export interface RiderPresence {
  riderId: string;
  lat: number | null;
  lng: number | null;
  lastSeenMs: number | null;
  online: boolean;
}

@Injectable()
export class RiderLocationsService {
  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async updateLocation(
    riderId: string,
    lat: number,
    lng: number,
    receivedAtMs = Date.now(),
  ): Promise<{ rider_id: string; lat: number; lng: number; received_at: string; online: true }> {
    const client = await this.redis.ensureConnected();
    const pipeline = client.pipeline();
    // Redis GEO expects (longitude, latitude) order.
    pipeline.geoadd(RIDER_GEO_KEY, lng, lat, riderId);
    pipeline.zadd(RIDER_LAST_SEEN_KEY, receivedAtMs, riderId);
    await pipeline.exec();

    return {
      rider_id: riderId,
      lat,
      lng,
      received_at: new Date(receivedAtMs).toISOString(),
      online: true,
    };
  }

  async seedLocations(
    entries: Array<{ riderId: string; lat: number; lng: number }>,
    receivedAtMs = Date.now(),
  ): Promise<void> {
    if (entries.length === 0) return;
    const client = await this.redis.ensureConnected();
    const pipeline = client.pipeline();
    for (const entry of entries) {
      pipeline.geoadd(RIDER_GEO_KEY, entry.lng, entry.lat, entry.riderId);
      pipeline.zadd(RIDER_LAST_SEEN_KEY, receivedAtMs, entry.riderId);
    }
    await pipeline.exec();
  }

  async findNearbyOnlineRiders(
    lat: number,
    lng: number,
    radiusMeters: number,
    limit = 20,
    nowMs = Date.now(),
  ): Promise<NearbyRider[]> {
    if (limit <= 0) return [];

    const client = await this.redis.ensureConnected();
    const offlineMs =
      this.config.get('RIDER_OFFLINE_SECONDS', { infer: true }) * 1000;
    const cutoffMs = nowMs - offlineMs;

    // Redis counts offline positions too. Request more positions in the same
    // radius only if the previous search was full but too few riders were online.
    for (let count = limit; ; count *= 2) {
      const raw = (await client.call(
        'GEOSEARCH',
        RIDER_GEO_KEY,
        'FROMLONLAT',
        String(lng),
        String(lat),
        'BYRADIUS',
        String(radiusMeters),
        'm',
        'ASC',
        'COUNT',
        String(count),
        'WITHDIST',
      )) as Array<[string, string]>;

      if (!raw.length) return [];

      const scores = await client.zmscore(
        RIDER_LAST_SEEN_KEY,
        raw.map(([id]) => id),
      );
      // Rebuild from the latest ordering because riders may move between reads.
      const online: NearbyRider[] = [];
      for (const [i, [riderId, distance]] of raw.entries()) {
        const lastSeenMs = Number(scores[i]);
        if (scores[i] === null || lastSeenMs <= cutoffMs) continue;
        online.push({
          riderId,
          distanceMeters: Number(distance),
          lastSeenMs,
        });
        if (online.length === limit) return online;
      }

      if (raw.length < count) return online;
    }
  }

  async getPresence(riderId: string, nowMs = Date.now()): Promise<RiderPresence> {
    const client = await this.redis.ensureConnected();
    const [posRaw, scoreRaw] = await Promise.all([
      client.geopos(RIDER_GEO_KEY, riderId),
      client.zscore(RIDER_LAST_SEEN_KEY, riderId),
    ]);

    const point = posRaw?.[0];
    const lastSeenMs = scoreRaw ? Number(scoreRaw) : null;
    const offlineMs =
      this.config.get('RIDER_OFFLINE_SECONDS', { infer: true }) * 1000;

    return {
      riderId,
      lng: point ? Number(point[0]) : null,
      lat: point ? Number(point[1]) : null,
      lastSeenMs,
      online: lastSeenMs !== null && nowMs - lastSeenMs < offlineMs,
    };
  }
}
