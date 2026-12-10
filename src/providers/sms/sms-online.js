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

const BASE_URL = 'https://sms-online.co';
const CATALOG_URL = `${BASE_URL}/receive-free-sms`;

export function parseSmsOnlineCatalog(html) {
  const seen = new Set();
  const entries = [];
  const re = /href="((?:https:\/\/sms-online\.co)?\/receive-free-sms\/(\d+))"/gi;
  let match;

  while ((match = re.exec(String(html || ''))) !== null) {
    const rawHref = match[1];
    const digits = normalizePhoneDigits(match[2]);
    if (!digits || seen.has(digits)) continue;
    seen.add(digits);

    const url = resolveSameOriginUrl(rawHref, BASE_URL);
    if (!url) continue;
    entries.push({
      provider: 'smsonline',
      phoneDigits: digits,
      phoneNumber: `+${digits}`,
      displayNumber: formatPhoneDisplay(digits),
      country: detectCountryFromDigits(digits),
      sourceUrl: url,
      addedAt: null,
      addedText: null,
      isNew: false,
      inServiceSource: null,
      trustTier: 'standard',
      trustScore: 76,
    });
  }

  return entries;
}

export function parseSmsOnlineMessages(html, phoneDigits, now = Date.now()) {
  const chunks = String(html || '').split(/<div\b[^>]*class="(?:[^"]*\s)?list-item(?:\s[^"]*)?"[^>]*>/i);
  if (chunks.length <= 1) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i += 1) {
    const card = chunks[i];
    // Skip AdSense placeholder blocks
    if (/adsbygoogle/i.test(card) && !/list-item-title/i.test(card)) continue;

    const senderMatch = /<h3\b[^>]*class="[^"]*list-item-title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i.exec(card);
    const metaMatch = /<span\b[^>]*class="[^"]*list-item-meta[^"]*"[^>]*>(?:\s*<span[^>]*>)?([\s\S]*?)<\/span>/i.exec(card);
    const bodyMatch = /<div\b[^>]*class="[^"]*list-item-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(card);

    if (!senderMatch || !bodyMatch) continue;

    const sender = stripHtmlTags(senderMatch[1]) || 'Unknown';
    const ageText = stripHtmlTags(metaMatch?.[1] || '');
    const body = stripHtmlTags(bodyMatch[1]);
    if (!body) continue;

    const externalId = sha256(`smsonline|${phoneDigits}|${sender}|${body}`);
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

export const smsonlineProvider = {
  id: 'smsonline',
  label: 'SMS-Online.co',
  description: 'Multi-country free public SMS numbers (US, UK, RO, ES, DE)',
  isPublicShared: true,
  trustTier: 'standard',
  trustScore: 76,
  countries: ['US', 'UK', 'RO', 'ES', 'DE'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(CATALOG_URL, { timeoutMs: 7000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseSmsOnlineCatalog(res.text);
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length} multi-country number(s) live` : 'No numbers found',
    };
  },

  async fetchCatalog() {
    const res = await fetchHtml(CATALOG_URL, { timeoutMs: 8000 });
    if (!res.ok) {
      throw new SmsProviderError('smsonline', res.error || 'Failed to fetch SMS-Online.co catalog', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseSmsOnlineCatalog(res.text);
  },

  async fetchMessages(smsNumber) {
    const fallbackUrl = `${CATALOG_URL}/${smsNumber.phoneDigits}`;
    const url = smsNumber?.sourceUrl ? resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL) : fallbackUrl;
    if (!url) {
      throw new SmsProviderError('smsonline', 'Disallowed SMS-Online.co source URL', { status: 400 });
    }
    const res = await fetchHtml(url, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('smsonline', res.error || 'Failed to load SMS-Online.co inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseSmsOnlineMessages(res.text, smsNumber.phoneDigits);
  },
};
