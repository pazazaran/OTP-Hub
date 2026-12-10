import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { removeDirWithRetries, sleep } from './hub-harness.js';

const execFileAsync = promisify(execFile);

export function findBrowserBinary() {
  const envCandidates = [process.env.CHROME_PATH, process.env.BROWSER_PATH].filter(Boolean);
  const winCandidates = [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['ProgramFiles(x86)'] &&
      path.join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env['ProgramFiles(x86)'] &&
      path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);

  const unixCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];

  const all = [...envCandidates, ...winCandidates, ...unixCandidates];
  for (const candidate of all) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 8000) {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting CDP WebSocket to ${this.wsUrl}`));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });

      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${ev?.message || 'connection failed'}`));
      });

      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id !== undefined) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) {
              entry.reject(new Error(`CDP ${entry.method} error: ${msg.error.message || JSON.stringify(msg.error)}`));
            } else {
              entry.resolve(msg.result || {});
            }
          }
        } else if (msg.method) {
          const set = this.listeners.get(msg.method);
          if (set) {
            for (const fn of set) {
              try {
                fn(msg.params || {});
              } catch {
                // ignore listener error
              }
            }
          }
        }
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`CDP socket closed while awaiting ${entry.method}`));
          this.pending.delete(id);
        }
      });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}, timeoutMs = 10_000) {
    if (!this.ws || this.closed) {
      return Promise.reject(new Error(`Cannot send CDP ${method}: connection closed`));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.closed = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`CDP connection closed (${entry.method})`));
      this.pending.delete(id);
    }
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

