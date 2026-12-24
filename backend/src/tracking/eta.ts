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
