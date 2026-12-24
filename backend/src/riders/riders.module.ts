import { Module } from '@nestjs/common';
import { RiderLocationsService } from './rider-locations.service.js';
import { RidersController } from './riders.controller.js';

@Module({
  controllers: [RidersController],
  providers: [RiderLocationsService],
  exports: [RiderLocationsService],
})
export class RidersModule {}
