import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sleep, startTestHub } from '../helpers/hub-harness.js';

describe('Tier 1 — F5: Email & SMS Failover Hardening', () => {
  it('T1-F5-01: Email auto-failover records fallbackUsed, attempts, and warnings', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    hub.mail.setFailNext('mock_mail_a', { status: 503, message: 'Primary upstream 503' });
    const client = hub.sessionClient();
    const res = await client.post('/api/inboxes', { provider: 'auto', prefix: 'failover_ok' });

    assert.equal(res.status, 201);
    assert.equal(res.json.inbox.provider, 'mock_mail_b');
    assert.equal(res.json.fallbackUsed, true);
    assert.ok(Array.isArray(res.json.attempts) && res.json.attempts.length >= 2);
    assert.equal(res.json.attempts[0].ok, false);
    assert.equal(res.json.attempts[1].ok, true);
    assert.ok(Array.isArray(res.json.warnings) && res.json.warnings.length >= 1);
  });

  it('T1-F5-02: Transient non-429 circuit-breaker cools down failing provider and degrades health', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    hub.mail.setStickyFailure('mock_mail_a', { status: 503, message: 'Transient 503 outage' });
    const client = hub.sessionClient();

    const first = await client.post('/api/inboxes', { provider: 'auto', prefix: 'cb1' });
    assert.equal(first.status, 201);
    assert.equal(first.json.fallbackUsed, true);
    const callsAfterFirst = hub.mail.getCalls('mock_mail_a').createInbox;
    assert.equal(callsAfterFirst, 1);

    const providersRes = await client.get('/api/providers');
    assert.equal(providersRes.status, 200);
    const primaryInfo = providersRes.json.providers.find((p) => p.id === 'mock_mail_a');
    assert.ok(primaryInfo);
    assert.equal(primaryInfo.inCooldown, true);
    assert.equal(primaryInfo.health.ok, false);

    const second = await client.post('/api/inboxes', { provider: 'auto', prefix: 'cb2' });
    assert.equal(second.status, 201);
    assert.equal(second.json.attempts.length, 1);
    assert.equal(
      hub.mail.getCalls('mock_mail_a').createInbox,
      1,
      'Cooled-down primary provider must be skipped on subsequent auto mint'
    );
  });

  it('T1-F5-03: SMS auto-failover, unclaimed selection, and baseline isHistorical tagging', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    hub.sms.setStickyFailure('mock_sms_a', { status: 503, message: 'SMS A unavailable' });
    const client = hub.sessionClient();

    const claim1 = await client.post('/api/sms/numbers', { provider: 'auto', country: 'US' });
    assert.equal(claim1.status, 201);
    assert.equal(claim1.json.number.provider, 'mock_sms_b');
    assert.equal(claim1.json.fallbackUsed, true);

    const msgs1 = await client.get(`/api/sms/numbers/${claim1.json.number.id}/messages`);
    assert.equal(msgs1.status, 200);
    assert.ok(msgs1.json.messages.length >= 1);
    assert.equal(msgs1.json.messages[0].isHistorical, true);

    const claim2 = await client.post('/api/sms/numbers', { provider: 'auto', country: 'US' });
    assert.equal(claim2.status, 201);
    assert.notEqual(
      claim2.json.number.phoneDigits,
      claim1.json.number.phoneDigits,
      'Should skip already-claimed number in the same session when alternatives exist'
    );
  });

  it('T1-F5-04: Pair creation and rotation failover with warnings propagation', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    hub.mail.setFailNext('mock_mail_a', { status: 429, rateLimited: true, retryAfterMs: 5000 });
    const client = hub.sessionClient();

    const pairRes = await client.post('/api/pairs', { smsCountry: 'US', label: 'Rotate Pair' });
    assert.equal(pairRes.status, 201);
    assert.equal(pairRes.json.inbox.provider, 'mock_mail_b');
    assert.ok(Array.isArray(pairRes.json.warnings) && pairRes.json.warnings.length >= 1);

    const rotMail = await client.post(`/api/pairs/${pairRes.json.pairId}/rotate-email`, {});
    assert.equal(rotMail.status, 200);
    assert.notEqual(rotMail.json.pair.inbox.id, pairRes.json.inbox.id);
    assert.notEqual(rotMail.json.pair.inbox.provider, pairRes.json.inbox.provider);

    const rotSms = await client.post(`/api/pairs/${pairRes.json.pairId}/rotate-sms`, { country: 'US' });
    assert.equal(rotSms.status, 200);
    assert.notEqual(rotSms.json.pair.smsNumber.phoneDigits, pairRes.json.smsNumber.phoneDigits);
  });

  it('T1-F5-05: Unified /api/pairs/:id/wait resolves on live SMS OTP while ignoring historical OTPs', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const pair = await client.post('/api/pairs', { smsCountry: 'US', label: 'Wait SMS OTP' });
    assert.equal(pair.status, 201);

    const waitPromise = client.get(`/api/pairs/${pair.json.pairId}/wait?hasOtp=true&timeout=5000`);
    await sleep(100);

    hub.sms.pushSms(pair.json.smsNumber.phoneDigits, {
      externalId: 'live_pair_sms_otp',
      sender: 'CloudApp',
      body: 'Your CloudApp OTP is 847291',
      ageText: 'just now',
    });
    await client.post(`/api/pairs/${pair.json.pairId}/poll`);

    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    assert.equal(waitRes.json.matched, true);
    assert.equal(waitRes.json.channel, 'sms');
    assert.equal(waitRes.json.message.primaryOtp, '847291');
    assert.equal(waitRes.json.message.isHistorical, false);
  });

  it('T1-F5-06: Idle SMS channel auto-pause stops background polling churn', async (t) => {
    const prevIdleTtl = process.env.SMS_IDLE_TTL_MS;
    let hub = null;
    t.after(async () => {
      try {
        if (hub) await hub.close();
      } finally {
        if (prevIdleTtl === undefined) delete process.env.SMS_IDLE_TTL_MS;
        else process.env.SMS_IDLE_TTL_MS = prevIdleTtl;
      }
    });

    process.env.SMS_IDLE_TTL_MS = '500';
    hub = await startTestHub({
      smsIdleAutoPauseMs: 500,
      smsIdleTtlMs: 500,
      defaultPollIntervalMs: 2000,
    });

    const client = hub.sessionClient();
    const claimed = await client.post('/api/sms/numbers', { provider: 'mock_sms_a', country: 'US' });
    assert.equal(claimed.status, 201);
    const numId = claimed.json.number.id;

    // Wait >= 2 SmsPoller 1000ms ticks past the 500ms idle TTL
    await sleep(2500);

    const afterIdle = await client.get(`/api/sms/numbers/${numId}`);
    assert.equal(afterIdle.status, 200);
    assert.ok(
      afterIdle.json.number.status === 'paused' || afterIdle.json.number.autoPoll === false,
      `Expected idle SMS channel to auto-pause, got status=${afterIdle.json.number.status}, autoPoll=${afterIdle.json.number.autoPoll}`
    );

    const callsAtPause = hub.sms.getCalls('mock_sms_a').fetchMessages;
    await sleep(1600);
    assert.equal(
      hub.sms.getCalls('mock_sms_a').fetchMessages,
      callsAtPause,
      'fetchMessages call count must stop growing after idle SMS auto-pause'
    );
  });
});
