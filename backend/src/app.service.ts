import { Injectable } from '@nestjs/common';

export interface ApiInfoResponse {
  name: string;
  message: string;
  version: string;
  description: string;
  uptime_seconds: number;
  docs: {
    swagger: string;
    openapi_json: string;
  };
  health: {
    liveness: string;
    readiness: string;
  };
  endpoints: Record<string, string>;
  notes: string[];
}

@Injectable()
export class AppService {
  getInfo(): ApiInfoResponse {
    return {
      name: 'tomato-api',
      message: 'Welcome to Tomato Delivery Backend API',
      version: '0.1.0',
      description:
        'Food delivery backend with idempotent orders, signed payment webhooks, Redis GEO rider tracking, queue-driven async dispatch, SSE live tracking with ETA, and grounded AI support.',
      uptime_seconds: Math.floor(process.uptime()),
      docs: {
        swagger: '/docs',
        openapi_json: '/docs-json',
      },
      health: {
        liveness: '/healthz',
        readiness: '/readyz',
      },
      endpoints: {
        eval_actors: 'POST /api/eval/actors (env-gated)',
        me: 'GET /api/me',
        restaurant_menu: 'GET /api/restaurants/:id/menu',
        create_order: 'POST /api/orders (requires Idempotency-Key header)',
        get_order: 'GET /api/orders/:id',
        update_order_status: 'POST /api/orders/:id/status',
        payment_webhook: 'POST /api/payments/webhook (requires X-Signature header)',
        rider_location: 'POST /api/riders/:id/location',
        rider_offers: 'GET /api/riders/:id/offers',
        accept_offer: 'POST /api/riders/:id/offers/:offerId/accept',
        track_order_sse: 'GET /api/orders/:id/track (SSE, Bearer token)',
        ai_support: 'POST /api/support/ask',
        surge_metrics: 'GET /api/dispatch/surge?lat=&lng=',
      },
      notes: [
        'All /api routes except /api/eval/actors, /api/payments/webhook, and /api/dispatch/surge require Authorization: Bearer <token>.',
        'Orders require an Idempotency-Key header and can only move to ACCEPTED after a verified payment.succeeded webhook.',
        'Riders silent for 60 seconds are treated as offline; dispatch offers expire after 30 seconds.',
        'Errors follow { error: { code, message, request_id } } with an echoed X-Request-Id header.',
      ],
    };
  }
}
