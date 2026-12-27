import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PublicActor } from '../actors/actors.repository.js';
import type { EnvConfig } from '../config/env.schema.js';
import {
  classifyDelayReason,
  type DelayReasonCode,
} from './delay-classifier.js';
import {
  SupportToolsService,
  type SupportToolName,
} from './support-tools.service.js';

export interface SupportAskResponse {
  order_id: string;
  status: string;
  eta_seconds: number | null;
  delay_reason: DelayReasonCode;
  delay_summary: string;
  answer: string;
  tool_calls_used: SupportToolName[];
  grounded_by: 'llm' | 'fallback';
  provider: 'openai' | 'gemini' | null;
  evidence: {
    order: Awaited<ReturnType<SupportToolsService['getOrderStatus']>>;
    timeline: Awaited<ReturnType<SupportToolsService['getOrderTimeline']>>;
    dispatch: Awaited<ReturnType<SupportToolsService['getDispatchState']>>;
    rider_presence: Awaited<ReturnType<SupportToolsService['getRiderPresence']>>;
  };
}

const TOOL_NAMES: SupportToolName[] = [
  'getOrderStatus',
  'getOrderTimeline',
  'getDispatchState',
  'getRiderPresence',
];

const SYSTEM_PROMPT = [
  'You are Tomato customer support assistant.',
  'Answer strictly using facts returned by the provided tools.',
  'Never invent an order status, rider location, ETA, or delay reason.',
  'If a fact is missing or null, state clearly that it is currently unavailable/unknown.',
  'Keep the answer concise and helpful (2-4 sentences).',
].join(' ');

