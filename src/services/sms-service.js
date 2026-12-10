import { normalizePhoneDigits } from '../providers/sms/helpers.js';
import { generateQaPersona, sanitizePersona } from '../utils/persona.js';
import { generateId } from '../utils/random.js';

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

function matchesSmsWaitFilters(msg, filters) {
  if (!filters.includeHistorical && msg.isHistorical) return false;
  if (filters.since !== null && msg.receivedAt < filters.since) return false;
  if (filters.sender) {
    if (!String(msg.sender || '').toLowerCase().includes(filters.sender.toLowerCase())) {
      return false;
    }
  }
  if (filters.contains) {
    const hay = `${msg.sender} ${msg.body}`.toLowerCase();
    if (!hay.includes(filters.contains.toLowerCase())) return false;
  }
  if (filters.hasOtp && !msg.primaryOtp) return false;
  if (filters.hasLink && !msg.primaryLink) return false;
  return true;
}

export class SmsService {
  constructor({ config, db, smsRegistry, events, smsPoller, hub, smsIdleTtlMs = null }) {
    this.config = config;
    this.db = db;
    this.smsRegistry = smsRegistry;
    this.events = events;
    this.smsPoller = smsPoller;
    this.hub = hub;
    this.smsIdleTtlMs = smsIdleTtlMs;
  }

  getIdleTtlMs(overrideMs = null) {
    const ov = Number(overrideMs);
    if (Number.isFinite(ov) && ov > 0) return ov;
    const own = Number(this.smsIdleTtlMs);
    if (Number.isFinite(own) && own > 0) return own;
    const cfg = Number(this.config?.smsIdleTtlMs);
    if (Number.isFinite(cfg) && cfg > 0) return cfg;
    const env = Number(process.env.SMS_IDLE_TTL_MS);
    if (Number.isFinite(env) && env > 0) return env;
    return 90 * 60_000;
  }

  async listCatalog({ provider = 'auto', country = '', force = false } = {}) {
    return this.smsRegistry.listCatalog({ provider, country, force });
  }

  listNumbers({ status = null, sessionId = null } = {}) {
    if (!sessionId) {
      return {
        numbers: [],
        stats: emptyStats(),
      };
    }
    return {
      numbers: this.db.listSmsNumbers({ status, sessionId }),
      stats: this.db.getStats({ sessionId }),
    };
  }

  getNumberDetail(id, sessionId = null) {
    if (!sessionId) return null;
    const number = this.db.getSmsNumber(id, { sessionId });
    if (!number) return null;
    const messages = this.db.listSmsMessages({ numberId: id, sessionId, limit: 200 });
    return { number, messages };
  }

