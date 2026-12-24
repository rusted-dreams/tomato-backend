import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DrizzleModule } from '@nestjs/drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';
import { envSchema, type EnvConfig } from './config/env.schema.js';
import { DispatchWorkerService } from './dispatch/dispatch-worker.service.js';
import { DispatchModule } from './dispatch/dispatch.module.js';
import { RedisModule } from './redis/redis.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envSchema,
    }),
    DrizzleModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => ({
        drizzle,
        connection: {
          connectionString: config.get('DATABASE_URL', { infer: true }),
          max: 10,
        },
      }),
    }),
    RedisModule,
    DispatchModule,
  ],
  providers: [DispatchWorkerService],
})
export class WorkerModule {}
