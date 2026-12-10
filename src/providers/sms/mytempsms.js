import { sha256 } from '../../utils/random.js';
import {
  detectCountryFromDigits,
  fetchHtml,
  formatPhoneDisplay,
  normalizePhoneDigits,
  parseRelativeAgeToTimestamp,
  resolveSameOriginUrl,
  SmsProviderError,
  stripHtmlTags,
} from './helpers.js';

const BASE_URL = 'https://mytempsms.com';
const RECENTLY_ADDED_URL = `${BASE_URL}/receive-sms-online/recently-added-phone-number.html`;

const COUNTRY_PAGES = [
  { country: 'US', url: `${BASE_URL}/receive-sms-online/usa-phone-number.html` },
  { country: 'UK', url: `${BASE_URL}/receive-sms-online/uk-phone-number.html` },
  { country: 'CA', url: `${BASE_URL}/receive-sms-online/canada-phone-number.html` },
  { country: 'FR', url: `${BASE_URL}/receive-sms-online/france-phone-number.html` },
  { country: 'HK', url: `${BASE_URL}/receive-sms-online/hongkong-phone-number.html` },
  { country: 'MY', url: `${BASE_URL}/receive-sms-online/malaysia-phone-number.html` },
  { country: 'PH', url: `${BASE_URL}/receive-sms-online/philippines-phone-number.html` },
  { country: 'ID', url: `${BASE_URL}/receive-sms-online/indonesia-phone-number.html` },
];

const SLUG_COUNTRY_MAP = {
  usa: 'US',
  us: 'US',
  uk: 'UK',
  canada: 'CA',
  france: 'FR',
  hongkong: 'HK',
  malaysia: 'MY',
  philippines: 'PH',
  indonesia: 'ID',
  germany: 'DE',
  spain: 'ES',
  netherlands: 'NL',
  finland: 'FI',
  sweden: 'SE',
  poland: 'PL',
  australia: 'AU',
};

function detectCountryFromSlug(url, fallbackCountry, digits) {
  const m = /\/receive-sms-online\/([a-z]+)-phone-number-\d+\.html/i.exec(String(url || ''));
  if (m) {
    const mapped = SLUG_COUNTRY_MAP[m[1].toLowerCase()];
    if (mapped) return mapped;
  }
  if (fallbackCountry) return fallbackCountry;
  return detectCountryFromDigits(digits);
}

function extractItemListEntries(html) {
  const items = [];
  const scriptRe = /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match;

  while ((match = scriptRe.exec(String(html || ''))) !== null) {
    let parsed;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue;
    }

    const candidates = Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed];
    for (const node of candidates) {
      if (!Array.isArray(node?.itemListElement)) continue;
      for (const el of node.itemListElement) {
        if (el?.name && el?.url) items.push(el);
      }
    }
  }
  return items;
}

export function parseMyTempSmsCatalog(html, fallbackCountry = '', { isRecentlyAddedPage = false } = {}) {
  const seen = new Set();
  const entries = [];
  const rawHtml = String(html || '');
  const listItems = extractItemListEntries(rawHtml);

  for (const item of listItems) {
    const rawName = String(item.name || '').trim();
    const rawUrl = String(item.url || '').trim();
    if (!rawName.startsWith('+') || rawName.includes('*')) continue;
    if (!rawUrl || rawUrl.includes('/buy_phone')) continue;
    if (!/\/receive-sms-online\/[a-z-]+-phone-number-\d+\.html/i.test(rawUrl)) continue;

    const digits = normalizePhoneDigits(rawName);
    if (!digits || digits.length < 7 || seen.has(digits)) continue;
    seen.add(digits);

    const url = resolveSameOriginUrl(rawUrl, BASE_URL);
    if (!url) continue;
    let relPath = rawUrl;
    try {
      relPath = new URL(url).pathname;
    } catch {
      // keep rawUrl
    }

    let isNew = Boolean(isRecentlyAddedPage);
    if (!isNew) {
      const hrefToken = `href="${relPath}"`;
      const idx = rawHtml.indexOf(hrefToken);
      if (idx > 0) {
        const beforeChunk = rawHtml.slice(Math.max(0, idx - 500), idx);
        if (/phone-category-badge\s+phone-new|recently-added-phone-number\.html|\bNEW\b/i.test(beforeChunk)) {
          isNew = true;
        }
      }
    }

    entries.push({
      provider: 'mytempsms',
      phoneDigits: digits,
      phoneNumber: `+${digits}`,
      displayNumber: formatPhoneDisplay(digits),
      country: detectCountryFromSlug(url, fallbackCountry, digits),
      sourceUrl: url,
      addedAt: null,
      addedText: isNew ? 'Added < 15d ago' : null,
      addedWindowDays: isNew ? 15 : null,
      isNew,
      inServiceSource: isNew ? 'new_badge' : null,
      trustTier: 'high',
      trustScore: isNew ? 94 : 90,
    });
  }

  return entries;
}

