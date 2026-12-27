import { Controller, Get, Query } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { MAX_GEO_LATITUDE } from '../riders/geo.js';
import { SurgeService } from './surge.service.js';

const latSchema = z.coerce.number().min(-MAX_GEO_LATITUDE).max(MAX_GEO_LATITUDE);
const lngSchema = z.coerce.number().min(-180).max(180);

@ApiTags('dispatch')
@Public()
@Controller('api/dispatch')
export class SurgeController {
  constructor(private readonly surge: SurgeService) {}

  @Get('surge')
  @ApiOperation({ summary: 'Get live demand/supply surge metrics near coordinates' })
  @ApiResponse({ status: 200, description: 'Current surge multiplier and dispatch radius' })
  getSurge(
    @Query('lat', { schema: latSchema }) lat: number,
    @Query('lng', { schema: lngSchema }) lng: number,
  ) {
    return this.surge.getSurgeNear(lat, lng);
  }
}
