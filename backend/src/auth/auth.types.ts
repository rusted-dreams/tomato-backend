import type { PublicActor } from '../actors/actors.repository.js';

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: PublicActor;
    refreshTokens: false;
  }
}
