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

const BASE_URL = 'https://receive-sms.cc';
const COUNTRY_PAGES = [
  { country: 'US', url: `${BASE_URL}/US-Phone-Number/` },
  { country: 'UK', url: `${BASE_URL}/UK-Phone-Number/` },
  { country: 'CA', url: `${BASE_URL}/Canada-Phone-Number/` },
  { country: 'NL', url: `${BASE_URL}/Netherlands-Phone-Number/` },
  { country: 'FI', url: `${BASE_URL}/Finland-Phone-Number/` },
  { country: 'BE', url: `${BASE_URL}/Belgium-Phone-Number/` },
];

function countryFromPath(href, fallbackCountry, digits) {
  const lower = String(href || '').toLowerCase();
  if (lower.includes('canada')) return 'CA';
  if (lower.includes('/us-phone')) return 'US';
  if (lower.includes('/uk-phone')) return 'UK';
  if (lower.includes('netherlands')) return 'NL';
  if (lower.includes('finland')) return 'FI';
  if (lower.includes('belgium')) return 'BE';
  if (fallbackCountry) return fallbackCountry;
  return detectCountryFromDigits(digits);
}

export function parseReceiveSmsCcCatalog(html, fallbackCountry = '') {
  const seen = new Set();
  const entries = [];
  const re = /href="((?:https:\/\/receive-sms\.cc)?\/(?:US|UK|Canada|Netherlands|Finland|Belgium)-Phone-Number\/(\d+)\/?)"/gi;
  let match;

  while ((match = re.exec(String(html || ''))) !== null) {
    const rawHref = match[1];
    const digits = normalizePhoneDigits(match[2]);
    if (!digits || seen.has(digits)) continue;
    seen.add(digits);

    const url = resolveSameOriginUrl(rawHref, BASE_URL);
    if (!url) continue;
    const country = countryFromPath(rawHref, fallbackCountry, digits);

    entries.push({
      provider: 'receivesmscc',
      phoneDigits: digits,
      phoneNumber: `+${digits}`,
      displayNumber: formatPhoneDisplay(digits),
      country,
      sourceUrl: url,
      addedAt: null,
      addedText: null,
      isNew: false,
      inServiceSource: null,
      trustTier: 'standard',
      trustScore: 82,
    });
  }

  return entries;
}

export function parseReceiveSmsCcMessages(html, phoneDigits, now = Date.now()) {
  const chunks = String(html || '').split(/<div\b[^>]*class="(?:[^"]*\s)?item(?:\s[^"]*)?"[^>]*>/i);
  if (chunks.length <= 1) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i += 1) {
    const card = chunks[i];
    const senderMatch = /<div\b[^>]*class="(?:[^"]*\s)?form(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/i.exec(card);
    const timeMatch = /<span\b[^>]*class="(?:[^"]*\s)?time(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/span>/i.exec(card);
    const bodyMatch = /<div\b[^>]*class="(?:[^"]*\s)?con(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/i.exec(card);

    if (!bodyMatch) continue;

    const rawSender = stripHtmlTags(senderMatch?.[1] || '');
    const sender = rawSender.replace(/^From\s+/i, '').trim() || 'Unknown';
    const ageText = stripHtmlTags(timeMatch?.[1] || '');
    const body = stripHtmlTags(bodyMatch[1]);
    if (!body) continue;

    const externalId = sha256(`receivesmscc|${phoneDigits}|${sender}|${body}`);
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

export const receivesmsccProvider = {
  id: 'receivesmscc',
  label: 'Receive-SMS.cc',
  description: '70+ free US, UK, CA, NL, FI & BE numbers with live SMS feeds',
  isPublicShared: true,
  trustTier: 'standard',
  trustScore: 82,
  countries: ['US', 'UK', 'CA', 'NL', 'FI', 'BE'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(COUNTRY_PAGES[1].url, { timeoutMs: 7000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseReceiveSmsCcCatalog(res.text, 'UK');
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length} UK + multi-country numbers live` : 'No numbers found',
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
        return { ok: true, res, items: parseReceiveSmsCcCatalog(res.text, page.country) };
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
        'receivesmscc',
        rep?.error || 'Failed to fetch Receive-SMS.cc catalog',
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
    const fallbackUrl = `${BASE_URL}/US-Phone-Number/${smsNumber.phoneDigits}`;
    const url = smsNumber?.sourceUrl ? resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL) : fallbackUrl;
    if (!url) {
      throw new SmsProviderError('receivesmscc', 'Disallowed Receive-SMS.cc source URL', { status: 400 });
    }
    const res = await fetchHtml(url, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('receivesmscc', res.error || 'Failed to load Receive-SMS.cc inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseReceiveSmsCcMessages(res.text, smsNumber.phoneDigits);
  },
};
