import { AppException } from '../common/app-error.js';
import {
  computeWebhookSignature,
  verifyWebhookSignature,
} from './webhook-signature.js';

describe('verifyWebhookSignature', () => {
  const secret = 'whsec_test_secret';
  const rawBody = Buffer.from(
    '{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"11111111-1111-4111-8111-111111111111","amount":25000}}',
  );
  const now = 1_700_000_000;

  it('accepts a valid signature within tolerance', () => {
    const v1 = computeWebhookSignature(secret, now, rawBody);
    const ts = verifyWebhookSignature({
      header: `t=${now},v1=${v1}`,
      rawBody,
      secret,
      toleranceSeconds: 300,
      nowSeconds: now + 30,
    });
    expect(ts).toBe(now);
  });

  it('rejects a tampered raw body with INVALID_SIGNATURE', () => {
    const v1 = computeWebhookSignature(secret, now, rawBody);
    const tampered = Buffer.from(rawBody.toString().replace('25000', '100'));

    expect(() =>
      verifyWebhookSignature({
        header: `t=${now},v1=${v1}`,
        rawBody: tampered,
        secret,
        toleranceSeconds: 300,
        nowSeconds: now,
      }),
    ).toThrow(AppException);
  });

  it('rejects a wrong secret', () => {
    const v1 = computeWebhookSignature('wrong-secret', now, rawBody);
    try {
      verifyWebhookSignature({
        header: `t=${now},v1=${v1}`,
        rawBody,
        secret,
        toleranceSeconds: 300,
        nowSeconds: now,
      });
      throw new Error('Expected INVALID_SIGNATURE');
    } catch (err) {
      expect((err as AppException).code).toBe('INVALID_SIGNATURE');
    }
  });

  it('rejects an expired timestamp with SIGNATURE_EXPIRED', () => {
    const oldTs = now - 301;
    const v1 = computeWebhookSignature(secret, oldTs, rawBody);
    try {
      verifyWebhookSignature({
        header: `t=${oldTs},v1=${v1}`,
        rawBody,
        secret,
        toleranceSeconds: 300,
        nowSeconds: now,
      });
      throw new Error('Expected SIGNATURE_EXPIRED');
    } catch (err) {
      expect((err as AppException).code).toBe('SIGNATURE_EXPIRED');
    }
  });
});
