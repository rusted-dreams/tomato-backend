import {
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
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

      // A pending offer may have been issued by an older worker. Recheck
      // against active assignments under the rider lock before accepting it.
      const available = order.status === 'READY' && !order.assignedRiderId;
      const incompatible =
        available &&
        rider.activeSlots > 0 &&
        offer.expiresAt.getTime() > Date.now() &&
        !(await this.canBatch(tx, rider.id, order.id, false));

      // Check wall-clock time after all locks and route reads.
      const now = new Date();
      const expired = now >= offer.expiresAt;
      if (expired || !available || incompatible) {
        await tx
          .update(dispatchOffers)
          .set({ status: expired ? 'EXPIRED' : 'CANCELLED', respondedAt: now })
          .where(eq(dispatchOffers.id, offer.id));

        await tx
          .update(riders)
          .set({ reservedSlots: sql`GREATEST(${riders.reservedSlots} - 1, 0)` })
          .where(eq(riders.id, rider.id));

        if (available) {
          await tx
            .insert(dispatchJobs)
            .values({ orderId: order.id, status: 'PENDING', availableAt: now })
            .onConflictDoNothing();
        }
        if (expired) return { kind: 'expired' as const };
        if (incompatible) return { kind: 'incompatible' as const };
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
    if (result.kind === 'incompatible') {
      throw new AppException(
        'INCOMPATIBLE_ROUTE',
        'Offer conflicts with your current route',
        HttpStatus.CONFLICT,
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

  // Caller holds the rider lock. Reservations must fit every route that
  // could still be accepted. At acceptance only committed routes take priority.
  private async canBatch(
    tx: Pick<Database, 'select'>,
    riderId: string,
    orderId: string,
    includePending: boolean,
  ): Promise<boolean> {
    const routeIds = tx
      .select({ orderId: orders.id })
      .from(orders)
      .where(eq(orders.id, orderId))
      .unionAll(
        tx
          .select({ orderId: orderAssignments.orderId })
          .from(orderAssignments)
          .where(
            and(
              eq(orderAssignments.riderId, riderId),
              eq(orderAssignments.status, 'ACTIVE'),
            ),
          ),
      );

    if (includePending) {
      routeIds.unionAll(
        tx
          .select({ orderId: dispatchOffers.orderId })
          .from(dispatchOffers)
          .where(
            and(
              eq(dispatchOffers.riderId, riderId),
              eq(dispatchOffers.status, 'PENDING'),
              gt(dispatchOffers.expiresAt, new Date()),
            ),
          ),
      );
    }

    const routes = await tx
      .select({
        id: orders.id,
        restaurant: { lat: restaurants.lat, lng: restaurants.lng },
        delivery: { lat: orders.deliveryLat, lng: orders.deliveryLng },
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(inArray(orders.id, routeIds));

    const candidate = routes.find((route) => route.id === orderId);
    return !!candidate && routes.every(
      (route) => route.id === orderId || isBatchCompatible(candidate, route),
    );
  }

  private async tryOfferToRider(
    jobId: string,
    orderId: string,
    riderId: string,
    distanceMeters: number,
    offerTtlSeconds: number,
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

        // The rider row serializes reservations, even across different orders.
        if (
          rider.activeSlots + rider.reservedSlots > 0 &&
          !(await this.canBatch(tx, rider.id, orderId, true))
        ) {
          return 'skip_rider' as const;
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
