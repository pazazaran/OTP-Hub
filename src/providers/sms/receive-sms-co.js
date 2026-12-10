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

const BASE_URL = 'https://receivesms.co';
const NEW_WINDOW_MS = 7 * 86_400_000;

const COUNTRY_PAGES = [
  { country: 'US', url: `${BASE_URL}/us-phone-numbers/us/` },
  { country: 'CA', url: `${BASE_URL}/canadian-phone-numbers/ca/` },
  { country: 'UK', url: `${BASE_URL}/british-phone-numbers/gb/` },
  { country: 'DE', url: `${BASE_URL}/german-phone-numbers/de/` },
  { country: 'FR', url: `${BASE_URL}/french-phone-numbers/fr/` },
  { country: 'NL', url: `${BASE_URL}/dutch-phone-numbers/nl/` },
  { country: 'FI', url: `${BASE_URL}/finnish-phone-numbers/fi/` },
  { country: 'SE', url: `${BASE_URL}/swedish-phone-numbers/se/` },
  { country: 'AU', url: `${BASE_URL}/australian-phone-numbers/au/` },
  { country: 'ES', url: `${BASE_URL}/spanish-phone-numbers/es/` },
];

function countryFromHref(href, fallbackCountry, digits) {
  const lower = String(href || '').toLowerCase();
  if (lower.includes('/us-phone-number')) return 'US';
  if (lower.includes('/canadian-phone-number') || lower.includes('/ca-phone-number')) return 'CA';
  if (lower.includes('/british-phone-number') || lower.includes('/gb-phone-number') || lower.includes('/uk-phone-number')) return 'UK';
  if (lower.includes('/german-phone-number') || lower.includes('/de-phone-number')) return 'DE';
  if (lower.includes('/french-phone-number') || lower.includes('/fr-phone-number')) return 'FR';
  if (lower.includes('/dutch-phone-number') || lower.includes('/nl-phone-number')) return 'NL';
  if (lower.includes('/finnish-phone-number') || lower.includes('/fi-phone-number')) return 'FI';
  if (lower.includes('/swedish-phone-number') || lower.includes('/se-phone-number')) return 'SE';
  if (lower.includes('/australian-phone-number') || lower.includes('/au-phone-number')) return 'AU';
  if (lower.includes('/spanish-phone-number') || lower.includes('/es-phone-number')) return 'ES';
  if (fallbackCountry) return fallbackCountry;
  return detectCountryFromDigits(digits);
}

export function parseReceiveSmsCoCatalog(html, fallbackCountry = '', now = Date.now()) {
  const seen = new Set();
  const entries = [];
  const re = /<a\b[^>]*class="[^"]*\bcard-link\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = re.exec(String(html || ''))) !== null) {
    const rawHref = match[1];
    const body = match[2];
    const numMatch = /<strong\b[^>]*>([\s\S]*?)<\/strong>/i.exec(body);
    if (!numMatch) continue;

    const digits = normalizePhoneDigits(stripHtmlTags(numMatch[1]));
    if (!digits || digits.length < 7 || seen.has(digits)) continue;
    seen.add(digits);

    const addedMatch =
      /<div\b[^>]*class="[^"]*\badded-at\b[^"]*"(?:[^>]*title="([^"]*)")?[^>]*>([\s\S]*?)<\/div>/i.exec(
        body
      );
    const addedTitle = stripHtmlTags(addedMatch?.[1] || '');
    const addedInnerText = stripHtmlTags(addedMatch?.[2] || '');
    let addedAt = parseUtcDateTimeToMs(addedTitle);
    if (!addedAt && addedInnerText) {
      addedAt = parseRelativeAgeToTimestamp(addedInnerText, now);
    }

    const addedText = addedAt ? formatServiceAge(addedAt, now) : addedInnerText || null;
    const isNew = Boolean(addedAt && now - addedAt <= NEW_WINDOW_MS);
    const url = resolveSameOriginUrl(rawHref, BASE_URL);
    if (!url) continue;

    entries.push({
      provider: 'receivesmsco',
      phoneDigits: digits,
      phoneNumber: `+${digits}`,
      displayNumber: formatPhoneDisplay(digits),
      country: countryFromHref(rawHref, fallbackCountry, digits),
      sourceUrl: url,
      addedAt,
      addedText,
      isNew,
      inServiceSource: addedAt || addedText ? 'added' : null,
      trustTier: 'high',
      trustScore: 95,
    });
  }

  return entries;
}

