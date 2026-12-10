import crypto from 'node:crypto';
import { fetchJson } from '../../utils/http.js';
import { htmlToPlainText } from '../../utils/mime.js';
import { generatePassword, generatePrefix, sanitizePrefix } from '../../utils/random.js';
import { ProviderError } from './helpers.js';

const BASE_URL = 'https://api.mail.tm';
const DOMAIN_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedDomains = [];
let domainsFetchedAt = 0;

function extractDomainList(data) {
  const rawList = Array.isArray(data) ? data : data?.['hydra:member'];
  if (!Array.isArray(rawList)) return [];
  return rawList.filter((d) => d && d.domain && d.isActive !== false && !d.isPrivate);
}

export function selectMailtmDomain(domains, excludeDomain = null, requestedDomain = null) {
  const list = (Array.isArray(domains) ? domains : [])
    .map((d) => (typeof d === 'string' ? d.trim() : String(d?.domain || '').trim()))
    .filter(Boolean);
  if (list.length === 0) return '';
  if (requestedDomain) {
    const wanted = String(requestedDomain).trim().toLowerCase();
    const exact = list.find((d) => d.toLowerCase() === wanted);
    if (exact) return exact;
  }
  const excluded = excludeDomain ? String(excludeDomain).trim().toLowerCase() : '';
  const filtered =
    excluded && list.length > 1
      ? list.filter((d) => d.toLowerCase() !== excluded)
      : list;
  const pool = filtered.length > 0 ? filtered : list;
  return pool[crypto.randomInt(pool.length)];
}

async function getActiveDomains(force = false) {
  if (!force && cachedDomains.length > 0 && Date.now() - domainsFetchedAt < DOMAIN_CACHE_TTL_MS) {
    return cachedDomains;
  }
  const res = await fetchJson(`${BASE_URL}/domains`, { timeoutMs: 8000 });
  if (!res.ok) {
    throw new ProviderError('mailtm', res.error || 'Failed to fetch Mail.tm domains', {
      status: res.status,
      retryAfterMs: res.retryAfterMs,
      rateLimited: res.status === 429,
    });
  }
  const active = extractDomainList(res.data);
  if (active.length === 0) {
    throw new ProviderError('mailtm', 'No active Mail.tm domains available');
  }
  cachedDomains = active;
  domainsFetchedAt = Date.now();
  return active;
}

async function createToken(address, password) {
  const res = await fetchJson(`${BASE_URL}/token`, {
    method: 'POST',
    body: { address, password },
    timeoutMs: 8000,
  });
  if (!res.ok || !res.data?.token) {
    throw new ProviderError('mailtm', res.error || 'Mail.tm authentication failed', {
      status: res.status,
      retryAfterMs: res.retryAfterMs,
      rateLimited: res.status === 429,
    });
  }
  return res.data.token;
}

