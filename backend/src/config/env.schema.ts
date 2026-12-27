import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (v) => v.startsWith('postgres://') || v.startsWith('postgresql://'),
      'DATABASE_URL must be a postgres:// or postgresql:// connection string',
    ),
  REDIS_URL: z
    .string()
    .min(1)
    .refine(
      (v) => v.startsWith('redis://') || v.startsWith('rediss://'),
      'REDIS_URL must be a redis:// or rediss:// connection string',
    ),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().min(1).default('1d'),

  PAYMENT_WEBHOOK_SECRET: z.string().min(1),
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(300),

  ENABLE_EVAL_HOOKS: z.stringbool().default(false),

  DISPATCH_RADIUS_METERS: z.coerce.number().positive().default(5000),
  DISPATCH_OFFER_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().positive().default(60),
  DISPATCH_WORKER_POLL_MS: z.coerce.number().int().positive().default(500),

  ETA_ROAD_FACTOR: z.coerce.number().positive().default(1.3),
  ETA_AVG_SPEED_MPS: z.coerce.number().positive().default(7.5),

  RATE_LIMIT_MAX_PER_MIN: z.coerce.number().int().positive().default(120),
  CORS_ORIGINS: z.string().optional(),

  CURRENCY_CODE: z.string().length(3).default('INR'),

  AI_PROVIDER: z.string().optional(),
  AI_MODEL: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),

  OBSERVE_APP_KEY: z.string().optional(),
  OBSERVE_APP_SECRET: z.string().optional(),
});

export type EnvConfig = z.infer<typeof envSchema>;
