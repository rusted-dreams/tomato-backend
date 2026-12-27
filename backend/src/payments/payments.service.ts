import { createHash } from 'node:crypto';
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import { AppException } from '../common/app-error.js';
import type { EnvConfig } from '../config/env.schema.js';
import { isUniqueViolation, type Database } from '../db/database.js';
import { orders } from '../orders/orders.schema.js';
import { recordCancellationRefund } from './cancellation-refund.js';
import { paymentEvents } from './payments.schema.js';
import type { PaymentWebhookInput } from './payments.schemas.js';
import { verifyWebhookSignature } from './webhook-signature.js';

@Injectable()
export class PaymentsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async handleWebhook(options: {
    signatureHeader: string | undefined;
    rawBody: Buffer | undefined;
    payload: PaymentWebhookInput;
  }): Promise<{ received: true; order_id: string; payment_status: string }> {
    const secret = this.config.get('PAYMENT_WEBHOOK_SECRET', { infer: true });
    const toleranceSeconds = this.config.get(
      'PAYMENT_WEBHOOK_TOLERANCE_SECONDS',
      { infer: true },
    );

    const signatureTimestamp = verifyWebhookSignature({
      header: options.signatureHeader,
      rawBody: options.rawBody,
      secret,
      toleranceSeconds,
    });

    const rawBodyHash = createHash('sha256')
      .update(options.rawBody!)
      .digest('hex');

    try {
      return await this.db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, options.payload.data.order_id))
          .for('update')
          .limit(1);

        if (!order) {
          throw new NotFoundException('Order not found');
        }

        if (options.payload.data.amount !== order.totalMinor) {
          throw new AppException(
            'AMOUNT_MISMATCH',
            `Webhook amount ${options.payload.data.amount} does not match order total ${order.totalMinor}`,
            HttpStatus.BAD_REQUEST,
          );
        }

        await tx.insert(paymentEvents).values({
          id: options.payload.id,
          orderId: order.id,
          eventType: options.payload.type,
          amountMinor: options.payload.data.amount,
          signatureTimestamp,
          rawBodyHash,
        });

        let nextPaymentStatus = order.paymentStatus;
        if (
          options.payload.type === 'payment.succeeded' &&
          order.paymentStatus === 'PENDING'
        ) {
          nextPaymentStatus =
            order.status === 'CANCELLED' ? 'REFUND_REQUIRED' : 'SUCCEEDED';
          await tx
            .update(orders)
            .set({
              paymentStatus: nextPaymentStatus,
              version: order.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(orders.id, order.id));

          if (nextPaymentStatus === 'REFUND_REQUIRED') {
            await recordCancellationRefund(
              tx,
              order,
              order.cancelReason ?? 'Payment received after cancellation',
            );
          }
        }

        return {
          received: true as const,
          order_id: order.id,
          payment_status: nextPaymentStatus,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppException(
          'WEBHOOK_REPLAY',
          'Payment webhook event has already been processed',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }
}
