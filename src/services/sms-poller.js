import { generateId } from '../utils/random.js';
import { extractArtifacts } from './extractor.js';

export class SmsPoller {
  constructor({ db, smsRegistry, events, config, smsIdleTtlMs = null }) {
    this.db = db;
    this.smsRegistry = smsRegistry;
    this.events = events;
    this.config = config;
    this.smsIdleTtlMs = smsIdleTtlMs;

    this.activeWaiters = new Map();
    this.inFlightNumbers = new Set();
    this.inFlightProviders = new Set();
    this.lastProviderCallAt = new Map();
    this.errorStreakByProvider = new Map();
    this.timer = null;
    this.stopped = false;
  }

  addWaiter(numberId) {
    const count = this.activeWaiters.get(numberId) || 0;
    this.activeWaiters.set(numberId, count + 1);
  }

  removeWaiter(numberId) {
    const count = this.activeWaiters.get(numberId) || 0;
    if (count <= 1) {
      this.activeWaiters.delete(numberId);
    } else {
      this.activeWaiters.set(numberId, count - 1);
    }
  }

  getIdleTtlMs() {
    const ownVal = Number(this.smsIdleTtlMs);
    if (Number.isFinite(ownVal) && ownVal > 0) return ownVal;
    const cfgVal = Number(this.config?.smsIdleTtlMs);
    if (Number.isFinite(cfgVal) && cfgVal > 0) return cfgVal;
    const envVal = Number(process.env.SMS_IDLE_TTL_MS);
    if (Number.isFinite(envVal) && envVal > 0) return envVal;
    return 90 * 60_000;
  }

