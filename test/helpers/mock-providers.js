import { ProviderError } from '../../src/providers/mail/helpers.js';
import { createProviderRegistry } from '../../src/providers/mail/index.js';
import { SmsProviderError } from '../../src/providers/sms/helpers.js';
import { createSmsProviderRegistry } from '../../src/providers/sms/index.js';

function makeMailError(providerId, cfg) {
  if (cfg instanceof Error) return cfg;
  const opts = typeof cfg === 'object' && cfg !== null ? cfg : { status: 503, message: String(cfg) };
  return new ProviderError(providerId, opts.message || `Simulated ${opts.status || 503} failure`, {
    status: opts.status ?? 503,
    retryAfterMs: opts.retryAfterMs ?? null,
    rateLimited: Boolean(opts.rateLimited || opts.status === 429),
    expired: Boolean(opts.expired),
  });
}

function makeSmsError(providerId, cfg) {
  if (cfg instanceof Error) return cfg;
  const opts = typeof cfg === 'object' && cfg !== null ? cfg : { status: 503, message: String(cfg) };
  return new SmsProviderError(providerId, opts.message || `Simulated SMS ${opts.status || 503} failure`, {
    status: opts.status ?? 503,
    retryAfterMs: opts.retryAfterMs ?? null,
    rateLimited: Boolean(opts.rateLimited || opts.status === 429),
    blocked: Boolean(opts.blocked || opts.status === 403),
  });
}

