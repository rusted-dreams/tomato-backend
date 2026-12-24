import { Policy, type PolicyBefore } from '@nestjs/authorization';
import type { PublicActor } from '../actors/actors.repository.js';

export interface OrderAccessTarget {
  customerId: string;
  restaurantOwnerActorId: string;
  assignedRiderActorId: string | null;
}

@Policy()
export class OrderPolicy implements PolicyBefore<PublicActor> {
  before(user: PublicActor | null): boolean | undefined {
    if (user?.role === 'admin') {
      return true;
    }
    return undefined;
  }

  create(user: PublicActor | null): boolean {
    return user?.role === 'customer';
  }

  view(user: PublicActor, target: OrderAccessTarget): boolean {
    if (user.id === target.customerId) return true;
    if (user.id === target.restaurantOwnerActorId) return true;
    if (target.assignedRiderActorId && user.id === target.assignedRiderActorId) {
      return true;
    }
    return false;
  }
}
