import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { RedisService } from '../redis/redis.service.js';
import { AppException } from './app-error.js';
import { RedisRateLimitGuard } from './redis-rate-limit.guard.js';

function makeContext(path: string, userId?: string) {
  const headers: Record<string, string> = {};
  const ctx = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({
        path,
        ip: '127.0.0.1',
        user: userId ? { id: userId, role: 'customer', name: 'A', email: null } : undefined,
      }),
      getResponse: () => ({
        setHeader: (k: string, v: string) => {
          headers[k] = v;
        },
      }),
    }),
  } as unknown as ExecutionContext;
  return { ctx, headers };
}

describe('RedisRateLimitGuard', () => {
  function makeGuard(count: number, limit = 2) {
    const multi = {
      incr: vi.fn().mockReturnThis(),
      expire: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([[null, count], [null, 1]]),
    };
    const redis = {
      ensureConnected: vi.fn().mockResolvedValue({ multi: () => multi }),
    } as unknown as RedisService;
    const config = {
      get: vi.fn().mockReturnValue(limit),
    } as unknown as ConfigService<EnvConfig, true>;
    return new RedisRateLimitGuard(redis, config);
  }

  it('exempts health checks and rider location pings', async () => {
    const guard = makeGuard(999, 2);
    expect(await guard.canActivate(makeContext('/healthz').ctx)).toBe(true);
    expect(await guard.canActivate(makeContext('/api/riders/abc/location').ctx)).toBe(true);
  });

  it('allows requests within limit and sets headers', async () => {
    const guard = makeGuard(1, 2);
    const { ctx, headers } = makeContext('/api/me', 'u-1');
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(headers['X-RateLimit-Limit']).toBe('2');
    expect(headers['X-RateLimit-Remaining']).toBe('1');
  });

  it('throws 429 RATE_LIMITED with Retry-After when limit is exceeded', async () => {
    const guard = makeGuard(3, 2);
    const { ctx, headers } = makeContext('/api/me', 'u-1');
    await expect(guard.canActivate(ctx)).rejects.toThrow(AppException);
    expect(headers['Retry-After']).toBe('60');
  });
});
