const DEFAULT_USER_AGENT = 'OtpHub/1.0';
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;

/**
 * Checks whether a hostname is a private, loopback, or link-local literal/name.
 */
export function isBlockedHost(rawHost) {
  let host = String(rawHost || '').trim().toLowerCase();
  if (!host) return true;
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx >= 0) host = host.slice(0, zoneIdx);

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }

  if (host.startsWith('::ffff:')) {
    host = host.slice(7);
  }

  // Dotted IPv4 literal check
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  // IPv6 ULA / link-local prefixes
  if (/^(?:fe[89ab]|fc|fd)[0-9a-f]{2}:/i.test(host) || /^(?:fe[89ab]|fc|fd)/i.test(host.split(':')[0] || '')) {
    if (host.includes(':')) return true;
  }

  return false;
}

/**
 * Parses an HTTP Retry-After header (seconds or HTTP date) into milliseconds.
 */
export function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const trimmed = String(headerVal).trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000);
    return Math.max(500, Math.min(120_000, ms));
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const delta = timestamp - Date.now();
    if (delta > 0) {
      return Math.max(500, Math.min(120_000, delta));
    }
  }
  return null;
}

async function readLimitedResponseText(res, maxBytes = DEFAULT_MAX_RESPONSE_BYTES) {
  const contentLengthHeader = res.headers?.get?.('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
    const len = Number(contentLengthHeader);
    if (Number.isFinite(len) && len > maxBytes) {
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore cancel failures
      }
      throw new Error(`Upstream response exceeded ${maxBytes} byte limit`);
    }
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`Upstream response exceeded ${maxBytes} byte limit`);
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength || value.length || 0;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel failures
      }
      throw new Error(`Upstream response exceeded ${maxBytes} byte limit`);
    }
    chunks.push(Buffer.from(value));
  }

  return Buffer.concat(chunks, total).toString('utf8');
}

/**
 * Executes an outbound HTTP request with manual redirect validation and streaming byte cap.
 */
export async function safeFetchText(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 10_000,
    signal: externalSignal = undefined,
    maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
  } = options;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal
    ? AbortSignal.any([externalSignal, timeoutSignal])
    : timeoutSignal;

  let currentUrl = String(url);
  let currentMethod = String(method || 'GET').toUpperCase();
  let currentBody = body;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let parsedCurrent;
    try {
      parsedCurrent = new URL(currentUrl);
    } catch {
      throw new Error('Invalid outbound request URL');
    }

    if (parsedCurrent.protocol !== 'https:' && parsedCurrent.protocol !== 'http:') {
      throw new Error(`Disallowed outbound URL protocol: ${parsedCurrent.protocol}`);
    }

    const res = await fetch(currentUrl, {
      method: currentMethod,
      headers,
      body: currentBody,
      redirect: 'manual',
      signal,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.('location');
      if (!location) {
        return { res, text: '' };
      }
      if (hop >= maxRedirects) {
        throw new Error('Too many upstream redirects');
      }
      const nextUrl = new URL(location, parsedCurrent);
      if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
        throw new Error(`Blocked redirect protocol: ${nextUrl.protocol}`);
      }
      if (isBlockedHost(nextUrl.hostname) && !isBlockedHost(parsedCurrent.hostname)) {
        throw new Error(`Blocked redirect to private or loopback host: ${nextUrl.hostname}`);
      }
      currentUrl = nextUrl.toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      continue;
    }

    const text = await readLimitedResponseText(res, maxBytes);
    return { res, text };
  }

  throw new Error('Too many upstream redirects');
}

/**
 * Fetches JSON safely: sets User-Agent, timeout, redirect guards, and byte cap.
 */
export async function fetchJson(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 10_000,
    signal: externalSignal = undefined,
    maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
  } = options;

  const mergedHeaders = {
    'user-agent': DEFAULT_USER_AGENT,
    accept: 'application/json',
    ...headers,
  };

  let finalBody = body;
  if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Uint8Array)) {
    finalBody = JSON.stringify(body);
    if (!Object.keys(mergedHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      mergedHeaders['content-type'] = 'application/json';
    }
  }

  try {
    const { res, text: rawText } = await safeFetchText(url, {
      method,
      headers: mergedHeaders,
      body: finalBody,
      timeoutMs,
      signal: externalSignal,
      maxBytes,
      maxRedirects,
    });

    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    let data = null;
    let parseError = null;

    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText);
      } catch (err) {
        parseError = err.message;
      }
    }

    return {
      ok: res.ok,
      status: res.status,
      headers: res.headers,
      data,
      rawText,
      retryAfterMs,
      parseError,
      error: res.ok ? null : (data?.detail || data?.message || data?.error || `HTTP ${res.status}`),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      headers: new Headers(),
      data: null,
      rawText: '',
      retryAfterMs: null,
      parseError: null,
      error: err?.name === 'TimeoutError' ? `Request timed out after ${timeoutMs}ms` : (err?.message || 'Network request failed'),
    };
  }
}
