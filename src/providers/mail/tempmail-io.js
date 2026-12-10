import crypto from 'node:crypto';
import { fetchJson } from '../../utils/http.js';
import { htmlToPlainText } from '../../utils/mime.js';
import { generateHumanPrefix, sanitizePrefix, sha256 } from '../../utils/random.js';
import { parseAddressHeader, ProviderError } from './helpers.js';

const BASE_URL = 'https://api.internal.temp-mail.io/api/v3';
const DOMAIN_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedDomains = [];
let domainsFetchedAt = 0;

function extractDomains(data) {
  const list = Array.isArray(data?.domains) ? data.domains : [];
  return list.filter((d) => d && typeof d.name === 'string' && d.name.includes('.')).map((d) => d.name);
}

async function getActiveDomains(force = false) {
  if (!force && cachedDomains.length > 0 && Date.now() - domainsFetchedAt < DOMAIN_CACHE_TTL_MS) {
    return cachedDomains;
  }
  const res = await fetchJson(`${BASE_URL}/domains`, { timeoutMs: 8000 });
  if (!res.ok) {
    throw new ProviderError('tempmail_io', res.error || 'Failed to fetch Temp-Mail.io domains', {
      status: res.status,
      retryAfterMs: res.retryAfterMs,
      rateLimited: res.status === 429,
    });
  }
  const names = extractDomains(res.data);
  if (names.length === 0) {
    throw new ProviderError('tempmail_io', 'No active Temp-Mail.io domains available');
  }
  cachedDomains = names;
  domainsFetchedAt = Date.now();
  return names;
}

export function normalizeTempMailIoMessage(raw, fallbackAddress = '') {
  const fromParsed = parseAddressHeader(raw.from || '');
  const toList = Array.isArray(raw.to) ? raw.to.join(', ') : String(raw.to || fallbackAddress);
  const html = raw.body_html ? String(raw.body_html) : '';
  const text = raw.body_text ? String(raw.body_text) : html ? htmlToPlainText(html) : '';
  const receivedAt = Date.parse(raw.created_at || '') || Date.now();
  const externalId = String(
    raw.id || sha256(`${raw.from || ''}|${raw.subject || ''}|${raw.created_at || ''}|${text.slice(0, 180)}`)
  );

  return {
    externalId,
    fromAddress: fromParsed.address,
    fromName: fromParsed.name,
    toAddress: toList,
    subject: String(raw.subject || ''),
    text,
    html,
    receivedAt,
    isWelcome: false,
    rawMeta: {
      hasAttachments: Array.isArray(raw.attachments) && raw.attachments.length > 0,
    },
  };
}

export const tempmailIoProvider = {
  id: 'tempmail_io',
  label: 'Temp-Mail.io',
  description: 'High-trust rotating .com domains with custom human-style handles',
  trustTier: 'high',
  trustScore: 92,
  supportsCustomPrefix: true,
  supportsDelete: true,
  defaultTtlMinutes: 120,

  getDomainCount() {
    return cachedDomains.length;
  },

  listDomains() {
    return [...cachedDomains];
  },

  async warmDomains() {
    try {
      const domains = await getActiveDomains(true);
      return domains.length;
    } catch {
      return cachedDomains.length;
    }
  },

  async checkHealth() {
    const start = Date.now();
    const res = await fetchJson(`${BASE_URL}/domains`, { timeoutMs: 6000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const domains = extractDomains(res.data);
    if (domains.length > 0) {
      cachedDomains = domains;
      domainsFetchedAt = Date.now();
    }
    return {
      ok: domains.length > 0,
      latencyMs,
      detail: domains.length > 0 ? `${domains.length} .com domains (${domains[0]})` : 'No active domains',
    };
  },

  async createInbox({ prefix, excludeDomain = null, domain: requestedDomain = null } = {}) {
    const domains = await getActiveDomains();
    const wanted = requestedDomain ? String(requestedDomain).trim().toLowerCase() : '';
    const exactMatch = wanted ? domains.find((d) => d.toLowerCase() === wanted) : null;
    const eligible = excludeDomain && domains.length > 1
      ? domains.filter((d) => d !== excludeDomain)
      : domains;
    const domain = exactMatch || eligible[crypto.randomInt(eligible.length)];
    const localPart = sanitizePrefix(prefix) || generateHumanPrefix({ allowDot: true });

    const res = await fetchJson(`${BASE_URL}/email/new`, {
      method: 'POST',
      body: { name: localPart, domain },
      timeoutMs: 8000,
    });

    if (!res.ok || !res.data?.email) {
      throw new ProviderError('tempmail_io', res.error || 'Failed to create Temp-Mail.io inbox', {
        status: res.status,
        retryAfterMs: res.retryAfterMs,
        rateLimited: res.status === 429,
      });
    }

    const chosenDomain = res.data.email.includes('@') ? res.data.email.split('@')[1] : domain;
    return {
      address: res.data.email,
      providerAccountId: null,
      credentials: {
        token: res.data.token || '',
      },
      meta: {
        domain: chosenDomain,
        trustTier: 'high',
        trustScore: 92,
      },
    };
  },

  async fetchMessages(inbox) {
    // Keep raw '@' in the path per Temp-Mail.io v3 routing behavior
    const res = await fetchJson(`${BASE_URL}/email/${inbox.address}/messages`, {
      timeoutMs: 8000,
    });

    if (res.status === 404 || (res.status === 400 && res.data?.code === 101)) {
      return { expired: true, messages: [] };
    }

    if (!res.ok) {
      throw new ProviderError('tempmail_io', res.error || 'Failed to fetch Temp-Mail.io messages', {
        status: res.status,
        retryAfterMs: res.retryAfterMs,
        rateLimited: res.status === 429,
      });
    }

    const list = Array.isArray(res.data) ? res.data : [];
    return {
      expired: false,
      messages: list.map((m) => normalizeTempMailIoMessage(m, inbox.address)),
    };
  },

  async deleteInbox(inbox) {
    const token = inbox.credentials?.token;
    if (!token || !inbox.address) return false;
    const res = await fetchJson(`${BASE_URL}/email/${inbox.address}`, {
      method: 'DELETE',
      body: { token },
      timeoutMs: 6000,
    });
    return res.ok;
  },
};
