import { z } from 'zod';

export const paymentWebhookSchema = z.object({
  id: z.string().trim().min(1).max(200),
  type: z.string().trim().min(1).max(100),
  data: z.object({
    order_id: z.uuid(),
    amount: z.number().int().min(0),
  }),
});

export type PaymentWebhookInput = z.infer<typeof paymentWebhookSchema>;
