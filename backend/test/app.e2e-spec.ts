import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { requestIdMiddleware } from '../src/common/request-id.middleware.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://admin:admin@127.0.0.1:5433/tomato';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.JWT_SECRET ??= 'e2e-test-jwt-secret-at-least-32-bytes';
process.env.PAYMENT_WEBHOOK_SECRET ??= 'whsec_test_secret';
process.env.ENABLE_EVAL_HOOKS = 'false';

const { AppModule } = await import('./../src/app.module.js');

describe('App foundation (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(requestIdMiddleware);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET / returns tomato-api overview JSON', async () => {
    const res = await request(app.getHttpServer()).get('/').expect(200);
    expect(res.body).toMatchObject({
      name: 'tomato-api',
      docs: { swagger: '/docs', openapi_json: '/docs-json' },
      health: { liveness: '/healthz', readiness: '/readyz' },
    });
  });

  it('GET /healthz returns ok with echoed X-Request-Id', async () => {
    const res = await request(app.getHttpServer())
      .get('/healthz')
      .set('x-request-id', 'trace-test-1')
      .expect(200);

    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBe('trace-test-1');
  });

  it('returns consistent error envelope for unknown routes', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/does-not-exist')
      .expect(404);

    expect(res.body).toMatchObject({
      error: {
        code: 'NOT_FOUND',
        request_id: expect.any(String),
      },
    });
    expect(typeof res.body.error.message).toBe('string');
    expect(res.headers['x-request-id']).toBe(res.body.error.request_id);
  });

  it('GET /api/me returns 401 without bearer token', async () => {
    const res = await request(app.getHttpServer()).get('/api/me').expect(401);
    expect(res.body).toMatchObject({
      error: {
        code: 'UNAUTHORIZED',
        request_id: expect.any(String),
      },
    });
  });

  it('POST /api/eval/actors returns 404 when ENABLE_EVAL_HOOKS is false', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      })
      .expect(404);

    expect(res.body).toMatchObject({
      error: {
        code: 'NOT_FOUND',
        request_id: expect.any(String),
      },
    });
  });
});
