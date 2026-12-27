import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import { refunds } from './payments.schema.js';
import { PaymentsService } from './payments.service.js';
import { computeWebhookSignature } from './webhook-signature.js';

function setup(status: 'CANCELLED' | 'PLACED', type = 'payment.succeeded') {
  const order = {
    id: 'order-1',
    status,
    paymentStatus: 'PENDING',
    totalMinor: 25000,
    currency: 'INR',
    cancelReason: status === 'CANCELLED' ? 'Changed plans' : null,
    version: 2,
  };
  const refundValues = vi.fn().mockReturnValue({
    onConflictDoNothing: vi.fn().mockResolvedValue(undefined),
  });
  const tx = {
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    for: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([order]),
    insert: (table: unknown) => ({
      values: table === refunds ? refundValues : vi.fn(),
    }),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  };
  const db = {
    transaction: (run: (transaction: typeof tx) => Promise<unknown>) => run(tx),
  };
  const secret = 'test-webhook-secret';
  const config = {
    get: (key: string) => (key === 'PAYMENT_WEBHOOK_SECRET' ? secret : 300),
  };
  const service = new PaymentsService(
    db as unknown as Database,
    config as unknown as ConfigService<EnvConfig, true>,
  );
  const payload = {
    id: 'evt_1',
    type,
    data: { order_id: order.id, amount: order.totalMinor },
  };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const t = Math.floor(Date.now() / 1000);
  const signatureHeader = `t=${t},v1=${computeWebhookSignature(secret, t, rawBody)}`;
  return {
    handle: () => service.handleWebhook({ payload, rawBody, signatureHeader }),
    refundValues,
    set: tx.set,
  };
}

describe('PaymentsService.handleWebhook', () => {
  it('records a pending refund when payment succeeds after cancellation', async () => {
    const { handle, refundValues, set } = setup('CANCELLED');
    expect((await handle()).payment_status).toBe('REFUND_REQUIRED');
    expect(set).toHaveBeenCalledWith({
      paymentStatus: 'REFUND_REQUIRED',
      version: 3,
      updatedAt: expect.any(Date),
    });
    expect(refundValues).toHaveBeenCalledExactlyOnceWith({
      orderId: 'order-1',
      amountMinor: 25000,
      currency: 'INR',
      reason: 'Changed plans',
      status: 'PENDING',
    });
  });

  it('keeps ordinary payments successful without a refund', async () => {
    const { handle, refundValues } = setup('PLACED');
    expect((await handle()).payment_status).toBe('SUCCEEDED');
    expect(refundValues).not.toHaveBeenCalled();
  });

  it('does not refund a cancelled order on an unsuccessful event', async () => {
    const { handle, refundValues, set } = setup('CANCELLED', 'payment.failed');
    expect((await handle()).payment_status).toBe('PENDING');
    expect(set).not.toHaveBeenCalled();
    expect(refundValues).not.toHaveBeenCalled();
  });
});
