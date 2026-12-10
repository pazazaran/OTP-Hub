import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { findBrowserBinary, launchCdpSession } from '../helpers/cdp-client.js';
import {
  createIsolatedDbCopy,
  parseHubStdoutUrl,
  PROJECT_ROOT,
  removeDirWithRetries,
  runHubProcessExpectExit,
  settleTeardown,
  settleTeardownPhases,
  sleep,
  spawnHubProcess,
  startTestHub,
} from '../helpers/hub-harness.js';

function parseColorToRgb(colorStr) {
  const raw = String(colorStr || '').trim();
  if (raw.startsWith('#')) {
    const clean = raw.slice(1);
    const full =
      clean.length === 3 || clean.length === 4
        ? clean
            .slice(0, 3)
            .split('')
            .map((c) => c + c)
            .join('')
        : clean.slice(0, 6);
    const num = Number.parseInt(full, 16);
    if (Number.isNaN(num)) return null;
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(raw);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  return null;
}

function relativeLuminance([r, g, b]) {
  const linearize = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(colorA, colorB) {
  const rgbA = parseColorToRgb(colorA);
  const rgbB = parseColorToRgb(colorB);
  if (!rgbA || !rgbB) {
    throw new Error(`Unsupported color format for contrast calculation: "${colorA}" vs "${colorB}"`);
  }
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

async function verifyPortBoundaryBehavior(portValue, dbPath) {
  const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'src/index.js'], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: portValue, DB_PATH: dbPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });

  child.stdout.on('data', (c) => {
    stdout += c.toString('utf8');
  });

  try {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (exitInfo) {
        assert.notEqual(exitInfo.code, 0, `Invalid PORT=${portValue} must not exit 0 silently`);
        return;
      }
      const parsed = parseHubStdoutUrl(stdout);
      if (parsed) {
        const boundPort = parsed.port;
        assert.ok(boundPort >= 1 && boundPort <= 65535, `Expected valid port, got ${boundPort}`);
        const res = await fetch(`http://127.0.0.1:${boundPort}/api/health`);
        assert.equal(res.status, 200);
        return;
      }
      await sleep(40);
    }
    assert.fail(`PORT=${portValue} neither bound cleanly nor exited within 5s`);
  } finally {
    if (!exitInfo) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      await Promise.race([exitPromise, sleep(2000)]);
      if (!exitInfo) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        await Promise.race([exitPromise, sleep(1000)]);
      }
    }
  }
}

describe('Tier 2 — F1 Boundaries: Network & Env Config', () => {
  it('T2-F1-01: Empty-string PORT="" falls back to 3847 and whitespace HOST is trimmed', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f1-01-'));
    let proc = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['proc.stop', () => proc?.stop()],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    // 1. Trimmed whitespace HOST binds cleanly on ephemeral port
    proc = await spawnHubProcess({
      env: { HOST: '  127.0.0.1  ', PORT: '0', DB_PATH: path.join(tmpDir, 'trim.sqlite') },
    });
    assert.equal(proc.boundHost, '127.0.0.1');
    await proc.stop();
    proc = null;

    // 2. Empty PORT="" falls back to 3847 (if 3847 is already occupied on host, verify exact 127.0.0.1:3847 target)
    try {
      proc = await spawnHubProcess({
        env: { HOST: '  127.0.0.1  ', PORT: '', DB_PATH: path.join(tmpDir, 'hub.sqlite') },
      });
      assert.equal(proc.boundHost, '127.0.0.1');
      assert.equal(proc.port, 3847, 'Empty PORT="" must fall back to default 3847, not 0');
    } catch (err) {
      assert.match(err.message, /EADDRINUSE[\s\S]*127\.0\.0\.1:3847/, `Unexpected error for PORT="": ${err.message}`);
    }
  });

  it('T2-F1-02: Non-numeric and out-of-range PORT (abc, 99999) clamps safely or exits non-zero cleanly', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f1-02-'));
    t.after(async () => {
      await removeDirWithRetries(tmpDir);
    });

    await verifyPortBoundaryBehavior('abc', path.join(tmpDir, 'abc.sqlite'));
    await verifyPortBoundaryBehavior('99999', path.join(tmpDir, 'high.sqlite'));
  });

  it('T2-F1-03: Invalid HOST fails fast with non-zero exit and zero hung timers', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f1-03-'));
    t.after(async () => {
      await removeDirWithRetries(tmpDir);
    });

    const res = await runHubProcessExpectExit({
      env: { HOST: '999.999.999.999', PORT: '0', DB_PATH: path.join(tmpDir, 'badhost.sqlite') },
      timeoutMs: 6000,
    });
    assert.equal(res.timedOut, false, 'Invalid HOST must fail fast without hanging');
    assert.notEqual(res.code, 0);
  });

  it('T2-F1-04: TRUST_PROXY=false ignores spoofed X-Forwarded-For headers in rate limiter', async (t) => {
    const hub = await startTestHub({
      trustProxy: false,
      rateLimit: { provisionMax: 1, windowMs: 10_000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const c1 = hub.sessionClient({ defaultHeaders: { 'x-forwarded-for': '1.1.1.1' } });
    const c2 = hub.sessionClient({ defaultHeaders: { 'x-forwarded-for': '2.2.2.2' } });

    const r1 = await c1.post('/api/inboxes', { provider: 'auto', prefix: 'spoof1' });
    const r2 = await c2.post('/api/inboxes', { provider: 'auto', prefix: 'spoof2' });

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 429, 'Spoofed X-Forwarded-For must be ignored when TRUST_PROXY=false');
  });

  it('T2-F1-05: TRUST_PROXY=true + proxyMode=cloudflare isolates rate-limit buckets by CF-Connecting-IP', async (t) => {
    const hub = await startTestHub({
      trustProxy: true,
      proxyMode: 'cloudflare',
      rateLimit: { provisionMax: 1, windowMs: 10_000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const c1 = hub.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '198.51.100.1' } });
    const c2 = hub.sessionClient({ defaultHeaders: { 'cf-connecting-ip': '198.51.100.2' } });

    const r1 = await c1.post('/api/inboxes', { provider: 'auto', prefix: 'cf1' });
    const r2 = await c2.post('/api/inboxes', { provider: 'auto', prefix: 'cf2' });

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
  });
});

