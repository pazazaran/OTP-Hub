import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startHub } from '../../src/index.js';
import { createProviderRegistry } from '../../src/providers/mail/index.js';
import { SmsProviderError } from '../../src/providers/sms/helpers.js';
import { createSmsProviderRegistry } from '../../src/providers/sms/index.js';
import { createSessionFetch } from '../helpers/session-client.js';

function createMockMailRegistry() {
  let count = 0;
  const mailboxMessages = new Map();
  const mkProvider = (id, domain) => ({
    id,
    label: id,
    description: 'In-memory email provider',
    trustTier: 'high',
    trustScore: 90,
    supportsCustomPrefix: true,
    supportsDelete: true,
    defaultTtlMinutes: 60,
    async checkHealth() {
      return { ok: true, latencyMs: 1, detail: 'Healthy' };
    },
    async createInbox({ prefix } = {}) {
      count += 1;
      const address = `${prefix || `user${count}`}@${domain}`;
      mailboxMessages.set(address, []);
      return {
        address,
        providerAccountId: `acc_${count}`,
        credentials: {},
        meta: { domain, trustTier: 'high' },
      };
    },
    async fetchMessages(inbox, known = new Set()) {
      const list = mailboxMessages.get(inbox.address) || [];
      return { expired: false, messages: list.filter((m) => !known.has(m.externalId)) };
    },
  });

  const registry = createProviderRegistry([
    mkProvider('mock_mail', 'mock.mail'),
    mkProvider('mock_mail_b', 'mockb.com'),
  ]);
  return {
    registry,
    pushMail(address, msg) {
      const list = mailboxMessages.get(address) || [];
      list.push(msg);
      mailboxMessages.set(address, list);
    },
  };
}

function createMockSmsRegistry() {
  const numbersCatalog = [
    {
      provider: 'mock_sms',
      phoneDigits: '15550101001',
      phoneNumber: '+15550101001',
      displayNumber: '+1 (555) 010-1001',
      country: 'US',
      sourceUrl: 'https://mock.sms/15550101001',
    },
    {
      provider: 'mock_sms',
      phoneDigits: '15550101002',
      phoneNumber: '+15550101002',
      displayNumber: '+1 (555) 010-1002',
      country: 'US',
      sourceUrl: 'https://mock.sms/15550101002',
    },
    {
      provider: 'mock_sms',
      phoneDigits: '447700900123',
      phoneNumber: '+447700900123',
      displayNumber: '+44 7700 900123',
      country: 'UK',
      sourceUrl: 'https://mock.sms/447700900123',
    },
  ];

  const feedByDigits = new Map([
    [
      '15550101001',
      [
        {
          externalId: 'hist_1',
          sender: 'OldBrand',
          body: 'Historical code 112233 before claim',
          ageText: '5 hours ago',
          receivedAt: Date.now() - 5 * 3_600_000,
        },
      ],
    ],
    [
      '15550101002',
      [
        {
          externalId: 'hist_2',
          sender: 'SecondBrand',
          body: 'Historical code 445566 before claim',
          ageText: '2 hours ago',
          receivedAt: Date.now() - 2 * 3_600_000,
        },
      ],
    ],
    ['447700900123', []],
  ]);

  const failingSms = {
    id: 'failing_sms',
    label: 'Failing SMS',
    description: 'Simulates HTTP 429 for failover test',
    isPublicShared: true,
    countries: ['US'],
    async checkHealth() {
      return { ok: true, latencyMs: 3, detail: 'Initially healthy' };
    },
    async fetchCatalog({ country } = {}) {
      if (country === 'UK') return [];
      throw new SmsProviderError('failing_sms', 'Simulated 429', {
        status: 429,
        retryAfterMs: 5000,
        rateLimited: true,
      });
    },
    async fetchMessages() {
      return [];
    },
  };

  const mockSms = {
    id: 'mock_sms',
    label: 'Mock Free SMS',
    description: 'Deterministic free SMS provider',
    isPublicShared: true,
    countries: ['US', 'UK'],
    async checkHealth() {
      return { ok: true, latencyMs: 2, detail: '2 numbers live' };
    },
    async fetchCatalog({ country } = {}) {
      return country ? numbersCatalog.filter((n) => n.country === country) : numbersCatalog;
    },
    async fetchMessages(smsNum) {
      return feedByDigits.get(smsNum.phoneDigits) || [];
    },
  };

  const smsRegistry = createSmsProviderRegistry([failingSms, mockSms]);
  return {
    smsRegistry,
    pushSms(phoneDigits, msg) {
      const list = feedByDigits.get(phoneDigits) || [];
      list.unshift(msg);
      feedByDigits.set(phoneDigits, list);
    },
  };
}

