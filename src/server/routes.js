import { ProviderError } from '../providers/mail/helpers.js';
import { SmsProviderError, normalizePhoneDigits } from '../providers/sms/helpers.js';
import { generateQaPersona } from '../utils/persona.js';
import { isAllowedCorsOrigin } from './app.js';
import { buildOpenApiSpec } from './openapi.js';
import { applyRateLimitHeaders, normalizeIp, sendRateLimitError } from './rate-limit.js';
import { writeCompressedResponse } from './respond.js';
import { isHttpsRequest } from './session.js';

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_OVERSIZED_DRAIN_BYTES = 32 * 1024 * 1024;
const OVERSIZED_DRAIN_TIMEOUT_MS = 2000;
const DEFAULT_BODY_READ_TIMEOUT_MS = 15_000;

const inFlightChannelsByCtx = new WeakMap();
const inFlightRotationsByCtx = new WeakMap();

function getInFlightChannelMap(ctx) {
  const key = ctx?.db || ctx;
  let map = inFlightChannelsByCtx.get(key);
  if (!map) {
    map = new Map();
    inFlightChannelsByCtx.set(key, map);
  }
  return map;
}

function getInFlightRotationSet(ctx) {
  const key = ctx?.db || ctx;
  let set = inFlightRotationsByCtx.get(key);
  if (!set) {
    set = new Set();
    inFlightRotationsByCtx.set(key, set);
  }
  return set;
}

function tryAcquirePairRotationLock(ctx, pairId, channel) {
  const set = getInFlightRotationSet(ctx);
  const lockKey = `${pairId}:${channel}`;
  if (set.has(lockKey)) {
    return { allowed: false, release: () => {} };
  }
  set.add(lockKey);
  let released = false;
  return {
    allowed: true,
    release: () => {
      if (released) return;
      released = true;
      set.delete(lockKey);
    },
  };
}

function tryReserveChannelSlots(ctx, db, sessionId, delta, maxChannels) {
  if (delta <= 0) {
    return { allowed: true, release: () => {} };
  }
  const map = getInFlightChannelMap(ctx);
  const inFlight = map.get(sessionId) || 0;
  const active = db.countActiveChannels(sessionId);
  if (active.total + inFlight + delta > maxChannels) {
    return { allowed: false, release: () => {} };
  }
  map.set(sessionId, inFlight + delta);
  let released = false;
  return {
    allowed: true,
    release: () => {
      if (released) return;
      released = true;
      const cur = map.get(sessionId) || 0;
      if (cur <= delta) {
        map.delete(sessionId);
      } else {
        map.set(sessionId, cur - delta);
      }
    },
  };
}

function sendChannelLimitError(res, maxChannels) {
  return sendRateLimitError(
    res,
    { limit: maxChannels, retryAfterMs: 5000, resetAtMs: Date.now() + 5000 },
    'Active channel limit reached for this session. Delete an unused channel first.'
  );
}

function createLinkedWaitController(req, res, shutdownSignal) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const onResClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  req.on('close', onAbort);
  res.on('close', onResClose);
  if (shutdownSignal) {
    if (shutdownSignal.aborted) {
      controller.abort();
    } else {
      shutdownSignal.addEventListener('abort', onAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      req.off('close', onAbort);
      res.off('close', onResClose);
      shutdownSignal?.removeEventListener('abort', onAbort);
    },
  };
}

function emptyStats() {
  return {
    totalInboxes: 0,
    activeInboxes: 0,
    totalMessages: 0,
    unreadMessages: 0,
    otpMessages: 0,
    totalSmsNumbers: 0,
    activeSmsNumbers: 0,
    totalSmsMessages: 0,
    unreadSmsMessages: 0,
    smsOtpMessages: 0,
    totalOtpMessages: 0,
  };
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error('Malformed URL path parameter'), { status: 400 });
  }
}

export function sendJson(res, status, data) {
  if (res.writableEnded || res.headersSent) return;
  const body = JSON.stringify(data);
  writeCompressedResponse(
    res.req,
    res,
    status,
    {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
    body
  );
}

export function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

function hasJsonContentType(req) {
  const raw = req?.headers?.['content-type'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val || typeof val !== 'string') return false;
  const mime = val.split(';')[0].trim().toLowerCase();
  return mime === 'application/json' || mime.endsWith('+json');
}

export async function readJsonBody(req, options = {}) {
  const shutdownSignal = options?.shutdownSignal || null;
  const requireJsonContentType = Boolean(options?.requireJsonContentType);
  const rawTimeout = Number(options?.timeoutMs);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_BODY_READ_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    let readTimer = null;
    let closeImmediate = null;
    const chunks = [];

    const cleanupRead = () => {
      if (readTimer) {
        clearTimeout(readTimer);
        readTimer = null;
      }
      if (closeImmediate) {
        clearImmediate(closeImmediate);
        closeImmediate = null;
      }
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
      shutdownSignal?.removeEventListener('abort', onShutdownAbort);
    };

    const rejectWith = (err) => {
      if (settled) return;
      settled = true;
      cleanupRead();
      chunks.length = 0;
      if (err?.destroySocket && !req.socket?._httpMessage) {
        if (!req.destroyed) req.destroy?.();
      }
      reject(err);
    };

    const startBoundedDrain = () => {
      if (req.complete || req.destroyed) return;
      let drained = 0;
      let drainTimer = null;

      const cleanupDrain = () => {
        if (drainTimer) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
        req.off('data', onDrainData);
        req.off('end', cleanupDrain);
        req.off('close', cleanupDrain);
        req.off('error', cleanupDrain);
        shutdownSignal?.removeEventListener('abort', onDrainAbort);
      };

      const onDrainAbort = () => {
        cleanupDrain();
        if (!req.destroyed) req.destroy();
      };

      const onDrainData = (chunk) => {
        drained += chunk.length;
        if (drained > MAX_OVERSIZED_DRAIN_BYTES) {
          cleanupDrain();
          if (!req.destroyed) req.destroy();
        }
      };

      req.on('data', onDrainData);
      req.once('end', cleanupDrain);
      req.once('close', cleanupDrain);
      req.once('error', cleanupDrain);
      if (shutdownSignal) {
        if (shutdownSignal.aborted) {
          onDrainAbort();
          return;
        }
        shutdownSignal.addEventListener('abort', onDrainAbort, { once: true });
      }

      drainTimer = setTimeout(() => {
        cleanupDrain();
        if (!req.complete && !req.destroyed) {
          req.destroy();
        }
      }, OVERSIZED_DRAIN_TIMEOUT_MS);
      drainTimer.unref?.();

      req.resume();
    };

    const rejectOversized = () => {
      if (settled) return;
      settled = true;
      cleanupRead();
      chunks.length = 0;
      startBoundedDrain();
      reject(Object.assign(new Error('Request body too large'), { status: 413 }));
    };

    const onShutdownAbort = () => {
      req.pause?.();
      rejectWith(
        Object.assign(new Error('Server shutting down'), {
          status: 503,
          connectionClose: true,
          destroySocket: true,
        })
      );
    };

    const onTimeout = () => {
      req.pause?.();
      rejectWith(
        Object.assign(new Error('Request Timeout'), {
          status: 408,
          connectionClose: true,
          destroySocket: true,
        })
      );
    };

    const onData = (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectOversized();
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanupRead();
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      chunks.length = 0;
      if ((requireJsonContentType || raw.length > 0) && !hasJsonContentType(req)) {
        reject(Object.assign(new Error('Content-Type must be application/json'), { status: 415 }));
        return;
      }
      if (!raw) {
        resolve({});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
        return;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(Object.assign(new Error('JSON body must be an object'), { status: 400 }));
        return;
      }
      resolve(parsed);
    };

    const onError = (err) => {
      rejectWith(err);
    };

    const onClose = () => {
      if (settled || req.complete) return;
      closeImmediate = setImmediate(() => {
        closeImmediate = null;
        if (settled || req.complete) return;
        rejectWith(
          Object.assign(new Error('Request aborted by client'), {
            status: 400,
            connectionClose: true,
          })
        );
      });
    };

    if (shutdownSignal?.aborted) {
      onShutdownAbort();
      return;
    }

    const contentLengthHeader = req.headers?.['content-length'];
    const contentLengthRaw = Array.isArray(contentLengthHeader)
      ? contentLengthHeader[0]
      : contentLengthHeader;
    if (contentLengthRaw !== undefined && String(contentLengthRaw).trim() !== '') {
      const contentLength = Number(contentLengthRaw);
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        rejectOversized();
        return;
      }
    }

    if (shutdownSignal) {
      shutdownSignal.addEventListener('abort', onShutdownAbort, { once: true });
    }
    readTimer = setTimeout(onTimeout, timeoutMs);
    readTimer.unref?.();

    req.on('error', onError);
    req.on('close', onClose);
    req.on('data', onData);
    req.on('end', onEnd);
  });
}

