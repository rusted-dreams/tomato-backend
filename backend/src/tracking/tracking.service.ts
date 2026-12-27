import {
  ForbiddenException,
  Injectable,
  Logger,
  type MessageEvent,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import { Observable, finalize } from 'rxjs';
import type { PublicActor } from '../actors/actors.repository.js';
import { restaurants, riders } from '../actors/actors.schema.js';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import { orderAssignments } from '../dispatch/dispatch.schema.js';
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
      data: { order_id: orderId, status, at: new Date().toISOString() },
    });
  }

  async publishAssignment(orderId: string, riderId: string): Promise<void> {
    const eta = await this.computeAndPersistOrderEta(orderId, riderId);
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

        await this.db
          .update(orders)
          .set({ etaSeconds, etaUpdatedAt: new Date() })
          .where(eq(orders.id, row.orderId));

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
    const channel = orderChannel(orderId);
    const sub = this.redis.createSubscriber();

    return new Observable<MessageEvent>((subscriber) => {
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
        if (sub.status !== 'end' && sub.status !== 'wait') {
          void sub.unsubscribe(channel).finally(() => sub.disconnect());
        } else {
          sub.disconnect();
        }
      };
    }).pipe(
      finalize(() => {
        if (sub.status !== 'end') {
          sub.disconnect();
        }
      }),
    );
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

    let riderLocation: { lat: number; lng: number } | null = null;
    let locationStale = true;
    let etaSeconds = row.order.etaSeconds;

    if (row.order.assignedRiderId) {
      const presence = await this.readRiderPresence(row.order.assignedRiderId);
      riderLocation =
        presence.lat !== null && presence.lng !== null
          ? { lat: presence.lat, lng: presence.lng }
          : null;
      locationStale = !presence.online;

      if (presence.online && riderLocation) {
        etaSeconds = estimateEtaSeconds({
          orderStatus: row.order.status,
          riderLocation,
          restaurantLocation: {
            lat: row.restaurantLat,
            lng: row.restaurantLng,
          },
          deliveryLocation: {
            lat: row.order.deliveryLat,
            lng: row.order.deliveryLng,
          },
          roadFactor: this.config.get('ETA_ROAD_FACTOR', { infer: true }),
          avgSpeedMps: this.config.get('ETA_AVG_SPEED_MPS', { infer: true }),
        });
      } else {
        etaSeconds = null;
      }
    }

    return {
      order_id: row.order.id,
      status: row.order.status,
      assigned_rider_id: row.order.assignedRiderId,
      location: riderLocation,
      location_stale: locationStale,
      eta_seconds: etaSeconds,
      at: new Date().toISOString(),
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

    if (!row) return { etaSeconds: null, locationStale: true };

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

    await this.db
      .update(orders)
      .set({ etaSeconds, etaUpdatedAt: new Date() })
      .where(eq(orders.id, orderId));

    return { etaSeconds, locationStale: !presence.online };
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