export function createMockMailHarness(options = {}) {
  const mailboxMessages = new Map();
  const expiredAddresses = new Set();
  const callsByProvider = new Map();
  const providerBehaviors = new Map();
  let seq = 0;

  const specs = options.providers || [
    {
      id: 'mock_mail_a',
      label: 'Mock Mail Alpha',
      description: 'Primary high-trust mock email provider',
      trustTier: 'high',
      trustScore: 95,
      supportsCustomPrefix: true,
      supportsDelete: true,
      defaultTtlMinutes: 60,
      domains: ['alpha.mock', 'alpha-alt.mock'],
    },
    {
      id: 'mock_mail_b',
      label: 'Mock Mail Beta',
      description: 'Secondary high-trust mock email provider',
      trustTier: 'high',
      trustScore: 90,
      supportsCustomPrefix: true,
      supportsDelete: true,
      defaultTtlMinutes: 60,
      domains: ['beta.mock', 'beta-alt.mock'],
    },
    {
      id: 'mock_mail_c',
      label: 'Mock Mail Gamma',
      description: 'Standard fallback mock email provider',
      trustTier: 'standard',
      trustScore: 75,
      supportsCustomPrefix: true,
      supportsDelete: false,
      defaultTtlMinutes: 30,
      domains: ['gamma.mock'],
    },
  ];

  const ensureStats = (id) => {
    if (!callsByProvider.has(id)) {
      callsByProvider.set(id, {
        checkHealth: 0,
        createInbox: 0,
        fetchMessages: 0,
        deleteInbox: 0,
        deleteMessage: 0,
      });
    }
    return callsByProvider.get(id);
  };

  const ensureBehavior = (id) => {
    if (!providerBehaviors.has(id)) {
      providerBehaviors.set(id, {
        createQueue: [],
        createStickyError: null,
        fetchStickyError: null,
        healthResult: null,
        createDelayMs: 0,
      });
    }
    return providerBehaviors.get(id);
  };

  const providers = specs.map((spec) => {
    ensureStats(spec.id);
    ensureBehavior(spec.id);
    let domainIdx = 0;

    return {
      id: spec.id,
      label: spec.label,
      description: spec.description,
      trustTier: spec.trustTier || 'standard',
      trustScore: spec.trustScore ?? 75,
      supportsCustomPrefix: spec.supportsCustomPrefix !== false,
      supportsDelete: Boolean(spec.supportsDelete),
      defaultTtlMinutes: spec.defaultTtlMinutes ?? 60,

      async warmDomains() {
        return spec.domains.length;
      },

      getDomainCount() {
        return spec.domains.length;
      },

      async checkHealth() {
        ensureStats(spec.id).checkHealth += 1;
        const b = ensureBehavior(spec.id);
        if (b.healthResult) {
          return typeof b.healthResult === 'function' ? b.healthResult() : b.healthResult;
        }
        if (b.createStickyError) {
          return { ok: false, latencyMs: 5, detail: b.createStickyError.message || 'Unhealthy' };
        }
        return { ok: true, latencyMs: 2, detail: `${spec.label} online` };
      },

      async createInbox({ prefix = '', excludeDomain = null } = {}) {
        ensureStats(spec.id).createInbox += 1;
        const b = ensureBehavior(spec.id);

        if (b.createDelayMs > 0) {
          await new Promise((r) => setTimeout(r, b.createDelayMs));
        }

        if (b.createQueue.length > 0) {
          const nextErr = b.createQueue.shift();
          if (nextErr) throw makeMailError(spec.id, nextErr);
        }
        if (b.createStickyError) {
          throw makeMailError(spec.id, b.createStickyError);
        }

        seq += 1;
        let candidates = spec.domains.filter((d) => !excludeDomain || d !== excludeDomain);
        if (candidates.length === 0) candidates = spec.domains;
        const domain = candidates[domainIdx % candidates.length];
        domainIdx += 1;

        const cleanPrefix = String(prefix || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]/g, '');
        const local = cleanPrefix || `user${seq}_${spec.id.slice(-1)}`;
        const address = `${local}@${domain}`;
        if (!mailboxMessages.has(address)) mailboxMessages.set(address, []);

        return {
          address,
          providerAccountId: `acc_${spec.id}_${seq}`,
          credentials: { address, token: `tok_${seq}` },
          meta: { domain, trustTier: spec.trustTier || 'standard' },
        };
      },

      async fetchMessages(inbox, knownExternalIds = new Set()) {
        ensureStats(spec.id).fetchMessages += 1;
        const b = ensureBehavior(spec.id);
        if (b.fetchStickyError) {
          throw makeMailError(spec.id, b.fetchStickyError);
        }
        if (expiredAddresses.has(inbox.address)) {
          return { expired: true, messages: [] };
        }
        const list = mailboxMessages.get(inbox.address) || [];
        return {
          expired: false,
          messages: list.filter((m) => !knownExternalIds.has(m.externalId)),
        };
      },

      async deleteInbox(inbox) {
        ensureStats(spec.id).deleteInbox += 1;
        mailboxMessages.delete(inbox.address);
        return true;
      },

      async deleteMessage(inbox, externalId) {
        ensureStats(spec.id).deleteMessage += 1;
        const list = mailboxMessages.get(inbox.address) || [];
        mailboxMessages.set(
          inbox.address,
          list.filter((m) => m.externalId !== externalId)
        );
        return true;
      },
    };
  });

  const registry = createProviderRegistry(providers);

  return {
    registry,

    pushMessage(address, msg = {}) {
      const list = mailboxMessages.get(address) || [];
      const idx = list.length + 1;
      const item = {
        externalId: msg.externalId || `mail_ext_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        fromAddress: msg.fromAddress || 'noreply@saas.mock',
        fromName: msg.fromName || 'Mock SaaS',
        toAddress: msg.toAddress || address,
        subject: msg.subject ?? `Verification message #${idx}`,
        text: msg.text ?? '',
        html: msg.html ?? '',
        receivedAt: msg.receivedAt ?? Date.now(),
        isWelcome: Boolean(msg.isWelcome),
        rawMeta: msg.rawMeta || {},
      };
      list.push(item);
      mailboxMessages.set(address, list);
      return item;
    },

    markAddressExpired(address) {
      expiredAddresses.add(address);
    },

    setFailNext(providerId, errorOrList) {
      const b = ensureBehavior(providerId);
      if (Array.isArray(errorOrList)) {
        b.createQueue.push(...errorOrList);
      } else {
        b.createQueue.push(errorOrList);
      }
    },

    setStickyFailure(providerId, errorOpts) {
      const b = ensureBehavior(providerId);
      b.createStickyError = errorOpts ? makeMailError(providerId, errorOpts) : null;
    },

    setFetchFailure(providerId, errorOpts) {
      const b = ensureBehavior(providerId);
      b.fetchStickyError = errorOpts ? makeMailError(providerId, errorOpts) : null;
    },

    setHealth(providerId, result) {
      ensureBehavior(providerId).healthResult = result;
    },

    setCreateDelay(providerId, delayMs) {
      ensureBehavior(providerId).createDelayMs = Math.max(0, Number(delayMs) || 0);
    },

    clearFailures() {
      for (const b of providerBehaviors.values()) {
        b.createQueue.length = 0;
        b.createStickyError = null;
        b.fetchStickyError = null;
        b.healthResult = null;
        b.createDelayMs = 0;
      }
    },

    getCalls(providerId) {
      if (providerId) return { ...(callsByProvider.get(providerId) || {}) };
      const out = {};
      for (const [k, v] of callsByProvider.entries()) out[k] = { ...v };
      return out;
    },
  };
}

