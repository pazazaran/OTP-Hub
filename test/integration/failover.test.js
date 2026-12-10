import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { HubDatabase } from '../../src/db/database.js';
import { startHub } from '../../src/index.js';
import { guerrillamailProvider } from '../../src/providers/mail/guerrillamail.js';
import { ProviderError } from '../../src/providers/mail/helpers.js';
import { createProviderRegistry } from '../../src/providers/mail/index.js';
import { maildropProvider } from '../../src/providers/mail/maildrop.js';
import { mailtmProvider, selectMailtmDomain } from '../../src/providers/mail/mailtm.js';
import { tempmailLolProvider } from '../../src/providers/mail/tempmail-lol.js';
import { HubEvents } from '../../src/services/events.js';
import { HubService } from '../../src/services/hub-service.js';
import { InboxPoller } from '../../src/services/poller.js';
import { SmsPoller } from '../../src/services/sms-poller.js';
import { SmsService } from '../../src/services/sms-service.js';
import { SmsProviderError } from '../../src/providers/sms/helpers.js';
import { createSmsProviderRegistry } from '../../src/providers/sms/index.js';
import { receivesmsccProvider } from '../../src/providers/sms/receive-sms-cc.js';
import { receivesmsfreeProvider } from '../../src/providers/sms/receive-sms-free.js';
import { createSessionFetch } from '../helpers/session-client.js';

function createMailProvider(id, overrides = {}) {
  let seq = 0;
  return {
    id,
    label: id,
    description: `${id} provider`,
    trustTier: overrides.trustTier || 'high',
    trustScore: 90,
    supportsCustomPrefix: true,
    supportsDelete: false,
    defaultTtlMinutes: 60,
    async checkHealth() {
      return { ok: true, latencyMs: 3, detail: 'Online' };
    },
    async createInbox({ prefix } = {}) {
      seq += 1;
      const domain = overrides.domain || `${id}.test`;
      return {
        address: `${prefix || `u${seq}`}@${domain}`,
        providerAccountId: `acc_${seq}`,
        credentials: { token: `tok_${seq}` },
        meta: { domain },
      };
    },
    async fetchMessages() {
      return { expired: false, messages: [] };
    },
    ...overrides,
  };
}

function createSmsProvider(id, overrides = {}) {
  return {
    id,
    label: id,
    description: `${id} SMS`,
    isPublicShared: true,
    countries: ['US', 'UK'],
    async checkHealth() {
      return { ok: true, latencyMs: 4, detail: 'Online' };
    },
    async fetchCatalog() {
      return (
        overrides.catalog || [
          {
            provider: id,
            phoneDigits: '15550001111',
            phoneNumber: '+15550001111',
            displayNumber: '+1 (555) 000-1111',
            country: 'US',
            sourceUrl: `https://${id}.test/15550001111`,
          },
        ]
      );
    },
    async fetchMessages() {
      return [];
    },
    ...overrides,
  };
}

