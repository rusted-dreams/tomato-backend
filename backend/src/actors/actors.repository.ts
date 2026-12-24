import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { actors, type ActorRole } from './actors.schema.js';

export interface PublicActor {
  id: string;
  role: ActorRole;
  name: string;
  email: string | null;
}

@Injectable()
export class ActorsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async findById(id: string): Promise<PublicActor | null> {
    const [row] = await this.db
      .select({
        id: actors.id,
        role: actors.role,
        name: actors.name,
        email: actors.email,
      })
      .from(actors)
      .where(eq(actors.id, id))
      .limit(1);

    return row ?? null;
  }
}