  async _claimSingleAttempt({
    sessionId,
    provider,
    country,
    phoneDigits,
    label,
    pairId,
    pollIntervalMs,
    autoPoll,
    excludeDigits,
    excludeProvider,
    excludeProviders = null,
    skipProviders = null,
    suppressSyncEvents = false,
    skipIfAlreadyClaimed = false,
    idleTtlMs = null,
  }) {
    const pick = await this.smsRegistry.pickNumberWithFailover({
      provider,
      country,
      phoneDigits,
      excludeDigits,
      excludeProvider,
      excludeProviders,
      skipProviders,
    });
    const expiresAt = Date.now() + this.getIdleTtlMs(idleTtlMs);

    const existingSame = this.db.getSmsNumberByProviderDigits(
      pick.providerId,
      pick.chosen.phoneDigits,
      { sessionId }
    );
    if (existingSame) {
      if (skipIfAlreadyClaimed) {
        return {
          number: existingSame,
          alreadyClaimed: true,
          initialMessageCount: 0,
          syncError: null,
          fallbackUsed: pick.fallbackUsed,
          attempts: pick.attempts,
        };
      }
      const previousState = {
        pairId: existingSame.pairId ?? null,
        label: existingSame.label ?? '',
        status: existingSame.status,
        autoPoll: existingSame.autoPoll,
        expiresAt: existingSame.expiresAt ?? null,
      };
      const updated = this.db.updateSmsNumber(
        existingSame.id,
        {
          status: 'active',
          autoPoll,
          expiresAt,
          ...(label ? { label } : {}),
          ...(pairId ? { pairId } : {}),
        },
        { sessionId }
      );
      const pollRes = await this.smsPoller.pollNumber(updated.id, {
        force: true,
        initialSync: false,
        sessionId,
      });
      const res = {
        number: pollRes.number || updated,
        alreadyClaimed: true,
        initialMessageCount: pollRes.insertedCount || 0,
        syncError: pollRes.error || null,
        fallbackUsed: pick.fallbackUsed,
        attempts: pick.attempts,
      };
      Object.defineProperty(res, '_previousState', { value: previousState, enumerable: false });
      return res;
    }

    const now = Date.now();
    const created = this.db.createSmsNumber({
      id: generateId('num'),
      phoneNumber: pick.chosen.phoneNumber,
      phoneDigits: pick.chosen.phoneDigits,
      displayNumber: pick.chosen.displayNumber,
      country: pick.chosen.country,
      provider: pick.providerId,
      sourceUrl: pick.chosen.sourceUrl,
      label,
      pairId,
      sessionId,
      status: 'active',
      autoPoll,
      pollIntervalMs,
      isPublicShared: true,
      createdAt: now,
      expiresAt: now + this.getIdleTtlMs(idleTtlMs),
    });

    const syncRes = await this.smsPoller.pollNumber(created.id, {
      force: true,
      initialSync: true,
      sessionId,
      suppressEvents: Boolean(suppressSyncEvents),
    });
    return {
      number: syncRes.number || this.db.getSmsNumber(created.id, { sessionId }),
      alreadyClaimed: false,
      initialMessageCount: syncRes.insertedCount || 0,
      syncError: syncRes.error || null,
      fallbackUsed: pick.fallbackUsed,
      attempts: pick.attempts,
    };
  }