describe('Tier 2 — F2 Boundaries: SQLite Migration & Storage', () => {
  it('T2-F2-01: Concurrent same-number SMS claim across 2 sessions on migrated DB without UNIQUE collision', async (t) => {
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

    const payload = { provider: 'mock_sms_a', phoneDigits: '15550101001', country: 'US' };
    const [resA, resB] = await Promise.all([
      alice.post('/api/sms/numbers', payload),
      bob.post('/api/sms/numbers', payload),
    ]);

    assert.equal(resA.status, 201);
    assert.equal(resB.status, 201);
    assert.notEqual(resA.json.number.id, resB.json.number.id);

    await hub.close();
    hub = null;
    const post = copy.inspectDb();
    assert.deepEqual(post.foreignKeyCheck, []);
    assert.equal(post.integrityCheck, 'ok');
  });

  it('T2-F2-02: Pre-existing legacy rows are invisible to new anonymous visitors while remaining intact', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    hub = await startTestHub({ dbPath: copy.runDbPath });

    const visitor = hub.sessionClient();
    const [pairsRes, inboxesRes, smsRes] = await Promise.all([
      visitor.get('/api/pairs'),
      visitor.get('/api/inboxes'),
      visitor.get('/api/sms/numbers'),
    ]);

    assert.equal(pairsRes.json.pairs.length, 0);
    assert.equal(inboxesRes.json.inboxes.length, 0);
    assert.equal(smsRes.json.numbers.length, 0);

    await hub.close();
    hub = null;
    const post = copy.inspectDb();
    assert.equal(post.counts.inboxes, copy.baseline.counts.inboxes);
    assert.equal(post.counts.smsNumbers, copy.baseline.counts.smsNumbers);
  });

  it('T2-F2-03: Idempotent re-migration across multiple restarts preserves rows and session_secret', async (t) => {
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

    hub1 = await startTestHub({ dbPath: copy.runDbPath });
    const c1 = hub1.sessionClient();
    await c1.get('/api/session');
    const cookie1 = c1.getCookie('tmh_sid');
    await hub1.close();
    hub1 = null;

    const mid = copy.inspectDb();
    const secretRow1 = mid.settingsRows.find((r) => r.key === 'session_secret');

    hub2 = await startTestHub({ dbPath: copy.runDbPath });
    const c2 = hub2.sessionClient();
    c2.setCookie('tmh_sid', cookie1);
    const reused = await c2.get('/api/session');
    assert.equal(reused.status, 200);
    assert.equal(reused.json.created, false, 'Persisted auto-generated session_secret must survive restart');
    await hub2.close();
    hub2 = null;

    const post = copy.inspectDb();
    assert.equal(post.counts.inboxes, copy.baseline.counts.inboxes);
    assert.equal(post.counts.smsMessages, copy.baseline.counts.smsMessages);
    if (secretRow1) {
      const secretRow2 = post.settingsRows.find((r) => r.key === 'session_secret');
      assert.equal(secretRow2?.value_json, secretRow1.value_json);
    }
  });

  it('T2-F2-04: Fresh empty DB startup inside nested non-existent directory', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f2-04-'));
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    const nestedDb = path.join(tmpDir, 'nested', 'deep', 'fresh.sqlite');
    hub = await startTestHub({ dbPath: nestedDb });

    const health = await hub.sessionClient().get('/api/health');
    assert.equal(health.status, 200);
    await hub.close();
    hub = null;

    assert.equal(fs.existsSync(nestedDb), true);
  });

  it('T2-F2-05: Corrupted JSON in legacy tags_json / settings column falls back safely without SyntaxError', async (t) => {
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

    hub1 = await startTestHub({ dbPath: copy.runDbPath });
    const client = hub1.sessionClient();
    const created = await client.post('/api/inboxes', { provider: 'auto', prefix: 'badjson' });
    assert.equal(created.status, 201);
    const cookie = client.getCookie('tmh_sid');
    await hub1.close();
    hub1 = null;

    copy.mutateRunDb((db) => {
      db.prepare("UPDATE inboxes SET tags_json = '{bad_json' WHERE id = ?").run(created.json.inbox.id);
    });

    hub2 = await startTestHub({ dbPath: copy.runDbPath });
    const client2 = hub2.sessionClient();
    client2.setCookie('tmh_sid', cookie);
    const listRes = await client2.get('/api/inboxes');
    assert.equal(listRes.status, 200);
    const row = listRes.json.inboxes.find((i) => i.id === created.json.inbox.id);
    assert.ok(row);
    assert.deepEqual(row.tags, []);
  });
});

