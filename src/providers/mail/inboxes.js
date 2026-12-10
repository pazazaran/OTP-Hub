import crypto from 'node:crypto';
import { fetchJson } from '../../utils/http.js';
import { htmlToPlainText } from '../../utils/mime.js';
import { generateHumanPrefix, sanitizePrefix, sha256 } from '../../utils/random.js';
import { parseAddressHeader, ProviderError } from './helpers.js';

const BASE_URL = 'https://inboxes.com/api/v2';
const DOMAIN_CACHE_TTL_MS = 10 * 60 * 1000;

const LOWER_TRUST_KEYWORDS = ['temp', 'nada', 'robot', 'airmail', 'trash', 'fake', 'spam', 'burn'];

let cachedDomains = [];
let domainsFetchedAt = 0;

export function rankInboxesDomains(rawDomains) {
  const clean = (Array.isArray(rawDomains) ? rawDomains : [])
    .map((d) => (typeof d === 'string' ? d : d?.qdn || ''))
    .filter((d) => d && d.includes('.'));

  const preferred = [];
  const secondary = [];
  for (const d of clean) {
    const lower = d.toLowerCase();
    if (LOWER_TRUST_KEYWORDS.some((kw) => lower.includes(kw))) {
      secondary.push(d);
    } else {
      preferred.push(d);
    }
  }
  return [...preferred, ...secondary];
}

async function getActiveDomains(force = false) {
  if (!force && cachedDomains.length > 0 && Date.now() - domainsFetchedAt < DOMAIN_CACHE_TTL_MS) {
    return cachedDomains;
  }
  const res = await fetchJson(`${BASE_URL}/domain`, { timeoutMs: 8000 });
  if (!res.ok) {
    throw new ProviderError('inboxes', res.error || 'Failed to fetch Inboxes.com domains', {
      status: res.status,
      retryAfterMs: res.retryAfterMs,
      rateLimited: res.status === 429,
    });
  }
  const ranked = rankInboxesDomains(res.data?.domains || []);
  if (ranked.length === 0) {
    throw new ProviderError('inboxes', 'No active Inboxes.com domains available');
  }
  cachedDomains = ranked;
  domainsFetchedAt = Date.now();
  return ranked;
}

export function normalizeInboxesMessage(raw, fallbackAddress = '') {
  const fromParsed = parseAddressHeader(raw.f || raw.from || '');
  const html = raw.html ? String(raw.html) : '';
  const text = raw.text ? String(raw.text) : html ? htmlToPlainText(html) : '';
  const parsedDate = Date.parse(raw.rr || raw.date || '');
  const receivedAt = Number.isFinite(parsedDate) ? parsedDate : Date.now();
  const externalId = String(
    raw.uid || sha256(`${raw.f || ''}|${raw.s || ''}|${raw.rr || ''}|${text.slice(0, 180)}`)
  );

  return {
    externalId,
    fromAddress: fromParsed.address,
    fromName: fromParsed.name,
    toAddress: raw.r || fallbackAddress,
    subject: String(raw.s || raw.subject || ''),
    text,
    html,
    receivedAt,
    isWelcome: false,
    rawMeta: {
      uid: raw.uid ?? null,
    },
  };
}

export const inboxesProvider = {
  id: 'inboxes',
  label: 'Inboxes.com',
  description: 'Instant 18-domain .com mailbox pool with zero-signup rate limits',
  trustTier: 'high',
  trustScore: 86,
  supportsCustomPrefix: true,
  supportsDelete: false,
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
    const res = await fetchJson(`${BASE_URL}/domain`, { timeoutMs: 6000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, detail: res.error || `HTTP ${res.status}` };
    }
    const domains = rankInboxesDomains(res.data?.domains || []);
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
    const ranked = await getActiveDomains();
    const wanted = requestedDomain ? String(requestedDomain).trim().toLowerCase() : '';
    const exactMatch = wanted ? ranked.find((d) => d.toLowerCase() === wanted) : null;
    // Pick from top clean domains first
    const topPool = ranked.slice(0, Math.min(12, ranked.length));
    const eligible = excludeDomain && topPool.length > 1
      ? topPool.filter((d) => d !== excludeDomain)
      : topPool;
    const domain = exactMatch || eligible[crypto.randomInt(eligible.length)];
    const localPart = sanitizePrefix(prefix) || generateHumanPrefix({ allowDot: true });
    const address = `${localPart}@${domain}`;

    return {
      address,
      providerAccountId: null,
      credentials: {},
      meta: {
        domain,
        trustTier: 'high',
        trustScore: 86,
      },
    };
  },

  async fetchMessages(inbox, knownExternalIds = new Set()) {
    const listRes = await fetchJson(`${BASE_URL}/inbox/${encodeURIComponent(inbox.address)}`, {
      timeoutMs: 8000,
    });
    if (!listRes.ok) {
      throw new ProviderError('inboxes', listRes.error || 'Failed to check Inboxes.com mailbox', {
        status: listRes.status,
        retryAfterMs: listRes.retryAfterMs,
        rateLimited: listRes.status === 429,
      });
    }

    const summaries = Array.isArray(listRes.data?.msgs) ? listRes.data.msgs : [];
    const messages = [];

    for (const summary of summaries) {
      const uid = String(summary.uid || '');
      if (!uid || knownExternalIds.has(uid)) continue;

      const msgRes = await fetchJson(`${BASE_URL}/message/${encodeURIComponent(uid)}`, {
        timeoutMs: 8000,
      });
      const full = msgRes.ok && msgRes.data ? msgRes.data : summary;
      messages.push(normalizeInboxesMessage({ ...summary, ...full, uid }, inbox.address));
    }

    return { expired: false, messages };
  },
};
