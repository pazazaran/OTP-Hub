import { writeCompressedResponse } from './respond.js';

export function normalizeIp(raw) {
  let ip = String(raw || '').trim();
  if (!ip) return 'unknown';
  const bracketMatch = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketMatch) {
    ip = bracketMatch[1];
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.replace(/:\d+$/, '');
  }
  if (ip.toLowerCase().startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip.toLowerCase() || 'unknown';
}

export function extractClientIp(
  req,
  { trustProxy = false, proxyMode = null, trustProxyHops = 1 } = {}
) {
  const mode = proxyMode || (trustProxy ? 'xff' : 'none');
  if (mode === 'cloudflare') {
    const cfIp = req.headers?.['cf-connecting-ip'];
    const cfVal = Array.isArray(cfIp) ? cfIp[0] : cfIp;
    if (cfVal && String(cfVal).trim()) {
      return normalizeIp(String(cfVal).trim());
    }
  }
  if (mode === 'cloudflare' || mode === 'xff') {
    const xff = req.headers?.['x-forwarded-for'];
    const xffVal = Array.isArray(xff) ? xff[0] : xff;
    if (xffVal && String(xffVal).trim()) {
      const parts = String(xffVal)
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        const hops = Math.max(1, Number(trustProxyHops) || 1);
        const idx = Math.max(0, parts.length - hops);
        return normalizeIp(parts[idx]);
      }
    }
  }
  return normalizeIp(req.socket?.remoteAddress || '');
}

export function applyRateLimitHeaders(res, info) {
  if (!info) return;
  res.setHeader('X-RateLimit-Limit', String(info.limit));
  res.setHeader('X-RateLimit-Remaining', String(info.remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(info.resetAtMs / 1000)));
}

export function sendRateLimitError(res, info, message = 'Rate limit exceeded. Please retry shortly.') {
  if (res.writableEnded || res.headersSent) return;
  const retryAfterMs = Math.max(100, Number(info?.retryAfterMs) || 5000);
  const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
  const limit = Number(info?.limit) || 1;
  const resetAtMs = Number(info?.resetAtMs) || Date.now() + retryAfterMs;

  res.setHeader('Retry-After', String(retryAfterSec));
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', '0');
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAtMs / 1000)));

  const body = JSON.stringify({
    error: message,
    rateLimited: true,
    retryAfterMs,
  });
  writeCompressedResponse(
    res.req,
    res,
    429,
    {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
    body
  );
}

export class RateLimiter {
  constructor(options = {}, extra = {}) {
    const opts = { ...options, ...extra };
    this.enabled = opts.enabled !== false;
    this.proxyMode = opts.proxyMode || (opts.trustProxy ? 'xff' : 'none');
    this.trustProxy = this.proxyMode !== 'none';
    this.trustProxyHops = Math.max(1, Number(opts.trustProxyHops) || 1);
    this.windowMs = Number(opts.windowMs) || 60_000;
    this.provisionMax = Number(opts.provisionMax) || 20;
    this.probeMax = Number(opts.probeMax) || 30;
    this.apiMax = Number(opts.apiMax) || 180;
    this.maxSsePerIp = Number(opts.maxSsePerIp) || 10;
    this.maxSseGlobal = Number(opts.maxSseGlobal) || 200;
    this.maxWaitPerSession = Number(opts.maxWaitPerSession) || 6;
    this.maxActiveChannelsPerSession = Number(opts.maxActiveChannelsPerSession) || 20;
    this.maxBuckets = Number(opts.maxBuckets) || 10_000;

    this.buckets = new Map();
    this.sseByIp = new Map();
    this.sseTotal = 0;
    this.waitersBySession = new Map();

    this.cleanupTimer = setInterval(() => this.pruneExpired(), Math.min(this.windowMs, 60_000));
    this.cleanupTimer.unref();
  }

  getClientIp(req) {
    return extractClientIp(req, {
      trustProxy: this.trustProxy,
      proxyMode: this.proxyMode,
      trustProxyHops: this.trustProxyHops,
    });
  }

