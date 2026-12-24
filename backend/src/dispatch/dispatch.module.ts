import { Module } from '@nestjs/common';
import { RidersModule } from '../riders/riders.module.js';
import { TrackingModule } from '../tracking/tracking.module.js';
import { DispatchController } from './dispatch.controller.js';
import { DispatchService } from './dispatch.service.js';

@Module({
  imports: [RidersModule, TrackingModule],
  controllers: [DispatchController],
  providers: [DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
