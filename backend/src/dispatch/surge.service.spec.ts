import { computeSurge } from './surge.service.js';

describe('computeSurge', () => {
  it('stays at 1.0x when supply meets demand', () => {
    const s = computeSurge(4, 10, 5000);
    expect(s.surge_multiplier).toBe(1.0);
    expect(s.effective_radius_meters).toBe(5000);
  });

  it('scales multiplier and effective dispatch radius under high demand', () => {
    const mild = computeSurge(6, 5, 5000);
    expect(mild.surge_multiplier).toBe(1.25);
    expect(mild.effective_radius_meters).toBe(5500);

    const high = computeSurge(10, 5, 5000);
    expect(high.surge_multiplier).toBe(1.5);
    expect(high.effective_radius_meters).toBe(6250);

    const peak = computeSurge(20, 4, 5000);
    expect(peak.surge_multiplier).toBe(2.0);
    expect(peak.effective_radius_meters).toBe(7500);
  });
});
