import { sanitizePersona } from '../utils/persona.js';
import { generateId } from '../utils/random.js';
import { extractArtifacts } from './extractor.js';

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function emptyStats() {
  return {
    totalInboxes: 0,
    activeInboxes: 0,
    totalMessages: 0,
    unreadMessages: 0,
    otpMessages: 0,
    totalSmsNumbers: 0,
    activeSmsNumbers: 0,
    totalSmsMessages: 0,
    unreadSmsMessages: 0,
    smsOtpMessages: 0,
    totalOtpMessages: 0,
  };
}

function matchesWaitFilters(msg, filters) {
  if (!filters.includeWelcome && msg.isWelcome) return false;
  if (filters.since !== null && msg.receivedAt < filters.since) return false;
  if (filters.from) {
    const haystack = `${msg.fromAddress} ${msg.fromName}`.toLowerCase();
    if (!haystack.includes(filters.from.toLowerCase())) return false;
  }
  if (filters.subject) {
    if (!String(msg.subject || '').toLowerCase().includes(filters.subject.toLowerCase())) {
      return false;
    }
  }
  if (filters.hasOtp && !msg.primaryOtp) return false;
  if (filters.hasLink && !msg.primaryLink) return false;
  return true;
}

function sanitizeCallerMeta(rawMeta) {
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    return {};
  }
  const safe = {};
  let totalBytes = 0;
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(rawMeta)) {
    if (count >= 16) break;
    const key = String(rawKey || '').trim();
    if (!key || key.length > 64 || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    let val;
    if (key === 'persona') {
      const cleanPersona = sanitizePersona(rawVal);
      if (!cleanPersona) continue;
      val = cleanPersona;
    } else if (typeof rawVal === 'string') {
      val = rawVal.slice(0, 256);
    } else if (typeof rawVal === 'number') {
      if (!Number.isFinite(rawVal)) continue;
      val = rawVal;
    } else if (typeof rawVal === 'boolean' || rawVal === null) {
      val = rawVal;
    } else {
      continue;
    }
    const valSize = typeof val === 'object' && val !== null ? JSON.stringify(val).length : String(val).length;
    const entryBytes = key.length + valSize + 8;
    if (totalBytes + entryBytes > 4096) break;
    totalBytes += entryBytes;
    safe[key] = val;
    count += 1;
  }
  return safe;
}

export class HubService {
  constructor({ config, db, registry, events, poller }) {
    this.config = config;
    this.db = db;
    this.registry = registry;
    this.events = events;
    this.poller = poller;
  }

  async createInbox(input = {}) {
    const sessionId = input.sessionId;
    if (!sessionId) {
      throw Object.assign(new Error('Session required'), { status: 400 });
    }

    const settings = this.db.getSettings(sessionId);
    const requestedProvider = String(input.provider || settings.defaultProvider || 'auto').trim();
    const prefix = typeof input.prefix === 'string' ? input.prefix.trim() : '';
    const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '';
    const tags = Array.isArray(input.tags)
      ? input.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10)
      : [];

    const ttlMinutes =
      input.ttlMinutes === null || input.ttlMinutes === 0
        ? null
        : clampInt(input.ttlMinutes, settings.defaultTtlMinutes, 1, 10080);

    const pollIntervalMs = clampInt(
      input.pollIntervalMs,
      settings.pollIntervalMs || this.config.defaultPollIntervalMs,
      2000,
      300000
    );

    const autoPoll = input.autoPoll !== false;
    const pairId = typeof input.pairId === 'string' && input.pairId.trim() ? input.pairId.trim() : null;
    const domain = typeof input.domain === 'string' && input.domain.trim() ? input.domain.trim() : null;
    const activeCounts = this.db.getActiveInboxCountsByProvider();

    const creation = await this.registry.createInboxWithFailover({
      provider: requestedProvider,
      prefix,
      domain,
      activeCounts,
      excludeProvider: input.excludeProvider || null,
      excludeDomain: input.excludeDomain || null,
    });

    const createdAt = Date.now();
    const expiresAt = ttlMinutes ? createdAt + ttlMinutes * 60_000 : null;
    const safeCallerMeta = sanitizeCallerMeta(input.meta);
    const mergedMeta = {
      ...safeCallerMeta,
      ...(creation.result.meta || {}),
    };

    const inbox = this.db.createInbox({
      id: generateId('inb'),
      address: creation.result.address,
      provider: creation.providerId,
      label,
      tags,
      status: 'active',
      pairId,
      sessionId,
      providerAccountId: creation.result.providerAccountId ?? null,
      credentials: creation.result.credentials || {},
      meta: mergedMeta,
      pollIntervalMs,
      autoPoll,
      createdAt,
      expiresAt,
      lastPolledAt: null,
      lastError: null,
    });

