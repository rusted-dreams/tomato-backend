import { Module } from '@nestjs/common';
import { ActorsModule } from '../actors/actors.module.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import './auth.types.js';

@Module({
  imports: [ActorsModule],
  providers: [JwtAuthProvider],
})
export class AuthModule {}
