import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createProviderRegistry } from '../../src/providers/mail/index.js';
import { normalizeInboxesMessage, rankInboxesDomains } from '../../src/providers/mail/inboxes.js';
import { normalizeTempMailIoMessage } from '../../src/providers/mail/tempmail-io.js';
import { generateHumanPrefix } from '../../src/utils/random.js';

describe('Expanded High-Trust Email Providers & Pool Selection', () => {
  it('generates realistic human-style local parts with and without dots', () => {
    const withDot = generateHumanPrefix({ allowDot: true });
    assert.match(withDot, /^[a-z]+(?:\.)?[a-z]+\d{2,3}$/);

    const noDot = generateHumanPrefix({ allowDot: false });
    assert.match(noDot, /^[a-z]+[a-z]+\d{2,3}$/);
    assert.equal(noDot.includes('.'), false);
  });

  it('normalizes Temp-Mail.io v3 message objects cleanly', () => {
    const msg = normalizeTempMailIoMessage(
      {
        id: 'tmio_1',
        from: '"Acme Verify" <noreply@acme.com>',
        to: ['alex.carter84@bwmyga.com'],
        subject: 'Your code is 884210',
        body_text: 'Enter 884210 to verify.',
        body_html: '<p>Enter <b>884210</b></p>',
        created_at: '2025-01-15T12:00:00.000Z',
        attachments: [],
      },
      'fallback@bwmyga.com'
    );
    assert.equal(msg.externalId, 'tmio_1');
    assert.equal(msg.fromName, 'Acme Verify');
    assert.equal(msg.fromAddress, 'noreply@acme.com');
    assert.equal(msg.subject, 'Your code is 884210');
    assert.equal(msg.receivedAt, Date.parse('2025-01-15T12:00:00.000Z'));
  });

  it('ranks non-obvious Inboxes.com domains before temp-sounding domains and normalizes messages', () => {
    const ranked = rankInboxesDomains([
      { qdn: 'getnada.com' },
      { qdn: 'robot-mail.com' },
      { qdn: 'dropjar.com' },
      { qdn: 'replyloop.com' },
      { qdn: 'temptami.com' },
      { qdn: 'vomoto.com' },
    ]);
    assert.deepEqual(ranked.slice(0, 3), ['dropjar.com', 'replyloop.com', 'vomoto.com']);

    const msg = normalizeInboxesMessage(
      {
        uid: 'inb_msg_99',
        f: 'Auth <auth@service.io>',
        s: 'Confirm sign in',
        rr: '2025-01-15T12:05:00Z',
        html: '<a href="https://service.io/verify?t=1">Verify</a>',
      },
      'alex.carter84@dropjar.com'
    );
    assert.equal(msg.externalId, 'inb_msg_99');
    assert.equal(msg.fromAddress, 'auth@service.io');
    assert.equal(msg.toAddress, 'alex.carter84@dropjar.com');
    assert.ok(msg.text.includes('Verify'));
  });

  it('prefers high-trust providers and spreads auto creations across least-loaded providers', async () => {
    const mkProv = (id, trustTier, domain) => ({
      id,
      label: id,
      description: id,
      trustTier,
      trustScore: trustTier === 'high' ? 90 : 70,
      supportsCustomPrefix: true,
      supportsDelete: false,
      defaultTtlMinutes: 60,
      async checkHealth() {
        return { ok: true, latencyMs: 5, detail: 'ok' };
      },
      async createInbox({ prefix } = {}) {
        return {
          address: `${prefix || 'alex.carter12'}@${domain}`,
          providerAccountId: null,
          credentials: {},
          meta: { domain, trustTier },
        };
      },
      async fetchMessages() {
        return { expired: false, messages: [] };
      },
    });

    const registry = createProviderRegistry([
      mkProv('std_a', 'standard', 'std.test'),
      mkProv('high_a', 'high', 'higha.com'),
      mkProv('high_b', 'high', 'highb.com'),
    ]);

    await registry.checkAllHealth(true);

    // First creation picks a high-trust provider (never standard while high-trust is healthy)
    const r1 = await registry.createInboxWithFailover({ provider: 'auto', activeCounts: { high_a: 1, high_b: 0 } });
    assert.equal(r1.providerId, 'high_b');

    // Excluding high_b rotates cleanly to high_a
    const r2 = await registry.createInboxWithFailover({
      provider: 'auto',
      activeCounts: { high_a: 1, high_b: 1 },
      excludeProvider: 'high_b',
    });
    assert.equal(r2.providerId, 'high_a');
  });
});
