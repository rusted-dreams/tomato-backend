import { Module } from '@nestjs/common';
import { RidersModule } from '../riders/riders.module.js';
import { TrackingModule } from '../tracking/tracking.module.js';
import { DispatchController } from './dispatch.controller.js';
import { DispatchService } from './dispatch.service.js';
import { SurgeController } from './surge.controller.js';
import { SurgeService } from './surge.service.js';

@Module({
  imports: [RidersModule, TrackingModule],
  controllers: [DispatchController, SurgeController],
  providers: [DispatchService, SurgeService],
  exports: [DispatchService, SurgeService],
})
export class DispatchModule {}
