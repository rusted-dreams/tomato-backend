import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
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
import { SupportService } from './support.service.js';

const askSupportSchema = z.object({
  order_id: z.uuid(),
  question: z.string().trim().min(1).max(500),
});

type AskSupportInput = z.infer<typeof askSupportSchema>;

@ApiTags('support')
@ApiBearerAuth()
@Controller('api/support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post('ask')
  @HttpCode(HttpStatus.OK)
  @Can.Anyone()
  @ApiOperation({
    summary: 'Answer order questions from real data via read-only tools',
  })
  @ApiResponse({ status: 200, description: 'Grounded answer and delay classification' })
  @ApiResponse({ status: 403, description: 'Caller does not have access to this order' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  ask(
    @CurrentUser() user: PublicActor,
    @Body({ schema: askSupportSchema }) body: AskSupportInput,
  ) {
    return this.support.ask(user, body.order_id, body.question);
  }
}
