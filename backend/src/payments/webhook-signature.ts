import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { AppException } from '../common/app-error.js';

const HEX_64 = /^[0-9a-f]{64}$/i;

export interface ParsedSignatureHeader {
  timestamp: number;
  v1: string;
}

export function parseSignatureHeader(header: string): ParsedSignatureHeader {
  const parts = header.split(',').map((part) => part.trim());
  let timestampStr: string | undefined;
  let v1: string | undefined;

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (key === 't') timestampStr = value;
    if (key === 'v1') v1 = value;
  }

  if (!timestampStr || !/^\d+$/.test(timestampStr) || !v1 || !HEX_64.test(v1)) {
    throw new AppException(
      'INVALID_SIGNATURE',
      'Malformed X-Signature header',
      HttpStatus.UNAUTHORIZED,
    );
  }

  return {
    timestamp: Number(timestampStr),
    v1: v1.toLowerCase(),
  };
}

export function computeWebhookSignature(
  secret: string,
  timestamp: number,
  rawBody: Buffer,
): string {
  const hmac = createHmac('sha256', secret);
  hmac.update(`${timestamp}.`);
  hmac.update(rawBody);
  return hmac.digest('hex');
}

export function verifyWebhookSignature(options: {
  header: string | undefined;
  rawBody: Buffer | undefined;
  secret: string;
  toleranceSeconds: number;
  nowSeconds?: number;
}): number {
  const { header, rawBody, secret, toleranceSeconds } = options;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (!header || !rawBody) {
    throw new AppException(
      'INVALID_SIGNATURE',
      'Missing X-Signature header or raw request body',
      HttpStatus.UNAUTHORIZED,
    );
  }

  const parsed = parseSignatureHeader(header);

  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    throw new AppException(
      'SIGNATURE_EXPIRED',
      'Webhook signature timestamp is outside the allowed tolerance window',
      HttpStatus.UNAUTHORIZED,
    );
  }

  const expectedHex = computeWebhookSignature(secret, parsed.timestamp, rawBody);
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(parsed.v1, 'hex');

  if (
    expected.length !== received.length ||
    !timingSafeEqual(expected, received)
  ) {
    throw new AppException(
      'INVALID_SIGNATURE',
      'Webhook signature verification failed',
      HttpStatus.UNAUTHORIZED,
    );
  }

  return parsed.timestamp;
}