  pruneExpired(now = Date.now()) {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      let i = 0;
      while (i < timestamps.length && timestamps[i] <= cutoff) {
        i += 1;
      }
      if (i >= timestamps.length) {
        this.buckets.delete(key);
      } else if (i > 0) {
        this.buckets.set(key, timestamps.slice(i));
      }
    }
  }

  consume(key, limit, windowMs = this.windowMs, now = Date.now()) {
    const existing = this.buckets.get(key) || [];
    const cutoff = now - windowMs;
    let firstValid = 0;
    while (firstValid < existing.length && existing[firstValid] <= cutoff) {
      firstValid += 1;
    }
    const timestamps = firstValid > 0 ? existing.slice(firstValid) : existing;

    if (this.buckets.has(key)) {
      this.buckets.delete(key);
    }
    if (this.buckets.size >= this.maxBuckets) {
      this.pruneExpired(now);
      if (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) this.buckets.delete(oldestKey);
      }
    }

    if (timestamps.length >= limit) {
      this.buckets.set(key, timestamps);
      const oldest = timestamps[0];
      const resetAtMs = oldest + windowMs;
      const retryAfterMs = Math.max(100, resetAtMs - now);
      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfterMs,
        resetAtMs,
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - timestamps.length),
      retryAfterMs: 0,
      resetAtMs: timestamps[0] + windowMs,
    };
  }

  checkApiRequest({ tier = 'api', ip = 'unknown', sessionId = null } = {}) {
    if (!this.enabled) {
      return {
        allowed: true,
        limit: this.apiMax,
        remaining: this.apiMax,
        retryAfterMs: 0,
        resetAtMs: Date.now() + this.windowMs,
      };
    }

    const now = Date.now();
    if (tier === 'provision') {
      const rIp = this.consume(`provision:ip:${ip}`, this.provisionMax, this.windowMs, now);
      if (!rIp.allowed) return rIp;
      let rSid = null;
      if (sessionId) {
        rSid = this.consume(`provision:sid:${sessionId}`, this.provisionMax, this.windowMs, now);
        if (!rSid.allowed) return rSid;
      }
      const rApi = this.consume(`api:ip:${ip}`, this.apiMax, this.windowMs, now);
      return !rApi.allowed ? rApi : (rSid ?? rIp);
    }

    if (tier === 'probe') {
      const rProbe = this.consume(`probe:ip:${ip}`, this.probeMax, this.windowMs, now);
      if (!rProbe.allowed) return rProbe;
      const rApi = this.consume(`api:ip:${ip}`, this.apiMax, this.windowMs, now);
      return !rApi.allowed ? rApi : rProbe;
    }

    return this.consume(`api:ip:${ip}`, this.apiMax, this.windowMs, now);
  }

  acquireSseSlot(ip) {
    const key = ip || 'unknown';
    const curForIp = this.sseByIp.get(key) || 0;
    if (this.sseTotal >= this.maxSseGlobal || curForIp >= this.maxSsePerIp) {
      return { allowed: false, release: () => {} };
    }
    this.sseTotal += 1;
    this.sseByIp.set(key, curForIp + 1);

    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        this.sseTotal = Math.max(0, this.sseTotal - 1);
        const cur = this.sseByIp.get(key) || 0;
        if (cur <= 1) {
          this.sseByIp.delete(key);
        } else {
          this.sseByIp.set(key, cur - 1);
        }
      },
    };
  }

  acquireWaitSlot(sessionId) {
    const key = sessionId || 'anonymous';
    const cur = this.waitersBySession.get(key) || 0;
    if (cur >= this.maxWaitPerSession) {
      return { allowed: false, release: () => {} };
    }
    this.waitersBySession.set(key, cur + 1);

    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        const count = this.waitersBySession.get(key) || 0;
        if (count <= 1) {
          this.waitersBySession.delete(key);
        } else {
          this.waitersBySession.set(key, count - 1);
        }
      },
    };
  }

  close() {
    clearInterval(this.cleanupTimer);
    this.buckets.clear();
    this.sseByIp.clear();
    this.waitersBySession.clear();
    this.sseTotal = 0;
  }
}

export function createRateLimiter(options = {}, extra = {}) {
  return new RateLimiter(options, extra);
}