  async claimNumber(input = {}) {
    const sessionId = input.sessionId;
    if (!sessionId) {
      throw Object.assign(new Error('Session required'), { status: 400 });
    }

    const provider = String(input.provider || 'auto').trim();
    const country = typeof input.country === 'string' ? input.country.trim().toUpperCase() : '';
    const phoneDigits = normalizePhoneDigits(input.phoneDigits || input.phoneNumber || '');
    const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '';
    const pairId = typeof input.pairId === 'string' && input.pairId.trim() ? input.pairId.trim() : null;
    const pollIntervalMs = clampInt(input.pollIntervalMs, 8000, 3000, 300000);
    const autoPoll = input.autoPoll !== false;
    const idleTtlMs = this.getIdleTtlMs(input.idleTtlMs);

    const existingList = this.db.listSmsNumbers({ sessionId });
    const excludeDigits = new Set(existingList.map((n) => n.phoneDigits));
    if (Array.isArray(input.extraExcludeDigits)) {
      for (const d of input.extraExcludeDigits) excludeDigits.add(d);
    }

    if (phoneDigits) {
      const existingMatch = existingList.find(
        (n) => n.phoneDigits === phoneDigits && (provider === 'auto' || n.provider === provider)
      );
      if (existingMatch) {
        const previousState = {
          pairId: existingMatch.pairId ?? null,
          label: existingMatch.label ?? '',
          status: existingMatch.status,
          autoPoll: existingMatch.autoPoll,
          expiresAt: existingMatch.expiresAt ?? null,
        };
        const updated = this.db.updateSmsNumber(
          existingMatch.id,
          {
            status: 'active',
            autoPoll,
            expiresAt: Date.now() + idleTtlMs,
            ...(label ? { label } : {}),
            ...(pairId ? { pairId } : {}),
          },
          { sessionId }
        );
        const pollRes = await this.smsPoller.pollNumber(updated.id, {
          force: true,
          initialSync: false,
          sessionId,
        });
        const warnings = pollRes.error
          ? [`Initial SMS sync degraded for ${updated.provider}: ${pollRes.error}`]
          : [];
        const res = {
          number: pollRes.number || updated,
          alreadyClaimed: true,
          initialMessageCount: pollRes.insertedCount || 0,
          fallbackUsed: false,
          attempts: [],
          warnings,
        };
        Object.defineProperty(res, '_previousState', { value: previousState, enumerable: false });
        return res;
      }
    }

    let first = await this._claimSingleAttempt({
      sessionId,
      provider,
      country,
      phoneDigits,
      label,
      pairId,
      pollIntervalMs,
      autoPoll,
      excludeDigits,
      excludeProvider: input.excludeProvider || null,
      suppressSyncEvents: true,
      idleTtlMs,
    });

    const backupErrors = [];
    // When claiming automatically, verify the picked number has active traffic or healthy sync
    if (
      !phoneDigits &&
      provider === 'auto' &&
      !first.alreadyClaimed &&
      (first.syncError || first.initialMessageCount === 0)
    ) {
      const backupExclude = new Set(excludeDigits);
      backupExclude.add(first.number.phoneDigits);
      const allAttempts = [...(first.attempts || [])];
      const triedProviders = new Set([first.number.provider]);
      if (input.excludeProvider) {
        triedProviders.add(input.excludeProvider);
      }
      const backupSkipProviders = new Set();
      if (first.syncError) {
        backupSkipProviders.add(first.number.provider);
      }
      for (const a of first.attempts || []) {
        if (a?.providerId) {
          triedProviders.add(a.providerId);
          if (!a.ok) backupSkipProviders.add(a.providerId);
        }
      }
      let recordedInitialSyncFail = false;
      const registeredProviders = this.smsRegistry.listProviders?.() || [];
      const providerCount = registeredProviders.length || 1;
      const maxBackups = Math.max(1, Math.min(3, providerCount));

      for (let b = 0; b < maxBackups; b += 1) {
        if (first.syncError && !recordedInitialSyncFail) {
          allAttempts.push({
            providerId: first.number.provider,
            ok: false,
            error: first.syncError,
          });
          recordedInitialSyncFail = true;
        }
        const currentProviders = this.smsRegistry.listProviders?.() || registeredProviders;
        const hasCandidateProvider =
          currentProviders.length === 0 ||
          currentProviders.some((p) => !backupSkipProviders.has(p.id) && !p.inCooldown);
        if (!hasCandidateProvider) {
          break;
        }
        try {
          const backup = await this._claimSingleAttempt({
            sessionId,
            provider: 'auto',
            country,
            phoneDigits: '',
            label,
            pairId,
            pollIntervalMs,
            autoPoll,
            excludeDigits: backupExclude,
            excludeProvider: first.number.provider,
            excludeProviders: triedProviders,
            skipProviders: backupSkipProviders,
            suppressSyncEvents: true,
            skipIfAlreadyClaimed: true,
            idleTtlMs,
          });
          if (backup.alreadyClaimed) {
            if (backup.number.id === first.number.id) {
              break;
            }
            if (backup.number?.provider) {
              backupSkipProviders.add(backup.number.provider);
              triedProviders.add(backup.number.provider);
            }
            for (const a of backup.attempts || []) {
              if (a?.providerId) {
                triedProviders.add(a.providerId);
                if (!a.ok) backupSkipProviders.add(a.providerId);
              }
            }
            continue;
          }
          backupExclude.add(backup.number.phoneDigits);
          allAttempts.push(...(backup.attempts || []));
          triedProviders.add(backup.number.provider);
          for (const a of backup.attempts || []) {
            if (a?.providerId) {
              triedProviders.add(a.providerId);
              if (!a.ok) backupSkipProviders.add(a.providerId);
            }
          }

          const backupHealthy = !backup.syncError;
          const betterThanFirst =
            (Boolean(first.syncError) && backupHealthy) ||
            (backupHealthy && backup.initialMessageCount > 0);

          if (betterThanFirst) {
            this.db.deleteSmsNumber(first.number.id, { sessionId });
            first = {
              ...backup,
              fallbackUsed: true,
              attempts: allAttempts,
            };
            if (first.initialMessageCount > 0) {
              break;
            }
          } else {
            if (backup.syncError) {
              backupSkipProviders.add(backup.number.provider);
              backupErrors.push(`${backup.number.provider}: ${backup.syncError}`);
              allAttempts.push({
                providerId: backup.number.provider,
                ok: false,
                error: backup.syncError,
              });
            }
            if (backup.number.id !== first.number.id) {
              this.db.deleteSmsNumber(backup.number.id, { sessionId });
            }
          }
        } catch (err) {
          const errMsg = err?.message || 'Backup SMS claim failed';
          backupErrors.push(errMsg);
          allAttempts.push({
            providerId: 'auto',
            ok: false,
            error: errMsg,
          });
          break;
        }
      }
      first.attempts = allAttempts;
    }

    const warnings = [];
    const failedAttempts = (first.attempts || []).filter((a) => !a.ok);
    if (first.fallbackUsed && failedAttempts.length > 0) {
      const failedSummary = failedAttempts
        .map((a) => `${a.providerId}${a.error ? ` (${a.error})` : ''}`)
        .join(', ');
      warnings.push(
        `Primary SMS provider fallback used (${failedSummary}); claimed ${first.number.phoneNumber} via ${first.number.provider}.`
      );
    } else if (first.fallbackUsed) {
      warnings.push(
        `Fallback SMS number ${first.number.phoneNumber} claimed via ${first.number.provider}.`
      );
    }
    if (first.syncError) {
      warnings.push(`Initial SMS sync degraded for ${first.number.provider}: ${first.syncError}`);
    }
    if (backupErrors.length > 0 && !first.fallbackUsed) {
      warnings.push(`Backup SMS failover encountered errors: ${backupErrors.join('; ')}`);
    }

    if (!first.alreadyClaimed && !input.suppressEvent) {
      const targetSessionId = first.number.sessionId || sessionId;
      this.events.publish(
        'sms.claimed',
        {
          number: first.number,
          fallbackUsed: first.fallbackUsed,
          attempts: first.attempts,
          warnings,
        },
        { sessionId: targetSessionId }
      );
      if (first.syncError) {
        this.events.publish(
          'sms.error',
          {
            numberId: first.number.id,
            phoneNumber: first.number.phoneNumber,
            provider: first.number.provider,
            error: first.syncError,
            number: first.number,
          },
          { sessionId: targetSessionId }
        );
      } else {
        this.events.publish(
          'sms.polled',
          {
            numberId: first.number.id,
            phoneNumber: first.number.phoneNumber,
            insertedCount: first.initialMessageCount,
            initialSync: true,
            polledAt: first.number.lastPolledAt || Date.now(),
            number: first.number,
          },
          { sessionId: targetSessionId }
        );
      }
    }

    const res = {
      number: first.number,
      alreadyClaimed: first.alreadyClaimed,
      initialMessageCount: first.initialMessageCount,
      fallbackUsed: first.fallbackUsed,
      attempts: first.attempts,
      warnings,
    };
    if (first._previousState) {
      Object.defineProperty(res, '_previousState', { value: first._previousState, enumerable: false });
    }
    return res;
  }

