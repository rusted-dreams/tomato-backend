import { OrderPolicy } from './order.policy.js';

describe('OrderPolicy', () => {
  const policy = new OrderPolicy();
  const target = {
    customerId: 'cust-1',
    restaurantOwnerActorId: 'rest-owner-1',
    assignedRiderActorId: 'rider-actor-1',
  };

  it('allows only customers to create orders (plus admin via before)', () => {
    expect(policy.create({ id: 'c', role: 'customer', name: 'C', email: null })).toBe(true);
    expect(policy.create({ id: 'r', role: 'rider', name: 'R', email: null })).toBe(false);
    expect(policy.create({ id: 'rs', role: 'restaurant', name: 'RS', email: null })).toBe(false);
    expect(policy.before({ id: 'a', role: 'admin', name: 'A', email: null })).toBe(true);
  });

  it('allows owner customer, restaurant owner, and assigned rider to view', () => {
    expect(policy.view({ id: 'cust-1', role: 'customer', name: '', email: null }, target)).toBe(true);
    expect(policy.view({ id: 'rest-owner-1', role: 'restaurant', name: '', email: null }, target)).toBe(true);
    expect(policy.view({ id: 'rider-actor-1', role: 'rider', name: '', email: null }, target)).toBe(true);
    expect(policy.view({ id: 'other-cust', role: 'customer', name: '', email: null }, target)).toBe(false);
  });
});
