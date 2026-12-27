import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { PublicActor } from '../actors/actors.repository.js';
import { AppException } from '../common/app-error.js';
import { OrderPolicy } from './order.policy.js';
import {
  createOrderSchema,
  updateOrderStatusSchema,
  type CreateOrderInput,
  type OrderResponse,
  type UpdateOrderStatusInput,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

const uuidSchema = z.uuid();

@ApiTags('orders')
@ApiBearerAuth()
@Controller('api/orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  @Can(OrderPolicy, 'create')
  @ApiOperation({ summary: 'Create a new order (idempotent by Idempotency-Key)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Client-generated unique key scoped to the customer',
  })
  @ApiResponse({ status: 201, description: 'Order created' })
  @ApiResponse({ status: 200, description: 'Existing order returned for replay' })
  @ApiResponse({ status: 400, description: 'Invalid input or missing Idempotency-Key' })
  @ApiResponse({ status: 409, description: 'Idempotency-Key reused with different payload' })
  async createOrder(
    @CurrentUser() user: PublicActor,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body({ schema: createOrderSchema }) body: CreateOrderInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderResponse> {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new AppException(
        'MISSING_IDEMPOTENCY_KEY',
        'Idempotency-Key header is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const result = await this.orders.createOrder(user, key, body);
    res.status(result.replayed ? HttpStatus.OK : HttpStatus.CREATED);
    return result.order;
  }

  @Get(':id')
  @Can.Anyone()
  @ApiOperation({ summary: 'Get order details by ID' })
  @ApiResponse({ status: 200, description: 'Order details' })
  @ApiResponse({ status: 403, description: 'Caller does not have access to this order' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  getOrderById(
    @CurrentUser() user: PublicActor,
    @Param('id', { schema: uuidSchema }) orderId: string,
  ): Promise<OrderResponse> {
    return this.orders.getOrderById(user, orderId);
  }

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @Can.Anyone()
  @ApiOperation({ summary: 'Transition an order to its next legal status' })
  @ApiResponse({ status: 200, description: 'Order transitioned' })
  @ApiResponse({ status: 403, description: 'Actor is not allowed to perform this transition' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 409, description: 'Illegal transition or payment required' })
  transitionStatus(
    @CurrentUser() user: PublicActor,
    @Param('id', { schema: uuidSchema }) orderId: string,
    @Body({ schema: updateOrderStatusSchema }) body: UpdateOrderStatusInput,
  ): Promise<OrderResponse> {
    return this.orders.transitionStatus(user, orderId, body);
  }
}
