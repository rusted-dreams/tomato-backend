import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule, ObserveInstrument } from './app.module.js';
import { buildCorsOriginMatcher } from './common/cors.js';
import { requestIdMiddleware } from './common/request-id.middleware.js';

async function bootstrap() {
  const isProd = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
    rawBody: true,
    logger: isProd
      ? new ConsoleLogger({
          json: true,
          logLevels: ['log', 'warn', 'error', 'fatal'],
          redact: ['password', 'authorization', 'token', 'x-signature'],
        })
      : undefined,
  });

  app.set('trust proxy', 1);
  const corsOrigins = buildCorsOriginMatcher(process.env.CORS_ORIGINS, isProd);
  if (corsOrigins) {
    app.enableCors({
      origin: corsOrigins,
      exposedHeaders: [
        'X-Request-Id',
        'Retry-After',
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
      ],
    });
  }
  app.use(requestIdMiddleware);
  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Tomato Delivery Backend API')
    .setDescription(
      'Food delivery backend featuring idempotent orders, signed payment webhooks, rider tracking, async dispatch, live tracking with ETA, and grounded AI support.',
    )
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  const documentFactory = () =>
    SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, documentFactory);

  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
await bootstrap();
