import type { OrderStatus, PaymentStatus } from '../orders/orders.schema.js';

export type DelayReasonCode =
  | 'CANCELLED'
  | 'DELIVERED'
  | 'PAYMENT_PENDING'
  | 'RESTAURANT_ACCEPT_DELAY'
  | 'RESTAURANT_PREP_DELAY'
  | 'OFFER_TIMEOUT_RETRY'
  | 'NO_RIDER_AVAILABLE'
  | 'AWAITING_RIDER_ACCEPT'
  | 'RIDER_OFFLINE_STALE'
  | 'ON_TRACK'
  | 'UNKNOWN';

export interface DelayClassification {
  code: DelayReasonCode;
  summary: string;
}

export interface DelayEvidenceInput {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  placedAt: string;
  acceptedAt: string | null;
  readyAt: string | null;
  assignedRiderId: string | null;
  pendingOfferCount: number;
  expiredOfferCount: number;
  activeJobStatus: string | null;
  activeJobLastError: string | null;
  riderOnline: boolean;
  lastPingAgeSeconds: number | null;
  nowMs?: number;
}

const ACCEPT_DELAY_MS = 5 * 60 * 1000;
const PREP_DELAY_MS = 15 * 60 * 1000;

export function classifyDelayReason(
  input: DelayEvidenceInput,
): DelayClassification {
  const nowMs = input.nowMs ?? Date.now();

  if (input.status === 'CANCELLED') {
    return { code: 'CANCELLED', summary: 'Order has been cancelled.' };
  }
  if (input.status === 'DELIVERED') {
    return { code: 'DELIVERED', summary: 'Order has already been delivered.' };
  }

  if (input.status === 'PLACED') {
    if (input.paymentStatus !== 'SUCCEEDED') {
      return {
        code: 'PAYMENT_PENDING',
        summary: 'Waiting for payment confirmation before restaurant acceptance.',
      };
    }
    const waitMs = nowMs - Date.parse(input.placedAt);
    if (waitMs > ACCEPT_DELAY_MS) {
      return {
        code: 'RESTAURANT_ACCEPT_DELAY',
        summary: 'Payment succeeded, but the restaurant has not accepted the order yet.',
      };
    }
    return {
      code: 'ON_TRACK',
      summary: 'Order is paid and awaiting restaurant acceptance.',
    };
  }

  if (input.status === 'ACCEPTED') {
    const startMs = input.acceptedAt ? Date.parse(input.acceptedAt) : nowMs;
    if (nowMs - startMs > PREP_DELAY_MS) {
      return {
        code: 'RESTAURANT_PREP_DELAY',
        summary: 'Restaurant has been preparing this order longer than expected.',
      };
    }
    return {
      code: 'ON_TRACK',
      summary: 'Restaurant is preparing the order.',
    };
  }

  // READY or PICKED_UP
  if (!input.assignedRiderId) {
    if (input.pendingOfferCount > 0) {
      return {
        code: 'AWAITING_RIDER_ACCEPT',
        summary: 'An offer has been sent to a nearby rider and is awaiting acceptance.',
      };
    }
    if (input.expiredOfferCount > 0) {
      return {
        code: 'OFFER_TIMEOUT_RETRY',
        summary: `Previous rider offer(s) timed out (${input.expiredOfferCount}); retrying dispatch.`,
      };
    }
    if (input.activeJobStatus === 'PENDING' || input.activeJobStatus === 'PROCESSING') {
      return {
        code: 'NO_RIDER_AVAILABLE',
        summary:
          input.activeJobLastError ??
          'Order is ready and queued while searching for an available rider.',
      };
    }
    return {
      code: 'UNKNOWN',
      summary: 'Order is ready without an active rider assignment; no active dispatch job found.',
    };
  }

  if (!input.riderOnline) {
    const ageLabel =
      input.lastPingAgeSeconds !== null
        ? `${input.lastPingAgeSeconds}s ago`
        : 'never';
    return {
      code: 'RIDER_OFFLINE_STALE',
      summary: `Assigned rider appears offline (last ping: ${ageLabel}).`,
    };
  }

  return {
    code: 'ON_TRACK',
    summary:
      input.status === 'PICKED_UP'
        ? 'Rider has picked up the order and is actively sending location updates.'
        : 'Rider is assigned and heading to the restaurant.',
  };
}
