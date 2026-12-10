import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startTestHub } from '../helpers/hub-harness.js';

describe('Tier 1 — F3: Multi-User Session Isolation', () => {
  it('T1-F3-01: GET /api/session mints signed tmh_sid cookie and reuses session on repeat call', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const first = await client.get('/api/session');
    assert.equal(first.status, 200);
    assert.equal(first.json.created, true);
    assert.equal(typeof first.json.sessionId, 'string');
    assert.ok(first.json.sessionId.length > 0);
    assert.equal(typeof first.json.sessionToken, 'string');
    assert.ok(first.json.sessionToken.includes('.'));

    const cookieVal = client.getCookie('tmh_sid');
    assert.ok(cookieVal);
    assert.match(cookieVal, /^[^.]+\.[0-9a-f]{64}$/i);

    const sidCookie = client.getLastSetCookies().find((c) => c.name === 'tmh_sid');
    assert.ok(sidCookie);
    assert.ok(sidCookie.attrs.has('httponly'));
    assert.ok(sidCookie.attrs.has('path=/'));
    assert.ok(sidCookie.attrs.has('samesite=lax'));

    const second = await client.get('/api/session');
    assert.equal(second.status, 200);
    assert.equal(second.json.created, false);
    assert.equal(second.json.sessionId, first.json.sessionId);
  });

  it('T1-F3-02: GET / and provisioning POSTs mint session if absent', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const browserLike = hub.sessionClient();
    const htmlRes = await browserLike.get('/');
    assert.equal(htmlRes.status, 200);
    assert.ok(browserLike.getCookie('tmh_sid'), 'GET / must mint tmh_sid cookie when absent');

    const apiClient = hub.sessionClient();
    const pairRes = await apiClient.post('/api/pairs', { smsCountry: 'US', label: 'Auto Mint' });
    assert.equal(pairRes.status, 201);
    assert.ok(apiClient.getCookie('tmh_sid'), 'POST /api/pairs must set tmh_sid cookie');
    assert.equal(typeof pairRes.json.sessionId, 'string');
    assert.ok(pairRes.json.sessionId.length > 0);
    assert.equal(typeof pairRes.json.sessionToken, 'string');
    assert.ok(pairRes.json.sessionToken.length > 0);
  });

  it('T1-F3-03: Authorization: Bearer & X-Session-Token header auth without cookies', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const creator = hub.sessionClient();
    const sess = await creator.get('/api/session');
    const token = sess.json.sessionToken;
    const createdPair = await creator.post('/api/pairs', { smsCountry: 'US', label: 'Header Auth' });
    assert.equal(createdPair.status, 201);

    const bearerClient = hub.sessionClient({ authMode: 'bearer', sessionToken: token });
    const bearerPair = await bearerClient.get(`/api/pairs/${createdPair.json.pairId}`);
    assert.equal(bearerPair.status, 200);
    assert.equal(bearerPair.json.pairId, createdPair.json.pairId);

    const headerClient = hub.sessionClient({ authMode: 'x-session-token', sessionToken: token });
    const headerList = await headerClient.get('/api/inboxes');
    assert.equal(headerList.status, 200);
    assert.ok(headerList.json.inboxes.some((i) => i.id === createdPair.json.inbox.id));
  });

  it('T1-F3-04: Per-session isolation on all list endpoints (pairs, inboxes, sms/numbers, messages, sms/messages)', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();

    const pairA = await alice.post('/api/pairs', { smsCountry: 'US', label: 'Alice Pair' });
    assert.equal(pairA.status, 201);
    const pairB = await bob.post('/api/pairs', { smsCountry: 'US', label: 'Bob Pair' });
    assert.equal(pairB.status, 201);

    hub.mail.pushMessage(pairA.json.inbox.address, {
      externalId: 'alice_msg_1',
      subject: 'Alice Secret 112233',
      text: 'Code 112233',
    });
    hub.sms.pushSms(pairA.json.smsNumber.phoneDigits, {
      externalId: 'alice_sms_1',
      body: 'Alice SMS 998877',
    });
    const pollA = await alice.post(`/api/pairs/${pairA.json.pairId}/poll`);
    assert.equal(pollA.status, 200);

    const [bPairs, bInboxes, bSms, bMailMsgs, bSmsMsgs] = await Promise.all([
      bob.get('/api/pairs'),
      bob.get('/api/inboxes'),
      bob.get('/api/sms/numbers'),
      bob.get('/api/messages'),
      bob.get('/api/sms/messages'),
    ]);

    assert.equal(bPairs.json.pairs.some((p) => p.pairId === pairA.json.pairId), false);
    assert.equal(bInboxes.json.inboxes.some((i) => i.id === pairA.json.inbox.id), false);
    assert.equal(bSms.json.numbers.some((n) => n.id === pairA.json.smsNumber.id), false);
    assert.equal(bMailMsgs.json.messages.some((m) => m.inboxId === pairA.json.inbox.id), false);
    assert.equal(bSmsMsgs.json.messages.some((m) => m.numberId === pairA.json.smsNumber.id), false);

    const aMailMsgs = await alice.get('/api/messages');
    assert.ok(aMailMsgs.json.messages.some((m) => m.primaryOtp === '112233'));
  });

  it('T1-F3-05: Per-session /api/settings and /api/events SSE scoping', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();

    const sessA = await alice.get('/api/session');
    const sessB = await bob.get('/api/session');

    const patchA = await alice.patch('/api/settings', { autoCopyOtp: true });
    assert.equal(patchA.status, 200);
    assert.equal(patchA.json.settings.autoCopyOtp, true);

    const getBSettings = await bob.get('/api/settings');
    assert.equal(getBSettings.status, 200);
    assert.equal(getBSettings.json.settings.autoCopyOtp, false);

    const sseA = await hub.openSse(alice);
    const sseB = await hub.openSse(bob);

    const connA = await sseA.waitForEvent('connected');
    const connB = await sseB.waitForEvent('connected');
    assert.equal(connA.parsed.payload.sessionId, sessA.json.sessionId);
    assert.equal(connB.parsed.payload.sessionId, sessB.json.sessionId);

    const pairA = await alice.post('/api/pairs', { smsCountry: 'US', label: 'SSE Alice' });
    assert.equal(pairA.status, 201);
    hub.mail.pushMessage(pairA.json.inbox.address, {
      externalId: 'sse_secret_mail',
      subject: 'Private SSE Code 654321',
      text: 'Code 654321',
    });
    await alice.post(`/api/inboxes/${pairA.json.inbox.id}/poll`);

    const msgEvtA = await sseA.waitForEvent(
      'message.received',
      (evt) => evt.parsed?.payload?.message?.primaryOtp === '654321'
    );
    assert.ok(msgEvtA);

    // Emit a public event to flush Bob's stream and verify Alice's private event was NOT sent to Bob
    await bob.post('/api/providers/check');
    await sseB.waitForEvent('providers.checked');

    const leakedToBob = sseB.events.some(
      (evt) => evt.event === 'message.received' || evt.rawData.includes('654321')
    );
    assert.equal(leakedToBob, false);
  });
});

