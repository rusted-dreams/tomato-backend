import { z } from 'zod';

// Redis GEO uses a narrower latitude range than geographic coordinates.
export const MAX_GEO_LATITUDE = 85.05112878;

export const geoPointSchema = z.object({
  lat: z.number().min(-MAX_GEO_LATITUDE).max(MAX_GEO_LATITUDE),
  lng: z.number().min(-180).max(180),
});
