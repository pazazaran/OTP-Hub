import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createIsolatedDbCopy,
  DEFAULT_SOURCE_DB,
  removeDirWithRetries,
  settleTeardownPhases,
  spawnHubProcess,
  startTestHub,
} from '../helpers/hub-harness.js';

describe('Tier 1 — F1: Network & Env Config', () => {
  it('T1-F1-01: Default localhost binding & /api/health contract via subprocess', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-f1-01-'));
    let proc = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['proc.stop', () => proc?.stop()],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    const dbPath = path.join(tmpDir, 'hub.sqlite');
    proc = await spawnHubProcess({
      env: { HOST: null, PORT: '0', DB_PATH: dbPath },
    });

    assert.equal(proc.boundHost, '127.0.0.1');
    assert.ok(proc.port > 0);
    assert.match(proc.getStdout(), /(?:Dashboard & API|Local URL)\s*:\s*http:\/\/127\.0\.0\.1:\d+/);

    const client = proc.sessionClient();
    const res = await client.get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(typeof res.json.uptimeSec, 'number');
    assert.ok(res.json.stats && typeof res.json.stats === 'object');
    assert.ok(Array.isArray(res.json.providers));
    assert.ok(Array.isArray(res.json.smsProviders));
    assert.ok(res.json.poolSummary && typeof res.json.poolSummary === 'object');
  });

  it('T1-F1-02: HOST=0.0.0.0 binding for hosted deployments', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-f1-02-'));
    let proc = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['proc.stop', () => proc?.stop()],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    proc = await spawnHubProcess({
      env: { HOST: '0.0.0.0', PORT: '0', DB_PATH: path.join(tmpDir, 'hub.sqlite') },
    });

    assert.equal(proc.boundHost, '0.0.0.0');
    assert.ok(proc.port > 0);

    const res = await fetch(`http://127.0.0.1:${proc.port}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
  });

  it('T1-F1-03: DB_PATH isolation & persistence without touching live data DB', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-f1-03-'));
    let proc = null;
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        [
          ['proc.stop', () => proc?.stop()],
          ['hub.close', () => hub?.close()],
        ],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    const sourceExistedBefore = fs.existsSync(DEFAULT_SOURCE_DB);
    const sourceStatBefore = sourceExistedBefore ? fs.statSync(DEFAULT_SOURCE_DB) : null;
    const customDb = path.join(tmpDir, 'custom.sqlite');

    proc = await spawnHubProcess({
      env: { HOST: '127.0.0.1', PORT: '0', DB_PATH: customDb },
    });
    const client = proc.sessionClient();
    const patchRes = await client.patch('/api/settings', { autoCopyOtp: true });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.settings.autoCopyOtp, true);
    await proc.stop();
    proc = null;

    assert.equal(fs.existsSync(customDb), true);

    hub = await startTestHub({ dbPath: customDb });
    const hubClient = hub.sessionClient();
    const createRes = await hubClient.post('/api/inboxes', { provider: 'auto', prefix: 'persist_f1' });
    assert.equal(createRes.status, 201);
    const listRes = await hubClient.get('/api/inboxes');
    assert.equal(listRes.status, 200);
    assert.ok(listRes.json.inboxes.some((i) => i.id === createRes.json.inbox.id));

    await hub.close();
    hub = null;

    if (sourceExistedBefore) {
      const sourceStatAfter = fs.statSync(DEFAULT_SOURCE_DB);
      assert.equal(sourceStatAfter.mtimeMs, sourceStatBefore.mtimeMs);
    } else {
      assert.equal(fs.existsSync(DEFAULT_SOURCE_DB), false);
    }
  });

  it('T1-F1-04: TRUST_PROXY=true honors X-Forwarded-Proto: https and CF-Connecting-IP', async (t) => {
    const hub = await startTestHub({ trustProxy: true });
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const res = await client.get('/api/session', {
      headers: {
        'x-forwarded-proto': 'https',
        'cf-connecting-ip': '203.0.113.10',
      },
    });
    assert.equal(res.status, 200);

    const setCookies = client.getLastSetCookies();
    const sidCookie = setCookies.find((c) => c.name === 'tmh_sid');
    assert.ok(sidCookie, 'Expected tmh_sid Set-Cookie header');
    assert.ok(sidCookie.attrs.has('httponly'), 'Expected HttpOnly attribute');
    assert.ok(sidCookie.attrs.has('samesite=lax'), 'Expected SameSite=Lax attribute');
    assert.ok(sidCookie.attrs.has('secure'), 'Expected Secure attribute behind X-Forwarded-Proto: https');
  });

  it('T1-F1-05: SESSION_SECRET persistence across restart & CORS_ORIGIN override', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-f1-05-'));
    let hub1 = null;
    let hub2 = null;
    t.after(async () => {
      await settleTeardownPhases(
        [
          ['hub1.close', () => hub1?.close()],
          ['hub2.close', () => hub2?.close()],
        ],
        ['tmpDir.cleanup', () => removeDirWithRetries(tmpDir)]
      );
    });

    const dbPath = path.join(tmpDir, 'session-restart.sqlite');
    const fixedSecret = 'e2e-fixed-session-secret-0123456789abcdef';
    const allowedOrigin = 'https://app.example.com';

    hub1 = await startTestHub({
      dbPath,
      sessionSecret: fixedSecret,
      corsOrigin: allowedOrigin,
    });

    const client = hub1.sessionClient();
    const healthRes = await client.get('/api/health', {
      headers: { origin: allowedOrigin },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), allowedOrigin);

    const created = await client.post('/api/inboxes', { provider: 'auto', prefix: 'persist_sess' });
    assert.equal(created.status, 201);
    const savedCookie = client.getCookie('tmh_sid');
    assert.ok(savedCookie);

    await hub1.close();
    hub1 = null;

    hub2 = await startTestHub({
      dbPath,
      sessionSecret: fixedSecret,
      corsOrigin: allowedOrigin,
    });

    const client2 = hub2.sessionClient();
    client2.setCookie('tmh_sid', savedCookie);
    const listAfterRestart = await client2.get('/api/inboxes');
    assert.equal(listAfterRestart.status, 200);
    assert.ok(
      listAfterRestart.json.inboxes.some((i) => i.id === created.json.inbox.id),
      'Session cookie signed with fixed SESSION_SECRET should retain access across restart'
    );
  });
});

describe('Tier 1 — F2: SQLite Data-Preserving Migration', () => {
  it('T1-F2-01: Preserves all pre-existing rows from legacy SQLite database', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    hub = await startTestHub({ dbPath: copy.runDbPath });
    const healthRes = await hub.sessionClient().get('/api/health');
    assert.equal(healthRes.status, 200);

    await hub.close();
    hub = null;

    const post = copy.inspectDb();
    assert.equal(post.integrityCheck, 'ok');
    assert.equal(post.counts.inboxes, copy.baseline.counts.inboxes);
    assert.equal(post.counts.messages, copy.baseline.counts.messages);
    assert.equal(post.counts.smsNumbers, copy.baseline.counts.smsNumbers);
    assert.equal(post.counts.smsMessages, copy.baseline.counts.smsMessages);
    assert.ok(post.counts.smsMessages >= 10);
    assert.equal(post.counts.pairs, copy.baseline.counts.pairs);
    assert.ok(post.counts.settings >= copy.baseline.counts.settings);
  });

  it('T1-F2-02: Zero foreign-key errors after migration', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    hub = await startTestHub({ dbPath: copy.runDbPath });
    await hub.close();
    hub = null;

    const post = copy.inspectDb();
    assert.deepEqual(post.foreignKeyCheck, []);
  });

  it('T1-F2-03: Additive session_id columns & sms_numbers composite uniqueness', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    hub = await startTestHub({ dbPath: copy.runDbPath });
    await hub.close();
    hub = null;

    const post = copy.inspectDb();
    assert.ok(post.tableColumns.inboxes.includes('session_id'), 'inboxes must have session_id column');
    assert.ok(post.tableColumns.sms_numbers.includes('session_id'), 'sms_numbers must have session_id column');

    const normalizedSql = post.smsTableSql.replace(/\s+/g, ' ').toLowerCase();
    assert.ok(
      normalizedSql.includes('unique') &&
        normalizedSql.includes('session_id') &&
        normalizedSql.includes('provider') &&
        normalizedSql.includes('phone_digits'),
      `Expected sms_numbers UNIQUE(session_id, provider, phone_digits), got: ${post.smsTableSql}`
    );
  });

  it('T1-F2-04: Legacy settings row (app) preserved & readable while new session gets defaults', async (t) => {
    const copy = createIsolatedDbCopy();
    let hub = null;
    t.after(async () => {
      await settleTeardownPhases(
        ['hub.close', () => hub?.close()],
        ['copy.cleanup', () => copy.cleanup()]
      );
    });

    const baselineAppRow = copy.baseline.settingsRows.find((r) => r.key === 'app');
    assert.ok(baselineAppRow, 'Baseline DB must contain key=app row');

    hub = await startTestHub({ dbPath: copy.runDbPath });
    const visitor = hub.sessionClient();
    const res = await visitor.get('/api/settings');
    assert.equal(res.status, 200);
    assert.ok(res.json.settings && typeof res.json.settings.pollIntervalMs === 'number');

    const patch = await visitor.patch('/api/settings', { autoCopyOtp: true });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.settings.autoCopyOtp, true);

    await hub.close();
    hub = null;

    const post = copy.inspectDb();
    const postAppRow = post.settingsRows.find((r) => r.key === 'app');
    assert.ok(postAppRow);
    assert.equal(postAppRow.value_json, baselineAppRow.value_json);
  });

  it('T1-F2-05: Legacy pair_id linkage & WAL mode preserved across restart', async (t) => {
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
    await hub1.close();
    hub1 = null;

    hub2 = await startTestHub({ dbPath: copy.runDbPath });
    await hub2.close();
    hub2 = null;

    const post = copy.inspectDb();
    assert.equal(post.journalMode, 'wal');
    assert.deepEqual(post.inboxPairIds, copy.baseline.inboxPairIds);
    assert.deepEqual(post.smsPairIds, copy.baseline.smsPairIds);
    assert.equal(post.counts.pairs, 5);
  });
});
