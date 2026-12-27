import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { PublicActor } from '../actors/actors.repository.js';
import { riders } from '../actors/actors.schema.js';
import type { Database } from '../db/database.js';
import { TrackingService } from '../tracking/tracking.service.js';
import { geoPointSchema } from './geo.js';
import { RiderLocationsService } from './rider-locations.service.js';

const uuidSchema = z.uuid();
type UpdateLocationInput = z.infer<typeof geoPointSchema>;

@ApiTags('riders')
@ApiBearerAuth()
@Controller('api/riders')
export class RidersController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly locations: RiderLocationsService,
    private readonly tracking: TrackingService,
  ) {}

  @Post(':id/location')
  @HttpCode(HttpStatus.OK)
  @Can.Anyone()
  @ApiOperation({ summary: 'Ingest rider GPS ping into Redis GEO' })
  @ApiResponse({ status: 200, description: 'Location stored' })
  @ApiResponse({ status: 400, description: 'Coordinates outside Redis GEO bounds' })
  @ApiResponse({ status: 503, description: 'Location storage unavailable' })
  @ApiResponse({ status: 403, description: 'Caller does not own this rider' })
  @ApiResponse({ status: 404, description: 'Rider not found' })
  async updateLocation(
    @CurrentUser() user: PublicActor,
    @Param('id', { schema: uuidSchema }) riderId: string,
    @Body({ schema: geoPointSchema }) body: UpdateLocationInput,
  ) {
    const [rider] = await this.db
      .select({ id: riders.id, actorId: riders.actorId })
      .from(riders)
      .where(eq(riders.id, riderId))
      .limit(1);

    if (!rider) {
      throw new NotFoundException('Rider not found');
    }
    if (user.role !== 'admin' && rider.actorId !== user.id) {
      throw new ForbiddenException('You can only update your own rider location');
    }

    const updated = await this.locations.updateLocation(riderId, body.lat, body.lng);
    await this.tracking.publishRiderLocation(
      riderId,
      updated.lat,
      updated.lng,
      updated.received_at,
    );
    return updated;
  }
}
