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
import { estimateEtaSeconds } from './eta.js';

export interface TrackingEvent {
  type: 'snapshot' | 'status' | 'assignment' | 'location' | 'eta' | 'rider_offline';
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

  async publishStatusChange(orderId: string, status: string): Promise<void> {
    await this.publish(orderId, {
      type: 'status',
      data: {
        order_id: orderId,
        status,
        ...(isTerminalOrderStatus(status) ? { eta_seconds: null } : {}),
        at: new Date().toISOString(),
      },
    });
  }

  async publishAssignment(orderId: string, riderId: string): Promise<void> {
    const eta = await this.computeAndPersistOrderEta(orderId, riderId);
    if (!eta) return;
    await this.publish(orderId, {
      type: 'assignment',
      data: {
        order_id: orderId,
        rider_id: riderId,
        eta_seconds: eta.etaSeconds,
        location_stale: eta.locationStale,
        at: new Date().toISOString(),
      },
    });
  }

  async publishRiderLocation(
    riderId: string,
    lat: number,
    lng: number,
    receivedAtIso: string,
  ): Promise<void> {
    const activeRows = await this.db
      .select({
        orderId: orderAssignments.orderId,
        orderStatus: orders.status,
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
          eq(orderAssignments.riderId, riderId),
          eq(orderAssignments.status, 'ACTIVE'),
        ),
      );

    const roadFactor = this.config.get('ETA_ROAD_FACTOR', { infer: true });
    const avgSpeedMps = this.config.get('ETA_AVG_SPEED_MPS', { infer: true });

    await Promise.all(
      activeRows.map(async (row) => {
        const etaSeconds = estimateEtaSeconds({
          orderStatus: row.orderStatus,
          riderLocation: { lat, lng },
          restaurantLocation: { lat: row.restaurantLat, lng: row.restaurantLng },
          deliveryLocation: { lat: row.deliveryLat, lng: row.deliveryLng },
          roadFactor,
          avgSpeedMps,
        });

        const saved = await this.saveActiveEta(row.orderId, riderId, etaSeconds);
        if (!saved) return;

        await this.publish(row.orderId, {
          type: 'location',
          data: {
            order_id: row.orderId,
            rider_id: riderId,
            lat,
            lng,
            eta_seconds: etaSeconds,
            location_stale: false,
            at: receivedAtIso,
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
          if (event.type === 'status' && isTerminalOrderStatus(event.data.status)) {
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
        restaurantLat: restaurants.lat,
        restaurantLng: restaurants.lng,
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
      throw new ForbiddenException('You do not have access to track this order');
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
    const [current] = await this.db
      .select({ status: orders.status, activeRiderId: orderAssignments.riderId })
      .from(orders)
      .leftJoin(
        orderAssignments,
        and(
          eq(orderAssignments.orderId, orders.id),
          eq(orderAssignments.status, 'ACTIVE'),
        ),
      )
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!current) throw new NotFoundException('Order not found');
    snapshot.status = current.status;
    if (isTerminalOrderStatus(current.status) || current.activeRiderId !== riderId) {
      return snapshot;
    }

    const location =
      presence.lat !== null && presence.lng !== null
        ? { lat: presence.lat, lng: presence.lng }
        : null;
    return {
      ...snapshot,
      location,
      location_stale: !presence.online,
      eta_seconds: presence.online
        ? estimateEtaSeconds({
            orderStatus: current.status,
            riderLocation: location,
            restaurantLocation: { lat: row.restaurantLat, lng: row.restaurantLng },
            deliveryLocation: {
              lat: row.order.deliveryLat,
              lng: row.order.deliveryLng,
            },
            roadFactor: this.config.get('ETA_ROAD_FACTOR', { infer: true }),
            avgSpeedMps: this.config.get('ETA_AVG_SPEED_MPS', { infer: true }),
          })
        : null,
    };
  }

  private async computeAndPersistOrderEta(orderId: string, riderId: string) {
    const [row] = await this.db
      .select({
        orderStatus: orders.status,
        restaurantLat: restaurants.lat,
        restaurantLng: restaurants.lng,
        deliveryLat: orders.deliveryLat,
        deliveryLng: orders.deliveryLng,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!row || isTerminalOrderStatus(row.orderStatus)) return null;

    const presence = await this.readRiderPresence(riderId);
    const etaSeconds =
      presence.online && presence.lat !== null && presence.lng !== null
        ? estimateEtaSeconds({
            orderStatus: row.orderStatus,
            riderLocation: { lat: presence.lat, lng: presence.lng },
            restaurantLocation: {
              lat: row.restaurantLat,
              lng: row.restaurantLng,
            },
            deliveryLocation: { lat: row.deliveryLat, lng: row.deliveryLng },
            roadFactor: this.config.get('ETA_ROAD_FACTOR', { infer: true }),
            avgSpeedMps: this.config.get('ETA_AVG_SPEED_MPS', { infer: true }),
          })
        : null;

    const saved = await this.saveActiveEta(orderId, riderId, etaSeconds);
    return saved ? { etaSeconds, locationStale: !presence.online } : null;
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
      lng: point ? Number(point[0]) : null,
      lat: point ? Number(point[1]) : null,
      online: lastSeenMs !== null && Date.now() - lastSeenMs < offlineMs,
    };
  }
}
