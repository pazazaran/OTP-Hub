import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';

import { loadConfig } from '../../src/config.js';
import { HubDatabase } from '../../src/db/database.js';
import { startHub } from '../../src/index.js';
import { guerrillamailProvider } from '../../src/providers/mail/guerrillamail.js';
import { parseAddressHeader, ProviderError } from '../../src/providers/mail/helpers.js';
import { maildropProvider } from '../../src/providers/mail/maildrop.js';
import { mailtmProvider } from '../../src/providers/mail/mailtm.js';
import { tempmailIoProvider } from '../../src/providers/mail/tempmail-io.js';
import { tempmailLolProvider } from '../../src/providers/mail/tempmail-lol.js';
import { createApp } from '../../src/server/app.js';
import { createRateLimiter, normalizeIp, sendRateLimitError } from '../../src/server/rate-limit.js';
import { writeCompressedResponse } from '../../src/server/respond.js';
import { createSessionManager, signSessionId, verifySessionToken } from '../../src/server/session.js';
import { HubEvents } from '../../src/services/events.js';
import { extractArtifacts } from '../../src/services/extractor.js';
import { HubService } from '../../src/services/hub-service.js';
import { InboxPoller } from '../../src/services/poller.js';
import { SmsPoller } from '../../src/services/sms-poller.js';
import { SmsService } from '../../src/services/sms-service.js';
import { anonymsmsProvider } from '../../src/providers/sms/anonymsms.js';
import { fetchHtml, SmsProviderError } from '../../src/providers/sms/helpers.js';
import { createSmsProviderRegistry } from '../../src/providers/sms/index.js';
import { smsonlineProvider } from '../../src/providers/sms/sms-online.js';
import { fetchJson, parseRetryAfterMs } from '../../src/utils/http.js';
import { extractBodyFromRawRfc822, sanitizeEmailHtml } from '../../src/utils/mime.js';
import { generatePassword, sanitizePrefix } from '../../src/utils/random.js';
import { findBrowserBinary, launchCdpSession } from '../helpers/cdp-client.js';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function makeTestMailRegistry({ delayMs = 0, failCreate = false } = {}) {
  let seq = 0;
  let shouldFailCreate = Boolean(failCreate);
  const messagesByAddr = new Map();
  const deletedInboxes = [];
  const deletedMessages = [];

  const prov = {
    id: 'mock_mail',
    label: 'Mock Mail',
    trustTier: 'high',
    trustScore: 95,
    supportsCustomPrefix: true,
    supportsDelete: true,
    defaultTtlMinutes: 60,
    getDomainCount: () => 2,
    async checkHealth() {
      return { ok: !shouldFailCreate, latencyMs: 1, detail: 'ok' };
    },
    async createInbox({ prefix } = {}) {
      if (delayMs > 0) await sleep(delayMs);
      if (shouldFailCreate) {
        throw new ProviderError('mock_mail', 'Mail down', { status: 503 });
      }
      seq += 1;
      const addr = `${prefix || 'u'}${seq}@mock.example.com`;
      messagesByAddr.set(addr, []);
      return {
        address: addr,
        providerAccountId: `acc_${seq}`,
        credentials: { token: `tok_${seq}` },
        meta: { domain: 'mock.example.com', trustTier: 'high', trustScore: 95 },
      };
    },
    async fetchMessages(inbox) {
      return { expired: false, messages: messagesByAddr.get(inbox.address) || [] };
    },
    async deleteInbox(inbox) {
      deletedInboxes.push(inbox.id);
      return true;
    },
    async deleteMessage(inbox, externalId) {
      deletedMessages.push({ inboxId: inbox.id, externalId });
      return true;
    },
  };

  return {
    setFailCreate(val) {
      shouldFailCreate = Boolean(val);
    },
    pushMessage(address, msg) {
      if (!messagesByAddr.has(address)) messagesByAddr.set(address, []);
      messagesByAddr.get(address).push(msg);
    },
    deletedInboxes,
    deletedMessages,
    get: (id) => (id === 'mock_mail' ? prov : null),
    isInCooldown: () => false,
    markRateLimited: () => {},
    markDegraded: () => {},
    recordSuccess: () => {},
    getDomainCount: () => 2,
    warmDomains: async () => 2,
    checkAllHealth: async () => [await prov.checkHealth()],
    listProviders: () => [
      {
        id: prov.id,
        label: prov.label,
        trustTier: prov.trustTier,
        trustScore: prov.trustScore,
        domainCount: 2,
        inCooldown: false,
        cooldownUntil: null,
        health: { id: prov.id, ok: !shouldFailCreate, latencyMs: 1, detail: 'ok', checkedAt: Date.now() },
      },
    ],
    async createInboxWithFailover({ prefix } = {}) {
      const result = await prov.createInbox({ prefix });
      return {
        providerId: 'mock_mail',
        result,
        fallbackUsed: false,
        attempts: [{ providerId: 'mock_mail', ok: true }],
      };
    },
  };
}

function makeTestSmsRegistry({ delayMs = 0, fetchMessagesDelayMs = 0, numbers = null } = {}) {
  const catalog = numbers || [
    {
      provider: 'mock_sms',
      phoneDigits: '15550001001',
      phoneNumber: '+15550001001',
      displayNumber: '+1 (555) 000-1001',
      country: 'US',
      sourceUrl: 'https://mock.sms/1001',
    },
    {
      provider: 'mock_sms',
      phoneDigits: '15550001002',
      phoneNumber: '+15550001002',
      displayNumber: '+1 (555) 000-1002',
      country: 'US',
      sourceUrl: 'https://mock.sms/1002',
    },
    {
      provider: 'mock_sms',
      phoneDigits: '15550001003',
      phoneNumber: '+15550001003',
      displayNumber: '+1 (555) 000-1003',
      country: 'US',
      sourceUrl: 'https://mock.sms/1003',
    },
    {
      provider: 'mock_sms',
      phoneDigits: '15550001004',
      phoneNumber: '+15550001004',
      displayNumber: '+1 (555) 000-1004',
      country: 'US',
      sourceUrl: 'https://mock.sms/1004',
    },
  ];
  const msgsByDigits = new Map();

  const prov = {
    id: 'mock_sms',
    label: 'Mock SMS',
    countries: ['US'],
    isPublicShared: true,
    async checkHealth() {
      return { ok: true, latencyMs: 1, detail: 'ok' };
    },
    async fetchCatalog() {
      if (delayMs > 0) await sleep(delayMs);
      return catalog;
    },
    async fetchMessages(num) {
      if (fetchMessagesDelayMs > 0) await sleep(fetchMessagesDelayMs);
      return msgsByDigits.get(num.phoneDigits) || [];
    },
  };

  const inner = createSmsProviderRegistry([prov]);
  let failPick = false;
  return {
    ...inner,
    setFailPick(val) {
      failPick = Boolean(val);
    },
    async pickNumberWithFailover(...args) {
      if (failPick) {
        if (fetchMessagesDelayMs > 0) await sleep(fetchMessagesDelayMs);
        throw new SmsProviderError('mock_sms', 'SMS down', { status: 503 });
      }
      return inner.pickNumberWithFailover(...args);
    },
    pushSms(phoneDigits, msg) {
      if (!msgsByDigits.has(phoneDigits)) msgsByDigits.set(phoneDigits, []);
      msgsByDigits.get(phoneDigits).push(msg);
    },
  };
}

async function createSessionHeaders(baseUrl) {
  const r = await fetch(`${baseUrl}/api/session`);
  assert.equal(r.status, 200);
  const data = await r.json();
  return {
    sessionId: data.sessionId,
    sessionToken: data.sessionToken,
    headers: { 'x-session-token': data.sessionToken },
  };
}