describe('Tier 1 — F4: Rate Limiting & Security Headers', () => {
  it('T1-F4-01: Production security headers on HTML, API JSON, and SSE responses', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const htmlRes = await client.get('/');
    const apiRes = await client.get('/api/health');
    const sse = await hub.openSse(client);

    for (const [label, headers] of [
      ['GET /', htmlRes.headers],
      ['GET /api/health', apiRes.headers],
      ['GET /api/events', sse.headers],
    ]) {
      assert.equal(headers.get('x-content-type-options'), 'nosniff', `${label} missing nosniff`);
      assert.equal(headers.get('x-frame-options'), 'DENY', `${label} missing X-Frame-Options: DENY`);
      assert.equal(headers.get('referrer-policy'), 'no-referrer', `${label} missing Referrer-Policy`);
      assert.ok(headers.get('permissions-policy'), `${label} missing Permissions-Policy`);
      assert.equal(headers.get('cross-origin-opener-policy'), 'same-origin', `${label} missing COOP`);
      const csp = headers.get('content-security-policy') || '';
      assert.ok(csp.includes("frame-ancestors 'none'"), `${label} CSP missing frame-ancestors 'none'`);
      assert.ok(csp.includes('frame-src'), `${label} CSP missing frame-src`);
    }
  });

  it('T1-F4-02: Non-wildcard CORS on same-origin vs untrusted origin', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const sameOriginRes = await client.get('/api/health', {
      headers: { origin: hub.url },
    });
    assert.equal(sameOriginRes.status, 200);
    assert.equal(sameOriginRes.headers.get('access-control-allow-origin'), hub.url);

    const untrustedRes = await client.get('/api/health', {
      headers: { origin: 'https://evil.example' },
    });
    const acao = untrustedRes.headers.get('access-control-allow-origin');
    assert.notEqual(acao, '*');
    assert.notEqual(acao, 'https://evil.example');
  });

  it('T1-F4-03: /favicon.ico and /favicon.svg return 200 with valid SVG/icon content', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const ico = await client.get('/favicon.ico');
    const svg = await client.get('/favicon.svg');

    assert.equal(ico.status, 200);
    assert.ok(ico.rawText.length > 0);
    assert.ok((ico.headers.get('content-type') || '').length > 0);

    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type') || '', /image\/svg\+xml/i);
    assert.ok(svg.rawText.includes('<svg'));
  });

  it('T1-F4-04: Sliding-window rate limit headers on normal API calls', async (t) => {
    const hub = await startTestHub({
      rateLimit: { apiMax: 10, windowMs: 10_000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const res = await client.get('/api/inboxes');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-ratelimit-limit'), '10');
    assert.equal(res.headers.get('x-ratelimit-remaining'), '9');
    const resetVal = Number(res.headers.get('x-ratelimit-reset'));
    assert.ok(Number.isFinite(resetVal) && resetVal > 0);
  });

  it('T1-F4-05: Provisioning 429 JSON contract and Retry-After headers', async (t) => {
    const hub = await startTestHub({
      rateLimit: { provisionMax: 2, windowMs: 10_000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const r1 = await client.post('/api/inboxes', { provider: 'auto', prefix: 'rl1' });
    const r2 = await client.post('/api/inboxes', { provider: 'auto', prefix: 'rl2' });
    const r3 = await client.post('/api/inboxes', { provider: 'auto', prefix: 'rl3' });

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r3.status, 429);
    assert.equal(r3.json.rateLimited, true);
    assert.ok(typeof r3.json.error === 'string' && r3.json.error.length > 0);
    assert.ok(typeof r3.json.retryAfterMs === 'number' && r3.json.retryAfterMs > 0);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);
    assert.equal(r3.headers.get('x-ratelimit-remaining'), '0');
  });
});
