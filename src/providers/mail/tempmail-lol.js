import { fetchJson } from '../../utils/http.js';
import { htmlToPlainText } from '../../utils/mime.js';
import { sanitizePrefix, sha256 } from '../../utils/random.js';
import { parseAddressHeader, ProviderError } from './helpers.js';

const BASE_URL = 'https://api.tempmail.lol';

function getAuthHeaders() {
  const key = process.env.TEMPMAIL_LOL_API_KEY?.trim();
  return key ? { authorization: `Bearer ${key}` } : {};
}

export const tempmailLolProvider = {
  id: 'tempmail_lol',
  label: 'TempMail.lol',
  description: 'Fast rotating domains (supports optional TEMPMAIL_LOL_API_KEY)',
  trustTier: 'standard',
  trustScore: 68,
  supportsCustomPrefix: true,
  supportsDelete: false,
  defaultTtlMinutes: 60,

  getDomainCount() {
    return 1;
  },

  listDomains() {
    return [];
  },

  async checkHealth() {
    const start = Date.now();
    const res = await fetchJson(`${BASE_URL}/v2/inbox?token=healthcheck_probe`, {
      headers: getAuthHeaders(),
      timeoutMs: 6000,
    });
    const latencyMs = Date.now() - start;
    // 200/400/404 confirms API availability without allocating an inbox
    const reachable = res.status > 0 && res.status < 500 && res.status !== 429 && res.status !== 403;
    return {
      ok: reachable,
      latencyMs,
      detail: reachable ? `API online (HTTP ${res.status})` : (res.error || `HTTP ${res.status}`),
    };
  },

  async createInbox({ prefix } = {}) {
    const cleaned = sanitizePrefix(prefix).replace(/[._-]/g, '');
    const payload = cleaned ? { prefix: cleaned } : {};
    const res = await fetchJson(`${BASE_URL}/v2/inbox/create`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: payload,
      timeoutMs: 8000,
    });

    if (!res.ok || !res.data?.address || !res.data?.token) {
      const needsKey = res.status === 403 && res.data?.captcha_required;
      const errMsg = needsKey
        ? 'TempMail.lol free tier limited on this IP — set TEMPMAIL_LOL_API_KEY or use Auto/other providers'
        : (res.error || 'Failed to create TempMail.lol inbox');
      throw new ProviderError('tempmail_lol', errMsg, {
        status: res.status,
        retryAfterMs: needsKey ? 120_000 : res.retryAfterMs,
        rateLimited: res.status === 429 || needsKey,
      });
    }

    return {
      address: res.data.address,
      providerAccountId: null,
      credentials: {
        token: res.data.token,
      },
      meta: {},
    };
  },

  async fetchMessages(inbox) {
    const token = inbox.credentials?.token;
    if (!token) {
      throw new ProviderError('tempmail_lol', 'Missing TempMail.lol inbox token', { status: 400 });
    }

    const res = await fetchJson(`${BASE_URL}/v2/inbox?token=${encodeURIComponent(token)}`, {
      headers: getAuthHeaders(),
      timeoutMs: 8000,
    });

    if (res.status === 404 || res.data?.expired === true) {
      return { expired: true, messages: [] };
    }

    if (!res.ok) {
      throw new ProviderError('tempmail_lol', res.error || 'Failed to poll TempMail.lol inbox', {
        status: res.status,
        retryAfterMs: res.retryAfterMs,
        rateLimited: res.status === 429,
      });
    }

    const emails = Array.isArray(res.data?.emails) ? res.data.emails : [];
    const messages = emails.map((email) => {
      const fromParsed = parseAddressHeader(email.from);
      const html = email.html ? String(email.html) : '';
      const text = email.body ? String(email.body) : html ? htmlToPlainText(html) : '';
      const rawDate = Number(email.date);
      const receivedAt =
        Number.isFinite(rawDate) && rawDate > 0
          ? rawDate < 1e12
            ? rawDate * 1000
            : rawDate
          : Date.now();
      const externalId = sha256(
        [email.from || '', email.subject || '', email.date || '', (text || html).slice(0, 200)].join('|')
      );

      return {
        externalId,
        fromAddress: fromParsed.address,
        fromName: fromParsed.name,
        toAddress: email.to || inbox.address,
        subject: String(email.subject || ''),
        text,
        html,
        receivedAt,
        isWelcome: false,
        rawMeta: {
          rawDate: email.date ?? null,
        },
      };
    });

    return { expired: false, messages };
  },
};
