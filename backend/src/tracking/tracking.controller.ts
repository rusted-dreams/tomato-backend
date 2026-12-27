import {
  Controller,
  type MessageEvent,
  Param,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import { z } from 'zod';
import type { PublicActor } from '../actors/actors.repository.js';
import { OrderTrackGuard } from './order-track.guard.js';
import { TrackingService } from './tracking.service.js';

const uuidSchema = z.uuid();

@ApiTags('tracking')
@ApiBearerAuth()
@Controller('api/orders')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Sse(':id/track')
  @Can.Anyone()
  @UseGuards(OrderTrackGuard)
  @ApiOperation({
    summary: 'Subscribe to live order status, rider location, and ETA via SSE',
  })
  @ApiResponse({ status: 200, description: 'SSE event stream opened' })
  @ApiResponse({ status: 403, description: 'Caller does not have access to this order' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  trackOrder(
    @CurrentUser() user: PublicActor,
    @Param('id', { schema: uuidSchema }) orderId: string,
  ): Promise<Observable<MessageEvent>> {
    return this.tracking.createOrderStream(user, orderId);
  }
}
