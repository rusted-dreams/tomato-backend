import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { PublicActor } from '../actors/actors.repository.js';
import { menuItems, restaurants, riders } from '../actors/actors.schema.js';
import { AppException } from '../common/app-error.js';
import type { EnvConfig } from '../config/env.schema.js';
import { isUniqueViolation, type Database } from '../db/database.js';
import {
  dispatchJobs,
  dispatchOffers,
  orderAssignments,
} from '../dispatch/dispatch.schema.js';
import { recordCancellationRefund } from '../payments/cancellation-refund.js';
import { TrackingService } from '../tracking/tracking.service.js';
import { OrderPolicy } from './order.policy.js';
import { assertLegalTransition, isTerminalOrderStatus } from './order-transitions.js';
import {
  orderItems,
  orders,
  orderStatusHistory,
  type Order,
} from './orders.schema.js';
import {
  hashCreateOrderRequest,
  normalizeOrderItems,
  type CreateOrderInput,
  type OrderResponse,
  type UpdateOrderStatusInput,
} from './orders.schemas.js';

@Injectable()
export class OrdersService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly authorization: AuthorizationService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly tracking: TrackingService,
  ) {}

  async createOrder(
    customer: PublicActor,
    idempotencyKey: string,
    input: CreateOrderInput,
  ): Promise<{ order: OrderResponse; replayed: boolean }> {
    const requestHash = hashCreateOrderRequest(input);
    const normalizedItems = normalizeOrderItems(input.items);
    const currency = this.config.get('CURRENCY_CODE', { infer: true });

    try {
      const created = await this.db.transaction(async (tx) => {
        const [restaurant] = await tx
          .select({ id: restaurants.id })
          .from(restaurants)
          .where(eq(restaurants.id, input.restaurant_id))
          .limit(1);

        if (!restaurant) {
          throw new NotFoundException('Restaurant not found');
        }

        const requestedIds = normalizedItems.map((i) => i.menu_item_id);
        const menuRows = await tx
          .select({
            id: menuItems.id,
            name: menuItems.name,
            priceMinor: menuItems.priceMinor,
          })
          .from(menuItems)
          .where(
            and(
              eq(menuItems.restaurantId, input.restaurant_id),
              eq(menuItems.available, true),
              inArray(menuItems.id, requestedIds),
            ),
          );

        const menuById = new Map(menuRows.map((row) => [row.id, row]));
        const pricedItems = normalizedItems.map((item) => {
          const menuItem = menuById.get(item.menu_item_id);
          if (!menuItem) {
            throw new AppException(
              'INVALID_MENU_ITEM',
              `Menu item ${item.menu_item_id} is unavailable for this restaurant`,
              HttpStatus.BAD_REQUEST,
            );
          }
          return {
            menuItemId: menuItem.id,
            nameSnapshot: menuItem.name,
            unitPriceMinor: menuItem.priceMinor,
            quantity: item.quantity,
            lineTotalMinor: menuItem.priceMinor * item.quantity,
          };
        });

        const totalMinor = pricedItems.reduce(
          (sum, item) => sum + item.lineTotalMinor,
          0,
        );

        const [order] = await tx
          .insert(orders)
          .values({
            customerId: customer.id,
            restaurantId: input.restaurant_id,
            status: 'PLACED',
            paymentStatus: 'PENDING',
            totalMinor,
            currency,
            deliveryLat: input.delivery.lat,
            deliveryLng: input.delivery.lng,
            deliveryAddress: input.delivery.address ?? null,
            idempotencyKey,
            requestHash,
          })
          .returning();

        const insertedItems = await tx
          .insert(orderItems)
          .values(
            pricedItems.map((item) => ({
              orderId: order.id,
              ...item,
            })),
          )
          .returning();

        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: null,
          toStatus: 'PLACED',
          actorId: customer.id,
          actorRole: customer.role,
        });

        return { order, items: insertedItems };
      });

      return {
        order: this.toResponse(created.order, created.items),
        replayed: false,
      };
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }

      // Catching 23505 avoids a SELECT-then-INSERT race on concurrent retries.
      const existing = await this.findByCustomerAndKey(
        customer.id,
        idempotencyKey,
      );
      if (!existing) {
        throw error;
      }
      if (existing.order.requestHash !== requestHash) {
        throw new AppException(
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used with a different request payload',
          HttpStatus.CONFLICT,
        );
      }

      return {
        order: this.toResponse(existing.order, existing.items),
        replayed: true,
      };
    }
  }

  async getOrderById(
    user: PublicActor,
    orderId: string,
  ): Promise<OrderResponse> {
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

    await this.authorization.authorize(OrderPolicy, 'view', user, {
      customerId: row.order.customerId,
      restaurantOwnerActorId: row.restaurantOwnerActorId,
      assignedRiderActorId: row.assignedRiderActorId,
    });

    const items = await this.db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));

    return this.toResponse(row.order, items);
  }

  async transitionStatus(
    user: PublicActor,
    orderId: string,
    input: UpdateOrderStatusInput,
  ): Promise<OrderResponse> {
    const updated = await this.db.transaction(async (tx) => {
      // Lock the orders row alone (Postgres forbids FOR UPDATE on outer-joined nullable rows).
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update')
        .limit(1);

      if (!order) {
        throw new NotFoundException('Order not found');
      }

      const [restaurant] = await tx
        .select({ ownerActorId: restaurants.ownerActorId })
        .from(restaurants)
        .where(eq(restaurants.id, order.restaurantId))
        .limit(1);

      let assignedRiderActorId: string | null = null;
      if (order.assignedRiderId) {
        const [rider] = await tx
          .select({ actorId: riders.actorId })
          .from(riders)
          .where(eq(riders.id, order.assignedRiderId))
          .limit(1);
        assignedRiderActorId = rider?.actorId ?? null;
      }

      const access = {
        customerId: order.customerId,
        restaurantOwnerActorId: restaurant.ownerActorId,
        assignedRiderActorId,
      };
      // Transition errors contain the current status. Check visibility first.
      await this.authorization.authorize(OrderPolicy, 'view', user, access);
      assertLegalTransition({
        ...access,
        from: order.status,
        to: input.status,
        paymentStatus: order.paymentStatus,
        actor: user,
      });

      const now = new Date();
      const nextPaymentStatus =
        input.status === 'CANCELLED' && order.paymentStatus === 'SUCCEEDED'
          ? 'REFUND_REQUIRED'
          : order.paymentStatus;

      const [nextOrder] = await tx
        .update(orders)
        .set({
          status: input.status,
          paymentStatus: nextPaymentStatus,
          ...(isTerminalOrderStatus(input.status)
            ? { etaSeconds: null, etaUpdatedAt: null }
            : {}),
          version: order.version + 1,
          updatedAt: now,
          acceptedAt: input.status === 'ACCEPTED' ? now : order.acceptedAt,
          readyAt: input.status === 'READY' ? now : order.readyAt,
          pickedUpAt: input.status === 'PICKED_UP' ? now : order.pickedUpAt,
          deliveredAt: input.status === 'DELIVERED' ? now : order.deliveredAt,
          cancelledAt: input.status === 'CANCELLED' ? now : order.cancelledAt,
          cancelledBy: input.status === 'CANCELLED' ? user.id : order.cancelledBy,
          cancelReason:
            input.status === 'CANCELLED'
              ? (input.reason ?? order.cancelReason)
              : order.cancelReason,
        })
        .where(eq(orders.id, orderId))
        .returning();

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: input.status,
        actorId: user.id,
        actorRole: user.role,
        reason: input.reason ?? null,
      });

      if (input.status === 'READY') {
        // Persist dispatch intent atomically with READY so no order is ever stranded.
        await tx
          .insert(dispatchJobs)
          .values({ orderId: order.id, status: 'PENDING', availableAt: now })
          .onConflictDoNothing();
      }

      if (input.status === 'DELIVERED') {
        const [completed] = await tx
          .update(orderAssignments)
          .set({ status: 'COMPLETED', completedAt: now })
          .where(
            and(
              eq(orderAssignments.orderId, order.id),
              eq(orderAssignments.status, 'ACTIVE'),
            ),
          )
          .returning({ riderId: orderAssignments.riderId });

        if (completed) {
          await tx
            .update(riders)
            .set({ activeSlots: sql`GREATEST(${riders.activeSlots} - 1, 0)` })
            .where(eq(riders.id, completed.riderId));
        }
      }

      if (input.status === 'CANCELLED') {
        await tx
          .update(dispatchJobs)
          .set({ status: 'DONE', updatedAt: now })
          .where(
            and(
              eq(dispatchJobs.orderId, order.id),
              sql`${dispatchJobs.status} IN ('PENDING', 'PROCESSING')`,
            ),
          );

        const [cancelledOffer] = await tx
          .update(dispatchOffers)
          .set({ status: 'CANCELLED', respondedAt: now })
          .where(
            and(
              eq(dispatchOffers.orderId, order.id),
              eq(dispatchOffers.status, 'PENDING'),
            ),
          )
          .returning({ riderId: dispatchOffers.riderId });

        if (cancelledOffer) {
          await tx
            .update(riders)
            .set({
              reservedSlots: sql`GREATEST(${riders.reservedSlots} - 1, 0)`,
            })
            .where(eq(riders.id, cancelledOffer.riderId));
        }

        const [cancelledAssignment] = await tx
          .update(orderAssignments)
          .set({ status: 'CANCELLED', cancelledAt: now })
          .where(
            and(
              eq(orderAssignments.orderId, order.id),
              eq(orderAssignments.status, 'ACTIVE'),
            ),
          )
          .returning({ riderId: orderAssignments.riderId });

        if (cancelledAssignment) {
          await tx
            .update(riders)
            .set({ activeSlots: sql`GREATEST(${riders.activeSlots} - 1, 0)` })
            .where(eq(riders.id, cancelledAssignment.riderId));
        }
      }

      if (input.status === 'CANCELLED' && order.paymentStatus === 'SUCCEEDED') {
        await recordCancellationRefund(
          tx,
          order,
          input.reason ?? 'Order cancelled after payment',
        );
      }

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId));

      return { order: nextOrder, items };
    });

    await this.tracking.publishStatusChange(
      updated.order.id,
      updated.order.status,
      updated.order.assignedRiderId,
    );
    return this.toResponse(updated.order, updated.items);
  }

  private async findByCustomerAndKey(
    customerId: string,
    idempotencyKey: string,
  ) {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.customerId, customerId),
          eq(orders.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);

    if (!order) {
      return null;
    }

    const items = await this.db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    return { order, items };
  }

  private toResponse(
    order: Order,
    items: Array<typeof orderItems.$inferSelect>,
  ): OrderResponse {
    // Older finished orders may still have an ETA persisted.
    const finished = isTerminalOrderStatus(order.status);
    return {
      id: order.id,
      customer_id: order.customerId,
      restaurant_id: order.restaurantId,
      status: order.status,
      payment_status: order.paymentStatus,
      total: order.totalMinor,
      currency: order.currency,
      delivery: {
        lat: order.deliveryLat,
        lng: order.deliveryLng,
        address: order.deliveryAddress,
      },
      assigned_rider_id: order.assignedRiderId,
      eta_seconds: finished ? null : order.etaSeconds,
      eta_updated_at: finished ? null : order.etaUpdatedAt?.toISOString() ?? null,
      items: items.map((item) => ({
        menu_item_id: item.menuItemId,
        name: item.nameSnapshot,
        unit_price: item.unitPriceMinor,
        quantity: item.quantity,
        line_total: item.lineTotalMinor,
      })),
      placed_at: order.placedAt.toISOString(),
      accepted_at: order.acceptedAt?.toISOString() ?? null,
      ready_at: order.readyAt?.toISOString() ?? null,
      picked_up_at: order.pickedUpAt?.toISOString() ?? null,
      delivered_at: order.deliveredAt?.toISOString() ?? null,
      cancelled_at: order.cancelledAt?.toISOString() ?? null,
      cancel_reason: order.cancelReason,
    };
  }
}
