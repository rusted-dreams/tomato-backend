import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return tomato-api overview info', () => {
      const info = appController.getInfo();
      expect(info.name).toBe('tomato-api');
      expect(info.message).toContain('Tomato');
      expect(info.docs.swagger).toBe('/docs');
      expect(info.health.liveness).toBe('/healthz');
      expect(info.health.readiness).toBe('/readyz');
      expect(typeof info.uptime_seconds).toBe('number');
      expect(info.notes.length).toBeGreaterThan(0);
    });
  });
});
