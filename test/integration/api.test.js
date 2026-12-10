import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startHub } from '../../src/index.js';
import { ProviderError } from '../../src/providers/mail/helpers.js';
import { createProviderRegistry } from '../../src/providers/mail/index.js';
import { createSessionFetch } from '../helpers/session-client.js';

function createMockRegistry() {
  const mailboxMessages = new Map();
  let counter = 0;

  const failingPrimary = {
    id: 'failing_primary',
    label: 'Failing Primary',
    description: 'Always rate-limits in tests to exercise failover',
    supportsCustomPrefix: true,
    supportsDelete: false,
    defaultTtlMinutes: 60,
    async checkHealth() {
      return { ok: true, latencyMs: 5, detail: 'Initially healthy before rate limit' };
    },
    async createInbox() {
      throw new ProviderError('failing_primary', 'Simulated 429 rate limit', {
        status: 429,
        retryAfterMs: 5000,
        rateLimited: true,
      });
    },
    async fetchMessages() {
      return { expired: false, messages: [] };
    },
  };

  const mockLive = {
    id: 'mock_live',
    label: 'Mock Live',
    description: 'Deterministic in-memory provider for integration tests',
    supportsCustomPrefix: true,
    supportsDelete: true,
    defaultTtlMinutes: 60,
    async checkHealth() {
      return { ok: true, latencyMs: 2, detail: 'Mock healthy' };
    },
    async createInbox({ prefix } = {}) {
      counter += 1;
      const local = prefix || `mock${counter}`;
      const address = `${local}@mock.test`;
      mailboxMessages.set(address, []);
      return {
        address,
        providerAccountId: `acc_${counter}`,
        credentials: { address },
        meta: { altAddress: `alt_${local}@mock.test` },
      };
    },
    async fetchMessages(inbox, knownExternalIds = new Set()) {
      const list = mailboxMessages.get(inbox.address) || [];
      return {
        expired: false,
        messages: list.filter((m) => !knownExternalIds.has(m.externalId)),
      };
    },
    async deleteMessage(inbox, extId) {
      const list = mailboxMessages.get(inbox.address) || [];
      mailboxMessages.set(
        inbox.address,
        list.filter((m) => m.externalId !== extId)
      );
      return true;
    },
  };

  const registry = createProviderRegistry([failingPrimary, mockLive]);
  return {
    registry,
    pushMessage(address, msg) {
      const list = mailboxMessages.get(address) || [];
      list.push(msg);
      mailboxMessages.set(address, list);
    },
  };
}

