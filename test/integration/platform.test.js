import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startHub } from '../../src/index.js';
import { ProviderError } from '../../src/providers/mail/helpers.js';
import { createProviderRegistry, DEFAULT_PROVIDERS } from '../../src/providers/mail/index.js';
import {
  extractTempMailPlusDomainsFromHtml,
  normalizeTempMailPlusMessage,
  TEMPMAIL_PLUS_DEFAULT_DOMAINS,
  tempmailPlusProvider,
} from '../../src/providers/mail/tempmail-plus.js';
import { buildOpenApiSpec } from '../../src/server/openapi.js';
import {
  countTrackingPixels,
  detectServiceName,
  extractArtifacts,
} from '../../src/services/extractor.js';
import { createSmsProviderRegistry, DEFAULT_SMS_PROVIDERS } from '../../src/providers/sms/index.js';
import { generateQaPersona } from '../../src/utils/persona.js';
import { createSessionFetch } from '../helpers/session-client.js';

describe('TempMail.plus Provider (7th Mail Provider)', () => {
  it('is registered in DEFAULT_PROVIDERS with high-trust tier and multiple clean domains', () => {
    assert.equal(DEFAULT_PROVIDERS.length, 7);
    const registered = DEFAULT_PROVIDERS.find((p) => p.id === 'tempmail_plus');
    assert.ok(registered);
    assert.equal(registered.trustTier, 'high');
    assert.ok(registered.listDomains().length >= 8);
    assert.ok(TEMPMAIL_PLUS_DEFAULT_DOMAINS.includes('fexpost.com'));
  });

  it('extracts and ranks clean domains from HTML and falls back cleanly when empty', () => {
    const html = `
      <a class="dropdown-item" href="#">any.pink</a>
      <a class="dropdown-item" href="#">tempmail.org</a>
      <a class="dropdown-item" href="#">fexpost.com</a>
    `;
    const ranked = extractTempMailPlusDomainsFromHtml(html);
    assert.equal(ranked[0], 'any.pink');
    assert.equal(ranked[1], 'fexpost.com');
    assert.equal(ranked[2], 'tempmail.org');

    const fallback = extractTempMailPlusDomainsFromHtml('<div>no domains</div>');
    assert.deepEqual(fallback.slice(0, 2), ['fexpost.com', 'merepost.com']);
  });

  it('normalizes TempMail.plus raw payloads and timestamps safely', () => {
    const msg = normalizeTempMailPlusMessage(
      {
        mail_id: 'mp_101',
        from_mail: 'noreply@github.com',
        from_name: 'GitHub',
        to: 'qa@fexpost.com',
        subject: 'Your GitHub launch code: 482910',
        text: 'Use code 482910 to verify.',
        html: '<p>Use code <b>482910</b></p>',
        date: '2025-01-15T12:00:00Z',
        is_tls: true,
        attachments: [{ name: 'recovery.txt' }],
      },
      {},
      'qa@fexpost.com'
    );
    assert.equal(msg.externalId, 'mp_101');
    assert.equal(msg.fromAddress, 'noreply@github.com');
    assert.equal(msg.fromName, 'GitHub');
    assert.equal(msg.toAddress, 'qa@fexpost.com');
    assert.equal(msg.rawMeta.isTls, true);
    assert.equal(msg.rawMeta.hasAttachments, true);
  });

  it('supports health probe, explicit domain creation, message polling, and deletion via mocked fetch', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      const method = (init.method || 'GET').toUpperCase();
      calls.push({ method, url: target });

      if (target.startsWith('https://tempmail.plus/en/')) {
        return new Response(
          '<button class="dropdown-item">fexpost.com</button><button class="dropdown-item">merepost.com</button>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        );
      }
      if (target.includes('email=healthprobe999%40fexpost.com')) {
        return new Response(JSON.stringify({ result: true, count: 0, mail_list: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && target.includes('/api/mails/555?')) {
        return new Response(
          JSON.stringify({
            result: true,
            mail_id: 555,
            from_mail: 'security@acme.dev',
            from_name: 'Acme Security',
            to: 'qa_hero@fexpost.com',
            subject: 'Verify your login: 913742',
            text: 'Your Acme code is 913742',
            html: '<p>Your Acme code is <strong>913742</strong></p>',
            date: '2025-01-15T12:05:00Z',
            is_tls: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'GET' && target.includes('/api/mails?')) {
        return new Response(
          JSON.stringify({
            result: true,
            count: 2,
            mail_list: [
              { mail_id: 554, subject: 'Already known' },
              { mail_id: 555, subject: 'Verify your login: 913742' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'DELETE' && target.includes('/api/mails/555?')) {
        return new Response(JSON.stringify({ result: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    };

    try {
      const warmed = await tempmailPlusProvider.warmDomains();
      assert.ok(warmed >= 2);

      const health = await tempmailPlusProvider.checkHealth();
      assert.equal(health.ok, true);

      const created = await tempmailPlusProvider.createInbox({
        prefix: 'qa_hero',
        domain: 'fexpost.com',
      });
      assert.equal(created.address, 'qa_hero@fexpost.com');
      assert.equal(created.meta.domain, 'fexpost.com');

      const fetched = await tempmailPlusProvider.fetchMessages(created, new Set(['554']));
      assert.equal(fetched.expired, false);
      assert.equal(fetched.messages.length, 1);
      assert.equal(fetched.messages[0].externalId, '555');
      assert.ok(fetched.messages[0].text.includes('913742'));

      const deleted = await tempmailPlusProvider.deleteMessage(created, '555');
      assert.equal(deleted, true);
      assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('/api/mails/555')));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('Rolling Provider Telemetry, Domain Catalog & SLA Failover', () => {
  it('tracks EWMA latency, rolling success rate, domain list, and demotes poor-SLA providers', async () => {
    const mk = (id, domains) => ({
      id,
      label: id,
      description: id,
      trustTier: 'high',
      trustScore: 92,
      supportsCustomPrefix: true,
      supportsDelete: false,
      defaultTtlMinutes: 60,
      listDomains: () => domains,
      getDomainCount: () => domains.length,
      async checkHealth() {
        return { ok: true, latencyMs: 12, detail: 'Online' };
      },
      async createInbox({ prefix, domain } = {}) {
        const chosen = domain && domains.includes(domain) ? domain : domains[0];
        return {
          address: `${prefix || 'qa'}@${chosen}`,
          providerAccountId: `${id}_1`,
          credentials: {},
          meta: { domain: chosen, trustTier: 'high', trustScore: 92 },
        };
      },
      async fetchMessages() {
        return { expired: false, messages: [] };
      },
    });

    const registry = createProviderRegistry([
      mk('alpha_mail', ['alpha.example', 'shared.example']),
      mk('beta_mail', ['beta.example', 'shared.example']),
    ]);

    const domainCatalog = registry.listDomains();
    assert.equal(domainCatalog.length, 3);
    assert.ok(domainCatalog.some((d) => d.domain === 'alpha.example' && d.provider === 'alpha_mail'));

    // Give alpha_mail 3 failures then 1 success => 0.25 SLA (<0.7), clear cooldown via recordSuccess
    registry.markDegraded('alpha_mail', new ProviderError('alpha_mail', 'Down', { status: 503 }));
    registry.markDegraded('alpha_mail', new ProviderError('alpha_mail', 'Down', { status: 503 }));
    registry.markDegraded('alpha_mail', new ProviderError('alpha_mail', 'Down', { status: 503 }));
    registry.recordSuccess('alpha_mail', 'Recovered', 80);

    // Give beta_mail 4 fast successes => 1.0 SLA
    for (let i = 0; i < 4; i += 1) {
      registry.recordSuccess('beta_mail', 'Online', 20);
    }

    const metrics = registry.getMetrics();
    assert.equal(metrics.alpha_mail.successCount, 1);
    assert.equal(metrics.alpha_mail.failureCount, 3);
    assert.equal(metrics.alpha_mail.successRate, 0.25);
    assert.equal(metrics.alpha_mail.ewmaLatencyMs, 80);
    assert.equal(metrics.beta_mail.successRate, 1);
    assert.equal(metrics.beta_mail.ewmaLatencyMs, 20);

    await registry.checkProviderHealth('alpha_mail', true);
    await registry.checkProviderHealth('beta_mail', true);

    // Every call must put beta_mail first despite round-robin cursor because alpha_mail has poor SLA
    for (let i = 0; i < 4; i += 1) {
      const chosen = await registry.createInboxWithFailover({ provider: 'auto' });
      assert.equal(chosen.providerId, 'beta_mail');
    }

    // Explicit domain routes directly to alpha_mail when asked
    const explicit = await registry.createInboxWithFailover({
      provider: 'auto',
      prefix: 'specific',
      domain: 'alpha.example',
    });
    assert.equal(explicit.providerId, 'alpha_mail');
    assert.equal(explicit.result.address, 'specific@alpha.example');
  });

  it('tracks SMS provider registry rolling metrics across all 7 default providers', () => {
    assert.equal(DEFAULT_SMS_PROVIDERS.length, 7);
    const smsReg = createSmsProviderRegistry(DEFAULT_SMS_PROVIDERS);
    smsReg.recordSuccess('receivesmsco', '45 live numbers', 65);
    smsReg.recordSuccess('receivesmsco', '45 live numbers', 35);
    const list = smsReg.listProviders();
    const first = list.find((p) => p.id === 'receivesmsco');
    assert.ok(first);
    assert.equal(first.metrics.successCount, 2);
    assert.equal(first.metrics.successRate, 1);
    assert.ok(first.metrics.ewmaLatencyMs >= 35 && first.metrics.ewmaLatencyMs <= 65);
  });
});

describe('Upgraded Extractor & QA Persona Generator', () => {
  it('extracts WebOTP, multilingual ES/FR/DE/CJK codes, markdown/CJK brackets, recovery codes, TOTP URIs, brand, and trackers', () => {
    const webOtp = extractArtifacts({
      subject: 'App sign in',
      text: 'Your login code is below.\n\n@app.example.com #742910',
    });
    assert.equal(webOtp.primaryOtp, '742910');

    const esOtp = extractArtifacts({
      subject: 'Verificacion',
      text: 'Tu código de verificación es *492018*.',
    });
    assert.equal(esOtp.primaryOtp, '492018');

    const frOtp = extractArtifacts({
      subject: 'Code de sécurité',
      text: 'Votre code de vérification est **883104**.',
    });
    assert.equal(frOtp.primaryOtp, '883104');

    const deOtp = extractArtifacts({
      subject: 'Bestätigung',
      text: 'Ihr Bestätigungscode lautet `559201`.',
    });
    assert.equal(deOtp.primaryOtp, '559201');

    const cjkOtp = extractArtifacts({
      subject: '【GitHub】安全验证',
      text: '您的验证码为 「391847」，5分钟内有效。',
    });
    assert.equal(cjkOtp.primaryOtp, '391847');

    const richEmail = extractArtifacts({
      fromAddress: 'noreply@github.com',
      fromName: 'GitHub',
      subject: 'GitHub 2FA & Recovery Setup',
      text: [
        'Two-factor authentication backup recovery codes:',
        'A1B2-C3D4  E5F6-G7H8  J9K0-L1M2',
        'Scan or import: otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub',
        'Verification link: https://github.com/login/verify?token=abc123def456',
      ].join('\n'),
      html: '<p>Verify</p><img src="https://track.github.com/open.gif" width="1" height="1" /><img src="https://metrics.example.org/p.png" width="1" height="1" />',
    });

    assert.ok(richEmail.recoveryCodes.includes('A1B2-C3D4'));
    assert.ok(richEmail.recoveryCodes.includes('E5F6-G7H8'));
    assert.equal(
      richEmail.totpUris[0],
      'otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub'
    );
    assert.equal(richEmail.serviceName, 'GitHub');
    assert.equal(richEmail.trackerCount, 2);
    assert.equal(detectServiceName({ fromAddress: 'auth@discord.com' }), 'Discord');
    assert.equal(
      countTrackingPixels('<img width="600" height="200" src="hero.png"><img width="1" height="1" src="px.gif">'),
      1
    );
  });

  it('generates localized QA personas across supported countries and honors custom handles', () => {
    const us = generateQaPersona({ country: 'US', handle: 'Qa_Hero_99' });
    assert.equal(us.country, 'US');
    assert.equal(us.username, 'qa_hero_99');
    assert.ok(us.fullName.includes(' '));
    assert.ok(us.password.length >= 12);
    assert.match(us.birthDate, /^\d{4}-\d{2}-\d{2}$/);

    const de = generateQaPersona({ country: 'DE' });
    assert.equal(de.country, 'DE');
    assert.match(de.postalCode, /^\d{5}$/);

    const uk = generateQaPersona({ country: 'UK' });
    assert.equal(uk.country, 'UK');
    assert.ok(uk.postalCode.length >= 5);
  });
});

describe('Platform Upgrade REST Endpoints, Session Portability & Isolation', () => {
  let app;
  let mailCounter = 0;
  let apiFetchA;
  let apiFetchB;

  before(async () => {
    apiFetchA = createSessionFetch();
    apiFetchB = createSessionFetch();

    const mailProvider = {
      id: 'upgrade_mail',
      label: 'Upgrade Mail',
      description: 'Mock mail provider for platform upgrade tests',
      trustTier: 'high',
      trustScore: 94,
      supportsCustomPrefix: true,
      supportsDelete: true,
      defaultTtlMinutes: 60,
      listDomains: () => ['upgrade-clean.com', 'qa-alias.org'],
      getDomainCount: () => 2,
      async checkHealth() {
        return { ok: true, latencyMs: 5, detail: '2 clean domains' };
      },
      async createInbox({ prefix, domain } = {}) {
        mailCounter += 1;
        const chosenDomain =
          domain && ['upgrade-clean.com', 'qa-alias.org'].includes(domain) ? domain : 'upgrade-clean.com';
        const address = `${prefix || `qa${mailCounter}`}@${chosenDomain}`;
        return {
          address,
          providerAccountId: `up_${mailCounter}`,
          credentials: {},
          meta: { domain: chosenDomain, trustTier: 'high', trustScore: 94 },
        };
      },
      async fetchMessages(inbox, known = new Set()) {
        const msgId = `m_${inbox.address}_1`;
        if (known.has(msgId)) return { expired: false, messages: [] };
        return {
          expired: false,
          messages: [
            {
              externalId: msgId,
              fromAddress: 'security@stripe.com',
              fromName: 'Stripe Security',
              toAddress: inbox.address,
              subject: 'Your Stripe verification code is 640192',
              text: 'Use code 640192 or import otpauth://totp/Stripe:qa?secret=JBSWY3DPEHPK3PXP',
              html: '<p>Use code <b>640192</b></p><img width="1" height="1" src="https://track.stripe.com/px.gif" />',
              receivedAt: Date.now(),
              isWelcome: false,
            },
          ],
        };
      },
    };

    const smsCatalog = [
      {
        provider: 'upgrade_sms',
        phoneDigits: '15559001001',
        phoneNumber: '+15559001001',
        displayNumber: '+1 (555) 900-1001',
        country: 'US',
        sourceUrl: 'https://sms.test/15559001001',
        trustScore: 88,
      },
      {
        provider: 'upgrade_sms',
        phoneDigits: '15559001002',
        phoneNumber: '+15559001002',
        displayNumber: '+1 (555) 900-1002',
        country: 'US',
        sourceUrl: 'https://sms.test/15559001002',
        trustScore: 87,
      },
    ];

    const smsProvider = {
      id: 'upgrade_sms',
      label: 'Upgrade SMS',
      description: 'Mock SMS provider',
      isPublicShared: true,
      countries: ['US'],
      trustTier: 'high',
      trustScore: 88,
      async checkHealth() {
        return { ok: true, latencyMs: 6, detail: '2 US numbers' };
      },
      async fetchCatalog({ country } = {}) {
        return country ? smsCatalog.filter((n) => n.country === country) : smsCatalog;
      },
      async fetchMessages(entry) {
        return [
          {
            externalId: `sms_${entry.phoneDigits}_1`,
            sender: 'AUTHMSG',
            body: 'Acme SMS code: 774209',
            ageText: '1m ago',
            receivedAt: Date.now(),
          },
        ];
      },
    };

    const registry = createProviderRegistry([mailProvider]);
    const smsRegistry = createSmsProviderRegistry([smsProvider]);
    registry.recordSuccess('upgrade_mail', 'Ready', 11);
    smsRegistry.recordSuccess('upgrade_sms', '2 US numbers', 14);

    app = await startHub({
      port: 0,
      dbPath: ':memory:',
      registry,
      smsRegistry,
      defaultPollIntervalMs: 60_000,
    });
  });

  after(async () => {
    if (app) await app.close();
  });

  it('serves /api/domains, /api/metrics, /api/openapi.json, and /api/persona/generate', async () => {
    const domRes = await apiFetchA(`${app.url}/api/domains`);
    assert.equal(domRes.status, 200);
    const domData = await domRes.json();
    assert.equal(domData.count, 2);
    assert.ok(domData.domains.some((d) => d.domain === 'qa-alias.org'));

    const metRes = await apiFetchA(`${app.url}/api/metrics`);
    assert.equal(metRes.status, 200);
    const metData = await metRes.json();
    assert.equal(metData.ok, true);
    assert.ok(typeof metData.memoryMb === 'number');
    assert.equal(metData.mailProviders[0].metrics.ewmaLatencyMs, 11);
    assert.equal(metData.smsProviders[0].metrics.ewmaLatencyMs, 14);

    const specRes = await apiFetchA(`${app.url}/api/openapi.json`);
    assert.equal(specRes.status, 200);
    const spec = await specRes.json();
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.paths['/api/pairs/batch']);
    assert.ok(spec.paths['/api/messages/{id}/raw']);
    assert.ok(buildOpenApiSpec().paths['/api/domains']);

    const personaRes = await apiFetchA(`${app.url}/api/persona/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ country: 'DE', handle: 'dev_qa_bot' }),
    });
    assert.equal(personaRes.status, 200);
    const personaData = await personaRes.json();
    assert.equal(personaData.persona.country, 'DE');
    assert.equal(personaData.persona.username, 'dev_qa_bot');
  });

  it('batch-mints pairs, polls mail+sms, downloads .eml, exports JSON/CSV, marks all read, and enforces session portability + isolation', async () => {
    // 1. Batch mint 2 pairs in session A
    const batchRes = await apiFetchA(`${app.url}/api/pairs/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ count: 2, smsCountry: 'US', mailDomain: 'qa-alias.org', label: 'Batch QA' }),
    });
    assert.equal(batchRes.status, 201);
    const batch = await batchRes.json();
    assert.equal(batch.pairs.length, 2);
    assert.ok(batch.sessionToken);
    assert.ok(batch.pairs[0].persona?.fullName);
    assert.ok(batch.pairs[0].inbox.address.endsWith('@qa-alias.org'));
    assert.notEqual(batch.pairs[0].smsNumber.phoneDigits, batch.pairs[1].smsNumber.phoneDigits);

    const pairId = batch.pairs[0].pairId;

    // 2. Poll first pair (receives Stripe mail OTP + SMS OTP)
    const pollRes = await apiFetchA(`${app.url}/api/pairs/${pairId}/poll`, { method: 'POST' });
    assert.equal(pollRes.status, 200);

    const mailMsgsRes = await apiFetchA(`${app.url}/api/messages`);
    const mailMsgs = (await mailMsgsRes.json()).messages;
    assert.ok(mailMsgs.length >= 1);
    const emailMsgId = mailMsgs[0].id;
    assert.equal(mailMsgs[0].primaryOtp, '640192');
    assert.equal(mailMsgs[0].rawMeta?.serviceName, 'Stripe');
    assert.equal(mailMsgs[0].rawMeta?.trackerCount, 1);

    // 3. Download RFC 822 .eml for owned email
    const rawRes = await apiFetchA(`${app.url}/api/messages/${emailMsgId}/raw`);
    assert.equal(rawRes.status, 200);
    assert.match(rawRes.headers.get('content-type') || '', /message\/rfc822/i);
    assert.match(rawRes.headers.get('content-disposition') || '', /\.eml"/i);
    const eml = await rawRes.text();
    assert.ok(eml.includes('Subject: Your Stripe verification code is 640192'));
    assert.ok(eml.includes('From: "Stripe Security" <security@stripe.com>'));

    // 4. Session B must NOT access Session A's .eml or pairs
    const crossRaw = await apiFetchB(`${app.url}/api/messages/${emailMsgId}/raw`);
    assert.equal(crossRaw.status, 404);
    const crossPair = await apiFetchB(`${app.url}/api/pairs/${pairId}`);
    assert.equal(crossPair.status, 404);

    // 5. Export JSON & CSV in Session A
    const jsonExportRes = await apiFetchA(`${app.url}/api/export?format=json`);
    assert.equal(jsonExportRes.status, 200);
    const jsonExport = await jsonExportRes.json();
    assert.equal(jsonExport.pairs.length, 2);
    assert.ok(jsonExport.mailMessages.some((m) => m.primaryOtp === '640192'));

    const csvExportRes = await apiFetchA(`${app.url}/api/export?format=csv`);
    assert.equal(csvExportRes.status, 200);
    assert.match(csvExportRes.headers.get('content-type') || '', /text\/csv/i);
    const csv = await csvExportRes.text();
    assert.ok(csv.includes('640192'));
    assert.ok(csv.includes('mail'));

    // 6. Mark all read across mail + sms in Session A
    const markRes = await apiFetchA(`${app.url}/api/messages/mark-all-read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'all' }),
    });
    assert.equal(markRes.status, 200);
    const markData = await markRes.json();
    assert.equal(markData.ok, true);
    assert.ok(markData.mailUpdated >= 1);

    // 7. Reject tampered session token, then import Session A's valid token into Session B
    const badImport = await apiFetchB(`${app.url}/api/session/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionToken: 'ses_tampered.badsignature' }),
    });
    assert.equal(badImport.status, 400);

    const goodImport = await apiFetchB(`${app.url}/api/session/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionToken: batch.sessionToken }),
    });
    assert.equal(goodImport.status, 200);
    const importedData = await goodImport.json();
    assert.equal(importedData.imported, true);
    assert.equal(importedData.sessionId, batch.sessionId);

    // Session B can now read Session A's pair & .eml
    const importedPairRes = await apiFetchB(`${app.url}/api/pairs/${pairId}`);
    assert.equal(importedPairRes.status, 200);
    const importedRawRes = await apiFetchB(`${app.url}/api/messages/${emailMsgId}/raw`);
    assert.equal(importedRawRes.status, 200);
  });
});
