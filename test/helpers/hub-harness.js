import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startHub } from '../../src/index.js';
import { createLegacySqliteFixture } from './legacy-db-fixture.js';
import { createSessionClient } from './http-client.js';
import { createMockMailHarness, createMockSmsHarness } from './mock-providers.js';
import { openSseStream } from './sse-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_SOURCE_DB = path.join(PROJECT_ROOT, 'data', 'otp-hub.sqlite');

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function removeDirWithRetries(dirPath, { retries = 25, delayMs = 150 } = {}) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  for (let i = 0; i < retries; i += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === retries - 1) throw err;
      await sleep(delayMs);
    }
  }
}

function normalizeTeardownError(reason, label) {
  if (reason instanceof Error) {
    if (label && !reason.message.startsWith(`${label}:`)) {
      return new Error(`${label}: ${reason.message}`, { cause: reason });
    }
    return reason;
  }
  const msg = typeof reason === 'string' ? reason : String(reason);
  return new Error(label ? `${label}: ${msg}` : msg, { cause: reason });
}

function isLabeledTeardownTuple(item) {
  return Array.isArray(item) && item.length === 2 && typeof item[0] === 'string';
}

/**
 * Run teardown tasks concurrently without short-circuiting siblings.
 * Each task may be null/undefined/false, a thunk `() => maybePromise`,
 * a `[label, fnOrPromise]` tuple, `{ label, run }`, or a Promise/thenable.
 * Throws a single Error (1 failure) or AggregateError (>1 failures).
 */
export async function settleTeardown(...tasks) {
  const normalized = [];
  for (const task of tasks) {
    if (!task) continue;
    if (isLabeledTeardownTuple(task)) {
      const [label, fnOrPromise] = task;
      if (!fnOrPromise) continue;
      normalized.push({ label: label.trim(), run: fnOrPromise });
    } else if (typeof task === 'object' && typeof task.run === 'function') {
      normalized.push({ label: String(task.label || '').trim(), run: task.run });
    } else {
      normalized.push({ label: '', run: task });
    }
  }

  if (normalized.length === 0) return;

  const settled = await Promise.allSettled(
    normalized.map((entry) =>
      Promise.resolve().then(() => {
        if (typeof entry.run === 'function') {
          return entry.run();
        }
        if (entry.run && typeof entry.run.then === 'function') {
          return entry.run;
        }
        throw new TypeError(
          `Invalid teardown task${entry.label ? ` (${entry.label})` : ''}: expected function or Promise`
        );
      })
    )
  );

  const errors = [];
  for (let i = 0; i < settled.length; i += 1) {
    if (settled[i].status === 'rejected') {
      errors.push(normalizeTeardownError(settled[i].reason, normalized[i].label));
    }
  }

  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      `Teardown failed with ${errors.length} error(s): ${errors.map((e) => e.message).join('; ')}`
    );
  }
}

/**
 * Run ordered teardown phases sequentially (each phase runs concurrently via
 * `settleTeardown`), aggregating rejections across all phases so a later cleanup
 * failure (e.g. EBUSY temp dir removal) never masks an earlier close error.
 */
export async function settleTeardownPhases(...phases) {
  const errors = [];
  for (const phase of phases) {
    if (!phase) continue;
    const tasks = Array.isArray(phase) && !isLabeledTeardownTuple(phase) ? phase : [phase];
    try {
      await settleTeardown(...tasks);
    } catch (err) {
      if (err instanceof AggregateError) {
        errors.push(...err.errors);
      } else {
        errors.push(err);
      }
    }
  }

  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      `Teardown failed with ${errors.length} error(s): ${errors.map((e) => e.message).join('; ')}`
    );
  }
}

