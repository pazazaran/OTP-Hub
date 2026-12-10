import crypto from 'node:crypto';
import { fetchJson } from '../../utils/http.js';
import { htmlToPlainText } from '../../utils/mime.js';
import { generateHumanPrefix, sanitizePrefix, sha256 } from '../../utils/random.js';
import { parseAddressHeader, ProviderError } from './helpers.js';

const API_URL = 'https://tempmail.plus/api/mails';
const WEB_URL = 'https://tempmail.plus/en/';
const DOMAIN_CACHE_TTL_MS = 10 * 60 * 1000;

export const TEMPMAIL_PLUS_DEFAULT_DOMAINS = Object.freeze([
  'fexpost.com',
  'merepost.com',
  'fexbox.org',
  'rover.info',
  'any.pink',
  'mailto.plus',
  'mailbox.in.ua',
  'fextemp.com',
]);

const LOWER_TRUST_KEYWORDS = ['temp', 'mail'];

let cachedDomains = [...TEMPMAIL_PLUS_DEFAULT_DOMAINS];
let domainsFetchedAt = 0;

function rankDomains(list) {
  const unique = Array.from(
    new Set(
      (Array.isArray(list) ? list : [])
        .map((d) => String(d || '').trim().toLowerCase())
        .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d))
    )
  );
  if (unique.length === 0) return [...TEMPMAIL_PLUS_DEFAULT_DOMAINS];

  const clean = [];
  const secondary = [];
  for (const d of unique) {
    if (LOWER_TRUST_KEYWORDS.some((kw) => d.includes(kw))) {
      secondary.push(d);
    } else {
      clean.push(d);
    }
  }
  return [...clean, ...secondary];
}

export function extractTempMailPlusDomainsFromHtml(html) {
  const found = [];
  const re = /class=["'][^"']*dropdown-item[^"']*["'][^>]*>\s*([a-z0-9.-]+\.[a-z]{2,})\s*</gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    found.push(m[1].toLowerCase());
  }
  return rankDomains(found.length > 0 ? found : TEMPMAIL_PLUS_DEFAULT_DOMAINS);
}

async function getActiveDomains(force = false) {
  if (!force && domainsFetchedAt > 0 && Date.now() - domainsFetchedAt < DOMAIN_CACHE_TTL_MS) {
    return cachedDomains;
  }
  try {
    const controller = AbortSignal.timeout(6000);
    const res = await fetch(WEB_URL, {
      headers: {
        'user-agent': 'TempMailHub/1.0',
        accept: 'text/html,application/xhtml+xml,*/*',
      },
      signal: controller,
    });
    if (res.ok) {
      const html = await res.text();
      const extracted = extractTempMailPlusDomainsFromHtml(html);
      if (extracted.length > 0) {
        cachedDomains = extracted;
        domainsFetchedAt = Date.now();
        return cachedDomains;
      }
    }
  } catch {
    // Keep built-in domain list on transient network error
  }
  domainsFetchedAt = Date.now();
  return cachedDomains;
}

export function normalizeTempMailPlusMessage(raw, summary = {}, fallbackAddress = '') {
  const rawFromHeader = parseAddressHeader(raw?.from || '');
  const fromAddress = String(raw?.from_mail || summary?.from_mail || rawFromHeader.address || '').trim();
  const fromName = String(raw?.from_name || summary?.from_name || rawFromHeader.name || '').trim();
  const toAddress = String(raw?.to || fallbackAddress || '').trim();
  const html = raw?.html ? String(raw.html) : '';
  const text = raw?.text ? String(raw.text) : html ? htmlToPlainText(html) : '';

  let receivedAt = Date.parse(raw?.date || '');
  if (!Number.isFinite(receivedAt) && summary?.time) {
    receivedAt = Date.parse(String(summary.time).trim().replace(' ', 'T') + 'Z');
  }
  if (!Number.isFinite(receivedAt)) {
    receivedAt = Date.now();
  }

  const externalId = String(
    raw?.mail_id ||
      summary?.mail_id ||
      sha256(`${fromAddress}|${raw?.subject || summary?.subject || ''}|${receivedAt}|${text.slice(0, 160)}`)
  );

  return {
    externalId,
    fromAddress,
    fromName,
    toAddress,
    subject: String(raw?.subject || summary?.subject || ''),
    text,
    html,
    receivedAt,
    isWelcome: false,
    rawMeta: {
      isTls: Boolean(raw?.is_tls),
      hasAttachments:
        (Array.isArray(raw?.attachments) && raw.attachments.length > 0) ||
        Number(summary?.attachment_count || 0) > 0,
    },
  };
}

