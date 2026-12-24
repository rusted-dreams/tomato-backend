import { ForbiddenException } from '@nestjs/common';
import type { PublicActor } from '../actors/actors.repository.js';
import { AppException } from '../common/app-error.js';
import { assertLegalTransition } from './order-transitions.js';

const customer: PublicActor = { id: 'cust-1', role: 'customer', name: 'C', email: null };
const otherCustomer: PublicActor = { id: 'cust-2', role: 'customer', name: 'C2', email: null };
const restaurant: PublicActor = { id: 'rest-1', role: 'restaurant', name: 'R', email: null };
const rider: PublicActor = { id: 'rider-1', role: 'rider', name: 'D', email: null };
const admin: PublicActor = { id: 'admin-1', role: 'admin', name: 'A', email: null };

const base = {
  customerId: customer.id,
  restaurantOwnerActorId: restaurant.id,
  assignedRiderActorId: rider.id,
};

describe('assertLegalTransition', () => {
  it('blocks illegal jumps and terminal transitions with INVALID_TRANSITION', () => {
    expect(() =>
      assertLegalTransition({ ...base, from: 'PLACED', to: 'DELIVERED', paymentStatus: 'SUCCEEDED', actor: admin }),
    ).toThrow(AppException);

    expect(() =>
      assertLegalTransition({ ...base, from: 'DELIVERED', to: 'CANCELLED', paymentStatus: 'SUCCEEDED', actor: admin }),
    ).toThrow(AppException);

    expect(() =>
      assertLegalTransition({ ...base, from: 'CANCELLED', to: 'ACCEPTED', paymentStatus: 'SUCCEEDED', actor: admin }),
    ).toThrow(AppException);
  });

  it('blocks PLACED -> ACCEPTED until payment succeeds', () => {
    try {
      assertLegalTransition({ ...base, from: 'PLACED', to: 'ACCEPTED', paymentStatus: 'PENDING', actor: restaurant });
      throw new Error('Expected PAYMENT_REQUIRED');
    } catch (err) {
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).code).toBe('PAYMENT_REQUIRED');
    }

    expect(() =>
      assertLegalTransition({ ...base, from: 'PLACED', to: 'ACCEPTED', paymentStatus: 'SUCCEEDED', actor: restaurant }),
    ).not.toThrow();
  });

  it('enforces role and ownership rules per transition', () => {
    expect(() =>
      assertLegalTransition({ ...base, from: 'ACCEPTED', to: 'READY', paymentStatus: 'SUCCEEDED', actor: customer }),
    ).toThrow(ForbiddenException);

    expect(() =>
      assertLegalTransition({ ...base, from: 'READY', to: 'PICKED_UP', paymentStatus: 'SUCCEEDED', actor: restaurant }),
    ).toThrow(ForbiddenException);

    expect(() =>
      assertLegalTransition({ ...base, from: 'READY', to: 'PICKED_UP', paymentStatus: 'SUCCEEDED', actor: rider }),
    ).not.toThrow();

    expect(() =>
      assertLegalTransition({ ...base, from: 'PICKED_UP', to: 'DELIVERED', paymentStatus: 'SUCCEEDED', actor: rider }),
    ).not.toThrow();
  });

  it('enforces cancellation rules', () => {
    expect(() =>
      assertLegalTransition({ ...base, from: 'PLACED', to: 'CANCELLED', paymentStatus: 'PENDING', actor: customer }),
    ).not.toThrow();

    expect(() =>
      assertLegalTransition({ ...base, from: 'PLACED', to: 'CANCELLED', paymentStatus: 'PENDING', actor: otherCustomer }),
    ).toThrow(ForbiddenException);

    expect(() =>
      assertLegalTransition({ ...base, from: 'ACCEPTED', to: 'CANCELLED', paymentStatus: 'SUCCEEDED', actor: customer }),
    ).toThrow(ForbiddenException);

    expect(() =>
      assertLegalTransition({ ...base, from: 'READY', to: 'CANCELLED', paymentStatus: 'SUCCEEDED', actor: restaurant }),
    ).not.toThrow();
  });
});
