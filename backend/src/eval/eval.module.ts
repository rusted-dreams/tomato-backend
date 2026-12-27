import { Module } from '@nestjs/common';
import { RidersModule } from '../riders/riders.module.js';
import { EvalController } from './eval.controller.js';
import { EvalService } from './eval.service.js';

@Module({
  imports: [RidersModule],
  controllers: [EvalController],
  providers: [EvalService],
})
export class EvalModule {}
