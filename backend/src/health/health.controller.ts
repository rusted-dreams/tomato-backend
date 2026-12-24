import { Controller, Get, HttpStatus } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InjectDrizzle } from '@nestjs/drizzle';
import { sql } from 'drizzle-orm';
import { AppException } from '../common/app-error.js';
import type { Database } from '../db/database.js';
import { RedisService } from '../redis/redis.service.js';

@ApiTags('health')
@Public()
@Controller()
export class HealthController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly redis: RedisService,
  ) {}

  @Get('healthz')
  @ApiOperation({ summary: 'Liveness probe (does not check dependencies)' })
  @ApiResponse({ status: 200, description: 'Process is running' })
  getHealth(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('readyz')
  @ApiOperation({ summary: 'Readiness probe (checks PostgreSQL and Redis)' })
  @ApiResponse({ status: 200, description: 'Dependencies are ready' })
  @ApiResponse({ status: 503, description: 'Dependencies are unavailable' })
  async getReady(): Promise<{
    status: 'ok';
    checks: { postgres: 'ok'; redis: 'ok' };
  }> {
    const errors: string[] = [];

    try {
      await this.db.execute(sql`SELECT 1`);
    } catch {
      errors.push('postgres unavailable');
    }

    try {
      const pong = await this.redis.ping();
      if (pong !== 'PONG') {
        errors.push('redis unexpected ping response');
      }
    } catch {
      errors.push('redis unavailable');
    }

    if (errors.length > 0) {
      throw new AppException(
        'NOT_READY',
        errors.join('; '),
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return {
      status: 'ok',
      checks: {
        postgres: 'ok',
        redis: 'ok',
      },
    };
  }
}
