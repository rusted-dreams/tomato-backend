import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { EnvConfig } from '../config/env.schema.js';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(private readonly config: ConfigService<EnvConfig, true>) {
    this.client = new Redis(config.get('REDIS_URL', { infer: true }), {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
    });
    this.client.on('error', (err) => {
      this.logger.warn(`Redis error: ${err.message}`);
    });
  }

  async ensureConnected(): Promise<Redis> {
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
    return this.client;
  }

  // Dedicated connection required because subscribed Redis clients cannot run normal commands.
  createSubscriber(): Redis {
    const sub = this.client.duplicate({
      lazyConnect: true,
      maxRetriesPerRequest: null,
    });
    sub.on('error', (err) => {
      this.logger.warn(`Redis subscriber error: ${err.message}`);
    });
    return sub;
  }

  async ping(): Promise<string> {
    const client = await this.ensureConnected();
    return client.ping();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status !== 'end' && this.client.status !== 'wait') {
      await this.client.quit();
    } else {
      this.client.disconnect();
    }
  }
}
