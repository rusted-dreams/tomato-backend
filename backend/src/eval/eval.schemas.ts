import { z } from 'zod';
import { geoPointSchema } from '../riders/geo.js';

export const createEvalActorsSchema = z.object({
  riders: z.number().int().min(0).max(500),
  restaurants: z.number().int().min(0).max(200),
  customers: z.number().int().min(0).max(1000),
  near: geoPointSchema,
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

export type CreateEvalActorsInput = z.infer<typeof createEvalActorsSchema>;

export interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}
