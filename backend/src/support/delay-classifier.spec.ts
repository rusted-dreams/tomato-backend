import { classifyDelayReason } from './delay-classifier.js';

const now = Date.parse('2026-12-24T12:00:00Z');
const base = {
  status: 'PLACED' as const,
  paymentStatus: 'SUCCEEDED' as const,
  placedAt: '2026-12-24T11:58:00Z',
  acceptedAt: null,
  readyAt: null,
  assignedRiderId: null,
  pendingOfferCount: 0,
  expiredOfferCount: 0,
  activeJobStatus: null,
  activeJobLastError: null,
  riderOnline: false,
  lastPingAgeSeconds: null,
  nowMs: now,
};

describe('classifyDelayReason', () => {
  it('detects PAYMENT_PENDING when PLACED and unpaid', () => {
    const res = classifyDelayReason({ ...base, paymentStatus: 'PENDING' });
    expect(res.code).toBe('PAYMENT_PENDING');
  });

  it('detects RESTAURANT_ACCEPT_DELAY after 5 minutes', () => {
    const res = classifyDelayReason({
      ...base,
      placedAt: '2026-12-24T11:50:00Z',
    });
    expect(res.code).toBe('RESTAURANT_ACCEPT_DELAY');
  });

  it('detects OFFER_TIMEOUT_RETRY and NO_RIDER_AVAILABLE when READY and unassigned', () => {
    expect(
      classifyDelayReason({
        ...base,
        status: 'READY',
        expiredOfferCount: 2,
      }).code,
    ).toBe('OFFER_TIMEOUT_RETRY');

    expect(
      classifyDelayReason({
        ...base,
        status: 'READY',
        activeJobStatus: 'PENDING',
        activeJobLastError: 'No available rider with free capacity in radius',
      }).code,
    ).toBe('NO_RIDER_AVAILABLE');
  });

  it('detects RIDER_OFFLINE_STALE and ON_TRACK for assigned orders', () => {
    expect(
      classifyDelayReason({
        ...base,
        status: 'PICKED_UP',
        assignedRiderId: 'r-1',
        riderOnline: false,
        lastPingAgeSeconds: 120,
      }).code,
    ).toBe('RIDER_OFFLINE_STALE');

    expect(
      classifyDelayReason({
        ...base,
        status: 'PICKED_UP',
        assignedRiderId: 'r-1',
        riderOnline: true,
        lastPingAgeSeconds: 5,
      }).code,
    ).toBe('ON_TRACK');
  });

  it('reports CANCELLED and DELIVERED accurately', () => {
    expect(classifyDelayReason({ ...base, status: 'CANCELLED' }).code).toBe('CANCELLED');
    expect(classifyDelayReason({ ...base, status: 'DELIVERED' }).code).toBe('DELIVERED');
  });
});
