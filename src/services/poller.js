import { htmlToPlainText, sanitizeEmailHtml } from '../utils/mime.js';
import { generateId } from '../utils/random.js';
import { extractArtifacts } from './extractor.js';

const PROVIDER_SPACING_MS = {
  mailtm: 2500,
  tempmail_io: 1200,
  tempmail_plus: 1200,
  inboxes: 1000,
  guerrillamail: 1500,
  maildrop: 1500,
  tempmail_lol: 1800,
};

export class InboxPoller {
  constructor({ db, registry, events, config }) {
    this.db = db;
    this.registry = registry;
    this.events = events;
    this.config = config;

    this.activeWaiters = new Map();
    this.inFlightInboxes = new Set();
    this.inFlightProviders = new Set();
    this.lastProviderCallAt = new Map();
    this.errorStreakByProvider = new Map();
    this.timer = null;
    this.stopped = false;
  }

  addWaiter(inboxId) {
    const count = this.activeWaiters.get(inboxId) || 0;
    this.activeWaiters.set(inboxId, count + 1);
  }

  removeWaiter(inboxId) {
    const count = this.activeWaiters.get(inboxId) || 0;
    if (count <= 1) {
      this.activeWaiters.delete(inboxId);
    } else {
      this.activeWaiters.set(inboxId, count - 1);
    }
  }

