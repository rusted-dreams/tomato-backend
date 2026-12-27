import { Module } from '@nestjs/common';
import { SupportToolsService } from './support-tools.service.js';
import { SupportController } from './support.controller.js';
import { SupportService } from './support.service.js';

@Module({
  controllers: [SupportController],
  providers: [SupportToolsService, SupportService],
})
export class SupportModule {}