  // --- First-Class Paired Mail + SMS Identities ---

  listPairs(sessionId = null) {
    if (!sessionId) {
      return {
        pairs: [],
        stats: emptyStats(),
      };
    }
    return {
      pairs: this.db.listPairs({ sessionId }),
      stats: this.db.getStats({ sessionId }),
    };
  }

  getPair(pairId, sessionId = null) {
    if (!sessionId) return null;
    const pair = this.db.getPair(pairId, { sessionId });
    if (!pair) return null;
    const mailMessages = pair.inbox
      ? this.db.listMessages({ inboxId: pair.inbox.id, sessionId, limit: 200 })
      : [];
    const smsMessages = pair.smsNumber
      ? this.db.listSmsMessages({ numberId: pair.smsNumber.id, sessionId, limit: 200 })
      : [];
    return {
      ...pair,
      mailMessages,
      smsMessages,
    };
  }

  async createPairedIdentity(input = {}) {
    const sessionId = input.sessionId;
    if (!sessionId) {
      throw Object.assign(new Error('Session required'), { status: 400 });
    }

    const pairId = generateId('pair');
    const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '';

    const [mailOutcome, smsOutcome] = await Promise.allSettled([
      this.hub.createInbox({
        provider: input.mailProvider || 'auto',
        prefix: input.mailPrefix || '',
        domain: input.mailDomain || input.domain || null,
        label,
        ttlMinutes: input.ttlMinutes,
        pairId,
        sessionId,
      }),
      this.claimNumber({
        provider: input.smsProvider || 'auto',
        country: input.smsCountry || input.country || '',
        phoneDigits: input.smsPhoneDigits || '',
        label,
        pairId,
        sessionId,
      }),
    ]);

    if (mailOutcome.status === 'rejected' || smsOutcome.status === 'rejected') {
      if (mailOutcome.status === 'fulfilled' && mailOutcome.value?.inbox?.id) {
        await this.hub.deleteInbox(mailOutcome.value.inbox.id, sessionId).catch(() => {});
      }
      if (smsOutcome.status === 'fulfilled' && smsOutcome.value?.number?.id) {
        if (!smsOutcome.value.alreadyClaimed) {
          this.deleteNumber(smsOutcome.value.number.id, sessionId);
        } else if (smsOutcome.value._previousState) {
          this.db.updateSmsNumber(smsOutcome.value.number.id, smsOutcome.value._previousState, { sessionId });
        }
      }
      throw mailOutcome.status === 'rejected' ? mailOutcome.reason : smsOutcome.reason;
    }

    const mailVal = mailOutcome.value;
    const smsVal = smsOutcome.value;
    const smsNumber = smsVal.number;
    const persona =
      sanitizePersona(input.persona) ||
      generateQaPersona({
        country: smsNumber?.country || input.smsCountry || input.country || 'US',
        handle: mailVal.inbox.address.split('@')[0],
      });
    const inbox =
      this.db.updateInbox(
        mailVal.inbox.id,
        { meta: { ...(mailVal.inbox.meta || {}), persona } },
        { sessionId }
      ) || mailVal.inbox;
    const fallbackUsed = Boolean(mailVal.fallbackUsed || smsVal.fallbackUsed);
    const attempts = [
      ...(mailVal.attempts || []).map((a) => ({ channel: 'mail', ...a })),
      ...(smsVal.attempts || []).map((a) => ({ channel: 'sms', ...a })),
    ];
    const warnings = [
      ...(mailVal.warnings || []),
      ...(smsVal.warnings || []),
    ];

    this.events.publish(
      'pair.created',
      { pairId, inbox, smsNumber, persona, fallbackUsed, attempts, warnings },
      { sessionId }
    );

    return {
      pairId,
      inbox,
      smsNumber,
      persona,
      mail: { ...mailVal, inbox },
      sms: smsVal,
      fallbackUsed,
      attempts,
      warnings,
    };
  }