  getEffectiveIntervalMs(inbox, countForProvider = 1, now = Date.now()) {
    if ((this.activeWaiters.get(inbox.id) || 0) > 0) {
      return 2000;
    }
    const base = Math.max(2000, inbox.pollIntervalMs || this.config.defaultPollIntervalMs);
    const scaled = Math.max(base, countForProvider * 2200);
    if (now - inbox.createdAt > 20 * 60_000) {
      return Math.max(scaled, 15_000);
    }
    return scaled;
  }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      this.tick().catch(() => {});
    }, 1000);
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick() {
    if (this.stopped) return;
    const now = Date.now();
    const candidates = this.db.getActiveAutoPollInboxes();

    const providerCounts = new Map();
    for (const inbox of candidates) {
      providerCounts.set(inbox.provider, (providerCounts.get(inbox.provider) || 0) + 1);
    }

    const due = [];
    const pickedProviders = new Set();

    for (const inbox of candidates) {
      if (inbox.expiresAt && now >= inbox.expiresAt) {
        this.db.updateInbox(inbox.id, { status: 'expired', autoPoll: false });
        this.events.publish(
          'inbox.expired',
          { inboxId: inbox.id, address: inbox.address },
          { sessionId: inbox.sessionId }
        );
        continue;
      }

      if (this.inFlightInboxes.has(inbox.id)) continue;
      if (this.inFlightProviders.has(inbox.provider) || pickedProviders.has(inbox.provider)) continue;
      if (this.registry.isInCooldown(inbox.provider)) continue;

      const countForProvider = providerCounts.get(inbox.provider) || 1;
      const intervalMs = this.getEffectiveIntervalMs(inbox, countForProvider, now);
      const lastPolled = inbox.lastPolledAt || 0;
      if (now - lastPolled < intervalMs) continue;

      const minSpacing = PROVIDER_SPACING_MS[inbox.provider] ?? (this.config.providerMinSpacingMs ?? 1200);
      const lastProviderAt = this.lastProviderCallAt.get(inbox.provider) || 0;
      if (now - lastProviderAt < minSpacing) continue;

      pickedProviders.add(inbox.provider);
      due.push(inbox);
    }

    const batch = due.slice(0, 4);
    await Promise.all(batch.map((inbox) => this.pollInbox(inbox.id)));
  }

  async pollInbox(inboxId, { force = false, sessionId = null } = {}) {
    if (this.stopped) {
      return { found: false, skipped: 'stopped', insertedCount: 0, newMessages: [] };
    }

    const inbox = this.db.getInbox(inboxId, { includeCredentials: true });
    if (!inbox || (sessionId && inbox.sessionId !== sessionId)) {
      return { found: false, insertedCount: 0, newMessages: [] };
    }

    const now = Date.now();
    if (inbox.status === 'active' && inbox.expiresAt && now >= inbox.expiresAt) {
      const updated = this.db.updateInbox(inbox.id, { status: 'expired', autoPoll: false });
      this.events.publish(
        'inbox.expired',
        { inboxId: inbox.id, address: inbox.address },
        { sessionId: inbox.sessionId }
      );
      return { found: true, expired: true, insertedCount: 0, newMessages: [], inbox: updated };
    }

    if (inbox.status === 'expired' && !force) {
      return { found: true, expired: true, insertedCount: 0, newMessages: [], inbox };
    }

    if (this.inFlightInboxes.has(inboxId)) {
      return { found: true, skipped: 'in_flight', insertedCount: 0, newMessages: [], inbox };
    }

    if (!force && this.registry.isInCooldown(inbox.provider)) {
      return { found: true, skipped: 'cooldown', insertedCount: 0, newMessages: [], inbox };
    }

    const provider = this.registry.get(inbox.provider);
    if (!provider) {
      return { found: true, error: `Unknown provider "${inbox.provider}"`, insertedCount: 0, newMessages: [], inbox };
    }

    this.inFlightInboxes.add(inboxId);
    this.inFlightProviders.add(inbox.provider);
    this.lastProviderCallAt.set(inbox.provider, Date.now());

    try {
      const knownExternalIds = this.db.getKnownExternalIds(inboxId);
      const pollStart = Date.now();
      const result = await provider.fetchMessages(inbox, knownExternalIds);
      const pollLatencyMs = Date.now() - pollStart;

      if (this.stopped) {
        return { found: true, skipped: 'stopped', insertedCount: 0, newMessages: [] };
      }

      this.errorStreakByProvider.delete(inbox.provider);
      this.registry.recordSuccess?.(inbox.provider, 'Live poll succeeded', pollLatencyMs);

      if (result?.updatedCredentials) {
        this.db.updateInbox(inboxId, { credentials: result.updatedCredentials });
      }

      if (result?.expired) {
        const updated = this.db.updateInbox(inboxId, {
          status: 'expired',
          autoPoll: false,
          lastPolledAt: Date.now(),
          lastError: null,
        });
        this.events.publish(
          'inbox.expired',
          { inboxId, address: inbox.address },
          { sessionId: inbox.sessionId }
        );
        return { found: true, expired: true, insertedCount: 0, newMessages: [], inbox: updated };
      }

      const rawMessages = Array.isArray(result?.messages) ? result.messages : [];
      const newMessages = [];

      for (const rawMsg of rawMessages) {
        const rawHtml = String(rawMsg.html || '');
        const htmlBody = rawHtml ? sanitizeEmailHtml(rawHtml) : '';
        const textBody = rawMsg.text
          ? String(rawMsg.text)
          : htmlBody
            ? htmlToPlainText(htmlBody)
            : '';
        const snippet = textBody.replace(/\s+/g, ' ').trim().slice(0, 180);
        const artifacts = extractArtifacts({
          subject: rawMsg.subject || '',
          text: textBody,
          html: rawHtml,
          fromAddress: rawMsg.fromAddress || '',
          fromName: rawMsg.fromName || '',
        });

        const mergedRawMeta = {
          ...(rawMsg.rawMeta || {}),
          ...(artifacts.serviceName ? { serviceName: artifacts.serviceName } : {}),
          ...(artifacts.trackerCount > 0 ? { trackerCount: artifacts.trackerCount } : {}),
          ...(artifacts.recoveryCodes?.length ? { recoveryCodes: artifacts.recoveryCodes } : {}),
          ...(artifacts.totpUris?.length ? { totpUris: artifacts.totpUris } : {}),
        };

        const insertedRes = this.db.insertMessageIfNew({
          id: generateId('msg'),
          inboxId,
          externalId: String(rawMsg.externalId),
          fromAddress: String(rawMsg.fromAddress || ''),
          fromName: String(rawMsg.fromName || ''),
          toAddress: String(rawMsg.toAddress || inbox.address),
          subject: String(rawMsg.subject || '(No subject)'),
          textBody,
          htmlBody,
          snippet,
          receivedAt: Number(rawMsg.receivedAt) || Date.now(),
          isRead: false,
          isWelcome: Boolean(rawMsg.isWelcome),
          primaryOtp: artifacts.primaryOtp,
          otpCodes: artifacts.otpCodes,
          primaryLink: artifacts.primaryLink,
          actionLinks: artifacts.actionLinks,
          allLinks: artifacts.allLinks,
          rawMeta: mergedRawMeta,
          createdAt: Date.now(),
        });

        if (insertedRes.inserted && insertedRes.message) {
          newMessages.push(insertedRes.message);
          this.events.publish(
            'message.received',
            {
              inboxId,
              address: inbox.address,
              inbox: this.db.getInbox(inboxId),
              message: insertedRes.message,
            },
            { sessionId: inbox.sessionId }
          );
        }
      }

      const updatedInbox = this.db.updateInbox(inboxId, {
        lastPolledAt: Date.now(),
        lastError: null,
      });

      if (newMessages.length > 0 || force) {
        this.events.publish(
          'inbox.polled',
          {
            inboxId,
            address: inbox.address,
            insertedCount: newMessages.length,
            polledAt: updatedInbox.lastPolledAt,
            inbox: updatedInbox,
          },
          { sessionId: inbox.sessionId }
        );
      }

      return {
        found: true,
        expired: false,
        insertedCount: newMessages.length,
        newMessages,
        inbox: updatedInbox,
      };
    } catch (err) {
      if (err?.rateLimited || err?.status === 429) {
        const streak = this.errorStreakByProvider.get(inbox.provider) || 0;
        const backoff = Math.min(120_000, 15_000 * 2 ** streak);
        this.errorStreakByProvider.set(inbox.provider, Math.min(4, streak + 1));
        this.registry.markRateLimited(inbox.provider, Math.max(backoff, err.retryAfterMs || 0));
      } else if (
        err?.blocked ||
        err?.status === 403 ||
        (typeof err?.status === 'number' && err.status >= 500) ||
        err?.status === 0 ||
        !Number.isFinite(err?.status)
      ) {
        const streak = this.errorStreakByProvider.get(inbox.provider) || 0;
        const backoff = Math.min(60_000, 15_000 * 2 ** Math.min(2, streak));
        this.errorStreakByProvider.set(inbox.provider, Math.min(4, streak + 1));
        if (typeof this.registry.markDegraded === 'function') {
          this.registry.markDegraded(inbox.provider, err, backoff);
        } else {
          this.registry.markRateLimited(inbox.provider, backoff);
        }
      }
      const message = err?.message || 'Polling failed';
      if (!this.stopped) {
        const updatedInbox = this.db.updateInbox(inboxId, {
          lastPolledAt: Date.now(),
          lastError: message,
        });
        this.events.publish(
          'inbox.error',
          {
            inboxId,
            address: inbox.address,
            provider: inbox.provider,
            error: message,
            inbox: updatedInbox,
          },
          { sessionId: inbox.sessionId }
        );
        return {
          found: true,
          expired: false,
          error: message,
          insertedCount: 0,
          newMessages: [],
          inbox: updatedInbox,
        };
      }
      return { found: true, error: message, insertedCount: 0, newMessages: [] };
    } finally {
      this.inFlightInboxes.delete(inboxId);
      this.inFlightProviders.delete(inbox.provider);
    }
  }
}
