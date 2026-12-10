import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../src/config.js';
import { HubDatabase } from '../../src/db/database.js';
import { startHub } from '../../src/index.js';
import { resolveSameOriginUrl } from '../../src/providers/sms/helpers.js';
import { anonymsmsProvider } from '../../src/providers/sms/anonymsms.js';
import { extractClientIp } from '../../src/server/rate-limit.js';
import { fetchJson, isBlockedHost } from '../../src/utils/http.js';
import { createMockMailHarness, createMockSmsHarness } from '../helpers/mock-providers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

describe('Security Hardening Regressions', () => {
  let app;
  let mailMock;
  let smsMock;

  before(async () => {
    mailMock = createMockMailHarness();
    smsMock = createMockSmsHarness();
    app = await startHub({
      port: 0,
      dbPath: ':memory:',
      autoWarm: false,
      trustProxy: true,
      proxyMode: 'xff',
      trustProxyHops: 1,
      registry: mailMock.registry,
      smsRegistry: smsMock.smsRegistry,
      rateLimit: { windowMs: 60_000, apiMax: 200, provisionMax: 50, probeMax: 50 },
    });
  });

  after(async () => {
    if (app) await app.close();
  });

  it('extracts proxy IPs safely across none, xff (rightmost hop), and cloudflare modes', () => {
    const fakeReq = {
      headers: {
        'cf-connecting-ip': '198.51.100.99',
        'x-forwarded-for': '203.0.113.10, 198.51.100.2, 10.0.0.5',
      },
      socket: { remoteAddress: '127.0.0.1' },
    };

    assert.equal(extractClientIp(fakeReq, { proxyMode: 'none' }), '127.0.0.1');
    // xff ignores spoofed CF-Connecting-IP and leftmost XFF, picking rightmost untrusted hop
    assert.equal(extractClientIp(fakeReq, { proxyMode: 'xff', trustProxyHops: 1 }), '10.0.0.5');
    assert.equal(extractClientIp(fakeReq, { proxyMode: 'xff', trustProxyHops: 2 }), '198.51.100.2');
    // cloudflare trusts CF-Connecting-IP
    assert.equal(extractClientIp(fakeReq, { proxyMode: 'cloudflare' }), '198.51.100.99');

    const cfgDefault = loadConfig({ trustProxy: true });
    assert.equal(cfgDefault.proxyMode, 'xff');
    assert.equal(cfgDefault.trustProxyHops, 1);
  });

  it('blocks Login CSRF and cross-site mutations while preserving bodyless CLI POST ergonomics', async () => {
    const sessRes = await fetch(`${app.url}/api/session`);
    const { sessionToken } = await sessRes.json();

    // 1. text/plain POST to /api/session/import must return 415
    const plainImport = await fetch(`${app.url}/api/session/import`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ sessionToken }),
    });
    assert.equal(plainImport.status, 415);

    // 2. Empty body POST to /api/session/import without application/json must return 415
    const emptyNoCtImport = await fetch(`${app.url}/api/session/import`, {
      method: 'POST',
    });
    assert.equal(emptyNoCtImport.status, 415);

    // 3. Cross-origin POST with forged Origin must return 403
    const evilOriginRes = await fetch(`${app.url}/api/session/import`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ sessionToken }),
    });
    assert.equal(evilOriginRes.status, 403);

    // 4. Sec-Fetch-Site: cross-site mutation must return 403
    const crossSiteRes = await fetch(`${app.url}/api/inboxes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site',
      },
      body: JSON.stringify({ provider: 'auto' }),
    });
    assert.equal(crossSiteRes.status, 403);

    // 5. Valid application/json session import succeeds
    const okImport = await fetch(`${app.url}/api/session/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionToken }),
    });
    assert.equal(okImport.status, 200);

    // 6. Bodyless CLI POST without Content-Type still succeeds
    const cliProbe = await fetch(`${app.url}/api/providers/check`, { method: 'POST' });
    assert.equal(cliProbe.status, 200);
  });

  it('neutralizes CSV formula payloads (=, +, -, @) in /api/export?format=csv', async () => {
    const pairRes = await fetch(`${app.url}/api/pairs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(pairRes.status, 201);
    const pair = await pairRes.json();
    const authHeaders = { authorization: `Bearer ${pair.sessionToken}` };

    mailMock.pushMessage(pair.inbox.address, {
      externalId: 'csv_inj_1',
      fromAddress: 'attacker@evil.test',
      fromName: '+SUM(1,1)',
      subject: '=HYPERLINK("https://evil.test","Open")',
      text: 'Your code is 112233',
      html: '<p>Your code is 112233</p>',
      receivedAt: Date.now(),
    });
    await fetch(`${app.url}/api/inboxes/${pair.inbox.id}/poll`, {
      method: 'POST',
      headers: authHeaders,
    });

    const csvRes = await fetch(`${app.url}/api/export?format=csv`, { headers: authHeaders });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.ok(csv.includes(`"'=HYPERLINK(""https://evil.test"",""Open"")"`));
    assert.equal(csv.includes(',"=HYPERLINK'), false);
  });

  it('pins SMS sourceUrl to origin and blocks private redirects & oversized upstream streams', async () => {
    assert.equal(resolveSameOriginUrl('/number/447123456', 'https://anonymsms.com'), 'https://anonymsms.com/number/447123456');
    assert.equal(resolveSameOriginUrl('https://evil.example/number/123', 'https://anonymsms.com'), null);
    assert.equal(resolveSameOriginUrl('http://127.0.0.1:8080/admin', 'https://anonymsms.com'), null);

    assert.equal(isBlockedHost('127.0.0.1'), true);
    assert.equal(isBlockedHost('169.254.169.254'), true);
    assert.equal(isBlockedHost('10.20.0.5'), true);
    assert.equal(isBlockedHost('localhost'), true);
    assert.equal(isBlockedHost('example.com'), false);

    await assert.rejects(
      () => anonymsmsProvider.fetchMessages({ phoneDigits: '447123456', sourceUrl: 'http://127.0.0.1/secret' }),
      /Disallowed AnonymSMS source URL/
    );

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url) => {
        if (String(url).startsWith('https://public.example/redirect')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          });
        }
        return new Response('x'.repeat(2048), { status: 200 });
      };

      const redirRes = await fetchJson('https://public.example/redirect');
      assert.equal(redirRes.ok, false);
      assert.match(redirRes.error, /Blocked redirect/i);

      const bigRes = await fetchJson('https://public.example/big', { maxBytes: 512 });
      assert.equal(bigRes.ok, false);
      assert.match(bigRes.error, /byte limit/i);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('bounds meta/persona inputs and prunes expired SQLite rows while retaining active data', async () => {
    const inbRes = await fetch(`${app.url}/api/inboxes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'auto',
        meta: {
          domain: 'spoofed.evil',
          trustTier: 'spoofed',
          customNote: 'ok-note',
          nestedObj: { forbidden: true },
        },
      }),
    });
    assert.equal(inbRes.status, 201);
    const { inbox } = await inbRes.json();
    assert.notEqual(inbox.meta.domain, 'spoofed.evil');
    assert.equal(inbox.meta.trustTier, 'high');
    assert.equal(inbox.meta.customNote, 'ok-note');
    assert.equal(inbox.meta.nestedObj, undefined);

    const pairRes = await fetch(`${app.url}/api/pairs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        persona: {
          fullName: 'Safe Tester',
          country: 'US',
          unexpectedNested: { bad: true },
        },
      }),
    });
    assert.equal(pairRes.status, 201);
    const pairData = await pairRes.json();
    assert.equal(pairData.persona.fullName, 'Safe Tester');
    assert.equal(pairData.persona.unexpectedNested, undefined);

    const db = new HubDatabase(':memory:');
    try {
      const now = 1_750_000_000_000;
      db.getOrCreateSessionSecret();
      db.createInbox({
        id: 'inb_old',
        address: 'old@example.test',
        provider: 'mock',
        sessionId: 'ses_old',
        createdAt: now - 100_000_000,
        expiresAt: now - 50_000_000,
      });
      db.updateSettings({ autoCopyOtp: true }, 'ses_old');
      db.createInbox({
        id: 'inb_active',
        address: 'active@example.test',
        provider: 'mock',
        sessionId: 'ses_active',
        createdAt: now - 10_000,
        expiresAt: now + 3_600_000,
      });
      db.updateSettings({ autoCopyOtp: true }, 'ses_active');

      const pruned = db.pruneExpiredData({ retentionMs: 10_000_000, now });
      assert.equal(pruned.deletedInboxes, 1);
      assert.equal(pruned.deletedSettings, 1);
      assert.equal(db.getInbox('inb_old'), null);
      assert.ok(db.getInbox('inb_active'));
      assert.ok(db.db.prepare("SELECT key FROM settings WHERE key = 'app'").get());
      assert.ok(db.db.prepare("SELECT key FROM settings WHERE key = 'session_secret'").get());
      assert.ok(db.db.prepare("SELECT key FROM settings WHERE key = 'app:ses_active'").get());
    } finally {
      db.close();
    }
  });

  it('enforces strict HTTPS CORS scheme matching, HSTS header, and production info masking', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const httpsHost = new URL(app.url).host;
      const downgradedOriginRes = await fetch(`${app.url}/api/health`, {
        headers: {
          'x-forwarded-proto': 'https',
          origin: `http://${httpsHost}`,
        },
      });
      assert.equal(downgradedOriginRes.status, 200);
      assert.equal(downgradedOriginRes.headers.get('access-control-allow-origin'), null);
      assert.match(downgradedOriginRes.headers.get('strict-transport-security') || '', /max-age=31536000/);

      await mailMock.registry.checkAllHealth();
      const metricsRes = await fetch(`${app.url}/api/metrics`);
      assert.equal(metricsRes.status, 200);
      const metrics = await metricsRes.json();
      assert.equal(metrics.memoryMb, undefined);
      assert.equal(metrics.mailProviders[0].health.detail, undefined);
      assert.equal(metrics.mailProviders[0].health.ok, true);

      const origCreate = mailMock.registry.createInboxWithFailover;
      mailMock.registry.createInboxWithFailover = async () => {
        throw new Error('secret internal connection string');
      };
      try {
        const errRes = await fetch(`${app.url}/api/inboxes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'auto' }),
        });
        assert.equal(errRes.status, 500);
        const errBody = await errRes.json();
        assert.equal(errBody.error, 'Internal server error');
      } finally {
        mailMock.registry.createInboxWithFailover = origCreate;
      }
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }
  });

  it('blocks remote images by default in email srcdoc and exposes Load Remote Images opt-in', () => {
    const html = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'app.js'), 'utf8');

    assert.match(html, /id="btnLoadRemoteImages"/);
    assert.match(appJs, /img-src data:;/);
    assert.match(appJs, /function stripRemoteImagesForPreview/);
    assert.match(appJs, /remoteImagesAllowedIds/);
  });
});
