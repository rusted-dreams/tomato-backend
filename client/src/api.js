export async function apiRequest(baseUrl, path, options = {}) {
  const { method = 'GET', token, body, headers: extraHeaders = {} } = options;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const url = `${cleanBase}${path}`;

  const headers = { ...extraHeaders };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const startedAt = performance.now();
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // Keep plain text responses (e.g. GET /) as-is.
    }

    return {
      method,
      path,
      status: res.status,
      ok: res.ok,
      requestId: res.headers.get('x-request-id'),
      durationMs: Math.round(performance.now() - startedAt),
      data,
    };
  } catch (err) {
    return {
      method,
      path,
      status: 0,
      ok: false,
      requestId: null,
      durationMs: Math.round(performance.now() - startedAt),
      data: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}
