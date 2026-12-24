import { hashCreateOrderRequest, normalizeOrderItems } from './orders.schemas.js';

const itemA = '11111111-1111-4111-8111-111111111111';
const itemB = '22222222-2222-4222-8222-222222222222';
const restId = '33333333-3333-4333-8333-333333333333';

describe('orders.schemas', () => {
  it('normalizes duplicate and differently ordered items consistently', () => {
    const first = normalizeOrderItems([
      { menu_item_id: itemB, quantity: 1 },
      { menu_item_id: itemA, quantity: 2 },
      { menu_item_id: itemB, quantity: 2 },
    ]);
    const second = normalizeOrderItems([
      { menu_item_id: itemA, quantity: 2 },
      { menu_item_id: itemB, quantity: 3 },
    ]);
    expect(first).toEqual(second);
  });

  it('produces the same hash for equivalent payloads and different hash for changed quantity', () => {
    const base = {
      restaurant_id: restId,
      items: [
        { menu_item_id: itemA, quantity: 1 },
        { menu_item_id: itemB, quantity: 2 },
      ],
      delivery: { lat: 12.9716, lng: 77.5946 },
    };
    const reordered = {
      restaurant_id: restId,
      items: [
        { menu_item_id: itemB, quantity: 2 },
        { menu_item_id: itemA, quantity: 1 },
      ],
      delivery: { lat: 12.9716, lng: 77.5946, address: undefined },
    };
    const changed = {
      ...base,
      items: [{ menu_item_id: itemA, quantity: 9 }],
    };

    expect(hashCreateOrderRequest(base)).toBe(hashCreateOrderRequest(reordered));
    expect(hashCreateOrderRequest(base)).not.toBe(hashCreateOrderRequest(changed));
  });
});