export const tempmailPlusProvider = {
  id: 'tempmail_plus',
  label: 'TempMail.plus',
  description: 'High-trust zero-signup multi-domain inbox (fexpost.com / merepost.com / fexbox.org)',
  trustTier: 'high',
  trustScore: 91,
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
    const domains = await getActiveDomains(true);
    return domains.length;
  },

  async checkHealth() {
    const start = Date.now();
    const res = await fetchJson(
      `${API_URL}?email=healthprobe999%40fexpost.com&limit=1&epin=`,
      { timeoutMs: 6000 }
    );
    const latencyMs = Date.now() - start;
    const ok = Boolean(res.ok && res.data && res.data.result === true);
    return {
      ok,
      latencyMs,
      detail: ok
        ? `${cachedDomains.length} clean domains (${cachedDomains[0]})`
        : res.error || `HTTP ${res.status}`,
    };
  },

  async createInbox({ prefix, excludeDomain = null, domain = null } = {}) {
    const domains = await getActiveDomains(false);
    const requestedDomain = domain ? String(domain).trim().toLowerCase() : '';
    let chosenDomain = '';
    if (requestedDomain && domains.includes(requestedDomain)) {
      chosenDomain = requestedDomain;
    } else {
      const topPool = domains.slice(0, Math.min(5, domains.length));
      const eligible =
        excludeDomain && topPool.length > 1
          ? topPool.filter((d) => d !== excludeDomain.toLowerCase())
          : topPool;
      chosenDomain = eligible[crypto.randomInt(eligible.length)] || domains[0];
    }

    const localPart = sanitizePrefix(prefix) || generateHumanPrefix({ allowDot: true });
    const address = `${localPart}@${chosenDomain}`;

    return {
      address,
      providerAccountId: address,
      credentials: {
        email: address,
        epin: '',
      },
      meta: {
        domain: chosenDomain,
        trustTier: 'high',
        trustScore: 91,
      },
    };
  },

  async fetchMessages(inbox, knownExternalIds = new Set()) {
    const address = inbox.credentials?.email || inbox.address;
    const epin = inbox.credentials?.epin || '';
    if (!address) {
      throw new ProviderError('tempmail_plus', 'Missing TempMail.plus email address', { status: 400 });
    }

    const listRes = await fetchJson(
      `${API_URL}?email=${encodeURIComponent(address)}&limit=25&epin=${encodeURIComponent(epin)}`,
      { timeoutMs: 8000 }
    );

    if (!listRes.ok) {
      throw new ProviderError('tempmail_plus', listRes.error || 'Failed to check TempMail.plus inbox', {
        status: listRes.status,
        retryAfterMs: listRes.retryAfterMs,
        rateLimited: listRes.status === 429,
      });
    }

    const summaries = Array.isArray(listRes.data?.mail_list) ? listRes.data.mail_list : [];
    const unseen = [];
    for (const item of summaries) {
      const extId = String(item?.mail_id || '');
      if (!extId || knownExternalIds.has(extId)) continue;
      unseen.push(item);
      if (unseen.length >= 12) break;
    }

    const messages = [];
    for (let i = 0; i < unseen.length; i += 3) {
      const chunk = unseen.slice(i, i + 3);
      const details = await Promise.all(
        chunk.map(async (item) => {
          const extId = String(item.mail_id);
          const msgRes = await fetchJson(
            `${API_URL}/${encodeURIComponent(extId)}?email=${encodeURIComponent(address)}&epin=${encodeURIComponent(epin)}`,
            { timeoutMs: 8000 }
          );
          if (!msgRes.ok || !msgRes.data || msgRes.data.result === false) {
            return null;
          }
          return normalizeTempMailPlusMessage(msgRes.data, item, address);
        })
      );
      for (const m of details) {
        if (m) messages.push(m);
      }
    }

    return { expired: false, messages };
  },

  async deleteMessage(inbox, externalId) {
    const address = inbox.credentials?.email || inbox.address;
    const epin = inbox.credentials?.epin || '';
    if (!address || !externalId) return false;
    const res = await fetchJson(
      `${API_URL}/${encodeURIComponent(externalId)}?email=${encodeURIComponent(address)}&epin=${encodeURIComponent(epin)}`,
      { method: 'DELETE', timeoutMs: 6000 }
    );
    return Boolean(res.ok && res.data?.result);
  },
};