function makeTempDir(prefix = 'tmh-t5-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ============================================================================
// 1. Partition A Bug Regressions (A1 - A9)
// ============================================================================

describe('Tier 5 — Partition A Bug Regressions (A1–A9)', () => {
  it('A1: prevents TOCTOU race bypassing maxActiveChannelsPerSession on /api/inboxes, /api/pairs, and /api/sms/numbers', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry({ delayMs: 40 }),
      smsRegistry: makeTestSmsRegistry({ delayMs: 40 }),
      rateLimit: { maxActiveChannelsPerSession: 2, provisionMax: 100, apiMax: 500 },
    });

    try {
      // 1) 5 concurrent POST /api/inboxes -> max 2 created
      const sMail = await createSessionHeaders(app.url);
      const mailReqs = Array.from({ length: 5 }, (_, i) =>
        fetch(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { ...sMail.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ prefix: `race${i}` }),
        })
      );
      const mailRes = await Promise.all(mailReqs);
      const mailStatuses = mailRes.map((r) => r.status).sort();
      assert.deepEqual(mailStatuses, [201, 201, 429, 429, 429]);
      assert.equal(app.db.countActiveChannels(sMail.sessionId).total, 2);

      // 2) 2 concurrent POST /api/pairs (delta=2 each) -> max 1 pair created (2 channels)
      const sPair = await createSessionHeaders(app.url);
      const pairRes = await Promise.all([
        fetch(`${app.url}/api/pairs`, {
          method: 'POST',
          headers: { ...sPair.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ label: 'p1' }),
        }),
        fetch(`${app.url}/api/pairs`, {
          method: 'POST',
          headers: { ...sPair.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ label: 'p2' }),
        }),
      ]);
      const pairStatuses = pairRes.map((r) => r.status).sort();
      assert.deepEqual(pairStatuses, [201, 429]);
      assert.equal(app.db.countActiveChannels(sPair.sessionId).total, 2);

      // 3) 3 concurrent POST /api/sms/numbers -> max 2 created; re-claim active succeeds (200), paused at cap blocked (429)
      const sSms = await createSessionHeaders(app.url);
      const smsRes = await Promise.all(
        [0, 1, 2].map(() =>
          fetch(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { ...sSms.headers, 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
        )
      );
      const smsStatuses = smsRes.map((r) => r.status).sort();
      assert.deepEqual(smsStatuses, [201, 201, 429]);
      assert.equal(app.db.countActiveChannels(sSms.sessionId).total, 2);

      const claimedPayloads = await Promise.all(
        smsRes.filter((r) => r.status === 201).map((r) => r.json())
      );
      const firstNum = claimedPayloads[0].number;

      // Re-claim already active number at cap -> 200 alreadyClaimed: true
      const reclaimActive = await fetch(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { ...sSms.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ provider: firstNum.provider, phoneDigits: firstNum.phoneDigits }),
      });
      assert.equal(reclaimActive.status, 200);
      const reclaimJson = await reclaimActive.json();
      assert.equal(reclaimJson.alreadyClaimed, true);

      // Pause firstNum, fill remaining slot to cap (2), then try re-claiming paused -> 429
      await fetch(`${app.url}/api/sms/numbers/${firstNum.id}`, {
        method: 'PATCH',
        headers: { ...sSms.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'paused', autoPoll: false }),
      });
      const fillSlot = await fetch(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { ...sSms.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ prefix: 'capfill' }),
      });
      assert.equal(fillSlot.status, 201);

      const reclaimPaused = await fetch(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { ...sSms.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ provider: firstNum.provider, phoneDigits: firstNum.phoneDigits }),
      });
      assert.equal(reclaimPaused.status, 429);
    } finally {
      await app.close();
    }
  });

  it('A2: rejects/normalizes non-integer and NaN limit params without SQLite datatype mismatch 500', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
    });

    try {
      const s = await createSessionHeaders(app.url);
      const pairRes = await fetch(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { ...s.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(pairRes.status, 201);
      const pair = await pairRes.json();

      for (const badLimit of ['abc', '1.5', 'NaN', 'Infinity', '-10', '0', '99999']) {
        assert.doesNotThrow(() => app.db.listMessages({ sessionId: s.sessionId, limit: badLimit }));
        assert.doesNotThrow(() => app.db.listSmsMessages({ sessionId: s.sessionId, limit: badLimit }));

        for (const ep of [
          `/api/messages?limit=${encodeURIComponent(badLimit)}`,
          `/api/inboxes/${pair.inbox.id}/messages?limit=${encodeURIComponent(badLimit)}`,
          `/api/sms/messages?limit=${encodeURIComponent(badLimit)}`,
          `/api/sms/numbers/${pair.smsNumber.id}/messages?limit=${encodeURIComponent(badLimit)}`,
        ]) {
          const r = await fetch(`${app.url}${ep}`, { headers: s.headers });
          assert.equal(r.status, 200, `Expected 200 for ${ep}, got ${r.status}`);
        }
      }
    } finally {
      await app.close();
    }
  });

  it('A3: app.close() resolves promptly while /wait long-poll requests are active', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
    });

    const s = await createSessionHeaders(app.url);
    const pair = await (
      await fetch(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { ...s.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json();

    const waitMailP = fetch(`${app.url}/api/inboxes/${pair.inbox.id}/wait?timeout=15000`, {
      headers: s.headers,
    });
    const waitSmsP = fetch(`${app.url}/api/sms/numbers/${pair.smsNumber.id}/wait?timeout=15000`, {
      headers: s.headers,
    });
    const waitPairP = fetch(`${app.url}/api/pairs/${pair.pairId}/wait?timeout=15000`, {
      headers: s.headers,
    });

    await sleep(60);
    const t0 = Date.now();
    await Promise.race([
      app.close(),
      sleep(2000).then(() => {
        throw new Error('app.close() hung past 2000ms during active /wait');
      }),
    ]);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 1500, `Expected prompt shutdown, took ${elapsed}ms`);

    const responses = await Promise.allSettled([waitMailP, waitSmsP, waitPairP]);
    for (const r of responses) {
      if (r.status === 'fulfilled') {
        assert.equal(r.value.status, 503);
      }
    }
  });

  it('A4: startHub() closes SQLite handle and timers when server.listen() fails with EADDRINUSE', async () => {
    const tmpDir = makeTempDir('tmh-a4-');
    const blocker = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
    });

    try {
      const dbFile = path.join(tmpDir, 'leak-test.sqlite');
      await assert.rejects(
        startHub({
          host: '127.0.0.1',
          port: blocker.port,
          dbPath: dbFile,
          autoWarm: false,
          registry: makeTestMailRegistry(),
          smsRegistry: makeTestSmsRegistry(),
        }),
        (err) => err?.code === 'EADDRINUSE'
      );

      // Must succeed immediately on Windows without EBUSY
      rmDirSafe(tmpDir);
      assert.equal(fs.existsSync(tmpDir), false);
    } finally {
      await blocker.close();
      if (fs.existsSync(tmpDir)) rmDirSafe(tmpDir);
    }
  });

  it('A5: brackets IPv6 host URLs (::1) in startHub() and handles HTTP/1.0 requests without Host header', async (t) => {
    let app;
    try {
      app = await startHub({
        host: '::1',
        port: 0,
        dbPath: ':memory:',
        autoWarm: false,
        registry: makeTestMailRegistry(),
        smsRegistry: makeTestSmsRegistry(),
      });
    } catch (err) {
      if (err?.code === 'EADDRNOTAVAIL' || err?.code === 'EAFNOSUPPORT') {
        t.skip(`IPv6 loopback unavailable: ${err.code}`);
        return;
      }
      throw err;
    }

    try {
      assert.ok(app.url.startsWith('http://[::1]:'), `Unexpected url: ${app.url}`);
      const parsed = new URL(app.url);
      assert.equal(parsed.hostname, '[::1]');
      assert.equal(app.boundUrl, app.url);

      const rawResponse = await new Promise((resolve, reject) => {
        const sock = net.connect({ host: '::1', port: app.port }, () => {
          sock.write('GET /api/health HTTP/1.0\r\n\r\n');
        });
        let chunks = '';
        sock.setEncoding('utf8');
        sock.on('data', (d) => {
          chunks += d;
        });
        sock.on('end', () => resolve(chunks));
        sock.on('error', reject);
      });
      assert.match(rawResponse, /^HTTP\/1\.[01] 200 OK/);
      assert.match(rawResponse, /"ok":true/);
    } finally {
      await app.close();
    }
  });

  it('A6: writeCompressedResponse and sendRateLimitError guard res.headersSent, and createApp catches async errors', async () => {
    const req = { method: 'GET', headers: { 'accept-encoding': 'gzip' } };
    const sentRes = {
      req,
      writableEnded: false,
      headersSent: true,
      getHeader: () => undefined,
      setHeader() {
        throw new Error('Should not call setHeader when headersSent=true');
      },
      writeHead() {
        throw new Error('ERR_HTTP_HEADERS_SENT');
      },
      end() {
        throw new Error('Should not call end when headersSent=true');
      },
    };

    assert.doesNotThrow(() => writeCompressedResponse(req, sentRes, 200, { 'content-type': 'text/plain' }, 'hi'));
    assert.doesNotThrow(() => sendRateLimitError(sentRes, { limit: 1, retryAfterMs: 1000 }));

    const cfg = loadConfig({ dbPath: ':memory:' });
    const db = new HubDatabase(':memory:');
    const registry = makeTestMailRegistry();
    const smsRegistry = makeTestSmsRegistry();
    const events = new HubEvents();
    const poller = new InboxPoller({ db, registry, events, config: cfg });
    const smsPoller = new SmsPoller({ db, smsRegistry, events, config: cfg });
    const hub = new HubService({ config: cfg, db, registry, events, poller });
    const smsService = new SmsService({ config: cfg, db, smsRegistry, events, smsPoller, hub });
    const throwingSession = {
      resolve() {
        throw new Error('Simulated unexpected async/sync crash');
      },
      ensure() {
        throw new Error('Simulated unexpected async/sync crash');
      },
    };
    const rateLimiter = createRateLimiter({ enabled: false });
    const server = createApp({
      config: cfg,
      db,
      registry,
      smsRegistry,
      events,
      poller,
      smsPoller,
      hub,
      smsService,
      session: throwingSession,
      rateLimiter,
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address();
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.match(body.error, /Simulated unexpected/);
    } finally {
      events.closeAll();
      rateLimiter.close();
      await new Promise((r) => {
        server.close(() => r());
        server.closeIdleConnections?.();
      });
      db.close();
    }
  });

  it('A7: repairs corrupted or short settings.session_secret rows persistently across restarts', () => {
    const tmpDir = makeTempDir('tmh-a7-');
    try {
      for (const badVal of ['"too_short"', '{corrupt_json', '12345']) {
        const dbPath = path.join(tmpDir, `${Math.random().toString(36).slice(2)}.sqlite`);
        const db1 = new HubDatabase(dbPath);
        db1.db
          .prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)')
          .run('session_secret', badVal);
        const s1 = db1.getOrCreateSessionSecret();
        assert.equal(typeof s1, 'string');
        assert.ok(s1.length >= 32);
        db1.close();

        const db2 = new HubDatabase(dbPath);
        const s2 = db2.getOrCreateSessionSecret();
        assert.equal(s2, s1);
        db2.close();
      }
    } finally {
      rmDirSafe(tmpDir);
    }
  });

  it('A8a: app.close() resolves promptly while a raw TCP socket has an active stalled mid-body POST open', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
    });

    let sock = null;
    try {
      let responseText = '';
      let sockClosed = false;
      const closedPromise = new Promise((resolve) => {
        sock = net.connect({ host: '127.0.0.1', port: app.port }, () => {
          sock.write(
            `POST /api/extract HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nContent-Length: 1000\r\nContent-Type: application/json\r\n\r\n{"a":`
          );
        });
        sock.setEncoding('utf8');
        sock.on('data', (chunk) => {
          responseText += chunk;
        });
        sock.on('error', () => {});
        sock.on('close', () => {
          sockClosed = true;
          resolve();
        });
      });

      await sleep(50);
      const t0 = Date.now();
      await Promise.race([
        app.close(),
        sleep(1000).then(() => {
          throw new Error('app.close() hung past 1000ms during stalled mid-body POST');
        }),
      ]);
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 800, `Expected prompt shutdown under 800ms, took ${elapsed}ms`);

      await Promise.race([closedPromise, sleep(500)]);
      assert.equal(sockClosed, true, 'Stalled client socket must close on shutdown');
      assert.match(responseText, /^HTTP\/1\.1 503 /);
      assert.match(responseText, /connection:\s*close/i);
      assert.match(responseText, /Server shutting down/);
    } finally {
      if (sock && !sock.destroyed) sock.destroy();
      await app.close();
    }
  });

  it('A8b: stalled body-read timeout returns 408 and closes stalled socket cleanly without blocking healthy traffic', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      bodyReadTimeoutMs: 100,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
    });

    let sock = null;
    try {
      const normalRes = await fetch(`${app.url}/api/extract`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subject: 'Fast', text: 'Code 123456' }),
      });
      assert.equal(normalRes.status, 200);

      const t0 = Date.now();
      const result = await new Promise((resolve, reject) => {
        let responseText = '';
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          sock?.destroy();
          reject(new Error('Stalled POST socket did not receive 408 and close within 500ms'));
        }, 500);

        sock = net.connect({ host: '127.0.0.1', port: app.port }, () => {
          sock.write(
            `POST /api/extract HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nContent-Length: 1000\r\nContent-Type: application/json\r\n\r\n{"a":`
          );
        });
        sock.setEncoding('utf8');
        sock.on('data', (chunk) => {
          responseText += chunk;
        });
        sock.on('error', () => {});
        sock.on('close', () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ responseText, elapsed: Date.now() - t0 });
        });
      });

      assert.ok(result.elapsed < 500, `Expected 408 + close under 500ms, took ${result.elapsed}ms`);
      assert.match(result.responseText, /^HTTP\/1\.1 408 /);
      assert.match(result.responseText, /connection:\s*close/i);
      assert.match(result.responseText, /Request Timeout/);

      const healthRes = await fetch(`${app.url}/api/health`);
      assert.equal(healthRes.status, 200);
    } finally {
      if (sock && !sock.destroyed) sock.destroy();
      await app.close();
    }
  });

  it('A8c: app.close() is idempotent when called concurrently and sequentially', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
    });

    await assert.doesNotReject(Promise.all([app.close(), app.close()]));
    await assert.doesNotReject(app.close());
  });

  it('A9: enforces maxActiveChannelsPerSession on PATCH reactivation, extendMinutes, inactive pair rotation, /wait reactivation, paused pair smsPhoneDigits, and concurrent PATCH races', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry({ delayMs: 20 }),
      smsRegistry: makeTestSmsRegistry({ delayMs: 20 }),
      rateLimit: { maxActiveChannelsPerSession: 2, provisionMax: 100, apiMax: 500 },
    });

    try {
      // 1) PATCH inbox status='active' & extendMinutes on paused/expired inboxes at cap -> 429; active extend -> 200
      const s1 = await createSessionHeaders(app.url);
      const inb1 = (
        await (
          await fetch(`${app.url}/api/inboxes`, {
            method: 'POST',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ prefix: 'pausable' }),
          })
        ).json()
      ).inbox;
      const inb2 = (
        await (
          await fetch(`${app.url}/api/inboxes`, {
            method: 'POST',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ prefix: 'expirable' }),
          })
        ).json()
      ).inbox;
      assert.equal(app.db.countActiveChannels(s1.sessionId).total, 2);

      // Pause inb1 and expire inb2 -> 0 active
      assert.equal(
        (
          await fetch(`${app.url}/api/inboxes/${inb1.id}`, {
            method: 'PATCH',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'paused', autoPoll: false }),
          })
        ).status,
        200
      );
      assert.equal(
        (
          await fetch(`${app.url}/api/inboxes/${inb2.id}`, {
            method: 'PATCH',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'expired', autoPoll: false }),
          })
        ).status,
        200
      );
      assert.equal(app.db.countActiveChannels(s1.sessionId).total, 0);

      // Claim 1 SMS number + 1 new inbox to fill cap = 2
      const smsFill = (
        await (
          await fetch(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
        ).json()
      ).number;
      const inbFill = (
        await (
          await fetch(`${app.url}/api/inboxes`, {
            method: 'POST',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ prefix: 'fill' }),
          })
        ).json()
      ).inbox;
      assert.equal(app.db.countActiveChannels(s1.sessionId).total, 2);

      // Extending an already active inbox at cap still succeeds (delta=0)
      const extendActive = await fetch(`${app.url}/api/inboxes/${inbFill.id}`, {
        method: 'PATCH',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ extendMinutes: 30 }),
      });
      assert.equal(extendActive.status, 200);

      // Reactivating paused inb1 or expired inb2 (status or extendMinutes) at cap -> 429
      const patchPausedInb = await fetch(`${app.url}/api/inboxes/${inb1.id}`, {
        method: 'PATCH',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'active', autoPoll: true }),
      });
      assert.equal(patchPausedInb.status, 429);

      const patchExpiredExtend = await fetch(`${app.url}/api/inboxes/${inb2.id}`, {
        method: 'PATCH',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ extendMinutes: 30 }),
      });
      assert.equal(patchExpiredExtend.status, 429);
      assert.equal(app.db.countActiveChannels(s1.sessionId).total, 2);

      // Pause smsFill, create another inbox to stay at cap=2, then PATCH paused smsFill -> 429 & /wait -> 429
      await fetch(`${app.url}/api/sms/numbers/${smsFill.id}`, {
        method: 'PATCH',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'paused', autoPoll: false }),
      });
      const inbFill2 = await fetch(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ prefix: 'fill2' }),
      });
      assert.equal(inbFill2.status, 201);
      assert.equal(app.db.countActiveChannels(s1.sessionId).total, 2);

      const patchPausedSms = await fetch(`${app.url}/api/sms/numbers/${smsFill.id}`, {
        method: 'PATCH',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'active', autoPoll: true }),
      });
      assert.equal(patchPausedSms.status, 429);

      const waitPausedSms = await fetch(`${app.url}/api/sms/numbers/${smsFill.id}/wait?timeout=1000`, {
        headers: s1.headers,
      });
      assert.equal(waitPausedSms.status, 429);
      assert.equal(app.db.countActiveChannels(s1.sessionId).total, 2);

      // Missing ID at cap still returns 404 (not 429)
      assert.equal(
        (
          await fetch(`${app.url}/api/inboxes/inb_missing`, {
            method: 'PATCH',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'active' }),
          })
        ).status,
        404
      );
      assert.equal(
        (
          await fetch(`${app.url}/api/sms/numbers/num_missing`, {
            method: 'PATCH',
            headers: { ...s1.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'active' }),
          })
        ).status,
        404
      );

      // 2) Pair rotation & /wait on active vs paused/expired pair channels at cap=2
      const s2 = await createSessionHeaders(app.url);
      const pairRes = await fetch(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'rot' }),
      });
      assert.equal(pairRes.status, 201);
      const pair = await pairRes.json();
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 2);

      // Active pair rotate-email and rotate-sms at cap succeed (200)
      const rotMailOk = await fetch(`${app.url}/api/pairs/${pair.pairId}/rotate-email`, {
        method: 'POST',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rotMailOk.status, 200);
      const rotMailJson = await rotMailOk.json();

      const rotSmsOk = await fetch(`${app.url}/api/pairs/${pair.pairId}/rotate-sms`, {
        method: 'POST',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rotSmsOk.status, 200);
      const rotSmsJson = await rotSmsOk.json();
      const curPairInboxId = rotMailJson.pair.inbox.id;
      const curPairSmsId = rotSmsJson.pair.smsNumber.id;
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 2);

      // Expire pair inbox, fill slot with standalone inbox -> rotate-email must return 429
      await fetch(`${app.url}/api/inboxes/${curPairInboxId}`, {
        method: 'PATCH',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'expired', autoPoll: false }),
      });
      const fillS2a = await (
        await fetch(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { ...s2.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ prefix: 's2a' }),
        })
      ).json();
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 2);

      const rotExpiredMail = await fetch(`${app.url}/api/pairs/${pair.pairId}/rotate-email`, {
        method: 'POST',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rotExpiredMail.status, 429);
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 2);

      // Reactivate pair inbox (by deleting fillS2a first), pause pair SMS, fill slot -> rotate-sms & /wait must return 429
      await fetch(`${app.url}/api/inboxes/${fillS2a.inbox.id}`, { method: 'DELETE', headers: s2.headers });
      await fetch(`${app.url}/api/inboxes/${curPairInboxId}`, {
        method: 'PATCH',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'active', autoPoll: true }),
      });
      await fetch(`${app.url}/api/sms/numbers/${curPairSmsId}`, {
        method: 'PATCH',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'paused', autoPoll: false }),
      });
      const fillS2b = await (
        await fetch(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { ...s2.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ prefix: 's2b' }),
        })
      ).json();
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 2);

      const rotPausedSms = await fetch(`${app.url}/api/pairs/${pair.pairId}/rotate-sms`, {
        method: 'POST',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rotPausedSms.status, 429);

      const waitPairAnyPaused = await fetch(`${app.url}/api/pairs/${pair.pairId}/wait?timeout=1000`, {
        headers: s2.headers,
      });
      assert.equal(waitPairAnyPaused.status, 429);

      const waitPairSmsPaused = await fetch(`${app.url}/api/pairs/${pair.pairId}/wait?channel=sms&timeout=1000`, {
        headers: s2.headers,
      });
      assert.equal(waitPairSmsPaused.status, 429);

      // Waiting on channel=mail only does not reactivate paused SMS -> allowed (408 timeout)
      const waitPairMailOnly = await fetch(`${app.url}/api/pairs/${pair.pairId}/wait?channel=mail&timeout=1000`, {
        headers: s2.headers,
      });
      assert.equal(waitPairMailOnly.status, 408);
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 2);

      // 3) POST /api/pairs with smsPhoneDigits matching paused SMS when active=1 -> delta=2 > cap(2) -> 429
      await fetch(`${app.url}/api/inboxes/${fillS2b.inbox.id}`, { method: 'DELETE', headers: s2.headers });
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 1);
      const pausedSmsDigits = rotSmsJson.pair.smsNumber.phoneDigits;
      const pairWithPausedSms = await fetch(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { ...s2.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ smsPhoneDigits: pausedSmsDigits }),
      });
      assert.equal(pairWithPausedSms.status, 429);
      assert.equal(app.db.countActiveChannels(s2.sessionId).total, 1);

      // 4) Concurrent PATCH reactivation race at 1/2 active -> exactly 1 succeeds (200), rest 429
      const s3 = await createSessionHeaders(app.url);
      const rInb1 = (
        await (
          await fetch(`${app.url}/api/inboxes`, {
            method: 'POST',
            headers: { ...s3.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ prefix: 'r1' }),
          })
        ).json()
      ).inbox;
      const rInb2 = (
        await (
          await fetch(`${app.url}/api/inboxes`, {
            method: 'POST',
            headers: { ...s3.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ prefix: 'r2' }),
          })
        ).json()
      ).inbox;
      await fetch(`${app.url}/api/inboxes/${rInb1.id}`, {
        method: 'PATCH',
        headers: { ...s3.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'paused', autoPoll: false }),
      });
      await fetch(`${app.url}/api/inboxes/${rInb2.id}`, {
        method: 'PATCH',
        headers: { ...s3.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'paused', autoPoll: false }),
      });
      const rSms = (
        await (
          await fetch(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { ...s3.headers, 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
        ).json()
      ).number;
      await fetch(`${app.url}/api/sms/numbers/${rSms.id}`, {
        method: 'PATCH',
        headers: { ...s3.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'paused', autoPoll: false }),
      });
      // Keep 1 active inbox so 1 slot remains free
      await fetch(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { ...s3.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ prefix: 'rkeep' }),
      });
      assert.equal(app.db.countActiveChannels(s3.sessionId).total, 1);

      const racePatches = await Promise.all([
        fetch(`${app.url}/api/inboxes/${rInb1.id}`, {
          method: 'PATCH',
          headers: { ...s3.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'active' }),
        }),
        fetch(`${app.url}/api/inboxes/${rInb2.id}`, {
          method: 'PATCH',
          headers: { ...s3.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'active' }),
        }),
        fetch(`${app.url}/api/sms/numbers/${rSms.id}`, {
          method: 'PATCH',
          headers: { ...s3.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'active' }),
        }),
      ]);
      const raceStatuses = racePatches.map((r) => r.status).sort();
      assert.deepEqual(raceStatuses, [200, 429, 429]);
      assert.equal(app.db.countActiveChannels(s3.sessionId).total, 2);

      // 5) Concurrent active-pair rotate-email and rotate-sms at cap=2 with 40ms async latency
      const mailRegRot = makeTestMailRegistry({ delayMs: 40 });
      const smsRegRot = makeTestSmsRegistry({ fetchMessagesDelayMs: 40 });
      const appRot = await startHub({
        port: 0,
        dbPath: ':memory:',
        autoWarm: false,
        registry: mailRegRot,
        smsRegistry: smsRegRot,
        rateLimit: { maxActiveChannelsPerSession: 2, provisionMax: 100, apiMax: 500 },
      });
      try {
        const s4 = await createSessionHeaders(appRot.url);
        const pair4Res = await fetch(`${appRot.url}/api/pairs`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ label: 'concurrent-rot' }),
        });
        assert.equal(pair4Res.status, 201);
        const pair4 = await pair4Res.json();
        assert.equal(appRot.db.countActiveChannels(s4.sessionId).total, 2);

        // 4 concurrent rotate-email -> 1x 200, 3x 429, active total remains 2
        const concMail = await Promise.all(
          Array.from({ length: 4 }, () =>
            fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-email`, {
              method: 'POST',
              headers: { ...s4.headers, 'content-type': 'application/json' },
              body: JSON.stringify({}),
            })
          )
        );
        assert.deepEqual(
          concMail.map((r) => r.status).sort(),
          [200, 429, 429, 429]
        );
        assert.deepEqual(appRot.db.countActiveChannels(s4.sessionId), {
          inboxes: 1,
          smsNumbers: 1,
          total: 2,
        });

        // 4 concurrent rotate-sms -> 1x 200, 3x 429, active total remains 2
        const concSms = await Promise.all(
          Array.from({ length: 4 }, () =>
            fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-sms`, {
              method: 'POST',
              headers: { ...s4.headers, 'content-type': 'application/json' },
              body: JSON.stringify({}),
            })
          )
        );
        assert.deepEqual(
          concSms.map((r) => r.status).sort(),
          [200, 429, 429, 429]
        );
        assert.deepEqual(appRot.db.countActiveChannels(s4.sessionId), {
          inboxes: 1,
          smsNumbers: 1,
          total: 2,
        });

        // Subsequent sequential rotations succeed immediately (lock released cleanly in finally)
        const seqMail = await fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-email`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(seqMail.status, 200);
        const seqSms = await fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-sms`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(seqSms.status, 200);
        assert.equal(appRot.db.countActiveChannels(s4.sessionId).total, 2);

        // Concurrent cross-channel rotations (mail + sms on same pair) both succeed (200)
        const [crossMail, crossSms] = await Promise.all([
          fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-email`, {
            method: 'POST',
            headers: { ...s4.headers, 'content-type': 'application/json' },
            body: JSON.stringify({}),
          }),
          fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-sms`, {
            method: 'POST',
            headers: { ...s4.headers, 'content-type': 'application/json' },
            body: JSON.stringify({}),
          }),
        ]);
        assert.equal(crossMail.status, 200);
        assert.equal(crossSms.status, 200);
        assert.equal(appRot.db.countActiveChannels(s4.sessionId).total, 2);

        // Provider failure releases lock cleanly so subsequent sequential rotation succeeds
        mailRegRot.setFailCreate(true);
        const failMailRot = await fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-email`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(failMailRot.status, 503);
        mailRegRot.setFailCreate(false);
        const recoverMailRot = await fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-email`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(recoverMailRot.status, 200);

        smsRegRot.setFailPick(true);
        const failSmsRot = await fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-sms`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(failSmsRot.status, 503);
        smsRegRot.setFailPick(false);
        const recoverSmsRot = await fetch(`${appRot.url}/api/pairs/${pair4.pairId}/rotate-sms`, {
          method: 'POST',
          headers: { ...s4.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(recoverSmsRot.status, 200);
        assert.equal(appRot.db.countActiveChannels(s4.sessionId).total, 2);
      } finally {
        await appRot.close();
      }
    } finally {
      await app.close();
    }
  });
});

// ============================================================================
// 2. Partition B Bug Regressions (B1 - B6)
// ============================================================================

describe('Tier 5 — Partition B Bug Regressions (B1–B6)', () => {
  it('B1: sanitizes CSS inside unclosed <style> and truncated </style tags', () => {
    const unclosed = sanitizeEmailHtml(
      '<style>body{background:url(javascript:alert(1));width:expression(alert(1))}'
    );
    assert.doesNotMatch(unclosed, /javascript:/i);
    assert.doesNotMatch(unclosed, /expression\s*\(/i);
    assert.ok(unclosed.endsWith('</style>'), `Expected closed </style>, got: ${unclosed}`);

    const truncated = sanitizeEmailHtml(
      '<style>body{background:url(javascript:alert(1))}</style'
    );
    assert.doesNotMatch(truncated, /javascript:/i);
    assert.ok(truncated.endsWith('</style>'), `Expected closed </style>, got: ${truncated}`);

    const trailingScript = sanitizeEmailHtml(
      '<style>p{color:red}<script>alert(1)</script>'
    );
    assert.doesNotMatch(trailingScript, /<script/i);
    assert.ok(trailingScript.endsWith('</style>'));
  });

  it('B2: SmsService.waitForPair honors pre-aborted AbortSignal and handles child rejection without crashing', async () => {
    const cfg = loadConfig({ dbPath: ':memory:' });
    const db = new HubDatabase(':memory:');
    const registry = makeTestMailRegistry();
    const smsRegistry = makeTestSmsRegistry();
    const events = new HubEvents();
    const poller = new InboxPoller({ db, registry, events, config: cfg });
    const smsPoller = new SmsPoller({ db, smsRegistry, events, config: cfg });
    const hub = new HubService({ config: cfg, db, registry, events, poller });
    const smsService = new SmsService({ config: cfg, db, smsRegistry, events, smsPoller, hub });

    try {
      const pair = await smsService.createPairedIdentity({ sessionId: 'ses_b2' });

      // 1) Pre-aborted signal across channel='any', 'mail', 'sms'
      for (const channel of ['any', 'mail', 'sms']) {
        const ac = new AbortController();
        ac.abort();
        const t0 = Date.now();
        const res = await smsService.waitForPair(
          pair.pairId,
          { sessionId: 'ses_b2', timeoutMs: 2000, channel },
          ac.signal
        );
        const elapsed = Date.now() - t0;
        assert.equal(res.matched, false);
        assert.equal(res.aborted, true);
        assert.ok(elapsed < 200, `Expected immediate abort for channel=${channel}, took ${elapsed}ms`);
      }

      // 2) Child waitForMessage rejects -> SMS match still succeeds without unhandled rejection
      const origWaitMsg = hub.waitForMessage.bind(hub);
      hub.waitForMessage = async () => {
        throw new Error('Simulated waitForMessage failure');
      };

      setTimeout(() => {
        smsRegistry.pushSms(pair.smsNumber.phoneDigits, {
          externalId: 'sms_b2_live',
          sender: 'Auth',
          body: 'Code 778899',
          ageText: 'just now',
          receivedAt: Date.now(),
        });
        smsPoller.pollNumber(pair.smsNumber.id, { force: true, sessionId: 'ses_b2' }).catch(() => {});
      }, 30);

      const fallbackRes = await smsService.waitForPair(pair.pairId, {
        sessionId: 'ses_b2',
        timeoutMs: 2000,
      });
      assert.equal(fallbackRes.matched, true);
      assert.equal(fallbackRes.channel, 'sms');
      assert.equal(fallbackRes.message.primaryOtp, '778899');

      // 3) Both children reject -> waitForPair rejects cleanly inside await (no unhandled crash)
      smsService.waitForSms = async () => {
        throw new Error('Simulated waitForSms failure');
      };
      await assert.rejects(
        smsService.waitForPair(pair.pairId, { sessionId: 'ses_b2', timeoutMs: 2000 }),
        /Simulated waitForMessage failure/
      );

      hub.waitForMessage = origWaitMsg;
    } finally {
      events.closeAll();
      db.close();
    }
  });

  it('B3: SmsService.createPairedIdentity restores prior pairId & metadata on alreadyClaimed SMS number if mail fails', async () => {
    const cfg = loadConfig({ dbPath: ':memory:' });
    const db = new HubDatabase(':memory:');
    const registry = makeTestMailRegistry({ failCreate: true });
    const smsRegistry = makeTestSmsRegistry();
    const events = new HubEvents();
    const poller = new InboxPoller({ db, registry, events, config: cfg });
    const smsPoller = new SmsPoller({ db, smsRegistry, events, config: cfg });
    const hub = new HubService({ config: cfg, db, registry, events, poller });
    const smsService = new SmsService({ config: cfg, db, smsRegistry, events, smsPoller, hub });

    try {
      const solo = await smsService.claimNumber({
        sessionId: 'ses_b3',
        provider: 'mock_sms',
        phoneDigits: '15550001001',
        label: 'Solo Keep',
      });
      assert.equal(solo.number.pairId, null);

      // Pause it so we also verify status/autoPoll restoration
      smsService.updateNumber(solo.number.id, { status: 'paused', autoPoll: false }, 'ses_b3');

      await assert.rejects(
        smsService.createPairedIdentity({
          sessionId: 'ses_b3',
          mailProvider: 'mock_mail',
          smsProvider: 'mock_sms',
          smsPhoneDigits: '15550001001',
          label: 'Overwrite Attempt',
        }),
        /Mail down/
      );

      const afterNum = db.getSmsNumber(solo.number.id, { sessionId: 'ses_b3' });
      assert.equal(afterNum.pairId, null);
      assert.equal(afterNum.label, 'Solo Keep');
      assert.equal(afterNum.status, 'paused');
      assert.equal(afterNum.autoPoll, false);
      assert.equal(smsService.listPairs('ses_b3').pairs.length, 0);
    } finally {
      events.closeAll();
      db.close();
    }
  });

  it('B4: extractLinksFromSources preserves UTF-16 indices across expanding Unicode characters like U+0130 (İ)', () => {
    const html = `${'İ'.repeat(30)}<p>Merhaba</p><a href="https://auth.example.com/verify?token=tok_tr_123">Verify Account</a>`;
    const artifacts = extractArtifacts({
      subject: 'Doğrulama',
      html,
    });
    assert.equal(artifacts.primaryLink, 'https://auth.example.com/verify?token=tok_tr_123');
    assert.equal(artifacts.actionLinks[0]?.label, 'Verify Account');
  });

  it('B5 & B6: Frontend CDP verifies SSE sms.updated/inbox.updated/inbox.expired & secondary /messages 429 resilience', async (t) => {
    const browserPath = findBrowserBinary();
    if (!browserPath) {
      t.skip('No Chrome/Edge binary installed');
      return;
    }

    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
      rateLimit: { apiMax: 200, provisionMax: 50 },
    });

    const cdp = await launchCdpSession({ browserPath, width: 1280, height: 800 });
    try {
      // B6: Intercept secondary GET /api/sms/numbers/*/messages in browser fetch to return 429
      await cdp.page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          (() => {
            const origFetch = window.fetch.bind(window);
            window.__tmhForceMsg429 = false;
            window.fetch = async (input, init) => {
              const url = typeof input === 'string' ? input : input?.url || '';
              if (window.__tmhForceMsg429 && /\\/api\\/sms\\/numbers\\/[^/]+\\/messages/.test(url)) {
                return new Response(JSON.stringify({ error: 'Rate limit exceeded', rateLimited: true, retryAfterMs: 5000 }), {
                  status: 429,
                  headers: { 'content-type': 'application/json', 'retry-after': '5' }
                });
              }
              return origFetch(input, init);
            };
          })();
        `,
      });

      await cdp.navigate(app.url);
      await cdp.waitFor(() => {
        const el = document.getElementById('sseStatusText');
        return el && el.textContent.includes('Live Stream');
      });

      // Enable simulated 429 on secondary /messages GET and click Quick Pair (B6)
      await cdp.evaluate('window.__tmhForceMsg429 = true;');
      await cdp.click('#btnQuickPair');

      await cdp.waitFor(() => {
        const banner = document.getElementById('activePairBanner');
        return banner && !banner.classList.contains('hidden');
      });

      const b6State = await cdp.evaluate(`
        (() => ({
          bannerHidden: document.getElementById('activePairBanner').classList.contains('hidden'),
          channelCount: document.getElementById('channelCountBadge').textContent,
          kpiPairs: document.getElementById('kpiPairs').textContent,
          toasts: Array.from(document.querySelectorAll('#toastStack .toast')).map(t => ({ cls: t.className, text: t.textContent })),
        }))()
      `);
      assert.equal(b6State.bannerHidden, false);
      assert.equal(b6State.channelCount, '1');
      assert.equal(b6State.kpiPairs, '1');
      assert.ok(b6State.toasts.some((toast) => toast.text.startsWith('Paired ')));

      // Also verify claimSmsNumber with secondary 429
      await cdp.click('.action-tab[data-action-tab="sms"]');
      await cdp.click('#btnClaimSms');
      await cdp.waitFor(() => document.getElementById('channelCountBadge')?.textContent === '2');

      // B5: Emit inbox.updated, sms.updated (idle_timeout), and inbox.expired from backend and assert UI updates live
      const sessionId = await cdp.evaluate('document.cookie');
      assert.ok(typeof sessionId === 'string'); // cookie is HttpOnly, fetch session via /api/session in page
      const sid = await cdp.evaluate(`(async () => (await (await fetch('/api/session')).json()).sessionId)()`);
      const pairs = app.db.listPairs({ sessionId: sid });
      assert.equal(pairs.length, 1);
      const pair = pairs[0];

      // 1) inbox.updated
      const updatedInbox = app.db.updateInbox(pair.inbox.id, { label: 'Renamed Mail' }, { sessionId: sid });
      app.events.publish('inbox.updated', { inbox: updatedInbox }, { sessionId: sid });
      await cdp.waitFor(() => document.getElementById('sseEventLog')?.textContent?.includes('inbox.updated'));

      // 2) sms.updated (idle_timeout -> paused)
      const pausedSms = app.db.updateSmsNumber(pair.smsNumber.id, { status: 'paused', autoPoll: false }, { sessionId: sid });
      app.events.publish('sms.updated', { number: pausedSms, reason: 'idle_timeout' }, { sessionId: sid });
      await cdp.waitFor(() => document.getElementById('kpiActiveSms')?.textContent === '1');

      // 3) inbox.expired
      app.db.updateInbox(pair.inbox.id, { status: 'expired', autoPoll: false }, { sessionId: sid });
      app.events.publish('inbox.expired', { inboxId: pair.inbox.id, address: pair.inbox.address }, { sessionId: sid });
      await cdp.waitFor(() => document.getElementById('kpiActiveInboxes')?.textContent === '0');

      const b5Ui = await cdp.evaluate(`
        (() => ({
          kpiActiveInboxes: document.getElementById('kpiActiveInboxes').textContent,
          kpiActiveSms: document.getElementById('kpiActiveSms').textContent,
          logText: document.getElementById('sseEventLog').textContent,
          bannerText: document.getElementById('activePairBanner').textContent,
        }))()
      `);
      assert.equal(b5Ui.kpiActiveInboxes, '0');
      assert.equal(b5Ui.kpiActiveSms, '1'); // standalone claimed SMS is still active
      assert.match(b5Ui.logText, /inbox\.expired/);
      assert.match(b5Ui.logText, /sms\.updated/);
      assert.match(b5Ui.logText, /inbox\.updated/);
      assert.equal(cdp.pageErrors.length, 0);
    } finally {
      await cdp.close();
      await app.close();
    }
  });
});

