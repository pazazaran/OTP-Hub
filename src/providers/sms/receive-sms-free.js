import { sha256 } from '../../utils/random.js';
import {
  detectCountryFromDigits,
  fetchHtml,
  formatPhoneDisplay,
  formatServiceAge,
  normalizePhoneDigits,
  parseRelativeAgeToTimestamp,
  parseUtcDateTimeToMs,
  resolveSameOriginUrl,
  SmsProviderError,
  stripHtmlTags,
} from './helpers.js';

const BASE_URL = 'https://receive-sms-free.cc';
const COUNTRY_PAGES = [
  { country: 'US', url: `${BASE_URL}/Free-USA-Phone-Number/` },
  { country: 'US', url: `${BASE_URL}/Free-USA-Phone-Number/2.html` },
  { country: 'US', url: `${BASE_URL}/Free-USA-Phone-Number/3.html` },
  { country: 'CA', url: `${BASE_URL}/Free-Canada-Phone-Number/` },
  { country: 'NL', url: `${BASE_URL}/Free-Netherlands-Phone-Number/` },
  { country: 'FI', url: `${BASE_URL}/Free-Finland-Phone-Number/` },
  { country: 'BE', url: `${BASE_URL}/Free-Belgium-Phone-Number/` },
  { country: 'UK', url: `${BASE_URL}/Free-UK-Phone-Number/` },
];

function countryFromPath(href, fallbackCountry, digits) {
  const lower = String(href || '').toLowerCase();
  if (lower.includes('canada')) return 'CA';
  if (lower.includes('usa')) return 'US';
  if (lower.includes('netherlands')) return 'NL';
  if (lower.includes('finland')) return 'FI';
  if (lower.includes('belgium')) return 'BE';
  if (lower.includes('uk-phone')) return 'UK';
  if (fallbackCountry) return fallbackCountry;
  return detectCountryFromDigits(digits);
}

export function parseReceiveSmsFreeCatalog(html, fallbackCountry = '', now = Date.now()) {
  const seen = new Set();
  const entries = [];
  const rawHtml = String(html || '');
  const re = /href="((?:https:\/\/receive-sms-free\.cc)?\/Free-[A-Za-z-]+-Phone-Number\/(\d+)\/?)"/gi;
  let match;

  while ((match = re.exec(rawHtml)) !== null) {
    const rawHref = match[1];
    const digits = normalizePhoneDigits(match[2]);
    if (!digits || seen.has(digits)) continue;
    seen.add(digits);

    const endAnchorIdx = rawHtml.indexOf('</a>', match.index);
    const anchorChunk =
      endAnchorIdx >= 0 ? rawHtml.slice(match.index, endAnchorIdx) : rawHtml.slice(match.index, match.index + 400);
    const timeMatch =
      /<time\b[^>]*class="[^"]*\bnr-t\b[^"]*"(?:[^>]*datetime="([^"]*)")?[^>]*>([\s\S]*?)<\/time>/i.exec(
        anchorChunk
      );
    let lastActiveAt = parseUtcDateTimeToMs(timeMatch?.[1] || '');
    const rawTimeText = stripHtmlTags(timeMatch?.[2] || '');
    if (!lastActiveAt && rawTimeText) {
      lastActiveAt = parseRelativeAgeToTimestamp(rawTimeText, now);
    }
    const lastActiveText = lastActiveAt ? formatServiceAge(lastActiveAt, now) : rawTimeText || null;

    const url = resolveSameOriginUrl(rawHref, BASE_URL);
    if (!url) continue;
    const country = countryFromPath(rawHref, fallbackCountry, digits);

    entries.push({
      provider: 'receivesmsfree',
      phoneDigits: digits,
      phoneNumber: `+${digits}`,
      displayNumber: formatPhoneDisplay(digits),
      country,
      sourceUrl: url,
      addedAt: null,
      addedText: null,
      isNew: false,
      lastActiveAt,
      lastActiveText,
      inServiceSource: lastActiveAt || lastActiveText ? 'activity' : null,
      trustTier: 'high',
      trustScore: 88,
    });
  }

  return entries;
}