export function parseReceiveSmsCoMessages(html, phoneDigits, now = Date.now()) {
  const chunks = String(html || '').split(/<article\b[^>]*class="[^"]*\bentry-card\b[^"]*"[^>]*>/i);
  if (chunks.length <= 1) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i += 1) {
    const endIdx = chunks[i].indexOf('</article>');
    const card = endIdx >= 0 ? chunks[i].slice(0, endIdx) : chunks[i];

    const fromLinkMatch = /<a\b[^>]*class="[^"]*\bfrom-link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(card);
    const leftMatch = /<div\b[^>]*class="[^"]*\bentry-left\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(card);
    const ageMatch =
      /<div\b[^>]*class="[^"]*\bentry-right\b[^"]*"[^>]*>[\s\S]*?<span\b[^>]*class="[^"]*\bmuted\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(
        card
      );
    const bodyMatch = /<div\b[^>]*class="[^"]*\bsms\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(card);

    if (!bodyMatch) continue;

    const rawSender = fromLinkMatch?.[1]
      ? stripHtmlTags(fromLinkMatch[1])
      : stripHtmlTags(leftMatch?.[1] || '').replace(/^From\s+/i, '').trim();
    const sender = rawSender || 'Unknown';
    const ageText = stripHtmlTags(ageMatch?.[1] || '');
    const body = stripHtmlTags(bodyMatch[1]);
    if (!body) continue;

    const externalId = sha256(`receivesmsco|${phoneDigits}|${sender}|${body}`);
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

export const receivesmscoProvider = {
  id: 'receivesmsco',
  label: 'ReceiveSMS.co',
  description: 'High-trust US, CA, UK, DE, FR, NL, FI, SE, AU & ES numbers with exact added timestamps',
  isPublicShared: true,
  trustTier: 'high',
  trustScore: 95,
  countries: ['US', 'CA', 'UK', 'DE', 'FR', 'NL', 'FI', 'SE', 'AU', 'ES'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(COUNTRY_PAGES[0].url, { timeoutMs: 7000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseReceiveSmsCoCatalog(res.text, 'US');
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length} US + 9 country pools live` : 'No numbers found',
    };
  },

  async fetchCatalog({ country = '' } = {}) {
    const wantedCountry = String(country || '').trim().toUpperCase();
    const pages = wantedCountry
      ? COUNTRY_PAGES.filter((p) => p.country === wantedCountry)
      : COUNTRY_PAGES;

    if (pages.length === 0) return [];

    const responses = await Promise.all(
      pages.map(async (page) => ({ page, res: await fetchHtml(page.url, { timeoutMs: 8500 }) }))
    );

    const anySucceeded = responses.some((r) => r.res.ok);
    if (!anySucceeded) {
      const firstErr = responses.find((r) => !r.res.ok)?.res;
      throw new SmsProviderError('receivesmsco', firstErr?.error || 'Failed to load ReceiveSMS.co catalog', {
        status: firstErr?.status || 502,
        rateLimited: firstErr?.status === 429,
        blocked: firstErr?.blocked,
        retryAfterMs: firstErr?.retryAfterMs ?? null,
      });
    }

    const seen = new Set();
    const entries = [];
    for (const { page, res } of responses) {
      if (!res.ok) continue;
      for (const item of parseReceiveSmsCoCatalog(res.text, page.country)) {
        if (seen.has(item.phoneDigits)) continue;
        seen.add(item.phoneDigits);
        entries.push(item);
      }
    }
    return entries;
  },

  async fetchMessages(smsNumber) {
    if (!smsNumber?.sourceUrl) {
      throw new SmsProviderError('receivesmsco', 'Missing ReceiveSMS.co source URL for number', { status: 400 });
    }
    const safeUrl = resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL);
    if (!safeUrl) {
      throw new SmsProviderError('receivesmsco', 'Disallowed ReceiveSMS.co source URL', { status: 400 });
    }
    const res = await fetchHtml(safeUrl, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('receivesmsco', res.error || 'Failed to load ReceiveSMS.co inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseReceiveSmsCoMessages(res.text, smsNumber.phoneDigits);
  },
};
