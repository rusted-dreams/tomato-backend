import type { ConfigService } from '@nestjs/config';
import { afterEach, vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { SupportToolsService } from './support-tools.service.js';
import { SupportService } from './support.service.js';

type Provider = 'openai' | 'gemini';
const user = {
  id: 'c-1',
  role: 'customer',
  name: 'Alice',
  email: null,
} as const;
const orderId = 'o-1';

function setup(provider?: Provider) {
  const tools = {
    runTool: vi.fn().mockResolvedValue({ order_id: orderId, status: 'READY' }),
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
  };
  const settings: Record<string, string | undefined> = {
    AI_PROVIDER: provider,
    OPENAI_API_KEY: provider === 'openai' ? 'mock' : undefined,
    GEMINI_API_KEY: provider === 'gemini' ? 'mock' : undefined,
  };
  const config = {
    get: (key: string) => settings[key],
  } as unknown as ConfigService<EnvConfig, true>;

  const service = new SupportService(
    tools as unknown as SupportToolsService,
    config,
  );
  const ask = (question = 'Why is my order late?') =>
    service.ask(user, orderId, question);
  return { tools, ask };
}

function mockProvider(provider: Provider, text: string, tool?: string) {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  if (tool) {
    const args = { order_id: 'another-order' };
    const call = {
      id: 'call-1',
      type: 'function',
      function: { name: tool, arguments: JSON.stringify(args) },
    };
    const message = { role: 'assistant', content: null, tool_calls: [call] };
    const parts = [{ functionCall: { name: tool, args } }];
    request.mockResolvedValueOnce(
      Response.json(
        provider === 'openai'
          ? { choices: [{ message }] }
          : { candidates: [{ content: { parts } }] },
      ),
    );
  }
  request.mockResolvedValueOnce(
    Response.json(
      provider === 'openai'
        ? { choices: [{ message: { content: text } }] }
        : { candidates: [{ content: { parts: [{ text }] } }] },
    ),
  );
}

describe('SupportService', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns grounded fallback answer using real tool data when no AI key is configured', async () => {
    const { ask, tools } = setup();
    const res = await ask();

    expect(res.status).toBe('READY');
    expect(res.delay_reason).toBe('OFFER_TIMEOUT_RETRY');
    expect(res.grounded_by).toBe('fallback');
    expect(res.answer).toContain('READY');
    expect(tools.assertCanAccessOrder).toHaveBeenCalledTimes(1);
  });

  it('checks ownership before any provider or order data access', async () => {
    const { tools, ask } = setup('openai');
    tools.assertCanAccessOrder.mockRejectedValue(new Error('Forbidden'));
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await expect(ask()).rejects.toThrow('Forbidden');
    expect(request).not.toHaveBeenCalled();
    expect(tools.getOrderStatus).not.toHaveBeenCalled();
  });

  it.each(['DELIVERED', 'CANCELLED'])(
    'omits stale ETA data for a %s order even when the rider is online',
    async (status) => {
      const { ask, tools } = setup();
      tools.getOrderStatus.mockResolvedValue({
        status,
        assigned_rider_id: 'r-1',
        eta_seconds: 174,
      });
      tools.getRiderPresence.mockResolvedValue({
        online: true,
        eta_seconds: 174,
      });

      const res = await ask('When will it arrive?');
      expect(res.eta_seconds).toBeNull();
      expect(res.evidence.order.eta_seconds).toBeNull();
      expect(res.evidence.rider_presence.eta_seconds).toBeNull();
      expect(res.answer).toContain(status);
      expect(res.answer).not.toMatch(/ETA|174/);
    },
  );

  describe.each(['openai', 'gemini'] as const)('%s', (provider) => {
    it.each([
      ['Your order has been delivered.', undefined],
      ['STATUS', undefined],
      ['STATUS', 'getOrderTimeline'],
      [
        'READY, but the rider has already delivered your order.',
        'getOrderStatus',
      ],
      ['DELAY: Your order was cancelled.', 'getOrderStatus'],
    ] as const)('falls back for %s with tool %s', async (text, tool) => {
      const { ask } = setup(provider);
      mockProvider(provider, text, tool);
      const res = await ask();
      expect(res.grounded_by).toBe('fallback');
      expect(res.provider).toBeNull();
      expect(res.answer).toContain('READY');
      expect(res.answer).not.toMatch(/delivered|cancelled/i);
    });

    it('uses authorized tools and renders the delay from server evidence', async () => {
      const { ask, tools } = setup(provider);
      mockProvider(provider, 'DELAY', 'getOrderStatus');
      const res = await ask();
      expect(tools.runTool).toHaveBeenCalledExactlyOnceWith(
        'getOrderStatus',
        user,
        orderId,
      );
      expect(res.grounded_by).toBe('llm');
      expect(res.provider).toBe(provider);
      expect(res.tool_calls_used).toEqual(['getOrderStatus']);
      expect(res.answer.startsWith(res.delay_summary)).toBe(true);
      expect(res.answer).toContain('READY');
    });

    it('renders the ETA from evidence when the provider selects ETA', async () => {
      const { ask, tools } = setup(provider);
      mockProvider(provider, 'ETA', 'getOrderStatus');
      tools.getOrderStatus.mockResolvedValue({
        status: 'PICKED_UP',
        assigned_rider_id: 'r-1',
        eta_seconds: 240,
      });
      tools.getRiderPresence.mockResolvedValue({ online: true });
      const res = await ask('When will it arrive?');
      expect(res.grounded_by).toBe('llm');
      expect(res.eta_seconds).toBe(240);
      expect(res.answer).toMatch(/^Current ETA.*240s.*PICKED_UP/);
    });

    it('uses the latest order state when it changes during the provider call', async () => {
      const { ask, tools } = setup(provider);
      mockProvider(provider, 'STATUS', 'getOrderStatus');
      tools.runTool.mockImplementationOnce(async () => {
        tools.getOrderStatus.mockResolvedValue({
          status: 'DELIVERED',
          payment_status: 'SUCCEEDED',
        });
        return { status: 'READY' };
      });
      const res = await ask('Where is my order?');
      expect(res.status).toBe('DELIVERED');
      expect(res.answer).toContain('DELIVERED');
      expect(res.answer).not.toContain('READY');
      expect(res.evidence.order.status).toBe(res.status);
    });
  });
});
