import { sha256 } from '../../utils/random.js';
import {
  detectCountryFromDigits,
  fetchHtml,
  formatPhoneDisplay,
  normalizePhoneDigits,
  resolveSameOriginUrl,
  SmsProviderError,
  stripHtmlTags,
} from './helpers.js';

const BASE_URL = 'https://anonymsms.com';

export function parseAnonymSmsCatalog(html) {
  const seen = new Set();
  const entries = [];
  const re = /href="((?:https:\/\/anonymsms\.com)?\/number\/(\d+))"/gi;
  let match;

  while ((match = re.exec(String(html || ''))) !== null) {
    const rawHref = match[1];
    const digits = normalizePhoneDigits(match[2]);
    if (!digits || seen.has(digits)) continue;
    seen.add(digits);

    const url = resolveSameOriginUrl(rawHref, BASE_URL);
    if (!url) continue;
    entries.push({
      provider: 'anonymsms',
      phoneDigits: digits,
      phoneNumber: `+${digits}`,
      displayNumber: formatPhoneDisplay(digits),
      country: detectCountryFromDigits(digits),
      sourceUrl: url,
      addedAt: null,
      addedText: null,
      isNew: false,
      inServiceSource: null,
      trustTier: 'high',
      trustScore: 89,
    });
  }

  return entries;
}

export function parseAnonymSmsMessages(html, phoneDigits) {
  const chunks = String(html || '').split(/<div\b[^>]*class="[^"]*ring-gradient[^"]*rounded-2xl[^"]*"[^>]*>/i);
  if (chunks.length <= 1) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i += 1) {
    const card = chunks[i];
    const timeMatch = /<time\b[^>]*dateTime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/i.exec(card);
    if (!timeMatch) continue; // Skips the public warning banner card which has no <time>

    const isoDate = timeMatch[1];
    const ageText = stripHtmlTags(timeMatch[2]);

    const headerChunk = card.slice(0, timeMatch.index);
    const sender = stripHtmlTags(headerChunk) || 'Unknown';

    const bodyMatch = /<p\b[^>]*class="[^"]*mt-2[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(card.slice(timeMatch.index));
    const body = stripHtmlTags(bodyMatch?.[1] || '');
    if (!body) continue;

    const externalId = sha256(`anonymsms|${phoneDigits}|${sender}|${isoDate}|${body}`);
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const parsedTs = Date.parse(isoDate);
    messages.push({
      externalId,
      sender,
      body,
      ageText,
      receivedAt: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
    });
  }

  return messages;
}

export const anonymsmsProvider = {
  id: 'anonymsms',
  label: 'AnonymSMS',
  description: 'Free rotating UK & Nordic virtual numbers with ISO timestamps',
  isPublicShared: true,
  trustTier: 'high',
  trustScore: 89,
  countries: ['UK', 'FI'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(`${BASE_URL}/`, { timeoutMs: 7000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseAnonymSmsCatalog(res.text);
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length} rotating number(s) live` : 'No numbers found',
    };
  },

  async fetchCatalog() {
    const res = await fetchHtml(`${BASE_URL}/`, { timeoutMs: 8000 });
    if (!res.ok) {
      throw new SmsProviderError('anonymsms', res.error || 'Failed to fetch AnonymSMS catalog', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseAnonymSmsCatalog(res.text);
  },

  async fetchMessages(smsNumber) {
    const fallbackUrl = `${BASE_URL}/number/${smsNumber.phoneDigits}`;
    const url = smsNumber?.sourceUrl ? resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL) : fallbackUrl;
    if (!url) {
      throw new SmsProviderError('anonymsms', 'Disallowed AnonymSMS source URL', { status: 400 });
    }
    const res = await fetchHtml(url, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('anonymsms', res.error || 'Failed to load AnonymSMS inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseAnonymSmsMessages(res.text, smsNumber.phoneDigits);
  },
};
