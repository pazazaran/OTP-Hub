import { guerrillamailProvider } from './guerrillamail.js';
import { ProviderError } from './helpers.js';
import { inboxesProvider } from './inboxes.js';
import { maildropProvider } from './maildrop.js';
import { mailtmProvider } from './mailtm.js';
import { tempmailIoProvider } from './tempmail-io.js';
import { tempmailLolProvider } from './tempmail-lol.js';
import { tempmailPlusProvider } from './tempmail-plus.js';

export const DEFAULT_PROVIDERS = [
  tempmailIoProvider,
  mailtmProvider,
  tempmailPlusProvider,
  inboxesProvider,
  guerrillamailProvider,
  maildropProvider,
  tempmailLolProvider,
];

const HEALTH_CACHE_TTL_MS = 60_000;

export function isTransientFailure(err) {
  if (!err || err.rateLimited || err.status === 429) return false;
  if (err.blocked || err.status === 403 || err.status === 0) return true;
  if (!Number.isFinite(err.status)) return true;
  return err.status >= 500;
}

export function createProviderRegistry(providers = DEFAULT_PROVIDERS) {
  const providerMap = new Map();
  for (const p of providers) {
    providerMap.set(p.id, p);
  }

  const healthCache = new Map();
  const cooldownUntil = new Map();
  const transientStreaks = new Map();
  const telemetry = new Map();
  let rrCursor = 0;

  function ensureMetric(id) {
    let m = telemetry.get(id);
    if (!m) {
      m = {
        successCount: 0,
        failureCount: 0,
        ewmaLatencyMs: null,
        lastSuccessAt: null,
        lastErrorAt: null,
      };
      telemetry.set(id, m);
    }
    return m;
  }

  function recordMetricSample(id, { ok, latencyMs = null } = {}) {
    if (!get(id)) return;
    const m = ensureMetric(id);
    if (ok) {
      m.successCount += 1;
      m.lastSuccessAt = Date.now();
      if (Number.isFinite(latencyMs) && latencyMs >= 0) {
        m.ewmaLatencyMs =
          m.ewmaLatencyMs === null ? latencyMs : m.ewmaLatencyMs * 0.7 + latencyMs * 0.3;
      }
    } else {
      m.failureCount += 1;
      m.lastErrorAt = Date.now();
    }
  }

  function getProviderMetrics(id) {
    const m = telemetry.get(id);
    if (!m) {
      return {
        successCount: 0,
        failureCount: 0,
        successRate: null,
        ewmaLatencyMs: null,
        lastSuccessAt: null,
        lastErrorAt: null,
      };
    }
    const total = m.successCount + m.failureCount;
    return {
      successCount: m.successCount,
      failureCount: m.failureCount,
      successRate: total > 0 ? Math.round((m.successCount / total) * 1000) / 1000 : null,
      ewmaLatencyMs: m.ewmaLatencyMs !== null ? Math.round(m.ewmaLatencyMs) : null,
      lastSuccessAt: m.lastSuccessAt,
      lastErrorAt: m.lastErrorAt,
    };
  }

  function get(id) {
    return providerMap.get(id) || null;
  }

  function isInCooldown(id) {
    const until = cooldownUntil.get(id) || 0;
    if (Date.now() >= until) {
      cooldownUntil.delete(id);
      return false;
    }
    return true;
  }

  function markRateLimited(id, durationMs = 15_000) {
    const clamped = Math.max(2000, Math.min(180_000, Number(durationMs) || 15_000));
    cooldownUntil.set(id, Date.now() + clamped);
    recordMetricSample(id, { ok: false });
  }

  function markDegraded(id, err = null, durationMs = undefined) {
    if (!get(id)) return;
    recordMetricSample(id, { ok: false });
    const streak = transientStreaks.get(id) || 0;
    const isBlockedOrForbidden = Boolean(err?.blocked || err?.status === 403);
    const baseMs = isBlockedOrForbidden ? 30_000 : 15_000;
    const escalatedMs = Math.min(60_000, baseMs * 2 ** Math.min(2, streak));
    const requestedMs = durationMs !== undefined && durationMs !== null ? Number(durationMs) : escalatedMs;
    const clampedMs = Math.max(2000, Math.min(180_000, Number.isFinite(requestedMs) ? requestedMs : escalatedMs));

    transientStreaks.set(id, Math.min(3, streak + 1));
    cooldownUntil.set(id, Date.now() + clampedMs);

    const errMsg =
      typeof err === 'string'
        ? err
        : err?.message || (err?.status ? `HTTP ${err.status}` : 'Upstream provider failure');
    const status = typeof err === 'object' && err !== null && Number.isFinite(err.status) ? err.status : 0;

    healthCache.set(id, {
      id,
      ok: false,
      latencyMs: null,
      detail: errMsg,
      status,
      error: errMsg,
      checkedAt: Date.now(),
    });
  }

  function recordSuccess(id, detail = 'Online', latencyMs = null) {
    if (!get(id)) return;
    transientStreaks.delete(id);
    cooldownUntil.delete(id);
    recordMetricSample(id, { ok: true, latencyMs });
    const cached = healthCache.get(id);
    if (cached?.ok === false) {
      healthCache.set(id, {
        id,
        ok: true,
        latencyMs: latencyMs ?? cached.latencyMs ?? null,
        detail: detail || 'Recovered',
        checkedAt: Date.now(),
      });
    }
  }

  async function checkProviderHealth(id, force = false) {
    const provider = get(id);
    if (!provider) return null;

    const cached = healthCache.get(id);
    if (!force && cached && Date.now() - cached.checkedAt < HEALTH_CACHE_TTL_MS) {
      return cached;
    }

    try {
      const result = await provider.checkHealth();
      const entry = {
        id,
        ok: Boolean(result?.ok),
        latencyMs: result?.latencyMs ?? null,
        detail: result?.detail || (result?.ok ? 'Online' : 'Unavailable'),
        checkedAt: Date.now(),
      };
      healthCache.set(id, entry);
      recordMetricSample(id, { ok: entry.ok, latencyMs: entry.latencyMs });
      if (entry.ok) {
        transientStreaks.delete(id);
      }
      return entry;
    } catch (err) {
      const entry = {
        id,
        ok: false,
        latencyMs: null,
        detail: err?.message || 'Health probe failed',
        checkedAt: Date.now(),
      };
      healthCache.set(id, entry);
      recordMetricSample(id, { ok: false });
      return entry;
    }
  }

  async function checkAllHealth(force = false) {
    const ids = Array.from(providerMap.keys());
    return Promise.all(ids.map((id) => checkProviderHealth(id, force)));
  }

  async function warmDomains() {
    const list = Array.from(providerMap.values());
    await Promise.all(
      list.map((p) => (typeof p.warmDomains === 'function' ? p.warmDomains().catch(() => 0) : Promise.resolve(0)))
    );
    return getDomainCount();
  }

  function getDomainCount() {
    let total = 0;
    for (const p of providerMap.values()) {
      const count = typeof p.getDomainCount === 'function' ? p.getDomainCount() : 1;
      total += Math.max(1, count || 0);
    }
    return total;
  }

  function listDomains() {
    const byDomain = new Map();
    for (const p of providerMap.values()) {
      const cached = healthCache.get(p.id);
      const domains = typeof p.listDomains === 'function' ? p.listDomains() : [];
      for (const rawDomain of domains) {
        const domain = String(rawDomain || '').trim().toLowerCase();
        if (!domain || !domain.includes('.')) continue;
        const candidate = {
          domain,
          provider: p.id,
          providerLabel: p.label,
          trustTier: p.trustTier || 'standard',
          trustScore: p.trustScore ?? 75,
          healthy: cached?.ok ?? null,
          latencyMs: cached?.latencyMs ?? null,
        };
        const existing = byDomain.get(domain);
        if (!existing || candidate.trustScore > existing.trustScore) {
          byDomain.set(domain, candidate);
        }
      }
    }
    return Array.from(byDomain.values()).sort((a, b) => {
      if (b.trustScore !== a.trustScore) return b.trustScore - a.trustScore;
      return a.domain.localeCompare(b.domain);
    });
  }

  function getMetrics() {
    const out = {};
    for (const id of providerMap.keys()) {
      out[id] = getProviderMetrics(id);
    }
    return out;
  }

  function listProviders() {
    return Array.from(providerMap.values()).map((p) => {
      const cached = healthCache.get(p.id);
      const cooldownExpiresAt = cooldownUntil.get(p.id) || null;
      const inCooldown = Boolean(cooldownExpiresAt && Date.now() < cooldownExpiresAt);
      const domainCount = typeof p.getDomainCount === 'function' ? p.getDomainCount() : 1;
      return {
        id: p.id,
        label: p.label,
        description: p.description,
        trustTier: p.trustTier || 'standard',
        trustScore: p.trustScore ?? 75,
        domainCount,
        supportsCustomPrefix: Boolean(p.supportsCustomPrefix),
        supportsDelete: Boolean(p.supportsDelete),
        defaultTtlMinutes: p.defaultTtlMinutes ?? 60,
        inCooldown,
        cooldownUntil: inCooldown ? cooldownExpiresAt : null,
        metrics: getProviderMetrics(p.id),
        health: cached || {
          id: p.id,
          ok: null,
          latencyMs: null,
          detail: 'Not checked yet',
          checkedAt: null,
        },
      };
    });
  }

  function getOrderedFailoverIds({ activeCounts = {}, excludeProvider = null } = {}) {
    const allIds = Array.from(providerMap.keys());
    const offset = allIds.length > 0 ? rrCursor % allIds.length : 0;
    rrCursor += 1;

    const indexMap = new Map();
    allIds.forEach((id, idx) => {
      indexMap.set(id, (idx - offset + allIds.length) % allIds.length);
    });

    return [...allIds].sort((a, b) => {
      const aCool = isInCooldown(a) ? 1 : 0;
      const bCool = isInCooldown(b) ? 1 : 0;
      if (aCool !== bCool) return aCool - bCool;

      const aHealth = healthCache.get(a)?.ok;
      const bHealth = healthCache.get(b)?.ok;
      const aFailed = aHealth === false ? 1 : 0;
      const bFailed = bHealth === false ? 1 : 0;
      if (aFailed !== bFailed) return aFailed - bFailed;

      // Deprioritize excluded provider (used when rotating for diversity)
      const aExcl = excludeProvider && a === excludeProvider ? 1 : 0;
      const bExcl = excludeProvider && b === excludeProvider ? 1 : 0;
      if (aExcl !== bExcl) return aExcl - bExcl;

      const aHealthRank = aHealth === true ? 0 : aHealth === undefined || aHealth === null ? 1 : 2;
      const bHealthRank = bHealth === true ? 0 : bHealth === undefined || bHealth === null ? 1 : 2;
      if (aHealthRank !== bHealthRank) return aHealthRank - bHealthRank;

      // High-trust tier before standard tier
      const aTier = (get(a)?.trustTier || 'standard') === 'high' ? 0 : 1;
      const bTier = (get(b)?.trustTier || 'standard') === 'high' ? 0 : 1;
      if (aTier !== bTier) return aTier - bTier;

      // Spread load across providers with fewest active inboxes
      const aLoad = Number(activeCounts[a] || 0);
      const bLoad = Number(activeCounts[b] || 0);
      if (aLoad !== bLoad) return aLoad - bLoad;

      // Penalize providers with materially low rolling SLA when sufficient samples exist
      const aM = getProviderMetrics(a);
      const bM = getProviderMetrics(b);
      const aPoorSla = aM.successCount + aM.failureCount >= 3 && (aM.successRate ?? 1) < 0.7 ? 1 : 0;
      const bPoorSla = bM.successCount + bM.failureCount >= 3 && (bM.successRate ?? 1) < 0.7 ? 1 : 0;
      if (aPoorSla !== bPoorSla) return aPoorSla - bPoorSla;

      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });
  }

  function findProviderForDomain(domain) {
    if (!domain) return null;
    const wanted = String(domain).trim().toLowerCase();
    for (const p of providerMap.values()) {
      const domains = typeof p.listDomains === 'function' ? p.listDomains() : [];
      if (domains.some((d) => String(d).toLowerCase() === wanted)) {
        return p.id;
      }
    }
    return null;
  }

  async function createInboxWithFailover({
    provider = 'auto',
    prefix = '',
    domain = null,
    activeCounts = {},
    excludeProvider = null,
    excludeDomain = null,
  } = {}) {
    const cleanDomain = domain ? String(domain).trim().toLowerCase() : null;
    if (provider && provider !== 'auto') {
      const target = get(provider);
      if (!target) {
        throw new ProviderError(provider, `Unknown provider "${provider}"`, { status: 400 });
      }
      const start = Date.now();
      try {
        const result = await target.createInbox({ prefix, excludeDomain, domain: cleanDomain });
        recordSuccess(target.id, 'Inbox created', Date.now() - start);
        return {
          providerId: target.id,
          result,
          attempts: [{ providerId: target.id, ok: true }],
          fallbackUsed: false,
        };
      } catch (err) {
        if (err?.rateLimited || err?.status === 429) {
          markRateLimited(target.id, err.retryAfterMs || 15_000);
        } else if (isTransientFailure(err)) {
          markDegraded(target.id, err);
        } else {
          recordMetricSample(target.id, { ok: false });
        }
        throw err;
      }
    }

    const baseOrder = getOrderedFailoverIds({ activeCounts, excludeProvider });
    const domainOwner = cleanDomain ? findProviderForDomain(cleanDomain) : null;
    const order = domainOwner
      ? [domainOwner, ...baseOrder.filter((id) => id !== domainOwner)]
      : baseOrder;
    const attempts = [];

    for (let i = 0; i < order.length; i += 1) {
      const id = order[i];
      const target = get(id);
      const start = Date.now();
      try {
        const result = await target.createInbox({
          prefix,
          excludeDomain,
          ...(id === domainOwner && cleanDomain ? { domain: cleanDomain } : {}),
        });
        recordSuccess(id, 'Inbox created', Date.now() - start);
        attempts.push({ providerId: id, ok: true });
        return {
          providerId: id,
          result,
          attempts,
          fallbackUsed: i > 0,
        };
      } catch (err) {
        if (err?.rateLimited || err?.status === 429) {
          markRateLimited(id, err.retryAfterMs || 15_000);
        } else if (isTransientFailure(err)) {
          markDegraded(id, err);
        } else {
          recordMetricSample(id, { ok: false });
        }
        attempts.push({
          providerId: id,
          ok: false,
          error: err?.message || 'Unknown provider failure',
        });
      }
    }

    const summary = attempts.map((a) => `${a.providerId}: ${a.error}`).join('; ');
    throw new ProviderError('auto', `All providers failed to create an inbox (${summary})`, {
      status: 502,
    });
  }

  return {
    get,
    isInCooldown,
    markRateLimited,
    markDegraded,
    recordSuccess,
    isTransientFailure,
    checkProviderHealth,
    checkAllHealth,
    warmDomains,
    getDomainCount,
    listDomains,
    getMetrics,
    listProviders,
    createInboxWithFailover,
  };
}