export function parseMyTempSmsMessages(html, phoneDigits, now = Date.now()) {
  const chunks = String(html || '').split(/<article\b[^>]*class="[^"]*\bsms-item\b[^"]*"[^>]*>/i);
  if (chunks.length <= 1) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i += 1) {
    const endIdx = chunks[i].indexOf('</article>');
    const card = endIdx >= 0 ? chunks[i].slice(0, endIdx) : chunks[i];

    const senderMatch = /<span\b[^>]*class="[^"]*\bsms-sender-name\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(card);
    const bodyMatch = /<div\b[^>]*class="[^"]*\bsms-message\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(card);
    const timeMatch = /<time\b[^>]*class="[^"]*\bsms-time\b[^"]*"[^>]*>([\s\S]*?)<\/time>/i.exec(card);

    if (!bodyMatch) continue;

    const sender = stripHtmlTags(senderMatch?.[1] || '') || 'Unknown';
    const ageText = stripHtmlTags(timeMatch?.[1] || '');
    const body = stripHtmlTags(bodyMatch[1]);
    if (!body) continue;

    const externalId = sha256(`mytempsms|${phoneDigits}|${sender}|${body}`);
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    messages.push({
      externalId,
      sender,
      body,
      ageText,
      receivedAt: parseRelativeAgeToTimestamp(ageText, now),
    });
  }

  return messages;
}

export const mytempsmsProvider = {
  id: 'mytempsms',
  label: 'MyTempSMS',
  description: 'High-trust US, UK, CA, FR & APAC numbers with 15-day Newly Added badges',
  isPublicShared: true,
  trustTier: 'high',
  trustScore: 92,
  countries: ['US', 'UK', 'CA', 'FR', 'HK', 'MY', 'PH', 'ID'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(COUNTRY_PAGES[0].url, { timeoutMs: 7000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseMyTempSmsCatalog(res.text, 'US');
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length} US + multi-country numbers live` : 'No numbers found',
    };
  },

  async fetchCatalog({ country = '' } = {}) {
    const wantedCountry = String(country || '').trim().toUpperCase();
    const targetPages = wantedCountry
      ? COUNTRY_PAGES.filter((p) => p.country === wantedCountry)
      : COUNTRY_PAGES;

    if (wantedCountry && targetPages.length === 0) return [];

    // Always include recently-added-phone-number.html so NEW badges (< 15 days) stay accurate
    const requests = [
      { country: '', isRecent: true, url: RECENTLY_ADDED_URL },
      ...targetPages.map((p) => ({ country: p.country, isRecent: false, url: p.url })),
    ];

    const responses = await Promise.all(
      requests.map(async (req) => ({ req, res: await fetchHtml(req.url, { timeoutMs: 8500 }) }))
    );

    const anySucceeded = responses.some((r) => r.res.ok);
    if (!anySucceeded) {
      const firstErr = responses.find((r) => !r.res.ok)?.res;
      throw new SmsProviderError('mytempsms', firstErr?.error || 'Failed to load MyTempSMS catalog', {
        status: firstErr?.status || 502,
        rateLimited: firstErr?.status === 429,
        blocked: firstErr?.blocked,
        retryAfterMs: firstErr?.retryAfterMs ?? null,
      });
    }

    const byDigits = new Map();
    for (const { req, res } of responses) {
      if (!res.ok) continue;
      const parsed = parseMyTempSmsCatalog(res.text, req.country, { isRecentlyAddedPage: req.isRecent });
      for (const item of parsed) {
        if (wantedCountry && item.country !== wantedCountry) continue;
        const existing = byDigits.get(item.phoneDigits);
        if (!existing) {
          byDigits.set(item.phoneDigits, item);
        } else if (item.isNew && !existing.isNew) {
          existing.isNew = true;
          existing.addedText = item.addedText;
          existing.addedWindowDays = item.addedWindowDays;
          existing.inServiceSource = item.inServiceSource;
          existing.trustScore = Math.max(existing.trustScore || 90, item.trustScore || 94);
        }
      }
    }

    return Array.from(byDigits.values());
  },

  async fetchMessages(smsNumber) {
    if (!smsNumber?.sourceUrl) {
      throw new SmsProviderError('mytempsms', 'Missing MyTempSMS source URL for number', { status: 400 });
    }
    const safeUrl = resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL);
    if (!safeUrl) {
      throw new SmsProviderError('mytempsms', 'Disallowed MyTempSMS source URL', { status: 400 });
    }
    const res = await fetchHtml(safeUrl, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('mytempsms', res.error || 'Failed to load MyTempSMS inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseMyTempSmsMessages(res.text, smsNumber.phoneDigits);
  },
};
