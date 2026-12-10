import { parseRetryAfterMs, safeFetchText } from '../../utils/http.js';
import { decodeHtmlEntities } from '../../utils/mime.js';

const DEFAULT_USER_AGENT = 'OtpHub/1.0';

/**
 * Resolves a scraped href against an allowlisted provider base URL, rejecting cross-origin targets.
 */
export function resolveSameOriginUrl(rawHref, baseUrl) {
  if (!rawHref || typeof rawHref !== 'string') return null;
  try {
    const allowedOrigin = new URL(baseUrl).origin;
    const resolved = new URL(rawHref.trim(), allowedOrigin);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
    if (resolved.origin !== allowedOrigin) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

export class SmsProviderError extends Error {
  constructor(providerId, message, options = {}) {
    super(message);
    this.name = 'SmsProviderError';
    this.providerId = providerId;
    this.status = options.status ?? 0;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.rateLimited = Boolean(options.rateLimited || options.status === 429);
    this.blocked = Boolean(options.blocked);
  }
}

export async function fetchHtml(url, options = {}) {
  const { timeoutMs = 9000, signal: externalSignal, maxBytes, maxRedirects } = options;

  try {
    const { res, text } = await safeFetchText(url, {
      method: 'GET',
      headers: {
        'user-agent': DEFAULT_USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      timeoutMs,
      signal: externalSignal,
      maxBytes,
      maxRedirects,
    });

    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    const isCfBlock =
      (res.status === 403 || res.status === 503) &&
      /(?:cf-browser-verification|challenges\.cloudflare\.com|<title>\s*Just a moment|turnstile)/i.test(text);

    return {
      ok: res.ok && !isCfBlock,
      status: res.status,
      blocked: isCfBlock,
      retryAfterMs,
      text,
      error: isCfBlock
        ? `Blocked by anti-bot challenge (HTTP ${res.status})`
        : res.ok
          ? null
          : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      blocked: false,
      retryAfterMs: null,
      text: '',
      error:
        err?.name === 'TimeoutError'
          ? `Request timed out after ${timeoutMs}ms`
          : err?.message || 'Network request failed',
    };
  }
}

export function stripHtmlTags(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const noScripts = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  return decodeHtmlEntities(noScripts.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePhoneDigits(raw) {
  return String(raw || '').replace(/\D+/g, '');
}

const THREE_DIGIT_PREFIXES = {
  351: 'PT',
  353: 'IE',
  358: 'FI',
  359: 'BG',
  371: 'LV',
  372: 'EE',
  852: 'HK',
};

const TWO_DIGIT_PREFIXES = {
  27: 'ZA',
  30: 'GR',
  31: 'NL',
  32: 'BE',
  33: 'FR',
  34: 'ES',
  39: 'IT',
  40: 'RO',
  41: 'CH',
  43: 'AT',
  44: 'UK',
  45: 'DK',
  46: 'SE',
  47: 'NO',
  48: 'PL',
  49: 'DE',
  52: 'MX',
  55: 'BR',
  60: 'MY',
  61: 'AU',
  62: 'ID',
  63: 'PH',
  64: 'NZ',
  65: 'SG',
  86: 'CN',
  91: 'IN',
};

export function detectCountryFromDigits(digits) {
  const clean = normalizePhoneDigits(digits);
  if (!clean) return 'INTL';
  const p3 = clean.slice(0, 3);
  if (THREE_DIGIT_PREFIXES[p3]) return THREE_DIGIT_PREFIXES[p3];
  const p2 = clean.slice(0, 2);
  if (TWO_DIGIT_PREFIXES[p2]) return TWO_DIGIT_PREFIXES[p2];
  if (clean.startsWith('1') && clean.length === 11) return 'US';
  return 'INTL';
}

export function formatPhoneDisplay(digits) {
  const clean = normalizePhoneDigits(digits);
  if (!clean) return '';
  if (clean.length === 11 && clean.startsWith('1')) {
    return `+1 (${clean.slice(1, 4)}) ${clean.slice(4, 7)}-${clean.slice(7)}`;
  }
  if (clean.startsWith('44') && clean.length >= 11) {
    return `+44 ${clean.slice(2, 6)} ${clean.slice(6)}`;
  }
  return `+${clean}`;
}

export function parseRelativeAgeToTimestamp(ageText, now = Date.now()) {
  const text = String(ageText || '').trim().toLowerCase();
  if (!text) return now;
  if (text.includes('just now') || text === 'now') return now;

  const m = /(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|month|months)\b/i.exec(
    text
  );
  if (!m) return now;

  const value = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (!Number.isFinite(value)) return now;

  let multMs = 1000;
  if (unit.startsWith('mo')) multMs = 30 * 86_400_000;
  else if (unit.startsWith('s')) multMs = 1000;
  else if (unit.startsWith('m')) multMs = 60_000;
  else if (unit.startsWith('h')) multMs = 3_600_000;
  else if (unit.startsWith('d')) multMs = 86_400_000;
  else if (unit.startsWith('w')) multMs = 7 * 86_400_000;

  return Math.max(0, now - value * multMs);
}

export function computeSmsFreshness(latestMessageAt, messageCount = 0, now = Date.now()) {
  if (!messageCount) return { score: 10, tier: 'new' };
  if (!latestMessageAt) return { score: 40, tier: 'active' };
  const ageMs = Math.max(0, now - latestMessageAt);
  if (ageMs <= 15 * 60_000) return { score: 100, tier: 'live' };
  if (ageMs <= 2 * 3_600_000) return { score: 80, tier: 'active' };
  if (ageMs <= 24 * 3_600_000) return { score: 50, tier: 'quiet' };
  return { score: 25, tier: 'quiet' };
}

export function parseUtcDateTimeToMs(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const m = /(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2})?)/.exec(raw.trim());
  if (!m) return null;
  const timePart = m[2].length === 5 ? `${m[2]}:00` : m[2];
  const parsed = Date.parse(`${m[1]}T${timePart}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatServiceAge(tsMs, now = Date.now()) {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return null;
  const diffMs = Math.max(0, now - tsMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.floor(diffMs / 86_400_000);
  if (days < 14) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (days < 60) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}
