import { Module } from '@nestjs/common';
import { TrackingModule } from '../tracking/tracking.module.js';
import { RiderLocationsService } from './rider-locations.service.js';
import { RidersController } from './riders.controller.js';

@Module({
  imports: [TrackingModule],
  controllers: [RidersController],
  providers: [RiderLocationsService],
  exports: [RiderLocationsService],
})
export class RidersModule {}