describe('Tier 2 — F3 Boundaries: Session Isolation & Forgery', () => {
  it('T2-F3-01: Tampered or forged tmh_sid cookie is rejected and replaced with fresh session', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const victim = hub.sessionClient();
    const pair = await victim.post('/api/pairs', { smsCountry: 'US' });
    assert.equal(pair.status, 201);
    const victimId = pair.json.sessionId;

    const attacker = hub.sessionClient();
    attacker.setCookie('tmh_sid', `${victimId}.${'0'.repeat(64)}`);
    const sessRes = await attacker.get('/api/session');
    assert.equal(sessRes.status, 200);
    assert.notEqual(sessRes.json.sessionId, victimId);
    assert.equal(sessRes.json.created, true);

    const pairsRes = await attacker.get('/api/pairs');
    assert.equal(pairsRes.status, 200);
    assert.equal(pairsRes.json.pairs.length, 0);
  });

  it('T2-F3-02: Cross-session GET/PATCH/DELETE/poll on pair, inbox, SMS, and messages returns 404 without mutation', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();

    const pair = await alice.post('/api/pairs', { smsCountry: 'US', label: 'Protected' });
    assert.equal(pair.status, 201);
    hub.mail.pushMessage(pair.json.inbox.address, {
      externalId: 'priv_m1',
      subject: 'Private',
      text: 'OTP 777888',
    });
    hub.sms.pushSms(pair.json.smsNumber.phoneDigits, {
      externalId: 'priv_s1',
      body: 'SMS 666555',
    });
    await alice.post(`/api/pairs/${pair.json.pairId}/poll`);

    const aliceMailMsg = (await alice.get(`/api/inboxes/${pair.json.inbox.id}/messages`)).json.messages[0];
    const aliceSmsMsg = (await alice.get(`/api/sms/numbers/${pair.json.smsNumber.id}/messages`)).json.messages[0];

    const forbiddenOps = [
      bob.get(`/api/pairs/${pair.json.pairId}`),
      bob.post(`/api/pairs/${pair.json.pairId}/poll`),
      bob.get(`/api/inboxes/${pair.json.inbox.id}`),
      bob.patch(`/api/inboxes/${pair.json.inbox.id}`, { label: 'Hacked' }),
      bob.post(`/api/inboxes/${pair.json.inbox.id}/poll`),
      bob.del(`/api/inboxes/${pair.json.inbox.id}`),
      bob.get(`/api/sms/numbers/${pair.json.smsNumber.id}`),
      bob.patch(`/api/sms/numbers/${pair.json.smsNumber.id}`, { label: 'Hacked' }),
      bob.post(`/api/sms/numbers/${pair.json.smsNumber.id}/poll`),
      bob.del(`/api/sms/numbers/${pair.json.smsNumber.id}`),
      bob.get(`/api/messages/${aliceMailMsg.id}`),
      bob.patch(`/api/messages/${aliceMailMsg.id}`, { isRead: true }),
      bob.del(`/api/messages/${aliceMailMsg.id}`),
      bob.get(`/api/sms/messages/${aliceSmsMsg.id}`),
      bob.patch(`/api/sms/messages/${aliceSmsMsg.id}`, { isRead: true }),
      bob.del(`/api/sms/messages/${aliceSmsMsg.id}`),
    ];

    const results = await Promise.all(forbiddenOps);
    for (const r of results) {
      assert.equal(r.status, 404);
    }

    const aliceCheck = await alice.get(`/api/pairs/${pair.json.pairId}`);
    assert.equal(aliceCheck.status, 200);
    assert.equal(aliceCheck.json.inbox.label, 'Protected');
    assert.equal(aliceCheck.json.mailMessages[0].isRead, false);
  });

  it('T2-F3-03: Cross-session /wait on inbox, SMS number, and pair returns 404 immediately', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();
    const pair = await alice.post('/api/pairs', { smsCountry: 'US' });

    const [wMail, wSms, wPair] = await Promise.all([
      bob.get(`/api/inboxes/${pair.json.inbox.id}/wait?timeout=4000`),
      bob.get(`/api/sms/numbers/${pair.json.smsNumber.id}/wait?timeout=4000`),
      bob.get(`/api/pairs/${pair.json.pairId}/wait?timeout=4000`),
    ]);
    assert.equal(wMail.status, 404);
    assert.equal(wSms.status, 404);
    assert.equal(wPair.status, 404);
  });

  it('T2-F3-04: Cross-session poll-all does not poll or expose another session channels', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();
    const pairA = await alice.post('/api/pairs', { smsCountry: 'US' });

    hub.mail.pushMessage(pairA.json.inbox.address, {
      externalId: 'unpolled_alice',
      subject: 'Secret OTP 901234',
      text: '901234',
    });

    const bobPollMail = await bob.post('/api/inboxes/poll-all');
    const bobPollSms = await bob.post('/api/sms/numbers/poll-all');
    assert.equal(bobPollMail.status, 200);
    assert.equal(bobPollMail.json.polledCount, 0);
    assert.equal(bobPollSms.status, 200);
    assert.equal(bobPollSms.json.polledCount, 0);

    const bobMsgs = await bob.get('/api/messages');
    assert.equal(bobMsgs.json.messages.length, 0);
  });

  it('T2-F3-05: Cross-session rotate-email, rotate-sms, and DELETE /api/pairs/:id are blocked with 404', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const alice = hub.sessionClient();
    const bob = hub.sessionClient();
    const pairA = await alice.post('/api/pairs', { smsCountry: 'US' });

    const [rMail, rSms, rDel] = await Promise.all([
      bob.post(`/api/pairs/${pairA.json.pairId}/rotate-email`, {}),
      bob.post(`/api/pairs/${pairA.json.pairId}/rotate-sms`, {}),
      bob.del(`/api/pairs/${pairA.json.pairId}`),
    ]);

    assert.equal(rMail.status, 404);
    assert.equal(rSms.status, 404);
    assert.equal(rDel.status, 404);

    const checkA = await alice.get(`/api/pairs/${pairA.json.pairId}`);
    assert.equal(checkA.status, 200);
    assert.equal(checkA.json.inbox.address, pairA.json.inbox.address);
    assert.equal(checkA.json.smsNumber.phoneDigits, pairA.json.smsNumber.phoneDigits);
  });
});

