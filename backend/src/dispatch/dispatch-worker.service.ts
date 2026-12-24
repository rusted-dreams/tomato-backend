import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';
import { DispatchService } from './dispatch.service.js';

@Injectable()
export class DispatchWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DispatchWorkerService.name);
  private readonly workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;

  constructor(
    private readonly dispatch: DispatchService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  onModuleInit(): void {
    const pollMs = this.config.get('DISPATCH_WORKER_POLL_MS', { infer: true });
    this.logger.log(`Starting dispatch worker ${this.workerId} (poll ${pollMs}ms)`);
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
  }

  async tick(): Promise<void> {
    if (this.running || this.stopping) return;
    this.running = true;
    try {
      await this.dispatch.reclaimStaleJobs();
      await this.dispatch.expireOverdueOffers();
      await this.dispatch.processPendingJobs(this.workerId);
    } catch (err) {
      this.logger.error(
        `Dispatch worker tick error: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.running = false;
    }
  }

  onModuleDestroy(): void {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.log(`Stopped dispatch worker ${this.workerId}`);
  }
}
