import { Injectable, NotFoundException } from '@nestjs/common';
import { TokenService } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  actors,
  menuItems,
  restaurants,
  riders,
} from '../actors/actors.schema.js';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import type {
  CreateEvalActorsInput,
  EvalActorsResponse,
} from './eval.schemas.js';

const DEFAULT_MENU_ITEMS = [
  { name: 'Margherita Pizza', priceMinor: 25000 },
  { name: 'Garlic Bread', priceMinor: 12000 },
];

function jitter(center: number, index: number, min: number, max: number): number {
  const offset = ((index % 11) - 5) * 0.001;
  return Math.min(max, Math.max(min, center + offset));
}

@Injectable()
export class EvalService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async createActors(input: CreateEvalActorsInput): Promise<EvalActorsResponse> {
    if (!this.config.get('ENABLE_EVAL_HOOKS', { infer: true })) {
      throw new NotFoundException('Eval hooks are disabled');
    }

    const now = new Date();
    const created = await this.db.transaction(async (tx) => {
      const createdRiders: Array<{ id: string; actorId: string; capacity: number }> = [];
      if (input.riders > 0) {
        const riderActors = await tx
          .insert(actors)
          .values(
            Array.from({ length: input.riders }, (_, i) => ({
              role: 'rider' as const,
              name: `Eval Rider ${i + 1}`,
            })),
          )
          .returning({ id: actors.id });

        const riderRows = await tx
          .insert(riders)
          .values(
            riderActors.map((actor, i) => ({
              actorId: actor.id,
              capacity: input.rider_capacity,
              lastLat: jitter(input.near.lat, i, -90, 90),
              lastLng: jitter(input.near.lng, i + 3, -180, 180),
              lastSeenAt: now,
            })),
          )
          .returning({
            id: riders.id,
            actorId: riders.actorId,
            capacity: riders.capacity,
          });
        createdRiders.push(...riderRows);
      }

      const createdRestaurants: Array<{ id: string; ownerActorId: string }> = [];
      if (input.restaurants > 0) {
        const ownerActors = await tx
          .insert(actors)
          .values(
            Array.from({ length: input.restaurants }, (_, i) => ({
              role: 'restaurant' as const,
              name: `Eval Restaurant Owner ${i + 1}`,
            })),
          )
          .returning({ id: actors.id });

        const restaurantRows = await tx
          .insert(restaurants)
          .values(
            ownerActors.map((owner, i) => ({
              ownerActorId: owner.id,
              name: `Eval Restaurant ${i + 1}`,
              lat: jitter(input.near.lat, i + 1, -90, 90),
              lng: jitter(input.near.lng, i + 2, -180, 180),
            })),
          )
          .returning({
            id: restaurants.id,
            ownerActorId: restaurants.ownerActorId,
          });

        // Seed default items so orders can be priced immediately after fixture creation.
        await tx.insert(menuItems).values(
          restaurantRows.flatMap((restaurant) =>
            DEFAULT_MENU_ITEMS.map((item) => ({
              restaurantId: restaurant.id,
              name: item.name,
              priceMinor: item.priceMinor,
            })),
          ),
        );
        createdRestaurants.push(...restaurantRows);
      }

      const createdCustomers =
        input.customers > 0
          ? await tx
              .insert(actors)
              .values(
                Array.from({ length: input.customers }, (_, i) => ({
                  role: 'customer' as const,
                  name: `Eval Customer ${i + 1}`,
                })),
              )
              .returning({ id: actors.id })
          : [];

      return { createdRiders, createdRestaurants, createdCustomers };
    });

    // Sign JWTs after the transaction commits to avoid holding DB connections during crypto work.
    const [riderResults, restaurantResults, customerResults] = await Promise.all([
      Promise.all(
        created.createdRiders.map(async (r) => ({
          id: r.id,
          token: (await this.tokens.issue(r.actorId)).accessToken,
          capacity: r.capacity,
        })),
      ),
      Promise.all(
        created.createdRestaurants.map(async (r) => ({
          id: r.id,
          token: (await this.tokens.issue(r.ownerActorId)).accessToken,
        })),
      ),
      Promise.all(
        created.createdCustomers.map(async (c) => ({
          id: c.id,
          token: (await this.tokens.issue(c.id)).accessToken,
        })),
      ),
    ]);

    return {
      riders: riderResults,
      restaurants: restaurantResults,
      customers: customerResults,
    };
  }
}