describe('OTP Hub REST API, Failover, SSE & /wait Integration', () => {
  let app;
  let mock;
  let apiFetch;

  before(async () => {
    apiFetch = createSessionFetch();
    mock = createMockRegistry();
    app = await startHub({
      port: 0,
      dbPath: ':memory:',
      registry: mock.registry,
      defaultPollIntervalMs: 5000,
    });
  });

  after(async () => {
    if (app) await app.close();
  });

  it('serves health and static dashboard index.html while blocking source leakage', async () => {
    const healthRes = await apiFetch(`${app.url}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.providers.length, 2);

    const htmlRes = await apiFetch(`${app.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('OTP Hub'));

    const leakRes = await apiFetch(`${app.url}/../package.json`);
    assert.ok(leakRes.status === 403 || leakRes.status === 404);
  });

  it('fails over automatically in auto mode and records fallback metadata', async () => {
    const res = await apiFetch(`${app.url}/api/inboxes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'auto', prefix: 'qa_flow', label: 'Signup QA' }),
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.inbox.provider, 'mock_live');
    assert.equal(data.inbox.address, 'qa_flow@mock.test');
    assert.equal(data.fallbackUsed, true);
    assert.equal(data.attempts[0].ok, false);
    assert.equal(data.attempts[1].ok, true);
  });

  it('polls messages, extracts OTP/links, deduplicates repeats, and updates read status', async () => {
    const createRes = await apiFetch(`${app.url}/api/inboxes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'mock_live', prefix: 'dedup_user' }),
    });
    const { inbox } = await createRes.json();

    mock.pushMessage(inbox.address, {
      externalId: 'ext_100',
      fromAddress: 'security@acme.dev',
      fromName: 'Acme Security',
      subject: 'Your sign-in code is 642918',
      text: 'Use code 642918 or click https://auth.acme.dev/verify?token=t1',
      html: '<p>Code <b>642918</b></p><a href="https://auth.acme.dev/verify?token=t1">Verify Now</a>',
      receivedAt: Date.now(),
    });

    const p1 = await (await apiFetch(`${app.url}/api/inboxes/${inbox.id}/poll`, { method: 'POST' })).json();
    assert.equal(p1.insertedCount, 1);
    assert.equal(p1.newMessages[0].primaryOtp, '642918');
    assert.equal(p1.newMessages[0].primaryLink, 'https://auth.acme.dev/verify?token=t1');

    // Second poll with same externalId must insert 0 duplicates
    const p2 = await (await apiFetch(`${app.url}/api/inboxes/${inbox.id}/poll`, { method: 'POST' })).json();
    assert.equal(p2.insertedCount, 0);

    const listData = await (await apiFetch(`${app.url}/api/inboxes/${inbox.id}/messages`)).json();
    assert.equal(listData.messages.length, 1);

    const msgId = listData.messages[0].id;
    const readRes = await apiFetch(`${app.url}/api/messages/${msgId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isRead: true }),
    });
    assert.equal(readRes.status, 200);
    const readJson = await readRes.json();
    assert.equal(readJson.message.isRead, true);
  });

  it('streams SSE events and resolves /wait when matching OTP arrives', async () => {
    // Open SSE stream
    const sseController = new AbortController();
    const sseRes = await apiFetch(`${app.url}/api/events`, { signal: sseController.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Create inbox
    const { inbox } = await (
      await apiFetch(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_live', prefix: 'wait_user' }),
      })
    ).json();

    // Start long-poll /wait expecting an OTP
    const waitPromise = apiFetch(`${app.url}/api/inboxes/${inbox.id}/wait?hasOtp=true&timeout=5000`);

    // Deliver OTP email shortly after waiter attaches
    setTimeout(async () => {
      mock.pushMessage(inbox.address, {
        externalId: 'ext_wait_1',
        fromAddress: 'noreply@saas.test',
        fromName: 'SaaS',
        subject: 'Confirm login',
        text: 'Your security code is 993104.',
        html: '',
        receivedAt: Date.now(),
      });
      await apiFetch(`${app.url}/api/inboxes/${inbox.id}/poll`, { method: 'POST' });
    }, 120);

    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    const waitJson = await waitRes.json();
    assert.equal(waitJson.matched, true);
    assert.equal(waitJson.message.primaryOtp, '993104');

    // Read accumulated SSE chunks to verify connected + message.received arrived
    let sseText = '';
    for (let i = 0; i < 4; i += 1) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += decoder.decode(value, { stream: true });
      if (sseText.includes('event: message.received') && sseText.includes('993104')) break;
    }
    sseController.abort();

    assert.ok(sseText.includes('event: connected'));
    assert.ok(sseText.includes('event: message.received'));
    assert.ok(sseText.includes('993104'));

    // Verify 408 timeout when filtering for nonexistent subject
    const timeoutRes = await apiFetch(
      `${app.url}/api/inboxes/${inbox.id}/wait?subject=nonexistent&timeout=1000`
    );
    assert.equal(timeoutRes.status, 408);
    const timeoutJson = await timeoutRes.json();
    assert.equal(timeoutJson.matched, false);
  });

  it('supports stateless /api/extract, settings updates, and inbox deletion', async () => {
    const extractRes = await apiFetch(`${app.url}/api/extract`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        subject: 'Reset password',
        text: 'Your one-time code is 441290. Reset at https://app.test/reset?token=r1',
      }),
    });
    assert.equal(extractRes.status, 200);
    const { artifacts } = await extractRes.json();
    assert.equal(artifacts.primaryOtp, '441290');
    assert.equal(artifacts.primaryLink, 'https://app.test/reset?token=r1');

    const patchSettings = await apiFetch(`${app.url}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoCopyOtp: true, defaultTtlMinutes: 30 }),
    });
    assert.equal(patchSettings.status, 200);
    const settingsJson = await patchSettings.json();
    assert.equal(settingsJson.settings.autoCopyOtp, true);
    assert.equal(settingsJson.settings.defaultTtlMinutes, 30);

    const { inbox } = await (
      await apiFetch(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_live', prefix: 'temp_del' }),
      })
    ).json();

    const delRes = await apiFetch(`${app.url}/api/inboxes/${inbox.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    const getDeleted = await apiFetch(`${app.url}/api/inboxes/${inbox.id}`);
    assert.equal(getDeleted.status, 404);
  });
});
