import { estimateEtaSeconds, haversineMeters } from './eta.js';

describe('ETA calculation', () => {
  const restaurant = { lat: 12.9716, lng: 77.5946 };
  const delivery = { lat: 12.9816, lng: 77.5946 }; // ~1.11 km north
  const rider = { lat: 12.9616, lng: 77.5946 }; // ~1.11 km south of restaurant

  it('computes reasonable haversine distance (~1.11 km per 0.01 deg lat)', () => {
    const d = haversineMeters(restaurant, delivery);
    expect(d).toBeGreaterThan(1050);
    expect(d).toBeLessThan(1150);
  });

  it('uses rider -> restaurant -> delivery before pickup, and rider -> delivery after pickup', () => {
    const prePickup = estimateEtaSeconds({
      orderStatus: 'READY',
      riderLocation: rider,
      restaurantLocation: restaurant,
      deliveryLocation: delivery,
      roadFactor: 1.3,
      avgSpeedMps: 7.5,
    });

    const postPickup = estimateEtaSeconds({
      orderStatus: 'PICKED_UP',
      riderLocation: restaurant,
      restaurantLocation: restaurant,
      deliveryLocation: delivery,
      roadFactor: 1.3,
      avgSpeedMps: 7.5,
    });

    expect(prePickup).not.toBeNull();
    expect(postPickup).not.toBeNull();
    expect(prePickup!).toBeGreaterThan(postPickup!);
  });

  it('returns null ETA when rider location is missing or order is terminal', () => {
    expect(
      estimateEtaSeconds({
        orderStatus: 'READY',
        riderLocation: null,
        restaurantLocation: restaurant,
        deliveryLocation: delivery,
        roadFactor: 1.3,
        avgSpeedMps: 7.5,
      }),
    ).toBeNull();

    expect(
      estimateEtaSeconds({
        orderStatus: 'DELIVERED',
        riderLocation: delivery,
        restaurantLocation: restaurant,
        deliveryLocation: delivery,
        roadFactor: 1.3,
        avgSpeedMps: 7.5,
      }),
    ).toBeNull();
  });
});
