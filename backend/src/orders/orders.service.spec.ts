import { ForbiddenException } from '@nestjs/common';
import type { AuthorizationService } from '@nestjs/authorization';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import type { TrackingService } from '../tracking/tracking.service.js';
import { OrderPolicy } from './order.policy.js';
import { OrdersService } from './orders.service.js';

describe('Order status visibility', () => {
  it.each(['ACCEPTED', 'DELIVERED', 'CANCELLED'] as const)(
    'checks order access before explaining a request for %s',
    async (status) => {
      const user = {
        id: 'other',
        role: 'customer' as const,
        name: 'Other',
        email: null,
      };
      const tx = {
        select: vi.fn().mockReturnThis(),
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        for: vi.fn().mockReturnThis(),
        limit: vi
          .fn()
          .mockResolvedValueOnce([
            { status: 'PLACED', customerId: 'owner', assignedRiderId: null },
          ])
          .mockResolvedValueOnce([{ ownerActorId: 'restaurant' }]),
      };
      const authorize = vi
        .fn()
        .mockRejectedValue(new ForbiddenException('Access denied'));
      const orders = new OrdersService(
        {
          transaction: (run: (db: typeof tx) => unknown) => run(tx),
        } as unknown as Database,
        { authorize } as unknown as AuthorizationService,
        {} as ConfigService<EnvConfig, true>,
        {} as TrackingService,
      );
      await expect(
        orders.transitionStatus(user, 'order', { status }),
      ).rejects.toThrow('Access denied');
      expect(authorize).toHaveBeenCalledWith(OrderPolicy, 'view', user, {
        customerId: 'owner',
        restaurantOwnerActorId: 'restaurant',
        assignedRiderActorId: null,
      });
    },
  );
});
