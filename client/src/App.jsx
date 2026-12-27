import { useEffect, useRef, useState } from 'react';
import { apiRequest } from './api.js';
import { signWebhookPayload } from './crypto.js';

const STORAGE_KEY = 'tomato_test_client_state_v2';
const DEFAULT_API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.trim() || 'http://localhost:3000';

const DEFAULT_EVAL_FORM = {
  riders: 2,
  restaurants: 1,
  customers: 2,
  lat: 12.9716,
  lng: 77.5946,
  rider_capacity: 2,
};

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function randomKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function App() {
  const saved = loadSavedState();

  const [baseUrl, setBaseUrl] = useState(
    saved?.baseUrl ?? DEFAULT_API_BASE_URL,
  );
  const [actors, setActors] = useState(
    saved?.actors ?? { riders: [], restaurants: [], customers: [] },
  );
  const [activeToken, setActiveToken] = useState(saved?.activeToken ?? '');
  const [activeLabel, setActiveLabel] = useState(saved?.activeLabel ?? 'none');
  const [evalForm, setEvalForm] = useState(DEFAULT_EVAL_FORM);

  const [restaurantId, setRestaurantId] = useState(saved?.restaurantId ?? '');
  const [menuItemId, setMenuItemId] = useState(saved?.menuItemId ?? '');
  const [quantity, setQuantity] = useState(1);
  const [idempotencyKey, setIdempotencyKey] = useState(() => randomKey('idem'));
  const [orderId, setOrderId] = useState(saved?.orderId ?? '');
  const [orderTotal, setOrderTotal] = useState(saved?.orderTotal ?? 25000);
  const [nextStatus, setNextStatus] = useState('ACCEPTED');
  const [statusReason, setStatusReason] = useState('');

  const [webhookSecret, setWebhookSecret] = useState('whsec_aiopen_r2_test');
  const [webhookEventId, setWebhookEventId] = useState(() => randomKey('evt'));

  const [riderId, setRiderId] = useState(saved?.riderId ?? '');
  const [riderLat, setRiderLat] = useState(12.975);
  const [riderLng, setRiderLng] = useState(77.598);
  const [offerId, setOfferId] = useState(saved?.offerId ?? '');

  const [supportQuestion, setSupportQuestion] = useState('Why is my order late?');

  const [sseActive, setSseActive] = useState(false);
  const [sseEvents, setSseEvents] = useState([]);
  const sseAbortRef = useRef(null);

  const [lastResponse, setLastResponse] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          baseUrl,
          actors,
          activeToken,
          activeLabel,
          restaurantId,
          menuItemId,
          orderId,
          orderTotal,
          riderId,
          offerId,
        }),
      );
    } catch {
      // Ignore storage quota errors in dev.
    }
  }, [
    baseUrl,
    actors,
    activeToken,
    activeLabel,
    restaurantId,
    menuItemId,
    orderId,
    orderTotal,
    riderId,
    offerId,
  ]);

  useEffect(() => {
    return () => {
      sseAbortRef.current?.abort();
    };
  }, []);

  async function run(path, options) {
    setBusy(true);
    const res = await apiRequest(baseUrl, path, options);
    setLastResponse(res);
    setBusy(false);
    return res;
  }

  function selectActor(label, token, extra = {}) {
    setActiveLabel(label);
    setActiveToken(token);
    if (extra.riderId) setRiderId(extra.riderId);
    if (extra.restaurantId) setRestaurantId(extra.restaurantId);
  }

  async function handleCreateActors(e) {
    e.preventDefault();
    const res = await run('/api/eval/actors', {
      method: 'POST',
      body: {
        riders: Number(evalForm.riders),
        restaurants: Number(evalForm.restaurants),
        customers: Number(evalForm.customers),
        near: { lat: Number(evalForm.lat), lng: Number(evalForm.lng) },
        rider_capacity: Number(evalForm.rider_capacity),
      },
    });

    if (res.ok && res.data?.riders && res.data?.restaurants) {
      setActors(res.data);
      if (res.data.restaurants[0]) setRestaurantId(res.data.restaurants[0].id);
      if (res.data.riders[0]) setRiderId(res.data.riders[0].id);
      if (res.data.customers[0]) {
        selectActor('customer #1', res.data.customers[0].token);
      } else if (res.data.riders[0]) {
        selectActor('rider #1', res.data.riders[0].token, {
          riderId: res.data.riders[0].id,
        });
      }
    }
  }

  async function handleFetchMenu() {
    const res = await run(`/api/restaurants/${restaurantId.trim()}/menu`, {
      token: activeToken,
    });
    if (res.ok && res.data?.items?.[0]) {
      setMenuItemId(res.data.items[0].id);
      setOrderTotal(res.data.items[0].price_minor * Number(quantity || 1));
    }
  }

  async function handleCreateOrder() {
    const res = await run('/api/orders', {
      method: 'POST',
      token: activeToken,
      headers: { 'Idempotency-Key': idempotencyKey.trim() },
      body: {
        restaurant_id: restaurantId.trim(),
        items: [{ menu_item_id: menuItemId.trim(), quantity: Number(quantity) }],
        delivery: {
          lat: Number(evalForm.lat) + 0.01,
          lng: Number(evalForm.lng) + 0.01,
          address: 'Test Delivery Address',
        },
      },
    });
    if (res.ok && res.data?.id) {
      setOrderId(res.data.id);
      setOrderTotal(res.data.total);
    }
  }

  async function handleStatusTransition() {
    const body = { status: nextStatus };
    if (statusReason.trim()) body.reason = statusReason.trim();
    await run(`/api/orders/${orderId.trim()}/status`, {
      method: 'POST',
      token: activeToken,
      body,
    });
  }

  async function handleSendWebhook() {
    const payloadObj = {
      id: webhookEventId.trim(),
      type: 'payment.succeeded',
      data: {
        order_id: orderId.trim(),
        amount: Number(orderTotal),
      },
    };
    const rawBody = JSON.stringify(payloadObj);
    const ts = Math.floor(Date.now() / 1000);
    const signature = await signWebhookPayload(webhookSecret, ts, rawBody);

    setBusy(true);
    const startedAt = performance.now();
    try {
      const cleanBase = baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${cleanBase}/api/payments/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Signature': signature,
        },
        body: rawBody,
      });
      const text = await res.text();
      setLastResponse({
        method: 'POST',
        path: '/api/payments/webhook',
        status: res.status,
        ok: res.ok,
        requestId: res.headers.get('x-request-id'),
        durationMs: Math.round(performance.now() - startedAt),
        data: text ? JSON.parse(text) : null,
      });
    } catch (err) {
      setLastResponse({
        method: 'POST',
        path: '/api/payments/webhook',
        status: 0,
        ok: false,
        requestId: null,
        durationMs: Math.round(performance.now() - startedAt),
        data: { error: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleGetOffers() {
    const res = await run(`/api/riders/${riderId.trim()}/offers`, {
      token: activeToken,
    });
    if (res.ok && res.data?.offers?.[0]) {
      setOfferId(res.data.offers[0].offer_id);
      setOrderId(res.data.offers[0].order_id);
    }
  }

  async function handleStartSse() {
    sseAbortRef.current?.abort();
    const ac = new AbortController();
    sseAbortRef.current = ac;
    setSseEvents([]);
    setSseActive(true);

    const cleanBase = baseUrl.replace(/\/+$/, '');
    try {
      const res = await fetch(`${cleanBase}/api/orders/${orderId.trim()}/track`, {
        headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
        signal: ac.signal,
      });
      if (!res.ok) {
        const text = await res.text();
        setLastResponse({
          method: 'GET',
          path: `/api/orders/${orderId.trim()}/track`,
          status: res.status,
          ok: false,
          requestId: res.headers.get('x-request-id'),
          durationMs: 0,
          data: text ? JSON.parse(text) : null,
        });
        setSseActive(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split('\n\n');
        buf = chunks.pop() ?? '';
        for (const chunk of chunks) {
          const evLine = chunk.split('\n').find((l) => l.startsWith('event:'));
          const dataLine = chunk.split('\n').find((l) => l.startsWith('data:'));
          if (evLine && dataLine) {
            const event = evLine.slice(6).trim();
            const raw = dataLine.slice(5).trim();
            setSseEvents((prev) => [
              { id: `${Date.now()}-${prev.length}`, event, raw },
              ...prev.slice(0, 29),
            ]);
          }
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setSseEvents((prev) => [
          { id: `${Date.now()}-err`, event: 'error', raw: String(err) },
          ...prev,
        ]);
      }
    } finally {
      setSseActive(false);
    }
  }

  function handleStopSse() {
    sseAbortRef.current?.abort();
    setSseActive(false);
  }

  function handleClearSaved() {
    handleStopSse();
    setBaseUrl(DEFAULT_API_BASE_URL);
    setActors({ riders: [], restaurants: [], customers: [] });
    setActiveToken('');
    setActiveLabel('none');
    setRestaurantId('');
    setMenuItemId('');
    setOrderId('');
    setRiderId('');
    setOfferId('');
    setSseEvents([]);
    setLastResponse(null);
    localStorage.removeItem(STORAGE_KEY);
  }

  const allActorChips = [
    ...actors.customers.map((c, i) => ({
      key: `c-${c.id}`,
      label: `customer #${i + 1}`,
      id: c.id,
      token: c.token,
      extra: {},
    })),
    ...actors.restaurants.map((r, i) => ({
      key: `rs-${r.id}`,
      label: `restaurant #${i + 1}`,
      id: r.id,
      token: r.token,
      extra: { restaurantId: r.id },
    })),
    ...actors.riders.map((r, i) => ({
      key: `rd-${r.id}`,
      label: `rider #${i + 1} (cap ${r.capacity})`,
      id: r.id,
      token: r.token,
      extra: { riderId: r.id },
    })),
  ];

  return (
    <div className="container">
      <header className="header">
        <div>
          <h1>Tomato API Test Client</h1>
          <p className="muted">Full M1–M7 interactive console (React + Vite).</p>
        </div>
        <div className="base-url">
          <label htmlFor="base-url">API Base URL</label>
          <input
            id="base-url"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={DEFAULT_API_BASE_URL}
          />
        </div>
      </header>

      <div className="grid">
        <div className="stack">
          <section className="card">
            <h2>1. Health & Auth</h2>
            <div className="row">
              <button disabled={busy} onClick={() => run('/healthz')}>GET /healthz</button>
              <button disabled={busy} onClick={() => run('/readyz')}>GET /readyz</button>
              <button disabled={busy} className="secondary" onClick={() => run('/api/me', { token: activeToken })}>
                GET /api/me
              </button>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>2. Eval Actors</h2>
              <button type="button" className="secondary small" onClick={handleClearSaved}>
                Clear saved
              </button>
            </div>
            <form onSubmit={handleCreateActors} className="form-grid">
              <label>Riders<input type="number" min="0" value={evalForm.riders} onChange={(e) => setEvalForm({ ...evalForm, riders: e.target.value })} /></label>
              <label>Restaurants<input type="number" min="0" value={evalForm.restaurants} onChange={(e) => setEvalForm({ ...evalForm, restaurants: e.target.value })} /></label>
              <label>Customers<input type="number" min="0" value={evalForm.customers} onChange={(e) => setEvalForm({ ...evalForm, customers: e.target.value })} /></label>
              <label>Rider capacity<input type="number" min="1" value={evalForm.rider_capacity} onChange={(e) => setEvalForm({ ...evalForm, rider_capacity: e.target.value })} /></label>
              <label>Lat<input type="number" step="any" value={evalForm.lat} onChange={(e) => setEvalForm({ ...evalForm, lat: e.target.value })} /></label>
              <label>Lng<input type="number" step="any" value={evalForm.lng} onChange={(e) => setEvalForm({ ...evalForm, lng: e.target.value })} /></label>
              <button type="submit" disabled={busy} className="span-2">POST /api/eval/actors</button>
            </form>

            <div className="chips-wrap">
              <div className="muted small">Active token: <strong>{activeLabel}</strong></div>
              <div className="chips">
                <button type="button" className={activeToken === '' ? 'chip active' : 'chip'} onClick={() => selectActor('none (401)', '')}>
                  None (401)
                </button>
                {allActorChips.map((actor) => (
                  <button
                    key={actor.key}
                    type="button"
                    className={activeToken === actor.token ? 'chip active' : 'chip'}
                    title={actor.id}
                    onClick={() => selectActor(actor.label, actor.token, actor.extra)}
                  >
                    {actor.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="card">
            <h2>3. Menu & Orders (M2)</h2>
            <label className="field">
              Restaurant ID
              <input value={restaurantId} onChange={(e) => setRestaurantId(e.target.value)} placeholder="Restaurant UUID" />
            </label>
            <div className="row">
              <button disabled={busy || !restaurantId.trim()} onClick={handleFetchMenu}>
                GET /menu (auto-fill item)
              </button>
            </div>
            <div className="divider" />
            <div className="form-grid">
              <label className="span-2">Menu Item ID<input value={menuItemId} onChange={(e) => setMenuItemId(e.target.value)} placeholder="Menu item UUID" /></label>
              <label>Quantity<input type="number" min="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
              <label>
                Idempotency-Key
                <input value={idempotencyKey} onChange={(e) => setIdempotencyKey(e.target.value)} />
              </label>
            </div>
            <div className="row mt">
              <button disabled={busy || !restaurantId.trim() || !menuItemId.trim()} onClick={handleCreateOrder}>
                POST /api/orders
              </button>
              <button type="button" className="secondary" onClick={() => setIdempotencyKey(randomKey('idem'))}>
                New key
              </button>
            </div>

            <div className="divider" />
            <label className="field">
              Order ID
              <input value={orderId} onChange={(e) => setOrderId(e.target.value)} placeholder="Order UUID" />
            </label>
            <div className="form-grid">
              <label>
                Next status
                <select value={nextStatus} onChange={(e) => setNextStatus(e.target.value)}>
                  <option value="ACCEPTED">ACCEPTED</option>
                  <option value="READY">READY</option>
                  <option value="PICKED_UP">PICKED_UP</option>
                  <option value="DELIVERED">DELIVERED</option>
                  <option value="CANCELLED">CANCELLED</option>
                </select>
              </label>
              <label>Reason (optional)<input value={statusReason} onChange={(e) => setStatusReason(e.target.value)} placeholder="Out of stock" /></label>
            </div>
            <div className="row mt">
              <button disabled={busy || !orderId.trim()} onClick={() => run(`/api/orders/${orderId.trim()}`, { token: activeToken })}>
                GET /api/orders/:id
              </button>
              <button disabled={busy || !orderId.trim()} onClick={handleStatusTransition}>
                POST /status
              </button>
            </div>
          </section>

          <section className="card">
            <h2>4. Payment Webhook (M6)</h2>
            <div className="form-grid">
              <label>Event ID<input value={webhookEventId} onChange={(e) => setWebhookEventId(e.target.value)} /></label>
              <label>Amount (minor)<input type="number" value={orderTotal} onChange={(e) => setOrderTotal(e.target.value)} /></label>
              <label className="span-2">Webhook secret<input value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} /></label>
            </div>
            <div className="row mt">
              <button disabled={busy || !orderId.trim()} onClick={handleSendWebhook}>
                Send signed payment.succeeded
              </button>
              <button type="button" className="secondary" onClick={() => setWebhookEventId(randomKey('evt'))}>
                New evt
              </button>
            </div>
          </section>

          <section className="card">
            <h2>5. Rider Location & Dispatch (M3, M4)</h2>
            <div className="form-grid">
              <label className="span-2">Rider ID<input value={riderId} onChange={(e) => setRiderId(e.target.value)} placeholder="Rider UUID" /></label>
              <label>Lat<input type="number" step="any" value={riderLat} onChange={(e) => setRiderLat(e.target.value)} /></label>
              <label>Lng<input type="number" step="any" value={riderLng} onChange={(e) => setRiderLng(e.target.value)} /></label>
            </div>
            <div className="row mt">
              <button
                disabled={busy || !riderId.trim()}
                onClick={() =>
                  run(`/api/riders/${riderId.trim()}/location`, {
                    method: 'POST',
                    token: activeToken,
                    body: { lat: Number(riderLat), lng: Number(riderLng) },
                  })
                }
              >
                POST /location
              </button>
              <button disabled={busy || !riderId.trim()} className="secondary" onClick={handleGetOffers}>
                GET /offers
              </button>
            </div>
            <div className="divider" />
            <label className="field">
              Offer ID
              <input value={offerId} onChange={(e) => setOfferId(e.target.value)} placeholder="Offer UUID" />
            </label>
            <button
              disabled={busy || !riderId.trim() || !offerId.trim()}
              onClick={() =>
                run(`/api/riders/${riderId.trim()}/offers/${offerId.trim()}/accept`, {
                  method: 'POST',
                  token: activeToken,
                })
              }
            >
              POST /offers/:offerId/accept
            </button>
          </section>

          <section className="card">
            <h2>6. AI Support (M7)</h2>
            <label className="field">
              Question
              <input value={supportQuestion} onChange={(e) => setSupportQuestion(e.target.value)} />
            </label>
            <div className="row">
              <button
                disabled={busy || !orderId.trim()}
                onClick={() =>
                  run('/api/support/ask', {
                    method: 'POST',
                    token: activeToken,
                    body: { order_id: orderId.trim(), question: supportQuestion },
                  })
                }
              >
                POST /api/support/ask
              </button>
              <button type="button" className="secondary small" onClick={() => setSupportQuestion('Where is my order?')}>
                Where is it?
              </button>
              <button type="button" className="secondary small" onClick={() => setSupportQuestion('Why is my order late?')}>
                Why late?
              </button>
            </div>
          </section>
        </div>

        <div className="stack sticky-col">
          <section className="card">
            <div className="card-head">
              <h2>Response</h2>
              {lastResponse && (
                <span className={lastResponse.ok ? 'badge ok' : 'badge err'}>
                  {lastResponse.status || 'NETWORK_ERR'}
                </span>
              )}
            </div>
            {!lastResponse ? (
              <p className="muted">Trigger any endpoint to inspect the output.</p>
            ) : (
              <>
                <div className="meta">
                  <div><span className="muted">Request: </span><code>{lastResponse.method} {lastResponse.path}</code></div>
                  <div><span className="muted">Time: </span><code>{lastResponse.durationMs} ms</code></div>
                  <div><span className="muted">X-Request-Id: </span><code>{lastResponse.requestId ?? '—'}</code></div>
                </div>
                <pre className="json">
                  {typeof lastResponse.data === 'string'
                    ? lastResponse.data
                    : JSON.stringify(lastResponse.data, null, 2)}
                </pre>
              </>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Live Tracking SSE (M5)</h2>
              <span className={sseActive ? 'badge ok' : 'badge muted-badge'}>
                {sseActive ? 'CONNECTED' : 'IDLE'}
              </span>
            </div>
            <div className="row">
              <button disabled={sseActive || !orderId.trim()} onClick={handleStartSse}>
                Connect /track
              </button>
              <button disabled={!sseActive} className="secondary" onClick={handleStopSse}>
                Disconnect
              </button>
              <button type="button" className="secondary small" onClick={() => setSseEvents([])}>
                Clear
              </button>
            </div>
            <div className="sse-log">
              {sseEvents.length === 0 ? (
                <p className="muted small">No events yet.</p>
              ) : (
                sseEvents.map((ev) => (
                  <div key={ev.id} className="sse-item">
                    <strong>{ev.event}</strong>
                    <code>{ev.raw}</code>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