describe('Tier 2 — F4 Boundaries: Input Validation, Security & Rate Limit Caps', () => {
  it('T2-F4-01: Malformed JSON bodies (broken syntax, null, [], primitive) return 400 cleanly', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const payloads = ['{bad-json', 'null', '[]', '123', '"str"'];
    for (const rawBody of payloads) {
      const r1 = await client.request('/api/extract', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        rawBody,
      });
      assert.equal(r1.status, 400, `Expected 400 for /api/extract body ${rawBody}, got ${r1.status}`);

      const r2 = await client.request('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        rawBody,
      });
      assert.equal(r2.status, 400, `Expected 400 for /api/settings body ${rawBody}, got ${r2.status}`);
    }
  });

  it('T2-F4-02: Oversized JSON payload (> 1 MB) returns 413 cleanly', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const bigText = 'x'.repeat(1_200_000);
    const res = await client.post('/api/extract', { subject: 'big', text: bigText });
    assert.equal(res.status, 413);

    const health = await client.get('/api/health');
    assert.equal(health.status, 200);
  });

  it('T2-F4-03: Malformed % URL encoding in path params and URLs returns 400 without crashing', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    for (const badPath of ['/api/inboxes/%E0%A4%A', '/api/pairs/%ZZ/wait']) {
      const res = await client.get(badPath);
      assert.equal(res.status, 400, `Expected 400 for ${badPath}, got ${res.status}`);
    }
    const staticBad = await client.get('/%E0%A4%A');
    assert.ok(staticBad.status === 400 || staticBad.status === 404, `Expected 400/404 for /%E0%A4%A, got ${staticBad.status}`);
    const health = await client.get('/api/health');
    assert.equal(health.status, 200);
  });

  it('T2-F4-04: Path traversal and non-GET/HEAD static methods are blocked', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    for (const p of ['/../package.json', '/%2e%2e/src/index.js']) {
      const res = await client.get(p);
      assert.ok(res.status === 403 || res.status === 404 || res.status === 400);
      assert.equal(res.rawText.includes('startHub'), false);
    }

    const postStatic = await client.post('/index.html', {});
    assert.equal(postStatic.status, 405);
  });

  it('T2-F4-05: Probe, SSE-per-IP, Waiter-per-session, and Active-Channel caps enforce 429', async (t) => {
    let hubProbe = null;
    let hubSse = null;
    let hubWait = null;
    let hubChan = null;
    t.after(async () => {
      await settleTeardown(
        ['hubProbe.close', () => hubProbe?.close()],
        ['hubSse.close', () => hubSse?.close()],
        ['hubWait.close', () => hubWait?.close()],
        ['hubChan.close', () => hubChan?.close()]
      );
    });

    // 1. probeMax
    hubProbe = await startTestHub({ rateLimit: { probeMax: 2, windowMs: 10_000 } });
    const cProbe = hubProbe.sessionClient();
    assert.equal((await cProbe.post('/api/providers/check')).status, 200);
    assert.equal((await cProbe.post('/api/providers/check')).status, 200);
    const probe429 = await cProbe.post('/api/providers/check');
    assert.equal(probe429.status, 429);
    assert.equal(probe429.json.rateLimited, true);
    assert.equal(probe429.headers.get('x-ratelimit-remaining'), '0');

    // 2. maxSsePerIp
    hubSse = await startTestHub({ rateLimit: { maxSsePerIp: 2 } });
    const cSse = hubSse.sessionClient();
    const s1 = await hubSse.openSse(cSse);
    const s2 = await hubSse.openSse(cSse);
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);
    const s3 = await cSse.get('/api/events');
    assert.equal(s3.status, 429);
    assert.equal(s3.json.rateLimited, true);
    await s1.close();
    await s2.close();

    // 3. maxWaitPerSession
    hubWait = await startTestHub({ rateLimit: { maxWaitPerSession: 1 } });
    const cWait = hubWait.sessionClient();
    const created = await cWait.post('/api/inboxes', { provider: 'mock_mail_a', prefix: 'wcap' });
    const pendingWait = cWait.get(`/api/inboxes/${created.json.inbox.id}/wait?timeout=3000`);
    await sleep(60);
    const secondWait = await cWait.get(`/api/inboxes/${created.json.inbox.id}/wait?timeout=3000`);
    assert.equal(secondWait.status, 429);
    assert.equal(secondWait.json.rateLimited, true);
    hubWait.mail.pushMessage(created.json.inbox.address, { externalId: 'resolve_wait', subject: 'Done' });
    await cWait.post(`/api/inboxes/${created.json.inbox.id}/poll`);
    await pendingWait;

    // 4. maxActiveChannelsPerSession
    hubChan = await startTestHub({ rateLimit: { maxActiveChannelsPerSession: 2, provisionMax: 20 } });
    const cChan = hubChan.sessionClient();
    assert.equal((await cChan.post('/api/inboxes', { provider: 'auto', prefix: 'ch1' })).status, 201);
    assert.equal((await cChan.post('/api/inboxes', { provider: 'auto', prefix: 'ch2' })).status, 201);
    const ch3 = await cChan.post('/api/inboxes', { provider: 'auto', prefix: 'ch3' });
    assert.equal(ch3.status, 429);
    assert.equal(ch3.json.rateLimited, true);
  });

  it('T2-F4-06: Sliding-window rate limit recovers after windowMs elapses', async (t) => {
    const hub = await startTestHub({
      rateLimit: { provisionMax: 1, windowMs: 1000 },
    });
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    assert.equal((await client.post('/api/inboxes', { provider: 'auto', prefix: 'win1' })).status, 201);
    const limited = await client.post('/api/inboxes', { provider: 'auto', prefix: 'win2' });
    assert.equal(limited.status, 429);

    await sleep(1120);
    const recovered = await client.post('/api/inboxes', { provider: 'auto', prefix: 'win3' });
    assert.equal(recovered.status, 201);
  });
});

describe('Tier 2 — F5 Boundaries: Failover Exhaustion, Rollback & Edge Cases', () => {
  it('T2-F5-01: Empty [] SMS catalog is not cached; subsequent recovery returns numbers', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const recoveryList = [
      {
        provider: 'mock_sms_a',
        phoneDigits: '15559990001',
        phoneNumber: '+15559990001',
        displayNumber: '+1 (555) 999-0001',
        country: 'US',
        sourceUrl: 'https://mock-sms-a.test/15559990001',
      },
      {
        provider: 'mock_sms_a',
        phoneDigits: '15559990002',
        phoneNumber: '+15559990002',
        displayNumber: '+1 (555) 999-0002',
        country: 'US',
        sourceUrl: 'https://mock-sms-a.test/15559990002',
      },
    ];
    hub.sms.setCatalogSequence('mock_sms_a', [[], recoveryList]);

    const client = hub.sessionClient();
    const cat1 = await client.get('/api/sms/catalog?provider=mock_sms_a');
    assert.equal(cat1.status, 200);
    assert.equal(cat1.json.numbers.length, 0);

    const cat2 = await client.get('/api/sms/catalog?provider=mock_sms_a');
    assert.equal(cat2.status, 200);
    assert.equal(cat2.json.numbers.length, 2, 'Empty [] catalog must NOT be cached');
  });

  it('T2-F5-02: Blocked SMS provider throws SmsProviderError, cools down, and fails over', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    hub.sms.setStickyFailure('mock_sms_a', {
      status: 403,
      blocked: true,
      message: 'Cloudflare anti-bot block',
    });

    const client = hub.sessionClient();
    const claim = await client.post('/api/sms/numbers', { provider: 'auto', country: 'US' });
    assert.equal(claim.status, 201);
    assert.equal(claim.json.number.provider, 'mock_sms_b');
    assert.equal(claim.json.fallbackUsed, true);

    const providers = await client.get('/api/sms/providers');
    const smsA = providers.json.providers.find((p) => p.id === 'mock_sms_a');
    assert.equal(smsA.inCooldown, true);
    assert.equal(smsA.health.ok, false);
  });

  it('T2-F5-03: Failover exhaustion across all providers returns 502 with zero DB orphans', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    for (const id of ['mock_mail_a', 'mock_mail_b', 'mock_mail_c']) {
      hub.mail.setStickyFailure(id, { status: 503, message: `${id} down` });
    }
    for (const id of ['mock_sms_a', 'mock_sms_b', 'mock_sms_c']) {
      hub.sms.setStickyFailure(id, { status: 503, message: `${id} down` });
    }

    const client = hub.sessionClient();
    const mailFail = await client.post('/api/inboxes', { provider: 'auto' });
    const smsFail = await client.post('/api/sms/numbers', { provider: 'auto', country: 'US' });
    const pairFail = await client.post('/api/pairs', { smsCountry: 'US' });

    assert.equal(mailFail.status, 502);
    assert.equal(smsFail.status, 502);
    assert.equal(pairFail.status, 502);

    assert.equal((await client.get('/api/inboxes')).json.inboxes.length, 0);
    assert.equal((await client.get('/api/sms/numbers')).json.numbers.length, 0);
    assert.equal((await client.get('/api/pairs')).json.pairs.length, 0);
  });

  it('T2-F5-04: POST /api/pairs rolls back created mail inbox when all SMS providers fail', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    for (const id of ['mock_sms_a', 'mock_sms_b', 'mock_sms_c']) {
      hub.sms.setStickyFailure(id, { status: 503, message: `${id} outage` });
    }

    const client = hub.sessionClient();
    const res = await client.post('/api/pairs', { smsCountry: 'US' });
    assert.equal(res.status, 502);

    const inboxes = await client.get('/api/inboxes');
    assert.equal(inboxes.status, 200);
    assert.equal(inboxes.json.inboxes.length, 0, 'Partial pair failure must roll back mail inbox');
  });

  it('T2-F5-05: Unknown provider returns 400 and unavailable country returns 502', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const badMail = await client.post('/api/inboxes', { provider: 'nonexistent_provider' });
    assert.equal(badMail.status, 400);

    const badCountry = await client.post('/api/sms/numbers', { provider: 'auto', country: 'ZZ' });
    assert.equal(badCountry.status, 502);
  });

  it('T2-F5-06: Duplicate externalId deduplication, unmatched /wait 408 timeout, and early /wait abort', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const created = await client.post('/api/inboxes', { provider: 'mock_mail_a', prefix: 'dup_wait' });
    assert.equal(created.status, 201);
    const inboxId = created.json.inbox.id;

    hub.mail.pushMessage(created.json.inbox.address, {
      externalId: 'dup_ext_1',
      subject: 'Hello',
      text: 'Code 123456',
    });
    const p1 = await client.post(`/api/inboxes/${inboxId}/poll`);
    const p2 = await client.post(`/api/inboxes/${inboxId}/poll`);
    assert.equal(p1.json.insertedCount, 1);
    assert.equal(p2.json.insertedCount, 0);

    const timeoutRes = await client.get(`/api/inboxes/${inboxId}/wait?subject=nonexistent&timeout=1000`);
    assert.equal(timeoutRes.status, 408);
    assert.equal(timeoutRes.json.matched, false);

    // Abort an active /wait request cleanly
    const abortCtrl = new AbortController();
    const abortPromise = fetch(`${hub.url}/api/inboxes/${inboxId}/wait?subject=never&timeout=5000`, {
      headers: client.buildAuthHeaders(),
      signal: abortCtrl.signal,
    }).catch((err) => err);
    await sleep(60);
    abortCtrl.abort();
    const aborted = await abortPromise;
    assert.equal(aborted.name, 'AbortError');
    assert.equal((await client.get('/api/health')).status, 200);
  });
});

