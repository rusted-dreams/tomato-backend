const EARTH_RADIUS_METERS = 6_371_000;

export interface LatLng {
  lat: number;
  lng: number;
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

const BATCH_EXTRA_STOP_ETA_SECONDS = 180;

export interface RouteOrder {
  orderId: string;
  restaurantId: string;
  orderStatus: string;
  restaurantLocation: LatLng;
  deliveryLocation: LatLng;
}

// Pick up the remaining meals together, then deliver in assignment order.
// Count a shared restaurant only once and never expose another order's stops.
export function estimateRouteEtas(
  route: RouteOrder[],
  riderLocation: LatLng | null,
  roadFactor: number,
  avgSpeedMps: number,
): Map<string, number | null> {
  const estimates = new Map<string, number | null>();
  if (route.length === 1) {
    const [order] = route;
    estimates.set(
      order.orderId,
      estimateEtaSeconds({
        ...order,
        riderLocation,
        roadFactor,
        avgSpeedMps,
      }),
    );
    return estimates;
  }
  if (!riderLocation || avgSpeedMps <= 0 || roadFactor <= 0) {
    return new Map(route.map((order) => [order.orderId, null]));
  }

  const pickups = new Map<string, LatLng>();
  for (const order of route) {
    if (order.orderStatus === 'READY') {
      pickups.set(order.restaurantId, order.restaurantLocation);
    }
  }

  let position = riderLocation;
  let seconds = 0;
  // The first pickup is part of the base trip unless the rider already
  // carries a meal. Every additional stop includes time for handoff.
  let extraStop = route.some(
    (order) =>
      order.orderStatus === 'PICKED_UP' && !pickups.has(order.restaurantId),
  );
  for (const pickup of pickups.values()) {
    seconds += (haversineMeters(position, pickup) * roadFactor) / avgSpeedMps;
    if (extraStop) seconds += BATCH_EXTRA_STOP_ETA_SECONDS;
    position = pickup;
    extraStop = true;
  }
  for (const order of route) {
    if (order.orderStatus !== 'READY' && order.orderStatus !== 'PICKED_UP') {
      estimates.set(order.orderId, null);
      continue;
    }
    seconds +=
      (haversineMeters(position, order.deliveryLocation) * roadFactor) /
      avgSpeedMps;
    estimates.set(order.orderId, Math.round(seconds));
    seconds += BATCH_EXTRA_STOP_ETA_SECONDS;
    position = order.deliveryLocation;
  }
  return estimates;
}

export function estimateEtaSeconds(params: {
  orderStatus: string;
  riderLocation: LatLng | null;
  restaurantLocation: LatLng;
  deliveryLocation: LatLng;
  roadFactor: number;
  avgSpeedMps: number;
}): number | null {
  const {
    orderStatus,
    riderLocation,
    restaurantLocation,
    deliveryLocation,
    roadFactor,
    avgSpeedMps,
  } = params;

  if (orderStatus === 'DELIVERED' || orderStatus === 'CANCELLED') {
    return null;
  }
  if (!riderLocation || avgSpeedMps <= 0 || roadFactor <= 0) {
    return null;
  }

  let straightMeters: number;
  if (orderStatus === 'PICKED_UP') {
    straightMeters = haversineMeters(riderLocation, deliveryLocation);
  } else {
    straightMeters =
      haversineMeters(riderLocation, restaurantLocation) +
      haversineMeters(restaurantLocation, deliveryLocation);
  }

  const roadMeters = straightMeters * roadFactor;
  return Math.max(0, Math.round(roadMeters / avgSpeedMps));
}