describe('M2 Failover, Circuit-Breaker, Pool Hygiene & Pairing Resilience (F5)', () => {
  it('degrades email providers on transient non-429 errors (500, 403, blocked, status 0), preserves 429, and recovers on success', async () => {
    let mode = '500';
    const flaky = createMailProvider('flaky_mail', {
      async createInbox() {
        if (mode === '500') throw new ProviderError('flaky_mail', 'Bad Gateway', { status: 502 });
        if (mode === '403') throw new ProviderError('flaky_mail', 'Forbidden', { status: 403 });
        if (mode === 'blocked') throw new ProviderError('flaky_mail', 'CF blocked', { status: 503, blocked: true });
        if (mode === 'net') throw new ProviderError('flaky_mail', 'Timeout', { status: 0 });
        if (mode === '429') {
          throw new ProviderError('flaky_mail', 'Rate limit', {
            status: 429,
            rateLimited: true,
            retryAfterMs: 8000,
          });
        }
        return {
          address: 'ok@flaky.test',
          providerAccountId: null,
          credentials: {},
          meta: { domain: 'flaky.test' },
        };
      },
    });
    const backup = createMailProvider('healthy_mail', { domain: 'healthy.test' });
    const registry = createProviderRegistry([flaky, backup]);

    await registry.checkAllHealth(true);
    assert.equal(registry.listProviders()[0].health.ok, true);

    for (const nextMode of ['500', '403', 'blocked', 'net']) {
      mode = nextMode;
      await assert.rejects(
        () => registry.createInboxWithFailover({ provider: 'flaky_mail' }),
        ProviderError
      );
      assert.equal(registry.isInCooldown('flaky_mail'), true, `expected cooldown for ${nextMode}`);
      const info = registry.listProviders().find((p) => p.id === 'flaky_mail');
      assert.equal(info.health.ok, false, `expected immediate health degradation for ${nextMode}`);
      assert.ok(info.health.detail);
      assert.ok(info.health.checkedAt > 0);
    }

    // Auto failover skips degraded flaky_mail and picks healthy_mail
    const autoRes = await registry.createInboxWithFailover({ provider: 'auto' });
    assert.equal(autoRes.providerId, 'healthy_mail');

    // Explicit success recovers healthCache and clears cooldown
    mode = 'ok';
    const recovered = await registry.createInboxWithFailover({ provider: 'flaky_mail' });
    assert.equal(recovered.providerId, 'flaky_mail');
    assert.equal(registry.isInCooldown('flaky_mail'), false);
    assert.equal(registry.listProviders().find((p) => p.id === 'flaky_mail').health.ok, true);

    // 429 rate-limit cooldown stays active even if checkProviderHealth returns ok: true
    mode = '429';
    await assert.rejects(() => registry.createInboxWithFailover({ provider: 'flaky_mail' }), ProviderError);
    assert.equal(registry.isInCooldown('flaky_mail'), true);
    await registry.checkProviderHealth('flaky_mail', true);
    assert.equal(registry.isInCooldown('flaky_mail'), true);

    // Local missing-credential ProviderErrors use status 400 (never misclassified as transient status 0)
    await assert.rejects(
      () => mailtmProvider.fetchMessages({ credentials: {} }),
      (err) => err instanceof ProviderError && err.status === 400
    );
    await assert.rejects(
      () => guerrillamailProvider.fetchMessages({ credentials: {} }),
      (err) => err instanceof ProviderError && err.status === 400
    );
    await assert.rejects(
      () => maildropProvider.fetchMessages({ address: '', credentials: {} }),
      (err) => err instanceof ProviderError && err.status === 400
    );
    await assert.rejects(
      () => tempmailLolProvider.fetchMessages({ credentials: {} }),
      (err) => err instanceof ProviderError && err.status === 400
    );
  });

  it('InboxPoller and SmsPoller degrade providers on transient non-429 fetch errors and recover on success', async () => {
    const db = new HubDatabase(':memory:');
    const events = new HubEvents();
    const config = loadConfig({ dbPath: ':memory:' });

    try {
      let mailFail = true;
      const mailReg = createProviderRegistry([
        createMailProvider('mail_p', {
          async fetchMessages() {
            if (mailFail) throw new ProviderError('mail_p', 'Upstream 503', { status: 503 });
            return { expired: false, messages: [] };
          },
        }),
      ]);
      await mailReg.checkAllHealth(true);

      const inbox = db.createInbox({
        id: 'inb_poll_1',
        address: 'u1@mail_p.test',
        provider: 'mail_p',
        sessionId: 'sess_poll',
        status: 'active',
        credentials: { token: 't' },
        meta: {},
        pollIntervalMs: 5000,
        autoPoll: true,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      });

      const poller = new InboxPoller({ db, registry: mailReg, events, config });
      const errPoll = await poller.pollInbox(inbox.id, { force: true, sessionId: 'sess_poll' });
      assert.equal(errPoll.error, 'Upstream 503');
      assert.equal(mailReg.isInCooldown('mail_p'), true);
      assert.equal(mailReg.listProviders()[0].health.ok, false);

      mailFail = false;
      const okPoll = await poller.pollInbox(inbox.id, { force: true, sessionId: 'sess_poll' });
      assert.equal(okPoll.error, undefined);
      assert.equal(mailReg.isInCooldown('mail_p'), false);
      assert.equal(mailReg.listProviders()[0].health.ok, true);

      let smsFailMode = '403';
      const smsReg = createSmsProviderRegistry([
        createSmsProvider('sms_p', {
          async fetchMessages() {
            if (smsFailMode === '403') throw new SmsProviderError('sms_p', 'WAF 403', { status: 403 });
            if (smsFailMode === '0') throw new SmsProviderError('sms_p', 'Socket reset', { status: 0 });
            if (smsFailMode === '429') {
              throw new SmsProviderError('sms_p', 'Too many', {
                status: 429,
                rateLimited: true,
                retryAfterMs: 6000,
              });
            }
            return [];
          },
        }),
      ]);
      await smsReg.checkAllHealth(true);

      const smsNum = db.createSmsNumber({
        id: 'num_poll_1',
        phoneNumber: '+15550001111',
        phoneDigits: '15550001111',
        displayNumber: '+1 (555) 000-1111',
        country: 'US',
        provider: 'sms_p',
        sourceUrl: 'https://sms_p.test/15550001111',
        sessionId: 'sess_poll',
        status: 'active',
        autoPoll: true,
        pollIntervalMs: 8000,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      });

      const smsPoller = new SmsPoller({ db, smsRegistry: smsReg, events, config });
      await smsPoller.pollNumber(smsNum.id, { force: true, sessionId: 'sess_poll' });
      assert.equal(smsReg.isInCooldown('sms_p'), true);
      assert.equal(smsReg.listProviders()[0].health.ok, false);

      smsFailMode = 'ok';
      await smsPoller.pollNumber(smsNum.id, { force: true, sessionId: 'sess_poll' });
      assert.equal(smsReg.isInCooldown('sms_p'), false);
      assert.equal(smsReg.listProviders()[0].health.ok, true);

      // checkProviderHealth ok: true clears failureStreak but does NOT clear active 429 cooldown
      smsFailMode = '429';
      await smsPoller.pollNumber(smsNum.id, { force: true, sessionId: 'sess_poll' });
      assert.equal(smsReg.isInCooldown('sms_p'), true);
      await smsReg.checkProviderHealth('sms_p', true);
      assert.equal(smsReg.isInCooldown('sms_p'), true);
    } finally {
      events.closeAll();
      db.close();
    }
  });

  it('propagates SmsProviderError when all catalog pages fail, survives partial pages, and never caches empty [] catalogs', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 1. All pages fail with 429 + Retry-After on receivesmsfree
      globalThis.fetch = async () =>
        new Response('Too many requests', {
          status: 429,
          headers: { 'retry-after': '12' },
        });
      await assert.rejects(
        () => receivesmsfreeProvider.fetchCatalog({ country: 'US' }),
        (err) =>
          err instanceof SmsProviderError &&
          err.status === 429 &&
          err.rateLimited === true &&
          err.retryAfterMs === 12_000
      );

      // 2. All pages CF-blocked on receivesmscc
      globalThis.fetch = async () =>
        new Response('<title>Just a moment...</title>challenges.cloudflare.com', { status: 403 });
      await assert.rejects(
        () => receivesmsccProvider.fetchCatalog({ country: 'UK' }),
        (err) => err instanceof SmsProviderError && err.status === 403 && err.blocked === true
      );

      // 3. Partial page survival on receivesmsfree (1 page succeeds, 2 pages 503)
      let callCount = 0;
      globalThis.fetch = async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Response('<a href="/Free-USA-Phone-Number/12543207600/">+1</a>', { status: 200 });
        }
        return new Response('Service Unavailable', { status: 503 });
      };
      const partial = await receivesmsfreeProvider.fetchCatalog({ country: 'US' });
      assert.equal(partial.length, 1);
      assert.equal(partial[0].phoneDigits, '12543207600');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 4. Empty [] catalog is never cached in smsProviders/index.js
    let catCalls = 0;
    const smsReg = createSmsProviderRegistry([
      createSmsProvider('dynamic_sms', {
        async fetchCatalog() {
          catCalls += 1;
          if (catCalls === 1) return [];
          return [
            {
              provider: 'dynamic_sms',
              phoneDigits: '15551234567',
              phoneNumber: '+15551234567',
              displayNumber: '+1 (555) 123-4567',
              country: 'US',
              sourceUrl: 'https://dynamic.test/1',
            },
          ];
        },
      }),
    ]);

    const firstList = await smsReg.listCatalog({ provider: 'dynamic_sms', country: 'US', force: false });
    assert.equal(firstList.length, 0);
    const secondList = await smsReg.listCatalog({ provider: 'dynamic_sms', country: 'US', force: false });
    assert.equal(catCalls, 2);
    assert.equal(secondList.length, 1);
    assert.equal(secondList[0].phoneDigits, '15551234567');
  });

  it('rotates mailtm domains with excludeDomain/diversity and checks guerrillamail health without session allocation', async () => {
    const selected = new Set();
    for (let i = 0; i < 30; i += 1) {
      const dom = selectMailtmDomain(['alpha.test', 'beta.test', 'gamma.test'], 'alpha.test');
      assert.notEqual(dom, 'alpha.test');
      selected.add(dom);
    }
    assert.ok(selected.has('beta.test') && selected.has('gamma.test'));
    assert.equal(selectMailtmDomain(['only.test'], 'only.test'), 'only.test');

    const originalFetch = globalThis.fetch;
    try {
      const urls = [];
      globalThis.fetch = async (url, init) => {
        urls.push(String(url));
        const u = String(url);
        if (u.includes('/domains')) {
          return new Response(
            JSON.stringify({
              'hydra:member': [
                { domain: 'dom1.test', isActive: true, isPrivate: false },
                { domain: 'dom2.test', isActive: true, isPrivate: false },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.includes('/accounts')) {
          const parsed = JSON.parse(init.body);
          return new Response(
            JSON.stringify({ id: 'acc_1', address: parsed.address, quota: 40000000 }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.includes('/token')) {
          return new Response(JSON.stringify({ token: 'jwt_1' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      };

      const created = await mailtmProvider.createInbox({ prefix: 'rot', excludeDomain: 'dom1.test' });
      assert.equal(created.meta.domain, 'dom2.test');
      assert.ok(created.address.endsWith('@dom2.test'));

      // Guerrilla Mail checkHealth must NOT call f=get_email_address
      urls.length = 0;
      globalThis.fetch = async (url) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ list: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };
      const okHealth = await guerrillamailProvider.checkHealth();
      assert.equal(okHealth.ok, true);
      assert.equal(urls.some((u) => u.includes('get_email_address')), false);
      assert.ok(urls.some((u) => u.includes('f=check_email') && u.includes('sid_token=healthcheck_probe')));

      // Rejects 403, 429, 500, HTML challenge, empty HTTP 200 body, array/primitive JSON, and timeout/network errors
      for (const badRes of [
        () => new Response('Forbidden', { status: 403 }),
        () => new Response('Rate limited', { status: 429 }),
        () => new Response('Server error', { status: 500 }),
        () => new Response('<html>Cloudflare</html>', { status: 200 }),
        () => new Response('', { status: 200 }),
      ]) {
        globalThis.fetch = async () => badRes();
        const badHealth = await guerrillamailProvider.checkHealth();
        assert.equal(badHealth.ok, false);
      }

      for (const nonObjBody of ['[]', '"ok"', '123', 'true']) {
        globalThis.fetch = async () =>
          new Response(nonObjBody, { status: 200, headers: { 'content-type': 'application/json' } });
        const badHealth = await guerrillamailProvider.checkHealth();
        assert.equal(badHealth.ok, false);
        assert.equal(badHealth.detail, 'Unexpected non-object JSON response');
      }

      globalThis.fetch = async () => {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      };
      const timeoutHealth = await guerrillamailProvider.checkHealth();
      assert.equal(timeoutHealth.ok, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('distributes unclaimed SMS number picks across consecutive sessions while respecting country and excludeDigits', async () => {
    const catalog = [
      { provider: 'pool', phoneDigits: '15550000001', phoneNumber: '+15550000001', displayNumber: '+1 1', country: 'US', sourceUrl: 'https://pool/1' },
      { provider: 'pool', phoneDigits: '15550000002', phoneNumber: '+15550000002', displayNumber: '+1 2', country: 'US', sourceUrl: 'https://pool/2' },
      { provider: 'pool', phoneDigits: '15550000003', phoneNumber: '+15550000003', displayNumber: '+1 3', country: 'US', sourceUrl: 'https://pool/3' },
      { provider: 'pool', phoneDigits: '447700000001', phoneNumber: '+447700000001', displayNumber: '+44 1', country: 'UK', sourceUrl: 'https://pool/uk1' },
    ];
    const smsReg = createSmsProviderRegistry([createSmsProvider('pool', { catalog })]);

    const p1 = await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'US' });
    const p2 = await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'US' });
    const p3 = await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'US' });
    assert.deepEqual(
      [p1.chosen.phoneDigits, p2.chosen.phoneDigits, p3.chosen.phoneDigits],
      ['15550000001', '15550000002', '15550000003']
    );

    // Respects excludeDigits and country filter
    const pExcluded = await smsReg.pickNumberWithFailover({
      provider: 'auto',
      country: 'US',
      excludeDigits: new Set(['15550000001', '15550000002']),
    });
    assert.equal(pExcluded.chosen.phoneDigits, '15550000003');

    const pUk = await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'UK' });
    assert.equal(pUk.chosen.phoneDigits, '447700000001');
  });

  it('auto-pauses idle SMS numbers via TTL, scopes sms.updated SSE to owning session, protects active waiters, and extends on waitForSms/pollNumber', async () => {
    const db = new HubDatabase(':memory:');
    const events = new HubEvents();
    const config = loadConfig({ dbPath: ':memory:' });
    const smsReg = createSmsProviderRegistry([createSmsProvider('idle_sms')]);
    const idleTtlMs = 80;
    const smsPoller = new SmsPoller({ db, smsRegistry: smsReg, events, config, smsIdleTtlMs: idleTtlMs });
    const hub = new HubService({ config, db, registry: createProviderRegistry([]), events, poller: null });
    const smsService = new SmsService({
      config,
      db,
      smsRegistry: smsReg,
      events,
      smsPoller,
      hub,
      smsIdleTtlMs: idleTtlMs,
    });

    try {
      const sessAFrames = [];
      const sessBFrames = [];
      events.clients.add({
        sessionId: 'sess_a',
        res: { writableEnded: false, write: (chunk) => sessAFrames.push(String(chunk)) },
      });
      events.clients.add({
        sessionId: 'sess_b',
        res: { writableEnded: false, write: (chunk) => sessBFrames.push(String(chunk)) },
      });

      const claimed = await smsService.claimNumber({ sessionId: 'sess_a', provider: 'idle_sms', country: 'US' });
      assert.ok(claimed.number.expiresAt > Date.now() - 10);

      // While waiter is attached, expired number extends expiresAt instead of pausing
      smsPoller.addWaiter(claimed.number.id);
      await new Promise((r) => setTimeout(r, 110));
      await smsPoller.tick();
      const whileWaiting = db.getSmsNumber(claimed.number.id, { sessionId: 'sess_a' });
      assert.equal(whileWaiting.status, 'active');
      assert.equal(whileWaiting.autoPoll, true);
      assert.ok(whileWaiting.expiresAt > Date.now());
      smsPoller.removeWaiter(claimed.number.id);

      // Once waiter leaves and TTL expires, tick() auto-pauses and emits session-scoped sms.updated
      await new Promise((r) => setTimeout(r, 110));
      await smsPoller.tick();
      const paused = db.getSmsNumber(claimed.number.id, { sessionId: 'sess_a' });
      assert.equal(paused.status, 'paused');
      assert.equal(paused.autoPoll, false);
      assert.equal(
        sessAFrames.some((f) => f.includes('event: sms.updated') && f.includes('idle_timeout') && f.includes(paused.id)),
        true
      );
      assert.equal(sessBFrames.some((f) => f.includes('event: sms.updated')), false);

      // waitForSms reactivates paused number and extends expiresAt
      const ac = new AbortController();
      const waitPromise = smsService.waitForSms(
        paused.id,
        { sessionId: 'sess_a', timeoutMs: 1000 },
        ac.signal
      );
      await new Promise((r) => setTimeout(r, 25));
      const reactivated = db.getSmsNumber(paused.id, { sessionId: 'sess_a' });
      assert.equal(reactivated.status, 'active');
      assert.equal(reactivated.autoPoll, true);
      assert.ok(reactivated.expiresAt > paused.expiresAt);
      ac.abort();
      await waitPromise;

      // Manual pollNumber extends expiresAt
      const beforePollExp = db.getSmsNumber(paused.id, { sessionId: 'sess_a' }).expiresAt;
      await new Promise((r) => setTimeout(r, 20));
      await smsService.pollNumber(paused.id, 'sess_a');
      const afterPollExp = db.getSmsNumber(paused.id, { sessionId: 'sess_a' }).expiresAt;
      assert.ok(afterPollExp >= beforePollExp);
    } finally {
      smsPoller.stop();
      events.closeAll();
      db.close();
    }
  });

  it('performs multi-candidate SMS backup failover on syncError (even with 0 msgs) and attaches warnings/fallbackUsed/attempts across services & HTTP API', async () => {
    const mailFail = createMailProvider('mail_down', {
      async createInbox() {
        throw new ProviderError('mail_down', 'Mail upstream 503', { status: 503 });
      },
    });
    const mailOkA = createMailProvider('mail_ok_a', { domain: 'oka.test' });
    const mailOkB = createMailProvider('mail_ok_b', { domain: 'okb.test' });
    const mailRegistry = createProviderRegistry([mailFail, mailOkA, mailOkB]);

    const smsSyncBroken = createSmsProvider('sms_sync_broken', {
      catalog: [
        {
          provider: 'sms_sync_broken',
          phoneDigits: '15559990001',
          phoneNumber: '+15559990001',
          displayNumber: '+1 (555) 999-0001',
          country: 'US',
          sourceUrl: 'https://broken/1',
        },
      ],
      async fetchMessages() {
        throw new SmsProviderError('sms_sync_broken', 'Feed 502 error', { status: 502 });
      },
    });
    // Healthy backup has 0 messages — must still beat syncError first attempt!
    const smsZeroHealthy = createSmsProvider('sms_zero_healthy', {
      catalog: [
        {
          provider: 'sms_zero_healthy',
          phoneDigits: '15559990002',
          phoneNumber: '+15559990002',
          displayNumber: '+1 (555) 999-0002',
          country: 'US',
          sourceUrl: 'https://healthy/2',
        },
      ],
      async fetchMessages() {
        return [];
      },
    });
    const smsRegistry = createSmsProviderRegistry([smsSyncBroken, smsZeroHealthy]);

    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: mailRegistry,
      smsRegistry,
    });
    const client = createSessionFetch();

    try {
      // 1. POST /api/inboxes -> fallbackUsed + warnings
      const inbRes = await client(`${app.url}/api/inboxes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'auto' }),
      });
      assert.equal(inbRes.status, 201);
      const inbJson = await inbRes.json();
      assert.equal(inbJson.fallbackUsed, true);
      assert.ok(Array.isArray(inbJson.warnings) && inbJson.warnings.length >= 1);
      assert.ok(inbJson.warnings[0].includes('mail_down'));

      // 2. POST /api/sms/numbers -> backup replaces syncError first attempt even with 0 messages
      const smsRes = await client(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'auto', country: 'US' }),
      });
      assert.equal(smsRes.status, 201);
      const smsJson = await smsRes.json();
      assert.equal(smsJson.number.provider, 'sms_zero_healthy');
      assert.equal(smsJson.fallbackUsed, true);
      assert.ok(Array.isArray(smsJson.warnings) && smsJson.warnings.length >= 1);
      assert.ok(smsJson.attempts.some((a) => a.providerId === 'sms_sync_broken' && a.ok === false));

      // Clear cooldowns to test pair creation + rotation warnings
      smsRegistry.recordSuccess('sms_sync_broken');
      mailRegistry.recordSuccess('mail_down');

      // 3. POST /api/pairs -> top-level fallbackUsed, attempts, warnings
      const pairRes = await client(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ smsCountry: 'US' }),
      });
      assert.equal(pairRes.status, 201);
      const pairJson = await pairRes.json();
      assert.equal(pairJson.fallbackUsed, true);
      assert.ok(Array.isArray(pairJson.attempts) && pairJson.attempts.length >= 2);
      assert.ok(Array.isArray(pairJson.warnings) && pairJson.warnings.length >= 1);

      // 4. POST /api/pairs/:pairId/rotate-email & rotate-sms -> pair.{inbox,smsNumber,fallbackUsed,attempts,warnings}
      mailRegistry.recordSuccess('mail_down');
      const rotMailRes = await client(`${app.url}/api/pairs/${pairJson.pairId}/rotate-email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(rotMailRes.status, 200);
      const rotMailJson = await rotMailRes.json();
      assert.ok(rotMailJson.pair.inbox);
      assert.equal(typeof rotMailJson.pair.fallbackUsed, 'boolean');
      assert.ok(Array.isArray(rotMailJson.pair.attempts));
      assert.ok(Array.isArray(rotMailJson.pair.warnings));

      const rotSmsRes = await client(`${app.url}/api/pairs/${pairJson.pairId}/rotate-sms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ country: 'US' }),
      });
      assert.equal(rotSmsRes.status, 200);
      const rotSmsJson = await rotSmsRes.json();
      assert.ok(rotSmsJson.pair.smsNumber);
      assert.equal(typeof rotSmsJson.pair.fallbackUsed, 'boolean');
      assert.ok(Array.isArray(rotSmsJson.pair.attempts));
      assert.ok(Array.isArray(rotSmsJson.pair.warnings));
    } finally {
      await app.close();
    }
  });

  it('emits zero phantom SMS numbers on SSE during claimNumber backup failover and avoids redundant re-polls', async () => {
    function parseSseFrames(text) {
      const frames = [];
      const blocks = text.split(/\r?\n\r?\n/);
      for (const block of blocks) {
        if (!block.trim()) continue;
        let event = 'message';
        const dataLines = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) {
          frames.push({ event, data: JSON.parse(dataLines.join('\n')) });
        }
      }
      return frames;
    }

    async function readSseUntil(reader, decoder, initialText, predicate, timeoutMs = 4000) {
      let text = initialText;
      const deadline = Date.now() + timeoutMs;
      while (!predicate(text)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for SSE event. Buffer:\n${text}`);
        }
        let timer;
        const result = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out reading SSE stream. Buffer:\n${text}`)), remaining);
          }),
        ]).finally(() => clearTimeout(timer));
        if (result.done) break;
        text += decoder.decode(result.value, { stream: true });
      }
      return text;
    }

    let brokenFetchCalls = 0;
    let zeroHealthyFetchCalls = 0;

    // 400 error does not put provider in cooldown, testing skipProviders & single-poll guard
    const smsBroken400 = createSmsProvider('sms_broken_400', {
      catalog: [
        {
          provider: 'sms_broken_400',
          phoneDigits: '15557770001',
          phoneNumber: '+15557770001',
          displayNumber: '+1 (555) 777-0001',
          country: 'US',
          sourceUrl: 'https://broken400/1',
        },
      ],
      async fetchMessages() {
        brokenFetchCalls += 1;
        throw new SmsProviderError('sms_broken_400', 'Bad feed schema', { status: 400 });
      },
    });

    const smsZeroHealthy = createSmsProvider('sms_zero_single', {
      catalog: [
        {
          provider: 'sms_zero_single',
          phoneDigits: '15557770002',
          phoneNumber: '+15557770002',
          displayNumber: '+1 (555) 777-0002',
          country: 'US',
          sourceUrl: 'https://zero/2',
        },
      ],
      async fetchMessages() {
        zeroHealthyFetchCalls += 1;
        return [];
      },
    });

    const smsRegistry = createSmsProviderRegistry([smsBroken400, smsZeroHealthy]);
    const mailRegistry = createProviderRegistry([createMailProvider('mail_ok', { domain: 'ok.test' })]);

    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: mailRegistry,
      smsRegistry,
    });

    const clientA = createSessionFetch();
    const clientB = createSessionFetch();
    const sseCtrlA = new AbortController();
    const sseCtrlB = new AbortController();
    let readerA = null;
    let readerB = null;

    try {
      await clientA(`${app.url}/api/session`);
      await clientB(`${app.url}/api/session`);

      const sseResA = await clientA(`${app.url}/api/events`, { signal: sseCtrlA.signal });
      const sseResB = await clientB(`${app.url}/api/events`, { signal: sseCtrlB.signal });
      readerA = sseResA.body.getReader();
      readerB = sseResB.body.getReader();
      const decoder = new TextDecoder();

      let textA = await readSseUntil(readerA, decoder, '', (t) => t.includes('event: connected'));
      let textB = await readSseUntil(readerB, decoder, '', (t) => t.includes('event: connected'));

      // Case 1: Errored 400 candidate discarded in favor of 0-message single-number healthy backup
      const claimRes1 = await clientA(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'auto', country: 'US' }),
      });
      assert.equal(claimRes1.status, 201);
      const claimJson1 = await claimRes1.json();
      assert.equal(claimJson1.number.provider, 'sms_zero_single');
      assert.equal(claimJson1.fallbackUsed, true);
      assert.equal(brokenFetchCalls, 1, 'non-cooldownable failing provider must not be retried');
      assert.equal(zeroHealthyFetchCalls, 1, 'single-number healthy backup must not be redundantly re-polled');

      textA = await readSseUntil(
        readerA,
        decoder,
        textA,
        (t) => t.includes('event: sms.polled') && t.includes('event: sms.claimed')
      );

      // Case 2: Add a third provider with active messages; 0-msg candidate discarded for active-msg backup
      const smsActive = createSmsProvider('sms_active_msg', {
        catalog: [
          {
            provider: 'sms_active_msg',
            phoneDigits: '15557770003',
            phoneNumber: '+15557770003',
            displayNumber: '+1 (555) 777-0003',
            country: 'US',
            sourceUrl: 'https://active/3',
          },
        ],
        async fetchMessages() {
          return [
            {
              externalId: 'base_1',
              sender: 'AuthSvc',
              body: 'Baseline code 654321',
              ageText: '1m ago',
              receivedAt: Date.now() - 60_000,
            },
          ];
        },
      });
      // Claim directly against a second server with 0-msg primary + active-msg backup
      const smsReg2 = createSmsProviderRegistry([
        createSmsProvider('sms_empty_first', {
          catalog: [
            {
              provider: 'sms_empty_first',
              phoneDigits: '15557770004',
              phoneNumber: '+15557770004',
              displayNumber: '+1 (555) 777-0004',
              country: 'US',
              sourceUrl: 'https://empty/4',
            },
          ],
          async fetchMessages() {
            return [];
          },
        }),
        smsActive,
      ]);

      // Verify SSE state reconstruction for session A matches SQLite with zero phantom IDs
      const framesA = parseSseFrames(textA);
      const clientSmsMap = new Map();
      for (const frame of framesA) {
        const p = frame.data?.payload;
        if (frame.event === 'sms.claimed' || frame.event === 'sms.polled' || frame.event === 'sms.error') {
          if (p?.number) clientSmsMap.set(p.number.id, p.number);
        } else if (frame.event === 'sms.deleted') {
          if (p?.numberId) clientSmsMap.delete(p.numberId);
        }
      }
      assert.equal(clientSmsMap.size, 1);
      assert.ok(clientSmsMap.has(claimJson1.number.id));
      const claimedEvt = framesA.find((f) => f.event === 'sms.claimed');
      assert.ok(claimedEvt?.data?.payload?.number?.lastPolledAt > 0);
      assert.equal(claimedEvt?.data?.payload?.number?.lastError, null);
      const listA = await (await clientA(`${app.url}/api/sms/numbers`)).json();
      assert.deepEqual(Array.from(clientSmsMap.keys()), listA.numbers.map((n) => n.id));

      // Verify session B received zero private SMS events
      const checkBRes = await clientB(`${app.url}/api/providers/check`, { method: 'POST' });
      assert.equal(checkBRes.status, 200);
      textB = await readSseUntil(readerB, decoder, textB, (t) => t.includes('event: providers.checked'));
      assert.equal(textB.includes('sms.claimed'), false);
      assert.equal(textB.includes('sms.polled'), false);
      assert.equal(textB.includes('sms.error'), false);

      // Verify Case 2 (0-msg primary discarded for active-msg backup) also emits zero phantom IDs
      const app2 = await startHub({
        port: 0,
        dbPath: ':memory:',
        autoWarm: false,
        registry: mailRegistry,
        smsRegistry: smsReg2,
      });
      const client2 = createSessionFetch();
      const sseCtrl2 = new AbortController();
      let reader2 = null;
      try {
        const sseRes2 = await client2(`${app2.url}/api/events`, { signal: sseCtrl2.signal });
        reader2 = sseRes2.body.getReader();
        let text2 = await readSseUntil(reader2, decoder, '', (t) => t.includes('event: connected'));

        const claimRes2 = await client2(`${app2.url}/api/sms/numbers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'auto', country: 'US' }),
        });
        assert.equal(claimRes2.status, 201);
        const claimJson2 = await claimRes2.json();
        assert.equal(claimJson2.number.provider, 'sms_active_msg');
        assert.equal(claimJson2.initialMessageCount, 1);

        text2 = await readSseUntil(
          reader2,
          decoder,
          text2,
          (t) => t.includes('event: sms.polled') && t.includes('event: sms.claimed')
        );

        const frames2 = parseSseFrames(text2);
        const map2 = new Map();
        for (const frame of frames2) {
          const p = frame.data?.payload;
          if (frame.event === 'sms.claimed' || frame.event === 'sms.polled' || frame.event === 'sms.error') {
            if (p?.number) map2.set(p.number.id, p.number);
          } else if (frame.event === 'sms.deleted') {
            if (p?.numberId) map2.delete(p.numberId);
          }
        }
        assert.equal(map2.size, 1);
        assert.ok(map2.has(claimJson2.number.id));
        const polled2 = frames2.find((f) => f.event === 'sms.polled');
        assert.equal(polled2?.data?.payload?.numberId, claimJson2.number.id);
        assert.equal(polled2?.data?.payload?.insertedCount, 1);
        assert.equal(polled2?.data?.payload?.initialSync, true);
      } finally {
        await reader2?.cancel().catch(() => {});
        sseCtrl2.abort();
        await app2.close();
      }
    } finally {
      await readerA?.cancel().catch(() => {});
      await readerB?.cancel().catch(() => {});
      sseCtrlA.abort();
      sseCtrlB.abort();
      await app.close();
    }
  });

  it('defers already-claimed SMS fallback in pickNumberWithFailover across health states and falls back cleanly when all numbers are claimed', async () => {
    const pInit = createSmsProvider('p_init', {
      catalog: [
        {
          provider: 'p_init',
          phoneDigits: '15550001001',
          phoneNumber: '+15550001001',
          displayNumber: '+1 (555) 000-1001',
          country: 'US',
          sourceUrl: 'https://pinit/1',
        },
      ],
    });
    const pNull = createSmsProvider('p_null', {
      catalog: [
        {
          provider: 'p_null',
          phoneDigits: '15550002001',
          phoneNumber: '+15550002001',
          displayNumber: '+1 (555) 000-2001',
          country: 'US',
          sourceUrl: 'https://pnull/1',
        },
      ],
    });

    // Scenario A: p_init has cached health ok:true while p_null has ok:null; rotatePairSms must pick p_null
    const smsReg = createSmsProviderRegistry([pInit, pNull]);
    await smsReg.checkProviderHealth('p_init', true);
    const mailReg = createProviderRegistry([createMailProvider('mail_ok', { domain: 'ok.test' })]);
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: mailReg,
      smsRegistry: smsReg,
    });
    const client = createSessionFetch();

    try {
      const pairRes = await client(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ smsCountry: 'US', label: 'Scenario A' }),
      });
      assert.equal(pairRes.status, 201);
      const pair = await pairRes.json();
      assert.equal(pair.smsNumber.provider, 'p_init');
      assert.equal(pair.smsNumber.phoneDigits, '15550001001');

      const rotRes = await client(`${app.url}/api/pairs/${pair.pairId}/rotate-sms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ country: 'US' }),
      });
      assert.equal(rotRes.status, 200);
      const rot = await rotRes.json();
      assert.equal(rot.pair.smsNumber.provider, 'p_null');
      assert.equal(rot.pair.smsNumber.phoneDigits, '15550002001');
      assert.notEqual(rot.pair.smsNumber.phoneDigits, pair.smsNumber.phoneDigits);
    } finally {
      await app.close();
    }

    // When ALL providers only have numbers in excludeDigits, pickNumberWithFailover({ provider: 'auto' })
    // falls back to countryMatches[0] without throwing 502.
    const allClaimedPick = await smsReg.pickNumberWithFailover({
      provider: 'auto',
      country: 'US',
      excludeDigits: new Set(['15550001001', '15550002001']),
    });
    assert.ok(
      ['15550001001', '15550002001'].includes(allClaimedPick.chosen.phoneDigits),
      'must fall back to an existing number without throwing 502'
    );
  });

  it('skips single-number already-claimed providers during claimNumber backup failover across all provider orderings (Scenarios B, 1E, 1F)', async () => {
    function parseSseFrames(text) {
      const frames = [];
      for (const block of text.split(/\r?\n\r?\n/)) {
        if (!block.trim()) continue;
        let event = 'message';
        const dataLines = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) {
          frames.push({ event, data: JSON.parse(dataLines.join('\n')) });
        }
      }
      return frames;
    }

    async function readSseUntil(reader, decoder, initialText, predicate, timeoutMs = 4000) {
      let text = initialText;
      const deadline = Date.now() + timeoutMs;
      while (!predicate(text)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for SSE event. Buffer:\n${text}`);
        }
        let timer;
        const result = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out reading SSE stream. Buffer:\n${text}`)), remaining);
          }),
        ]).finally(() => clearTimeout(timer));
        if (result.done) break;
        text += decoder.decode(result.value, { stream: true });
      }
      return text;
    }

    // Scenario B: 0-msg primary + single already-claimed p2 + unclaimed 1-msg p3
    {
      const db = new HubDatabase(':memory:');
      const events = new HubEvents();
      const config = loadConfig({ dbPath: ':memory:' });
      const p1 = createSmsProvider('p1_zero', {
        catalog: [
          {
            provider: 'p1_zero',
            phoneDigits: '15550001001',
            phoneNumber: '+15550001001',
            displayNumber: '+1 (555) 000-1001',
            country: 'US',
            sourceUrl: 'https://p1/1',
          },
        ],
        async fetchMessages() {
          return [];
        },
      });
      const p2 = createSmsProvider('p2_claimed', {
        catalog: [
          {
            provider: 'p2_claimed',
            phoneDigits: '15550002001',
            phoneNumber: '+15550002001',
            displayNumber: '+1 (555) 000-2001',
            country: 'US',
            sourceUrl: 'https://p2/1',
          },
        ],
        async fetchMessages() {
          return [];
        },
      });
      const p3 = createSmsProvider('p3_active', {
        catalog: [
          {
            provider: 'p3_active',
            phoneDigits: '15550003001',
            phoneNumber: '+15550003001',
            displayNumber: '+1 (555) 000-3001',
            country: 'US',
            sourceUrl: 'https://p3/1',
          },
        ],
        async fetchMessages() {
          return [
            {
              externalId: 'b_msg_1',
              sender: 'AuthSvc',
              body: 'Active code 884422',
              ageText: '1m ago',
              receivedAt: Date.now() - 60_000,
            },
          ];
        },
      });
      const smsReg = createSmsProviderRegistry([p1, p2, p3]);
      const smsPoller = new SmsPoller({ db, smsRegistry: smsReg, events, config });
      const hub = new HubService({ config, db, registry: createProviderRegistry([]), events, poller: null });
      const smsService = new SmsService({ config, db, smsRegistry: smsReg, events, smsPoller, hub });

      try {
        // Pre-claim p2's only number in session
        await smsService.claimNumber({ sessionId: 'sess_b', provider: 'p2_claimed', country: 'US' });
        const res = await smsService.claimNumber({ sessionId: 'sess_b', provider: 'auto', country: 'US' });
        assert.equal(res.number.provider, 'p3_active');
        assert.equal(res.number.phoneDigits, '15550003001');
        assert.equal(res.initialMessageCount, 1);
      } finally {
        smsPoller.stop();
        events.closeAll();
        db.close();
      }
    }

    // Probes 1E & 1F across all 3 orderings of [p_prim (400), p_init (single claimed), p_healthy (unclaimed 1-msg)]
    const orderings = [
      ['p_prim', 'p_init', 'p_healthy'],
      ['p_init', 'p_prim', 'p_healthy'],
      ['p_prim', 'p_healthy', 'p_init'],
    ];

    for (const order of orderings) {
      let primFailEnabled = false;
      let primFetchCalls = 0;
      let healthyFetchCalls = 0;

      const providersById = {
        p_prim: createSmsProvider('p_prim', {
          catalog: [
            {
              provider: 'p_prim',
              phoneDigits: '15551110001',
              phoneNumber: '+15551110001',
              displayNumber: '+1 (555) 111-0001',
              country: 'US',
              sourceUrl: 'https://prim/1',
            },
          ],
          async fetchMessages() {
            primFetchCalls += 1;
            if (primFailEnabled) {
              throw new SmsProviderError('p_prim', 'HTTP 400 bad feed', { status: 400 });
            }
            return [];
          },
        }),
        p_init: createSmsProvider('p_init', {
          catalog: [
            {
              provider: 'p_init',
              phoneDigits: '15551110002',
              phoneNumber: '+15551110002',
              displayNumber: '+1 (555) 111-0002',
              country: 'US',
              sourceUrl: 'https://init/2',
            },
          ],
          async fetchMessages() {
            return [];
          },
        }),
        p_healthy: createSmsProvider('p_healthy', {
          catalog: [
            {
              provider: 'p_healthy',
              phoneDigits: '15551110003',
              phoneNumber: '+15551110003',
              displayNumber: '+1 (555) 111-0003',
              country: 'US',
              sourceUrl: 'https://healthy/3',
            },
          ],
          async fetchMessages() {
            healthyFetchCalls += 1;
            return [
              {
                externalId: 'h_msg_1',
                sender: 'Verify',
                body: 'Code 314159',
                ageText: '1m ago',
                receivedAt: Date.now() - 60_000,
              },
            ];
          },
        }),
      };

      // Probe 1E: rotatePairSms
      {
        const smsReg = createSmsProviderRegistry(order.map((id) => providersById[id]));
        const mailReg = createProviderRegistry([createMailProvider('mail_ok', { domain: 'ok.test' })]);
        const app = await startHub({
          port: 0,
          dbPath: ':memory:',
          autoWarm: false,
          registry: mailReg,
          smsRegistry: smsReg,
        });
        const client = createSessionFetch();
        const sseCtrl = new AbortController();
        let reader = null;
        try {
          await client(`${app.url}/api/session`);
          const pairRes = await client(`${app.url}/api/pairs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ smsProvider: 'p_init', smsCountry: 'US', label: `1E ${order.join(',')}` }),
          });
          assert.equal(pairRes.status, 201);
          const pair = await pairRes.json();

          const sseRes = await client(`${app.url}/api/events`, { signal: sseCtrl.signal });
          reader = sseRes.body.getReader();
          const decoder = new TextDecoder();
          let sseText = await readSseUntil(reader, decoder, '', (t) => t.includes('event: connected'));

          primFailEnabled = true;
          primFetchCalls = 0;
          healthyFetchCalls = 0;

          const rotRes = await client(`${app.url}/api/pairs/${pair.pairId}/rotate-sms`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ country: 'US' }),
          });
          assert.equal(rotRes.status, 200, `rotate-sms failed for ordering ${order.join(',')}`);
          const rot = await rotRes.json();
          assert.equal(rot.pair.smsNumber.provider, 'p_healthy', `expected p_healthy for ${order.join(',')}`);
          assert.equal(rot.pair.smsNumber.lastError, null);
          assert.ok(primFetchCalls <= 1);
          assert.equal(healthyFetchCalls, 1);

          sseText = await readSseUntil(reader, decoder, sseText, (t) => t.includes('event: pair.updated'));
          const frames = parseSseFrames(sseText);
          const smsMap = new Map();
          smsMap.set(pair.smsNumber.id, pair.smsNumber);
          for (const frame of frames) {
            const p = frame.data?.payload;
            if (frame.event === 'sms.claimed' || frame.event === 'sms.polled' || frame.event === 'sms.error') {
              if (p?.number) smsMap.set(p.number.id, p.number);
            } else if (frame.event === 'sms.deleted') {
              if (p?.numberId) smsMap.delete(p.numberId);
            }
          }
          assert.equal(smsMap.size, 1);
          assert.ok(smsMap.has(rot.pair.smsNumber.id));
        } finally {
          await reader?.cancel().catch(() => {});
          sseCtrl.abort();
          await app.close();
        }
      }

      // Probe 1F: POST /api/sms/numbers after p_init is already claimed in session
      {
        primFailEnabled = false;
        primFetchCalls = 0;
        healthyFetchCalls = 0;
        const smsReg = createSmsProviderRegistry(order.map((id) => providersById[id]));
        const mailReg = createProviderRegistry([createMailProvider('mail_ok', { domain: 'ok.test' })]);
        const app = await startHub({
          port: 0,
          dbPath: ':memory:',
          autoWarm: false,
          registry: mailReg,
          smsRegistry: smsReg,
        });
        const client = createSessionFetch();
        const sseCtrl = new AbortController();
        let reader = null;
        try {
          await client(`${app.url}/api/session`);
          const firstClaim = await client(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'p_init', country: 'US' }),
          });
          assert.equal(firstClaim.status, 201);
          const firstJson = await firstClaim.json();

          const sseRes = await client(`${app.url}/api/events`, { signal: sseCtrl.signal });
          reader = sseRes.body.getReader();
          const decoder = new TextDecoder();
          let sseText = await readSseUntil(reader, decoder, '', (t) => t.includes('event: connected'));

          primFailEnabled = true;
          primFetchCalls = 0;
          healthyFetchCalls = 0;

          const secondClaim = await client(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'auto', country: 'US' }),
          });
          assert.equal(secondClaim.status, 201, `second claim failed for ordering ${order.join(',')}`);
          const secondJson = await secondClaim.json();
          assert.equal(secondJson.alreadyClaimed, false);
          assert.equal(secondJson.number.provider, 'p_healthy', `expected p_healthy for ${order.join(',')}`);
          assert.equal(secondJson.number.lastError, null);
          assert.ok(primFetchCalls <= 1);
          assert.equal(healthyFetchCalls, 1);

          sseText = await readSseUntil(
            reader,
            decoder,
            sseText,
            (t) => t.includes('event: sms.polled') && t.includes('event: sms.claimed')
          );
          const frames = parseSseFrames(sseText);
          const smsMap = new Map();
          smsMap.set(firstJson.number.id, firstJson.number);
          for (const frame of frames) {
            const p = frame.data?.payload;
            if (frame.event === 'sms.claimed' || frame.event === 'sms.polled' || frame.event === 'sms.error') {
              if (p?.number) smsMap.set(p.number.id, p.number);
            } else if (frame.event === 'sms.deleted') {
              if (p?.numberId) smsMap.delete(p.numberId);
            }
          }
          assert.equal(smsMap.size, 2);
          assert.ok(smsMap.has(secondJson.number.id));
        } finally {
          await reader?.cancel().catch(() => {});
          sseCtrl.abort();
          await app.close();
        }
      }
    }
  });

  it('skips multi-number 400 backup providers without starving unchecked healthy providers (Reviewer 2 & Probes 3F/3G)', async () => {
    const mailReg = createProviderRegistry([createMailProvider('mail_ok', { domain: 'ok.test' })]);

    // 1. Reviewer 2 multi-number 400 backup starvation case across rrCursor offsets 0..2:
    // p_prim (ok:true, 400) + p_multi (ok:true, 3 US numbers all throwing 400) + p_unchecked (ok:null, 1 active msg)
    for (let cursorAdvance = 0; cursorAdvance < 3; cursorAdvance += 1) {
      let primFetchCalls = 0;
      let multiFetchCalls = 0;
      let uncheckedFetchCalls = 0;

      const pPrim = createSmsProvider('p_prim', {
        catalog: [
          {
            provider: 'p_prim',
            phoneDigits: '15553000001',
            phoneNumber: '+15553000001',
            displayNumber: '+1 (555) 300-0001',
            country: 'US',
            sourceUrl: 'https://pprim/1',
          },
        ],
        async fetchMessages() {
          primFetchCalls += 1;
          throw new SmsProviderError('p_prim', 'HTTP 400 prim', { status: 400 });
        },
      });

      const pMulti = createSmsProvider('p_multi', {
        catalog: [
          {
            provider: 'p_multi',
            phoneDigits: '15553000101',
            phoneNumber: '+15553000101',
            displayNumber: '+1 (555) 300-0101',
            country: 'US',
            sourceUrl: 'https://pmulti/1',
          },
          {
            provider: 'p_multi',
            phoneDigits: '15553000102',
            phoneNumber: '+15553000102',
            displayNumber: '+1 (555) 300-0102',
            country: 'US',
            sourceUrl: 'https://pmulti/2',
          },
          {
            provider: 'p_multi',
            phoneDigits: '15553000103',
            phoneNumber: '+15553000103',
            displayNumber: '+1 (555) 300-0103',
            country: 'US',
            sourceUrl: 'https://pmulti/3',
          },
        ],
        async fetchMessages() {
          multiFetchCalls += 1;
          throw new SmsProviderError('p_multi', 'HTTP 400 multi', { status: 400 });
        },
      });

      const pUnchecked = createSmsProvider('p_unchecked', {
        catalog: [
          {
            provider: 'p_unchecked',
            phoneDigits: '15553000201',
            phoneNumber: '+15553000201',
            displayNumber: '+1 (555) 300-0201',
            country: 'US',
            sourceUrl: 'https://punchecked/1',
          },
        ],
        async fetchMessages() {
          uncheckedFetchCalls += 1;
          return [
            {
              externalId: 'unch_msg_1',
              sender: 'Auth',
              body: 'Code 909111',
              ageText: '1m ago',
              receivedAt: Date.now() - 30_000,
            },
          ];
        },
      });

      const smsReg = createSmsProviderRegistry([pPrim, pMulti, pUnchecked]);
      await smsReg.checkProviderHealth('p_prim', true);
      await smsReg.checkProviderHealth('p_multi', true);
      // p_unchecked intentionally left with health.ok === null
      for (let k = 0; k < cursorAdvance; k += 1) {
        await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'ZZ' }).catch(() => {});
      }

      const app = await startHub({
        port: 0,
        dbPath: ':memory:',
        autoWarm: false,
        registry: mailReg,
        smsRegistry: smsReg,
      });
      const client = createSessionFetch();
      try {
        const res = await client(`${app.url}/api/sms/numbers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'auto', country: 'US' }),
        });
        assert.equal(res.status, 201);
        const json = await res.json();
        assert.equal(json.number.provider, 'p_unchecked');
        assert.equal(json.initialMessageCount, 1);
        assert.equal(json.fallbackUsed, true);
        assert.ok(primFetchCalls <= 1, `p_prim polled ${primFetchCalls} times at cursor ${cursorAdvance}`);
        assert.ok(multiFetchCalls <= 1, `p_multi polled ${multiFetchCalls} times at cursor ${cursorAdvance}`);
        assert.equal(uncheckedFetchCalls, 1);
      } finally {
        await app.close();
      }
    }

    // 2. Challenger 2 Probe 3F: 3 providers [p_zero, p_400_a, p_400_b] across all 6 permutations x 3 rrCursor offsets
    const perm3 = [
      ['p_zero', 'p_400_a', 'p_400_b'],
      ['p_zero', 'p_400_b', 'p_400_a'],
      ['p_400_a', 'p_zero', 'p_400_b'],
      ['p_400_a', 'p_400_b', 'p_zero'],
      ['p_400_b', 'p_zero', 'p_400_a'],
      ['p_400_b', 'p_400_a', 'p_zero'],
    ];

    for (const order of perm3) {
      for (let cursorAdvance = 0; cursorAdvance < 3; cursorAdvance += 1) {
        const counts = { p_zero: 0, p_400_a: 0, p_400_b: 0 };
        const byId = {
          p_zero: createSmsProvider('p_zero', {
            catalog: [
              {
                provider: 'p_zero',
                phoneDigits: '15554500001',
                phoneNumber: '+15554500001',
                displayNumber: '+1 (555) 450-0001',
                country: 'US',
                sourceUrl: 'https://pzero/1',
              },
            ],
            async fetchMessages() {
              counts.p_zero += 1;
              return [];
            },
          }),
          p_400_a: createSmsProvider('p_400_a', {
            catalog: [
              {
                provider: 'p_400_a',
                phoneDigits: '15554500002',
                phoneNumber: '+15554500002',
                displayNumber: '+1 (555) 450-0002',
                country: 'US',
                sourceUrl: 'https://p400a/1',
              },
            ],
            async fetchMessages() {
              counts.p_400_a += 1;
              throw new SmsProviderError('p_400_a', 'HTTP 400 a', { status: 400 });
            },
          }),
          p_400_b: createSmsProvider('p_400_b', {
            catalog: [
              {
                provider: 'p_400_b',
                phoneDigits: '15554500003',
                phoneNumber: '+15554500003',
                displayNumber: '+1 (555) 450-0003',
                country: 'US',
                sourceUrl: 'https://p400b/1',
              },
            ],
            async fetchMessages() {
              counts.p_400_b += 1;
              throw new SmsProviderError('p_400_b', 'HTTP 400 b', { status: 400 });
            },
          }),
        };

        const smsReg = createSmsProviderRegistry(order.map((id) => byId[id]));
        for (let k = 0; k < cursorAdvance; k += 1) {
          await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'ZZ' }).catch(() => {});
        }

        const app = await startHub({
          port: 0,
          dbPath: ':memory:',
          autoWarm: false,
          registry: mailReg,
          smsRegistry: smsReg,
        });
        const client = createSessionFetch();
        try {
          const res = await client(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'auto', country: 'US' }),
          });
          assert.equal(res.status, 201);
          const json = await res.json();
          assert.equal(json.number.provider, 'p_zero', `expected p_zero for ${order.join(',')} cursor=${cursorAdvance}`);
          assert.equal(counts.p_zero, 1, `p_zero count for ${order.join(',')} cursor=${cursorAdvance}`);
          assert.ok(counts.p_400_a <= 1, `p_400_a re-polled (${counts.p_400_a}) for ${order.join(',')} cursor=${cursorAdvance}`);
          assert.ok(counts.p_400_b <= 1, `p_400_b re-polled (${counts.p_400_b}) for ${order.join(',')} cursor=${cursorAdvance}`);

          const warningsText = (json.warnings || []).join(' ');
          assert.equal(
            warningsText.includes('already claimed'),
            false,
            `spurious already claimed warning for ${order.join(',')} cursor=${cursorAdvance}: ${warningsText}`
          );
          const countA = (warningsText.match(/p_400_a/g) || []).length;
          const countB = (warningsText.match(/p_400_b/g) || []).length;
          assert.ok(countA <= 1, `duplicate p_400_a warning: ${warningsText}`);
          assert.ok(countB <= 1, `duplicate p_400_b warning: ${warningsText}`);
        } finally {
          await app.close();
        }
      }
    }

    // 3. Challenger 2 Probe 3G: 2 providers [p_zero (0-msg, 1 number), p_400 (400, 2 numbers)] across orders & cursors
    const perm2 = [
      ['p_zero', 'p_400'],
      ['p_400', 'p_zero'],
    ];

    for (const order of perm2) {
      for (let cursorAdvance = 0; cursorAdvance < 2; cursorAdvance += 1) {
        const counts = { p_zero: 0, p_400: 0 };
        const byId = {
          p_zero: createSmsProvider('p_zero', {
            catalog: [
              {
                provider: 'p_zero',
                phoneDigits: '15554600001',
                phoneNumber: '+15554600001',
                displayNumber: '+1 (555) 460-0001',
                country: 'US',
                sourceUrl: 'https://pzero3g/1',
              },
            ],
            async fetchMessages() {
              counts.p_zero += 1;
              return [];
            },
          }),
          p_400: createSmsProvider('p_400', {
            catalog: [
              {
                provider: 'p_400',
                phoneDigits: '15554600101',
                phoneNumber: '+15554600101',
                displayNumber: '+1 (555) 460-0101',
                country: 'US',
                sourceUrl: 'https://p4003g/1',
              },
              {
                provider: 'p_400',
                phoneDigits: '15554600102',
                phoneNumber: '+15554600102',
                displayNumber: '+1 (555) 460-0102',
                country: 'US',
                sourceUrl: 'https://p4003g/2',
              },
            ],
            async fetchMessages() {
              counts.p_400 += 1;
              throw new SmsProviderError('p_400', 'HTTP 400 multi', { status: 400 });
            },
          }),
        };

        const smsReg = createSmsProviderRegistry(order.map((id) => byId[id]));
        for (let k = 0; k < cursorAdvance; k += 1) {
          await smsReg.pickNumberWithFailover({ provider: 'auto', country: 'ZZ' }).catch(() => {});
        }

        const app = await startHub({
          port: 0,
          dbPath: ':memory:',
          autoWarm: false,
          registry: mailReg,
          smsRegistry: smsReg,
        });
        const client = createSessionFetch();
        try {
          const res = await client(`${app.url}/api/sms/numbers`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'auto', country: 'US' }),
          });
          assert.equal(res.status, 201);
          const json = await res.json();
          assert.equal(json.number.provider, 'p_zero', `expected p_zero for ${order.join(',')} cursor=${cursorAdvance}`);
          assert.equal(counts.p_zero, 1, `p_zero count for ${order.join(',')} cursor=${cursorAdvance}`);
          assert.ok(counts.p_400 <= 1, `p_400 re-polled (${counts.p_400}) for ${order.join(',')} cursor=${cursorAdvance}`);

          const warningsText = (json.warnings || []).join(' ');
          const count400 = (warningsText.match(/p_400/g) || []).length;
          assert.ok(count400 <= 1, `duplicate p_400 warning: ${warningsText}`);
        } finally {
          await app.close();
        }
      }
    }
  });

  it('evaluates excluded providers before ok:true vs ok:null in getOrderedFailoverIds (Probes 1B, 1C, 3A-2)', async () => {
    const mailRegBase = createProviderRegistry([createMailProvider('mail_ok', { domain: 'ok.test' })]);

    // Probe 1C: p_prim (ok:true, 3 zero-msg US numbers) + p_unchecked (ok:null, 1 active US number)
    {
      const db = new HubDatabase(':memory:');
      const events = new HubEvents();
      const config = loadConfig({ dbPath: ':memory:' });
      let primFetchCalls = 0;
      let uncheckedFetchCalls = 0;

      const pPrim = createSmsProvider('p_prim', {
        catalog: [
          { provider: 'p_prim', phoneDigits: '15555000001', phoneNumber: '+15555000001', displayNumber: '+1 1', country: 'US', sourceUrl: 'https://pprim/1' },
          { provider: 'p_prim', phoneDigits: '15555000002', phoneNumber: '+15555000002', displayNumber: '+1 2', country: 'US', sourceUrl: 'https://pprim/2' },
          { provider: 'p_prim', phoneDigits: '15555000003', phoneNumber: '+15555000003', displayNumber: '+1 3', country: 'US', sourceUrl: 'https://pprim/3' },
        ],
        async fetchMessages() {
          primFetchCalls += 1;
          return [];
        },
      });
      const pUnchecked = createSmsProvider('p_unchecked', {
        catalog: [
          { provider: 'p_unchecked', phoneDigits: '15555000101', phoneNumber: '+15555000101', displayNumber: '+1 101', country: 'US', sourceUrl: 'https://punchecked/1' },
        ],
        async fetchMessages() {
          uncheckedFetchCalls += 1;
          return [
            {
              externalId: 'probe_1c_msg',
              sender: 'Auth',
              body: 'Code 112299',
              ageText: '1m ago',
              receivedAt: Date.now() - 30_000,
            },
          ];
        },
      });

      const smsReg = createSmsProviderRegistry([pPrim, pUnchecked]);
      await smsReg.checkProviderHealth('p_prim', true);
      // p_unchecked intentionally left with health.ok === null

      const smsPoller = new SmsPoller({ db, smsRegistry: smsReg, events, config });
      const hub = new HubService({ config, db, registry: mailRegBase, events, poller: null });
      const smsService = new SmsService({ config, db, smsRegistry: smsReg, events, smsPoller, hub });

      try {
        const claimed = await smsService.claimNumber({ sessionId: 'sess_1c', provider: 'auto', country: 'US' });
        assert.equal(claimed.number.provider, 'p_unchecked');
        assert.equal(claimed.initialMessageCount, 1);
        assert.equal(primFetchCalls, 1);
        assert.equal(uncheckedFetchCalls, 1);
      } finally {
        smsPoller.stop();
        events.closeAll();
        db.close();
      }
    }

    // Probe 1B: p_prim (ok:true, 2 zero-msg US numbers) + p_multi1/p_multi2 (400) + p_unchecked (ok:null, 1 active US number)
    {
      const db = new HubDatabase(':memory:');
      const events = new HubEvents();
      const config = loadConfig({ dbPath: ':memory:' });
      const counts = { p_prim: 0, p_multi1: 0, p_multi2: 0, p_unchecked: 0 };

      const pPrim = createSmsProvider('p_prim', {
        catalog: [
          { provider: 'p_prim', phoneDigits: '15556000001', phoneNumber: '+15556000001', displayNumber: '+1 1', country: 'US', sourceUrl: 'https://pprim1b/1' },
          { provider: 'p_prim', phoneDigits: '15556000002', phoneNumber: '+15556000002', displayNumber: '+1 2', country: 'US', sourceUrl: 'https://pprim1b/2' },
        ],
        async fetchMessages() {
          counts.p_prim += 1;
          return [];
        },
      });
      const pMulti1 = createSmsProvider('p_multi1', {
        catalog: [
          { provider: 'p_multi1', phoneDigits: '15556000101', phoneNumber: '+15556000101', displayNumber: '+1 101', country: 'US', sourceUrl: 'https://pm1/1' },
          { provider: 'p_multi1', phoneDigits: '15556000102', phoneNumber: '+15556000102', displayNumber: '+1 102', country: 'US', sourceUrl: 'https://pm1/2' },
        ],
        async fetchMessages() {
          counts.p_multi1 += 1;
          throw new SmsProviderError('p_multi1', 'HTTP 400 multi1', { status: 400 });
        },
      });
      const pMulti2 = createSmsProvider('p_multi2', {
        catalog: [
          { provider: 'p_multi2', phoneDigits: '15556000201', phoneNumber: '+15556000201', displayNumber: '+1 201', country: 'US', sourceUrl: 'https://pm2/1' },
          { provider: 'p_multi2', phoneDigits: '15556000202', phoneNumber: '+15556000202', displayNumber: '+1 202', country: 'US', sourceUrl: 'https://pm2/2' },
        ],
        async fetchMessages() {
          counts.p_multi2 += 1;
          throw new SmsProviderError('p_multi2', 'HTTP 400 multi2', { status: 400 });
        },
      });
      const pUnchecked = createSmsProvider('p_unchecked', {
        catalog: [
          { provider: 'p_unchecked', phoneDigits: '15556000301', phoneNumber: '+15556000301', displayNumber: '+1 301', country: 'US', sourceUrl: 'https://punc1b/1' },
        ],
        async fetchMessages() {
          counts.p_unchecked += 1;
          return [
            {
              externalId: 'probe_1b_msg',
              sender: 'Auth',
              body: 'Code 556677',
              ageText: '1m ago',
              receivedAt: Date.now() - 30_000,
            },
          ];
        },
      });

      const smsReg = createSmsProviderRegistry([pPrim, pMulti1, pMulti2, pUnchecked]);
      await smsReg.checkProviderHealth('p_prim', true);
      // p_unchecked intentionally left with health.ok === null

      const smsPoller = new SmsPoller({ db, smsRegistry: smsReg, events, config });
      const hub = new HubService({ config, db, registry: mailRegBase, events, poller: null });
      const smsService = new SmsService({ config, db, smsRegistry: smsReg, events, smsPoller, hub });

      try {
        const claimed = await smsService.claimNumber({ sessionId: 'sess_1b', provider: 'auto', country: 'US' });
        assert.equal(claimed.number.provider, 'p_unchecked');
        assert.equal(claimed.initialMessageCount, 1);
        assert.equal(counts.p_prim, 1);
        assert.ok(counts.p_multi1 <= 1);
        assert.ok(counts.p_multi2 <= 1);
        assert.equal(counts.p_unchecked, 1);
      } finally {
        smsPoller.stop();
        events.closeAll();
        db.close();
      }
    }

    // Probe 3A-2: rotatePairSms when p_init (ok:true) has >= 2 US numbers and p_null (ok:null) has 1 US number
    // + email rotation when mail_init (ok:true) vs mail_null (ok:null)
    {
      const pInit = createSmsProvider('p_init', {
        catalog: [
          { provider: 'p_init', phoneDigits: '15557001001', phoneNumber: '+15557001001', displayNumber: '+1 1001', country: 'US', sourceUrl: 'https://pinit3a2/1' },
          { provider: 'p_init', phoneDigits: '15557001002', phoneNumber: '+15557001002', displayNumber: '+1 1002', country: 'US', sourceUrl: 'https://pinit3a2/2' },
        ],
      });
      const pNull = createSmsProvider('p_null', {
        catalog: [
          { provider: 'p_null', phoneDigits: '15557002001', phoneNumber: '+15557002001', displayNumber: '+1 2001', country: 'US', sourceUrl: 'https://pnull3a2/1' },
        ],
      });

      const smsReg = createSmsProviderRegistry([pInit, pNull]);
      await smsReg.checkProviderHealth('p_init', true);

      const mailInit = createMailProvider('mail_init', { domain: 'minit.test' });
      const mailNull = createMailProvider('mail_null', { domain: 'mnull.test' });
      const mailReg = createProviderRegistry([mailInit, mailNull]);
      await mailReg.checkProviderHealth('mail_init', true);

      const app = await startHub({
        port: 0,
        dbPath: ':memory:',
        autoWarm: false,
        registry: mailReg,
        smsRegistry: smsReg,
      });
      const client = createSessionFetch();

      try {
        const pairRes = await client(`${app.url}/api/pairs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ smsCountry: 'US', label: 'Probe 3A-2' }),
        });
        assert.equal(pairRes.status, 201);
        const pair = await pairRes.json();
        assert.equal(pair.smsNumber.provider, 'p_init');
        assert.equal(pair.inbox.provider, 'mail_init');

        const rotSmsRes = await client(`${app.url}/api/pairs/${pair.pairId}/rotate-sms`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ country: 'US' }),
        });
        assert.equal(rotSmsRes.status, 200);
        const rotSms = await rotSmsRes.json();
        assert.equal(rotSms.pair.smsNumber.provider, 'p_null');
        assert.equal(rotSms.pair.smsNumber.phoneDigits, '15557002001');

        const rotMailRes = await client(`${app.url}/api/pairs/${pair.pairId}/rotate-email`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(rotMailRes.status, 200);
        const rotMail = await rotMailRes.json();
        assert.equal(rotMail.pair.inbox.provider, 'mail_null');
      } finally {
        await app.close();
      }
    }
  });

  it('propagates explicit SMS provider 429 and rolls back pair creation while keeping auto failover intact', async () => {
    const mailReg = createProviderRegistry([createMailProvider('mail_ok', { domain: 'mail429.test' })]);
    const sms429 = createSmsProvider('mock_sms_a', {
      async fetchCatalog() {
        throw new SmsProviderError('mock_sms_a', 'Upstream 429', {
          status: 429,
          rateLimited: true,
          retryAfterMs: 12_000,
        });
      },
    });
    const smsPlain429 = createSmsProvider('mock_sms_plain', {
      async fetchCatalog() {
        throw Object.assign(new Error('Plain 429'), { status: 429, retryAfterMs: 7_500 });
      },
    });
    const smsBackup = createSmsProvider('mock_sms_b', {
      catalog: [
        {
          provider: 'mock_sms_b',
          phoneDigits: '15559990001',
          phoneNumber: '+15559990001',
          displayNumber: '+1 (555) 999-0001',
          country: 'US',
          sourceUrl: 'https://backup.sms/1',
        },
      ],
    });

    const smsReg = createSmsProviderRegistry([sms429, smsPlain429, smsBackup]);
    const app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      registry: mailReg,
      smsRegistry: smsReg,
    });
    const client = createSessionFetch();

    try {
      // 1. Explicit SmsProviderError 429 on POST /api/sms/numbers
      const numRes = await client(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_sms_a', country: 'US' }),
      });
      assert.equal(numRes.status, 429);
      const numJson = await numRes.json();
      assert.equal(numJson.rateLimited, true);
      assert.equal(numJson.retryAfterMs, 12_000);
      assert.equal(numJson.provider, 'mock_sms_a');

      // 2. Plain non-SmsProviderError 429 object normalized to SmsProviderError 429
      const plainRes = await client(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_sms_plain', country: 'US' }),
      });
      assert.equal(plainRes.status, 429);
      const plainJson = await plainRes.json();
      assert.equal(plainJson.rateLimited, true);
      assert.equal(plainJson.retryAfterMs, 7_500);
      assert.equal(plainJson.provider, 'mock_sms_plain');

      // 3. Pair creation with explicit rate-limited SMS provider returns 429 and leaves 0 orphan inboxes
      const pairFailRes = await client(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ smsProvider: 'mock_sms_a', smsCountry: 'US' }),
      });
      assert.equal(pairFailRes.status, 429);
      const pairFailJson = await pairFailRes.json();
      assert.equal(pairFailJson.rateLimited, true);
      assert.equal(pairFailJson.retryAfterMs, 12_000);
      assert.equal(pairFailJson.provider, 'mock_sms_a');

      const inboxesRes = await client(`${app.url}/api/inboxes`);
      assert.equal(inboxesRes.status, 200);
      const inboxesJson = await inboxesRes.json();
      assert.equal(inboxesJson.inboxes.length, 0);

      // 4. Auto failover still skips rate-limited providers and succeeds via mock_sms_b
      const autoRes = await client(`${app.url}/api/sms/numbers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'auto', country: 'US' }),
      });
      assert.equal(autoRes.status, 201);
      const autoJson = await autoRes.json();
      assert.equal(autoJson.number.provider, 'mock_sms_b');

      // 5. Pair SMS rotation with explicit 429 preserves existing SMS number
      const okPairRes = await client(`${app.url}/api/pairs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ smsProvider: 'mock_sms_b', smsCountry: 'US' }),
      });
      assert.equal(okPairRes.status, 201);
      const okPair = await okPairRes.json();

      const rotFailRes = await client(`${app.url}/api/pairs/${okPair.pairId}/rotate-sms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock_sms_a', country: 'US' }),
      });
      assert.equal(rotFailRes.status, 429);
      const rotFailJson = await rotFailRes.json();
      assert.equal(rotFailJson.rateLimited, true);
      assert.equal(rotFailJson.provider, 'mock_sms_a');

      const pairAfterRes = await client(`${app.url}/api/pairs/${okPair.pairId}`);
      assert.equal(pairAfterRes.status, 200);
      const pairAfter = await pairAfterRes.json();
      assert.equal(pairAfter.smsNumber.id, okPair.smsNumber.id);
      assert.equal(pairAfter.smsNumber.provider, 'mock_sms_b');
    } finally {
      await app.close();
    }
  });
});
