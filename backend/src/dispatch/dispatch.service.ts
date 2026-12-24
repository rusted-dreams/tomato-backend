import {
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { PublicActor } from '../actors/actors.repository.js';
import { restaurants, riders } from '../actors/actors.schema.js';
import { AppException } from '../common/app-error.js';
import type { EnvConfig } from '../config/env.schema.js';
import { isCheckViolation, isUniqueViolation, type Database } from '../db/database.js';
import { orders } from '../orders/orders.schema.js';
import { RiderLocationsService } from '../riders/rider-locations.service.js';
import { TrackingService } from '../tracking/tracking.service.js';
import { isBatchCompatible } from './batching.js';
import {
  dispatchJobs,
  dispatchOffers,
  orderAssignments,
} from './dispatch.schema.js';
import { SurgeService } from './surge.service.js';

interface ClaimedJob {
  id: string;
  order_id: string;
  attempt: number;
  max_attempts: number;
}

@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly riderLocations: RiderLocationsService,
    private readonly tracking: TrackingService,
    private readonly surge: SurgeService,
  ) {}

  async getOffersForRider(
    user: PublicActor,
    riderId: string,
  ): Promise<{ offers: Array<{ offer_id: string; order_id: string }> }> {
    const [rider] = await this.db
      .select({ id: riders.id, actorId: riders.actorId })
      .from(riders)
      .where(eq(riders.id, riderId))
      .limit(1);

    if (!rider) {
      throw new NotFoundException('Rider not found');
    }
    if (user.role !== 'admin' && rider.actorId !== user.id) {
      throw new ForbiddenException('You can only view your own offers');
    }

    const rows = await this.db
      .select({
        offer_id: dispatchOffers.id,
        order_id: dispatchOffers.orderId,
      })
      .from(dispatchOffers)
      .where(
        and(
          eq(dispatchOffers.riderId, riderId),
          eq(dispatchOffers.status, 'PENDING'),
          gt(dispatchOffers.expiresAt, new Date()),
        ),
      );

    return { offers: rows };
  }

  async acceptOffer(
    user: PublicActor,
    riderId: string,
    offerId: string,
  ): Promise<{
    offer_id: string;
    order_id: string;
    rider_id: string;
    status: 'ACCEPTED';
  }> {
    const result = await this.db.transaction(async (tx) => {
      const [riderCheck] = await tx
        .select({ id: riders.id, actorId: riders.actorId })
        .from(riders)
        .where(eq(riders.id, riderId))
        .limit(1);

      if (!riderCheck) {
        throw new NotFoundException('Rider not found');
      }
      if (user.role !== 'admin' && riderCheck.actorId !== user.id) {
        throw new ForbiddenException('You can only accept your own offers');
      }

      // Resolve orderId before locking so every mutation follows the order -> rider -> offer lock order.
      const [offerLookup] = await tx
        .select({ orderId: dispatchOffers.orderId, riderId: dispatchOffers.riderId })
        .from(dispatchOffers)
        .where(eq(dispatchOffers.id, offerId))
        .limit(1);

      if (!offerLookup || offerLookup.riderId !== riderId) {
        throw new NotFoundException('Offer not found for this rider');
      }

      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, offerLookup.orderId))
        .for('update')
        .limit(1);

      const [rider] = await tx
        .select()
        .from(riders)
        .where(eq(riders.id, riderId))
        .for('update')
        .limit(1);

      const [offer] = await tx
        .select()
        .from(dispatchOffers)
        .where(eq(dispatchOffers.id, offerId))
        .for('update')
        .limit(1);

      if (!order || !rider || !offer) {
        throw new NotFoundException('Offer not found');
      }

      if (offer.status === 'EXPIRED') {
        return { kind: 'expired' as const };
      }
      if (offer.status !== 'PENDING') {
        throw new AppException(
          'OFFER_NOT_PENDING',
          `Offer is already ${offer.status}`,
          HttpStatus.CONFLICT,
        );
      }

      // Check real wall-clock time after acquiring locks so late accepts fail even if the sweeper lagged.
      const now = new Date();
      if (now.getTime() >= offer.expiresAt.getTime()) {
        await tx
          .update(dispatchOffers)
          .set({ status: 'EXPIRED', respondedAt: now })
          .where(eq(dispatchOffers.id, offer.id));

        await tx
          .update(riders)
          .set({ reservedSlots: sql`GREATEST(${riders.reservedSlots} - 1, 0)` })
          .where(eq(riders.id, rider.id));

        if (order.status === 'READY' && !order.assignedRiderId) {
          await tx
            .insert(dispatchJobs)
            .values({ orderId: order.id, status: 'PENDING', availableAt: now })
            .onConflictDoNothing();
        }
        return { kind: 'expired' as const };
      }

      if (order.status !== 'READY' || order.assignedRiderId) {
        await tx
          .update(dispatchOffers)
          .set({ status: 'CANCELLED', respondedAt: now })
          .where(eq(dispatchOffers.id, offer.id));

        await tx
          .update(riders)
          .set({ reservedSlots: sql`GREATEST(${riders.reservedSlots} - 1, 0)` })
          .where(eq(riders.id, rider.id));

        return { kind: 'order_unavailable' as const };
      }

      // Convert one reserved slot into an active slot atomically.
      await tx
        .update(dispatchOffers)
        .set({ status: 'ACCEPTED', respondedAt: now })
        .where(eq(dispatchOffers.id, offer.id));

      await tx
        .update(riders)
        .set({
          reservedSlots: sql`${riders.reservedSlots} - 1`,
          activeSlots: sql`${riders.activeSlots} + 1`,
        })
        .where(eq(riders.id, rider.id));

      await tx.insert(orderAssignments).values({
        orderId: order.id,
        riderId: rider.id,
        offerId: offer.id,
        status: 'ACTIVE',
        assignedAt: now,
      });

      await tx
        .update(orders)
        .set({
          assignedRiderId: rider.id,
          version: order.version + 1,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      await tx
        .update(dispatchJobs)
        .set({ status: 'DONE', updatedAt: now })
        .where(
          and(
            eq(dispatchJobs.orderId, order.id),
            sql`${dispatchJobs.status} IN ('PENDING', 'PROCESSING')`,
          ),
        );

      return {
        kind: 'accepted' as const,
        offer_id: offer.id,
        order_id: order.id,
        rider_id: rider.id,
      };
    });

    // Throw after commit so expiry cleanup and retry job remain persisted.
    if (result.kind === 'expired') {
      throw new AppException(
        'OFFER_EXPIRED',
        'Offer expired before acceptance',
        HttpStatus.GONE,
      );
    }
    if (result.kind === 'order_unavailable') {
      throw new AppException(
        'ORDER_UNAVAILABLE',
        'Order is no longer available for assignment',
        HttpStatus.CONFLICT,
      );
    }

    await this.tracking.publishAssignment(result.order_id, result.rider_id);

    return {
      offer_id: result.offer_id,
      order_id: result.order_id,
      rider_id: result.rider_id,
      status: 'ACCEPTED',
    };
  }

  async processPendingJobs(workerId: string, batchSize = 10): Promise<number> {
    const claimed = await this.claimDueJobs(workerId, batchSize);
    for (const job of claimed) {
      try {
        await this.processSingleJob(job);
      } catch (err) {
        this.logger.warn(
          `Dispatch job ${job.id} failed for order ${job.order_id}: ${err instanceof Error ? err.message : String(err)}`,
        );
        await this.rescheduleJob(
          job.id,
          job.attempt,
          job.max_attempts,
          2000,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return claimed.length;
  }

  async expireOverdueOffers(batchSize = 50): Promise<number> {
    const overdue = await this.db
      .select({ id: dispatchOffers.id, orderId: dispatchOffers.orderId, riderId: dispatchOffers.riderId })
      .from(dispatchOffers)
      .where(
        and(
          eq(dispatchOffers.status, 'PENDING'),
          lte(dispatchOffers.expiresAt, new Date()),
        ),
      )
      .limit(batchSize);

    let expiredCount = 0;
    for (const candidate of overdue) {
      const didExpire = await this.db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, candidate.orderId))
          .for('update')
          .limit(1);

        const [rider] = await tx
          .select({ id: riders.id })
          .from(riders)
          .where(eq(riders.id, candidate.riderId))
          .for('update')
          .limit(1);

        const [offer] = await tx
          .select()
          .from(dispatchOffers)
          .where(eq(dispatchOffers.id, candidate.id))
          .for('update')
          .limit(1);

        if (!offer || offer.status !== 'PENDING') return false;
        const now = new Date();
        if (offer.expiresAt.getTime() > now.getTime()) return false;

        await tx
          .update(dispatchOffers)
          .set({ status: 'EXPIRED', respondedAt: now })
          .where(eq(dispatchOffers.id, offer.id));

        if (rider) {
          await tx
            .update(riders)
            .set({ reservedSlots: sql`GREATEST(${riders.reservedSlots} - 1, 0)` })
            .where(eq(riders.id, rider.id));
        }

        if (order && order.status === 'READY' && !order.assignedRiderId) {
          await tx
            .insert(dispatchJobs)
            .values({ orderId: order.id, status: 'PENDING', availableAt: now })
            .onConflictDoNothing();
        }
        return true;
      });
      if (didExpire) expiredCount++;
    }
    return expiredCount;
  }

  async reclaimStaleJobs(staleSeconds = 30): Promise<number> {
    const cutoff = new Date(Date.now() - staleSeconds * 1000);
    const rows = await this.db
      .update(dispatchJobs)
      .set({
        status: 'PENDING',
        lockedAt: null,
        lockedBy: null,
        availableAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(dispatchJobs.status, 'PROCESSING'),
          lte(dispatchJobs.lockedAt, cutoff),
        ),
      )
      .returning({ id: dispatchJobs.id });

    return rows.length;
  }

  private async claimDueJobs(
    workerId: string,
    batchSize: number,
  ): Promise<ClaimedJob[]> {
    const result = await this.db.execute(sql`
      UPDATE dispatch_jobs
      SET status = 'PROCESSING',
          locked_at = now(),
          locked_by = ${workerId},
          attempt = attempt + 1,
          updated_at = now()
      WHERE id IN (
        SELECT id
        FROM dispatch_jobs
        WHERE status = 'PENDING'
          AND available_at <= now()
        ORDER BY available_at ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, order_id, attempt, max_attempts
    `);
    const rows = Array.isArray(result) ? (result[0]?.rows ?? []) : result.rows;
    return rows as unknown as ClaimedJob[];
  }

  private async processSingleJob(job: ClaimedJob): Promise<void> {
    const [orderRow] = await this.db
      .select({
        id: orders.id,
        status: orders.status,
        assignedRiderId: orders.assignedRiderId,
        restaurantLat: restaurants.lat,
        restaurantLng: restaurants.lng,
        deliveryLat: orders.deliveryLat,
        deliveryLng: orders.deliveryLng,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.id, job.order_id))
      .limit(1);

    if (!orderRow || orderRow.status !== 'READY' || orderRow.assignedRiderId) {
      await this.markJobDone(job.id);
      return;
    }

    const previousOffers = await this.db
      .select({ riderId: dispatchOffers.riderId, status: dispatchOffers.status })
      .from(dispatchOffers)
      .where(eq(dispatchOffers.orderId, job.order_id));

    if (previousOffers.some((o) => o.status === 'PENDING' || o.status === 'ACCEPTED')) {
      await this.markJobDone(job.id);
      return;
    }

    const excludedRiderIds = new Set(previousOffers.map((o) => o.riderId));
    const offerTtlSeconds = this.config.get('DISPATCH_OFFER_TTL_SECONDS', {
      infer: true,
    });
    const surgeMetrics = await this.surge.getSurgeNear(
      orderRow.restaurantLat,
      orderRow.restaurantLng,
    );

    // Query Redis outside any DB transaction so locks are never held across network I/O.
    const candidates = await this.riderLocations.findNearbyOnlineRiders(
      orderRow.restaurantLat,
      orderRow.restaurantLng,
      surgeMetrics.effective_radius_meters,
      50,
    );

    const eligible = candidates.filter((c) => !excludedRiderIds.has(c.riderId));
    const orderedCandidates = eligible.length > 0 ? eligible : candidates;

    for (const candidate of orderedCandidates) {
      const outcome = await this.tryOfferToRider(
        job.id,
        job.order_id,
        candidate.riderId,
        candidate.distanceMeters,
        offerTtlSeconds,
        {
          restaurant: {
            lat: orderRow.restaurantLat,
            lng: orderRow.restaurantLng,
          },
          delivery: { lat: orderRow.deliveryLat, lng: orderRow.deliveryLng },
        },
      );
      if (outcome === 'offered' || outcome === 'done') {
        return;
      }
    }

    // Keep the job queued while waiting for riders to finish deliveries or come online.
    await this.rescheduleJob(
      job.id,
      job.attempt,
      job.max_attempts,
      1000,
      'No available rider with free capacity in radius',
    );
  }

  private async tryOfferToRider(
    jobId: string,
    orderId: string,
    riderId: string,
    distanceMeters: number,
    offerTtlSeconds: number,
    candidateRoute: {
      restaurant: { lat: number; lng: number };
      delivery: { lat: number; lng: number };
    },
  ): Promise<'offered' | 'skip_rider' | 'done'> {
    try {
      return await this.db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .for('update')
          .limit(1);

        if (!order || order.status !== 'READY' || order.assignedRiderId) {
          await tx
            .update(dispatchJobs)
            .set({ status: 'DONE', updatedAt: new Date() })
            .where(eq(dispatchJobs.id, jobId));
          return 'done' as const;
        }

        const [existingPending] = await tx
          .select({ id: dispatchOffers.id })
          .from(dispatchOffers)
          .where(
            and(
              eq(dispatchOffers.orderId, orderId),
              eq(dispatchOffers.status, 'PENDING'),
            ),
          )
          .limit(1);

        if (existingPending) {
          await tx
            .update(dispatchJobs)
            .set({ status: 'DONE', updatedAt: new Date() })
            .where(eq(dispatchJobs.id, jobId));
          return 'done' as const;
        }

        const [rider] = await tx
          .select()
          .from(riders)
          .where(eq(riders.id, riderId))
          .for('update')
          .limit(1);

        if (!rider || rider.reservedSlots + rider.activeSlots >= rider.capacity) {
          return 'skip_rider' as const;
        }

        // B1 batching: a busy rider may take a 2nd order only if it shares a nearby route.
        if (rider.activeSlots > 0) {
          const activeRoutes = await tx
            .select({
              restaurantLat: restaurants.lat,
              restaurantLng: restaurants.lng,
              deliveryLat: orders.deliveryLat,
              deliveryLng: orders.deliveryLng,
            })
            .from(orderAssignments)
            .innerJoin(orders, eq(orderAssignments.orderId, orders.id))
            .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
            .where(
              and(
                eq(orderAssignments.riderId, rider.id),
                eq(orderAssignments.status, 'ACTIVE'),
              ),
            );

          const compatible = activeRoutes.every((r) =>
            isBatchCompatible(candidateRoute, {
              restaurant: { lat: r.restaurantLat, lng: r.restaurantLng },
              delivery: { lat: r.deliveryLat, lng: r.deliveryLng },
            }),
          );
          if (!compatible) {
            return 'skip_rider' as const;
          }
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + offerTtlSeconds * 1000);

        await tx
          .update(riders)
          .set({ reservedSlots: sql`${riders.reservedSlots} + 1` })
          .where(eq(riders.id, rider.id));

        await tx.insert(dispatchOffers).values({
          orderId,
          riderId: rider.id,
          status: 'PENDING',
          distanceMeters,
          offeredAt: now,
          expiresAt,
        });

        await tx
          .update(dispatchJobs)
          .set({ status: 'DONE', updatedAt: now })
          .where(eq(dispatchJobs.id, jobId));

        return 'offered' as const;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        await this.markJobDone(jobId);
        return 'done';
      }
      if (isCheckViolation(error)) {
        return 'skip_rider';
      }
      throw error;
    }
  }

  private async markJobDone(jobId: string): Promise<void> {
    await this.db
      .update(dispatchJobs)
      .set({ status: 'DONE', updatedAt: new Date() })
      .where(eq(dispatchJobs.id, jobId));
  }

  private async rescheduleJob(
    jobId: string,
    attempt: number,
    maxAttempts: number,
    delayMs: number,
    lastError: string,
  ): Promise<void> {
    if (attempt >= maxAttempts) {
      await this.db
        .update(dispatchJobs)
        .set({ status: 'FAILED', lastError, updatedAt: new Date() })
        .where(eq(dispatchJobs.id, jobId));
      return;
    }
    await this.db
      .update(dispatchJobs)
      .set({
        status: 'PENDING',
        availableAt: new Date(Date.now() + delayMs),
        lockedAt: null,
        lockedBy: null,
        lastError,
        updatedAt: new Date(),
      })
      .where(eq(dispatchJobs.id, jobId));
  }
}
