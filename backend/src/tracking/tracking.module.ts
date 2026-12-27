import { Module } from '@nestjs/common';
import { OrderTrackGuard } from './order-track.guard.js';
import { TrackingController } from './tracking.controller.js';
import { TrackingService } from './tracking.service.js';

@Module({
  controllers: [TrackingController],
  providers: [TrackingService, OrderTrackGuard],
  exports: [TrackingService],
})
export class TrackingModule {}