function parseBoolParam(val) {
  if (val === null || val === undefined) return false;
  const s = String(val).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

export function buildPoolSummary(registry, smsRegistry) {
  const mailProviders = registry.listProviders();
  const smsProviders = smsRegistry.listProviders();
  return {
    mailProvidersOnline: mailProviders.filter((p) => p.health?.ok === true).length,
    mailProvidersTotal: mailProviders.length,
    emailDomainCount: typeof registry.getDomainCount === 'function' ? registry.getDomainCount() : mailProviders.length,
    smsProvidersOnline: smsProviders.filter((p) => p.health?.ok === true).length,
    smsProvidersTotal: smsProviders.length,
    freeSmsNumberCount:
      typeof smsRegistry.getCachedUniqueCount === 'function' ? smsRegistry.getCachedUniqueCount() : 0,
  };
}

function escapeCsvCell(val) {
  let str = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(str.trimStart())) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function sanitizeHeaderValue(val) {
  return String(val ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function formatMessageAsEml(message) {
  const fromDisplay = message.fromName
    ? `"${sanitizeHeaderValue(message.fromName).replace(/"/g, '\\"')}" <${sanitizeHeaderValue(message.fromAddress)}>`
    : sanitizeHeaderValue(message.fromAddress || 'unknown@example.com');
  const toDisplay = sanitizeHeaderValue(message.toAddress || message.inboxAddress || 'inbox@example.com');
  const subject = sanitizeHeaderValue(message.subject || '(No subject)');
  const dateStr = new Date(Number(message.receivedAt) || Date.now()).toUTCString();
  const msgId = `<${sanitizeHeaderValue(message.id)}@otp-hub.local>`;
  const textBody = String(message.textBody || '');
  const htmlBody = String(message.htmlBody || '');

  const headers = [
    `From: ${fromDisplay}`,
    `To: ${toDisplay}`,
    `Subject: ${subject}`,
    `Date: ${dateStr}`,
    `Message-ID: ${msgId}`,
    `MIME-Version: 1.0`,
  ];

  if (htmlBody && textBody) {
    const boundary = `=_tmh_${String(message.id || 'part').replace(/[^a-zA-Z0-9_-]/g, '')}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    return [
      headers.join('\r\n'),
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      textBody,
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      htmlBody,
      `--${boundary}--`,
      '',
    ].join('\r\n');
  }

  if (htmlBody) {
    headers.push('Content-Type: text/html; charset=utf-8');
    return `${headers.join('\r\n')}\r\n\r\n${htmlBody}\r\n`;
  }

  headers.push('Content-Type: text/plain; charset=utf-8');
  return `${headers.join('\r\n')}\r\n\r\n${textBody}\r\n`;
}

function buildExportCsv(mailMessages = [], smsMessages = []) {
  const header = ['channel', 'recipient', 'sender', 'subject_or_preview', 'primary_otp', 'primary_link', 'received_at'];
  const rows = [header.join(',')];

  for (const m of mailMessages) {
    rows.push(
      [
        escapeCsvCell('mail'),
        escapeCsvCell(m.toAddress || m.inboxAddress || ''),
        escapeCsvCell(m.fromAddress || m.fromName || ''),
        escapeCsvCell(m.subject || m.snippet || ''),
        escapeCsvCell(m.primaryOtp || ''),
        escapeCsvCell(m.primaryLink || ''),
        escapeCsvCell(m.receivedAt ? new Date(m.receivedAt).toISOString() : ''),
      ].join(',')
    );
  }
  for (const s of smsMessages) {
    rows.push(
      [
        escapeCsvCell('sms'),
        escapeCsvCell(s.phoneNumber || s.displayNumber || ''),
        escapeCsvCell(s.sender || ''),
        escapeCsvCell(String(s.body || '').slice(0, 140)),
        escapeCsvCell(s.primaryOtp || ''),
        escapeCsvCell(s.primaryLink || ''),
        escapeCsvCell(s.receivedAt ? new Date(s.receivedAt).toISOString() : ''),
      ].join(',')
    );
  }
  return `${rows.join('\n')}\n`;
}

function classifyRateLimitTier(method, pathname, urlObj) {
  if (method === 'POST') {
    if (
      pathname === '/api/pairs' ||
      pathname === '/api/pairs/batch' ||
      pathname === '/api/inboxes' ||
      pathname === '/api/sms/numbers' ||
      /^\/api\/pairs\/[^/]+\/rotate-(?:email|sms)$/.test(pathname)
    ) {
      return 'provision';
    }
    if (
      pathname === '/api/providers/check' ||
      pathname === '/api/sms/providers/check' ||
      pathname === '/api/inboxes/poll-all' ||
      pathname === '/api/sms/numbers/poll-all' ||
      /^\/api\/inboxes\/[^/]+\/poll$/.test(pathname) ||
      /^\/api\/sms\/numbers\/[^/]+\/poll$/.test(pathname) ||
      /^\/api\/pairs\/[^/]+\/poll$/.test(pathname)
    ) {
      return 'probe';
    }
  }
  if (method === 'GET' && pathname === '/api/sms/catalog' && parseBoolParam(urlObj.searchParams.get('force'))) {
    return 'probe';
  }
  return 'api';
}

export async function handleApiRoute(req, res, urlObj, ctx) {
  const { db, registry, smsRegistry, events, hub, smsService, session: sessionManager, rateLimiter, config } = ctx;
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';
  const readBody = (extraOpts = {}) =>
    readJsonBody(req, {
      shutdownSignal: ctx.shutdownSignal,
      timeoutMs: config?.bodyReadTimeoutMs,
      ...extraOpts,
    });

  try {
    const clientIp = rateLimiter
      ? rateLimiter.getClientIp(req)
      : normalizeIp(req.socket?.remoteAddress || '');
    const preSess = sessionManager ? sessionManager.resolve(req) : null;

    if (rateLimiter) {
      const tier = classifyRateLimitTier(method, pathname, urlObj);
      const rlResult = rateLimiter.checkApiRequest({
        tier,
        ip: clientIp,
        sessionId: preSess?.sessionId || null,
      });
      if (!rlResult.allowed) {
        return sendRateLimitError(res, rlResult);
      }
      applyRateLimitHeaders(res, rlResult);
    }

    if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
      const origin = req.headers?.origin;
      if (origin !== undefined && !isAllowedCorsOrigin(req, origin, config)) {
        return sendError(res, 403, 'Cross-origin request rejected');
      }
      const fetchSite = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
      if (fetchSite === 'cross-site') {
        const normalizedOrigin = typeof origin === 'string' ? origin.replace(/\/+$/, '') : '';
        const explicitCorsAllowed =
          Boolean(normalizedOrigin) &&
          Array.isArray(config?.corsOrigins) &&
          config.corsOrigins.includes(normalizedOrigin);
        if (!explicitCorsAllowed) {
          return sendError(res, 403, 'Cross-site request rejected');
        }
      }
    }

    // Session bootstrap
    if (method === 'GET' && pathname === '/api/session') {
      const sess = sessionManager.ensure(req, res);
      return sendJson(res, 200, {
        sessionId: sess.sessionId,
        sessionToken: sess.sessionToken,
        created: sess.created,
      });
    }
    if (method === 'POST' && pathname === '/api/session/import') {
      const body = await readBody({ requireJsonContentType: true });
      const imported = sessionManager.importToken(body.sessionToken, req, res);
      if (!imported) {
        return sendError(res, 400, 'Invalid or tampered session token');
      }
      return sendJson(res, 200, imported);
    }

    // Health
    if (method === 'GET' && pathname === '/api/health') {
      const sess = sessionManager.resolve(req);
      return sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        stats: sess ? db.getStats({ sessionId: sess.sessionId }) : emptyStats(),
        providers: registry.listProviders(),
        smsProviders: smsRegistry.listProviders(),
        poolSummary: buildPoolSummary(registry, smsRegistry),
      });
    }

    // Rolling provider telemetry & runtime metrics
    if (method === 'GET' && pathname === '/api/metrics') {
      const sess = sessionManager.resolve(req);
      const isProd = process.env.NODE_ENV === 'production';
      const sanitizeHealth = (h) =>
        isProd && h && typeof h === 'object'
          ? { ok: Boolean(h.ok), checkedAt: h.checkedAt ?? null, latencyMs: h.latencyMs ?? null }
          : h;
      const payload = {
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        sseClients: events?.clients?.size ?? 0,
        poolSummary: buildPoolSummary(registry, smsRegistry),
        sessionStats: sess ? db.getStats({ sessionId: sess.sessionId }) : emptyStats(),
        mailProviders: registry.listProviders().map((p) => ({
          id: p.id,
          label: p.label,
          trustTier: p.trustTier,
          trustScore: p.trustScore,
          domainCount: p.domainCount,
          inCooldown: p.inCooldown,
          health: sanitizeHealth(p.health),
          metrics: p.metrics,
        })),
        smsProviders: smsRegistry.listProviders().map((p) => ({
          id: p.id,
          label: p.label,
          trustTier: p.trustTier,
          trustScore: p.trustScore,
          cachedCount: p.cachedCount,
          inCooldown: p.inCooldown,
          health: sanitizeHealth(p.health),
          metrics: p.metrics,
        })),
      };
      if (!isProd) {
        const mem = process.memoryUsage();
        payload.memoryMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
      }
      return sendJson(res, 200, payload);
    }

    // Domain catalog
    if (method === 'GET' && pathname === '/api/domains') {
      const domains = typeof registry.listDomains === 'function' ? registry.listDomains() : [];
      return sendJson(res, 200, { domains, count: domains.length });
    }

    // OpenAPI 3.1.0 Spec
    if (method === 'GET' && pathname === '/api/openapi.json') {
      const proto = isHttpsRequest(req, config) ? 'https' : 'http';
      const baseUrl = req.headers.host ? `${proto}://${req.headers.host}` : 'http://127.0.0.1:3847';
      return sendJson(res, 200, buildOpenApiSpec({ baseUrl }));
    }

    // SSE Stream
    if (method === 'GET' && pathname === '/api/events') {
      const sess = sessionManager.ensure(req, res);
      const sseSlot = rateLimiter
        ? rateLimiter.acquireSseSlot(clientIp)
        : { allowed: true, release: () => {} };
      if (!sseSlot.allowed) {
        return sendRateLimitError(
          res,
          {
            limit: config?.rateLimit?.maxSsePerIp ?? 10,
            retryAfterMs: 5000,
            resetAtMs: Date.now() + 5000,
          },
          'Too many active event streams.'
        );
      }

      req.on('close', sseSlot.release);
      res.on('close', sseSlot.release);

      events.attachSseClient(
        req,
        res,
        {
          sessionId: sess.sessionId,
          stats: db.getStats({ sessionId: sess.sessionId }),
          providers: registry.listProviders(),
          smsProviders: smsRegistry.listProviders(),
          poolSummary: buildPoolSummary(registry, smsRegistry),
        },
        { sessionId: sess.sessionId, ip: clientIp }
      );
      return;
    }

    // Providers
    if (method === 'GET' && pathname === '/api/providers') {
      return sendJson(res, 200, { providers: registry.listProviders() });
    }
    if (method === 'POST' && pathname === '/api/providers/check') {
      await registry.checkAllHealth(true);
      const providers = registry.listProviders();
      events.publish('providers.checked', { providers }, { broadcast: true });
      return sendJson(res, 200, { providers });
    }

    // Inboxes collection
    if (method === 'GET' && pathname === '/api/inboxes') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { inboxes: [], stats: emptyStats() });
      const status = urlObj.searchParams.get('status') || null;
      return sendJson(res, 200, hub.listInboxes({ status, sessionId: sess.sessionId }));
    }
    if (method === 'POST' && pathname === '/api/inboxes') {
      const body = await readBody();
      const sess = sessionManager.ensure(req, res);
      const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
      const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, 1, maxChannels);
      if (!slot.allowed) {
        return sendRateLimitError(
          res,
          { limit: maxChannels, retryAfterMs: 5000, resetAtMs: Date.now() + 5000 },
          'Active channel limit reached for this session. Delete an unused channel first.'
        );
      }
      try {
        const created = await hub.createInbox({ ...body, sessionId: sess.sessionId, pairId: null });
        return sendJson(res, 201, {
          ...created,
          sessionId: sess.sessionId,
          sessionToken: sess.sessionToken,
        });
      } finally {
        slot.release();
      }
    }
    if (method === 'POST' && pathname === '/api/inboxes/poll-all') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { polledCount: 0, insertedCount: 0, results: [] });
      const summary = await hub.pollAllActive(sess.sessionId);
      return sendJson(res, 200, summary);
    }

    // Inbox item routes
    const inboxSubMatch = /^\/api\/inboxes\/([^/]+)(?:\/(poll|messages|wait))?$/.exec(pathname);
    if (inboxSubMatch) {
      const inboxId = safeDecodeParam(inboxSubMatch[1]);
      const action = inboxSubMatch[2] || '';
      const sess = sessionManager.resolve(req);
      if (!sess) return sendError(res, 404, 'Inbox not found');

      if (!action && method === 'GET') {
        const detail = hub.getInboxDetail(inboxId, sess.sessionId);
        if (!detail) return sendError(res, 404, 'Inbox not found');
        return sendJson(res, 200, detail);
      }

      if (!action && method === 'PATCH') {
        const body = await readBody();
        const existing = db.getInbox(inboxId, { sessionId: sess.sessionId });
        if (!existing) return sendError(res, 404, 'Inbox not found');
        const willActivate =
          existing.status !== 'active' &&
          (body.status === 'active' || (existing.status === 'expired' && body.extendMinutes !== undefined));
        const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
        const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, willActivate ? 1 : 0, maxChannels);
        if (!slot.allowed) {
          return sendChannelLimitError(res, maxChannels);
        }
        try {
          const inbox = hub.updateInbox(inboxId, body, sess.sessionId);
          if (!inbox) return sendError(res, 404, 'Inbox not found');
          return sendJson(res, 200, { inbox });
        } finally {
          slot.release();
        }
      }

      if (!action && method === 'DELETE') {
        const deleted = await hub.deleteInbox(inboxId, sess.sessionId);
        if (!deleted) return sendError(res, 404, 'Inbox not found');
        return sendJson(res, 200, { ok: true, id: inboxId });
      }

      if (action === 'poll' && method === 'POST') {
        const result = await hub.pollInbox(inboxId, sess.sessionId);
        if (!result.found) return sendError(res, 404, 'Inbox not found');
        return sendJson(res, 200, result);
      }

      if (action === 'messages' && method === 'GET') {
        const inbox = db.getInbox(inboxId, { sessionId: sess.sessionId });
        if (!inbox) return sendError(res, 404, 'Inbox not found');
        const messages = hub.listMessages({
          sessionId: sess.sessionId,
          inboxId,
          search: urlObj.searchParams.get('search') || '',
          otpOnly: parseBoolParam(urlObj.searchParams.get('otpOnly')),
          hasLinkOnly: parseBoolParam(urlObj.searchParams.get('hasLinkOnly')),
          unreadOnly: parseBoolParam(urlObj.searchParams.get('unreadOnly')),
          hideWelcome: parseBoolParam(urlObj.searchParams.get('hideWelcome')),
          since: urlObj.searchParams.get('since'),
          limit: urlObj.searchParams.get('limit') || 200,
        });
        return sendJson(res, 200, { inbox, messages });
      }

      if (action === 'wait' && method === 'GET') {
        const waitSlot = rateLimiter
          ? rateLimiter.acquireWaitSlot(sess.sessionId)
          : { allowed: true, release: () => {} };
        if (!waitSlot.allowed) {
          return sendRateLimitError(
            res,
            {
              limit: config?.rateLimit?.maxWaitPerSession ?? 6,
              retryAfterMs: 5000,
              resetAtMs: Date.now() + 5000,
            },
            'Too many concurrent wait requests for this session.'
          );
        }

        const waitLink = createLinkedWaitController(req, res, ctx.shutdownSignal);

        try {
          const result = await hub.waitForMessage(
            inboxId,
            {
              sessionId: sess.sessionId,
              timeoutMs: urlObj.searchParams.get('timeout') || 30_000,
              from: urlObj.searchParams.get('from') || '',
              subject: urlObj.searchParams.get('subject') || '',
              hasOtp: parseBoolParam(urlObj.searchParams.get('hasOtp')),
              hasLink: parseBoolParam(urlObj.searchParams.get('hasLink')),
              since: urlObj.searchParams.get('since'),
              includeWelcome: parseBoolParam(urlObj.searchParams.get('includeWelcome')),
            },
            waitLink.signal
          );

          if (!result) return sendError(res, 404, 'Inbox not found');
          if (result.aborted) {
            if (ctx.shutdownSignal?.aborted && !res.writableEnded && !res.headersSent) {
              res.setHeader('connection', 'close');
              sendError(res, 503, 'Server shutting down');
            }
            return;
          }
          if (!result.matched) {
            return sendJson(res, 408, result);
          }
          return sendJson(res, 200, result);
        } finally {
          waitLink.cleanup();
          waitSlot.release();
        }
      }
    }

    // Messages collection & items
    if (method === 'GET' && pathname === '/api/messages') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { messages: [] });
      const messages = hub.listMessages({
        sessionId: sess.sessionId,
        inboxId: urlObj.searchParams.get('inboxId') || null,
        search: urlObj.searchParams.get('search') || '',
        otpOnly: parseBoolParam(urlObj.searchParams.get('otpOnly')),
        hasLinkOnly: parseBoolParam(urlObj.searchParams.get('hasLinkOnly')),
        unreadOnly: parseBoolParam(urlObj.searchParams.get('unreadOnly')),
        hideWelcome: parseBoolParam(urlObj.searchParams.get('hideWelcome')),
        since: urlObj.searchParams.get('since'),
        limit: urlObj.searchParams.get('limit') || 150,
      });
      return sendJson(res, 200, { messages });
    }

    if (method === 'POST' && pathname === '/api/messages/mark-all-read') {
      const body = await readBody();
      const sess = sessionManager.resolve(req);
      if (!sess) {
        return sendJson(res, 200, { ok: true, mailUpdated: 0, smsUpdated: 0, totalUpdated: 0 });
      }
      const result = hub.markAllRead({
        sessionId: sess.sessionId,
        channel: body.channel || 'all',
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    const msgMatch = /^\/api\/messages\/([^/]+)(?:\/(raw))?$/.exec(pathname);
    if (msgMatch) {
      const msgId = safeDecodeParam(msgMatch[1]);
      const action = msgMatch[2] || '';
      const sess = sessionManager.resolve(req);
      if (!sess) return sendError(res, 404, 'Message not found');

      if (action === 'raw' && (method === 'GET' || method === 'HEAD')) {
        const message = hub.getMessage(msgId, sess.sessionId);
        if (!message) return sendError(res, 404, 'Message not found');
        const safeFileId = String(msgId).replace(/[^a-zA-Z0-9_-]/g, '_');
        return writeCompressedResponse(
          req,
          res,
          200,
          {
            'content-type': 'message/rfc822; charset=utf-8',
            'cache-control': 'no-store',
            'content-disposition': `attachment; filename="message-${safeFileId}.eml"`,
          },
          formatMessageAsEml(message)
        );
      }

      if (!action && method === 'GET') {
        const message = hub.getMessage(msgId, sess.sessionId);
        if (!message) return sendError(res, 404, 'Message not found');
        return sendJson(res, 200, { message });
      }
      if (!action && method === 'PATCH') {
        const body = await readBody();
        const isRead = body.isRead !== false;
        const message = hub.markMessageRead(msgId, isRead, sess.sessionId);
        if (!message) return sendError(res, 404, 'Message not found');
        return sendJson(res, 200, { message });
      }
      if (!action && method === 'DELETE') {
        const deleted = await hub.deleteMessage(msgId, sess.sessionId);
        if (!deleted) return sendError(res, 404, 'Message not found');
        return sendJson(res, 200, { ok: true, id: msgId });
      }
    }

    // Stateless extractor preview
    if (method === 'POST' && pathname === '/api/extract') {
      const body = await readBody();
      const artifacts = hub.extractPreview(body);
      return sendJson(res, 200, { artifacts });
    }

    // Synthetic QA Persona generator
    if (method === 'POST' && pathname === '/api/persona/generate') {
      const body = await readBody();
      const persona = generateQaPersona({
        country: body.country || 'US',
        handle: body.handle || '',
      });
      return sendJson(res, 200, { persona });
    }

    // Session Export (JSON or CSV)
    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/export') {
      const sess = sessionManager.resolve(req);
      const format = String(urlObj.searchParams.get('format') || 'json').trim().toLowerCase();
      const pairs = sess ? db.listPairs({ sessionId: sess.sessionId }) : [];
      const inboxes = sess ? db.listInboxes({ sessionId: sess.sessionId }) : [];
      const smsNumbers = sess ? db.listSmsNumbers({ sessionId: sess.sessionId }) : [];
      const mailMessages = sess ? db.listMessages({ sessionId: sess.sessionId, limit: 500 }) : [];
      const smsMessages = sess ? db.listSmsMessages({ sessionId: sess.sessionId, limit: 500 }) : [];

      if (format === 'csv') {
        return writeCompressedResponse(
          req,
          res,
          200,
          {
            'content-type': 'text/csv; charset=utf-8',
            'cache-control': 'no-store',
            'content-disposition': 'attachment; filename="otp-hub-otps.csv"',
          },
          buildExportCsv(mailMessages, smsMessages)
        );
      }

      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          sessionId: sess?.sessionId || null,
          pairs,
          inboxes,
          smsNumbers,
          mailMessages,
          smsMessages,
        },
        null,
        2
      );
      return writeCompressedResponse(
        req,
        res,
        200,
        {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-disposition': 'attachment; filename="otp-hub-session.json"',
        },
        payload
      );
    }

    // Settings
    if (method === 'GET' && pathname === '/api/settings') {
      const sess = sessionManager.resolve(req);
      return sendJson(res, 200, { settings: hub.getSettings(sess?.sessionId || null) });
    }
    if (method === 'PATCH' && pathname === '/api/settings') {
      const body = await readBody();
      const sess = sessionManager.ensure(req, res);
      const settings = hub.updateSettings(body, sess.sessionId);
      return sendJson(res, 200, { settings });
    }

    // Paired Mail + SMS Identities
    if (method === 'GET' && pathname === '/api/pairs') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { pairs: [], stats: emptyStats() });
      return sendJson(res, 200, smsService.listPairs(sess.sessionId));
    }
    if (method === 'POST' && pathname === '/api/pairs') {
      const body = await readBody();
      const sess = sessionManager.ensure(req, res);
      const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
      const reqProvider = String(body.smsProvider || 'auto').trim();
      const reqDigits = normalizePhoneDigits(body.smsPhoneDigits || '');
      const alreadyActiveInSession = reqDigits
        ? db.listSmsNumbers({ sessionId: sess.sessionId, status: 'active' }).some(
            (n) => n.phoneDigits === reqDigits && (reqProvider === 'auto' || n.provider === reqProvider)
          )
        : false;
      const delta = alreadyActiveInSession ? 1 : 2;
      const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, delta, maxChannels);
      if (!slot.allowed) {
        return sendRateLimitError(
          res,
          { limit: maxChannels, retryAfterMs: 5000, resetAtMs: Date.now() + 5000 },
          'Active channel limit reached for this session. Delete an unused channel first.'
        );
      }
      try {
        const pair = await smsService.createPairedIdentity({ ...body, sessionId: sess.sessionId });
        return sendJson(res, 201, {
          ...pair,
          sessionId: sess.sessionId,
          sessionToken: sess.sessionToken,
        });
      } finally {
        slot.release();
      }
    }
    if (method === 'POST' && pathname === '/api/pairs/batch') {
      const body = await readBody();
      const sess = sessionManager.ensure(req, res);
      const rawCount = Number(body.count);
      const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(5, Math.round(rawCount))) : 3;
      const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
      const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, count * 2, maxChannels);
      if (!slot.allowed) {
        return sendChannelLimitError(res, maxChannels);
      }
      try {
        const batch = await smsService.createBatchPairs({ ...body, count, sessionId: sess.sessionId });
        return sendJson(res, 201, {
          ...batch,
          sessionId: sess.sessionId,
          sessionToken: sess.sessionToken,
        });
      } finally {
        slot.release();
      }
    }

    const pairMatch = /^\/api\/pairs\/([^/]+)(?:\/(poll|rotate-email|rotate-sms|wait))?$/.exec(pathname);
    if (pairMatch) {
      const pairId = safeDecodeParam(pairMatch[1]);
      const action = pairMatch[2] || '';
      const sess = sessionManager.resolve(req);
      if (!sess) return sendError(res, 404, 'Pair not found');

      if (!action && method === 'GET') {
        const detail = smsService.getPair(pairId, sess.sessionId);
        if (!detail) return sendError(res, 404, 'Pair not found');
        return sendJson(res, 200, detail);
      }
      if (!action && method === 'DELETE') {
        const deleted = await smsService.deletePair(pairId, sess.sessionId);
        if (!deleted) return sendError(res, 404, 'Pair not found');
        return sendJson(res, 200, { ok: true, pairId });
      }
      if (action === 'poll' && method === 'POST') {
        const resPoll = await smsService.pollPair(pairId, sess.sessionId);
        if (!resPoll) return sendError(res, 404, 'Pair not found');
        return sendJson(res, 200, resPoll);
      }
      if (action === 'rotate-email' && method === 'POST') {
        const body = await readBody();
        const pair = db.getPair(pairId, { sessionId: sess.sessionId });
        if (!pair) return sendError(res, 404, 'Pair not found');
        const rotLock = tryAcquirePairRotationLock(ctx, pairId, 'mail');
        if (!rotLock.allowed) {
          return sendRateLimitError(
            res,
            { limit: 1, retryAfterMs: 1000, resetAtMs: Date.now() + 1000 },
            'Rotation already in progress for this pair channel.'
          );
        }
        try {
          const delta = pair.inbox && pair.inbox.status === 'active' ? 0 : 1;
          const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
          const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, delta, maxChannels);
          if (!slot.allowed) {
            return sendChannelLimitError(res, maxChannels);
          }
          try {
            const updated = await smsService.rotatePairEmail(pairId, body, sess.sessionId);
            if (!updated) return sendError(res, 404, 'Pair not found');
            return sendJson(res, 200, { pair: updated });
          } finally {
            slot.release();
          }
        } finally {
          rotLock.release();
        }
      }
      if (action === 'rotate-sms' && method === 'POST') {
        const body = await readBody();
        const pair = db.getPair(pairId, { sessionId: sess.sessionId });
        if (!pair) return sendError(res, 404, 'Pair not found');
        const rotLock = tryAcquirePairRotationLock(ctx, pairId, 'sms');
        if (!rotLock.allowed) {
          return sendRateLimitError(
            res,
            { limit: 1, retryAfterMs: 1000, resetAtMs: Date.now() + 1000 },
            'Rotation already in progress for this pair channel.'
          );
        }
        try {
          const delta = pair.smsNumber && pair.smsNumber.status === 'active' ? 0 : 1;
          const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
          const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, delta, maxChannels);
          if (!slot.allowed) {
            return sendChannelLimitError(res, maxChannels);
          }
          try {
            const updated = await smsService.rotatePairSms(pairId, body, sess.sessionId);
            if (!updated) return sendError(res, 404, 'Pair not found');
            return sendJson(res, 200, { pair: updated });
          } finally {
            slot.release();
          }
        } finally {
          rotLock.release();
        }
      }
      if (action === 'wait' && method === 'GET') {
        const pair = db.getPair(pairId, { sessionId: sess.sessionId });
        if (!pair) return sendError(res, 404, 'Pair not found');

        const channel = String(urlObj.searchParams.get('channel') || 'any').toLowerCase();
        const willReactivateSms =
          channel !== 'mail' && Boolean(pair.smsNumber) && pair.smsNumber.status !== 'active';
        const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
        const channelSlot = tryReserveChannelSlots(
          ctx,
          db,
          sess.sessionId,
          willReactivateSms ? 1 : 0,
          maxChannels
        );
        if (!channelSlot.allowed) {
          return sendChannelLimitError(res, maxChannels);
        }

        const waitSlot = rateLimiter
          ? rateLimiter.acquireWaitSlot(sess.sessionId)
          : { allowed: true, release: () => {} };
        if (!waitSlot.allowed) {
          channelSlot.release();
          return sendRateLimitError(
            res,
            {
              limit: config?.rateLimit?.maxWaitPerSession ?? 6,
              retryAfterMs: 5000,
              resetAtMs: Date.now() + 5000,
            },
            'Too many concurrent wait requests for this session.'
          );
        }

        const waitLink = createLinkedWaitController(req, res, ctx.shutdownSignal);

        try {
          let waitPromise;
          try {
            waitPromise = smsService.waitForPair(
              pairId,
              {
                sessionId: sess.sessionId,
                channel: urlObj.searchParams.get('channel') || 'any',
                timeoutMs: urlObj.searchParams.get('timeout') || 45_000,
                from: urlObj.searchParams.get('from') || '',
                subject: urlObj.searchParams.get('subject') || '',
                sender: urlObj.searchParams.get('sender') || '',
                contains: urlObj.searchParams.get('contains') || '',
                hasOtp: parseBoolParam(urlObj.searchParams.get('hasOtp')),
                hasLink: parseBoolParam(urlObj.searchParams.get('hasLink')),
                since: urlObj.searchParams.get('since'),
                includeWelcome: parseBoolParam(urlObj.searchParams.get('includeWelcome')),
                includeHistorical: parseBoolParam(urlObj.searchParams.get('includeHistorical')),
              },
              waitLink.signal
            );
          } finally {
            channelSlot.release();
          }
          const result = await waitPromise;
          if (!result) return sendError(res, 404, 'Pair not found');
          if (result.aborted) {
            if (ctx.shutdownSignal?.aborted && !res.writableEnded && !res.headersSent) {
              res.setHeader('connection', 'close');
              sendError(res, 503, 'Server shutting down');
            }
            return;
          }
          if (!result.matched) return sendJson(res, 408, result);
          return sendJson(res, 200, result);
        } finally {
          waitLink.cleanup();
          waitSlot.release();
        }
      }
    }

    // --- Temp-SMS Endpoints ---
    if (method === 'GET' && pathname === '/api/sms/providers') {
      return sendJson(res, 200, { providers: smsRegistry.listProviders() });
    }
    if (method === 'POST' && pathname === '/api/sms/providers/check') {
      await smsRegistry.checkAllHealth(true);
      const providers = smsRegistry.listProviders();
      events.publish('sms.providers_checked', { providers }, { broadcast: true });
      return sendJson(res, 200, { providers });
    }

    if (method === 'GET' && pathname === '/api/sms/catalog') {
      const provider = urlObj.searchParams.get('provider') || 'auto';
      const country = urlObj.searchParams.get('country') || '';
      const force = parseBoolParam(urlObj.searchParams.get('force'));
      const catalog = await smsService.listCatalog({ provider, country, force });
      return sendJson(res, 200, { numbers: catalog });
    }

    if (method === 'GET' && pathname === '/api/sms/numbers') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { numbers: [], stats: emptyStats() });
      const status = urlObj.searchParams.get('status') || null;
      return sendJson(res, 200, smsService.listNumbers({ status, sessionId: sess.sessionId }));
    }
    if (method === 'POST' && pathname === '/api/sms/numbers') {
      const body = await readBody();
      const sess = sessionManager.ensure(req, res);
      const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
      const reqProvider = String(body.provider || 'auto').trim();
      const reqDigits = normalizePhoneDigits(body.phoneDigits || body.phoneNumber || '');
      const alreadyActiveInSession = reqDigits
        ? db.listSmsNumbers({ sessionId: sess.sessionId, status: 'active' }).some(
            (n) => n.phoneDigits === reqDigits && (reqProvider === 'auto' || n.provider === reqProvider)
          )
        : false;
      const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, alreadyActiveInSession ? 0 : 1, maxChannels);
      if (!slot.allowed) {
        return sendRateLimitError(
          res,
          { limit: maxChannels, retryAfterMs: 5000, resetAtMs: Date.now() + 5000 },
          'Active channel limit reached for this session. Delete an unused channel first.'
        );
      }
      try {
        const claimed = await smsService.claimNumber({ ...body, sessionId: sess.sessionId, pairId: null });
        return sendJson(res, claimed.alreadyClaimed ? 200 : 201, {
          ...claimed,
          sessionId: sess.sessionId,
          sessionToken: sess.sessionToken,
        });
      } finally {
        slot.release();
      }
    }
    if (method === 'POST' && pathname === '/api/sms/numbers/poll-all') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { polledCount: 0, insertedCount: 0, results: [] });
      const summary = await smsService.pollAllActive(sess.sessionId);
      return sendJson(res, 200, summary);
    }

    const smsNumMatch = /^\/api\/sms\/numbers\/([^/]+)(?:\/(poll|messages|wait))?$/.exec(pathname);
    if (smsNumMatch) {
      const numberId = safeDecodeParam(smsNumMatch[1]);
      const action = smsNumMatch[2] || '';
      const sess = sessionManager.resolve(req);
      if (!sess) return sendError(res, 404, 'SMS number not found');

      if (!action && method === 'GET') {
        const detail = smsService.getNumberDetail(numberId, sess.sessionId);
        if (!detail) return sendError(res, 404, 'SMS number not found');
        return sendJson(res, 200, detail);
      }

      if (!action && method === 'PATCH') {
        const body = await readBody();
        const existing = db.getSmsNumber(numberId, { sessionId: sess.sessionId });
        if (!existing) return sendError(res, 404, 'SMS number not found');
        const willActivate = existing.status !== 'active' && body.status === 'active';
        const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
        const slot = tryReserveChannelSlots(ctx, db, sess.sessionId, willActivate ? 1 : 0, maxChannels);
        if (!slot.allowed) {
          return sendChannelLimitError(res, maxChannels);
        }
        try {
          const number = smsService.updateNumber(numberId, body, sess.sessionId);
          if (!number) return sendError(res, 404, 'SMS number not found');
          return sendJson(res, 200, { number });
        } finally {
          slot.release();
        }
      }

      if (!action && method === 'DELETE') {
        const deleted = smsService.deleteNumber(numberId, sess.sessionId);
        if (!deleted) return sendError(res, 404, 'SMS number not found');
        return sendJson(res, 200, { ok: true, id: numberId });
      }

      if (action === 'poll' && method === 'POST') {
        const result = await smsService.pollNumber(numberId, sess.sessionId);
        if (!result.found) return sendError(res, 404, 'SMS number not found');
        return sendJson(res, 200, result);
      }

      if (action === 'messages' && method === 'GET') {
        const number = db.getSmsNumber(numberId, { sessionId: sess.sessionId });
        if (!number) return sendError(res, 404, 'SMS number not found');
        const messages = smsService.listMessages({
          sessionId: sess.sessionId,
          numberId,
          search: urlObj.searchParams.get('search') || '',
          otpOnly: parseBoolParam(urlObj.searchParams.get('otpOnly')),
          hasLinkOnly: parseBoolParam(urlObj.searchParams.get('hasLinkOnly')),
          unreadOnly: parseBoolParam(urlObj.searchParams.get('unreadOnly')),
          hideHistorical: parseBoolParam(urlObj.searchParams.get('hideHistorical')),
          since: urlObj.searchParams.get('since'),
          limit: urlObj.searchParams.get('limit') || 200,
        });
        return sendJson(res, 200, { number, messages });
      }

      if (action === 'wait' && method === 'GET') {
        const existingNum = db.getSmsNumber(numberId, { sessionId: sess.sessionId });
        if (!existingNum) return sendError(res, 404, 'SMS number not found');

        const maxChannels = config?.rateLimit?.maxActiveChannelsPerSession ?? 20;
        const willReactivate = existingNum.status !== 'active';
        const channelSlot = tryReserveChannelSlots(
          ctx,
          db,
          sess.sessionId,
          willReactivate ? 1 : 0,
          maxChannels
        );
        if (!channelSlot.allowed) {
          return sendChannelLimitError(res, maxChannels);
        }

        const waitSlot = rateLimiter
          ? rateLimiter.acquireWaitSlot(sess.sessionId)
          : { allowed: true, release: () => {} };
        if (!waitSlot.allowed) {
          channelSlot.release();
          return sendRateLimitError(
            res,
            {
              limit: config?.rateLimit?.maxWaitPerSession ?? 6,
              retryAfterMs: 5000,
              resetAtMs: Date.now() + 5000,
            },
            'Too many concurrent wait requests for this session.'
          );
        }

        const waitLink = createLinkedWaitController(req, res, ctx.shutdownSignal);

        try {
          let waitPromise;
          try {
            waitPromise = smsService.waitForSms(
              numberId,
              {
                sessionId: sess.sessionId,
                timeoutMs: urlObj.searchParams.get('timeout') || 45_000,
                sender: urlObj.searchParams.get('sender') || '',
                contains: urlObj.searchParams.get('contains') || '',
                hasOtp: parseBoolParam(urlObj.searchParams.get('hasOtp')),
                hasLink: parseBoolParam(urlObj.searchParams.get('hasLink')),
                since: urlObj.searchParams.get('since'),
                includeHistorical: parseBoolParam(urlObj.searchParams.get('includeHistorical')),
              },
              waitLink.signal
            );
          } finally {
            channelSlot.release();
          }
          const result = await waitPromise;

          if (!result) return sendError(res, 404, 'SMS number not found');
          if (result.aborted) {
            if (ctx.shutdownSignal?.aborted && !res.writableEnded && !res.headersSent) {
              res.setHeader('connection', 'close');
              sendError(res, 503, 'Server shutting down');
            }
            return;
          }
          if (!result.matched) {
            return sendJson(res, 408, result);
          }
          return sendJson(res, 200, result);
        } finally {
          waitLink.cleanup();
          waitSlot.release();
        }
      }
    }

    if (method === 'GET' && pathname === '/api/sms/messages') {
      const sess = sessionManager.resolve(req);
      if (!sess) return sendJson(res, 200, { messages: [] });
      const messages = smsService.listMessages({
        sessionId: sess.sessionId,
        numberId: urlObj.searchParams.get('numberId') || null,
        search: urlObj.searchParams.get('search') || '',
        otpOnly: parseBoolParam(urlObj.searchParams.get('otpOnly')),
        hasLinkOnly: parseBoolParam(urlObj.searchParams.get('hasLinkOnly')),
        unreadOnly: parseBoolParam(urlObj.searchParams.get('unreadOnly')),
        hideHistorical: parseBoolParam(urlObj.searchParams.get('hideHistorical')),
        since: urlObj.searchParams.get('since'),
        limit: urlObj.searchParams.get('limit') || 150,
      });
      return sendJson(res, 200, { messages });
    }

    const smsMsgMatch = /^\/api\/sms\/messages\/([^/]+)$/.exec(pathname);
    if (smsMsgMatch) {
      const smsMsgId = safeDecodeParam(smsMsgMatch[1]);
      const sess = sessionManager.resolve(req);
      if (!sess) return sendError(res, 404, 'SMS message not found');

      if (method === 'GET') {
        const message = smsService.getMessage(smsMsgId, sess.sessionId);
        if (!message) return sendError(res, 404, 'SMS message not found');
        return sendJson(res, 200, { message });
      }
      if (method === 'PATCH') {
        const body = await readBody();
        const isRead = body.isRead !== false;
        const message = smsService.markMessageRead(smsMsgId, isRead, sess.sessionId);
        if (!message) return sendError(res, 404, 'SMS message not found');
        return sendJson(res, 200, { message });
      }
      if (method === 'DELETE') {
        const deleted = smsService.deleteMessage(smsMsgId, sess.sessionId);
        if (!deleted) return sendError(res, 404, 'SMS message not found');
        return sendJson(res, 200, { ok: true, id: smsMsgId });
      }
    }

    return sendError(res, 404, `Route not found: ${method} ${pathname}`);
  } catch (err) {
    if (err instanceof ProviderError || err instanceof SmsProviderError) {
      const status = err.status >= 400 && err.status < 600 ? err.status : 502;
      return sendError(res, status, err.message, {
        provider: err.providerId,
        rateLimited: err.rateLimited,
        retryAfterMs: err.retryAfterMs,
        blocked: Boolean(err.blocked),
      });
    }
    const status = err?.status && Number.isInteger(err.status) ? err.status : 500;
    if (err?.connectionClose && !res.writableEnded && !res.headersSent) {
      res.setHeader('connection', 'close');
    }
    const isProd = process.env.NODE_ENV === 'production';
    if (status >= 500 && isProd) {
      console.error('Unhandled API route error:', err);
    }
    const clientMessage = status >= 500 && isProd ? 'Internal server error' : err?.message || 'Internal server error';
    sendError(res, status, clientMessage);
    if (err?.destroySocket) {
      const sock = req.socket || res.socket;
      let timer = null;
      const cleanupSocket = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        res.off('close', cleanupSocket);
        if (!req.destroyed) req.destroy();
        if (sock && !sock.destroyed) sock.destroy();
      };
      if (res.writableFinished) {
        timer = setTimeout(cleanupSocket, 15);
        timer.unref?.();
        res.once('close', cleanupSocket);
      } else {
        res.once('finish', () => {
          timer = setTimeout(cleanupSocket, 15);
          timer.unref?.();
        });
        res.once('close', cleanupSocket);
      }
    }
    return;
  }
}
