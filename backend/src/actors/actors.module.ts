import { Module } from '@nestjs/common';
import { ActorsController } from './actors.controller.js';
import { ActorsRepository } from './actors.repository.js';

@Module({
  controllers: [ActorsController],
  providers: [ActorsRepository],
  exports: [ActorsRepository],
})
export class ActorsModule {}
