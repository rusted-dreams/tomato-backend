import { haversineMeters, type LatLng } from '../tracking/eta.js';

export const BATCH_MAX_PICKUP_DISTANCE_METERS = 1500;
export const BATCH_MAX_DROPOFF_DISTANCE_METERS = 2000;
export const BATCH_EXTRA_STOP_ETA_SECONDS = 180;

export interface OrderRoutePoints {
  restaurant: LatLng;
  delivery: LatLng;
}

export function isBatchCompatible(
  candidate: OrderRoutePoints,
  existing: OrderRoutePoints,
  maxPickupMeters = BATCH_MAX_PICKUP_DISTANCE_METERS,
  maxDropoffMeters = BATCH_MAX_DROPOFF_DISTANCE_METERS,
): boolean {
  const pickupGap = haversineMeters(candidate.restaurant, existing.restaurant);
  const dropoffGap = haversineMeters(candidate.delivery, existing.delivery);
  return pickupGap <= maxPickupMeters && dropoffGap <= maxDropoffMeters;
}