  getEffectiveIntervalMs(smsNum, countForProvider = 1, now = Date.now()) {
    if ((this.activeWaiters.get(smsNum.id) || 0) > 0) {
      return 3000;
    }
    const base = Math.max(3000, smsNum.pollIntervalMs || 8000);
    const scaled = Math.max(base, countForProvider * 2500);
    if (now - smsNum.createdAt > 20 * 60_000) {
      return Math.max(scaled, 20_000);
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
    const candidates = this.db.getActiveAutoPollSmsNumbers();
    const minSpacing = Math.max(1200, this.config.smsProviderMinSpacingMs ?? 1500);

    const providerCounts = new Map();
    for (const num of candidates) {
      providerCounts.set(num.provider, (providerCounts.get(num.provider) || 0) + 1);
    }

    const due = [];
    const pickedProviders = new Set();

    for (const num of candidates) {
      if (num.expiresAt && now >= num.expiresAt) {
        if ((this.activeWaiters.get(num.id) || 0) > 0) {
          this.db.updateSmsNumber(num.id, { expiresAt: now + this.getIdleTtlMs() });
        } else {
          const updated = this.db.updateSmsNumber(num.id, {
            autoPoll: false,
            status: 'paused',
          });
          if (updated) {
            this.events.publish(
              'sms.updated',
              { number: updated, reason: 'idle_timeout' },
              { sessionId: num.sessionId }
            );
          }
          continue;
        }
      }

      if (this.inFlightNumbers.has(num.id)) continue;
      if (this.inFlightProviders.has(num.provider) || pickedProviders.has(num.provider)) continue;
      if (this.smsRegistry.isInCooldown(num.provider)) continue;

      const intervalMs = this.getEffectiveIntervalMs(num, providerCounts.get(num.provider) || 1, now);
      const lastPolled = num.lastPolledAt || 0;
      if (now - lastPolled < intervalMs) continue;

      const lastProviderAt = this.lastProviderCallAt.get(num.provider) || 0;
      if (now - lastProviderAt < minSpacing) continue;

      pickedProviders.add(num.provider);
      due.push(num);
    }

    const batch = due.slice(0, 3);
    await Promise.all(batch.map((num) => this.pollNumber(num.id)));
  }

  async pollNumber(numberId, { force = false, initialSync = false, sessionId = null, suppressEvents = false } = {}) {
    if (this.stopped) {
      return { found: false, skipped: 'stopped', insertedCount: 0, newMessages: [] };
    }

    const smsNum = this.db.getSmsNumber(numberId);
    if (!smsNum || (sessionId && smsNum.sessionId !== sessionId)) {
      return { found: false, insertedCount: 0, newMessages: [] };
    }

    if (this.inFlightNumbers.has(numberId)) {
      return { found: true, skipped: 'in_flight', insertedCount: 0, newMessages: [], number: smsNum };
    }

    if (!force && this.smsRegistry.isInCooldown(smsNum.provider)) {
      return { found: true, skipped: 'cooldown', insertedCount: 0, newMessages: [], number: smsNum };
    }

    const provider = this.smsRegistry.get(smsNum.provider);
    if (!provider) {
      return {
        found: true,
        error: `Unknown SMS provider "${smsNum.provider}"`,
        insertedCount: 0,
        newMessages: [],
        number: smsNum,
      };
    }

    this.inFlightNumbers.add(numberId);
    this.inFlightProviders.add(smsNum.provider);
    this.lastProviderCallAt.set(smsNum.provider, Date.now());

    try {
      const knownExternalIds = this.db.getKnownSmsExternalIds(numberId);
      const pollStart = Date.now();
      const rawMessages = await provider.fetchMessages(smsNum);
      const pollLatencyMs = Date.now() - pollStart;

      if (this.stopped) {
        return { found: true, skipped: 'stopped', insertedCount: 0, newMessages: [] };
      }

      this.errorStreakByProvider.delete(smsNum.provider);
      this.smsRegistry.recordSuccess?.(smsNum.provider, 'Live SMS poll succeeded', pollLatencyMs);

      const newMessages = [];
      for (const raw of Array.isArray(rawMessages) ? rawMessages : []) {
        const extId = String(raw.externalId);
        if (knownExternalIds.has(extId)) continue;
        knownExternalIds.add(extId);

        const sender = String(raw.sender || 'Unknown');
        const body = String(raw.body || '');
        const namedSender = /[a-z]/i.test(sender) ? sender : '';
        const artifacts = extractArtifacts({
          subject: namedSender,
          text: body,
          html: '',
        });

        const insertedRes = this.db.insertSmsMessageIfNew({
          id: generateId('sms'),
          numberId,
          externalId: extId,
          sender,
          body,
          ageText: String(raw.ageText || ''),
          receivedAt: Number(raw.receivedAt) || Date.now(),
          isRead: Boolean(initialSync),
          isHistorical: Boolean(initialSync),
          primaryOtp: artifacts.primaryOtp,
          otpCodes: artifacts.otpCodes,
          primaryLink: artifacts.primaryLink,
          actionLinks: artifacts.actionLinks,
          createdAt: Date.now(),
        });

        if (insertedRes.inserted && insertedRes.message) {
          newMessages.push(insertedRes.message);
          if (!initialSync && !suppressEvents) {
            this.events.publish(
              'sms.received',
              {
                numberId,
                phoneNumber: smsNum.phoneNumber,
                number: this.db.getSmsNumber(numberId),
                message: insertedRes.message,
              },
              { sessionId: smsNum.sessionId }
            );
          }
        }
      }

      const updatedNumber = this.db.updateSmsNumber(numberId, {
        lastPolledAt: Date.now(),
        lastError: null,
      });

      if (!suppressEvents && (newMessages.length > 0 || force)) {
        this.events.publish(
          'sms.polled',
          {
            numberId,
            phoneNumber: smsNum.phoneNumber,
            insertedCount: newMessages.length,
            initialSync: Boolean(initialSync),
            polledAt: updatedNumber.lastPolledAt,
            number: updatedNumber,
          },
          { sessionId: smsNum.sessionId }
        );
      }

      return {
        found: true,
        insertedCount: newMessages.length,
        newMessages,
        number: updatedNumber,
      };
    } catch (err) {
      if (err?.rateLimited || err?.status === 429) {
        const streak = this.errorStreakByProvider.get(smsNum.provider) || 0;
        const backoff = Math.min(180_000, 20_000 * 2 ** streak);
        this.errorStreakByProvider.set(smsNum.provider, Math.min(4, streak + 1));
        this.smsRegistry.markRateLimited(smsNum.provider, Math.max(backoff, err.retryAfterMs || 0));
      } else if (
        err?.blocked ||
        err?.status === 403 ||
        (typeof err?.status === 'number' && err.status >= 500) ||
        err?.status === 0 ||
        !Number.isFinite(err?.status)
      ) {
        const streak = this.errorStreakByProvider.get(smsNum.provider) || 0;
        const backoff = Math.min(60_000, 15_000 * 2 ** Math.min(2, streak));
        this.errorStreakByProvider.set(smsNum.provider, Math.min(4, streak + 1));
        if (typeof this.smsRegistry.recordFailure === 'function') {
          this.smsRegistry.recordFailure(smsNum.provider, err, backoff);
        } else {
          this.smsRegistry.markRateLimited(smsNum.provider, backoff);
        }
      }
      const message = err?.message || 'SMS polling failed';
      if (!this.stopped) {
        const updatedNumber = this.db.updateSmsNumber(numberId, {
          lastPolledAt: Date.now(),
          lastError: message,
        });
        if (!suppressEvents) {
          this.events.publish(
            'sms.error',
            {
              numberId,
              phoneNumber: smsNum.phoneNumber,
              provider: smsNum.provider,
              error: message,
              number: updatedNumber,
            },
            { sessionId: smsNum.sessionId }
          );
        }
        return {
          found: true,
          error: message,
          insertedCount: 0,
          newMessages: [],
          number: updatedNumber,
        };
      }
      return { found: true, error: message, insertedCount: 0, newMessages: [] };
    } finally {
      this.inFlightNumbers.delete(numberId);
      this.inFlightProviders.delete(smsNum.provider);
    }
  }
}
