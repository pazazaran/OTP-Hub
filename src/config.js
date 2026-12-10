import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null || typeof value === 'boolean') return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  const num = Number(typeof value === 'string' ? value.trim() : value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function parseStr(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function parseBool(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
    if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  }
  return fallback;
}

function parseOrigins(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return Object.freeze(
    list
      .map((item) => String(item).trim().replace(/\/+$/, ''))
      .filter((item) => Boolean(item) && item !== '*')
  );
}

function parseProxyMode(rawMode, trustProxyBool) {
  if (typeof rawMode === 'string') {
    const m = rawMode.trim().toLowerCase();
    if (m === 'none' || m === 'cloudflare' || m === 'xff') return m;
  }
  return trustProxyBool ? 'xff' : 'none';
}

export function loadConfig(overrides = {}) {
  const rl = overrides.rateLimit && typeof overrides.rateLimit === 'object' ? overrides.rateLimit : {};
  const rateLimit = Object.freeze({
    enabled: rl.enabled === undefined ? true : Boolean(rl.enabled),
    windowMs: clampInt(rl.windowMs ?? process.env.RATE_LIMIT_WINDOW_MS, 60_000, 1000, 3_600_000),
    provisionMax: clampInt(rl.provisionMax ?? process.env.RATE_LIMIT_PROVISION_MAX, 20, 1, 10_000),
    probeMax: clampInt(rl.probeMax ?? process.env.RATE_LIMIT_PROBE_MAX, 30, 1, 10_000),
    apiMax: clampInt(rl.apiMax ?? process.env.RATE_LIMIT_API_MAX, 180, 1, 100_000),
    maxSsePerIp: clampInt(rl.maxSsePerIp ?? process.env.MAX_SSE_PER_IP, 10, 1, 1000),
    maxSseGlobal: clampInt(rl.maxSseGlobal ?? process.env.MAX_SSE_GLOBAL, 200, 1, 10_000),
    maxWaitPerSession: clampInt(rl.maxWaitPerSession ?? process.env.MAX_WAIT_PER_SESSION, 6, 1, 1000),
    maxActiveChannelsPerSession: clampInt(
      rl.maxActiveChannelsPerSession ?? process.env.MAX_ACTIVE_CHANNELS_PER_SESSION,
      20,
      1,
      1000
    ),
  });

  const dbPath = parseStr(
    overrides.dbPath ?? process.env.DB_PATH,
    path.join(PROJECT_ROOT, 'data', 'otp-hub.sqlite')
  );

  const rawTrustProxy = parseBool(overrides.trustProxy ?? process.env.TRUST_PROXY, false);
  const proxyMode = parseProxyMode(overrides.proxyMode ?? process.env.PROXY_MODE, rawTrustProxy);
  const trustProxy = proxyMode !== 'none';
  const trustProxyHops = clampInt(overrides.trustProxyHops ?? process.env.TRUST_PROXY_HOPS, 1, 1, 10);
  const retentionHours = clampInt(overrides.retentionHours ?? process.env.RETENTION_HOURS, 24, 1, 720);

  return Object.freeze({
    host: parseStr(overrides.host ?? process.env.HOST, '127.0.0.1'),
    port: clampInt(overrides.port ?? process.env.PORT, 3847, 0, 65535),
    dbPath,
    publicDir: overrides.publicDir ?? path.join(PROJECT_ROOT, 'public'),
    trustProxy,
    proxyMode,
    trustProxyHops,
    retentionHours,
    sessionSecret: parseStr(overrides.sessionSecret ?? process.env.SESSION_SECRET, null),
    corsOrigins: parseOrigins(overrides.corsOrigins ?? overrides.corsOrigin ?? process.env.CORS_ORIGIN),
    rateLimit,
    defaultPollIntervalMs: clampInt(
      overrides.defaultPollIntervalMs ?? process.env.DEFAULT_POLL_INTERVAL_MS,
      5000,
      2000,
      300000
    ),
    defaultTtlMinutes: clampInt(
      overrides.defaultTtlMinutes ?? process.env.DEFAULT_TTL_MINUTES,
      60,
      1,
      10080
    ),
    providerMinSpacingMs: overrides.providerMinSpacingMs ?? 800,
    requestTimeoutMs: overrides.requestTimeoutMs ?? 10000,
    bodyReadTimeoutMs: clampInt(
      overrides.bodyReadTimeoutMs ?? process.env.BODY_READ_TIMEOUT_MS,
      15_000,
      50,
      120_000
    ),
  });
}
