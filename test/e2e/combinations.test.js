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

describe('Tier 3 — Cross-Feature Pairwise Combinations (T3-01..T3-10)', () => {
  it('T3-01 (F3+F5+F7): Session Isolation + SSE + Pair Rotation', async (t) => {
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

    const pairA = await alice.post('/api/pairs', { smsCountry: 'US', label: 'A' });
    const pairB = await bob.post('/api/pairs', { smsCountry: 'US', label: 'B' });
    assert.equal(pairA.status, 201);
    assert.equal(pairB.status, 201);

    const rotMail = await alice.post(`/api/pairs/${pairA.json.pairId}/rotate-email`, {});
    const rotSms = await alice.post(`/api/pairs/${pairA.json.pairId}/rotate-sms`, { country: 'US' });
    assert.equal(rotMail.status, 200);
    assert.equal(rotSms.status, 200);

    await sseA.waitForEvent('pair.updated');
    await sseA.waitForEvent('inbox.deleted');
    await sseA.waitForEvent('sms.deleted');

    // Flush Bob's stream with a public check and verify Alice's private events never reached Bob
    await bob.post('/api/providers/check');
    await sseB.waitForEvent('providers.checked');

    const bobSawAlice = sseB.events.some(
      (e) =>
        e.rawData.includes(pairA.json.pairId) ||
        e.rawData.includes(pairA.json.inbox.id) ||
        e.rawData.includes(pairA.json.smsNumber.id)
    );
    assert.equal(bobSawAlice, false);

    const aliceInboxes = await alice.get('/api/inboxes');
    assert.equal(aliceInboxes.json.inboxes.some((i) => i.id === pairA.json.inbox.id), false);
    assert.equal(aliceInboxes.json.inboxes.some((i) => i.id === rotMail.json.pair.inbox.id), true);
  });

  it('T3-02 (F4+F5): Rate Limiting + Provider Failover + Window Recovery', async (t) => {
    const hub = await startTestHub({
      rateLimit: { provisionMax: 3, windowMs: 1000 },
    });
    t.after(async () => {
      await hub.close();
    });

    hub.mail.setStickyFailure('mock_mail_a', { status: 503, message: 'Primary 503' });
    const client = hub.sessionClient();

    for (let i = 0; i < 3; i += 1) {
      const r = await client.post('/api/pairs', { smsCountry: 'US', label: `RL_${i}` });
      assert.equal(r.status, 201);
      assert.notEqual(r.json.inbox.provider, 'mock_mail_a');
      if (i === 0) {
        assert.equal(r.json.mail.fallbackUsed, true);
        assert.ok(Array.isArray(r.json.warnings) && r.json.warnings.length >= 1);
      }
    }
    assert.equal(
      hub.mail.getCalls('mock_mail_a').createInbox,
      1,
      'mock_mail_a should trip circuit-breaker on i=0 and be skipped on i=1,2'
    );

    const callsBefore429 = hub.mail.getCalls('mock_mail_b').createInbox;
    const blocked = await client.post('/api/pairs', { smsCountry: 'US', label: 'RL_429' });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.rateLimited, true);
    assert.equal(blocked.headers.get('x-ratelimit-remaining'), '0');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    assert.equal(
      hub.mail.getCalls('mock_mail_b').createInbox,
      callsBefore429,
      '429 rate-limited request must not invoke upstream providers'
    );

    await sleep(1120);
    const recovered = await client.post('/api/pairs', { smsCountry: 'US', label: 'RL_recovered' });
    assert.equal(recovered.status, 201);
  });

  it('T3-03 (F2+F3+F5): Migrated DB + Concurrent Multi-Session Same-Number SMS Claim inside Pairs', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    hub = await startTestHub({ dbPath: copy.runDbPath });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();

    // Only mock_sms_a has CA (+14165550101), so both pairs deterministically claim the same provider + phoneDigits
    const [pairA, pairB] = await Promise.all([
      alice.post('/api/pairs', { smsCountry: 'CA', label: 'CA_Alice' }),
      bob.post('/api/pairs', { smsCountry: 'CA', label: 'CA_Bob' }),
    ]);

    assert.equal(pairA.status, 201);
    assert.equal(pairB.status, 201);
    assert.equal(pairA.json.smsNumber.phoneDigits, '14165550101');
    assert.equal(pairB.json.smsNumber.phoneDigits, '14165550101');
    assert.notEqual(pairA.json.smsNumber.id, pairB.json.smsNumber.id);

    // Ensure Bob's claim did NOT overwrite Alice's pairId
    const checkA = await alice.get(`/api/pairs/${pairA.json.pairId}`);
    assert.equal(checkA.status, 200);
    assert.equal(checkA.json.smsNumber.pairId, pairA.json.pairId);

    hub.sms.pushSms('14165550101', { externalId: 'ca_shared_otp', body: 'Shared CA code 246810' });
    await alice.post(`/api/pairs/${pairA.json.pairId}/poll`);
    await bob.post(`/api/pairs/${pairB.json.pairId}/poll`);

    const aMsgs = (await alice.get(`/api/sms/numbers/${pairA.json.smsNumber.id}/messages`)).json.messages;
    const bMsgs = (await bob.get(`/api/sms/numbers/${pairB.json.smsNumber.id}/messages`)).json.messages;
    assert.ok(aMsgs.some((m) => m.primaryOtp === '246810'));
    assert.ok(bMsgs.some((m) => m.primaryOtp === '246810'));

    await hub.close();
    hub = null;

    const post = copy.inspectDb();
    assert.equal(post.integrityCheck, 'ok');
    assert.deepEqual(post.foreignKeyCheck, []);
    assert.equal(post.counts.inboxes, copy.baseline.counts.inboxes + 2);
    assert.equal(post.counts.smsNumbers, copy.baseline.counts.smsNumbers + 2);
  });

  it('T3-04 (F4+F6+F7): Security Headers/CSP + HTML srcdoc + Favicon + CDP Zero-Error Desktop & Mobile', async (t) => {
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

    const client = hub.sessionClient();
    const htmlRes = await client.get('/');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await client.get('/favicon.ico')).status, 200);
    assert.equal((await client.get('/og-card.svg')).status, 200);

    cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800 });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));
    await cdp.click('#btnQuickPair');
    await cdp.waitFor(() => document.querySelector('#activePairBanner')?.textContent.includes('@'));

    const addr = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    hub.mail.pushMessage(addr, {
      externalId: 't3_04_mail',
      subject: 'Security Check 918273',
      text: 'Verify https://app.mock/go?t=1 code 918273',
      html: '<script>window.__evil=1;</script><p>Code <b>918273</b></p><a href="https://app.mock/go?t=1">Go</a>',
    });

    await cdp.click('#btnPollAll');
    await cdp.waitFor(() => document.querySelector('#messageList')?.textContent.includes('918273'));
    await cdp.evaluate('document.querySelector("#messageList .message-card, #messageList > *").click()');
    await cdp.waitFor(() => (document.querySelector('#readerIframe')?.getAttribute('srcdoc') || '').includes('918273'));

    assert.equal((await cdp.getLayoutMetrics()).overflowX, false);
    await cdp.setViewport({ width: 375, height: 812, mobile: true });
    assert.equal((await cdp.getLayoutMetrics()).overflowX, false);

    assert.deepEqual(await cdp.evaluate('window.__tmhCspViolations || []'), []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T3-05 (F1+F2+F3): Env Config + Migrated DB + Session Persistence Across Restart', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub1 = null;
    let hub2 = null;
    t.after(async () => {
      await settleTeardownPhases(
        [
          ['hub1.close', () => hub1?.close()],
          ['hub2.close', () => hub2?.close()],
        ],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    const fixedSecret = 't3-05-fixed-secret-value-abcdef';
    hub1 = await startTestHub({
      host: '0.0.0.0',
      trustProxy: true,
      sessionSecret: fixedSecret,
      dbPath: copy.runDbPath,
    });

    const alice = hub1.sessionClient({
      defaultHeaders: { 'x-forwarded-proto': 'https', 'cf-connecting-ip': '203.0.113.55' },
    });
    const pairA = await alice.post('/api/pairs', { smsCountry: 'US', label: 'Persist Across Reboot' });
    assert.equal(pairA.status, 201);
    assert.ok(alice.getLastSetCookies().some((c) => c.name === 'tmh_sid' && c.attrs.has('secure')));
    const savedCookie = alice.getCookie('tmh_sid');

    await hub1.close();
    hub1 = null;

    hub2 = await startTestHub({
      host: '0.0.0.0',
      trustProxy: true,
      sessionSecret: fixedSecret,
      dbPath: copy.runDbPath,
    });

    const alice2 = hub2.sessionClient();
    alice2.setCookie('tmh_sid', savedCookie);
    assert.equal((await alice2.get(`/api/pairs/${pairA.json.pairId}`)).status, 200);

    const bob = hub2.sessionClient();
    assert.equal((await bob.get(`/api/pairs/${pairA.json.pairId}`)).status, 404);

    await hub2.close();
    hub2 = null;

    const post = copy.inspectDb();
    assert.equal(post.integrityCheck, 'ok');
    assert.equal(post.counts.inboxes, copy.baseline.counts.inboxes + 1);
  });

  it('T3-06 (F3+F4+F5): Session Isolation under 429 Rate Limit Exhaustion', async (t) => {
    const hub = await startTestHub({
      trustProxy: true,
      proxyMode: 'cloudflare',
      rateLimit: { provisionMax: 2, windowMs: 10_000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const visitorA = hub.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '10.0.0.1' } });
    const visitorB = hub.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '10.0.0.2' } });

    assert.equal((await visitorA.post('/api/pairs', { smsCountry: 'US' })).status, 201);
    assert.equal((await visitorA.post('/api/pairs', { smsCountry: 'US' })).status, 201);
    assert.equal((await visitorA.post('/api/pairs', { smsCountry: 'US' })).status, 429);

    const bPair = await visitorB.post('/api/pairs', { smsCountry: 'US', label: 'Unblocked B' });
    assert.equal(bPair.status, 201);
    const waitPromise = visitorB.get(`/api/pairs/${bPair.json.pairId}/wait?hasOtp=true&timeout=3000`);
    await sleep(60);
    hub.mail.pushMessage(bPair.json.inbox.address, {
      externalId: 'b_unblocked_otp',
      subject: 'Code 135790',
      text: '135790',
    });
    await visitorB.post(`/api/pairs/${bPair.json.pairId}/poll`);
    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    assert.equal(waitRes.json.message.primaryOtp, '135790');
  });

  it('T3-07 (F1+F8): Packaging Config (Dockerfile / render.yaml / HOSTING.md) aligns with Subprocess Startup', async (t) => {
    const dockerfile = fs.readFileSync(path.join(PROJECT_ROOT, 'Dockerfile'), 'utf8');
    const renderYaml = fs.readFileSync(path.join(PROJECT_ROOT, 'render.yaml'), 'utf8');
    const hostingDoc = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'HOSTING.md'), 'utf8');

    assert.match(dockerfile, /HOST\s*=?\s*0\.0\.0\.0/);
    assert.match(renderYaml, /0\.0\.0\.0/);
    assert.match(renderYaml, /TRUST_PROXY/);
    assert.match(hostingDoc, /HOST=0\.0\.0\.0|0\.0\.0\.0/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t3-07-'));
    let proc = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['proc.stop', () => proc?.stop()],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    proc = await spawnHubProcess({
      env: {
        HOST: '0.0.0.0',
        PORT: '0',
        TRUST_PROXY: 'true',
        DB_PATH: path.join(tmpDir, 'otp-hub.sqlite'),
      },
    });

    const health = await proc.sessionClient().get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const exit = await proc.stop();
    proc = null;
    const clean = exit.code === 0 || (process.platform === 'win32' && exit.signal === 'SIGTERM');
    assert.equal(clean, true);
  });

  it('T3-08 (F3+F5): Concurrent Cross-Session /wait and inbox.expired Isolation', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();
    const sseA = await hub.openSse(alice);
    const sseB = await hub.openSse(bob);

    const pairA = await alice.post('/api/pairs', { smsCountry: 'US' });
    const pairB = await bob.post('/api/pairs', { smsCountry: 'US' });

    const waitB = bob.get(`/api/pairs/${pairB.json.pairId}/wait?hasOtp=true&timeout=4000`);
    await sleep(60);

    // Expire Alice's inbox
    hub.mail.markAddressExpired(pairA.json.inbox.address);
    const pollA = await alice.post(`/api/inboxes/${pairA.json.inbox.id}/poll`);
    assert.equal(pollA.json.expired, true);
    await sseA.waitForEvent('inbox.expired');

    // Deliver Bob's OTP
    hub.mail.pushMessage(pairB.json.inbox.address, {
      externalId: 'bob_otp_t308',
      subject: 'Your code is 654987',
      text: '654987',
    });
    await bob.post(`/api/pairs/${pairB.json.pairId}/poll`);

    const waitRes = await waitB;
    assert.equal(waitRes.status, 200);
    assert.equal(waitRes.json.channel, 'mail');
    assert.equal(waitRes.json.message.primaryOtp, '654987');

    assert.equal(
      sseB.events.some((e) => e.event === 'inbox.expired'),
      false,
      "Alice's inbox.expired must not leak to Bob's SSE"
    );
  });

  it('T3-09 (F4+F6): Gzip Compression + Security Headers on Static Assets and API JSON', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    for (const assetPath of ['/', '/styles.css', '/app.js']) {
      const res = await fetch(`${hub.url}${assetPath}`, {
        headers: { 'accept-encoding': 'gzip' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-encoding'), 'gzip', `${assetPath} should be gzipped`);
      assert.match(res.headers.get('vary') || '', /Accept-Encoding/i);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      const text = await res.text();
      assert.ok(text.length > 500);
    }
  });

  it('T3-10 (F6+F7): Responsive Mobile CDP + Serialized Bootstrap + Per-Session Settings Persistence', async (t) => {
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
    cdp = await launchCdpSession({ browserPath: browserBin, width: 375, height: 812, mobile: true });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));
    assert.equal((await cdp.getLayoutMetrics()).overflowX, false);

    // Open Settings modal, toggle autoCopyOtp, and save
    await cdp.click('#btnSettings');
    await cdp.waitFor(() => !document.querySelector('#settingsBackdrop')?.classList.contains('hidden'));
    await cdp.evaluate(`
      (() => {
        const cb = document.querySelector('#setAutoCopyOtp');
        cb.checked = true;
        document.querySelector('#settingsForm').requestSubmit();
      })()
    `);
    await cdp.waitFor(() => document.querySelector('#settingsBackdrop')?.classList.contains('hidden'));

    // Reload page in same browser session and verify autoCopyOtp persisted
    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));
    await cdp.click('#btnSettings');
    await cdp.waitFor(() => !document.querySelector('#settingsBackdrop')?.classList.contains('hidden'));
    const persisted = await cdp.evaluate('document.querySelector("#setAutoCopyOtp").checked');
    assert.equal(persisted, true);

    // Separate session must still have default autoCopyOtp: false
    const separateClient = hub.sessionClient();
    const separateSettings = await separateClient.get('/api/settings');
    assert.equal(separateSettings.json.settings.autoCopyOtp, false);

    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });
});
