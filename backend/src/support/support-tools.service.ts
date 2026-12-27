import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { asc, desc, eq } from 'drizzle-orm';
import type { PublicActor } from '../actors/actors.repository.js';
import { restaurants, riders } from '../actors/actors.schema.js';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import {
  dispatchJobs,
  dispatchOffers,
  orderAssignments,
} from '../dispatch/dispatch.schema.js';
import { isTerminalOrderStatus } from '../orders/order-transitions.js';
import {
  orders,
  orderStatusHistory,
  type OrderStatus,
  type PaymentStatus,
} from '../orders/orders.schema.js';
import { RedisService } from '../redis/redis.service.js';
import {
  RIDER_GEO_KEY,
  RIDER_LAST_SEEN_KEY,
} from '../riders/rider-locations.service.js';

export type SupportToolName =
  | 'getOrderStatus'
  | 'getOrderTimeline'
  | 'getDispatchState'
  | 'getRiderPresence';

export interface OrderStatusToolResult {
  order_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  currency: string;
  assigned_rider_id: string | null;
  eta_seconds: number | null;
  placed_at: string;
  accepted_at: string | null;
  ready_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface DispatchStateToolResult {
  has_active_assignment: boolean;
  pending_offer_count: number;
  expired_offer_count: number;
  cancelled_offer_count: number;
  active_job_status: string | null;
  active_job_attempt: number | null;
  active_job_last_error: string | null;
}

export interface RiderPresenceToolResult {
  assigned: boolean;
  rider_id: string | null;
  online: boolean;
  location_stale: boolean;
  last_ping_age_seconds: number | null;
  eta_seconds: number | null;
}

@Injectable()
export class SupportToolsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly redis: RedisService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async assertCanAccessOrder(user: PublicActor, orderId: string): Promise<void> {
    const [row] = await this.db
      .select({
        customerId: orders.customerId,
        restaurantOwnerActorId: restaurants.ownerActorId,
        assignedRiderActorId: riders.actorId,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .leftJoin(riders, eq(orders.assignedRiderId, riders.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!row) {
      throw new NotFoundException('Order not found');
    }

    const allowed =
      user.role === 'admin' ||
      user.id === row.customerId ||
      user.id === row.restaurantOwnerActorId ||
      (row.assignedRiderActorId !== null &&
        user.id === row.assignedRiderActorId);

    if (!allowed) {
      throw new ForbiddenException('You do not have access to this order');
    }
  }

  async runTool(
    tool: SupportToolName,
    user: PublicActor,
    orderId: string,
  ): Promise<unknown> {
    // Enforce ownership at the tool boundary, never trusting LLM prompt instructions alone.
    await this.assertCanAccessOrder(user, orderId);

    switch (tool) {
      case 'getOrderStatus':
        return this.getOrderStatus(orderId);
      case 'getOrderTimeline':
        return this.getOrderTimeline(orderId);
      case 'getDispatchState':
        return this.getDispatchState(orderId);
      case 'getRiderPresence':
        return this.getRiderPresence(orderId);
    }
  }

  async getOrderStatus(orderId: string): Promise<OrderStatusToolResult> {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return {
      order_id: order.id,
      status: order.status,
      payment_status: order.paymentStatus,
      total: order.totalMinor,
      currency: order.currency,
      assigned_rider_id: order.assignedRiderId,
      eta_seconds: isTerminalOrderStatus(order.status) ? null : order.etaSeconds,
      placed_at: order.placedAt.toISOString(),
      accepted_at: order.acceptedAt?.toISOString() ?? null,
      ready_at: order.readyAt?.toISOString() ?? null,
      picked_up_at: order.pickedUpAt?.toISOString() ?? null,
      delivered_at: order.deliveredAt?.toISOString() ?? null,
      cancelled_at: order.cancelledAt?.toISOString() ?? null,
      cancel_reason: order.cancelReason,
    };
  }

  async getOrderTimeline(orderId: string) {
    const rows = await this.db
      .select({
        from_status: orderStatusHistory.fromStatus,
        to_status: orderStatusHistory.toStatus,
        actor_role: orderStatusHistory.actorRole,
        reason: orderStatusHistory.reason,
        at: orderStatusHistory.createdAt,
      })
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, orderId))
      .orderBy(asc(orderStatusHistory.createdAt));

    return rows.map((row) => ({
      ...row,
      at: row.at.toISOString(),
    }));
  }

  async getDispatchState(orderId: string): Promise<DispatchStateToolResult> {
    const [offers, assignments, jobs] = await Promise.all([
      this.db
        .select({ status: dispatchOffers.status })
        .from(dispatchOffers)
        .where(eq(dispatchOffers.orderId, orderId)),
      this.db
        .select({ status: orderAssignments.status })
        .from(orderAssignments)
        .where(eq(orderAssignments.orderId, orderId)),
      this.db
        .select({
          status: dispatchJobs.status,
          attempt: dispatchJobs.attempt,
          lastError: dispatchJobs.lastError,
        })
        .from(dispatchJobs)
        .where(eq(dispatchJobs.orderId, orderId))
        .orderBy(desc(dispatchJobs.updatedAt))
        .limit(1),
    ]);

    const latestJob = jobs[0];
    return {
      has_active_assignment: assignments.some((a) => a.status === 'ACTIVE'),
      pending_offer_count: offers.filter((o) => o.status === 'PENDING').length,
      expired_offer_count: offers.filter((o) => o.status === 'EXPIRED').length,
      cancelled_offer_count: offers.filter((o) => o.status === 'CANCELLED').length,
      active_job_status: latestJob?.status ?? null,
      active_job_attempt: latestJob?.attempt ?? null,
      active_job_last_error: latestJob?.lastError ?? null,
    };
  }

  async getRiderPresence(orderId: string): Promise<RiderPresenceToolResult> {
    const [order] = await this.db
      .select({
        assignedRiderId: orders.assignedRiderId,
        status: orders.status,
        etaSeconds: orders.etaSeconds,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order || !order.assignedRiderId || isTerminalOrderStatus(order.status)) {
      return {
        assigned: false,
        rider_id: null,
        online: false,
        location_stale: true,
        last_ping_age_seconds: null,
        eta_seconds: null,
      };
    }

    const client = await this.redis.ensureConnected();
    const [posRaw, scoreRaw] = await Promise.all([
      client.geopos(RIDER_GEO_KEY, order.assignedRiderId),
      client.zscore(RIDER_LAST_SEEN_KEY, order.assignedRiderId),
    ]);

    const hasPos = Boolean(posRaw?.[0]);
    const lastSeenMs = scoreRaw ? Number(scoreRaw) : null;
    const offlineSeconds = this.config.get('RIDER_OFFLINE_SECONDS', {
      infer: true,
    });
    const lastPingAgeSeconds =
      lastSeenMs !== null
        ? Math.max(0, Math.round((Date.now() - lastSeenMs) / 1000))
        : null;
    const online =
      hasPos &&
      lastSeenMs !== null &&
      Date.now() - lastSeenMs < offlineSeconds * 1000;

    return {
      assigned: true,
      rider_id: order.assignedRiderId,
      online,
      location_stale: !online,
      last_ping_age_seconds: lastPingAgeSeconds,
      eta_seconds: online ? order.etaSeconds : null,
    };
  }
}
