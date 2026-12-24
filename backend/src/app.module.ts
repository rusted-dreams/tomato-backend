import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import {
  AuthenticationModule,
  type Duration,
} from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { DrizzleModule } from '@nestjs/drizzle';
import { createObserveModule } from '@nestjs/observe';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { HttpErrorFilter } from './common/http-error.filter.js';
import { RateLimitModule } from './common/rate-limit.module.js';
import { envSchema, type EnvConfig } from './config/env.schema.js';
import { DispatchModule } from './dispatch/dispatch.module.js';
import { EvalModule } from './eval/eval.module.js';
import { HealthModule } from './health/health.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { RedisModule } from './redis/redis.module.js';
import { RidersModule } from './riders/riders.module.js';
import { SupportModule } from './support/support.module.js';
import { TrackingModule } from './tracking/tracking.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      enabled:
        process.env.NODE_ENV === 'production' &&
        Boolean(process.env.OBSERVE_APP_KEY && process.env.OBSERVE_APP_SECRET),
      appKey: process.env.OBSERVE_APP_KEY ?? '',
      appSecret: process.env.OBSERVE_APP_SECRET ?? '',
      serviceId: 'backend',
      http: {
        ignore: ['/healthz', '/readyz'],
      },
    }),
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
          max: 20,
        },
      }),
    }),
    // AuthenticationModule must load before AuthorizationModule so req.user is populated.
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => ({
        accessToken: {
          key: config.get('JWT_SECRET', { infer: true }),
          ttl: config.get('JWT_EXPIRES_IN', { infer: true }) as Duration,
        },
        refreshToken: false,
      }),
    }),
    AuthorizationModule.forRoot(),
    AuthModule,
    RateLimitModule,
    EvalModule,
    OrdersModule,
    PaymentsModule,
    RedisModule,
    RidersModule,
    DispatchModule,
    TrackingModule,
    SupportModule,
    HealthModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
  ],
})
export class AppModule {}
