import { sha256 } from '../../utils/random.js';
import {
  fetchHtml,
  formatPhoneDisplay,
  normalizePhoneDigits,
  parseRelativeAgeToTimestamp,
  resolveSameOriginUrl,
  SmsProviderError,
  stripHtmlTags,
} from './helpers.js';

const BASE_URL = 'https://freephonenum.com';
const CATALOG_URL = `${BASE_URL}/receive-sms`;

const PATH_COUNTRY_MAP = {
  us: { country: 'US', dial: '1' },
  ca: { country: 'CA', dial: '1' },
  pr: { country: 'US', dial: '1' },
  gb: { country: 'UK', dial: '44' },
  uk: { country: 'UK', dial: '44' },
  be: { country: 'BE', dial: '32' },
  pl: { country: 'PL', dial: '48' },
  es: { country: 'ES', dial: '34' },
  se: { country: 'SE', dial: '46' },
  ro: { country: 'RO', dial: '40' },
  fr: { country: 'FR', dial: '33' },
  de: { country: 'DE', dial: '49' },
  nl: { country: 'NL', dial: '31' },
  fi: { country: 'FI', dial: '358' },
  bg: { country: 'BG', dial: '359' },
  ee: { country: 'EE', dial: '372' },
  lv: { country: 'LV', dial: '371' },
  nz: { country: 'NZ', dial: '64' },
  za: { country: 'ZA', dial: '27' },
};

function buildFullE164Digits(rawDigits, meta) {
  const clean = normalizePhoneDigits(rawDigits);
  if (!clean) return '';
  if (!meta?.dial) return clean;
  if (meta.dial === '1') {
    if (clean.length === 10) return `1${clean}`;
    return clean;
  }
  if (!clean.startsWith(meta.dial) && clean.length <= 10) {
    return `${meta.dial}${clean}`;
  }
  return clean;
}

export function parseFreePhoneNumCatalog(html, { country = '', maxPerCountry = 30 } = {}) {
  const wantedCountry = String(country || '').trim().toUpperCase();
  const seen = new Set();
  const perCountryCount = new Map();
  const entries = [];

  const re = /<a\b[^>]*href="(\/([a-z]{2})\/receive-sms\/(\d+))"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = re.exec(String(html || ''))) !== null) {
    const relHref = match[1];
    const pathCode = match[2].toLowerCase();
    const rawNum = match[3];
    const cardInner = match[4];

    if (/register to view/i.test(cardInner)) continue;

    const meta = PATH_COUNTRY_MAP[pathCode];
    const mappedCountry = meta?.country || pathCode.toUpperCase();
    if (wantedCountry && mappedCountry !== wantedCountry) continue;

    const fullDigits = buildFullE164Digits(rawNum, meta);
    if (!fullDigits || fullDigits.length < 8 || seen.has(fullDigits)) continue;

    const curCount = perCountryCount.get(mappedCountry) || 0;
    if (maxPerCountry > 0 && curCount >= maxPerCountry) continue;

    seen.add(fullDigits);
    perCountryCount.set(mappedCountry, curCount + 1);

    const sourceUrl = resolveSameOriginUrl(relHref, BASE_URL);
    if (!sourceUrl) continue;

    entries.push({
      provider: 'freephonenum',
      phoneDigits: fullDigits,
      phoneNumber: `+${fullDigits}`,
      displayNumber: formatPhoneDisplay(fullDigits),
      country: mappedCountry,
      sourceUrl,
      addedAt: null,
      addedText: null,
      isNew: false,
      inServiceSource: null,
      trustTier: 'standard',
      trustScore: 80,
    });
  }

  return entries;
}

export function parseFreePhoneNumMessages(html, phoneDigits, now = Date.now()) {
  const parts = String(html || '').split(/(<div\b[^>]*class="[^"]*\bmsg\b[^"]*"[^>]*>)/i);
  if (parts.length <= 2) return [];

  const messages = [];
  const seen = new Set();

  for (let i = 1; i < parts.length; i += 2) {
    const openTag = parts[i];
    const card = parts[i + 1] || '';
    const bodyMatch = /<div\b[^>]*class="[^"]*\bjs-msgtext\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(card);
    if (!bodyMatch) continue;

    const senderLinkMatch = /\/receive-sms-from\/[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(card);
    const serviceMatch = /data-service="([^"]+)"/i.exec(openTag);
    const ageMatch = /\b(\d+\s*(?:sec|min|hour|hr|day|week)s?\s*ago)\b/i.exec(card);

    const rawSender = stripHtmlTags(senderLinkMatch?.[1] || '');
    const serviceLabel = serviceMatch?.[1] && serviceMatch[1] !== 'Other' ? serviceMatch[1] : '';
    const sender = serviceLabel || rawSender || 'Unknown';
    const ageText = ageMatch?.[1] || '';
    const body = stripHtmlTags(bodyMatch[1]);
    if (!body) continue;

    const externalId = sha256(`freephonenum|${phoneDigits}|${sender}|${body}`);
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

export const freephonenumProvider = {
  id: 'freephonenum',
  label: 'FreePhoneNum',
  description: 'High-volume US, CA, UK, BE, PL & EU open virtual number pool (no registration)',
  isPublicShared: true,
  trustTier: 'standard',
  trustScore: 80,
  countries: ['US', 'CA', 'UK', 'BE', 'PL', 'ES', 'SE', 'RO', 'BG', 'NZ', 'ZA'],

  async checkHealth() {
    const start = Date.now();
    const res = await fetchHtml(CATALOG_URL, { timeoutMs: 7500 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const items = parseFreePhoneNumCatalog(res.text, { maxPerCountry: 25 });
    return {
      ok: items.length > 0,
      latencyMs,
      detail: items.length > 0 ? `${items.length}+ open multi-country numbers live` : 'No numbers found',
    };
  },

  async fetchCatalog({ country = '' } = {}) {
    const res = await fetchHtml(CATALOG_URL, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('freephonenum', res.error || 'Failed to load FreePhoneNum catalog', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseFreePhoneNumCatalog(res.text, { country, maxPerCountry: 30 });
  },

  async fetchMessages(smsNumber) {
    if (!smsNumber?.sourceUrl) {
      throw new SmsProviderError('freephonenum', 'Missing FreePhoneNum source URL for number', { status: 400 });
    }
    const safeUrl = resolveSameOriginUrl(smsNumber.sourceUrl, BASE_URL);
    if (!safeUrl) {
      throw new SmsProviderError('freephonenum', 'Disallowed FreePhoneNum source URL', { status: 400 });
    }
    const res = await fetchHtml(safeUrl, { timeoutMs: 9000 });
    if (!res.ok) {
      throw new SmsProviderError('freephonenum', res.error || 'Failed to load FreePhoneNum inbox', {
        status: res.status,
        rateLimited: res.status === 429,
        blocked: res.blocked,
        retryAfterMs: res.retryAfterMs ?? null,
      });
    }
    return parseFreePhoneNumMessages(res.text, smsNumber.phoneDigits);
  },
};