export async function launchCdpSession(options = {}) {
  const {
    browserPath = findBrowserBinary(),
    width = 1280,
    height = 800,
    mobile = false,
    deviceScaleFactor = mobile ? 2 : 1,
    timeoutMs = 15_000,
  } = options;

  if (!browserPath) {
    throw new Error('No Chromium/Chrome/Edge binary found for CDP session');
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-e2e-cdp-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--disable-gpu-shader-disk-cache',
    '--disable-extensions',
    '--disable-background-timer-throttling',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    '--disable-background-networking',
    '--disable-crash-reporter',
    '--noerrdialogs',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let browserOutput = '';
  let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    proc.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });

  function destroyChildStdio() {
    try {
      proc.stdout?.destroy();
    } catch {
      // ignore
    }
    try {
      proc.stderr?.destroy();
    } catch {
      // ignore
    }
  }

  function killProcessTreeSync() {
    if (process.platform === 'win32' && proc.pid) {
      try {
        execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        // ignore if already exited
      }
    }
    if (!exitInfo) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  async function killWindowsOrphansByUserDataDir() {
    if (process.platform !== 'win32' || !userDataDir) return;
    const dirToken = path.basename(userDataDir);
    if (!dirToken || !dirToken.startsWith('tmh-e2e-cdp-')) return;
    const browserExe = path.basename(browserPath).toLowerCase().replace(/'/g, "''");
    const safeToken = dirToken.replace(/'/g, "''");
    const uniqueNames = Array.from(
      new Set([browserExe, 'chrome.exe', 'msedge.exe', 'chromium.exe', 'chrome_crashpad_handler.exe'])
    );
    const wmiFilter = uniqueNames.map((n) => `Name='${n}'`).join(' OR ');
    const psScript = [
      `$token = '${safeToken}'`,
      `$procs = @(Get-CimInstance Win32_Process -Filter "${wmiFilter}" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($token) })`,
      `foreach ($p in $procs) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }`,
      `if ($procs.Count -gt 0) { try { Wait-Process -Id ($procs.ProcessId) -Timeout 5 -ErrorAction SilentlyContinue } catch {} }`,
    ].join('; ');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { windowsHide: true, timeout: 20_000 }
        );
        return;
      } catch (err) {
        if (attempt === 1) {
          console.warn(`[cdpClient] WMI orphan cleanup failed: ${err?.message || err}`);
        }
      }
    }
  }

  async function cleanupUserDataDir({ throwOnFailure = true } = {}) {
    if (process.platform === 'win32') {
      try {
        await removeDirWithRetries(userDataDir, { retries: 6, delayMs: 100 });
        return;
      } catch (firstErr) {
        if (
          firstErr?.code === 'EBUSY' ||
          firstErr?.code === 'EPERM' ||
          firstErr?.code === 'ENOTEMPTY'
        ) {
          await killWindowsOrphansByUserDataDir();
          await sleep(150);
        } else {
          if (throwOnFailure) throw firstErr;
          return;
        }
      }
    }

    try {
      await removeDirWithRetries(userDataDir, { retries: 60, delayMs: 250 });
    } catch (err) {
      if (
        process.platform === 'win32' &&
        (err?.code === 'EBUSY' || err?.code === 'EPERM' || err?.code === 'ENOTEMPTY')
      ) {
        await killWindowsOrphansByUserDataDir();
        await sleep(250);
        try {
          await removeDirWithRetries(userDataDir, { retries: 30, delayMs: 250 });
          return;
        } catch (finalErr) {
          if (throwOnFailure) throw finalErr;
          console.warn(`[cdpClient] best-effort userDataDir cleanup skipped (${finalErr.code}): ${userDataDir}`);
          return;
        }
      }
      if (throwOnFailure) throw err;
    }
  }

  proc.stdout.on('data', (c) => {
    browserOutput += c.toString('utf8');
  });
  proc.stderr.on('data', (c) => {
    browserOutput += c.toString('utf8');
  });

  let browserWsUrl = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exitInfo) {
      destroyChildStdio();
      await cleanupUserDataDir({ throwOnFailure: false });
      throw new Error(`Browser exited early (${exitInfo.code}): ${browserOutput}`);
    }
    const match = /DevTools listening on (ws:\/\/[^\s]+)/i.exec(browserOutput);
    if (match) {
      browserWsUrl = match[1];
      break;
    }
    await sleep(40);
  }

  if (!browserWsUrl) {
    killProcessTreeSync();
    await Promise.race([exitPromise, sleep(1500)]);
    destroyChildStdio();
    await cleanupUserDataDir({ throwOnFailure: false });
    throw new Error(`Timed out waiting for DevTools WebSocket URL: ${browserOutput}`);
  }

  const debugPort = new URL(browserWsUrl).port;
  let pageWsUrl = null;
  for (let i = 0; i < 30; i += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pageTarget) {
        pageWsUrl = pageTarget.webSocketDebuggerUrl;
        break;
      }
    } catch {
      // retry
    }
    await sleep(50);
  }

  if (!pageWsUrl) {
    killProcessTreeSync();
    await Promise.race([exitPromise, sleep(1500)]);
    destroyChildStdio();
    await cleanupUserDataDir({ throwOnFailure: false });
    throw new Error('Could not discover CDP page target WebSocket URL');
  }

  const page = new CdpConnection(pageWsUrl);
  await page.connect();

  let closing = false;
  let closePromise = null;
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const networkById = new Map();
  const networkTimeline = [];

  page.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push({ text, ts: Date.now() });
    }
  });

  page.on('Runtime.exceptionThrown', (params) => {
    const desc =
      params.exceptionDetails?.exception?.description ||
      params.exceptionDetails?.text ||
      'Uncaught exception';
    pageErrors.push({ description: desc, ts: Date.now() });
  });

  page.on('Network.requestWillBeSent', (params) => {
    const resourceType = params.type || params.resourceType || '';
    const existing = networkById.get(params.requestId);
    if (existing) {
      if (params.request?.url) existing.url = params.request.url;
      if (params.request?.method) existing.method = params.request.method;
      if (resourceType) {
        existing.type = resourceType;
        existing.resourceType = resourceType;
      }
      if (params.documentURL) existing.documentURL = params.documentURL;
      return;
    }
    const entry = {
      requestId: params.requestId,
      url: params.request?.url || '',
      method: params.request?.method || 'GET',
      type: resourceType,
      resourceType,
      documentURL: params.documentURL || '',
      startedAt: params.timestamp,
      responseAt: null,
      finishedAt: null,
      status: null,
      orderIndex: networkTimeline.length,
    };
    networkById.set(params.requestId, entry);
    networkTimeline.push(entry);
  });

  page.on('Network.responseReceived', (params) => {
    const entry = networkById.get(params.requestId);
    if (entry) {
      entry.responseAt = params.timestamp;
      entry.status = params.response?.status ?? null;
      if (!entry.url && params.response?.url) entry.url = params.response.url;
      if (!entry.type && params.type) {
        entry.type = params.type;
        entry.resourceType = params.type;
      }
    }
    if ((params.response?.status ?? 0) >= 400 && !closing) {
      failedRequests.push({
        url: params.response?.url || entry?.url || '',
        status: params.response?.status,
        ts: Date.now(),
      });
    }
  });

  page.on('Network.loadingFinished', (params) => {
    const entry = networkById.get(params.requestId);
    if (entry) {
      entry.finishedAt = params.timestamp;
    }
  });

  page.on('Network.loadingFailed', (params) => {
    if (closing) return;
    const entry = networkById.get(params.requestId);
    const url = entry?.url || '';
    const resourceType = params.type || entry?.resourceType || entry?.type || '';
    const errorText = params.errorText || 'loadingFailed';
    const isCanceled = Boolean(params.canceled);
    const isAborted = errorText === 'net::ERR_ABORTED';

    // Only ignore genuinely benign aborts:
    // 1. SSE EventSource (/api/events) aborted/canceled during reconnect or teardown
    let isEventsPath = false;
    if (url) {
      try {
        isEventsPath = new URL(url).pathname === '/api/events';
      } catch {
        isEventsPath = false;
      }
    }
    const isBenignSseAbort =
      (isAborted || isCanceled) && (resourceType === 'EventSource' || isEventsPath);
    // 2. Internal about:blank / about:srcdoc document loads canceled mid-flight
    //    (e.g. #readerIframe.srcdoc updated while an earlier srcdoc load was still in flight;
    //    Chromium does not emit Network.requestWillBeSent for about:srcdoc so !entry and url === '')
    const isAboutDocument = url === 'about:blank' || url === 'about:srcdoc' || url.startsWith('about:');
    const isBenignDocumentAbort =
      isAborted &&
      (isAboutDocument || (isCanceled && !entry && url === '' && resourceType === 'Document'));

    if (isBenignSseAbort || isBenignDocumentAbort) return;

    failedRequests.push({
      url,
      status: 0,
      errorText,
      ts: Date.now(),
    });
  });

  page.on('Log.entryAdded', (params) => {
    if (closing) return;
    const entry = params?.entry;
    if (entry && entry.level === 'error') {
      consoleErrors.push({
        text: entry.text || 'Browser log error',
        source: entry.source || 'log',
        url: entry.url || '',
        ts: Date.now(),
      });
    }
  });

  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      (() => {
        if (!window.__tmhCspViolations) {
          window.__tmhCspViolations = [];
          document.addEventListener('securitypolicyviolation', (e) => {
            window.__tmhCspViolations.push({
              violatedDirective: e.violatedDirective,
              blockedURI: e.blockedURI,
            });
          });
        }
      })();
    `,
  });
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Network.enable');
  await page.send('DOM.enable');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor,
    mobile,
  });

  async function evaluate(expression) {
    const res = await page.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Evaluation threw exception';
      throw new Error(`CDP evaluate failed: ${msg}`);
    }
    return res.result?.value;
  }

  async function navigate(targetUrl, { waitForLoad = true } = {}) {
    let loadPromise = null;
    if (waitForLoad) {
      loadPromise = new Promise((resolve) => {
        const off = page.on('Page.loadEventFired', () => {
          off();
          resolve();
        });
        setTimeout(() => {
          off();
          resolve();
        }, 8000);
      });
    }
    await page.send('Page.navigate', { url: targetUrl });
    if (loadPromise) await loadPromise;
    await evaluate(`
      (() => {
        if (!window.__tmhCspViolations) {
          window.__tmhCspViolations = [];
          document.addEventListener('securitypolicyviolation', (e) => {
            window.__tmhCspViolations.push({
              violatedDirective: e.violatedDirective,
              blockedURI: e.blockedURI,
            });
          });
        }
      })()
    `);
  }

  async function setViewport({ width: w, height: h, mobile: m = false, deviceScaleFactor: dpr = m ? 2 : 1 }) {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: dpr,
      mobile: m,
    });
    await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
  }

  async function waitFor(exprOrFn, { timeoutMs: waitTimeout = 8000, intervalMs = 80 } = {}) {
    const expr = typeof exprOrFn === 'function' ? `(${exprOrFn.toString()})()` : exprOrFn;
    const end = Date.now() + waitTimeout;
    while (Date.now() < end) {
      const val = await evaluate(expr);
      if (val) return val;
      await sleep(intervalMs);
    }
    throw new Error(`Timed out after ${waitTimeout}ms waiting for condition: ${expr.slice(0, 140)}`);
  }

  async function click(selector) {
    const clicked = await evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        el.click();
        return true;
      })()
    `);
    if (!clicked) {
      throw new Error(`CDP click: element not found for selector "${selector}"`);
    }
  }

  async function pressKey(key = 'Escape') {
    await page.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code: key,
      windowsVirtualKeyCode: key === 'Escape' ? 27 : 0,
    });
    await page.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: key,
      windowsVirtualKeyCode: key === 'Escape' ? 27 : 0,
    });
  }

  async function getLayoutMetrics() {
    await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    return evaluate(`
      (() => {
        const rootOverflow = document.documentElement.scrollWidth > window.innerWidth;
        const bodyOverflow = document.body ? document.body.scrollWidth > window.innerWidth : false;
        const containerSelectors = ['.app-shell', '.workspace', '.pane', 'body'];
        const containerOverflows = [];
        for (const sel of containerSelectors) {
          for (const el of document.querySelectorAll(sel)) {
            if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
              containerOverflows.push({
                selector: sel,
                className: el.className || '',
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
              });
            }
          }
        }
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          containerOverflows,
          overflowX: rootOverflow || bodyOverflow || containerOverflows.length > 0,
        };
      })()
    `);
  }

  function resetTelemetry() {
    consoleErrors.length = 0;
    pageErrors.length = 0;
    failedRequests.length = 0;
    networkTimeline.length = 0;
    networkById.clear();
  }

  async function close() {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      page.close();

      if (process.platform === 'win32') {
        killProcessTreeSync();
        await Promise.race([exitPromise, sleep(2000)]);
      } else {
        if (browserWsUrl && !exitInfo) {
          const browserConn = new CdpConnection(browserWsUrl);
          try {
            await browserConn.connect(2000);
            await browserConn.send('Browser.close', {}, 2000).catch(() => {});
          } catch {
            // ignore
          } finally {
            browserConn.close();
          }
        }

        const exited = await Promise.race([
          exitPromise,
          sleep(6000).then(() => null),
        ]);
        if (!exited && !exitInfo) {
          killProcessTreeSync();
          await Promise.race([exitPromise, sleep(1500)]);
        }
      }
      destroyChildStdio();

      await cleanupUserDataDir({ throwOnFailure: true });
    })();
    return closePromise;
  }

  return {
    browserPath,
    page,
    consoleErrors,
    pageErrors,
    failedRequests,
    networkTimeline,
    navigate,
    setViewport,
    evaluate,
    waitFor,
    click,
    pressKey,
    getLayoutMetrics,
    resetTelemetry,
    close,
  };
}
