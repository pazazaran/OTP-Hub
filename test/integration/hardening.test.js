import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { startHub } from '../../src/index.js';
import { createProviderRegistry } from '../../src/providers/mail/index.js';
import { createSmsProviderRegistry } from '../../src/providers/sms/index.js';
import { createSessionFetch } from '../helpers/session-client.js';

function createHardeningMocks() {
  let mailSeq = 0;
  const mailboxMessages = new Map();
  const smsFeedByDigits = new Map([
    [
      '15550201001',
      [
        {
          externalId: 'hist_h1',
          sender: 'Legacy',
          body: 'Old code 111222',
          ageText: '3h ago',
          receivedAt: Date.now() - 3 * 3600_000,
        },
      ],
    ],
    [
      '15550201002',
      [
        {
          externalId: 'hist_h2',
          sender: 'Legacy2',
          body: 'Old code 333444',
          ageText: '2h ago',
          receivedAt: Date.now() - 2 * 3600_000,
        },
      ],
    ],
  ]);

  const mailA = {
    id: 'mock_mail_a',
    label: 'Mock Mail A',
    description: 'Primary test mail provider',
    trustTier: 'high',
    trustScore: 95,
    supportsCustomPrefix: true,
    supportsDelete: true,
    defaultTtlMinutes: 60,
    async checkHealth() {
      return { ok: true, latencyMs: 1, detail: 'Healthy' };
    },
    async createInbox({ prefix } = {}) {
      mailSeq += 1;
      const address = `${prefix || 'user'}_${mailSeq}@maila.test`;
      mailboxMessages.set(address, []);
      return {
        address,
        providerAccountId: `acc_${mailSeq}`,
        credentials: { address },
        meta: { domain: 'maila.test' },
      };
    },
    async fetchMessages(inbox, known = new Set()) {
      const list = mailboxMessages.get(inbox.address) || [];
      return { expired: false, messages: list.filter((m) => !known.has(m.externalId)) };
    },
  };

  const mailB = {
    ...mailA,
    id: 'mock_mail_b',
    label: 'Mock Mail B',
    async createInbox({ prefix } = {}) {
      mailSeq += 1;
      const address = `${prefix || 'user'}_${mailSeq}@mailb.test`;
      mailboxMessages.set(address, []);
      return {
        address,
        providerAccountId: `acc_${mailSeq}`,
        credentials: { address },
        meta: { domain: 'mailb.test' },
      };
    },
  };

  const catalog = [
    {
      provider: 'mock_sms',
      phoneDigits: '15550201001',
      phoneNumber: '+15550201001',
      displayNumber: '+1 (555) 020-1001',
      country: 'US',
      sourceUrl: 'https://mock.sms/15550201001',
    },
    {
      provider: 'mock_sms',
      phoneDigits: '15550201002',
      phoneNumber: '+15550201002',
      displayNumber: '+1 (555) 020-1002',
      country: 'US',
      sourceUrl: 'https://mock.sms/15550201002',
    },
  ];

  const smsProvider = {
    id: 'mock_sms',
    label: 'Mock SMS',
    description: 'Test SMS provider',
    isPublicShared: true,
    countries: ['US'],
    async checkHealth() {
      return { ok: true, latencyMs: 1, detail: 'Healthy' };
    },
    async fetchCatalog({ country } = {}) {
      return country ? catalog.filter((n) => n.country === country) : catalog;
    },
    async fetchMessages(smsNum) {
      return smsFeedByDigits.get(smsNum.phoneDigits) || [];
    },
  };

  return {
    registry: createProviderRegistry([mailA, mailB]),
    smsRegistry: createSmsProviderRegistry([smsProvider]),
    pushMail(address, msg) {
      const list = mailboxMessages.get(address) || [];
      list.push(msg);
      mailboxMessages.set(address, list);
    },
    pushSms(phoneDigits, msg) {
      const list = smsFeedByDigits.get(phoneDigits) || [];
      list.unshift(msg);
      smsFeedByDigits.set(phoneDigits, list);
    },
  };
}

function assertSecurityHeaders(res) {
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(
    res.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=(), payment=()'
  );
  assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
  const csp = res.headers.get('content-security-policy');
  assert.ok(csp, 'Missing Content-Security-Policy');
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("object-src 'none'"));
}

