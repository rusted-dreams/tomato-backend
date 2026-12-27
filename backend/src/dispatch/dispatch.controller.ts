import { Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import type { PublicActor } from '../actors/actors.repository.js';
import { DispatchService } from './dispatch.service.js';

const uuidSchema = z.uuid();

@ApiTags('dispatch')
@ApiBearerAuth()
@Controller('api/riders')
export class DispatchController {
  constructor(private readonly dispatch: DispatchService) {}

  @Get(':id/offers')
  @Can.Anyone()
  @ApiOperation({ summary: 'List active pending offers for a rider' })
  @ApiResponse({ status: 200, description: 'Pending offers for the rider' })
  @ApiResponse({ status: 403, description: 'Caller does not own this rider' })
  @ApiResponse({ status: 404, description: 'Rider not found' })
  getOffers(
    @CurrentUser() user: PublicActor,
    @Param('id', { schema: uuidSchema }) riderId: string,
  ) {
    return this.dispatch.getOffersForRider(user, riderId);
  }

  @Post(':id/offers/:offerId/accept')
  @HttpCode(HttpStatus.OK)
  @Can.Anyone()
  @ApiOperation({ summary: 'Accept a pending dispatch offer before timeout' })
  @ApiResponse({ status: 200, description: 'Offer accepted and order assigned' })
  @ApiResponse({ status: 403, description: 'Caller does not own this rider' })
  @ApiResponse({ status: 404, description: 'Offer not found' })
  @ApiResponse({ status: 409, description: 'Offer not pending, order unavailable, or route incompatible' })
  @ApiResponse({ status: 410, description: 'Offer expired before acceptance' })
  acceptOffer(
    @CurrentUser() user: PublicActor,
    @Param('id', { schema: uuidSchema }) riderId: string,
    @Param('offerId', { schema: uuidSchema }) offerId: string,
  ) {
    return this.dispatch.acceptOffer(user, riderId, offerId);
  }
}