export async function startTestHub(options = {}) {
  const {
    mailOptions = {},
    smsOptions = {},
    registry: customRegistry,
    smsRegistry: customSmsRegistry,
    dbPath = ':memory:',
    port = 0,
    host = '127.0.0.1',
    ...rest
  } = options;

  const mail = createMockMailHarness(mailOptions);
  const sms = createMockSmsHarness(smsOptions);

  const app = await startHub({
    port,
    host,
    dbPath,
    registry: customRegistry || mail.registry,
    smsRegistry: customSmsRegistry || sms.smsRegistry,
    autoWarm: false,
    ...rest,
  });

  const probeHost = app.config.host === '0.0.0.0' || app.config.host === '::' ? '127.0.0.1' : app.config.host;
  const baseUrl = `http://${probeHost}:${app.port}`;
  const trackedSse = new Set();
  let closed = false;

  function sessionClient(clientOpts = {}) {
    return createSessionClient(baseUrl, clientOpts);
  }

  async function openSse(clientOrHeaders = null, ssePath = '/api/events') {
    let headers = {};
    const isSessionClient = clientOrHeaders && typeof clientOrHeaders.buildAuthHeaders === 'function';
    if (isSessionClient) {
      headers = clientOrHeaders.buildAuthHeaders();
    } else if (clientOrHeaders && typeof clientOrHeaders === 'object') {
      headers = { ...clientOrHeaders };
    }
    const stream = await openSseStream(`${baseUrl}${ssePath}`, { headers });
    if (isSessionClient && typeof clientOrHeaders.absorbHeaders === 'function' && stream.headers) {
      clientOrHeaders.absorbHeaders(stream.headers);
    }
    trackedSse.add(stream);
    const origClose = stream.close;
    stream.close = async () => {
      trackedSse.delete(stream);
      return origClose();
    };
    return stream;
  }

  async function close() {
    if (closed) return;
    closed = true;
    const streams = Array.from(trackedSse);
    trackedSse.clear();
    await settleTeardownPhases(
      streams.map((stream, idx) => [`sseStream[${idx}].close`, () => stream.close()]),
      [
        'app.close',
        async () => {
          if (typeof app.server?.closeAllConnections === 'function') {
            try {
              app.server.closeAllConnections();
            } catch {
              // ignore
            }
          }
          await app.close();
        },
      ]
    );
  }

  return {
    app,
    mail,
    sms,
    port: app.port,
    url: baseUrl,
    sessionClient,
    openSse,
    close,
  };
}

function buildChildEnv(envOverrides = {}) {
  const childEnv = { ...process.env };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined || v === null) {
      delete childEnv[k];
    } else {
      childEnv[k] = String(v);
    }
  }
  return childEnv;
}

export function parseHubStdoutUrl(stdout) {
  const boundMatch = /Bound Address\s*:\s*http:\/\/([^\s:]+):(\d+)/i.exec(stdout);
  if (boundMatch) {
    return { host: boundMatch[1], port: Number(boundMatch[2]) };
  }
  const urlMatch = /(?:Dashboard & API|Local URL)\s*:\s*http:\/\/([^\s:]+):(\d+)/i.exec(stdout);
  if (urlMatch) {
    return { host: urlMatch[1], port: Number(urlMatch[2]) };
  }
  return null;
}

export async function spawnHubProcess({ env = {}, timeoutMs = 10_000 } = {}) {
  const childEnv = buildChildEnv(env);
  const child = spawn(
    process.execPath,
    ['--no-warnings=ExperimentalWarning', 'src/index.js'],
    {
      cwd: PROJECT_ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stdout = '';
  let stderr = '';
  let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });

  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  let boundHost = null;
  let boundPort = null;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (exitInfo) {
      throw new Error(
        `Hub subprocess exited early (code=${exitInfo.code}, signal=${exitInfo.signal}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
      );
    }
    const parsed = parseHubStdoutUrl(stdout);
    if (parsed && (/Press Ctrl\+C/i.test(stdout) || /SQLite Store/i.test(stdout) || /Dashboard & API/i.test(stdout))) {
      boundHost = parsed.host;
      boundPort = parsed.port;
      break;
    }
    await sleep(40);
  }

  if (!boundPort) {
    await stopChild();
    throw new Error(
      `Timed out waiting for Hub subprocess URL within ${timeoutMs}ms.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
    );
  }

  const probeHost = boundHost === '0.0.0.0' || boundHost === '::' ? '127.0.0.1' : boundHost;
  const baseUrl = `http://${probeHost}:${boundPort}`;

  let healthy = false;
  while (Date.now() < deadline) {
    if (exitInfo) {
      throw new Error(
        `Hub subprocess exited before /api/health responded (code=${exitInfo.code}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) {
        healthy = true;
        break;
      }
    } catch {
      // retry until listening
    }
    await sleep(50);
  }

  if (!healthy) {
    await stopChild();
    throw new Error(
      `Timed out waiting for ${baseUrl}/api/health 200.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
    );
  }

  async function stopChild() {
    if (exitInfo) {
      return { ...exitInfo, stdout, stderr };
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    const result = await Promise.race([
      exitPromise,
      sleep(2500).then(() => null),
    ]);
    if (!result) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      await Promise.race([exitPromise, sleep(1500)]);
    }
    return {
      code: exitInfo?.code ?? null,
      signal: exitInfo?.signal ?? null,
      stdout,
      stderr,
    };
  }

  return {
    child,
    boundHost,
    port: boundPort,
    url: baseUrl,
    getStdout: () => stdout,
    getStderr: () => stderr,
    sessionClient: (opts = {}) => createSessionClient(baseUrl, opts),
    stop: stopChild,
  };
}

export async function runHubProcessExpectExit({ env = {}, timeoutMs = 8000 } = {}) {
  const childEnv = buildChildEnv(env);
  const child = spawn(
    process.execPath,
    ['--no-warnings=ExperimentalWarning', 'src/index.js'],
    {
      cwd: PROJECT_ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => {
    stdout += c.toString('utf8');
  });
  child.stderr.on('data', (c) => {
    stderr += c.toString('utf8');
  });

  const exited = await Promise.race([
    new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ timedOut: false, code, signal }));
    }),
    sleep(timeoutMs).then(() => ({ timedOut: true, code: null, signal: null })),
  ]);

  if (exited.timedOut) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
    await sleep(200);
  }

  return { ...exited, stdout, stderr };
}