describe('Tier 2 — F6 Boundaries: UI Overflow, Modals, XSS Sandbox, Contrast & Empty States', () => {
  it('T2-F6-01: Long unbreakable email/SMS strings do not overflow 375px mobile viewport', async (t) => {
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

    const longDomain = `${'a'.repeat(55)}.mock`;
    hub = await startTestHub({
      mailOptions: {
        providers: [
          {
            id: 'mock_mail_long',
            label: 'Long Domain Mail',
            description: 'Long unbreakable domain',
            trustTier: 'high',
            trustScore: 99,
            supportsCustomPrefix: true,
            supportsDelete: true,
            defaultTtlMinutes: 60,
            domains: [longDomain],
          },
        ],
      },
    });

    cdp = await launchCdpSession({ browserPath: browserBin, width: 375, height: 812, mobile: true });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));
    await cdp.click('#btnQuickPair');
    await cdp.waitFor(
      `Boolean(document.querySelector('#activePairBanner')?.textContent.includes(${JSON.stringify(longDomain)}))`
    );

    const address = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    hub.mail.pushMessage(address, {
      externalId: 'long_url_msg',
      subject: `Verify_${'x'.repeat(80)}`,
      text: `https://example.com/${'segment/'.repeat(18)}token123`,
    });
    await cdp.click('#btnPollAll');
    await cdp.waitFor(() => document.querySelector('#messageList')?.textContent.includes('Verify_'));

    const metrics = await cdp.getLayoutMetrics();
    assert.equal(metrics.innerWidth, 375);
    assert.equal(metrics.overflowX, false, `Long strings caused 375px overflow: scrollWidth=${metrics.scrollWidth}`);
  });

  it('T2-F6-02: Modals and API drawer fit mobile/desktop viewports and close via Escape', async (t) => {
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

    // Open Settings modal, verify fit, close with Escape
    await cdp.click('#btnSettings');
    await cdp.waitFor(() => !document.querySelector('#settingsBackdrop')?.classList.contains('hidden'));
    assert.equal((await cdp.getLayoutMetrics()).overflowX, false);
    await cdp.pressKey('Escape');
    await cdp.waitFor(() => document.querySelector('#settingsBackdrop')?.classList.contains('hidden'));

    // Open API drawer, verify fit, close with Escape
    await cdp.click('#btnToggleDrawer');
    await cdp.waitFor(() => !document.querySelector('#apiDrawer')?.classList.contains('hidden'));
    assert.equal((await cdp.getLayoutMetrics()).overflowX, false);
    await cdp.pressKey('Escape');
    await cdp.waitFor(() => document.querySelector('#apiDrawer')?.classList.contains('hidden'));
  });

  it('T2-F6-03: HTML email iframe sandbox blocks scripts and strips dangerous handlers', async (t) => {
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
    await cdp.waitFor(() => document.querySelector('#activePairBanner')?.textContent.includes('@'));

    const addr = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    hub.mail.pushMessage(addr, {
      externalId: 'xss_probe_1',
      subject: 'XSS Probe 556677',
      text: 'Code 556677',
      html: '<script>window.__xss=1;parent.__xss=1;</script><img src="x" onerror="window.__xss=2"><p data-onerror="safe">Code 556677</p>',
    });

    await cdp.click('#btnPollAll');
    await cdp.waitFor(() => document.querySelector('#messageList')?.textContent.includes('556677'));
    await cdp.evaluate('document.querySelector("#messageList .message-card, #messageList > *").click()');
    await cdp.waitFor(() => (document.querySelector('#readerIframe')?.getAttribute('srcdoc') || '').includes('556677'));

    const sandboxCheck = await cdp.evaluate(`
      (() => {
        const f = document.querySelector('#readerIframe');
        const sb = f.getAttribute('sandbox') || '';
        const srcdoc = f.getAttribute('srcdoc') || '';
        return {
          xssFlag: Boolean(window.__xss),
          hasAllowScripts: /allow-scripts/i.test(sb),
          hasAllowSameOrigin: /allow-same-origin/i.test(sb),
          hasSafeText: srcdoc.includes('Code 556677'),
          hasScriptTag: /<script/i.test(srcdoc),
          hasOnError: /(?<![\\w-])onerror\\s*=/i.test(srcdoc),
          srcdoc,
        };
      })()
    `);
    assert.equal(sandboxCheck.xssFlag, false);
    assert.equal(sandboxCheck.hasAllowScripts, false);
    assert.equal(sandboxCheck.hasAllowSameOrigin, false);
    assert.equal(sandboxCheck.hasSafeText, true);
    assert.equal(sandboxCheck.hasScriptTag, false);
    assert.equal(sandboxCheck.hasOnError, false);
    assert.equal(sandboxCheck.srcdoc.includes('data-onerror="safe"'), true);
    assert.equal(/(?<![\w-])onerror\s*=/i.test(sandboxCheck.srcdoc), false);
  });

  it('T2-F6-04: WCAG AA contrast tokens and :focus-visible styling', async (t) => {
    let hub = null;
    let cdp = null;
    t.after(async () => {
      await settleTeardown(
        ['cdp.close', () => cdp?.close()],
        ['hub.close', () => hub?.close()]
      );
    });

    hub = await startTestHub();

    const css = (await hub.sessionClient().get('/styles.css')).rawText;
    assert.match(css, /:focus-visible/);

    const extractVarFromCss = (name) => {
      const m = new RegExp(`${name}\\s*:\\s*([^;\\r\\n]+)`).exec(css);
      return m ? m[1].trim() : null;
    };

    let bg = extractVarFromCss('--bg');
    let card = extractVarFromCss('--card') || bg;
    let textMuted = extractVarFromCss('--text-muted');
    let textDim = extractVarFromCss('--text-dim');

    if (!parseColorToRgb(bg) || !parseColorToRgb(card) || !parseColorToRgb(textMuted) || !parseColorToRgb(textDim)) {
      const browserBin = findBrowserBinary();
      if (browserBin) {
        cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800 });
        await cdp.navigate(hub.url);
        const computed = await cdp.evaluate(`
          (() => {
            const cs = getComputedStyle(document.documentElement);
            return {
              bg: cs.getPropertyValue('--bg').trim(),
              card: cs.getPropertyValue('--card').trim(),
              textMuted: cs.getPropertyValue('--text-muted').trim(),
              textDim: cs.getPropertyValue('--text-dim').trim(),
            };
          })()
        `);
        bg = computed.bg || bg;
        card = computed.card || bg;
        textMuted = computed.textMuted || textMuted;
        textDim = computed.textDim || textDim;
      }
    }

    assert.ok(bg && card && textMuted && textDim, 'Expected --bg, --card, --text-muted, and --text-dim CSS custom properties');

    for (const [tokenName, tokenVal] of [
      ['--text-muted', textMuted],
      ['--text-dim', textDim],
    ]) {
      const ratioOnBg = contrastRatio(tokenVal, bg);
      const ratioOnCard = contrastRatio(tokenVal, card);
      assert.ok(ratioOnBg >= 4.5, `Expected ${tokenName} (${tokenVal}) vs --bg (${bg}) contrast >= 4.5, got ${ratioOnBg.toFixed(2)}`);
      assert.ok(ratioOnCard >= 4.5, `Expected ${tokenName} (${tokenVal}) vs --card (${card}) contrast >= 4.5, got ${ratioOnCard.toFixed(2)}`);
    }
  });

  it('T2-F6-05: Empty state renders cleanly across Unified, Pairs, Mail, and SMS tabs', async (t) => {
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

    for (const mode of ['all', 'pairs', 'mail', 'sms']) {
      await cdp.click(`.mode-btn[data-mode="${mode}"]`);
      await cdp.waitFor(
        `Boolean(document.querySelector('.mode-btn[data-mode="' + ${JSON.stringify(mode)} + '"]')?.classList.contains('active'))`
      );
      const stateCheck = await cdp.evaluate(`
        (() => {
          const targetMode = ${JSON.stringify(mode)};
          const buttons = Array.from(document.querySelectorAll('.mode-btn[data-mode]'));
          const activeBtn = buttons.find((b) => b.dataset.mode === targetMode);
          const otherBtns = buttons.filter((b) => b.dataset.mode !== targetMode);
          const emptyFeed = document.querySelector('#messageList .empty-feed-state');
          const spotlight = document.querySelector('#spotlightBar');
          const readerEmpty = document.querySelector('#readerEmpty');
          const summaryTitle = document.querySelector('#channelList .inbox-top strong');
          return {
            buttonCount: buttons.length,
            activeHasClass: Boolean(activeBtn && activeBtn.classList.contains('active')),
            activeAriaPressed: activeBtn ? activeBtn.getAttribute('aria-pressed') : null,
            othersAllInactive: otherBtns.every(
              (b) => !b.classList.contains('active') && b.getAttribute('aria-pressed') === 'false'
            ),
            emptyFeedText: emptyFeed ? emptyFeed.textContent : '',
            spotlightHasEmpty: Boolean(spotlight && spotlight.classList.contains('empty')),
            readerEmptyVisible: Boolean(readerEmpty && !readerEmpty.classList.contains('hidden')),
            readerEmptyAriaHidden: readerEmpty ? readerEmpty.getAttribute('aria-hidden') : null,
            summaryTitle: summaryTitle ? summaryTitle.textContent.trim() : '',
          };
        })()
      `);
      assert.equal(stateCheck.buttonCount, 4);
      assert.equal(stateCheck.activeHasClass, true, `Mode ${mode}: active button must have .active`);
      assert.equal(stateCheck.activeAriaPressed, 'true', `Mode ${mode}: active button must have aria-pressed="true"`);
      assert.equal(stateCheck.othersAllInactive, true, `Mode ${mode}: other mode buttons must be inactive & aria-pressed="false"`);
      assert.match(stateCheck.emptyFeedText, /No messages match this view yet/);
      assert.equal(stateCheck.spotlightHasEmpty, true, `Mode ${mode}: #spotlightBar must have .empty`);
      assert.equal(stateCheck.readerEmptyVisible, true, `Mode ${mode}: #readerEmpty must be visible`);
      assert.equal(stateCheck.readerEmptyAriaHidden, 'false', `Mode ${mode}: #readerEmpty aria-hidden must be "false"`);
      assert.equal(
        stateCheck.summaryTitle,
        mode === 'pairs' ? 'All Pairs (Combined Feed)' : 'All Channels (Unified Feed)'
      );
    }

    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });
});