  async createBatchPairs(input = {}) {
    const sessionId = input.sessionId;
    if (!sessionId) {
      throw Object.assign(new Error('Session required'), { status: 400 });
    }
    const count = clampInt(input.count, 3, 1, 5);
    const baseLabel = typeof input.label === 'string' ? input.label.trim().slice(0, 68) : '';

    const pairs = [];
    const failed = [];
    const warnings = [];
    let firstError = null;

    for (let idx = 0; idx < count; idx += 1) {
      try {
        const created = await this.createPairedIdentity({
          ...input,
          label: baseLabel ? `${baseLabel} #${idx + 1}` : '',
        });
        pairs.push(created);
        if (Array.isArray(created.warnings)) {
          warnings.push(...created.warnings);
        }
      } catch (err) {
        if (!firstError) firstError = err;
        failed.push(err?.message || 'Pair creation failed');
      }
    }

    if (pairs.length === 0 && firstError) {
      throw firstError;
    }

    return { pairs, failed, warnings };
  }

  async pollPair(pairId, sessionId = null) {
    if (!sessionId) return null;
    const pair = this.db.getPair(pairId, { sessionId });
    if (!pair) return null;

    const [mailRes, smsRes] = await Promise.all([
      pair.inbox ? this.hub.pollInbox(pair.inbox.id, sessionId) : Promise.resolve(null),
      pair.smsNumber ? this.pollNumber(pair.smsNumber.id, sessionId) : Promise.resolve(null),
    ]);

    return {
      pairId,
      mail: mailRes,
      sms: smsRes,
      pair: this.db.getPair(pairId, { sessionId }),
    };
  }

