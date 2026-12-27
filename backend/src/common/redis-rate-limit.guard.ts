import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { PublicActor } from '../actors/actors.repository.js';
import type { EnvConfig } from '../config/env.schema.js';
import { RedisService } from '../redis/redis.service.js';
import { AppException } from './app-error.js';

const WINDOW_SECONDS = 60;
const EXEMPT_PATHS = [
  /^\/healthz$/,
  /^\/readyz$/,
  /^\/$/,
  /^\/api\/payments\/webhook$/,
  /^\/api\/eval\/actors$/,
  /^\/api\/riders\/[^/]+\/location$/,
];

@Injectable()
export class RedisRateLimitGuard implements CanActivate {
  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const req = context.switchToHttp().getRequest<
      Request & { user?: PublicActor }
    >();
    const res = context.switchToHttp().getResponse<Response>();
    const path = req.path;

    // Keep probes, signed webhooks, eval fixture setup, and 5s rider pings unthrottled.
    if (EXEMPT_PATHS.some((re) => re.test(path))) {
      return true;
    }

    const limit = this.config.get('RATE_LIMIT_MAX_PER_MIN', { infer: true });
    const identity = req.user ? `actor:${req.user.id}` : `ip:${req.ip ?? 'unknown'}`;
    const windowBucket = Math.floor(Date.now() / (WINDOW_SECONDS * 1000));
    const key = `ratelimit:${identity}:${windowBucket}`;

    let count = 0;
    try {
      const client = await this.redis.ensureConnected();
      const results = await client
        .multi()
        .incr(key)
        .expire(key, WINDOW_SECONDS + 5, 'NX')
        .exec();
      count = Number(results?.[0]?.[1] ?? 1);
    } catch {
      // Fail open on transient Redis blips so valid traffic isn't dropped.
      return true;
    }

    const remaining = Math.max(0, limit - count);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (count > limit) {
      res.setHeader('Retry-After', String(WINDOW_SECONDS));
      throw new AppException(
        'RATE_LIMITED',
        `Rate limit exceeded (${limit} requests per ${WINDOW_SECONDS}s)`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
