import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { SupportToolsService } from './support-tools.service.js';
import { SupportService } from './support.service.js';

describe('SupportService', () => {
  it('returns grounded fallback answer using real tool data when no AI key is configured', async () => {
    const tools = {
      assertCanAccessOrder: vi.fn().mockResolvedValue(undefined),
      getOrderStatus: vi.fn().mockResolvedValue({
        order_id: 'o-1',
        status: 'READY',
        payment_status: 'SUCCEEDED',
        total: 25000,
        currency: 'INR',
        assigned_rider_id: null,
        eta_seconds: null,
        placed_at: '2026-12-24T10:00:00Z',
        accepted_at: '2026-12-24T10:01:00Z',
        ready_at: '2026-12-24T10:10:00Z',
        picked_up_at: null,
        delivered_at: null,
        cancelled_at: null,
        cancel_reason: null,
      }),
      getOrderTimeline: vi.fn().mockResolvedValue([]),
      getDispatchState: vi.fn().mockResolvedValue({
        has_active_assignment: false,
        pending_offer_count: 0,
        expired_offer_count: 1,
        cancelled_offer_count: 0,
        active_job_status: 'PENDING',
        active_job_attempt: 1,
        active_job_last_error: null,
      }),
      getRiderPresence: vi.fn().mockResolvedValue({
        assigned: false,
        rider_id: null,
        online: false,
        location_stale: true,
        last_ping_age_seconds: null,
        eta_seconds: null,
      }),
    } as unknown as SupportToolsService;

    const config = {
      get: vi.fn().mockReturnValue(undefined),
    } as unknown as ConfigService<EnvConfig, true>;

    const service = new SupportService(tools, config);
    const res = await service.ask(
      { id: 'c-1', role: 'customer', name: 'Alice', email: null },
      'o-1',
      'Why is my order late?',
    );

    expect(res.status).toBe('READY');
    expect(res.delay_reason).toBe('OFFER_TIMEOUT_RETRY');
    expect(res.grounded_by).toBe('fallback');
    expect(res.answer).toContain('READY');
    expect(tools.assertCanAccessOrder).toHaveBeenCalledTimes(1);
  });
});