describe('Tier 2 — F7 Boundaries: Client 429, 502, Clipboard & SSE Reconnect UX', () => {
  it('T2-F7-01: Client displays friendly 429 rate-limit toast without unhandled rejections', async (t) => {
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

    hub = await startTestHub({ rateLimit: { provisionMax: 1, windowMs: 60_000 } });
    cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800 });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));

    await cdp.click('#btnQuickPair');
    await cdp.waitFor(
      () =>
        document.querySelector('#activePairBanner')?.textContent.includes('@') &&
        !document.querySelector('#btnQuickPair')?.disabled
    );

    await cdp.click('#btnQuickPair');
    await cdp.waitFor(() => {
      const stack = document.querySelector('#toastStack');
      return stack && /rate|limit|retry|wait|429/i.test(stack.textContent || '');
    });

    assert.deepEqual(cdp.pageErrors, []);
  });

  it('T2-F7-02: Client handles 502 total provider failure gracefully and re-enables buttons', async (t) => {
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

    for (const id of ['mock_mail_a', 'mock_mail_b', 'mock_mail_c']) {
      hub.mail.setStickyFailure(id, { status: 503, message: `${id} failed` });
    }

    cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800 });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));

    await cdp.click('#btnCreatePair');
    await cdp.waitFor(() => {
      const errToast = document.querySelector('#toastStack .toast.error');
      return Boolean(errToast && /fail|502|error|unavailable|provider/i.test(errToast.textContent || ''));
    });

    const btnDisabled = await cdp.evaluate('document.querySelector("#btnCreatePair").disabled');
    assert.equal(btnDisabled, false, 'Submit button must re-enable after 502 failure');
    assert.deepEqual(cdp.pageErrors, []);
  });

  it('T2-F7-03: Clipboard fallback works without pageError when navigator.clipboard.writeText rejects', async (t) => {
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

    await cdp.evaluate(`
      (() => {
        window.__copiedCmd = null;
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: () => Promise.reject(new Error('Clipboard permission denied')) }
        });
        document.execCommand = (cmd) => {
          window.__copiedCmd = cmd;
          return true;
        };
      })()
    `);

    await cdp.click('#btnQuickPair');
    await cdp.waitFor(() => document.querySelector('#activePairBanner')?.textContent.includes('@'));

    const copyClicked = await cdp.evaluate(`
      (() => {
        const bannerCopy = Array.from(document.querySelectorAll('#activePairBanner button')).find(
          (b) => /^copy$/i.test((b.textContent || '').trim())
        );
        const target = bannerCopy || document.querySelector('#btnSmsReaderCopyNum, [data-copy], .copy-btn');
        if (!target) return false;
        target.click();
        return true;
      })()
    `);
    assert.equal(copyClicked, true, 'Expected an explicit Copy button to exist in UI');

    await cdp.waitFor(() => {
      const stack = document.querySelector('#toastStack');
      return stack && stack.querySelectorAll('.toast').length > 0;
    });

    const copyCheck = await cdp.evaluate(`
      (() => ({
        copiedCmd: window.__copiedCmd,
        errorToasts: Array.from(document.querySelectorAll('#toastStack .toast.error')).map((el) => el.textContent),
        successToasts: Array.from(document.querySelectorAll('#toastStack .toast:not(.error)')).map((el) => el.textContent),
      }))()
    `);
    assert.equal(copyCheck.copiedCmd, 'copy', 'Expected document.execCommand("copy") fallback to run');
    assert.deepEqual(copyCheck.errorToasts, [], 'Expected zero .toast.error messages (no Clipboard access blocked)');
    assert.ok(
      copyCheck.successToasts.some((msg) => /copied/i.test(msg)),
      `Expected success toast confirming copy, got ${JSON.stringify(copyCheck.successToasts)}`
    );
    assert.deepEqual(cdp.pageErrors, []);
  });

  it('T2-F7-04: SSE reconnect refreshes missed channels and messages automatically', async (t) => {
    const browserBin = findBrowserBinary();
    if (!browserBin) return t.skip('No Chrome/Edge binary available');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f7-04-'));
    let hub1 = null;
    let hubSync = null;
    let hub2 = null;
    let cdp = null;
    t.after(async () => {
      await settleTeardownPhases(
        [
          ['cdp.close', () => cdp?.close()],
          ['hub1.close', () => hub1?.close()],
          ['hubSync.close', () => hubSync?.close()],
          ['hub2.close', () => hub2?.close()],
        ],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    const dbPath = path.join(tmpDir, 'reconnect.sqlite');
    const fixedSecret = 'e2e-reconnect-secret-9876543210';

    hub1 = await startTestHub({ dbPath, sessionSecret: fixedSecret, defaultPollIntervalMs: 60_000 });

    cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800 });

    await cdp.navigate(hub1.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));
    await cdp.click('#btnQuickPair');
    await cdp.waitFor(() => document.querySelector('#activePairBanner')?.textContent.includes('@'));

    const address = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    const cookieRes = await cdp.page.send('Network.getCookies', { urls: [hub1.url] });
    const sidCookie = (cookieRes.cookies || []).find((c) => c.name === 'tmh_sid')?.value;
    assert.ok(sidCookie, 'Expected browser session tmh_sid cookie');

    const boundPort = hub1.port;
    const sharedMail = hub1.mail;
    const sharedSms = hub1.sms;

    // Simulate server outage while browser SSE is open
    await hub1.close();
    hub1 = null;

    // Deliver missed message into mock upstream and persist it to DB while browser SSE is disconnected
    sharedMail.pushMessage(address, {
      externalId: 'missed_during_disconnect',
      subject: 'Missed OTP 314159',
      text: 'Your code is 314159',
    });

    hubSync = await startTestHub({
      port: 0,
      dbPath,
      sessionSecret: fixedSecret,
      defaultPollIntervalMs: 60_000,
      registry: sharedMail.registry,
      smsRegistry: sharedSms.smsRegistry,
    });
    const syncClient = hubSync.sessionClient();
    syncClient.setCookie('tmh_sid', sidCookie);
    const polled = await syncClient.post('/api/inboxes/poll-all');
    assert.equal(polled.status, 200);
    await hubSync.close();
    hubSync = null;

    const timelineBeforeReconnect = cdp.networkTimeline.length;

    hub2 = await startTestHub({
      port: boundPort,
      dbPath,
      sessionSecret: fixedSecret,
      defaultPollIntervalMs: 60_000,
      registry: sharedMail.registry,
      smsRegistry: sharedSms.smsRegistry,
    });

    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'), { timeoutMs: 12_000 });
    await cdp.waitFor(
      () => {
        const txt = document.querySelector('#messageList')?.textContent || '';
        return txt.includes('314159');
      },
      { timeoutMs: 10_000 }
    );

    const safePathname = (rawUrl) => {
      try {
        return rawUrl ? new URL(rawUrl).pathname : '';
      } catch {
        return '';
      }
    };
    const postReconnectReqs = cdp.networkTimeline.slice(timelineBeforeReconnect);
    const refreshedInboxes = postReconnectReqs.some(
      (r) => r.status === 200 && safePathname(r.url) === '/api/inboxes'
    );
    const refreshedMessages = postReconnectReqs.some(
      (r) => r.status === 200 && safePathname(r.url) === '/api/messages'
    );
    assert.equal(refreshedInboxes, true, 'Expected client HTTP refresh call to /api/inboxes after SSE reconnect');
    assert.equal(refreshedMessages, true, 'Expected client HTTP refresh call to /api/messages after SSE reconnect');
    assert.deepEqual(cdp.pageErrors, []);
  });

  it('T2-F7-05: SSE pair.updated removes old rotated inbox/SMS from client UI state', async (t) => {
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
    await cdp.waitFor(() => document.querySelector('#activePairBanner')?.textContent.includes('@'));

    const oldAddr = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    assert.ok(oldAddr.includes('@'));

    // Seed a message on the old inbox so we also verify #messageList eviction after rotation
    hub.mail.pushMessage(oldAddr, {
      externalId: 'old_rot_msg',
      subject: 'Old Channel Msg 990011',
      text: '990011',
    });
    await cdp.click('#btnPollAll');
    await cdp.waitFor(() => (document.querySelector('#messageList')?.textContent || '').includes('990011'));
    await cdp.waitFor(() => !document.querySelector('#btnPollAll')?.disabled);

    // Rotate email via in-page fetch (using browser's own session cookie) and wait for SSE pair.updated cleanup
    await cdp.evaluate(`
      (async () => {
        const res = await fetch('/api/pairs');
        const { pairs } = await res.json();
        await fetch('/api/pairs/' + pairs[0].pairId + '/rotate-email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
      })()
    `);

    await cdp.waitFor(`
      (() => {
        const old = ${JSON.stringify(oldAddr)};
        const listTxt = document.querySelector('#channelList')?.textContent || '';
        const bannerTxt = document.querySelector('#activePairBanner')?.textContent || '';
        const msgTxt = document.querySelector('#messageList')?.textContent || '';
        return !listTxt.includes(old) && !bannerTxt.includes(old) && !msgTxt.includes('990011') && bannerTxt.includes('@');
      })()
    `);

    const newAddr = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    assert.ok(newAddr.includes('@') && newAddr !== oldAddr, `Expected new rotated address, got ${newAddr}`);
    assert.deepEqual(cdp.pageErrors, []);
  });
});

