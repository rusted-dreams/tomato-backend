import { envSchema } from './env.schema.js';

const baseEnv = {
  DATABASE_URL: 'postgresql://tomato:tomato@127.0.0.1:5433/tomato',
  REDIS_URL: 'redis://127.0.0.1:6379',
  JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-bytes',
  PAYMENT_WEBHOOK_SECRET: 'whsec_test_secret',
};

describe('envSchema', () => {
  it('parses valid config with defaults', () => {
    const parsed = envSchema.parse(baseEnv);
    expect(parsed.PORT).toBe(3000);
    expect(parsed.ENABLE_EVAL_HOOKS).toBe(false);
    expect(parsed.DISPATCH_RADIUS_METERS).toBe(5000);
    expect(parsed.DISPATCH_OFFER_TTL_SECONDS).toBe(30);
    expect(parsed.RIDER_OFFLINE_SECONDS).toBe(60);
  });

  it('parses ENABLE_EVAL_HOOKS="false" as false (not truthy)', () => {
    expect(
      envSchema.parse({ ...baseEnv, ENABLE_EVAL_HOOKS: 'false' })
        .ENABLE_EVAL_HOOKS,
    ).toBe(false);
    expect(
      envSchema.parse({ ...baseEnv, ENABLE_EVAL_HOOKS: 'true' })
        .ENABLE_EVAL_HOOKS,
    ).toBe(true);
  });

  it('rejects short JWT_SECRET', () => {
    expect(() => envSchema.parse({ ...baseEnv, JWT_SECRET: 'short' })).toThrow();
  });

  it('rejects non-postgres DATABASE_URL', () => {
    expect(() =>
      envSchema.parse({ ...baseEnv, DATABASE_URL: 'mysql://localhost/db' }),
    ).toThrow();
  });
});
