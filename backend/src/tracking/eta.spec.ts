import {
  estimateEtaSeconds,
  estimateRouteEtas,
  haversineMeters,
} from './eta.js';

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

  it('includes earlier dropoffs and their service time, without repeating a shared pickup', () => {
    const order = {
      orderId: 'first',
      orderStatus: 'READY',
      restaurantId: 'same',
      restaurantLocation: restaurant,
      deliveryLocation: delivery,
    };
    const second = {
      ...order,
      orderId: 'second',
      deliveryLocation: restaurant,
    };
    const etas = estimateRouteEtas([order, second], restaurant, 1, 10);
    expect(etas.get('first')).toBe(111);
    expect(etas.get('second')).toBe(402);
    expect(estimateRouteEtas([second], restaurant, 1, 10).get('second')).toBe(
      0,
    );
    expect(
      estimateRouteEtas([order, second], null, 1, 10).get('second'),
    ).toBeNull();
  });

  it('visits outstanding pickups and skips completed ones', () => {
    const first = {
      orderId: 'first',
      orderStatus: 'PICKED_UP',
      restaurantId: 'one',
      restaurantLocation: rider,
      deliveryLocation: restaurant,
    };
    const second = {
      ...first,
      orderId: 'second',
      orderStatus: 'READY',
      restaurantId: 'two',
      restaurantLocation: delivery,
    };
    const etas = estimateRouteEtas([first, second], restaurant, 1, 10);
    expect(etas.get('first')).toBe(402);
    expect(etas.get('second')).toBe(582);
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
