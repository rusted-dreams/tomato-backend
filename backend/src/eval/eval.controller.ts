import { Body, Controller, Post } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  createEvalActorsSchema,
  type CreateEvalActorsInput,
  type EvalActorsResponse,
} from './eval.schemas.js';
import { EvalService } from './eval.service.js';

@ApiTags('eval')
@Public()
@Controller('api/eval')
export class EvalController {
  constructor(private readonly evalService: EvalService) {}

  @Post('actors')
  @ApiOperation({
    summary: 'Create synthetic actors and JWTs for evaluation (env-gated)',
  })
  @ApiResponse({ status: 201, description: 'Synthetic actors created' })
  @ApiResponse({ status: 404, description: 'Eval hooks are disabled' })
  createActors(
    @Body({ schema: createEvalActorsSchema }) body: CreateEvalActorsInput,
  ): Promise<EvalActorsResponse> {
    return this.evalService.createActors(body);
  }
}
