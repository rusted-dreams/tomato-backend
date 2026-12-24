import { useEffect, useState } from 'react';
import { apiRequest } from './api.js';

const STORAGE_KEY = 'tomato_test_client_state_v1';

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

export default function App() {
  const saved = loadSavedState();

  const [baseUrl, setBaseUrl] = useState(
    saved?.baseUrl ?? 'http://localhost:3000',
  );
  const [actors, setActors] = useState(
    saved?.actors ?? { riders: [], restaurants: [], customers: [] },
  );
  const [activeToken, setActiveToken] = useState(saved?.activeToken ?? '');
  const [activeLabel, setActiveLabel] = useState(saved?.activeLabel ?? 'none');
  const [restaurantId, setRestaurantId] = useState(saved?.restaurantId ?? '');
  const [evalForm, setEvalForm] = useState(DEFAULT_EVAL_FORM);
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
        }),
      );
    } catch {
      // Ignore storage quota errors in dev.
    }
  }, [baseUrl, actors, activeToken, activeLabel, restaurantId]);

  async function run(path, options) {
    setBusy(true);
    const res = await apiRequest(baseUrl, path, options);
    setLastResponse(res);
    setBusy(false);
    return res;
  }

  function selectActor(label, token) {
    setActiveLabel(label);
    setActiveToken(token);
  }

  async function handleCreateActors(e) {
    e.preventDefault();
    const res = await run('/api/eval/actors', {
      method: 'POST',
      body: {
        riders: Number(evalForm.riders),
        restaurants: Number(evalForm.restaurants),
        customers: Number(evalForm.customers),
        near: {
          lat: Number(evalForm.lat),
          lng: Number(evalForm.lng),
        },
        rider_capacity: Number(evalForm.rider_capacity),
      },
    });

    if (res.ok && res.data?.riders && res.data?.restaurants) {
      setActors(res.data);
      if (res.data.restaurants[0]) {
        setRestaurantId(res.data.restaurants[0].id);
      }
      if (res.data.customers[0]) {
        selectActor('customer #1', res.data.customers[0].token);
      } else if (res.data.riders[0]) {
        selectActor('rider #1', res.data.riders[0].token);
      } else if (res.data.restaurants[0]) {
        selectActor('restaurant #1', res.data.restaurants[0].token);
      }
    }
  }

  function handleClearSaved() {
    setActors({ riders: [], restaurants: [], customers: [] });
    setActiveToken('');
    setActiveLabel('none');
    setRestaurantId('');
    setLastResponse(null);
    localStorage.removeItem(STORAGE_KEY);
  }

  const allActorChips = [
    ...actors.customers.map((c, i) => ({
      key: `c-${c.id}`,
      label: `customer #${i + 1}`,
      id: c.id,
      token: c.token,
    })),
    ...actors.restaurants.map((r, i) => ({
      key: `rs-${r.id}`,
      label: `restaurant #${i + 1}`,
      id: r.id,
      token: r.token,
    })),
    ...actors.riders.map((r, i) => ({
      key: `rd-${r.id}`,
      label: `rider #${i + 1} (cap ${r.capacity})`,
      id: r.id,
      token: r.token,
    })),
  ];

  return (
    <div className="container">
      <header className="header">
        <div>
          <h1>Tomato API Test Client</h1>
          <p className="muted">
            Minimal React console for testing implemented backend endpoints.
          </p>
        </div>
        <div className="base-url">
          <label htmlFor="base-url">API Base URL</label>
          <input
            id="base-url"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:3000"
          />
        </div>
      </header>

      <div className="grid">
        <div className="stack">
          <section className="card">
            <h2>1. Health & Readiness</h2>
            <div className="row">
              <button disabled={busy} onClick={() => run('/healthz')}>
                GET /healthz
              </button>
              <button disabled={busy} onClick={() => run('/readyz')}>
                GET /readyz
              </button>
              <button
                disabled={busy}
                className="secondary"
                onClick={() => run('/')}
              >
                GET /
              </button>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>2. Eval Actors (POST /api/eval/actors)</h2>
              <button
                type="button"
                className="secondary small"
                onClick={handleClearSaved}
              >
                Clear saved
              </button>
            </div>
            <form onSubmit={handleCreateActors} className="form-grid">
              <label>
                Riders
                <input
                  type="number"
                  min="0"
                  value={evalForm.riders}
                  onChange={(e) =>
                    setEvalForm({ ...evalForm, riders: e.target.value })
                  }
                />
              </label>
              <label>
                Restaurants
                <input
                  type="number"
                  min="0"
                  value={evalForm.restaurants}
                  onChange={(e) =>
                    setEvalForm({ ...evalForm, restaurants: e.target.value })
                  }
                />
              </label>
              <label>
                Customers
                <input
                  type="number"
                  min="0"
                  value={evalForm.customers}
                  onChange={(e) =>
                    setEvalForm({ ...evalForm, customers: e.target.value })
                  }
                />
              </label>
              <label>
                Rider capacity
                <input
                  type="number"
                  min="1"
                  value={evalForm.rider_capacity}
                  onChange={(e) =>
                    setEvalForm({ ...evalForm, rider_capacity: e.target.value })
                  }
                />
              </label>
              <label>
                Lat
                <input
                  type="number"
                  step="any"
                  value={evalForm.lat}
                  onChange={(e) =>
                    setEvalForm({ ...evalForm, lat: e.target.value })
                  }
                />
              </label>
              <label>
                Lng
                <input
                  type="number"
                  step="any"
                  value={evalForm.lng}
                  onChange={(e) =>
                    setEvalForm({ ...evalForm, lng: e.target.value })
                  }
                />
              </label>
              <button type="submit" disabled={busy} className="span-2">
                Create Eval Actors
              </button>
            </form>

            <div className="chips-wrap">
              <div className="muted small">
                Active token: <strong>{activeLabel}</strong>
              </div>
              <div className="chips">
                <button
                  type="button"
                  className={
                    activeToken === '' ? 'chip active' : 'chip'
                  }
                  onClick={() => selectActor('none (unauthenticated)', '')}
                >
                  None (test 401)
                </button>
                {allActorChips.map((actor) => (
                  <button
                    key={actor.key}
                    type="button"
                    className={
                      activeToken === actor.token ? 'chip active' : 'chip'
                    }
                    title={actor.id}
                    onClick={() => selectActor(actor.label, actor.token)}
                  >
                    {actor.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="card">
            <h2>3. Auth & Restaurant Menu</h2>
            <div className="row">
              <button
                disabled={busy}
                onClick={() => run('/api/me', { token: activeToken })}
              >
                GET /api/me
              </button>
            </div>

            <div className="divider" />

            <label className="field">
              Restaurant ID
              <input
                type="text"
                value={restaurantId}
                onChange={(e) => setRestaurantId(e.target.value)}
                placeholder="UUID from created restaurants"
              />
            </label>
            <div className="row">
              <button
                disabled={busy || !restaurantId.trim()}
                onClick={() =>
                  run(`/api/restaurants/${restaurantId.trim()}/menu`, {
                    token: activeToken,
                  })
                }
              >
                GET /api/restaurants/:id/menu
              </button>
            </div>
          </section>
        </div>

        <section className="card response-card">
          <div className="card-head">
            <h2>Response</h2>
            {lastResponse && (
              <span
                className={lastResponse.ok ? 'badge ok' : 'badge err'}
              >
                {lastResponse.status || 'NETWORK_ERR'}
              </span>
            )}
          </div>

          {!lastResponse ? (
            <p className="muted">Trigger any endpoint to inspect the output.</p>
          ) : (
            <>
              <div className="meta">
                <div>
                  <span className="muted">Request: </span>
                  <code>
                    {lastResponse.method} {lastResponse.path}
                  </code>
                </div>
                <div>
                  <span className="muted">Time: </span>
                  <code>{lastResponse.durationMs} ms</code>
                </div>
                <div>
                  <span className="muted">X-Request-Id: </span>
                  <code>{lastResponse.requestId ?? '—'}</code>
                </div>
              </div>
              <pre className="json">
                {typeof lastResponse.data === 'string'
                  ? lastResponse.data
                  : JSON.stringify(lastResponse.data, null, 2)}
              </pre>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
