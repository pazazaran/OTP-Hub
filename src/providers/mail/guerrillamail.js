import crypto from 'node:crypto';
import { fetchJson } from '../../utils/http.js';
import { htmlToPlainText } from '../../utils/mime.js';
import { generateHumanPrefix, sanitizePrefix } from '../../utils/random.js';
import { parseAddressHeader, ProviderError } from './helpers.js';

const BASE_URL = 'https://api.guerrillamail.com/ajax.php';
const CLEAN_DOMAINS = ['pokemail.net', 'sharklasers.com', 'grr.la'];

export const guerrillamailProvider = {
  id: 'guerrillamail',
  label: 'Guerrilla Mail',
  description: 'High-reliability disposable inbox with clean alias domains (pokemail.net / sharklasers.com)',
  trustTier: 'standard',
  trustScore: 74,
  supportsCustomPrefix: true,
  supportsDelete: true,
  defaultTtlMinutes: 60,

  getDomainCount() {
    return CLEAN_DOMAINS.length;
  },

  listDomains() {
    return [...CLEAN_DOMAINS];
  },

  async checkHealth() {
    const start = Date.now();
    const res = await fetchJson(
      `${BASE_URL}?f=check_email&seq=0&sid_token=healthcheck_probe`,
      { timeoutMs: 6000 }
    );
    const latencyMs = Date.now() - start;
    const isJsonObject = Boolean(res.data && typeof res.data === 'object' && !Array.isArray(res.data));
    const reachable =
      res.status > 0 &&
      res.status < 500 &&
      res.status !== 429 &&
      res.status !== 403 &&
      !res.parseError &&
      isJsonObject;
    return {
      ok: reachable,
      latencyMs,
      detail: reachable
        ? `API online (HTTP ${res.status})`
        : (res.error ||
          (res.parseError
            ? 'Invalid JSON response'
            : (res.rawText?.trim() === '' || res.data === null || res.data === undefined)
              ? 'Empty response body'
              : (res.ok && !isJsonObject)
                ? 'Unexpected non-object JSON response'
                : `HTTP ${res.status}`)),
    };
  },

  async createInbox({ prefix, excludeDomain = null, domain: requestedDomain = null } = {}) {
    const initRes = await fetchJson(`${BASE_URL}?f=get_email_address&lang=en`, { timeoutMs: 8000 });
    if (!initRes.ok || !initRes.data?.email_addr || !initRes.data?.sid_token) {
      throw new ProviderError('guerrillamail', initRes.error || 'Failed to initialize Guerrilla Mail session', {
        status: initRes.status,
        retryAfterMs: initRes.retryAfterMs,
        rateLimited: initRes.status === 429,
      });
    }

    let rawAddress = initRes.data.email_addr;
    let sidToken = initRes.data.sid_token;
    let alias = initRes.data.alias || '';

    const desiredLocal = sanitizePrefix(prefix) || generateHumanPrefix({ allowDot: false });
    const setRes = await fetchJson(
      `${BASE_URL}?f=set_email_user&email_user=${encodeURIComponent(desiredLocal)}&lang=en&sid_token=${encodeURIComponent(sidToken)}`,
      { timeoutMs: 8000 }
    );
    if (setRes.ok && setRes.data?.email_addr) {
      rawAddress = setRes.data.email_addr;
      sidToken = setRes.data.sid_token || sidToken;
      alias = setRes.data.alias || alias;
    }

    const localPart = rawAddress.includes('@') ? rawAddress.split('@')[0] : desiredLocal;
    const wanted = requestedDomain ? String(requestedDomain).trim().toLowerCase() : '';
    const exactMatch = wanted ? CLEAN_DOMAINS.find((d) => d.toLowerCase() === wanted) : null;
    const eligibleDomains = excludeDomain && CLEAN_DOMAINS.length > 1
      ? CLEAN_DOMAINS.filter((d) => d !== excludeDomain)
      : CLEAN_DOMAINS;
    const cleanDomain = exactMatch || eligibleDomains[crypto.randomInt(eligibleDomains.length)];
    const displayAddress = `${localPart}@${cleanDomain}`;

    return {
      address: displayAddress,
      providerAccountId: null,
      credentials: {
        sidToken,
        alias,
        rawAddress,
      },
      meta: {
        domain: cleanDomain,
        aliasAddress: alias ? `${alias}@${cleanDomain}` : null,
        trustTier: 'standard',
        trustScore: 74,
      },
    };
  },

  async fetchMessages(inbox, knownExternalIds = new Set()) {
    const creds = inbox.credentials || {};
    let sidToken = creds.sidToken;
    if (!sidToken) {
      throw new ProviderError('guerrillamail', 'Missing Guerrilla Mail session token', { status: 400 });
    }

    const listRes = await fetchJson(
      `${BASE_URL}?f=check_email&seq=0&sid_token=${encodeURIComponent(sidToken)}`,
      { timeoutMs: 8000 }
    );

    if (!listRes.ok) {
      throw new ProviderError('guerrillamail', listRes.error || 'Failed to check Guerrilla Mail inbox', {
        status: listRes.status,
        retryAfterMs: listRes.retryAfterMs,
        rateLimited: listRes.status === 429,
      });
    }

    let updatedCredentials = null;
    if (listRes.data?.sid_token && listRes.data.sid_token !== sidToken) {
      sidToken = listRes.data.sid_token;
      updatedCredentials = { ...creds, sidToken };
    }

    const rawList = Array.isArray(listRes.data?.list) ? listRes.data.list : [];
    const messages = [];

    for (const item of rawList) {
      const extId = String(item.mail_id);
      if (knownExternalIds.has(extId)) continue;

      const msgRes = await fetchJson(
        `${BASE_URL}?f=fetch_email&email_id=${encodeURIComponent(extId)}&sid_token=${encodeURIComponent(sidToken)}`,
        { timeoutMs: 8000 }
      );
      if (!msgRes.ok || !msgRes.data) continue;

      const full = msgRes.data;
      if (full.sid_token && full.sid_token !== sidToken) {
        sidToken = full.sid_token;
        updatedCredentials = { ...creds, sidToken };
      }

      const rawBody = String(full.mail_body || item.mail_excerpt || '');
      const contentType = String(full.content_type || item.content_type || '').toLowerCase();
      const looksHtml = contentType === 'html' || /<(?:html|body|div|table|p|br|a)\b/i.test(rawBody);
      const html = looksHtml ? rawBody : '';
      const text = looksHtml ? htmlToPlainText(rawBody) : rawBody;

      const rawTs = Number(full.mail_timestamp ?? item.mail_timestamp ?? 0);
      const receivedAt = Number.isFinite(rawTs) && rawTs > 0 ? rawTs * 1000 : Date.now();

      const fromParsed = parseAddressHeader(full.mail_from || item.mail_from || '');
      const isWelcome =
        extId === '1' && fromParsed.address.toLowerCase().includes('guerrillamail.com');

      messages.push({
        externalId: extId,
        fromAddress: fromParsed.address,
        fromName: fromParsed.name,
        toAddress: inbox.address,
        subject: String(full.mail_subject || item.mail_subject || ''),
        text,
        html,
        receivedAt,
        isWelcome,
        rawMeta: {
          contentType,
          size: full.size ?? null,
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
    const sidToken = inbox.credentials?.sidToken;
    if (!sidToken) return false;
    const res = await fetchJson(
      `${BASE_URL}?f=del_email&email_ids[]=${encodeURIComponent(externalId)}&sid_token=${encodeURIComponent(sidToken)}`,
      { timeoutMs: 6000 }
    );
    return res.ok;
  },
};
