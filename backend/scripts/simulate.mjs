import crypto from 'node:crypto';

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const BASE_URL = parseArg('base-url', 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ORDERS_COUNT = Number(parseArg('orders', '200'));
const RIDERS_COUNT = Number(parseArg('riders', '100'));
const RESTAURANTS_COUNT = Number(parseArg('restaurants', '10'));
const RIDER_CAPACITY = Number(parseArg('capacity', '2'));
const WEBHOOK_SECRET = parseArg(
  'secret',
  process.env.PAYMENT_WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test',
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sign(raw) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${t}.${raw}`)
    .digest('hex');
  return `t=${t},v1=${v1}`;
}

async function req(path, opts = {}) {
  const res = await fetch(`${BASE_URL}${path}`, opts);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, ok: res.ok, body };
}

async function runPool(items, concurrency, fn) {
  let idx = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (idx < items.length) {
        const current = items[idx++];
        await fn(current, idx - 1);
      }
    },
  );
  await Promise.all(workers);
}

async function main() {
  console.log(
    `Starting simulator: orders=${ORDERS_COUNT}, riders=${RIDERS_COUNT}, restaurants=${RESTAURANTS_COUNT}, base=${BASE_URL}`,
  );
  const startedAt = Date.now();
  const stats = {
    created: 0,
    paid: 0,
    ready: 0,
    accepted: 0,
    delivered: 0,
    errors: 0,
    pings: 0,
    doubleAssignments: 0,
  };
  const assignedOrders = new Map();
  const dispatchLatenciesMs = [];

  const actorsRes = await req('/api/eval/actors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders: RIDERS_COUNT,
      restaurants: RESTAURANTS_COUNT,
      customers: ORDERS_COUNT,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: RIDER_CAPACITY,
    }),
  });
  if (!actorsRes.ok) {
    throw new Error(`POST /api/eval/actors failed: ${actorsRes.status} ${JSON.stringify(actorsRes.body)}`);
  }

  const { riders, restaurants, customers } = actorsRes.body;

  // Fetch menus once per restaurant.
  const menus = await Promise.all(
    restaurants.map(async (r) => {
      const m = await req(`/api/restaurants/${r.id}/menu`, {
        headers: { Authorization: `Bearer ${customers[0].token}` },
      });
      return { restaurant: r, item: m.body.items[0] };
    }),
  );

  // Move riders and accept/deliver assigned offers continuously until all orders complete.
  let stopRiders = false;
  const riderLoop = (async () => {
    let tick = 0;
    while (!stopRiders) {
      tick++;
      await runPool(riders, 20, async (rider, i) => {
        const lat = 12.9716 + ((i % 10) - 5) * 0.001 + Math.sin(tick / 3) * 0.0005;
        const lng = 77.5946 + ((i % 7) - 3) * 0.001 + Math.cos(tick / 3) * 0.0005;
        const ping = await req(`/api/riders/${rider.id}/location`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${rider.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ lat, lng }),
        });
        if (ping.ok) stats.pings++;

        const offersRes = await req(`/api/riders/${rider.id}/offers`, {
          headers: { Authorization: `Bearer ${rider.token}` },
        });
        for (const offer of offersRes.body?.offers ?? []) {
          const acc = await req(
            `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${rider.token}` },
            },
          );
          if (acc.ok) {
            const prev = assignedOrders.get(offer.order_id);
            if (prev && prev !== rider.id) {
              stats.doubleAssignments++;
            }
            assignedOrders.set(offer.order_id, rider.id);
            stats.accepted++;
            dispatchLatenciesMs.push(Date.now() - startedAt);

            await req(`/api/orders/${offer.order_id}/status`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${rider.token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ status: 'PICKED_UP' }),
            });
            const del = await req(`/api/orders/${offer.order_id}/status`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${rider.token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ status: 'DELIVERED' }),
            });
            if (del.ok) stats.delivered++;
          }
        }
      });
      await sleep(500);
    }
  })();

  // Create, pay, accept, and mark READY all orders concurrently.
  await runPool(customers, 20, async (customer, i) => {
    const entry = menus[i % menus.length];
    const key = `sim-${startedAt}-${i}`;
    const o = await req('/api/orders', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${customer.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        restaurant_id: entry.restaurant.id,
        items: [{ menu_item_id: entry.item.id, quantity: 1 }],
        delivery: {
          lat: 12.9716 + ((i % 15) - 7) * 0.001,
          lng: 77.5946 + ((i % 13) - 6) * 0.001,
        },
      }),
    });
    if (!o.ok) {
      stats.errors++;
      return;
    }
    stats.created++;

    const raw = JSON.stringify({
      id: `evt_sim_${startedAt}_${i}`,
      type: 'payment.succeeded',
      data: { order_id: o.body.id, amount: o.body.total },
    });
    const pay = await req('/api/payments/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sign(raw),
      },
      body: raw,
    });
    if (!pay.ok) {
      stats.errors++;
      return;
    }
    stats.paid++;

    const acc = await req(`/api/orders/${o.body.id}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${entry.restaurant.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'ACCEPTED' }),
    });
    if (!acc.ok) {
      stats.errors++;
      return;
    }

    const ready = await req(`/api/orders/${o.body.id}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${entry.restaurant.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'READY' }),
    });
    if (!ready.ok) {
      stats.errors++;
      return;
    }
    stats.ready++;
  });

  // Wait up to 90s for all ready orders to be delivered.
  const waitUntil = Date.now() + 90_000;
  while (stats.delivered < stats.ready && Date.now() < waitUntil) {
    await sleep(500);
  }
  stopRiders = true;
  await riderLoop;

  const durationSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log('\n=== Simulation Summary ===');
  console.log(JSON.stringify({ durationSec, ...stats }, null, 2));
  if (stats.doubleAssignments > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