describe('Tier 2 — F8 Boundaries: Packaging & Security Hygiene', () => {
  it('T2-F8-01: Dockerfile & .dockerignore disallow baking secrets or local SQLite DBs', () => {
    const dockerfile = fs.readFileSync(path.join(PROJECT_ROOT, 'Dockerfile'), 'utf8');
    const dockerignore = fs.readFileSync(path.join(PROJECT_ROOT, '.dockerignore'), 'utf8').replace(/\r\n/g, '\n');

    assert.equal(/ENV\s+SESSION_SECRET\s*=/i.test(dockerfile), false, 'Dockerfile must not hardcode SESSION_SECRET');
    assert.equal(/TEMPMAIL_LOL_API_KEY\s*=/i.test(dockerfile), false, 'Dockerfile must not hardcode API keys');
    assert.match(dockerignore, /\*\.sqlite/);
    assert.match(dockerignore, /^\/?data(\/(\*\*)?)?(\s*(#.*)?)$/m);
  });

  it('T2-F8-02: render.yaml & Dockerfile host/port/DB_PATH/healthcheck alignment', () => {
    const dockerfile = fs.readFileSync(path.join(PROJECT_ROOT, 'Dockerfile'), 'utf8');
    const renderYaml = fs.readFileSync(path.join(PROJECT_ROOT, 'render.yaml'), 'utf8');

    assert.match(dockerfile, /0\.0\.0\.0/);
    assert.match(dockerfile, /PORT/);
    assert.match(dockerfile, /DB_PATH/);
    assert.match(dockerfile, /\/api\/health/);

    assert.match(renderYaml, /0\.0\.0\.0/);
    assert.match(renderYaml, /DB_PATH/);
    assert.match(renderYaml, /\/api\/health/);
  });

  it('T2-F8-03: Subprocess startup with container-like env (HOST=0.0.0.0, DB_PATH, TRUST_PROXY=true)', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f8-03-'));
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
        DB_PATH: path.join(tmpDir, 'container.sqlite'),
      },
    });

    assert.equal(proc.boundHost, '0.0.0.0');
    const health = await proc.sessionClient().get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const exit = await proc.stop();
    proc = null;
    const cleanExit = exit.code === 0 || (process.platform === 'win32' && exit.signal === 'SIGTERM');
    assert.equal(cleanExit, true, `Expected clean exit, got code=${exit.code}, signal=${exit.signal}`);
  });

  it('T2-F8-04: Docs warn about public shared SMS privacy and SQLite single-writer disk persistence', () => {
    const readme = fs.readFileSync(path.join(PROJECT_ROOT, 'README.md'), 'utf8');
    const hosting = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'HOSTING.md'), 'utf8');
    const combined = `${readme}\n${hosting}`;

    assert.match(combined, /shared|public.*sms/i);
    assert.match(combined, /SQLite/i);
    assert.match(combined, /single|persist|disk|volume/i);
  });

  it('T2-F8-05: package.json requires zero node_modules and subprocess boots without node_modules', async (t) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'node_modules')), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-t2f8-05-'));
    let proc = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['proc.stop', () => proc?.stop()],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    proc = await spawnHubProcess({
      env: { PORT: '0', DB_PATH: path.join(tmpDir, 'nomod.sqlite') },
    });
    assert.equal((await proc.sessionClient().get('/api/health')).status, 200);
  });
});
