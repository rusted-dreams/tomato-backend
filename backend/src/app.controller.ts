import { Controller, Get } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AppService, type ApiInfoResponse } from './app.service.js';

@ApiTags('info')
@Public()
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @ApiOperation({ summary: 'API welcome message, status, docs links, and endpoint overview' })
  @ApiResponse({ status: 200, description: 'Service overview and quick-start notes' })
  getInfo(): ApiInfoResponse {
    return this.appService.getInfo();
  }
}