@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    private readonly tools: SupportToolsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async ask(
    user: PublicActor,
    orderId: string,
    question: string,
  ): Promise<SupportAskResponse> {
    await this.tools.assertCanAccessOrder(user, orderId);

    const [order, timeline, dispatch, riderPresence] = await Promise.all([
      this.tools.getOrderStatus(orderId),
      this.tools.getOrderTimeline(orderId),
      this.tools.getDispatchState(orderId),
      this.tools.getRiderPresence(orderId),
    ]);

    const delay = classifyDelayReason({
      status: order.status,
      paymentStatus: order.payment_status,
      placedAt: order.placed_at,
      acceptedAt: order.accepted_at,
      readyAt: order.ready_at,
      assignedRiderId: order.assigned_rider_id,
      pendingOfferCount: dispatch.pending_offer_count,
      expiredOfferCount: dispatch.expired_offer_count,
      activeJobStatus: dispatch.active_job_status,
      activeJobLastError: dispatch.active_job_last_error,
      riderOnline: riderPresence.online,
      lastPingAgeSeconds: riderPresence.last_ping_age_seconds,
    });

    const llmResult = await this.tryLlmWithTools(
      user,
      orderId,
      question,
      delay.code,
    );

    const etaSeconds = riderPresence.online ? order.eta_seconds : null;
    const answer =
      llmResult?.answer ??
      this.buildFallbackAnswer(order.status, etaSeconds, delay.summary);

    return {
      order_id: orderId,
      status: order.status,
      eta_seconds: etaSeconds,
      delay_reason: delay.code,
      delay_summary: delay.summary,
      answer,
      tool_calls_used: llmResult?.toolsUsed ?? TOOL_NAMES,
      grounded_by: llmResult ? 'llm' : 'fallback',
      provider: llmResult?.provider ?? null,
      evidence: {
        order,
        timeline,
        dispatch,
        rider_presence: riderPresence,
      },
    };
  }

  private buildFallbackAnswer(
    status: string,
    etaSeconds: number | null,
    delaySummary: string,
  ): string {
    const etaPart =
      etaSeconds !== null
        ? ` Current ETA is about ${Math.ceil(etaSeconds / 60)} minute(s) (${etaSeconds}s).`
        : ' ETA is currently unavailable.';
    return `Your order status is ${status}.${etaPart} ${delaySummary}`;
  }

  private async tryLlmWithTools(
    user: PublicActor,
    orderId: string,
    question: string,
    delayCode: DelayReasonCode,
  ): Promise<{
    answer: string;
    toolsUsed: SupportToolName[];
    provider: 'openai' | 'gemini';
  } | null> {
    const configuredProvider = this.config.get('AI_PROVIDER', { infer: true });
    const openaiKey = this.config.get('OPENAI_API_KEY', { infer: true });
    const geminiKey = this.config.get('GEMINI_API_KEY', { infer: true });

    try {
      if ((configuredProvider === 'openai' || !configuredProvider) && openaiKey) {
        return await this.callOpenAi(openaiKey, user, orderId, question, delayCode);
      }
      if ((configuredProvider === 'gemini' || !configuredProvider) && geminiKey) {
        return await this.callGemini(geminiKey, user, orderId, question, delayCode);
      }
      return null;
    } catch (err) {
      this.logger.warn(
        `AI provider failed, using deterministic fallback: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async callOpenAi(
    apiKey: string,
    user: PublicActor,
    orderId: string,
    question: string,
    delayCode: DelayReasonCode,
  ): Promise<{
    answer: string;
    toolsUsed: SupportToolName[];
    provider: 'openai';
  }> {
    const model =
      this.config.get('AI_MODEL', { infer: true }) || 'gpt-4o-mini';
    const toolsUsed: SupportToolName[] = [];
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Order ID: ${orderId}\nClassified delay code: ${delayCode}\nQuestion: ${question}`,
      },
    ];

    const toolDefs = TOOL_NAMES.map((name) => ({
      type: 'function',
      function: {
        name,
        description: `Fetch real read-only ${name} data for the authorized order.`,
        parameters: {
          type: 'object',
          properties: { order_id: { type: 'string' } },
          required: ['order_id'],
        },
      },
    }));

    for (let step = 0; step < 4; step++) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model, messages, tools: toolDefs }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`OpenAI HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        choices: Array<{
          message: {
            content: string | null;
            tool_calls?: Array<{
              id: string;
              function: { name: string; arguments: string };
            }>;
          };
        }>;
      };
      const message = data.choices[0]?.message;
      if (!message) throw new Error('Empty OpenAI response');

      const toolCalls = message.tool_calls ?? [];
      if (toolCalls.length === 0) {
        if (!message.content) throw new Error('OpenAI returned empty content');
        return { answer: message.content, toolsUsed, provider: 'openai' };
      }

      messages.push(message);
      for (const call of toolCalls) {
        const name = call.function.name as SupportToolName;
        if (!TOOL_NAMES.includes(name)) continue;
        toolsUsed.push(name);
        // Always scope to the authorized orderId, ignoring any tampered argument from the model.
        const result = await this.tools.runTool(name, user, orderId);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
    }

    throw new Error('OpenAI exceeded maximum tool rounds');
  }

  private async callGemini(
    apiKey: string,
    user: PublicActor,
    orderId: string,
    question: string,
    delayCode: DelayReasonCode,
  ): Promise<{
    answer: string;
    toolsUsed: SupportToolName[];
    provider: 'gemini';
  }> {
    const model =
      this.config.get('AI_MODEL', { infer: true }) || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const toolsUsed: SupportToolName[] = [];

    const contents: Array<Record<string, unknown>> = [
      {
        role: 'user',
        parts: [
          {
            text: `Order ID: ${orderId}\nClassified delay code: ${delayCode}\nQuestion: ${question}`,
          },
        ],
      },
    ];

    const functionDeclarations = TOOL_NAMES.map((name) => ({
      name,
      description: `Fetch real read-only ${name} data for the authorized order.`,
      parameters: {
        type: 'OBJECT',
        properties: { order_id: { type: 'STRING' } },
        required: ['order_id'],
      },
    }));

    for (let step = 0; step < 4; step++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents,
          tools: [{ functionDeclarations }],
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`Gemini HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              text?: string;
              functionCall?: { name: string; args?: Record<string, unknown> };
            }>;
          };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const calls = parts
        .map((p) => p.functionCall)
        .filter((c): c is { name: string; args?: Record<string, unknown> } =>
          Boolean(c),
        );

      if (calls.length === 0) {
        const text = parts
          .map((p) => p.text)
          .filter(Boolean)
          .join('')
          .trim();
        if (!text) throw new Error('Gemini returned empty content');
        return { answer: text, toolsUsed, provider: 'gemini' };
      }

      contents.push({ role: 'model', parts });
      const responseParts: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        const name = call.name as SupportToolName;
        if (!TOOL_NAMES.includes(name)) continue;
        toolsUsed.push(name);
        const result = await this.tools.runTool(name, user, orderId);
        responseParts.push({
          functionResponse: { name, response: { result } },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }

    throw new Error('Gemini exceeded maximum tool rounds');
  }
}
