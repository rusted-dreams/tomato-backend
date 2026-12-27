import {
  ForbiddenException,
  Injectable,
  Logger,
  type MessageEvent,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, inArray } from 'drizzle-orm';
import { Observable, of } from 'rxjs';
import type { PublicActor } from '../actors/actors.repository.js';
import { restaurants, riders } from '../actors/actors.schema.js';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import { orderAssignments } from '../dispatch/dispatch.schema.js';
import { isTerminalOrderStatus } from '../orders/order-transitions.js';
import { orders } from '../orders/orders.schema.js';
import { RedisService } from '../redis/redis.service.js';
import {
  RIDER_GEO_KEY,
  RIDER_LAST_SEEN_KEY,
} from '../riders/rider-locations.service.js';
import { estimateRouteEtas, type LatLng, type RouteOrder } from './eta.js';

export interface TrackingEvent {
  type:
    'snapshot' | 'status' | 'assignment' | 'location' | 'eta' | 'rider_offline';
  data: Record<string, unknown>;
}

export function orderChannel(orderId: string): string {
  return `order:${orderId}:events`;
}

@Injectable()
export class TrackingService {
  private readonly logger = new Logger(TrackingService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly redis: RedisService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async publish(orderId: string, event: TrackingEvent): Promise<void> {
    try {
      const client = await this.redis.ensureConnected();
      await client.publish(orderChannel(orderId), JSON.stringify(event));
    } catch (err) {
      // Tracking publication should never roll back a committed DB state transition.
      this.logger.warn(
        `Failed to publish tracking event for ${orderId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async publishStatusChange(
    orderId: string,
    status: string,
    riderId?: string | null,
  ): Promise<void> {
    await this.publish(orderId, {
      type: 'status',
      data: {
        order_id: orderId,
        status,
        ...(isTerminalOrderStatus(status) ? { eta_seconds: null } : {}),
        at: new Date().toISOString(),
      },
    });
    if (riderId) await this.refreshRoute(riderId);
  }

  async publishAssignment(orderId: string, riderId: string): Promise<void> {
    await this.refreshRoute(riderId, orderId);
  }

  private async refreshRoute(riderId: string, assignedOrderId?: string) {
    try {
      const presence = await this.readRiderPresence(riderId);
      await this.publishRoute(
        riderId,
        presence.online ? presence.location : null,
        new Date().toISOString(),
        { assignedOrderId },
      );
    } catch (error) {
      // The assignment or status change already committed. The next GPS
      // ping recomputes every active ETA if tracking is temporarily down.
      this.logger.warn(
        `Could not refresh route for rider ${riderId}: ${String(error)}`,
      );
    }
  }

  async publishRiderLocation(
    riderId: string,
    lat: number,
    lng: number,
    receivedAtIso: string,
  ): Promise<void> {
    await this.publishRoute(riderId, { lat, lng }, receivedAtIso, {
      isPing: true,
    });
  }

  private async activeRoute(riderId: string): Promise<RouteOrder[]> {
    return this.db
      .select({
        orderId: orders.id,
        orderStatus: orders.status,
        restaurantId: restaurants.id,
        restaurantLocation: { lat: restaurants.lat, lng: restaurants.lng },
        deliveryLocation: { lat: orders.deliveryLat, lng: orders.deliveryLng },
      })
      .from(orderAssignments)
      .innerJoin(orders, eq(orderAssignments.orderId, orders.id))
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(
        and(
          eq(orderAssignments.riderId, riderId),
          eq(orderAssignments.status, 'ACTIVE'),
          inArray(orders.status, ['READY', 'PICKED_UP']),
        ),
      )
      .orderBy(orderAssignments.assignedAt, orderAssignments.orderId);
  }

  private routeEtas(route: RouteOrder[], location: LatLng | null) {
    return estimateRouteEtas(
      route,
      location,
      this.config.get('ETA_ROAD_FACTOR', { infer: true }),
      this.config.get('ETA_AVG_SPEED_MPS', { infer: true }),
    );
  }

  private async publishRoute(
    riderId: string,
    location: LatLng | null,
    at: string,
    { assignedOrderId, isPing }: { assignedOrderId?: string; isPing?: boolean },
  ) {
    const route = await this.activeRoute(riderId);
    const estimates = this.routeEtas(route, location);
    await Promise.all(
      route.map(async ({ orderId }) => {
        const etaSeconds = estimates.get(orderId) ?? null;
        if (!(await this.saveActiveEta(orderId, riderId, etaSeconds))) return;
        await this.publish(orderId, {
          type: isPing
            ? 'location'
            : orderId === assignedOrderId
              ? 'assignment'
              : 'eta',
          data: {
            order_id: orderId,
            rider_id: riderId,
            ...(isPing ? location : {}),
            eta_seconds: etaSeconds,
            location_stale: !location,
            at,
          },
        });
      }),
    );
  }

  async createOrderStream(
    user: PublicActor,
    orderId: string,
  ): Promise<Observable<MessageEvent>> {
    const snapshot = await this.buildAuthorizedSnapshot(user, orderId);
    if (isTerminalOrderStatus(snapshot.status)) {
      return of({ type: 'snapshot', data: snapshot });
    }
    const channel = orderChannel(orderId);

    return new Observable<MessageEvent>((subscriber) => {
      const sub = this.redis.createSubscriber();
      let closed = false;
      let heartbeat: NodeJS.Timeout | null = null;

      subscriber.next({
        type: 'snapshot',
        data: snapshot,
      });

      const onMessage = (_chan: string, payload: string) => {
        if (closed) return;
        try {
          const event = JSON.parse(payload) as TrackingEvent;
          subscriber.next({
            type: event.type,
            data: event.data,
          });
          if (
            event.type === 'status' &&
            isTerminalOrderStatus(event.data.status)
          ) {
            subscriber.complete();
          }
        } catch {
          // Ignore malformed pub/sub payloads.
        }
      };

      sub.on('message', onMessage);

      void (async () => {
        try {
          await sub.connect();
          if (closed) return;
          await sub.subscribe(channel);
          if (closed) return;
          heartbeat = setInterval(() => {
            if (!closed) {
              subscriber.next({
                type: 'heartbeat',
                data: { at: new Date().toISOString() },
              });
            }
          }, 15_000);
        } catch (err) {
          if (!closed) {
            this.logger.warn(
              `SSE subscribe failed for ${orderId}: ${err instanceof Error ? err.message : String(err)}`,
            );
            subscriber.error(err);
          }
        }
      })();

      return () => {
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        sub.off('message', onMessage);
        // This Redis connection belongs exclusively to this stream.
        sub.disconnect();
      };
    });
  }

  private async buildAuthorizedSnapshot(user: PublicActor, orderId: string) {
    const [row] = await this.db
      .select({
        order: orders,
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
      user.id === row.order.customerId ||
      user.id === row.restaurantOwnerActorId ||
      (row.assignedRiderActorId !== null &&
        user.id === row.assignedRiderActorId);

    if (!allowed) {
      throw new ForbiddenException(
        'You do not have access to track this order',
      );
    }

    const snapshot = {
      order_id: row.order.id,
      status: row.order.status,
      assigned_rider_id: row.order.assignedRiderId,
      location: null,
      location_stale: true,
      eta_seconds: null,
      at: new Date().toISOString(),
    };
    const riderId = row.order.assignedRiderId;
    if (!riderId || isTerminalOrderStatus(snapshot.status)) return snapshot;

    const presence = await this.readRiderPresence(riderId);
    // The assignment may have ended while Redis was returning the rider's
    // current position. Never expose that position to a previous customer.
    const route = await this.activeRoute(riderId);
    const current = route.find((order) => order.orderId === orderId);
    if (!current) {
      const [latest] = await this.db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      if (!latest) throw new NotFoundException('Order not found');
      return { ...snapshot, status: latest.status };
    }

    return {
      ...snapshot,
      status: current.orderStatus,
      location: presence.location,
      location_stale: !presence.online,
      eta_seconds: presence.online
        ? (this.routeEtas(route, presence.location).get(orderId) ?? null)
        : null,
    };
  }

  private async saveActiveEta(
    orderId: string,
    riderId: string,
    etaSeconds: number | null,
  ): Promise<boolean> {
    // An in-flight ping or assignment must not restore a finished order's ETA.
    const [saved] = await this.db
      .update(orders)
      .set({ etaSeconds, etaUpdatedAt: new Date() })
      .where(
        and(
          eq(orders.id, orderId),
          eq(orders.assignedRiderId, riderId),
          inArray(orders.status, ['READY', 'PICKED_UP']),
        ),
      )
      .returning({ id: orders.id });
    return Boolean(saved);
  }

  private async readRiderPresence(riderId: string) {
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
      location: point ? { lng: Number(point[0]), lat: Number(point[1]) } : null,
      online: lastSeenMs !== null && Date.now() - lastSeenMs < offlineMs,
    };
  }
}
