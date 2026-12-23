import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://tomato:tomato@127.0.0.1:5433/tomato';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.JWT_SECRET ??= 'e2e-test-jwt-secret-at-least-32-bytes';
process.env.PAYMENT_WEBHOOK_SECRET ??= 'whsec_test_secret';

const { AppModule } = await import('./../src/app.module.js');

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  afterEach(async () => {
    await app.close();
  });
});
