import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import {
  actors,
  menuItems,
  restaurants,
  type ActorRole,
} from './actors.schema.js';

export interface PublicActor {
  id: string;
  role: ActorRole;
  name: string;
  email: string | null;
}

export interface RestaurantMenu {
  id: string;
  name: string;
  lat: number;
  lng: number;
  items: Array<{
    id: string;
    name: string;
    price_minor: number;
  }>;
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

  async findRestaurantWithMenu(
    restaurantId: string,
  ): Promise<RestaurantMenu | null> {
    const [restaurant] = await this.db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        lat: restaurants.lat,
        lng: restaurants.lng,
      })
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1);

    if (!restaurant) {
      return null;
    }

    const items = await this.db
      .select({
        id: menuItems.id,
        name: menuItems.name,
        price_minor: menuItems.priceMinor,
      })
      .from(menuItems)
      .where(
        and(
          eq(menuItems.restaurantId, restaurantId),
          eq(menuItems.available, true),
        ),
      );

    return {
      ...restaurant,
      items,
    };
  }
}
