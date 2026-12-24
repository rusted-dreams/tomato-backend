import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { OrderStatus, PaymentStatus } from './orders.schema.js';

export const createOrderSchema = z.object({
  restaurant_id: z.uuid(),
  items: z
    .array(
      z.object({
        menu_item_id: z.uuid(),
        quantity: z.number().int().min(1).max(50),
      }),
    )
    .min(1)
    .max(50),
  delivery: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    address: z.string().trim().min(1).max(300).optional(),
  }),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const updateOrderStatusSchema = z.object({
  status: z.enum([
    'ACCEPTED',
    'READY',
    'PICKED_UP',
    'DELIVERED',
    'CANCELLED',
  ]),
  reason: z.string().trim().min(1).max(300).optional(),
});

export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;

export interface OrderResponse {
  id: string;
  customer_id: string;
  restaurant_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  currency: string;
  delivery: {
    lat: number;
    lng: number;
    address: string | null;
  };
  assigned_rider_id: string | null;
  eta_seconds: number | null;
  eta_updated_at: string | null;
  items: Array<{
    menu_item_id: string | null;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  placed_at: string;
  accepted_at: string | null;
  ready_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

/** Combine duplicate menu_item_id lines and sort so key order never affects idempotency checks. */
export function normalizeOrderItems(
  items: CreateOrderInput['items'],
): Array<{ menu_item_id: string; quantity: number }> {
  const byId = new Map<string, number>();
  for (const item of items) {
    byId.set(
      item.menu_item_id,
      (byId.get(item.menu_item_id) ?? 0) + item.quantity,
    );
  }
  return Array.from(byId.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([menu_item_id, quantity]) => ({ menu_item_id, quantity }));
}

export function hashCreateOrderRequest(input: CreateOrderInput): string {
  const canonical = {
    restaurant_id: input.restaurant_id,
    items: normalizeOrderItems(input.items),
    delivery: {
      lat: input.delivery.lat,
      lng: input.delivery.lng,
      address: input.delivery.address ?? null,
    },
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