describe('OTP Hub SMS API, Failover, Baseline Tagging, /wait & Pairs', () => {
  let app;
  let mailMock;
  let smsMock;
  let apiFetch;

  before(async () => {
    apiFetch = createSessionFetch();
    mailMock = createMockMailRegistry();
    smsMock = createMockSmsRegistry();
    app = await startHub({
      port: 0,
      dbPath: ':memory:',
      registry: mailMock.registry,
      smsRegistry: smsMock.smsRegistry,
    });
  });

  after(async () => {
    if (app) await app.close();
  });

  it('exposes smsProviders in /api/health and browsable /api/sms/catalog', async () => {
    const health = await (await apiFetch(`${app.url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.smsProviders.length, 2);

    const catRes = await apiFetch(`${app.url}/api/sms/catalog?country=UK`);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.numbers.length, 1);
    assert.equal(cat.numbers[0].phoneNumber, '+447700900123');
  });

  it('claims a free SMS number with auto-failover and marks baseline messages historical', async () => {
    const claimRes = await apiFetch(`${app.url}/api/sms/numbers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'auto', country: 'US', label: 'QA Phone' }),
    });
    assert.equal(claimRes.status, 201);
    const claimed = await claimRes.json();
    assert.equal(claimed.number.provider, 'mock_sms');
    assert.equal(claimed.number.phoneNumber, '+15550101001');
    assert.equal(claimed.fallbackUsed, true);
    assert.equal(claimed.initialMessageCount, 1);

    const listRes = await (
      await apiFetch(`${app.url}/api/sms/numbers/${claimed.number.id}/messages`)
    ).json();
    assert.equal(listRes.messages.length, 1);
    assert.equal(listRes.messages[0].isHistorical, true);
    assert.equal(listRes.messages[0].primaryOtp, '112233');

    // /wait must ignore historical baseline messages and time out if no new SMS arrives
    const waitTimeout = await apiFetch(
      `${app.url}/api/sms/numbers/${claimed.number.id}/wait?hasOtp=true&timeout=1000`
    );
    assert.equal(waitTimeout.status, 408);
  });

  it('streams sms.received SSE events and resolves /api/sms/numbers/:id/wait on new SMS OTP', async () => {
    const sseController = new AbortController();
    const sseRes = await apiFetch(`${app.url}/api/events`, { signal: sseController.signal });
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Claim UK number (distinct from already-claimed US number)
    const { number } = await (
      await apiFetch(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_sms', country: 'UK', label: 'Wait UK' }),
      })
    ).json();

    const waitPromise = apiFetch(
      `${app.url}/api/sms/numbers/${number.id}/wait?hasOtp=true&timeout=5000`
    );

    setTimeout(async () => {
      smsMock.pushSms(number.phoneDigits, {
        externalId: 'live_sms_1',
        sender: 'VerifyApp',
        body: 'Use 904218 to verify your login on VerifyApp',
        ageText: 'just now',
        receivedAt: Date.now(),
      });
      await apiFetch(`${app.url}/api/sms/numbers/${number.id}/poll`, { method: 'POST' });
    }, 120);

    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    const waitData = await waitRes.json();
    assert.equal(waitData.matched, true);
    assert.equal(waitData.message.isHistorical, false);
    assert.equal(waitData.message.primaryOtp, '904218');

    let sseText = '';
    for (let i = 0; i < 4; i += 1) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += decoder.decode(value, { stream: true });
      if (sseText.includes('event: sms.received') && sseText.includes('904218')) break;
    }
    sseController.abort();

    assert.ok(sseText.includes('event: sms.received'));
    assert.ok(sseText.includes('904218'));
  });

  it('mints paired Mail + Free SMS identities via POST /api/pairs and supports deletion', async () => {
    const pairRes = await apiFetch(`${app.url}/api/pairs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mailProvider: 'mock_mail',
        mailPrefix: 'pair_qa',
        smsProvider: 'mock_sms',
        smsCountry: 'US',
        label: 'Full Signup Pair',
      }),
    });
    assert.equal(pairRes.status, 201);
    const pair = await pairRes.json();

    assert.ok(pair.pairId.startsWith('pair_'));
    assert.equal(pair.inbox.address, 'pair_qa@mock.mail');
    assert.equal(pair.inbox.pairId, pair.pairId);
    assert.equal(pair.smsNumber.pairId, pair.pairId);
    assert.ok(['+15550101001', '+15550101002'].includes(pair.smsNumber.phoneNumber));

    const delMail = await apiFetch(`${app.url}/api/inboxes/${pair.inbox.id}`, { method: 'DELETE' });
    assert.equal(delMail.status, 200);
    const delSms = await apiFetch(`${app.url}/api/sms/numbers/${pair.smsNumber.id}`, { method: 'DELETE' });
    assert.equal(delSms.status, 200);
  });

  it('supports full Pair lifecycle (list, get, poll, rotate-email, rotate-sms, wait, delete) & gzip', async () => {
    // Verify gzip compression works for responses > 1KB
    const htmlRes = await apiFetch(`${app.url}/`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('content-encoding'), 'gzip');

    const created = await (
      await apiFetch(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ smsCountry: 'US', label: 'Lifecycle Pair' }),
      })
    ).json();
    const pairId = created.pairId;

    const listJson = await (await apiFetch(`${app.url}/api/pairs`)).json();
    assert.ok(listJson.pairs.some((p) => p.pairId === pairId));

    const detailJson = await (await apiFetch(`${app.url}/api/pairs/${pairId}`)).json();
    assert.equal(detailJson.pairId, pairId);
    assert.ok(detailJson.inbox);
    assert.ok(detailJson.smsNumber);

    // Rotate email to a different high-trust provider
    const rotMailRes = await apiFetch(`${app.url}/api/pairs/${pairId}/rotate-email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(rotMailRes.status, 200);
    const rotMail = await rotMailRes.json();
    assert.notEqual(rotMail.pair.inbox.id, created.inbox.id);
    assert.notEqual(rotMail.pair.inbox.provider, created.inbox.provider);

    // Rotate SMS to the other available US number
    const rotSmsRes = await apiFetch(`${app.url}/api/pairs/${pairId}/rotate-sms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ country: 'US' }),
    });
    assert.equal(rotSmsRes.status, 200);
    const rotSms = await rotSmsRes.json();
    assert.notEqual(rotSms.pair.smsNumber.phoneDigits, created.smsNumber.phoneDigits);

    // Wait on the pair for an OTP arriving via email
    const waitPromise = apiFetch(`${app.url}/api/pairs/${pairId}/wait?hasOtp=true&timeout=5000`);
    setTimeout(async () => {
      mailMock.pushMail(rotMail.pair.inbox.address, {
        externalId: 'pair_mail_1',
        fromAddress: 'verify@partner.com',
        fromName: 'Partner',
        subject: 'Your verification code is 774411',
        text: 'Code: 774411',
        html: '',
        receivedAt: Date.now(),
      });
      await apiFetch(`${app.url}/api/pairs/${pairId}/poll`, { method: 'POST' });
    }, 120);

    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    const waitJson = await waitRes.json();
    assert.equal(waitJson.matched, true);
    assert.equal(waitJson.channel, 'mail');
    assert.equal(waitJson.message.primaryOtp, '774411');

    // Delete entire pair in one call
    const delPair = await apiFetch(`${app.url}/api/pairs/${pairId}`, { method: 'DELETE' });
    assert.equal(delPair.status, 200);
    const afterDel = await apiFetch(`${app.url}/api/pairs/${pairId}`);
    assert.equal(afterDel.status, 404);
  });
});