function inspectSqliteFile(dbFilePath) {
  const db = new DatabaseSync(dbFilePath);
  try {
    const tables = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all();
    const tableNames = new Set(tables.map((t) => t.name));

    const countOf = (tbl) =>
      tableNames.has(tbl) ? Number(db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c) : 0;

    const inboxes = countOf('inboxes');
    const messages = countOf('messages');
    const smsNumbers = countOf('sms_numbers');
    const smsMessages = countOf('sms_messages');
    const settings = countOf('settings');

    let pairs = 0;
    let inboxPairIds = [];
    let smsPairIds = [];
    if (tableNames.has('inboxes') && tableNames.has('sms_numbers')) {
      inboxPairIds = db
        .prepare("SELECT DISTINCT pair_id FROM inboxes WHERE pair_id IS NOT NULL AND pair_id != '' ORDER BY pair_id")
        .all()
        .map((r) => r.pair_id);
      smsPairIds = db
        .prepare("SELECT DISTINCT pair_id FROM sms_numbers WHERE pair_id IS NOT NULL AND pair_id != '' ORDER BY pair_id")
        .all()
        .map((r) => r.pair_id);
      pairs = new Set([...inboxPairIds, ...smsPairIds]).size;
    }

    const integrityRow = db.prepare('PRAGMA integrity_check').get();
    const integrityCheck = Object.values(integrityRow || {})[0] || null;
    const foreignKeyCheck = db.prepare('PRAGMA foreign_key_check').all();
    const journalRow = db.prepare('PRAGMA journal_mode').get();
    const journalMode = Object.values(journalRow || {})[0] || null;

    const tableColumns = {};
    for (const name of tableNames) {
      tableColumns[name] = db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
    }

    const indexes = {};
    for (const name of tableNames) {
      indexes[name] = db.prepare(`PRAGMA index_list(${name})`).all();
    }

    const sampleInboxIds = tableNames.has('inboxes')
      ? db.prepare('SELECT id, address, pair_id FROM inboxes ORDER BY created_at ASC LIMIT 5').all()
      : [];
    const sampleSmsIds = tableNames.has('sms_numbers')
      ? db.prepare('SELECT id, provider, phone_digits, pair_id FROM sms_numbers ORDER BY created_at ASC LIMIT 5').all()
      : [];
    const settingsRows = tableNames.has('settings')
      ? db.prepare('SELECT key, value_json FROM settings ORDER BY key').all()
      : [];

    const smsTableSql = tables.find((t) => t.name === 'sms_numbers')?.sql || '';

    return {
      counts: { inboxes, messages, smsNumbers, smsMessages, settings, pairs },
      inboxPairIds,
      smsPairIds,
      integrityCheck,
      foreignKeyCheck,
      journalMode: String(journalMode || '').toLowerCase(),
      tableColumns,
      indexes,
      smsTableSql,
      sampleInboxIds,
      sampleSmsIds,
      settingsRows,
    };
  } finally {
    db.close();
  }
}

export function createIsolatedDbCopy(sourceDbPath = null) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-db-'));
  const baselineDir = path.join(tmpRoot, 'baseline');
  const runDir = path.join(tmpRoot, 'run');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });

  const baseName = sourceDbPath ? path.basename(sourceDbPath) : 'otp-hub.sqlite';
  const baselineDbPath = path.join(baselineDir, baseName);
  const runDbPath = path.join(runDir, baseName);

  if (sourceDbPath && fs.existsSync(sourceDbPath)) {
    const suffixes = ['', '-wal', '-shm'];
    for (const suffix of suffixes) {
      const src = `${sourceDbPath}${suffix}`;
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(baselineDir, `${baseName}${suffix}`));
        fs.copyFileSync(src, path.join(runDir, `${baseName}${suffix}`));
      }
    }
  } else {
    createLegacySqliteFixture(baselineDbPath);
    const suffixes = ['', '-wal', '-shm'];
    for (const suffix of suffixes) {
      const src = `${baselineDbPath}${suffix}`;
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(runDir, `${baseName}${suffix}`));
      }
    }
  }

  const baseline = inspectSqliteFile(baselineDbPath);

  return {
    tmpRoot,
    baselineDir,
    runDir,
    baselineDbPath,
    runDbPath,
    baseline,
    inspectDb(targetPath = runDbPath) {
      return inspectSqliteFile(targetPath);
    },
    mutateRunDb(fn) {
      const db = new DatabaseSync(runDbPath);
      try {
        return fn(db);
      } finally {
        db.close();
      }
    },
    async cleanup() {
      await removeDirWithRetries(tmpRoot);
    },
  };
}
