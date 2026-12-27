import type { Database } from '../db/database.js';
import type { Order } from '../orders/orders.schema.js';
import { refunds } from './payments.schema.js';

// Both cancellation and payment hold the order lock. Whichever arrives
// second records the obligation in the same transaction as REFUND_REQUIRED.
export async function recordCancellationRefund(
  tx: Pick<Database, 'insert'>,
  order: Pick<Order, 'id' | 'totalMinor' | 'currency'>,
  reason: string,
): Promise<void> {
  await tx
    .insert(refunds)
    .values({
      orderId: order.id,
      amountMinor: order.totalMinor,
      currency: order.currency,
      reason,
      status: 'PENDING',
    })
    .onConflictDoNothing({ target: refunds.orderId });
}
