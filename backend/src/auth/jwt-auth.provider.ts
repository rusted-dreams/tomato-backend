import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import {
  ActorsRepository,
  type PublicActor,
} from '../actors/actors.repository.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<PublicActor> {
  constructor(
    private readonly actors: ActorsRepository,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this, { order: 0 });
  }

  // Reload the actor on every request so deleted accounts and role changes apply immediately.
  async validate({ sub }: JwtClaims): Promise<PublicActor | null> {
    if (!sub || !UUID_REGEX.test(sub)) {
      return null;
    }
    return this.actors.findById(sub);
  }
}
