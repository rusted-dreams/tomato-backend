import { isBatchCompatible } from './batching.js';

describe('isBatchCompatible', () => {
  const base = {
    restaurant: { lat: 12.9716, lng: 77.5946 },
    delivery: { lat: 12.985, lng: 77.605 },
  };

  it('allows batching nearby pickups and dropoffs on a shared route', () => {
    const nearby = {
      restaurant: { lat: 12.974, lng: 77.596 },
      delivery: { lat: 12.988, lng: 77.608 },
    };
    expect(isBatchCompatible(nearby, base)).toBe(true);
  });

  it('rejects batching when restaurant or dropoff is too far apart', () => {
    const farPickup = {
      restaurant: { lat: 13.02, lng: 77.5946 },
      delivery: base.delivery,
    };
    const farDropoff = {
      restaurant: base.restaurant,
      delivery: { lat: 13.05, lng: 77.605 },
    };
    expect(isBatchCompatible(farPickup, base)).toBe(false);
    expect(isBatchCompatible(farDropoff, base)).toBe(false);
  });
});