export function createMockSmsHarness(options = {}) {
  const now = Date.now();
  const feedByDigits = new Map();
  const callsByProvider = new Map();
  const providerBehaviors = new Map();

  const defaultCatalogs = {
    mock_sms_a: [
      {
        provider: 'mock_sms_a',
        phoneDigits: '15550101001',
        phoneNumber: '+15550101001',
        displayNumber: '+1 (555) 010-1001',
        country: 'US',
        sourceUrl: 'https://mock-sms-a.test/15550101001',
      },
      {
        provider: 'mock_sms_a',
        phoneDigits: '15550101002',
        phoneNumber: '+15550101002',
        displayNumber: '+1 (555) 010-1002',
        country: 'US',
        sourceUrl: 'https://mock-sms-a.test/15550101002',
      },
      {
        provider: 'mock_sms_a',
        phoneDigits: '15550101003',
        phoneNumber: '+15550101003',
        displayNumber: '+1 (555) 010-1003',
        country: 'US',
        sourceUrl: 'https://mock-sms-a.test/15550101003',
      },
      {
        provider: 'mock_sms_a',
        phoneDigits: '447700900111',
        phoneNumber: '+447700900111',
        displayNumber: '+44 7700 900111',
        country: 'UK',
        sourceUrl: 'https://mock-sms-a.test/447700900111',
      },
      {
        provider: 'mock_sms_a',
        phoneDigits: '14165550101',
        phoneNumber: '+14165550101',
        displayNumber: '+1 (416) 555-0101',
        country: 'CA',
        sourceUrl: 'https://mock-sms-a.test/14165550101',
      },
    ],
    mock_sms_b: [
      {
        provider: 'mock_sms_b',
        phoneDigits: '15550202001',
        phoneNumber: '+15550202001',
        displayNumber: '+1 (555) 020-2001',
        country: 'US',
        sourceUrl: 'https://mock-sms-b.test/15550202001',
      },
      {
        provider: 'mock_sms_b',
        phoneDigits: '15550202002',
        phoneNumber: '+15550202002',
        displayNumber: '+1 (555) 020-2002',
        country: 'US',
        sourceUrl: 'https://mock-sms-b.test/15550202002',
      },
      {
        provider: 'mock_sms_b',
        phoneDigits: '447700900222',
        phoneNumber: '+447700900222',
        displayNumber: '+44 7700 900222',
        country: 'UK',
        sourceUrl: 'https://mock-sms-b.test/447700900222',
      },
    ],
    mock_sms_c: [
      {
        provider: 'mock_sms_c',
        phoneDigits: '15550303001',
        phoneNumber: '+15550303001',
        displayNumber: '+1 (555) 030-3001',
        country: 'US',
        sourceUrl: 'https://mock-sms-c.test/15550303001',
      },
    ],
  };

  if (!options.emptyBaselineFeeds) {
    for (const items of Object.values(defaultCatalogs)) {
      for (const item of items) {
        feedByDigits.set(item.phoneDigits, [
          {
            externalId: `hist_${item.phoneDigits}_1`,
            sender: 'LegacyService',
            body: `Historical verification code 102030 for ${item.phoneNumber}`,
            ageText: '3 hours ago',
            receivedAt: now - 3 * 3_600_000,
          },
        ]);
      }
    }
  }

  const specs = options.providers || [
    {
      id: 'mock_sms_a',
      label: 'Mock SMS Alpha',
      description: 'Primary mock public SMS provider',
      isPublicShared: true,
      countries: ['US', 'UK', 'CA'],
    },
    {
      id: 'mock_sms_b',
      label: 'Mock SMS Beta',
      description: 'Secondary mock public SMS provider',
      isPublicShared: true,
      countries: ['US', 'UK'],
    },
    {
      id: 'mock_sms_c',
      label: 'Mock SMS Gamma',
      description: 'Tertiary mock public SMS provider',
      isPublicShared: true,
      countries: ['US'],
    },
  ];

  const ensureStats = (id) => {
    if (!callsByProvider.has(id)) {
      callsByProvider.set(id, { checkHealth: 0, fetchCatalog: 0, fetchMessages: 0 });
    }
    return callsByProvider.get(id);
  };

  const ensureBehavior = (id) => {
    if (!providerBehaviors.has(id)) {
      providerBehaviors.set(id, {
        catalog: [...(defaultCatalogs[id] || [])],
        catalogSequence: [],
        catalogQueue: [],
        catalogStickyError: null,
        messagesStickyError: null,
        healthResult: null,
      });
    }
    return providerBehaviors.get(id);
  };

  const providers = specs.map((spec) => {
    ensureStats(spec.id);
    ensureBehavior(spec.id);

    return {
      id: spec.id,
      label: spec.label,
      description: spec.description,
      isPublicShared: spec.isPublicShared !== false,
      countries: Array.isArray(spec.countries) ? spec.countries : ['US'],

      async checkHealth() {
        ensureStats(spec.id).checkHealth += 1;
        const b = ensureBehavior(spec.id);
        if (b.healthResult) {
          return typeof b.healthResult === 'function' ? b.healthResult() : b.healthResult;
        }
        if (b.catalogStickyError) {
          return { ok: false, latencyMs: 5, detail: b.catalogStickyError.message || 'Unavailable' };
        }
        return { ok: true, latencyMs: 2, detail: `${b.catalog.length} numbers live` };
      },

      async fetchCatalog({ country = '' } = {}) {
        ensureStats(spec.id).fetchCatalog += 1;
        const b = ensureBehavior(spec.id);
        if (b.catalogQueue.length > 0) {
          const nextErr = b.catalogQueue.shift();
          if (nextErr) throw makeSmsError(spec.id, nextErr);
        }
        if (b.catalogStickyError) {
          throw makeSmsError(spec.id, b.catalogStickyError);
        }
        const sourceList = b.catalogSequence.length > 0 ? b.catalogSequence.shift() : b.catalog;
        const wanted = String(country || '').trim().toUpperCase();
        return wanted ? sourceList.filter((item) => item.country === wanted) : [...sourceList];
      },

      async fetchMessages(smsNum) {
        ensureStats(spec.id).fetchMessages += 1;
        const b = ensureBehavior(spec.id);
        if (b.messagesStickyError) {
          throw makeSmsError(spec.id, b.messagesStickyError);
        }
        return [...(feedByDigits.get(smsNum.phoneDigits) || [])];
      },
    };
  });

  const smsRegistry = createSmsProviderRegistry(providers);

  return {
    smsRegistry,

    pushSms(phoneDigits, msg = {}) {
      const clean = String(phoneDigits).replace(/\D+/g, '');
      const list = feedByDigits.get(clean) || [];
      const item = {
        externalId: msg.externalId || `sms_ext_${Date.now()}_${list.length + 1}_${Math.random().toString(36).slice(2, 6)}`,
        sender: msg.sender || 'VerifyApp',
        body: msg.body ?? 'Your verification code is 123456',
        ageText: msg.ageText || 'just now',
        receivedAt: msg.receivedAt ?? Date.now(),
      };
      list.unshift(item);
      feedByDigits.set(clean, list);
      return item;
    },

    clearFeed(phoneDigits) {
      feedByDigits.set(String(phoneDigits).replace(/\D+/g, ''), []);
    },

    setCatalog(providerId, items) {
      ensureBehavior(providerId).catalog = [...items];
    },

    setCatalogSequence(providerId, sequenceOfLists) {
      ensureBehavior(providerId).catalogSequence = sequenceOfLists.map((list) => [...list]);
    },

    setFailNext(providerId, errorOrList) {
      const b = ensureBehavior(providerId);
      if (Array.isArray(errorOrList)) {
        b.catalogQueue.push(...errorOrList);
      } else {
        b.catalogQueue.push(errorOrList);
      }
    },

    setStickyFailure(providerId, errorOpts) {
      const b = ensureBehavior(providerId);
      b.catalogStickyError = errorOpts ? makeSmsError(providerId, errorOpts) : null;
    },

    setMessagesFailure(providerId, errorOpts) {
      const b = ensureBehavior(providerId);
      b.messagesStickyError = errorOpts ? makeSmsError(providerId, errorOpts) : null;
    },

    setHealth(providerId, result) {
      ensureBehavior(providerId).healthResult = result;
    },

    clearFailures() {
      for (const b of providerBehaviors.values()) {
        b.catalogQueue.length = 0;
        b.catalogStickyError = null;
        b.messagesStickyError = null;
        b.healthResult = null;
      }
    },

    getCalls(providerId) {
      if (providerId) return { ...(callsByProvider.get(providerId) || {}) };
      const out = {};
      for (const [k, v] of callsByProvider.entries()) out[k] = { ...v };
      return out;
    },
  };
}
