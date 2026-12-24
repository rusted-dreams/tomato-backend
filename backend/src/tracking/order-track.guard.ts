import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { PublicActor } from '../actors/actors.repository.js';
import { restaurants, riders } from '../actors/actors.schema.js';
import type { Database } from '../db/database.js';
import { orders } from '../orders/orders.schema.js';

const uuidSchema = z.uuid();

// Check ownership in a guard so 403/404 are returned as JSON before @Sse flushes 200 headers.
@Injectable()
export class OrderTrackGuard implements CanActivate {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      params: { id?: string };
      user?: PublicActor;
    }>();
    const user = req.user;
    if (!user) return false;

    const parsed = uuidSchema.safeParse(req.params.id);
    if (!parsed.success) {
      return true; // Let the route's Zod Param pipe return a 400 validation error.
    }

    const [row] = await this.db
      .select({
        customerId: orders.customerId,
        restaurantOwnerActorId: restaurants.ownerActorId,
        assignedRiderActorId: riders.actorId,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .leftJoin(riders, eq(orders.assignedRiderId, riders.id))
      .where(eq(orders.id, parsed.data))
      .limit(1);

    if (!row) {
      throw new NotFoundException('Order not found');
    }

    const allowed =
      user.role === 'admin' ||
      user.id === row.customerId ||
      user.id === row.restaurantOwnerActorId ||
      (row.assignedRiderActorId !== null &&
        user.id === row.assignedRiderActorId);

    if (!allowed) {
      throw new ForbiddenException('You do not have access to track this order');
    }

    return true;
  }
}