describe('F1 — Network & Environment Config Hardening', () => {
  it('trims env vars, handles empty PORT fallback, and parses TRUST_PROXY & CORS_ORIGIN safely', () => {
    const keys = [
      'HOST',
      'PORT',
      'TRUST_PROXY',
      'CORS_ORIGIN',
      'SESSION_SECRET',
      'RATE_LIMIT_WINDOW_MS',
      'RATE_LIMIT_PROVISION_MAX',
      'MAX_SSE_PER_IP',
      'MAX_WAIT_PER_SESSION',
      'MAX_ACTIVE_CHANNELS_PER_SESSION',
    ];
    const saved = {};
    for (const k of keys) saved[k] = process.env[k];

    try {
      process.env.HOST = ' 0.0.0.0 ';
      process.env.PORT = '';
      process.env.TRUST_PROXY = 'true';
      process.env.CORS_ORIGIN = ' https://a.test/ , https://b.test , * ';
      process.env.SESSION_SECRET = '   ';
      process.env.RATE_LIMIT_WINDOW_MS = '15000';
      process.env.RATE_LIMIT_PROVISION_MAX = '12';
      process.env.MAX_SSE_PER_IP = '4';
      process.env.MAX_WAIT_PER_SESSION = '3';
      process.env.MAX_ACTIVE_CHANNELS_PER_SESSION = '8';

      const cfg = loadConfig();
      assert.equal(cfg.host, '0.0.0.0');
      assert.equal(cfg.port, 3847);
      assert.equal(cfg.trustProxy, true);
      assert.deepEqual(cfg.corsOrigins, ['https://a.test', 'https://b.test']);
      assert.equal(cfg.sessionSecret, null);
      assert.equal(cfg.rateLimit.windowMs, 15000);
      assert.equal(cfg.rateLimit.provisionMax, 12);
      assert.equal(cfg.rateLimit.maxSsePerIp, 4);
      assert.equal(cfg.rateLimit.maxWaitPerSession, 3);
      assert.equal(cfg.rateLimit.maxActiveChannelsPerSession, 8);

      process.env.HOST = '   ';
      process.env.PORT = '   ';
      process.env.TRUST_PROXY = '0';
      const cfgWhitespace = loadConfig();
      assert.equal(cfgWhitespace.host, '127.0.0.1');
      assert.equal(cfgWhitespace.port, 3847);
      assert.equal(cfgWhitespace.trustProxy, false);

      process.env.PORT = ' 4123 ';
      assert.equal(loadConfig().port, 4123);

      process.env.PORT = '0';
      assert.equal(loadConfig().port, 0);

      process.env.PORT = '70000';
      assert.equal(loadConfig().port, 65535);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it('binds 0.0.0.0 while exposing reachable 127.0.0.1 app.url and boundUrl', async () => {
    const mocks = createHardeningMocks();
    const app = await startHub({
      host: '0.0.0.0',
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });
    try {
      assert.ok(app.url.startsWith('http://127.0.0.1:'));
      assert.ok(app.boundUrl.startsWith('http://0.0.0.0:'));
      const res = await fetch(`${app.url}/api/health`);
      assert.equal(res.status, 200);
    } finally {
      await app.close();
    }
  });
});

describe('F3 — Multi-User Session Isolation & SSE Scoping', () => {
  it('mints/validates cookies & tokens, blocks tampered tokens, and isolates all resources & SSE', async () => {
    const mocks = createHardeningMocks();
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      trustProxy: true,
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });

    try {
      // 1. GET / mints HttpOnly SameSite=Lax cookie; X-Forwarded-Proto: https adds Secure
      const homeHttp = await fetch(`${app.url}/`);
      assert.equal(homeHttp.status, 200);
      const httpCookie = homeHttp.headers.get('set-cookie') || '';
      assert.ok(httpCookie.includes('tmh_sid=ses_'));
      assert.ok(httpCookie.includes('HttpOnly'));
      assert.ok(httpCookie.includes('SameSite=Lax'));
      assert.ok(!httpCookie.includes('; Secure'));

      const homeHttps = await fetch(`${app.url}/`, {
        headers: { 'x-forwarded-proto': 'https' },
      });
      const httpsCookie = homeHttps.headers.get('set-cookie') || '';
      assert.ok(httpsCookie.includes('; Secure'));

      // 2. GET /api/session mints once and reuses via cookie, Bearer, and X-Session-Token
      const clientA = createSessionFetch();
      const s1 = await (await clientA(`${app.url}/api/session`)).json();
      assert.equal(s1.created, true);
      assert.match(s1.sessionId, /^ses_[a-f0-9]+$/);

      const s2 = await (await clientA(`${app.url}/api/session`)).json();
      assert.equal(s2.created, false);
      assert.equal(s2.sessionId, s1.sessionId);

      const sBearer = await (
        await fetch(`${app.url}/api/session`, {
          headers: { authorization: `Bearer ${s1.sessionToken}` },
        })
      ).json();
      assert.equal(sBearer.created, false);
      assert.equal(sBearer.sessionId, s1.sessionId);

      const sHeader = await (
        await fetch(`${app.url}/api/session`, {
          headers: { 'x-session-token': s1.sessionToken },
        })
      ).json();
      assert.equal(sHeader.created, false);
      assert.equal(sHeader.sessionId, s1.sessionId);

      // 3. Tampered tokens never authenticate, never throw 500, and mint a fresh session on minting routes
      for (const badToken of ['ses_deadbeef00000000.0000', 'bad', `${s1.sessionId}.${'0'.repeat(64)}`]) {
        const res = await fetch(`${app.url}/api/session`, {
          headers: { cookie: `tmh_sid=${badToken}` },
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.created, true);
        assert.notEqual(body.sessionId, s1.sessionId);
      }

      // 4. Session A provisions pair, standalone inbox, standalone SMS, messages, and settings
      const clientB = createSessionFetch();
      await clientB(`${app.url}/api/session`);

      const pairA = await (
        await clientA(`${app.url}/api/pairs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ smsCountry: 'US', label: 'A Pair' }),
        })
      ).json();

      const inboxA = await (
        await clientA(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'mock_mail_a', prefix: 'a_solo' }),
        })
      ).json();

      const smsA = await (
        await clientA(`${app.url}/api/sms/numbers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'mock_sms', phoneDigits: '15550201001' }),
        })
      ).json();

      mocks.pushMail(inboxA.inbox.address, {
        externalId: 'a_msg_1',
        fromAddress: 'auth@site.test',
        subject: 'Code 558811',
        text: 'Your code is 558811',
        receivedAt: Date.now(),
      });
      const pollMailA = await (
        await clientA(`${app.url}/api/inboxes/${inboxA.inbox.id}/poll`, { method: 'POST' })
      ).json();
      const msgAId = pollMailA.newMessages[0].id;

      mocks.pushSms(smsA.number.phoneDigits, {
        externalId: 'a_sms_1',
        sender: 'Bank',
        body: 'OTP 771122',
        ageText: 'just now',
        receivedAt: Date.now(),
      });
      const pollSmsA = await (
        await clientA(`${app.url}/api/sms/numbers/${smsA.number.id}/poll`, { method: 'POST' })
      ).json();
      const smsMsgAId = pollSmsA.newMessages[0].id;

      await clientA(`${app.url}/api/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoCopyOtp: true, defaultTtlMinutes: 25 }),
      });

      // 5. Session B & Unauthenticated see empty lists, zeroed stats, and default settings
      for (const fetcher of [clientB, fetch]) {
        assert.deepEqual((await (await fetcher(`${app.url}/api/pairs`)).json()).pairs, []);
        assert.deepEqual((await (await fetcher(`${app.url}/api/inboxes`)).json()).inboxes, []);
        assert.deepEqual((await (await fetcher(`${app.url}/api/sms/numbers`)).json()).numbers, []);
        assert.deepEqual((await (await fetcher(`${app.url}/api/messages`)).json()).messages, []);
        assert.deepEqual((await (await fetcher(`${app.url}/api/sms/messages`)).json()).messages, []);
        const health = await (await fetcher(`${app.url}/api/health`)).json();
        assert.equal(health.stats.totalInboxes, 0);
        assert.equal(health.stats.totalSmsNumbers, 0);
        assert.equal(health.stats.totalMessages, 0);
        const settings = await (await fetcher(`${app.url}/api/settings`)).json();
        assert.equal(settings.settings.autoCopyOtp, false);
        assert.equal(settings.settings.defaultTtlMinutes, 60);
      }

      // 6. Cross-session item access returns 404 everywhere without mutating A's resources
      const crossChecks = [
        clientB(`${app.url}/api/pairs/${pairA.pairId}`),
        clientB(`${app.url}/api/pairs/${pairA.pairId}`, { method: 'DELETE' }),
        clientB(`${app.url}/api/pairs/${pairA.pairId}/poll`, { method: 'POST' }),
        clientB(`${app.url}/api/pairs/${pairA.pairId}/rotate-email`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
        clientB(`${app.url}/api/pairs/${pairA.pairId}/rotate-sms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
        clientB(`${app.url}/api/pairs/${pairA.pairId}/wait?timeout=1000`),
        clientB(`${app.url}/api/inboxes/${inboxA.inbox.id}`),
        clientB(`${app.url}/api/inboxes/${inboxA.inbox.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"label":"hacked"}' }),
        clientB(`${app.url}/api/inboxes/${inboxA.inbox.id}`, { method: 'DELETE' }),
        clientB(`${app.url}/api/inboxes/${inboxA.inbox.id}/poll`, { method: 'POST' }),
        clientB(`${app.url}/api/inboxes/${inboxA.inbox.id}/messages`),
        clientB(`${app.url}/api/inboxes/${inboxA.inbox.id}/wait?timeout=1000`),
        clientB(`${app.url}/api/messages/${msgAId}`),
        clientB(`${app.url}/api/messages/${msgAId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"isRead":true}' }),
        clientB(`${app.url}/api/messages/${msgAId}`, { method: 'DELETE' }),
        clientB(`${app.url}/api/sms/numbers/${smsA.number.id}`),
        clientB(`${app.url}/api/sms/numbers/${smsA.number.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"label":"hacked"}' }),
        clientB(`${app.url}/api/sms/numbers/${smsA.number.id}`, { method: 'DELETE' }),
        clientB(`${app.url}/api/sms/numbers/${smsA.number.id}/poll`, { method: 'POST' }),
        clientB(`${app.url}/api/sms/numbers/${smsA.number.id}/messages`),
        clientB(`${app.url}/api/sms/numbers/${smsA.number.id}/wait?timeout=1000`),
        clientB(`${app.url}/api/sms/messages/${smsMsgAId}`),
        clientB(`${app.url}/api/sms/messages/${smsMsgAId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"isRead":true}' }),
        clientB(`${app.url}/api/sms/messages/${smsMsgAId}`, { method: 'DELETE' }),
      ];
      const crossResponses = await Promise.all(crossChecks);
      for (const r of crossResponses) {
        assert.equal(r.status, 404);
      }

      // A's resources remain intact
      assert.equal((await clientA(`${app.url}/api/pairs/${pairA.pairId}`)).status, 200);
      assert.equal((await clientA(`${app.url}/api/inboxes/${inboxA.inbox.id}`)).status, 200);

      // poll-all for B polls 0 channels
      const pollAllMailB = await (await clientB(`${app.url}/api/inboxes/poll-all`, { method: 'POST' })).json();
      assert.equal(pollAllMailB.polledCount, 0);
      const pollAllSmsB = await (await clientB(`${app.url}/api/sms/numbers/poll-all`, { method: 'POST' })).json();
      assert.equal(pollAllSmsB.polledCount, 0);

      // 7. Session B can claim the same public SMS number without overwriting Session A's pairId
      const smsBRes = await clientB(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_sms', phoneDigits: pairA.smsNumber.phoneDigits }),
      });
      assert.equal(smsBRes.status, 201);
      const smsB = await smsBRes.json();
      assert.notEqual(smsB.number.id, pairA.smsNumber.id);
      const pairADetail = await (await clientA(`${app.url}/api/pairs/${pairA.pairId}`)).json();
      assert.equal(pairADetail.smsNumber.pairId, pairA.pairId);

      // 8. SSE isolation: private events stay within session; providers.checked broadcasts to both
      const sseCtrlA = new AbortController();
      const sseCtrlB = new AbortController();
      const sseResA = await clientA(`${app.url}/api/events`, { signal: sseCtrlA.signal });
      const sseResB = await clientB(`${app.url}/api/events`, { signal: sseCtrlB.signal });
      const readerA = sseResA.body.getReader();
      const readerB = sseResB.body.getReader();
      const dec = new TextDecoder();

      const firstChunkA = dec.decode((await readerA.read()).value, { stream: true });
      const firstChunkB = dec.decode((await readerB.read()).value, { stream: true });
      assert.ok(firstChunkA.includes(s1.sessionId));
      assert.ok(!firstChunkB.includes(s1.sessionId));

      const sseInboxA = await (
        await clientA(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'mock_mail_a', prefix: 'sse_only_a' }),
        })
      ).json();
      mocks.pushMail(sseInboxA.inbox.address, {
        externalId: 'sse_mail_1',
        fromAddress: 'a@test.dev',
        subject: 'SSE OTP 314159',
        text: 'Code 314159',
        receivedAt: Date.now(),
      });
      await clientA(`${app.url}/api/inboxes/${sseInboxA.inbox.id}/poll`, { method: 'POST' });

      // Broadcast public event so readerB receives a frame too
      await clientA(`${app.url}/api/providers/check`, { method: 'POST' });

      let textA = firstChunkA;
      for (let i = 0; i < 6; i += 1) {
        const { value, done } = await readerA.read();
        if (done) break;
        textA += dec.decode(value, { stream: true });
        if (textA.includes('event: providers.checked') && textA.includes('314159')) break;
      }

      let textB = firstChunkB;
      for (let i = 0; i < 4; i += 1) {
        const { value, done } = await readerB.read();
        if (done) break;
        textB += dec.decode(value, { stream: true });
        if (textB.includes('event: providers.checked')) break;
      }

      sseCtrlA.abort();
      sseCtrlB.abort();

      assert.ok(textA.includes('event: inbox.created'));
      assert.ok(textA.includes('event: message.received'));
      assert.ok(textA.includes('314159'));
      assert.ok(textA.includes('event: providers.checked'));

      assert.ok(textB.includes('event: providers.checked'));
      assert.ok(!textB.includes('sse_only_a'));
      assert.ok(!textB.includes('314159'));
      assert.ok(!textB.includes('event: inbox.created'));
    } finally {
      await app.close();
    }
  });
});