// ============================================================================
// 3. Partition A Coverage Gap Clusters (A-C1 .. A-C5)
// ============================================================================

describe('Tier 5 — Partition A Coverage Gap Clusters', () => {
  it('A-C1: RateLimiter normalizeIp, enabled:false, LRU maxBuckets, pruneExpired, provision:sid across IPs, and maxSseGlobal', async () => {
    assert.equal(normalizeIp('1.2.3.4:8080'), '1.2.3.4');
    assert.equal(normalizeIp('[2001:db8::1]:443'), '2001:db8::1');
    assert.equal(normalizeIp('::ffff:192.0.2.5'), '192.0.2.5');
    assert.equal(normalizeIp('   '), 'unknown');

    const disabledRl = createRateLimiter({ enabled: false });
    try {
      const r = disabledRl.checkApiRequest({ tier: 'provision', ip: '1.1.1.1', sessionId: 's1' });
      assert.equal(r.allowed, true);
    } finally {
      disabledRl.close();
    }

    const lruRl = createRateLimiter({ windowMs: 1000, maxBuckets: 2, apiMax: 2 });
    try {
      const now = 10_000;
      lruRl.consume('k1', 2, 1000, now);
      lruRl.consume('k2', 2, 1000, now);
      lruRl.consume('k3', 2, 1000, now); // evicts k1
      assert.equal(lruRl.buckets.has('k1'), false);
      assert.equal(lruRl.buckets.size, 2);

      lruRl.pruneExpired(now + 2000);
      assert.equal(lruRl.buckets.size, 0);
    } finally {
      lruRl.close();
    }

    // Integration: maxSseGlobal across distinct CF-Connecting-IPs + provision:sid across rotating IPs
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      trustProxy: true,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
      rateLimit: { maxSseGlobal: 2, maxSsePerIp: 5, provisionMax: 2, apiMax: 100 },
    });
    try {
      const s = await createSessionHeaders(app.url);
      // provision:sid throttling across different CF-Connecting-IPs
      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: {
            ...s.headers,
            'cf-connecting-ip': `198.51.100.${10 + i}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(res.status, 201);
      }
      const blockedBySid = await fetch(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: {
          ...s.headers,
          'cf-connecting-ip': '198.51.100.99',
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(blockedBySid.status, 429);

      // maxSseGlobal across 3 distinct IPs
      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const sse1 = await fetch(`${app.url}/api/events`, {
        headers: { 'cf-connecting-ip': '203.0.113.1' },
        signal: ac1.signal,
      });
      const sse2 = await fetch(`${app.url}/api/events`, {
        headers: { 'cf-connecting-ip': '203.0.113.2' },
        signal: ac2.signal,
      });
      assert.equal(sse1.status, 200);
      assert.equal(sse2.status, 200);

      const sse3 = await fetch(`${app.url}/api/events`, {
        headers: { 'cf-connecting-ip': '203.0.113.3' },
      });
      assert.equal(sse3.status, 429);

      ac1.abort();
      ac2.abort();
      await sleep(30);
    } finally {
      await app.close();
    }
  });

  it('A-C2: /api/sms/numbers/:id/wait and /api/pairs/:id/wait enforce maxWaitPerSession and release on client abort', async () => {
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: makeTestMailRegistry(),
      smsRegistry: makeTestSmsRegistry(),
      rateLimit: { maxWaitPerSession: 1, apiMax: 200 },
    });

    try {
      const s = await createSessionHeaders(app.url);
      const pair = await (
        await fetch(`${app.url}/api/pairs`, {
          method: 'POST',
          headers: { ...s.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).json();

      const ac = new AbortController();
      const pendingPairWait = fetch(`${app.url}/api/pairs/${pair.pairId}/wait?timeout=10000`, {
        headers: s.headers,
        signal: ac.signal,
      }).catch(() => null);
      await sleep(50);

      const secondWait = await fetch(`${app.url}/api/sms/numbers/${pair.smsNumber.id}/wait?timeout=2000`, {
        headers: s.headers,
      });
      assert.equal(secondWait.status, 429);

      ac.abort();
      await pendingPairWait;
      await sleep(50);

      // Slot released -> new wait succeeds (times out with 408)
      const ac2 = new AbortController();
      const smsWait = await fetch(`${app.url}/api/sms/numbers/${pair.smsNumber.id}/wait?timeout=1000`, {
        headers: s.headers,
        signal: ac2.signal,
      });
      assert.equal(smsWait.status, 408);
    } finally {
      await app.close();
    }
  });

  it('A-C3: Legacy SQLite migration branches (missing pair_id+session_id on inboxes, legacy sms_numbers rebuild & ALTER expires_at)', () => {
    const tmpDir = makeTempDir('tmh-ac3-');
    try {
      // Branch 1: legacy inboxes missing pair_id & session_id + sms_numbers having session_id + old UNIQUE(provider, phone_digits) without expires_at
      const dbPath1 = path.join(tmpDir, 'legacy1.sqlite');
      const raw1 = new DatabaseSync(dbPath1);
      raw1.exec(`
        CREATE TABLE inboxes (
          id TEXT PRIMARY KEY,
          address TEXT NOT NULL,
          provider TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          tags_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active',
          provider_account_id TEXT,
          credentials_json TEXT NOT NULL DEFAULT '{}',
          meta_json TEXT NOT NULL DEFAULT '{}',
          poll_interval_ms INTEGER NOT NULL DEFAULT 5000,
          auto_poll INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          last_polled_at INTEGER,
          last_error TEXT
        );
        INSERT INTO inboxes (id, address, provider, created_at) VALUES ('inb_old', 'old@example.com', 'mailtm', 1000);
        CREATE TABLE sms_numbers (
          id TEXT PRIMARY KEY,
          phone_number TEXT NOT NULL,
          phone_digits TEXT NOT NULL,
          display_number TEXT NOT NULL,
          country TEXT NOT NULL DEFAULT 'INTL',
          provider TEXT NOT NULL,
          source_url TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          pair_id TEXT,
          session_id TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          auto_poll INTEGER NOT NULL DEFAULT 1,
          poll_interval_ms INTEGER NOT NULL DEFAULT 8000,
          is_public_shared INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          last_polled_at INTEGER,
          last_error TEXT,
          UNIQUE(provider, phone_digits)
        );
        INSERT INTO sms_numbers (id, phone_number, phone_digits, display_number, provider, source_url, session_id, created_at)
        VALUES ('num_old', '+15550001111', '15550001111', '+1 555', 'mock', 'https://x', 'ses_old', 1000);
      `);
      raw1.close();

      const mig1 = new HubDatabase(dbPath1);
      const inbCols = mig1.db.prepare('PRAGMA table_info(inboxes)').all().map((c) => c.name);
      assert.ok(inbCols.includes('pair_id'));
      assert.ok(inbCols.includes('session_id'));
      assert.equal(mig1.getInbox('inb_old').address, 'old@example.com');
      const num1 = mig1.getSmsNumber('num_old', { sessionId: 'ses_old' });
      assert.equal(num1.phoneDigits, '15550001111');
      assert.equal(num1.expiresAt, null);
      assert.deepEqual(mig1.db.prepare('PRAGMA foreign_key_check').all(), []);
      mig1.close();

      // Branch 2: sms_numbers already has session_id & scoped UNIQUE(session_id, provider, phone_digits) but lacks expires_at (ALTER TABLE branch)
      const dbPath2 = path.join(tmpDir, 'legacy2.sqlite');
      const raw2 = new DatabaseSync(dbPath2);
      raw2.exec(`
        CREATE TABLE sms_numbers (
          id TEXT PRIMARY KEY,
          phone_number TEXT NOT NULL,
          phone_digits TEXT NOT NULL,
          display_number TEXT NOT NULL,
          country TEXT NOT NULL DEFAULT 'INTL',
          provider TEXT NOT NULL,
          source_url TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          pair_id TEXT,
          session_id TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          auto_poll INTEGER NOT NULL DEFAULT 1,
          poll_interval_ms INTEGER NOT NULL DEFAULT 8000,
          is_public_shared INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          last_polled_at INTEGER,
          last_error TEXT,
          UNIQUE(session_id, provider, phone_digits)
        );
      `);
      raw2.close();

      const mig2 = new HubDatabase(dbPath2);
      const smsCols2 = mig2.db.prepare('PRAGMA table_info(sms_numbers)').all().map((c) => c.name);
      assert.ok(smsCols2.includes('expires_at'));
      mig2.close();
    } finally {
      rmDirSafe(tmpDir);
    }
  });

  it('A-C4: Untested HTTP/API/static branches (OPTIONS, HEAD+gzip, favicon 204, unknown mime, message CRUD, filters)', async () => {
    const tmpPub = makeTempDir('tmh-pub-');
    fs.writeFileSync(path.join(tmpPub, 'index.html'), '<h1>Hi</h1>');
    fs.writeFileSync(path.join(tmpPub, 'sample.xyz'), 'x'.repeat(2048));

    const mailReg = makeTestMailRegistry();
    const smsReg = makeTestSmsRegistry();
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      publicDir: tmpPub,
      corsOrigins: ['https://allowed.example.com'],
      autoWarm: false,
      registry: mailReg,
      smsRegistry: smsReg,
    });

    try {
      // OPTIONS preflight allowed vs disallowed
      const optAllowed = await fetch(`${app.url}/api/health`, {
        method: 'OPTIONS',
        headers: { origin: 'https://allowed.example.com' },
      });
      assert.equal(optAllowed.status, 204);
      assert.equal(optAllowed.headers.get('access-control-allow-origin'), 'https://allowed.example.com');

      const optDisallowed = await fetch(`${app.url}/api/health`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example.com' },
      });
      assert.equal(optDisallowed.status, 204);
      assert.equal(optDisallowed.headers.get('access-control-allow-origin'), null);

      // /favicon.ico 204 fallback when publicDir lacks favicon files
      const fav204 = await fetch(`${app.url}/favicon.ico`);
      assert.equal(fav204.status, 204);

      // HEAD static with unknown ext -> application/octet-stream + gzip content-length + empty body
      const headStatic = await fetch(`${app.url}/sample.xyz`, {
        method: 'HEAD',
        headers: { 'accept-encoding': 'gzip' },
      });
      assert.equal(headStatic.status, 200);
      assert.equal(headStatic.headers.get('content-type'), 'application/octet-stream');
      assert.equal(headStatic.headers.get('content-encoding'), 'gzip');
      assert.ok(Number(headStatic.headers.get('content-length')) > 0);
      assert.equal(await headStatic.text(), '');

      // POST /api/sms/providers/check
      const chkSms = await fetch(`${app.url}/api/sms/providers/check`, { method: 'POST' });
      assert.equal(chkSms.status, 200);

      // Message & SMS message CRUD + filters + cross-session 404
      const s1 = await createSessionHeaders(app.url);
      const s2 = await createSessionHeaders(app.url);
      const pair = await (
        await fetch(`${app.url}/api/pairs`, {
          method: 'POST',
          headers: { ...s1.headers, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).json();

      mailReg.pushMessage(pair.inbox.address, {
        externalId: 'm_filter_1',
        fromAddress: 'sec@acme.com',
        fromName: 'Acme',
        subject: 'Verify 445566',
        text: 'Code 445566 https://acme.com/verify?token=t1',
        html: '',
        receivedAt: Date.now(),
        isWelcome: false,
      });
      mailReg.pushMessage(pair.inbox.address, {
        externalId: 'm_welcome',
        fromAddress: 'hi@acme.com',
        fromName: 'Acme',
        subject: 'Welcome',
        text: 'Hello there',
        html: '',
        receivedAt: Date.now() - 1000,
        isWelcome: true,
      });
      await fetch(`${app.url}/api/inboxes/${pair.inbox.id}/poll`, { method: 'POST', headers: s1.headers });

      smsReg.pushSms(pair.smsNumber.phoneDigits, {
        externalId: 's_live_1',
        sender: 'Bank',
        body: 'OTP 991122 https://bank.example/confirm',
        ageText: 'just now',
        receivedAt: Date.now(),
      });
      await fetch(`${app.url}/api/sms/numbers/${pair.smsNumber.id}/poll`, { method: 'POST', headers: s1.headers });

      const mailFiltered = await (
        await fetch(`${app.url}/api/messages?otpOnly=true&hasLinkOnly=true&unreadOnly=true&hideWelcome=true&search=445566`, {
          headers: s1.headers,
        })
      ).json();
      assert.equal(mailFiltered.messages.length, 1);
      const mailMsgId = mailFiltered.messages[0].id;

      const getMail = await fetch(`${app.url}/api/messages/${mailMsgId}`, { headers: s1.headers });
      assert.equal(getMail.status, 200);
      assert.equal((await fetch(`${app.url}/api/messages/${mailMsgId}`, { headers: s2.headers })).status, 404);
      assert.equal((await fetch(`${app.url}/api/messages/${mailMsgId}`, { method: 'DELETE', headers: s2.headers })).status, 404);
      assert.equal((await fetch(`${app.url}/api/messages/${mailMsgId}`, { method: 'DELETE', headers: s1.headers })).status, 200);

      const smsFiltered = await (
        await fetch(`${app.url}/api/sms/messages?otpOnly=true&hasLinkOnly=true&unreadOnly=true&hideHistorical=true&search=991122`, {
          headers: s1.headers,
        })
      ).json();
      assert.equal(smsFiltered.messages.length, 1);
      const smsMsgId = smsFiltered.messages[0].id;

      assert.equal((await fetch(`${app.url}/api/sms/messages/${smsMsgId}`, { headers: s1.headers })).status, 200);
      assert.equal((await fetch(`${app.url}/api/sms/messages/${smsMsgId}`, { headers: s2.headers })).status, 404);
      const patchSms = await fetch(`${app.url}/api/sms/messages/${smsMsgId}`, {
        method: 'PATCH',
        headers: { ...s1.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ isRead: true }),
      });
      assert.equal(patchSms.status, 200);
      assert.equal((await patchSms.json()).message.isRead, true);
      assert.equal((await fetch(`${app.url}/api/sms/messages/${smsMsgId}`, { method: 'DELETE', headers: s2.headers })).status, 404);
      assert.equal((await fetch(`${app.url}/api/sms/messages/${smsMsgId}`, { method: 'DELETE', headers: s1.headers })).status, 200);
    } finally {
      await app.close();
      rmDirSafe(tmpPub);
    }
  });

  it('A-C5: session.js edge cases (>200 chars, uppercase HMAC, invalid Bearer fallback to cookie, Bearer sets Set-Cookie, array header)', () => {
    const secret = 'a'.repeat(64);
    const sid = 'ses_0123456789abcdef0123456789abcdef';
    const validTok = signSessionId(sid, secret);

    assert.equal(verifySessionToken(`${validTok}${'0'.repeat(180)}`, secret), null);
    assert.ok(verifySessionToken(validTok.replace(/\.([a-f0-9]+)$/, (_, h) => `.${h.toUpperCase()}`), secret));

    const mgr = createSessionManager({ secret });
    const reqFallback = {
      headers: {
        authorization: 'Bearer invalid.token',
        cookie: `tmh_sid=${encodeURIComponent(validTok)}`,
      },
    };
    const resFallback = mgr.resolve(reqFallback);
    assert.equal(resFallback.sessionId, sid);
    assert.equal(resFallback.source, 'cookie');

    const headersSet = {};
    const mockRes = {
      getHeader: (k) => headersSet[k.toLowerCase()],
      setHeader: (k, v) => {
        headersSet[k.toLowerCase()] = v;
      },
    };
    const reqArrayBearer = {
      headers: { 'x-session-token': [validTok, 'ignored'] },
    };
    const ensured = mgr.ensure(reqArrayBearer, mockRes);
    assert.equal(ensured.sessionId, sid);
    assert.match(String(headersSet['set-cookie']), /tmh_sid=/);
  });
});

// ============================================================================
// 4. Partition B Coverage Gap Clusters (B-C1 .. B-C7)
// ============================================================================

describe('Tier 5 — Partition B Coverage Gap Clusters', () => {
  it('B-C1: HubEvents heartbeat & dead/throwing client pruning + private publish without sessionId', () => {
    const events = new HubEvents();
    try {
      const deadRes = { writableEnded: true, write: () => {} };
      const throwRes = {
        writableEnded: false,
        write() {
          throw new Error('broken pipe');
        },
      };
      const liveWrites = [];
      const liveRes = {
        writableEnded: false,
        write: (chunk) => liveWrites.push(chunk),
      };
      events.clients.add({ res: deadRes, sessionId: 's1', ip: '1.1.1.1' });
      events.clients.add({ res: throwRes, sessionId: 's1', ip: '1.1.1.1' });
      events.clients.add({ res: liveRes, sessionId: 's1', ip: '1.1.1.1' });

      // Private publish without sessionId returns safely without writing
      events.publish('inbox.created', { ok: true }, {});
      assert.equal(liveWrites.length, 0);

      // Private publish with sessionId prunes dead & throwing clients
      events.publish('inbox.created', { ok: true }, { sessionId: 's1' });
      assert.equal(liveWrites.length, 1);
      assert.equal(events.clients.size, 1);
    } finally {
      events.closeAll();
    }
  });

  it('B-C2: HubService untested lifecycle branches (extendMinutes re-activation, tags cap, deleteInbox/Message, waitForMessage immediate/pre-aborted/guards)', async () => {
    const cfg = loadConfig({ dbPath: ':memory:' });
    const db = new HubDatabase(':memory:');
    const registry = makeTestMailRegistry();
    const events = new HubEvents();
    const poller = new InboxPoller({ db, registry, events, config: cfg });
    const hub = new HubService({ config: cfg, db, registry, events, poller });

    try {
      // Missing sessionId guards
      assert.equal(hub.listInboxes({}).inboxes.length, 0);
      assert.equal(hub.getInboxDetail('inb_x', null), null);
      assert.equal(hub.updateInbox('inb_x', {}, null), null);
      assert.equal(await hub.deleteInbox('inb_x', null), false);
      assert.equal(hub.getMessage('m_x', null), null);
      assert.equal(await hub.deleteMessage('m_x', null), false);

      const { inbox } = await hub.createInbox({
        sessionId: 'ses_b2c',
        tags: Array.from({ length: 15 }, (_, i) => `t${i}`),
        pollIntervalMs: 500,
      });
      assert.equal(inbox.tags.length, 10);
      assert.equal(inbox.pollIntervalMs, 2000);

      hub.updateInbox(inbox.id, { status: 'expired' }, 'ses_b2c');
      const reactivated = hub.updateInbox(inbox.id, { extendMinutes: 15 }, 'ses_b2c');
      assert.equal(reactivated.status, 'active');

      registry.pushMessage(inbox.address, {
        externalId: 'ext_imm',
        fromAddress: 'bot@example.com',
        fromName: 'Bot',
        subject: 'Immediate OTP 123456',
        text: 'Code 123456 https://example.com/verify?token=abc',
        html: '',
        receivedAt: Date.now(),
        isWelcome: false,
      });
      await hub.pollInbox(inbox.id, 'ses_b2c');

      const imm = await hub.waitForMessage(inbox.id, {
        sessionId: 'ses_b2c',
        hasOtp: true,
        hasLink: true,
        from: 'bot@example.com',
      });
      assert.equal(imm.matched, true);
      assert.equal(imm.elapsedMs, 0);

      // Wait with non-matching filter + pre-aborted signal
      const ac = new AbortController();
      ac.abort();
      const abortedRes = await hub.waitForMessage(
        inbox.id,
        { sessionId: 'ses_b2c', from: 'nobody@none.com', timeoutMs: 2000 },
        ac.signal
      );
      assert.equal(abortedRes.aborted, true);

      // deleteMessage + deleteInbox call provider cleanup
      const msgs = hub.listMessages({ sessionId: 'ses_b2c', inboxId: inbox.id });
      assert.equal(await hub.deleteMessage(msgs[0].id, 'ses_b2c'), true);
      assert.equal(registry.deletedMessages.length, 1);

      assert.equal(await hub.deleteInbox(inbox.id, 'ses_b2c'), true);
      assert.deepEqual(registry.deletedInboxes, [inbox.id]);
    } finally {
      events.closeAll();
      db.close();
    }
  });

  it('B-C3 & B-C4: Pollers tick()/TTL/backoff/updatedCredentials & SmsService waitForSms immediate + filters', async () => {
    const cfg = loadConfig({ dbPath: ':memory:' });
    const db = new HubDatabase(':memory:');
    const credUpdates = [];
    const prov = {
      id: 'cred_prov',
      label: 'Cred Prov',
      async fetchMessages() {
        return { expired: false, messages: [], updatedCredentials: { token: 'rotated_tok' } };
      },
    };
    const rateProv = {
      id: 'rl_prov',
      label: 'RL Prov',
      async fetchMessages() {
        throw new ProviderError('rl_prov', 'Too many', { status: 429, rateLimited: true });
      },
    };
    const cooldowns = [];
    const mailReg = {
      get: (id) => (id === 'cred_prov' ? prov : id === 'rl_prov' ? rateProv : null),
      isInCooldown: () => false,
      markRateLimited: (id, ms) => cooldowns.push({ id, ms }),
      markDegraded: () => {},
      recordSuccess: () => {},
    };
    const smsReg = makeTestSmsRegistry();
    const events = new HubEvents();
    const poller = new InboxPoller({ db, registry: mailReg, events, config: cfg });
    const smsPoller = new SmsPoller({ db, smsRegistry: smsReg, events, config: cfg });
    const hub = new HubService({ config: cfg, db, registry: mailReg, events, poller });
    const smsService = new SmsService({ config: cfg, db, smsRegistry: smsReg, events, smsPoller, hub });

    try {
      const oldInbox = db.createInbox({
        id: 'inb_exp',
        address: 'exp@test',
        provider: 'cred_prov',
        sessionId: 'ses_p',
        status: 'active',
        autoPoll: true,
        createdAt: Date.now() - 25 * 60_000,
        expiresAt: Date.now() - 1000,
      });
      const liveInbox = db.createInbox({
        id: 'inb_cred',
        address: 'cred@test',
        provider: 'cred_prov',
        sessionId: 'ses_p',
        status: 'active',
        autoPoll: true,
        createdAt: Date.now() - 25 * 60_000,
        expiresAt: Date.now() + 60_000,
      });
      const rlInbox = db.createInbox({
        id: 'inb_rl',
        address: 'rl@test',
        provider: 'rl_prov',
        sessionId: 'ses_p',
        status: 'active',
        autoPoll: true,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      });

      assert.ok(poller.getEffectiveIntervalMs(liveInbox, 1) >= 15_000);
      poller.addWaiter(liveInbox.id);
      assert.equal(poller.getEffectiveIntervalMs(liveInbox, 5), 2000);
      poller.removeWaiter(liveInbox.id);

      await poller.tick();
      assert.equal(db.getInbox(oldInbox.id).status, 'expired');
      assert.equal(db.getInbox(liveInbox.id, { includeCredentials: true }).credentials.token, 'rotated_tok');
      assert.equal(db.getInbox(rlInbox.id).lastError, 'Too many');
      assert.equal(cooldowns[0].ms, 15_000);

      // Second 429 escalates streak backoff to 30_000
      await poller.pollInbox(rlInbox.id, { force: true });
      assert.equal(cooldowns[1].ms, 30_000);

      // SmsService.waitForSms immediate non-historical match & filters
      const { number } = await smsService.claimNumber({ sessionId: 'ses_p' });
      db.insertSmsMessageIfNew({
        id: 'sms_imm_1',
        numberId: number.id,
        externalId: 'ext_sms_imm',
        sender: 'Stripe',
        body: 'Your code is 654321 https://stripe.com/verify?code=654321',
        isHistorical: false,
        primaryOtp: '654321',
        primaryLink: 'https://stripe.com/verify?code=654321',
        receivedAt: Date.now(),
      });
      const smsMatch = await smsService.waitForSms(number.id, {
        sessionId: 'ses_p',
        sender: 'Stripe',
        contains: '654321',
        hasOtp: true,
        hasLink: true,
      });
      assert.equal(smsMatch.matched, true);
      assert.equal(smsMatch.elapsedMs, 0);
      assert.equal(credUpdates.length, 0);
    } finally {
      events.closeAll();
      db.close();
    }
  });

  it('B-C5: Email provider HTTP adapter paths (mailtm, guerrillamail, tempmailIo, tempmailLol, maildrop, parseAddressHeader)', async () => {
    assert.deepEqual(parseAddressHeader('"Acme Auth" <no-reply@acme.com>'), {
      name: 'Acme Auth',
      address: 'no-reply@acme.com',
    });
    assert.deepEqual(parseAddressHeader('user@example.com'), { name: '', address: 'user@example.com' });
    assert.deepEqual(parseAddressHeader(''), { name: '', address: '' });

    const origFetch = globalThis.fetch;
    try {
      // 1) mailtm: 401 token refresh, 422 retry, deleteMessage/deleteInbox
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/domains')) {
          return new Response(JSON.stringify([{ domain: 'tm.example', isActive: true, isPrivate: false }]), { status: 200 });
        }
        if (u.endsWith('/token')) {
          return new Response(JSON.stringify({ token: 'new_tok' }), { status: 200 });
        }
        if (u.endsWith('/messages')) {
          return new Response('{}', { status: 401 });
        }
        return new Response('{}', { status: 200 });
      };
      const tmExpired = await mailtmProvider.fetchMessages({
        address: 'a@tm.example',
        credentials: { token: 'old_tok', address: 'a@tm.example', password: 'pw' },
      });
      assert.equal(tmExpired.expired, true);
      assert.equal(tmExpired.updatedCredentials.token, 'new_tok');

      // 2) guerrillamail: sid_token rotation & isWelcome mail_id==='1'
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('f=check_email')) {
          return new Response(
            JSON.stringify({ sid_token: 'sid_2', list: [{ mail_id: '1', mail_from: 'no-reply@guerrillamail.com' }] }),
            { status: 200 }
          );
        }
        if (u.includes('f=fetch_email')) {
          return new Response(
            JSON.stringify({
              sid_token: 'sid_2',
              mail_id: '1',
              mail_from: 'Support <no-reply@guerrillamail.com>',
              mail_subject: 'Welcome',
              mail_body: 'Welcome!',
              content_type: 'text',
              mail_timestamp: 1700000000,
            }),
            { status: 200 }
          );
        }
        return new Response('{}', { status: 200 });
      };
      const gmRes = await guerrillamailProvider.fetchMessages({
        address: 'u@pokemail.net',
        credentials: { sidToken: 'sid_1' },
      });
      assert.equal(gmRes.updatedCredentials.sidToken, 'sid_2');
      assert.equal(gmRes.messages[0].isWelcome, true);

      // 3) tempmailIo: 400 code 101 expiry
      globalThis.fetch = async () => new Response(JSON.stringify({ code: 101 }), { status: 400 });
      const tioRes = await tempmailIoProvider.fetchMessages({ address: 'x@tio.com', credentials: {} });
      assert.equal(tioRes.expired, true);

      // 4) tempmailLol: 403 captcha_required -> rateLimited:true, retryAfterMs:120_000
      globalThis.fetch = async () => new Response(JSON.stringify({ captcha_required: true }), { status: 403 });
      await assert.rejects(
        tempmailLolProvider.createInbox({ prefix: 'abc' }),
        (err) => err instanceof ProviderError && err.rateLimited === true && err.retryAfterMs === 120_000
      );

      // 5) maildrop: GraphQL errors array -> ProviderError
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ errors: [{ message: 'Mailbox locked' }] }), { status: 200 });
      await assert.rejects(
        maildropProvider.fetchMessages({ address: 'm@maildrop.cc', credentials: { mailbox: 'm' } }),
        (err) => err instanceof ProviderError && err.message === 'Mailbox locked'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('B-C6: SMS provider helpers (Cloudflare block, TimeoutError), parsers, getCachedUniqueCount, and pickNumberWithFailover edge cases', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Cloudflare anti-bot block
      globalThis.fetch = async () =>
        new Response('<title>Just a moment...</title><script src="https://challenges.cloudflare.com/turnstile"></script>', {
          status: 403,
          headers: { 'retry-after': '12' },
        });
      const blocked = await fetchHtml('https://example.invalid/');
      assert.equal(blocked.ok, false);
      assert.equal(blocked.blocked, true);
      assert.equal(blocked.retryAfterMs, 12_000);

      await assert.rejects(
        anonymsmsProvider.fetchCatalog(),
        (err) => err instanceof SmsProviderError && err.blocked === true
      );
      await assert.rejects(
        smsonlineProvider.fetchMessages({ phoneDigits: '15550001' }),
        (err) => err instanceof SmsProviderError && err.blocked === true
      );

      // TimeoutError -> status 0
      globalThis.fetch = async () => {
        const e = new Error('Timed out');
        e.name = 'TimeoutError';
        throw e;
      };
      const timedOut = await fetchHtml('https://example.invalid/', { timeoutMs: 25 });
      assert.equal(timedOut.status, 0);
      assert.match(timedOut.error, /timed out/i);
    } finally {
      globalThis.fetch = origFetch;
    }

    // getCachedUniqueCount deduplication across :ALL caches & explicit unknown provider 400
    const p1 = {
      id: 'p1',
      label: 'P1',
      countries: ['US'],
      fetchCatalog: async () => [{ provider: 'p1', phoneDigits: '15551110001', phoneNumber: '+15551110001', displayNumber: '+1', country: 'US', sourceUrl: 'u1' }],
      fetchMessages: async () => [],
    };
    const p2 = {
      id: 'p2',
      label: 'P2',
      countries: ['US'],
      fetchCatalog: async () => [
        { provider: 'p2', phoneDigits: '15551110001', phoneNumber: '+15551110001', displayNumber: '+1', country: 'US', sourceUrl: 'u2' },
        { provider: 'p2', phoneDigits: '15551110002', phoneNumber: '+15551110002', displayNumber: '+1', country: 'US', sourceUrl: 'u3' },
      ],
      fetchMessages: async () => [],
    };
    const reg = createSmsProviderRegistry([p1, p2]);
    await reg.warmCatalog();
    assert.equal(reg.getCachedUniqueCount(), 2);

    await assert.rejects(
      reg.pickNumberWithFailover({ provider: 'does_not_exist' }),
      (err) => err instanceof SmsProviderError && err.status === 400
    );
  });

  it('B-C7: utils/http, utils/mime RFC822, utils/random, and extractor edge cases', async () => {
    assert.equal(parseRetryAfterMs('0'), 500);
    assert.equal(parseRetryAfterMs('999'), 120_000);
    assert.equal(parseRetryAfterMs('-5'), null);
    assert.equal(parseRetryAfterMs('not-a-date'), null);
    const futureHttpDate = new Date(Date.now() + 10_000).toUTCString();
    const futureMs = parseRetryAfterMs(futureHttpDate);
    assert.ok(futureMs >= 500 && futureMs <= 120_000);

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(null, { status: 204 });
      const res204 = await fetchJson('https://example.invalid/empty');
      assert.equal(res204.ok, true);
      assert.equal(res204.data, null);

      globalThis.fetch = async () => new Response('<html>not json</html>', { status: 200 });
      const badJson = await fetchJson('https://example.invalid/badjson');
      assert.ok(badJson.parseError);
    } finally {
      globalThis.fetch = origFetch;
    }

    // extractBodyFromRawRfc822 nested multipart/mixed -> multipart/alternative + attachment skipping
    const rawRfc = [
      'From: Sender <s@example.com>',
      'Content-Type: multipart/mixed; boundary="outer"',
      '',
      '--outer',
      'Content-Type: multipart/alternative; boundary="inner"',
      '',
      '--inner',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Plain verification 889900',
      '--inner',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>HTML verification 889900</p>',
      '--inner--',
      '--outer',
      'Content-Type: application/octet-stream',
      'Content-Disposition: attachment; filename="secret.bin"',
      '',
      'BINARY_ATTACHMENT_DATA',
      '--outer--',
    ].join('\r\n');
    const parsedRfc = extractBodyFromRawRfc822(rawRfc);
    assert.match(parsedRfc.text, /Plain verification 889900/);
    assert.match(parsedRfc.html, /HTML verification 889900/);
    assert.doesNotMatch(parsedRfc.text, /BINARY_ATTACHMENT_DATA/);

    // Extractor edge cases: unmatched ), YEAR_GUARD, root-only cap, social /oauth
    const ex = extractArtifacts({
      subject: 'Security',
      text: [
        'Copyright 2026 Acme.',
        'Your verification code is 2026',
        'Link: (https://auth.example.com/verify?token=t1)',
        'Root: https://verify.example.com/',
        'Social: https://x.com/oauth/authorize?code=123',
      ].join('\n'),
    });
    assert.equal(ex.primaryOtp, '2026');
    assert.ok(ex.allLinks.some((l) => l.url === 'https://auth.example.com/verify?token=t1'));
    assert.ok(ex.allLinks.some((l) => l.url === 'https://x.com/oauth/authorize?code=123' && l.category === 'login'));

    // sanitizePrefix & generatePassword
    assert.equal(sanitizePrefix('..A.B..C!!__very_long_prefix_exceeding_24_chars..'), 'a.b.c__very_long_prefix');
    const pw = generatePassword();
    assert.equal(pw.length, 16);
    assert.match(pw, /[A-Z]/);
    assert.match(pw, /[a-z]/);
    assert.match(pw, /\d/);
    assert.match(pw, /[!@#$%^&*_-]/);
  });
});
