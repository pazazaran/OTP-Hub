function parseSetCookieHeader(rawHeader) {
  const parts = String(rawHeader || '')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const eqIdx = parts[0].indexOf('=');
  if (eqIdx <= 0) return null;
  const name = parts[0].slice(0, eqIdx).trim();
  const value = parts[0].slice(eqIdx + 1).trim();
  const attrs = new Set(parts.slice(1).map((a) => a.toLowerCase()));
  return { name, value, raw: rawHeader, attrs };
}

export function createSessionClient(baseUrl, options = {}) {
  const cookies = new Map();
  let lastSetCookies = [];
  let sessionToken = options.sessionToken || null;
  let sessionId = options.sessionId || null;
  let authMode = options.authMode || 'cookie'; // 'cookie' | 'bearer' | 'x-session-token' | 'none'
  const defaultHeaders = { ...(options.defaultHeaders || {}) };

  function absorbResponse(res, json) {
    if (typeof res.headers.getSetCookie === 'function') {
      const setCookies = res.headers.getSetCookie();
      if (setCookies.length > 0) {
        lastSetCookies = setCookies.map(parseSetCookieHeader).filter(Boolean);
        for (const parsed of lastSetCookies) {
          cookies.set(parsed.name, parsed.value);
        }
      }
    } else {
      const single = res.headers.get('set-cookie');
      if (single) {
        const parsed = parseSetCookieHeader(single);
        if (parsed) {
          lastSetCookies = [parsed];
          cookies.set(parsed.name, parsed.value);
        }
      }
    }

    if (json && typeof json === 'object') {
      if (typeof json.sessionToken === 'string' && json.sessionToken) {
        sessionToken = json.sessionToken;
      }
      if (typeof json.sessionId === 'string' && json.sessionId) {
        sessionId = json.sessionId;
      }
    }
  }

  function buildHeaders(extraHeaders = {}, hasJsonBody = false) {
    const headers = { ...defaultHeaders, ...extraHeaders };
    if (hasJsonBody && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['content-type'] = 'application/json';
    }

    const hasExplicitCookie = Object.keys(headers).some((k) => k.toLowerCase() === 'cookie');
    const hasExplicitAuth = Object.keys(headers).some(
      (k) => k.toLowerCase() === 'authorization' || k.toLowerCase() === 'x-session-token'
    );

    if (authMode === 'cookie' && !hasExplicitCookie && cookies.size > 0) {
      headers.cookie = Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    } else if (authMode === 'bearer' && !hasExplicitAuth && sessionToken) {
      headers.authorization = `Bearer ${sessionToken}`;
    } else if (authMode === 'x-session-token' && !hasExplicitAuth && sessionToken) {
      headers['x-session-token'] = sessionToken;
    }

    return headers;
  }

  async function request(reqPath, fetchOpts = {}) {
    const { body, headers: extraHeaders, rawBody, ...rest } = fetchOpts;
    const isJsonObject = body !== undefined && rawBody === undefined && typeof body !== 'string';
    const finalBody = rawBody !== undefined ? rawBody : isJsonObject ? JSON.stringify(body) : body;
    const headers = buildHeaders(extraHeaders, isJsonObject);

    const targetUrl = reqPath.startsWith('http') ? reqPath : `${baseUrl}${reqPath}`;
    const res = await fetch(targetUrl, {
      ...rest,
      headers,
      body: finalBody,
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();
    let json = null;
    if (contentType.includes('application/json') || (rawText.startsWith('{') && rawText.endsWith('}'))) {
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }
    }

    absorbResponse(res, json);

    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      rawText,
      json,
      res,
    };
  }

  return {
    baseUrl,
    request,
    get(reqPath, opts = {}) {
      return request(reqPath, { ...opts, method: 'GET' });
    },
    head(reqPath, opts = {}) {
      return request(reqPath, { ...opts, method: 'HEAD' });
    },
    post(reqPath, body = {}, opts = {}) {
      return request(reqPath, { ...opts, method: 'POST', body });
    },
    patch(reqPath, body = {}, opts = {}) {
      return request(reqPath, { ...opts, method: 'PATCH', body });
    },
    del(reqPath, opts = {}) {
      return request(reqPath, { ...opts, method: 'DELETE' });
    },
    getCookie(name = 'tmh_sid') {
      return cookies.get(name) || null;
    },
    setCookie(name, value) {
      cookies.set(name, value);
    },
    clearCookies() {
      cookies.clear();
    },
    getLastSetCookies() {
      return [...lastSetCookies];
    },
    getSessionId() {
      return sessionId;
    },
    getSessionToken() {
      return sessionToken;
    },
    absorbHeaders(headers) {
      absorbResponse({ headers }, null);
    },
    setSessionToken(token) {
      sessionToken = token;
    },
    setAuthMode(mode) {
      authMode = mode;
    },
    buildAuthHeaders(extra = {}) {
      return buildHeaders(extra, false);
    },
  };
}
