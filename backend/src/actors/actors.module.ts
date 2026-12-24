import { Module } from '@nestjs/common';
import { ActorsRepository } from './actors.repository.js';

@Module({
  providers: [ActorsRepository],
  exports: [ActorsRepository],
})
export class ActorsModule {}