  async rotatePairEmail(pairId, input = {}, sessionId = null) {
    if (!sessionId) return null;
    const pair = this.db.getPair(pairId, { sessionId });
    if (!pair) return null;

    const oldInbox = pair.inbox;
    const created = await this.hub.createInbox({
      provider: input.provider || 'auto',
      prefix: input.prefix || '',
      domain: input.domain || null,
      label: pair.label || oldInbox?.label || '',
      ttlMinutes: input.ttlMinutes,
      pairId,
      sessionId,
      meta: oldInbox?.meta?.persona ? { persona: oldInbox.meta.persona } : undefined,
      excludeProvider: oldInbox?.provider || null,
      excludeDomain: oldInbox?.meta?.domain || null,
    });

    if (oldInbox?.id && oldInbox.id !== created.inbox.id) {
      await this.hub.deleteInbox(oldInbox.id, sessionId).catch(() => {});
    }

    const updatedPair = this.db.getPair(pairId, { sessionId });
    const fallbackUsed = Boolean(created.fallbackUsed);
    const attempts = created.attempts || [];
    const warnings = created.warnings || [];
    this.events.publish(
      'pair.updated',
      { pair: updatedPair, rotated: 'mail', fallbackUsed, attempts, warnings },
      { sessionId }
    );
    return {
      ...updatedPair,
      fallbackUsed,
      attempts,
      warnings,
    };
  }

  async rotatePairSms(pairId, input = {}, sessionId = null) {
    if (!sessionId) return null;
    const pair = this.db.getPair(pairId, { sessionId });
    if (!pair) return null;

    const oldNum = pair.smsNumber;
    const extraExcludeDigits = oldNum?.phoneDigits ? [oldNum.phoneDigits] : [];

    const claimed = await this.claimNumber({
      provider: input.provider || 'auto',
      country: input.country !== undefined ? input.country : (oldNum?.country || ''),
      label: pair.label || oldNum?.label || '',
      pairId,
      sessionId,
      excludeProvider: oldNum?.provider || null,
      extraExcludeDigits,
    });

    if (oldNum?.id && oldNum.id !== claimed.number.id) {
      this.deleteNumber(oldNum.id, sessionId);
    }

    const updatedPair = this.db.getPair(pairId, { sessionId });
    const fallbackUsed = Boolean(claimed.fallbackUsed);
    const attempts = claimed.attempts || [];
    const warnings = claimed.warnings || [];
    this.events.publish(
      'pair.updated',
      { pair: updatedPair, rotated: 'sms', fallbackUsed, attempts, warnings },
      { sessionId }
    );
    return {
      ...updatedPair,
      fallbackUsed,
      attempts,
      warnings,
    };
  }

  async deletePair(pairId, sessionId = null) {
    if (!sessionId) return false;
    const pair = this.db.getPair(pairId, { sessionId });
    if (!pair) return false;

    if (pair.inbox?.id) {
      await this.hub.deleteInbox(pair.inbox.id, sessionId).catch(() => {});
    }
    if (pair.smsNumber?.id) {
      this.deleteNumber(pair.smsNumber.id, sessionId);
    }

    this.events.publish('pair.deleted', { pairId }, { sessionId });
    return true;
  }