    const warnings = [];
    const failedAttempts = (creation.attempts || []).filter((a) => !a.ok);
    if (creation.fallbackUsed && failedAttempts.length > 0) {
      const failedSummary = failedAttempts
        .map((a) => `${a.providerId}${a.error ? ` (${a.error})` : ''}`)
        .join(', ');
      warnings.push(
        `Primary email provider fallback used (${failedSummary}); created inbox via ${creation.providerId}.`
      );
    } else if (creation.fallbackUsed) {
      warnings.push(`Fallback email provider ${creation.providerId} was used.`);
    }

    this.events.publish(
      'inbox.created',
      {
        inbox,
        fallbackUsed: creation.fallbackUsed,
        attempts: creation.attempts,
        warnings,
      },
      { sessionId: inbox.sessionId }
    );

    return {
      inbox,
      fallbackUsed: creation.fallbackUsed,
      attempts: creation.attempts,
      warnings,
    };
  }

  listInboxes({ status = null, sessionId = null } = {}) {
    if (!sessionId) {
      return {
        inboxes: [],
        stats: emptyStats(),
      };
    }
    return {
      inboxes: this.db.listInboxes({ status, sessionId }),
      stats: this.db.getStats({ sessionId }),
    };
  }

  getInboxDetail(id, sessionId = null) {
    if (!sessionId) return null;
    const inbox = this.db.getInbox(id, { sessionId });
    if (!inbox) return null;
    const messages = this.db.listMessages({ inboxId: id, sessionId, limit: 200 });
    return { inbox, messages };
  }

  updateInbox(id, patch = {}, sessionId = null) {
    if (!sessionId) return null;
    const existing = this.db.getInbox(id, { sessionId });
    if (!existing) return null;

    const nextPatch = {};
    if (patch.label !== undefined) nextPatch.label = String(patch.label).trim().slice(0, 80);
    if (Array.isArray(patch.tags)) {
      nextPatch.tags = patch.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10);
    }
    if (patch.autoPoll !== undefined) nextPatch.autoPoll = Boolean(patch.autoPoll);
    if (patch.pollIntervalMs !== undefined) {
      nextPatch.pollIntervalMs = clampInt(patch.pollIntervalMs, existing.pollIntervalMs, 2000, 300000);
    }
    if (patch.status === 'active' || patch.status === 'paused' || patch.status === 'expired') {
      nextPatch.status = patch.status;
    }
    if (patch.extendMinutes !== undefined) {
      const addMins = clampInt(patch.extendMinutes, 30, 1, 1440);
      const baseTime = Math.max(Date.now(), existing.expiresAt || Date.now());
      nextPatch.expiresAt = baseTime + addMins * 60_000;
      if (existing.status === 'expired') {
        nextPatch.status = 'active';
      }
    }

    const updated = this.db.updateInbox(id, nextPatch, { sessionId });
    if (updated) {
      this.events.publish('inbox.updated', { inbox: updated }, { sessionId: updated.sessionId });
    }
    return updated;
  }

  async deleteInbox(id, sessionId = null) {
    if (!sessionId) return false;
    const existing = this.db.getInbox(id, { includeCredentials: true, sessionId });
    if (!existing) return false;

    const provider = this.registry.get(existing.provider);
    if (provider?.deleteInbox) {
      await provider.deleteInbox(existing).catch(() => {});
    }

    const removed = this.db.deleteInbox(id, { sessionId });
    if (removed) {
      this.events.publish(
        'inbox.deleted',
        { inboxId: id, address: existing.address },
        { sessionId: existing.sessionId }
      );
    }
    return removed;
  }

  async pollInbox(id, sessionId = null) {
    if (!sessionId) {
      return { found: false, insertedCount: 0, newMessages: [] };
    }
    return this.poller.pollInbox(id, { force: true, sessionId });
  }

  async pollAllActive(sessionId = null) {
    if (!sessionId) {
      return {
        polledCount: 0,
        insertedCount: 0,
        results: [],
      };
    }
    const active = this.db.listInboxes({ status: 'active', sessionId });
    const results = [];
    let insertedCount = 0;

    for (const inbox of active) {
      const res = await this.poller.pollInbox(inbox.id, { force: true, sessionId });
      insertedCount += res.insertedCount || 0;
      results.push({
        inboxId: inbox.id,
        address: inbox.address,
        insertedCount: res.insertedCount || 0,
        expired: Boolean(res.expired),
        error: res.error || null,
      });
    }

    return {
      polledCount: active.length,
      insertedCount,
      results,
    };
  }

  listMessages(filters = {}) {
    if (!filters.sessionId) return [];
    return this.db.listMessages(filters);
  }

  getMessage(id, sessionId = null) {
    if (!sessionId) return null;
    return this.db.getMessage(id, { sessionId });
  }

  markMessageRead(id, isRead = true, sessionId = null) {
    if (!sessionId) return null;
    const updated = this.db.markMessageRead(id, isRead, { sessionId });
    if (updated) {
      this.events.publish('message.updated', { message: updated }, { sessionId });
    }
    return updated;
  }

  markAllRead({ sessionId = null, channel = 'all' } = {}) {
    if (!sessionId) {
      return { mailUpdated: 0, smsUpdated: 0, totalUpdated: 0 };
    }
    const result = this.db.markAllMessagesRead({ sessionId, channel });
    if (result.totalUpdated > 0) {
      this.events.publish(
        'messages.marked_read',
        { channel: String(channel || 'all').toLowerCase(), ...result },
        { sessionId }
      );
    }
    return result;
  }

  async deleteMessage(id, sessionId = null) {
    if (!sessionId) return false;
    const existing = this.db.getMessage(id, { sessionId });
    if (!existing) return false;

    const inbox = this.db.getInbox(existing.inboxId, { includeCredentials: true, sessionId });
    if (inbox) {
      const provider = this.registry.get(inbox.provider);
      if (provider?.deleteMessage) {
        await provider.deleteMessage(inbox, existing.externalId).catch(() => {});
      }
    }

    const deleted = this.db.deleteMessage(id, { sessionId });
    if (deleted) {
      this.events.publish(
        'message.deleted',
        {
          messageId: id,
          inboxId: existing.inboxId,
        },
        { sessionId: inbox?.sessionId || sessionId }
      );
    }
    return deleted;
  }

  async waitForMessage(inboxId, rawOptions = {}, abortSignal = null) {
    const sessionId = rawOptions.sessionId ?? null;
    if (!sessionId) return null;
    const inbox = this.db.getInbox(inboxId, { sessionId });
    if (!inbox) return null;

    const timeoutMs = clampInt(rawOptions.timeoutMs, 30_000, 1000, 120_000);
    const sinceNum =
      rawOptions.since !== undefined && rawOptions.since !== null && rawOptions.since !== ''
        ? Number(rawOptions.since)
        : null;

    const filters = {
      from: typeof rawOptions.from === 'string' ? rawOptions.from.trim() : '',
      subject: typeof rawOptions.subject === 'string' ? rawOptions.subject.trim() : '',
      hasOtp: Boolean(rawOptions.hasOtp),
      hasLink: Boolean(rawOptions.hasLink),
      since: Number.isFinite(sinceNum) ? sinceNum : null,
      includeWelcome: Boolean(rawOptions.includeWelcome),
    };

    const startedAt = Date.now();
    const existing = this.db.listMessages({ inboxId, sessionId, limit: 100 });
    for (const msg of existing) {
      if (matchesWaitFilters(msg, filters)) {
        return { matched: true, message: msg, elapsedMs: 0 };
      }
    }

    return new Promise((resolve) => {
      let settled = false;
      this.poller.addWaiter(inboxId);

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        this.events.off('message.received', onMessage);
        abortSignal?.removeEventListener('abort', onAbort);
        this.poller.removeWaiter(inboxId);
        resolve(result);
      };

      const onMessage = (payload) => {
        if (payload?.inboxId !== inboxId || !payload?.message) return;
        if (matchesWaitFilters(payload.message, filters)) {
          finish({
            matched: true,
            message: payload.message,
            elapsedMs: Date.now() - startedAt,
          });
        }
      };

      const onAbort = () => {
        finish({
          matched: false,
          aborted: true,
          message: null,
          elapsedMs: Date.now() - startedAt,
        });
      };

      const timeoutTimer = setTimeout(() => {
        finish({
          matched: false,
          timeoutMs,
          message: null,
          elapsedMs: Date.now() - startedAt,
        });
      }, timeoutMs);
      timeoutTimer.unref?.();

      this.events.on('message.received', onMessage);
      if (abortSignal) {
        if (abortSignal.aborted) {
          onAbort();
          return;
        }
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }

      // Immediately force a poll so messages already sitting upstream return fast
      this.poller.pollInbox(inboxId, { force: true, sessionId }).catch(() => {});
    });
  }

  extractPreview(payload = {}) {
    return extractArtifacts({
      subject: payload.subject || '',
      text: payload.text || '',
      html: payload.html || '',
    });
  }

  getSettings(sessionId = null) {
    return this.db.getSettings(sessionId);
  }

  updateSettings(patch = {}, sessionId = null) {
    if (!sessionId) {
      throw Object.assign(new Error('Session required'), { status: 400 });
    }
    const settings = this.db.updateSettings(patch, sessionId);
    this.events.publish('settings.updated', { settings }, { sessionId });
    return settings;
  }
}
