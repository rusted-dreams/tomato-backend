import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RedisRateLimitGuard } from './redis-rate-limit.guard.js';

// Imported after AuthenticationModule so req.user is populated for per-actor limits.
@Module({
  providers: [{ provide: APP_GUARD, useClass: RedisRateLimitGuard }],
})
export class RateLimitModule {}
