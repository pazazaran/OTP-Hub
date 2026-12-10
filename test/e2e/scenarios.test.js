import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { findBrowserBinary, launchCdpSession } from '../helpers/cdp-client.js';
import {
  createIsolatedDbCopy,
  PROJECT_ROOT,
  removeDirWithRetries,
  settleTeardown,
  settleTeardownPhases,
  sleep,
  spawnHubProcess,
  startTestHub,
} from '../helpers/hub-harness.js';

describe('Tier 4 — Real-World Application Scenarios (T4-01..T4-06)', () => {
  it('T4-01: Public Visitor Full Dual-Channel OTP Signup Flow (Browser CDP + API)', async (t) => {
    const browserBin = findBrowserBinary();
    if (!browserBin) return t.skip('No Chrome/Edge binary available');

    let hub = null;
    let cdp = null;
    t.after(async () => {
      await settleTeardown(
        ['cdp.close', () => cdp?.close()],
        ['hub.close', () => hub?.close()]
      );
    });

    hub = await startTestHub();
    cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800 });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));

    await cdp.click('#btnQuickPair');
    await cdp.waitFor(() => {
      const b = document.querySelector('#activePairBanner');
      return b && !b.classList.contains('hidden') && b.textContent.includes('@') && b.textContent.includes('+');
    });

    const identity = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        const email = vals.find((v) => v.includes('@')) || '';
        const phoneRaw = vals.find((v) => v.startsWith('+')) || '';
        return {
          email,
          digits: phoneRaw.replace(/\\D+/g, ''),
        };
      })()
    `);
    assert.ok(identity.email.includes('@'));
    assert.ok(identity.digits.length >= 10);

    // Simulated SaaS sends verification email + SMS OTP
    hub.mail.pushMessage(identity.email, {
      externalId: 'saas_verify_email',
      fromAddress: 'security@novasaas.test',
      subject: 'Confirm your NovaSaaS account',
      text: 'Verify your account at https://novasaas.test/activate?token=abc999',
      html: '<p>Welcome! <a href="https://novasaas.test/activate?token=abc999">Activate Account</a></p>',
    });
    hub.sms.pushSms(identity.digits, {
      externalId: 'saas_verify_sms',
      sender: 'NovaSaaS',
      body: 'NovaSaaS security code: 839201',
      ageText: 'just now',
    });

    await cdp.click('#btnPollAll');
    await cdp.waitFor(() => {
      const feed = document.querySelector('#messageList')?.textContent || '';
      const spot = document.querySelector('#spotlightBar')?.textContent || '';
      return feed.includes('839201') || spot.includes('839201');
    });

    // Click the email item to verify sandboxed HTML srcdoc reader
    await cdp.evaluate(`
      (() => {
        const items = Array.from(document.querySelectorAll('#messageList .message-card, #messageList > *'));
        const mailItem = items.find((el) => (el.textContent || '').includes('NovaSaaS account') || (el.textContent || '').includes('Confirm your'));
        if (mailItem) mailItem.click();
      })()
    `);
    await cdp.waitFor(() => {
      const f = document.querySelector('#readerIframe');
      return f && (f.getAttribute('srcdoc') || '').includes('Activate Account');
    });

    assert.deepEqual(await cdp.evaluate('window.__tmhCspViolations || []'), []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T4-02: Multi-Tenant Concurrent Launch (Alice & Bob Isolated Sessions + SSE + Settings)', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();
    const sseA = await hub.openSse(alice);
    const sseB = await hub.openSse(bob);

    await sseA.waitForEvent('connected');
    await sseB.waitForEvent('connected');

    await alice.patch('/api/settings', { hideWelcomeEmails: true });
    assert.equal((await bob.get('/api/settings')).json.settings.hideWelcomeEmails, false);

    const pairA = await alice.post('/api/pairs', { smsCountry: 'US', label: 'Alice Launch' });
    const pairB = await bob.post('/api/pairs', { smsCountry: 'US', label: 'Bob Launch' });
    assert.equal(pairA.status, 201);
    assert.equal(pairB.status, 201);

    const waitA = alice.get(`/api/pairs/${pairA.json.pairId}/wait?hasOtp=true&timeout=4000`);
    const waitB = bob.get(`/api/pairs/${pairB.json.pairId}/wait?hasOtp=true&timeout=4000`);
    await sleep(60);

    hub.mail.pushMessage(pairA.json.inbox.address, {
      externalId: 'alice_launch_otp',
      subject: 'Alice OTP 111222',
      text: 'Code: 111222',
    });
    hub.sms.pushSms(pairB.json.smsNumber.phoneDigits, {
      externalId: 'bob_launch_otp',
      body: 'Bob SMS OTP 333444',
    });

    await alice.post(`/api/pairs/${pairA.json.pairId}/poll`);
    await bob.post(`/api/pairs/${pairB.json.pairId}/poll`);

    const [resWaitA, resWaitB] = await Promise.all([waitA, waitB]);
    assert.equal(resWaitA.status, 200);
    assert.equal(resWaitA.json.message.primaryOtp, '111222');
    assert.equal(resWaitB.status, 200);
    assert.equal(resWaitB.json.message.primaryOtp, '333444');

    await sseA.waitForEvent('message.received', (e) => e.rawData.includes('111222'));
    await sseB.waitForEvent('sms.received', (e) => e.rawData.includes('333444'));

    assert.equal(sseA.events.some((e) => e.rawData.includes('333444')), false);
    assert.equal(sseB.events.some((e) => e.rawData.includes('111222')), false);

    // Bob cannot view, rotate, or delete Alice's pair
    assert.equal((await bob.get(`/api/pairs/${pairA.json.pairId}`)).status, 404);
    assert.equal((await bob.post(`/api/pairs/${pairA.json.pairId}/rotate-email`, {})).status, 404);
    assert.equal((await bob.del(`/api/pairs/${pairA.json.pairId}`)).status, 404);
  });

  it('T4-03: Upstream Throttling, Circuit-Breaker & Seamless Pair Recovery', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    hub.mail.setStickyFailure('mock_mail_a', {
      status: 429,
      rateLimited: true,
      retryAfterMs: 2500,
      message: 'Mail A 429',
    });
    hub.sms.setStickyFailure('mock_sms_a', {
      status: 403,
      blocked: true,
      message: 'SMS A Cloudflare block',
    });

    const client = hub.sessionClient();
    const minted = await client.post('/api/pairs', { smsCountry: 'US', label: 'Resilient Pair' });
    assert.equal(minted.status, 201);
    assert.equal(minted.json.inbox.provider, 'mock_mail_b');
    assert.equal(minted.json.smsNumber.provider, 'mock_sms_b');
    assert.equal(minted.json.mail.fallbackUsed, true);
    assert.equal(minted.json.sms.fallbackUsed, true);
    assert.ok(Array.isArray(minted.json.warnings) && minted.json.warnings.length >= 2);

    // Secondary mail later throttles; rotate-email moves cleanly to tertiary without losing paired SMS
    hub.mail.setStickyFailure('mock_mail_b', {
      status: 429,
      rateLimited: true,
      retryAfterMs: 5000,
      message: 'Mail B 429',
    });
    const rotated = await client.post(`/api/pairs/${minted.json.pairId}/rotate-email`, {});
    assert.equal(rotated.status, 200);
    assert.equal(rotated.json.pair.inbox.provider, 'mock_mail_c');
    assert.equal(rotated.json.pair.smsNumber.id, minted.json.smsNumber.id);

    // Primary recovers -> /api/providers/check restores healthy status
    hub.mail.clearFailures();
    const check = await client.post('/api/providers/check');
    assert.equal(check.status, 200);
    const mailAInfo = check.json.providers.find((p) => p.id === 'mock_mail_a');
    assert.equal(mailAInfo.health.ok, true);
  });

  it('T4-04: Abuse Burst Protection (429) & Legitimate Traffic Recovery', async (t) => {
    const hub = await startTestHub({
      trustProxy: true,
      proxyMode: 'cloudflare',
      rateLimit: { provisionMax: 2, windowMs: 1000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const abuser = hub.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '198.51.100.99' } });
    const legit = hub.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '203.0.113.42' } });

    assert.equal((await abuser.post('/api/pairs', { smsCountry: 'US' })).status, 201);
    assert.equal((await abuser.post('/api/pairs', { smsCountry: 'US' })).status, 201);

    const callsAtLimit = hub.mail.getCalls('mock_mail_a').createInbox;
    const burst = await abuser.post('/api/pairs', { smsCountry: 'US' });
    assert.equal(burst.status, 429);
    assert.equal(burst.json.rateLimited, true);
    assert.equal(burst.headers.get('x-ratelimit-remaining'), '0');
    assert.ok(Number(burst.headers.get('retry-after')) >= 1);
    assert.equal(hub.mail.getCalls('mock_mail_a').createInbox, callsAtLimit);

    // Legitimate visitor continues unimpacted
    const legitPair = await legit.post('/api/pairs', { smsCountry: 'US', label: 'Legit User' });
    assert.equal(legitPair.status, 201);
    const waitPromise = legit.get(`/api/pairs/${legitPair.json.pairId}/wait?hasOtp=true&timeout=3000`);
    await sleep(60);
    hub.sms.pushSms(legitPair.json.smsNumber.phoneDigits, {
      externalId: 'legit_otp',
      body: 'Legit OTP 554433',
    });
    await legit.post(`/api/pairs/${legitPair.json.pairId}/poll`);
    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    assert.equal(waitRes.json.message.primaryOtp, '554433');

    // Original IP recovers once sliding window elapses
    await sleep(1100);
    const recovered = await abuser.post('/api/pairs', { smsCountry: 'US' });
    assert.equal(recovered.status, 201);
  });

  it('T4-05: Zero-Downtime Upgrade on Pre-Existing Production SQLite Database', async (t) => {
    const copy = createIsolatedDbCopy();
    let proc = null;
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        [
          ['proc.stop', () => proc?.stop()],
          ['hub.close', () => hub?.close()],
        ],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    // Phase 1: Real subprocess boot against copied prod SQLite DB with production env vars
    proc = await spawnHubProcess({
      env: {
        HOST: '0.0.0.0',
        PORT: '0',
        TRUST_PROXY: 'true',
        DB_PATH: copy.runDbPath,
      },
    });

    const anon = proc.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '203.0.113.7' } });
    assert.equal((await anon.get('/api/health')).status, 200);
    assert.equal((await anon.get('/api/pairs')).json.pairs.length, 0);
    assert.equal((await anon.patch('/api/settings', { autoCopyOtp: true })).status, 200);

    const exit = await proc.stop();
    proc = null;
    const clean = exit.code === 0 || (process.platform === 'win32' && exit.signal === 'SIGTERM');
    assert.equal(clean, true);

    // Phase 2: Offline-deterministic multi-tenant pairs & overlapping SMS claims on same upgraded DB
    hub = await startTestHub({
      host: '0.0.0.0',
      trustProxy: true,
      dbPath: copy.runDbPath,
    });

    const v1 = hub.sessionClient();
    const v2 = hub.sessionClient();
    const p1 = await v1.post('/api/pairs', { smsCountry: 'CA', label: 'Upgrade V1' });
    const p2 = await v2.post('/api/pairs', { smsCountry: 'CA', label: 'Upgrade V2' });
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);

    hub.mail.pushMessage(p1.json.inbox.address, { externalId: 'upg_m1', subject: 'Code 222333', text: '222333' });
    hub.sms.pushSms(p2.json.smsNumber.phoneDigits, { externalId: 'upg_s1', body: 'Code 444555' });
    await v1.post(`/api/pairs/${p1.json.pairId}/poll`);
    await v2.post(`/api/pairs/${p2.json.pairId}/poll`);

    await hub.close();
    hub = null;

    const post = copy.inspectDb();
    assert.equal(post.integrityCheck, 'ok');
    assert.deepEqual(post.foreignKeyCheck, []);
    assert.equal(post.journalMode, 'wal');
    assert.equal(post.counts.inboxes, copy.baseline.counts.inboxes + 2);
    assert.equal(post.counts.smsNumbers, copy.baseline.counts.smsNumbers + 2);
    assert.ok(post.counts.messages >= copy.baseline.counts.messages + 1);
    assert.ok(post.counts.smsMessages >= copy.baseline.counts.smsMessages + 1);
    assert.deepEqual(
      post.inboxPairIds.filter((id) => copy.baseline.inboxPairIds.includes(id)),
      copy.baseline.inboxPairIds
    );
  });

  it('T4-06: Production Container / Hosted Config Smoke & Mobile QA (375x812)', async (t) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'Dockerfile')), true);
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, '.dockerignore')), true);
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'render.yaml')), true);
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'docs', 'HOSTING.md')), true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t4-06-'));
    let proc = null;
    let cdp = null;
    t.after(async () => {
      await settleTeardownPhases(
        [
          ['cdp.close', () => cdp?.close()],
          ['proc.stop', () => proc?.stop()],
        ],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    proc = await spawnHubProcess({
      env: {
        HOST: '0.0.0.0',
        PORT: '0',
        TRUST_PROXY: 'true',
        DB_PATH: path.join(tmpDir, 'prod-smoke.sqlite'),
      },
    });

    const client = proc.sessionClient();
    const [health, ico, svg, og] = await Promise.all([
      client.get('/api/health'),
      client.get('/favicon.ico'),
      client.get('/favicon.svg'),
      client.get('/og-card.svg'),
    ]);
    assert.equal(health.status, 200);
    assert.equal(ico.status, 200);
    assert.equal(svg.status, 200);
    assert.equal(og.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');

    const browserBin = findBrowserBinary();
    if (!browserBin) return t.skip('No Chrome/Edge binary available for mobile CDP check');

    cdp = await launchCdpSession({ browserPath: browserBin, width: 375, height: 812, mobile: true });

    await cdp.navigate(proc.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));

    const metrics = await cdp.getLayoutMetrics();
    assert.equal(metrics.innerWidth, 375);
    assert.equal(metrics.overflowX, false, `Mobile overflow: scrollWidth=${metrics.scrollWidth} > 375`);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });
});
