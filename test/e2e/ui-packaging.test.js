import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { findBrowserBinary, launchCdpSession } from '../helpers/cdp-client.js';
import { PROJECT_ROOT, settleTeardown, sleep, startTestHub } from '../helpers/hub-harness.js';

describe('Tier 1 — F6: Visual Polish, Responsive UI & Launch Branding', () => {
  it('T1-F6-01: index.html includes SEO, Open Graph, Twitter, viewport, and favicon metadata', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const res = await hub.sessionClient().get('/');
    assert.equal(res.status, 200);
    const html = res.rawText;

    assert.match(html, /<title>[^<]+<\/title>/i);
    assert.match(html, /<meta\s+[^>]*name=["']viewport["'][^>]*width=device-width/i);
    assert.match(html, /<meta\s+[^>]*name=["']description["'][^>]*content=["'][^"']+["']/i);
    assert.match(html, /<meta\s+[^>]*property=["']og:title["'][^>]*content=["'][^"']+["']/i);
    assert.match(html, /<meta\s+[^>]*property=["']og:description["'][^>]*content=["'][^"']+["']/i);
    assert.match(html, /<meta\s+[^>]*property=["']og:type["'][^>]*content=["'][^"']+["']/i);
    assert.match(html, /<meta\s+[^>]*property=["']og:image["'][^>]*content=["'][^"']*og-card\.svg["']/i);
    assert.match(html, /<meta\s+[^>]*name=["']twitter:card["'][^>]*content=["'][^"']+["']/i);
    assert.match(html, /<link\s+[^>]*rel=["'][^"']*icon[^"']*["'][^>]*>/i);
  });

  it('T1-F6-02: /favicon.svg and /og-card.svg are served with 200 and image/svg+xml', async (t) => {
    const hub = await startTestHub();
    t.after(async () => {
      await hub.close();
    });

    const client = hub.sessionClient();
    const fav = await client.get('/favicon.svg');
    const og = await client.get('/og-card.svg');

    assert.equal(fav.status, 200);
    assert.match(fav.headers.get('content-type') || '', /image\/svg\+xml/i);
    assert.ok(fav.rawText.includes('<svg'));

    assert.equal(og.status, 200);
    assert.match(og.headers.get('content-type') || '', /image\/svg\+xml/i);
    assert.ok(og.rawText.includes('<svg'));
  });

  it('T1-F6-03: Desktop viewport (1280x800) loads with zero console/page/network errors and zero overflow', async (t) => {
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
    cdp = await launchCdpSession({ browserPath: browserBin, width: 1280, height: 800, mobile: false });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => {
      const b = document.querySelector('#sseBadge');
      return b && b.classList.contains('live');
    });

    const metrics = await cdp.getLayoutMetrics();
    assert.equal(metrics.innerWidth, 1280);
    assert.equal(metrics.overflowX, false, `Desktop overflow: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T1-F6-04: Mobile viewport (375x812) stacks panes cleanly without overflow or 75vh trap', async (t) => {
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
    await cdp.waitFor(() => {
      const b = document.querySelector('#sseBadge');
      return b && b.classList.contains('live');
    });

    const metrics = await cdp.getLayoutMetrics();
    assert.equal(metrics.innerWidth, 375, 'Mobile viewport meta tag must yield innerWidth === 375');
    assert.equal(metrics.overflowX, false, `Mobile overflow: scrollWidth=${metrics.scrollWidth} > 375`);

    const paneLayout = await cdp.evaluate(`
      (() => {
        const panes = Array.from(document.querySelectorAll('.pane'));
        return panes.map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), maxHeight: cs.maxHeight };
        });
      })()
    `);
    assert.equal(paneLayout.length, 3);
    assert.ok(paneLayout[1].y >= paneLayout[0].y + 50, 'Center pane should stack vertically below left pane');
    assert.ok(paneLayout[2].y >= paneLayout[1].y + 50, 'Right pane should stack vertically below center pane');
    for (const p of paneLayout) {
      assert.equal(p.maxHeight, 'none', `Mobile pane should not be trapped by max-height (${p.maxHeight})`);
    }
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T1-F6-05: Tablet viewport (768x1024), topbar fit, ARIA landmarks, and :focus-visible CSS', async (t) => {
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

    const cssRes = await hub.sessionClient().get('/styles.css');
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.rawText, /:focus-visible/);

    cdp = await launchCdpSession({ browserPath: browserBin, width: 768, height: 1024, mobile: false });

    await cdp.navigate(hub.url);
    await cdp.waitFor(() => document.querySelector('#sseBadge')?.classList.contains('live'));

    const metrics = await cdp.getLayoutMetrics();
    assert.equal(metrics.overflowX, false, `Tablet overflow: scrollWidth=${metrics.scrollWidth} > ${metrics.innerWidth}`);

    const check = await cdp.evaluate(`
      (() => {
        const topbar = document.querySelector('.topbar');
        const tr = topbar ? topbar.getBoundingClientRect() : null;
        const tablist = document.querySelector('[role="tablist"]');
        const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
        const selectedTab = tabs.find((el) => el.getAttribute('aria-selected') === 'true');
        const dialog = document.querySelector('[role="dialog"]');
        const modalDialog = document.querySelector('[role="dialog"][aria-modal="true"]');
        return {
          topbarFits: tr ? tr.right <= window.innerWidth + 1 : false,
          hasTablist: Boolean(tablist),
          hasTabs: tabs.length >= 2,
          hasAriaSelected: Boolean(selectedTab),
          hasDialog: Boolean(dialog),
          hasAriaModal: Boolean(modalDialog),
        };
      })()
    `);
    assert.equal(check.topbarFits, true);
    assert.equal(check.hasTablist, true);
    assert.equal(check.hasTabs, true);
    assert.equal(check.hasAriaSelected, true);
    assert.equal(check.hasDialog, true);
    assert.equal(check.hasAriaModal, true);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });
});

describe('Tier 1 — F7: Client Session, Failover & 429 UX', () => {
  it('T1-F7-01: Serialized /api/session bootstrap completes before dashboard boot fetches and /api/events', async (t) => {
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

    const sessReq = cdp.networkTimeline.find((r) => {
      try {
        return new URL(r.url).pathname === '/api/session';
      } catch {
        return false;
      }
    });
    assert.ok(sessReq, 'Expected GET /api/session during boot');
    assert.equal(sessReq.status, 200);

    const bootEndpoints = ['/api/health', '/api/inboxes', '/api/sms/numbers', '/api/settings', '/api/events'];
    const dependentReqs = cdp.networkTimeline.filter((r) => {
      try {
        return bootEndpoints.includes(new URL(r.url).pathname);
      } catch {
        return false;
      }
    });
    assert.ok(
      dependentReqs.length >= bootEndpoints.length,
      `Expected boot endpoints (${bootEndpoints.join(', ')}) to fire after session, got ${dependentReqs.map((r) => r.url).join(', ')}`
    );

    assert.ok(sessReq.responseAt !== null, 'Expected /api/session responseAt timestamp');
    for (const dep of dependentReqs) {
      assert.ok(
        sessReq.orderIndex < dep.orderIndex,
        `Expected /api/session (order=${sessReq.orderIndex}) before ${dep.url} (order=${dep.orderIndex})`
      );
      assert.ok(
        sessReq.responseAt <= dep.startedAt + 0.01,
        `Expected /api/session response (${sessReq.responseAt}) before ${dep.url} started (${dep.startedAt})`
      );
    }
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T1-F7-02: UI Quick Pair mint renders pair card in #channelList and #activePairBanner', async (t) => {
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
      const banner = document.querySelector('#activePairBanner');
      const channels = document.querySelector('#channelList');
      return banner && !banner.classList.contains('hidden') && channels && channels.textContent.includes('@');
    });

    const bannerText = await cdp.evaluate('document.querySelector("#activePairBanner").textContent');
    assert.match(bannerText, /@/);
    assert.match(bannerText, /\+/);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T1-F7-03: Client Swap button lock prevents duplicate parallel rotate requests', async (t) => {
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
      return b && !b.classList.contains('hidden');
    });

    // Add deterministic delay so rapid double-click tests in-flight button locking
    hub.mail.setCreateDelay('mock_mail_a', 200);
    hub.mail.setCreateDelay('mock_mail_b', 200);
    hub.mail.setCreateDelay('mock_mail_c', 200);

    const beforeRotateCount = cdp.networkTimeline.filter((r) => r.url.includes('/rotate-email')).length;
    const lockResult = await cdp.evaluate(`
      (() => {
        const findMailSwapBtn = () => {
          const btns = Array.from(document.querySelectorAll('#activePairBanner button'));
          return (
            btns.find((b) => /rotate|swap/i.test(b.textContent || '') && /mail/i.test(b.textContent || '')) ||
            btns.find((b) => /swapping|swap|rotate/i.test(b.textContent || '')) ||
            null
          );
        };
        const swapBtn = findMailSwapBtn();
        if (!swapBtn) return { found: false };
        swapBtn.click();
        const liveBtnAfterClick = findMailSwapBtn();
        const disabledImmediately = Boolean((liveBtnAfterClick && liveBtnAfterClick.disabled) || swapBtn.disabled);
        if (liveBtnAfterClick) liveBtnAfterClick.click();
        swapBtn.click();
        return { found: true, disabledImmediately };
      })()
    `);
    assert.equal(lockResult.found, true, 'Expected Swap/Rotate button inside #activePairBanner');
    assert.equal(lockResult.disabledImmediately, true, 'Swap button must disable immediately while request is in flight');

    await sleep(450);
    const afterRotateCount = cdp.networkTimeline.filter((r) => r.url.includes('/rotate-email')).length;
    assert.equal(afterRotateCount - beforeRotateCount, 1, 'Double-click must send only 1 rotate-email request');
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T1-F7-04: Client renders failover warnings toast on degraded Quick Pair mint', async (t) => {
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

    hub.mail.setFailNext('mock_mail_a', { status: 503, message: 'Mock primary degraded' });
    await cdp.click('#btnQuickPair');

    await cdp.waitFor(() => {
      const banner = document.querySelector('#activePairBanner');
      const stack = document.querySelector('#toastStack');
      return (
        banner &&
        !banner.classList.contains('hidden') &&
        banner.textContent.includes('@') &&
        stack &&
        stack.children.length > 0 &&
        /fallback|warning|mock_mail|degraded|provider/i.test(stack.textContent || '')
      );
    });

    const uiState = await cdp.evaluate(`
      (() => ({
        bannerText: document.querySelector('#activePairBanner')?.textContent || '',
        bannerHidden: document.querySelector('#activePairBanner')?.classList.contains('hidden') ?? true,
        toastText: document.querySelector('#toastStack')?.textContent || '',
        errorToasts: Array.from(document.querySelectorAll('#toastStack .toast.error')).map((el) => el.textContent),
      }))()
    `);
    assert.equal(uiState.bannerHidden, false);
    assert.match(uiState.bannerText, /@/);
    assert.match(uiState.bannerText, /\+/);
    assert.deepEqual(uiState.errorToasts, []);
    assert.match(uiState.toastText, /fallback|warning|mock_mail|degraded|provider/i);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });

  it('T1-F7-05: HTML email srcdoc preview renders safely under production CSP', async (t) => {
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
      return b && !b.classList.contains('hidden');
    });

    const address = await cdp.evaluate(`
      (() => {
        const vals = Array.from(document.querySelectorAll('#activePairBanner .pair-row-val')).map((el) => el.textContent.trim());
        return vals.find((v) => v.includes('@')) || '';
      })()
    `);
    assert.ok(address.includes('@'));

    hub.mail.pushMessage(address, {
      externalId: 'cdp_html_1',
      subject: 'HTML Preview 445566',
      text: 'Code 445566',
      html: '<div><p>Hello user! <b>Code 445566</b></p></div>',
    });

    await cdp.click('#btnPollAll');
    await cdp.waitFor(() => {
      const list = document.querySelector('#messageList');
      return list && list.textContent.includes('445566');
    });

    await cdp.evaluate('document.querySelector("#messageList .message-card, #messageList > *").click()');
    await cdp.waitFor(() => {
      const f = document.querySelector('#readerIframe');
      return f && (f.getAttribute('srcdoc') || '').includes('445566');
    });

    const violations = await cdp.evaluate('window.__tmhCspViolations || []');
    assert.deepEqual(violations, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.failedRequests, []);
  });
});

describe('Tier 1 — F8: Free Hosting Packaging & Documentation', () => {
  it('T1-F8-01: package.json maintains zero runtime/dev npm dependencies and Node >=22 ESM', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');
    assert.match(pkg.engines?.node || '', /22/);
    assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
    assert.equal(Object.keys(pkg.devDependencies || {}).length, 0);
  });

  it('T1-F8-02: Dockerfile uses Node 22 slim, non-root user, /app/data, HOST=0.0.0.0, and HEALTHCHECK', () => {
    const dockerfilePath = path.join(PROJECT_ROOT, 'Dockerfile');
    assert.equal(fs.existsSync(dockerfilePath), true, 'Dockerfile must exist');
    const content = fs.readFileSync(dockerfilePath, 'utf8');

    assert.match(content, /^FROM\s+node:22[^\s]*-slim/im);
    assert.match(content, /^USER\s+node\b/im);
    assert.match(content, /\/app\/data/);
    assert.match(content, /HOST\s*=?\s*0\.0\.0\.0/);
    assert.match(content, /HEALTHCHECK[\s\S]*\/api\/health/i);
  });

  it('T1-F8-03: .dockerignore excludes data/, *.sqlite*, .git, and .env', () => {
    const dockerignorePath = path.join(PROJECT_ROOT, '.dockerignore');
    assert.equal(fs.existsSync(dockerignorePath), true, '.dockerignore must exist');
    const content = fs.readFileSync(dockerignorePath, 'utf8').replace(/\r\n/g, '\n');

    assert.match(content, /^\/?data(\/(\*\*)?)?(\s*(#.*)?)$/m);
    assert.match(content, /\*\.sqlite/);
    assert.match(content, /\.git/);
    assert.match(content, /\.env/);
  });

  it('T1-F8-04: render.yaml defines web service aligned with HOST=0.0.0.0, PORT, DB_PATH, TRUST_PROXY, and /api/health', () => {
    const renderPath = path.join(PROJECT_ROOT, 'render.yaml');
    assert.equal(fs.existsSync(renderPath), true, 'render.yaml must exist');
    const content = fs.readFileSync(renderPath, 'utf8');

    assert.match(content, /type:\s*web/i);
    assert.match(content, /healthCheckPath:\s*\/api\/health/i);
    assert.match(content, /HOST/);
    assert.match(content, /0\.0\.0\.0/);
    assert.match(content, /TRUST_PROXY/);
    assert.match(content, /DB_PATH/);
  });

  it('T1-F8-05: README.md and docs/HOSTING.md cover Cloudflare Tunnel/Access, free domains, and Render/SQLite', () => {
    const readmePath = path.join(PROJECT_ROOT, 'README.md');
    const hostingPath = path.join(PROJECT_ROOT, 'docs', 'HOSTING.md');
    assert.equal(fs.existsSync(readmePath), true, 'README.md must exist');
    assert.equal(fs.existsSync(hostingPath), true, 'docs/HOSTING.md must exist');

    const readme = fs.readFileSync(readmePath, 'utf8');
    const hosting = fs.readFileSync(hostingPath, 'utf8');
    assert.ok(readme.length > 200);
    assert.match(hosting, /cloudflared|Cloudflare Tunnel/i);
    assert.match(hosting, /Cloudflare Access/i);
    assert.match(hosting, /domain/i);
    assert.match(hosting, /Render/i);
    assert.match(hosting, /SQLite/i);
  });
});