describe('F4 — Rate Limiting, Concurrency Caps, Security Headers, CORS, Favicon & Input Guards', () => {
  it('enforces provisioning, probe, and general API rate limits with 429 headers and trustProxy IP extraction', async () => {
    const mocks = createHardeningMocks();
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      trustProxy: false,
      rateLimit: {
        windowMs: 60_000,
        provisionMax: 2,
        probeMax: 2,
        apiMax: 12,
      },
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });

    try {
      const client = createSessionFetch();
      // Provisioning tier: 2 allowed, 3rd returns 429
      for (let i = 0; i < 2; i += 1) {
        const r = await client(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i + 1}` },
          body: '{"provider":"mock_mail_a"}',
        });
        assert.equal(r.status, 201);
      }
      // Even with a different X-Forwarded-For, trustProxy=false ignores spoofed header
      const r3 = await client(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.99' },
        body: '{"provider":"mock_mail_a"}',
      });
      assert.equal(r3.status, 429);
      assert.ok(Number(r3.headers.get('retry-after')) >= 1);
      assert.equal(r3.headers.get('x-ratelimit-limit'), '2');
      assert.equal(r3.headers.get('x-ratelimit-remaining'), '0');
      assert.ok(r3.headers.get('x-ratelimit-reset'));
      assertSecurityHeaders(r3);
      const r3Json = await r3.json();
      assert.equal(r3Json.rateLimited, true);
      assert.ok(r3Json.retryAfterMs > 0);

      // Probe tier: 2 allowed, 3rd returns 429
      assert.equal((await client(`${app.url}/api/providers/check`, { method: 'POST' })).status, 200);
      assert.equal((await client(`${app.url}/api/sms/catalog?force=true`)).status, 200);
      assert.equal((await client(`${app.url}/api/inboxes/poll-all`, { method: 'POST' })).status, 429);

      // General API tier exhausts at apiMax=12
      let hit429 = false;
      for (let i = 0; i < 15; i += 1) {
        const res = await fetch(`${app.url}/api/health`);
        if (res.status === 429) {
          hit429 = true;
          break;
        }
      }
      assert.equal(hit429, true);
    } finally {
      await app.close();
    }

    // Verify proxyMode: 'cloudflare' respects CF-Connecting-IP / X-Forwarded-For as distinct buckets
    const appProxy = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      trustProxy: true,
      proxyMode: 'cloudflare',
      rateLimit: { windowMs: 60_000, apiMax: 2 },
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });
    try {
      assert.equal((await fetch(`${appProxy.url}/api/health`, { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status, 200);
      assert.equal((await fetch(`${appProxy.url}/api/health`, { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status, 200);
      assert.equal((await fetch(`${appProxy.url}/api/health`, { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status, 429);
      assert.equal((await fetch(`${appProxy.url}/api/health`, { headers: { 'cf-connecting-ip': '203.0.113.2' } })).status, 200);
    } finally {
      await appProxy.close();
    }
  });

  it('enforces SSE per-IP cap, /wait concurrency cap, and active channels cap (allowing rotation)', async () => {
    const mocks = createHardeningMocks();
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      rateLimit: {
        windowMs: 60_000,
        provisionMax: 50,
        apiMax: 200,
        maxSsePerIp: 2,
        maxWaitPerSession: 2,
        maxActiveChannelsPerSession: 2,
      },
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });

    try {
      const client = createSessionFetch();
      await client(`${app.url}/api/session`);

      // SSE cap = 2
      const sse1Ctrl = new AbortController();
      const sse2Ctrl = new AbortController();
      const sse1 = await client(`${app.url}/api/events`, { signal: sse1Ctrl.signal });
      const sse2 = await client(`${app.url}/api/events`, { signal: sse2Ctrl.signal });
      assert.equal(sse1.status, 200);
      assertSecurityHeaders(sse1);
      assert.equal(sse2.status, 200);

      const sse3 = await client(`${app.url}/api/events`);
      assert.equal(sse3.status, 429);

      sse1Ctrl.abort();
      await new Promise((r) => setTimeout(r, 40));
      const sse4Ctrl = new AbortController();
      const sse4 = await client(`${app.url}/api/events`, { signal: sse4Ctrl.signal });
      assert.equal(sse4.status, 200);
      sse2Ctrl.abort();
      sse4Ctrl.abort();

      // Active channels cap = 2: 1 pair consumes 2 channels
      const pairRes = await client(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ smsCountry: 'US' }),
      });
      assert.equal(pairRes.status, 201);
      const pair = await pairRes.json();

      // Next new inbox fails active-channel cap with 429
      const overCap = await client(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"provider":"mock_mail_a"}',
      });
      assert.equal(overCap.status, 429);

      // Pair rotation still succeeds (net delta 0)
      const rotRes = await client(`${app.url}/api/pairs/${pair.pairId}/rotate-email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(rotRes.status, 200);
      const rotJson = await rotRes.json();

      // /wait concurrency cap = 2
      const w1Ctrl = new AbortController();
      const w2Ctrl = new AbortController();
      const w1 = client(`${app.url}/api/inboxes/${rotJson.pair.inbox.id}/wait?timeout=5000`, { signal: w1Ctrl.signal }).catch(() => null);
      const w2 = client(`${app.url}/api/inboxes/${rotJson.pair.inbox.id}/wait?timeout=5000`, { signal: w2Ctrl.signal }).catch(() => null);
      await new Promise((r) => setTimeout(r, 40));

      const w3 = await client(`${app.url}/api/inboxes/${rotJson.pair.inbox.id}/wait?timeout=1000`);
      assert.equal(w3.status, 429);

      w1Ctrl.abort();
      w2Ctrl.abort();
      await Promise.all([w1, w2]);
      await new Promise((r) => setTimeout(r, 40));

      // Wait slot freed after abort
      const w4Ctrl = new AbortController();
      const w4 = client(`${app.url}/api/inboxes/${rotJson.pair.inbox.id}/wait?timeout=1000`, { signal: w4Ctrl.signal });
      const w4Res = await w4;
      assert.equal(w4Res.status, 408);

      // Deleting pair frees active channel capacity
      assert.equal((await client(`${app.url}/api/pairs/${pair.pairId}`, { method: 'DELETE' })).status, 200);
      const newInbox = await client(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"provider":"mock_mail_a"}',
      });
      assert.equal(newInbox.status, 201);
    } finally {
      await app.close();
    }
  });

  it('applies security headers, strict non-wildcard CORS with Vary merge, /favicon.ico, and input guards', async () => {
    const mocks = createHardeningMocks();
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      corsOrigin: 'https://allowed.example, *',
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });

    try {
      // Security headers across HTML, API, 404, favicon
      const home = await fetch(`${app.url}/`, { headers: { 'accept-encoding': 'gzip' } });
      assert.equal(home.status, 200);
      assertSecurityHeaders(home);
      const varyHome = home.headers.get('vary') || '';
      assert.ok(varyHome.includes('Origin'));
      assert.ok(varyHome.includes('Accept-Encoding'));
      assert.equal(home.headers.get('access-control-allow-origin'), null);

      const health = await fetch(`${app.url}/api/health`);
      assertSecurityHeaders(health);

      const notFound = await fetch(`${app.url}/api/does-not-exist`);
      assert.equal(notFound.status, 404);
      assertSecurityHeaders(notFound);

      // CORS disallowed vs allowed
      const evilCors = await fetch(`${app.url}/api/health`, {
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(evilCors.headers.get('access-control-allow-origin'), null);

      const okCors = await fetch(`${app.url}/api/health`, {
        headers: { origin: 'https://allowed.example', 'accept-encoding': 'gzip' },
      });
      assert.equal(okCors.headers.get('access-control-allow-origin'), 'https://allowed.example');
      assert.equal(okCors.headers.get('access-control-allow-credentials'), 'true');
      assert.ok((okCors.headers.get('vary') || '').includes('Origin'));

      // /favicon.ico returns 200 or 204 (never 404)
      const fav = await fetch(`${app.url}/favicon.ico`);
      assert.ok(fav.status === 200 || fav.status === 204);
      assertSecurityHeaders(fav);

      // Input guards: malformed URI param -> 400, non-object JSON bodies -> 400
      const badUri = await fetch(`${app.url}/api/inboxes/%E0%A4%A`);
      assert.equal(badUri.status, 400);

      for (const rawBody of ['null', '[1,2]', '"str"', '123', '{invalid']) {
        const badJson = await fetch(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: rawBody,
        });
        assert.equal(badJson.status, 400, `Expected 400 for body ${rawBody}`);
      }
    } finally {
      await app.close();
    }
  });

  it('returns 413 cleanly on oversized JSON bodies (1 MiB boundary, multi-MB fetch, Keep-Alive chunked, flood termination)', async () => {
    const mocks = createHardeningMocks();
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      rateLimit: {
        windowMs: 60_000,
        provisionMax: 100,
        probeMax: 100,
        apiMax: 200,
      },
      registry: mocks.registry,
      smsRegistry: mocks.smsRegistry,
    });

    try {
      const client = createSessionFetch();
      const prefix = '{"subject":"boundary","text":"';
      const suffix = '"}';
      const exactBody = prefix + 'x'.repeat(1024 * 1024 - prefix.length - suffix.length) + suffix;
      assert.equal(Buffer.byteLength(exactBody, 'utf8'), 1024 * 1024);

      const exactRes = await client(`${app.url}/api/extract`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: exactBody,
      });
      assert.equal(exactRes.status, 200);
      assertSecurityHeaders(exactRes);

      const overOneByteBody = prefix + 'x'.repeat(1024 * 1024 + 1 - prefix.length - suffix.length) + suffix;
      assert.equal(Buffer.byteLength(overOneByteBody, 'utf8'), 1024 * 1024 + 1);

      const overRes = await client(`${app.url}/api/extract`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: overOneByteBody,
      });
      assert.equal(overRes.status, 413);
      assertSecurityHeaders(overRes);
      const overJson = await overRes.json();
      assert.equal(overJson.error, 'Request body too large');

      // Multi-MB fetch payloads (1.2 MB and 5 MB)
      for (const size of [1_200_000, 5_000_000]) {
        const bigRes = await client(`${app.url}/api/extract`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ subject: 'big', text: 'x'.repeat(size) }),
        });
        assert.equal(bigRes.status, 413);
        assertSecurityHeaders(bigRes);
        const bigJson = await bigRes.json();
        assert.equal(bigJson.error, 'Request body too large');
      }

      const postFetchHealth = await client(`${app.url}/api/health`);
      assert.equal(postFetchHealth.status, 200);

      // Chunked Transfer-Encoding (> 1 MiB, no Content-Length) over Keep-Alive socket reuse
      const parsedUrl = new URL(app.url);
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      try {
        const chunkedResult = await new Promise((resolve, reject) => {
          const req = http.request(
            {
              hostname: parsedUrl.hostname,
              port: Number(parsedUrl.port),
              path: '/api/extract',
              method: 'POST',
              agent,
              headers: {
                'content-type': 'application/json',
                'transfer-encoding': 'chunked',
              },
            },
            (res) => {
              const bufs = [];
              res.on('data', (d) => bufs.push(d));
              res.on('end', () => {
                resolve({
                  status: res.statusCode,
                  body: JSON.parse(Buffer.concat(bufs).toString('utf8')),
                });
              });
            }
          );
          req.on('error', reject);
          req.write('{"subject":"chunked","text":"');
          const chunk = 'y'.repeat(256 * 1024);
          for (let i = 0; i < 6; i += 1) {
            req.write(chunk);
          }
          req.end('"}');
        });
        assert.equal(chunkedResult.status, 413);
        assert.equal(chunkedResult.body.error, 'Request body too large');

        const reusedHealth = await new Promise((resolve, reject) => {
          const req = http.request(
            {
              hostname: parsedUrl.hostname,
              port: Number(parsedUrl.port),
              path: '/api/health',
              method: 'GET',
              agent,
            },
            (res) => {
              const bufs = [];
              res.on('data', (d) => bufs.push(d));
              res.on('end', () => {
                resolve({
                  status: res.statusCode,
                  reusedSocket: req.reusedSocket,
                });
              });
            }
          );
          req.on('error', reject);
          req.end();
        });
        assert.equal(reusedHealth.status, 200);
        assert.equal(reusedHealth.reusedSocket, true);
      } finally {
        agent.destroy();
      }

      // Abusive raw socket flood (> 32 MiB) receives 413 and is terminated by server
      const floodResult = await new Promise((resolve, reject) => {
        const socket = net.createConnection(
          { host: parsedUrl.hostname, port: Number(parsedUrl.port) },
          () => {
            socket.write(
              `POST /api/extract HTTP/1.1\r\nHost: ${parsedUrl.host}\r\nContent-Type: application/json\r\nContent-Length: 200000000\r\n\r\n`
            );
            const floodChunk = Buffer.alloc(1024 * 1024, 0x78);
            let sent = 0;
            const pump = () => {
              if (socket.destroyed || sent >= 40 * 1024 * 1024) return;
              while (sent < 40 * 1024 * 1024 && !socket.destroyed) {
                sent += floodChunk.length;
                if (!socket.write(floodChunk)) {
                  socket.once('drain', pump);
                  return;
                }
              }
            };
            pump();
          }
        );

        let responseText = '';
        let closed = false;
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error('Abusive flood socket was not closed by server in time'));
        }, 5000);

        socket.on('data', (chunk) => {
          responseText += chunk.toString('utf8');
        });
        socket.on('error', () => {
          // Expected ECONNRESET/EPIPE when server destroys abusive socket past 32 MiB
        });
        socket.on('close', () => {
          if (closed) return;
          closed = true;
          clearTimeout(timer);
          resolve({ responseText, closed: true });
        });
      });

      assert.equal(floodResult.closed, true);
      assert.ok(floodResult.responseText.startsWith('HTTP/1.1 413'));

      const postFloodHealth = await client(`${app.url}/api/health`);
      assert.equal(postFloodHealth.status, 200);
    } finally {
      await app.close();
    }
  });
});