export function parseReceiveSmsFreeMessages(html, phoneDigits, now = Date.now()) {
  const chunks = String(html || '').split(/<div\b[^>]*class="(?:[^"]*\s)?sms-item(?:\s[^"]*)?"[^>]*>/i);
  if (chunks.length <= 1) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i += 1) {
    const card = chunks[i];
    const senderMatch = /<span\b[^>]*class="[^"]*sender-badge[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(card);
    const timeMatch = /<span\b[^>]*class="[^"]*time-text[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(card);
    const bodyMatch = /<p\b[^>]*class="[^"]*sms-content[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(card);

    if (!bodyMatch) continue;

    const sender = stripHtmlTags(senderMatch?.[1] || '') || 'Unknown';
    const ageText = stripHtmlTags(timeMatch?.[1] || '');
    const body = stripHtmlTags(bodyMatch[1]);
    if (!body) continue;

    const externalId = sha256(`receivesmsfree|${phoneDigits}|${sender}|${body}`);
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

export const receivesmsfreeProvider = {
  id: 'receivesmsfree',
  label: 'Receive-SMS-Free',
  description: '120+ free rotating US, CA, NL, FI & BE numbers with real-time OTP delivery',
  isPublicShared: true,
  trustTier: 'high',
  trustScore: 88,
  countries: ['US', 'CA', 'NL', 'FI', 'BE', 'UK'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(COUNTRY_PAGES[0].url, { timeoutMs: 7000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseReceiveSmsFreeCatalog(res.text, 'US');
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length}+ numbers/page across 5+ countries` : 'No numbers found',
    };
  },

  async fetchCatalog({ country = '' } = {}) {
    const wanted = String(country || '').trim().toUpperCase();
    const targets = wanted
      ? COUNTRY_PAGES.filter((p) => p.country === wanted)
      : COUNTRY_PAGES;

    const pagesToFetch = targets.length > 0 ? targets : COUNTRY_PAGES;
    const results = await Promise.all(
      pagesToFetch.map(async (page) => {
        const res = await fetchHtml(page.url, { timeoutMs: 8000 });
        if (!res.ok) return { ok: false, res, items: [] };
        return { ok: true, res, items: parseReceiveSmsFreeCatalog(res.text, page.country) };
      })
    );

    const failures = results.filter((r) => !r.ok).map((r) => r.res);
    const succeededCount = results.length - failures.length;

    const merged = [];
    const seen = new Set();
    for (const { items } of results) {
      for (const item of items) {
        if (seen.has(item.phoneDigits)) continue;
        seen.add(item.phoneDigits);
        merged.push(item);
      }
    }

    if (succeededCount === 0 || (merged.length === 0 && failures.length > 0)) {
      const rep =
        failures.find((f) => f.status === 429) ||
        failures.find((f) => f.blocked) ||
        failures.find((f) => f.status === 403) ||
        failures.find((f) => f.status >= 500) ||
        failures[0];
      throw new SmsProviderError(
        'receivesmsfree',
        rep?.error || 'Failed to fetch Receive-SMS-Free catalog',
        {
          status: rep?.status ?? 0,
          rateLimited: failures.some((f) => f.status === 429),
          blocked: failures.some((f) => f.blocked),
          retryAfterMs: rep?.retryAfterMs ?? null,
        }
      );
    }

    return merged;
  },

  async fetchMessages(smsNumber) {
    const fallbackUrl = `${BASE_URL}/Free-USA-Phone-Number/${smsNumber.phoneDigits}/`;
    const url = smsNumber?.sourceUrl ? resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL) : fallbackUrl;
    if (!url) {
      throw new SmsProviderError('receivesmsfree', 'Disallowed Receive-SMS-Free source URL', { status: 400 });
    }
    const res = await fetchHtml(url, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('receivesmsfree', res.error || 'Failed to load Receive-SMS-Free inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseReceiveSmsFreeMessages(res.text, smsNumber.phoneDigits);
  },
};
