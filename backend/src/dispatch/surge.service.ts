import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import { orders } from '../orders/orders.schema.js';
import { RiderLocationsService } from '../riders/rider-locations.service.js';

export interface SurgeMetrics {
  demand: number;
  supply: number;
  ratio: number;
  surge_multiplier: number;
  effective_radius_meters: number;
}

export function computeSurge(
  demand: number,
  supply: number,
  baseRadiusMeters: number,
): SurgeMetrics {
  const ratio = supply > 0 ? Number((demand / supply).toFixed(2)) : demand > 0 ? demand : 0;

  let surgeMultiplier = 1.0;
  let radiusScale = 1.0;
  if (ratio > 3) {
    surgeMultiplier = 2.0;
    radiusScale = 1.5;
  } else if (ratio > 1.5) {
    surgeMultiplier = 1.5;
    radiusScale = 1.25;
  } else if (ratio > 1.0) {
    surgeMultiplier = 1.25;
    radiusScale = 1.1;
  }

  return {
    demand,
    supply,
    ratio,
    surge_multiplier: surgeMultiplier,
    effective_radius_meters: Math.round(baseRadiusMeters * radiusScale),
  };
}

@Injectable()
export class SurgeService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly riderLocations: RiderLocationsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async getSurgeNear(lat: number, lng: number): Promise<SurgeMetrics> {
    const baseRadius = this.config.get('DISPATCH_RADIUS_METERS', {
      infer: true,
    });

    const [demandRow, nearbyRiders] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(and(eq(orders.status, 'READY'), isNull(orders.assignedRiderId))),
      this.riderLocations.findNearbyOnlineRiders(lat, lng, baseRadius, 200),
    ]);

    const demand = demandRow[0]?.count ?? 0;
    const supply = nearbyRiders.length;
    return computeSurge(demand, supply, baseRadius);
  }
}
