import { fetchJson } from '../../utils/http.js';
import { extractBodyFromRawRfc822, htmlToPlainText } from '../../utils/mime.js';
import { generatePrefix, sanitizePrefix } from '../../utils/random.js';
import { parseAddressHeader, ProviderError } from './helpers.js';

const GRAPHQL_URL = 'https://api.maildrop.cc/graphql';

async function runGraphql(query, variables = {}, timeoutMs = 8000) {
  const res = await fetchJson(GRAPHQL_URL, {
    method: 'POST',
    body: { query, variables },
    timeoutMs,
  });

  if (!res.ok) {
    throw new ProviderError('maildrop', res.error || 'Maildrop GraphQL request failed', {
      status: res.status,
      retryAfterMs: res.retryAfterMs,
      rateLimited: res.status === 429,
    });
  }

  if (Array.isArray(res.data?.errors) && res.data.errors.length > 0) {
    throw new ProviderError('maildrop', res.data.errors[0].message || 'Maildrop GraphQL error');
  }

  return res.data?.data;
}

export const maildropProvider = {
  id: 'maildrop',
  label: 'Maildrop.cc',
  description: 'Instant public GraphQL mailboxes with RFC822 MIME parsing & alt-address alias',
  trustTier: 'standard',
  trustScore: 70,
  supportsCustomPrefix: true,
  supportsDelete: true,
  defaultTtlMinutes: 60,

  getDomainCount() {
    return 1;
  },

  listDomains() {
    return ['maildrop.cc'];
  },

  async checkHealth() {
    const start = Date.now();
    try {
      const data = await runGraphql('{ status }', {}, 6000);
      const latencyMs = Date.now() - start;
      return {
        ok: Boolean(data?.status),
        latencyMs,
        detail: data?.status ? `GraphQL ${data.status}` : 'Unexpected response',
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        detail: err.message,
      };
    }
  },

  async createInbox({ prefix } = {}) {
    const mailbox = sanitizePrefix(prefix) || generatePrefix();
    let altAddress = null;

    try {
      const data = await runGraphql(
        'query($m: String!) { altinbox(mailbox: $m) }',
        { m: mailbox },
        6000
      );
      if (data?.altinbox) {
        altAddress = `${data.altinbox}@maildrop.cc`;
      }
    } catch {
      // Non-fatal: altinbox is a bonus alias
    }

    return {
      address: `${mailbox}@maildrop.cc`,
      providerAccountId: null,
      credentials: { mailbox },
      meta: { domain: 'maildrop.cc', altAddress, trustTier: 'standard', trustScore: 70 },
    };
  },

  async fetchMessages(inbox, knownExternalIds = new Set()) {
    const mailbox = inbox.credentials?.mailbox || inbox.address.split('@')[0];
    if (!mailbox) {
      throw new ProviderError('maildrop', 'Missing Maildrop mailbox identifier', { status: 400 });
    }

    const data = await runGraphql(
      'query($m: String!) { inbox(mailbox: $m) { id date headerfrom subject } }',
      { m: mailbox },
      8000
    );

    const summaries = Array.isArray(data?.inbox) ? data.inbox : [];
    const messages = [];

    for (const item of summaries) {
      const extId = String(item.id);
      if (knownExternalIds.has(extId)) continue;

      const msgData = await runGraphql(
        'query($m: String!, $id: String!) { message(mailbox: $m, id: $id) { id date headerfrom mailfrom subject data html } }',
        { m: mailbox, id: extId },
        8000
      );

      const full = msgData?.message;
      if (!full) continue;

      const rfcExtracted = full.data ? extractBodyFromRawRfc822(full.data) : { text: '', html: '' };
      const html = String(full.html || rfcExtracted.html || '');
      const text = rfcExtracted.text || (html ? htmlToPlainText(html) : '');
      const fromParsed = parseAddressHeader(full.headerfrom || full.mailfrom || item.headerfrom || '');
      const receivedAt = Date.parse(full.date || item.date) || Date.now();

      messages.push({
        externalId: extId,
        fromAddress: fromParsed.address,
        fromName: fromParsed.name,
        toAddress: inbox.address,
        subject: String(full.subject || item.subject || ''),
        text,
        html,
        receivedAt,
        isWelcome: false,
        rawMeta: {
          hasRawRfc822: Boolean(full.data),
        },
      });
    }

    return { expired: false, messages };
  },

  async deleteMessage(inbox, externalId) {
    const mailbox = inbox.credentials?.mailbox || inbox.address.split('@')[0];
    if (!mailbox) return false;
    try {
      await runGraphql(
        'mutation($m: String!, $id: String!) { delete(mailbox: $m, id: $id) }',
        { m: mailbox, id: String(externalId) },
        6000
      );
      return true;
    } catch {
      return false;
    }
  },
};