export const mailtmProvider = {
  id: 'mailtm',
  label: 'Mail.tm',
  description: 'Authenticated REST disposable mailbox with rich HTML/text & custom prefixes',
  trustTier: 'high',
  trustScore: 90,
  supportsCustomPrefix: true,
  supportsDelete: true,
  defaultTtlMinutes: 60,

  getDomainCount() {
    return cachedDomains.length;
  },

  listDomains() {
    return cachedDomains.map((d) => d?.domain).filter(Boolean);
  },

  async warmDomains() {
    try {
      const d = await getActiveDomains(true);
      return d.length;
    } catch {
      return cachedDomains.length;
    }
  },

  async checkHealth() {
    const start = Date.now();
    const res = await fetchJson(`${BASE_URL}/domains`, { timeoutMs: 6000 });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        detail: res.error || `HTTP ${res.status}`,
      };
    }
    const domains = extractDomainList(res.data);
    if (domains.length > 0) {
      cachedDomains = domains;
      domainsFetchedAt = Date.now();
    }
    return {
      ok: domains.length > 0,
      latencyMs,
      detail: domains.length > 0 ? `${domains.length} active domain (${domains[0].domain})` : 'No active domains',
    };
  },

  async createInbox({ prefix, excludeDomain = null, domain: requestedDomain = null } = {}) {
    const domains = await getActiveDomains();
    const domain = selectMailtmDomain(domains, excludeDomain, requestedDomain);
    const customPrefix = sanitizePrefix(prefix);
    const localPart = customPrefix || generatePrefix();
    const password = generatePassword();

    let address = `${localPart}@${domain}`;
    let accRes = await fetchJson(`${BASE_URL}/accounts`, {
      method: 'POST',
      body: { address, password },
      timeoutMs: 8000,
    });

    // Retry once with a fresh random prefix if an auto-generated prefix collided
    if (!accRes.ok && accRes.status === 422 && !customPrefix) {
      address = `${generatePrefix()}@${domain}`;
      accRes = await fetchJson(`${BASE_URL}/accounts`, {
        method: 'POST',
        body: { address, password },
        timeoutMs: 8000,
      });
    }

    if (!accRes.ok || !accRes.data?.id) {
      throw new ProviderError('mailtm', accRes.error || 'Failed to create Mail.tm account', {
        status: accRes.status,
        retryAfterMs: accRes.retryAfterMs,
        rateLimited: accRes.status === 429,
      });
    }

    const token = await createToken(accRes.data.address, password);
    return {
      address: accRes.data.address,
      providerAccountId: accRes.data.id,
      credentials: {
        accountId: accRes.data.id,
        address: accRes.data.address,
        password,
        token,
      },
      meta: {
        domain,
        quota: accRes.data.quota ?? null,
        trustTier: 'high',
        trustScore: 90,
      },
    };
  },

  async fetchMessages(inbox, knownExternalIds = new Set()) {
    const creds = inbox.credentials || {};
    let token = creds.token;
    if (!token && creds.address && creds.password) {
      token = await createToken(creds.address, creds.password);
    }
    if (!token) {
      throw new ProviderError('mailtm', 'Missing Mail.tm credentials', { status: 400 });
    }

    let updatedCredentials = null;
    let listRes = await fetchJson(`${BASE_URL}/messages`, {
      headers: { authorization: `Bearer ${token}` },
      timeoutMs: 8000,
    });

    if (listRes.status === 401 && creds.address && creds.password) {
      token = await createToken(creds.address, creds.password);
      updatedCredentials = { ...creds, token };
      listRes = await fetchJson(`${BASE_URL}/messages`, {
        headers: { authorization: `Bearer ${token}` },
        timeoutMs: 8000,
      });
    }

    if (listRes.status === 401 || listRes.status === 404) {
      return { expired: true, messages: [], updatedCredentials };
    }

    if (!listRes.ok) {
      throw new ProviderError('mailtm', listRes.error || 'Failed to list Mail.tm messages', {
        status: listRes.status,
        retryAfterMs: listRes.retryAfterMs,
        rateLimited: listRes.status === 429,
      });
    }

    const rawList = Array.isArray(listRes.data) ? listRes.data : listRes.data?.['hydra:member'] || [];
    const messages = [];

    for (const summary of rawList) {
      const extId = String(summary.id);
      if (knownExternalIds.has(extId)) continue;

      const msgRes = await fetchJson(`${BASE_URL}/messages/${encodeURIComponent(extId)}`, {
        headers: { authorization: `Bearer ${token}` },
        timeoutMs: 8000,
      });

      if (!msgRes.ok || !msgRes.data) {
        if (msgRes.status === 429) {
          throw new ProviderError('mailtm', 'Mail.tm rate limited while fetching message', {
            status: 429,
            retryAfterMs: msgRes.retryAfterMs || 15000,
            rateLimited: true,
          });
        }
        continue;
      }

      const full = msgRes.data;
      const html = Array.isArray(full.html) ? full.html.join('\n') : String(full.html || '');
      const text = full.text ? String(full.text) : html ? htmlToPlainText(html) : '';
      const toEntry = Array.isArray(full.to) ? full.to[0] : full.to;
      const receivedAt = Date.parse(full.createdAt || summary.createdAt) || Date.now();

      messages.push({
        externalId: extId,
        fromAddress: full.from?.address || summary.from?.address || '',
        fromName: full.from?.name || summary.from?.name || '',
        toAddress: toEntry?.address || inbox.address,
        subject: String(full.subject || summary.subject || ''),
        text,
        html,
        receivedAt,
        isWelcome: false,
        rawMeta: {
          size: full.size ?? summary.size ?? null,
          hasAttachments: Boolean(full.hasAttachments),
        },
      });
    }

    return {
      expired: false,
      messages,
      updatedCredentials,
    };
  },

  async deleteMessage(inbox, externalId) {
    const token = inbox.credentials?.token;
    if (!token) return false;
    const res = await fetchJson(`${BASE_URL}/messages/${encodeURIComponent(externalId)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
      timeoutMs: 6000,
    });
    return res.ok;
  },

  async deleteInbox(inbox) {
    const token = inbox.credentials?.token;
    const accountId = inbox.credentials?.accountId || inbox.providerAccountId;
    if (!token || !accountId) return false;
    const res = await fetchJson(`${BASE_URL}/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
      timeoutMs: 6000,
    });
    return res.ok;
  },
};
