import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  paymentWebhookSchema,
  type PaymentWebhookInput,
} from './payments.schemas.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('payments')
@Public()
@Controller('api/payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Process a signed payment provider webhook' })
  @ApiHeader({
    name: 'X-Signature',
    required: true,
    description: 't=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>',
  })
  @ApiResponse({ status: 200, description: 'Webhook verified and processed' })
  @ApiResponse({ status: 400, description: 'Invalid payload or amount mismatch' })
  @ApiResponse({ status: 401, description: 'Missing, forged, or expired signature' })
  @ApiResponse({ status: 409, description: 'Replayed webhook event' })
  handleWebhook(
    @Headers('x-signature') signatureHeader: string | undefined,
    @Req() req: RawBodyRequest<Request>,
    @Body({ schema: paymentWebhookSchema }) body: PaymentWebhookInput,
  ) {
    return this.payments.handleWebhook({
      signatureHeader,
      rawBody: req.rawBody,
      payload: body,
    });
  }
}
