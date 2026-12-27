import { ForbiddenException, HttpStatus } from '@nestjs/common';
import type { PublicActor } from '../actors/actors.repository.js';
import { AppException } from '../common/app-error.js';
import type { OrderStatus, PaymentStatus } from './orders.schema.js';

export const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export function isTerminalOrderStatus(status: unknown): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}

export interface TransitionContext {
  from: OrderStatus;
  to: OrderStatus;
  paymentStatus: PaymentStatus;
  actor: PublicActor;
  customerId: string;
  restaurantOwnerActorId: string;
  assignedRiderActorId: string | null;
}

export function assertLegalTransition(ctx: TransitionContext): void {
  const allowedNext = ALLOWED_TRANSITIONS[ctx.from];
  if (!allowedNext.includes(ctx.to)) {
    throw new AppException(
      'INVALID_TRANSITION',
      `Cannot transition order from ${ctx.from} to ${ctx.to}`,
      HttpStatus.CONFLICT,
    );
  }

  assertActorCanTransition(ctx);

  // Orders may only be accepted after a verified payment webhook succeeded.
  if (ctx.to === 'ACCEPTED' && ctx.paymentStatus !== 'SUCCEEDED') {
    throw new AppException(
      'PAYMENT_REQUIRED',
      'Order cannot be accepted before payment succeeds',
      HttpStatus.CONFLICT,
    );
  }
}

function assertActorCanTransition(ctx: TransitionContext): void {
  if (ctx.actor.role === 'admin') {
    return;
  }

  const isCustomer = ctx.actor.id === ctx.customerId;
  const isRestaurant = ctx.actor.id === ctx.restaurantOwnerActorId;
  const isAssignedRider =
    ctx.assignedRiderActorId !== null &&
    ctx.actor.id === ctx.assignedRiderActorId;

  if (ctx.to === 'ACCEPTED' || ctx.to === 'READY') {
    if (!isRestaurant) {
      throw new ForbiddenException(
        'Only the owning restaurant or admin can mark this order accepted or ready',
      );
    }
    return;
  }

  if (ctx.to === 'PICKED_UP' || ctx.to === 'DELIVERED') {
    if (!isAssignedRider) {
      throw new ForbiddenException(
        'Only the assigned rider or admin can mark this order picked up or delivered',
      );
    }
    return;
  }

  // Cancellation rules: customer may cancel only while PLACED; restaurant before pickup.
  if (ctx.to === 'CANCELLED') {
    if (ctx.from === 'PLACED' && (isCustomer || isRestaurant)) {
      return;
    }
    if (
      (ctx.from === 'ACCEPTED' || ctx.from === 'READY') &&
      isRestaurant
    ) {
      return;
    }
    throw new ForbiddenException('You cannot cancel this order in its current state');
  }
}