  async waitForPair(pairId, rawOptions = {}, abortSignal = null) {
    const sessionId = rawOptions.sessionId ?? null;
    if (!sessionId) return null;
    const pair = this.db.getPair(pairId, { sessionId });
    if (!pair) return null;

    const channel = String(rawOptions.channel || 'any').toLowerCase();
    const timeoutMs = clampInt(rawOptions.timeoutMs, 45_000, 1000, 120_000);

    if (abortSignal?.aborted) {
      return { matched: false, aborted: true, channel: null, message: null, elapsedMs: 0 };
    }

    if (channel === 'mail') {
      if (!pair.inbox) return { matched: false, timeoutMs, channel: null, message: null, elapsedMs: 0 };
      const r = await this.hub.waitForMessage(pair.inbox.id, { ...rawOptions, timeoutMs, sessionId }, abortSignal);
      return { ...r, channel: r.matched ? 'mail' : null };
    }
    if (channel === 'sms') {
      if (!pair.smsNumber) return { matched: false, timeoutMs, channel: null, message: null, elapsedMs: 0 };
      const r = await this.waitForSms(pair.smsNumber.id, { ...rawOptions, timeoutMs, sessionId }, abortSignal);
      return { ...r, channel: r.matched ? 'sms' : null };
    }

    // Wait on both Mail & SMS concurrently and cancel the loser as soon as either matches
    const linked = new AbortController();
    const onParentAbort = () => linked.abort();
    if (abortSignal) {
      if (abortSignal.aborted) {
        linked.abort();
        return { matched: false, aborted: true, channel: null, message: null, elapsedMs: 0 };
      }
      abortSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    const tasks = [];
    if (pair.inbox) {
      tasks.push(
        this.hub.waitForMessage(pair.inbox.id, { ...rawOptions, timeoutMs, sessionId }, linked.signal).then((r) => ({
          channel: 'mail',
          ...r,
        }))
      );
    }
    if (pair.smsNumber) {
      tasks.push(
        this.waitForSms(pair.smsNumber.id, { ...rawOptions, timeoutMs, sessionId }, linked.signal).then((r) => ({
          channel: 'sms',
          ...r,
        }))
      );
    }

    if (tasks.length === 0) {
      abortSignal?.removeEventListener('abort', onParentAbort);
      return { matched: false, timeoutMs, channel: null, message: null, elapsedMs: 0 };
    }

    try {
      const result = await new Promise((resolve, reject) => {
        let pending = tasks.length;
        let resolved = false;
        let lastOutcome = null;
        let firstError = null;

        for (const p of tasks) {
          p.then(
            (res) => {
              if (resolved) return;
              if (res.matched) {
                resolved = true;
                linked.abort();
                resolve(res);
                return;
              }
              lastOutcome = res;
              pending -= 1;
              if (pending === 0) {
                resolved = true;
                if (lastOutcome) {
                  resolve({ ...lastOutcome, channel: null });
                } else {
                  reject(firstError);
                }
              }
            },
            (err) => {
              if (resolved) return;
              firstError = firstError || err;
              pending -= 1;
              if (pending === 0) {
                resolved = true;
                if (lastOutcome) {
                  resolve({ ...lastOutcome, channel: null });
                } else {
                  reject(firstError);
                }
              }
            }
          );
        }
      });
      return result;
    } finally {
      abortSignal?.removeEventListener('abort', onParentAbort);
    }
  }

  updateNumber(id, patch = {}, sessionId = null) {
    if (!sessionId) return null;
    const existing = this.db.getSmsNumber(id, { sessionId });
    if (!existing) return null;

    const nextPatch = {};
    if (patch.label !== undefined) nextPatch.label = String(patch.label).trim().slice(0, 80);
    if (patch.autoPoll !== undefined) nextPatch.autoPoll = Boolean(patch.autoPoll);
    if (patch.pollIntervalMs !== undefined) {
      nextPatch.pollIntervalMs = clampInt(patch.pollIntervalMs, existing.pollIntervalMs, 3000, 300000);
    }
    if (patch.status === 'active' || patch.status === 'paused') {
      nextPatch.status = patch.status;
    }
    if (nextPatch.autoPoll === true || nextPatch.status === 'active') {
      nextPatch.expiresAt = Date.now() + this.getIdleTtlMs();
    }

    const updated = this.db.updateSmsNumber(id, nextPatch, { sessionId });
    if (updated) {
      this.events.publish('sms.updated', { number: updated }, { sessionId: updated.sessionId || sessionId });
    }
    return updated;
  }

  deleteNumber(id, sessionId = null) {
    if (!sessionId) return false;
    const existing = this.db.getSmsNumber(id, { sessionId });
    if (!existing) return false;
    const removed = this.db.deleteSmsNumber(id, { sessionId });
    if (removed) {
      this.events.publish(
        'sms.deleted',
        { numberId: id, phoneNumber: existing.phoneNumber },
        { sessionId: existing.sessionId || sessionId }
      );
    }
    return removed;
  }

  async pollNumber(id, sessionId = null) {
    if (!sessionId) {
      return { found: false, insertedCount: 0, newMessages: [] };
    }
    const existing = this.db.getSmsNumber(id, { sessionId });
    if (existing) {
      this.db.updateSmsNumber(
        id,
        { expiresAt: Date.now() + this.getIdleTtlMs() },
        { sessionId }
      );
    }
    return this.smsPoller.pollNumber(id, { force: true, initialSync: false, sessionId });
  }

  async pollAllActive(sessionId = null) {
    if (!sessionId) {
      return {
        polledCount: 0,
        insertedCount: 0,
        results: [],
      };
    }
    const active = this.db.listSmsNumbers({ status: 'active', sessionId });
    const results = [];
    let insertedCount = 0;

    for (const num of active) {
      const res = await this.smsPoller.pollNumber(num.id, { force: true, initialSync: false, sessionId });
      insertedCount += res.insertedCount || 0;
      results.push({
        numberId: num.id,
        phoneNumber: num.phoneNumber,
        insertedCount: res.insertedCount || 0,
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
    return this.db.listSmsMessages(filters);
  }

  getMessage(id, sessionId = null) {
    if (!sessionId) return null;
    return this.db.getSmsMessage(id, { sessionId });
  }

  markMessageRead(id, isRead = true, sessionId = null) {
    if (!sessionId) return null;
    const updated = this.db.markSmsMessageRead(id, isRead, { sessionId });
    if (updated) {
      this.events.publish('sms.message_updated', { message: updated }, { sessionId });
    }
    return updated;
  }

  deleteMessage(id, sessionId = null) {
    if (!sessionId) return false;
    const existing = this.db.getSmsMessage(id, { sessionId });
    if (!existing) return false;
    const deleted = this.db.deleteSmsMessage(id, { sessionId });
    if (deleted) {
      this.events.publish(
        'sms.message_deleted',
        {
          messageId: id,
          numberId: existing.numberId,
        },
        { sessionId }
      );
    }
    return deleted;
  }

  async waitForSms(numberId, rawOptions = {}, abortSignal = null) {
    const sessionId = rawOptions.sessionId ?? null;
    if (!sessionId) return null;
    const smsNum = this.db.getSmsNumber(numberId, { sessionId });
    if (!smsNum) return null;

    const nextExpiresAt = Date.now() + this.getIdleTtlMs();
    if (!smsNum.autoPoll || smsNum.status !== 'active') {
      const reactivated = this.db.updateSmsNumber(
        numberId,
        {
          autoPoll: true,
          status: 'active',
          expiresAt: nextExpiresAt,
        },
        { sessionId }
      );
      if (reactivated) {
        this.events.publish(
          'sms.updated',
          { number: reactivated },
          { sessionId: reactivated.sessionId || sessionId }
        );
      }
    } else {
      this.db.updateSmsNumber(numberId, { expiresAt: nextExpiresAt }, { sessionId });
    }

    const timeoutMs = clampInt(rawOptions.timeoutMs, 45_000, 1000, 120_000);
    const sinceNum =
      rawOptions.since !== undefined && rawOptions.since !== null && rawOptions.since !== ''
        ? Number(rawOptions.since)
        : null;

    const filters = {
      sender: typeof rawOptions.sender === 'string' ? rawOptions.sender.trim() : '',
      contains: typeof rawOptions.contains === 'string' ? rawOptions.contains.trim() : '',
      hasOtp: Boolean(rawOptions.hasOtp),
      hasLink: Boolean(rawOptions.hasLink),
      since: Number.isFinite(sinceNum) ? sinceNum : null,
      includeHistorical: Boolean(rawOptions.includeHistorical),
    };

    const startedAt = Date.now();
    const existing = this.db.listSmsMessages({ numberId, sessionId, limit: 100 });
    for (const msg of existing) {
      if (matchesSmsWaitFilters(msg, filters)) {
        return { matched: true, message: msg, elapsedMs: 0 };
      }
    }

    return new Promise((resolve) => {
      let settled = false;
      this.smsPoller.addWaiter(numberId);

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        this.events.off('sms.received', onSms);
        abortSignal?.removeEventListener('abort', onAbort);
        this.smsPoller.removeWaiter(numberId);
        resolve(result);
      };

      const onSms = (payload) => {
        if (payload?.numberId !== numberId || !payload?.message) return;
        if (matchesSmsWaitFilters(payload.message, filters)) {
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

      this.events.on('sms.received', onSms);
      if (abortSignal) {
        if (abortSignal.aborted) {
          onAbort();
          return;
        }
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }

      this.smsPoller.pollNumber(numberId, { force: true, initialSync: false, sessionId }).catch(() => {});
    });
  }
}
