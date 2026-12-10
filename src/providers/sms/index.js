import { anonymsmsProvider } from './anonymsms.js';
import { freephonenumProvider } from './freephonenum.js';
import { normalizePhoneDigits, SmsProviderError } from './helpers.js';
import { mytempsmsProvider } from './mytempsms.js';
import { receivesmsccProvider } from './receive-sms-cc.js';
import { receivesmscoProvider } from './receive-sms-co.js';
import { receivesmsfreeProvider } from './receive-sms-free.js';
import { smsonlineProvider } from './sms-online.js';

export const DEFAULT_SMS_PROVIDERS = [
  receivesmscoProvider,
  mytempsmsProvider,
  receivesmsfreeProvider,
  anonymsmsProvider,
  receivesmsccProvider,
  freephonenumProvider,
  smsonlineProvider,
];

function getRecencyTier(item) {
  if (item?.addedAt) return 3;
  if (item?.isNew) return 2;
  if (item?.lastActiveAt) return 1;
  return 0;
}

function compareCatalogItems(a, b) {
  const tierDiff = getRecencyTier(b) - getRecencyTier(a);
  if (tierDiff !== 0) return tierDiff;
  if (a.addedAt && b.addedAt && b.addedAt !== a.addedAt) return b.addedAt - a.addedAt;
  if (a.lastActiveAt && b.lastActiveAt && b.lastActiveAt !== a.lastActiveAt) {
    return b.lastActiveAt - a.lastActiveAt;
  }
  const trustDiff = (b.trustScore ?? 75) - (a.trustScore ?? 75);
  if (trustDiff !== 0) return trustDiff;
  return 0;
}

const HEALTH_CACHE_TTL_MS = 60_000;
const CATALOG_CACHE_TTL_MS = 180_000;
const TOP_FRESH_POOL_SIZE = 12;

export function createSmsProviderRegistry(providers = DEFAULT_SMS_PROVIDERS) {
  const providerMap = new Map();
  for (const p of providers) {
    providerMap.set(p.id, p);
  }

  const healthCache = new Map();
  const catalogCache = new Map(); // providerId:country -> { items, fetchedAt }
  const cooldownUntil = new Map();
  const failureStreak = new Map();
  const telemetry = new Map();
  const numberCursors = new Map();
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

  function markRateLimited(id, durationMs = 20_000) {
    const clamped = Math.max(2000, Math.min(180_000, Number(durationMs) || 20_000));
    cooldownUntil.set(id, Date.now() + clamped);
    recordMetricSample(id, { ok: false });
  }

  function recordFailure(id, err = null, durationMs = undefined) {
    if (!get(id)) return;
    recordMetricSample(id, { ok: false });
    const isRateLimited = Boolean(err?.rateLimited || err?.status === 429);
    if (isRateLimited) {
      markRateLimited(id, durationMs ?? (err?.retryAfterMs || 30_000));
      return;
    }

    const isTransient = Boolean(
      err?.blocked ||
        err?.status === 403 ||
        (typeof err?.status === 'number' && err.status >= 500) ||
        err?.status === 0 ||
        err?.status === 404 ||
        !Number.isFinite(err?.status)
    );
    if (!isTransient) return;

    const streak = failureStreak.get(id) || 0;
    failureStreak.set(id, Math.min(3, streak + 1));

    const isBlockedOrForbidden = Boolean(err?.blocked || err?.status === 403);
    const baseMs = isBlockedOrForbidden ? 30_000 : 15_000;
    const escalatedMs = Math.min(60_000, baseMs * 2 ** Math.min(2, streak));
    const requestedMs = durationMs !== undefined && durationMs !== null ? Number(durationMs) : escalatedMs;
    markRateLimited(id, Number.isFinite(requestedMs) ? requestedMs : escalatedMs);

    const errMsg =
      typeof err === 'string'
        ? err
        : err?.message || (err?.status ? `HTTP ${err.status}` : 'Upstream SMS provider error');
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
    failureStreak.delete(id);
    cooldownUntil.delete(id);
    recordMetricSample(id, { ok: true, latencyMs });
    const cached = healthCache.get(id);
    if (cached?.ok === false) {
      healthCache.set(id, {
        id,
        ok: true,
        latencyMs: latencyMs ?? cached.latencyMs ?? null,
        detail: detail || 'Online',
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
        failureStreak.delete(id);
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

  function getCachedUniqueCount() {
    const unique = new Set();
    for (const [key, entry] of catalogCache.entries()) {
      if (!key.endsWith(':ALL')) continue;
      for (const item of entry.items || []) {
        unique.add(item.phoneDigits);
      }
    }
    return unique.size;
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
      const allCached = catalogCache.get(`${p.id}:ALL`);
      return {
        id: p.id,
        label: p.label,
        description: p.description,
        isPublicShared: p.isPublicShared !== false,
        trustTier: p.trustTier || 'standard',
        trustScore: Number.isFinite(p.trustScore) ? p.trustScore : 75,
        countries: Array.isArray(p.countries) ? p.countries : [],
        cachedCount: allCached?.items?.length ?? null,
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

  async function fetchProviderCatalog(id, { country = '', force = false } = {}) {
    const provider = get(id);
    if (!provider) {
      throw new SmsProviderError(id, `Unknown SMS provider "${id}"`, { status: 400 });
    }

    const wantedCountry = String(country || '').trim().toUpperCase();
    const normalizedCountry = wantedCountry || 'ALL';
    const cacheKey = `${id}:${normalizedCountry}`;
    const cached = catalogCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS) {
      return cached.items;
    }

    // If full catalog (:ALL) is fresh and caller requested a specific country, slice locally!
    if (!force && normalizedCountry !== 'ALL') {
      const allCached = catalogCache.get(`${id}:ALL`);
      if (allCached && Date.now() - allCached.fetchedAt < CATALOG_CACHE_TTL_MS) {
        return allCached.items.filter((item) => item.country === normalizedCountry);
      }
    }

    try {
      const items = await provider.fetchCatalog({ country: wantedCountry });
      const normalizedItems = Array.isArray(items)
        ? [...items]
            .map((item) => ({
              ...item,
              trustTier: item?.trustTier || provider.trustTier || 'standard',
              trustScore: Number.isFinite(item?.trustScore) ? item.trustScore : (provider.trustScore ?? 75),
            }))
            .sort(compareCatalogItems)
        : [];
      if (normalizedItems.length > 0) {
        recordSuccess(id);
        catalogCache.set(cacheKey, { items: normalizedItems, fetchedAt: Date.now() });
      } else {
        catalogCache.delete(cacheKey);
      }
      return normalizedItems;
    } catch (err) {
      recordFailure(id, err);
      throw err;
    }
  }

  async function warmCatalog() {
    const items = await listCatalog({ provider: 'auto', country: '', force: true });
    return items.length;
  }

  async function listCatalog({ provider = 'auto', country = '', force = false } = {}) {
    const wantedCountry = String(country || '').trim().toUpperCase();
    const targetIds =
      provider && provider !== 'auto'
        ? [provider]
        : Array.from(providerMap.keys());

    const results = await Promise.all(
      targetIds.map(async (id) => {
        try {
          const items = await fetchProviderCatalog(id, { country: wantedCountry, force });
          return wantedCountry
            ? items.filter((item) => item.country === wantedCountry)
            : items;
        } catch {
          return [];
        }
      })
    );

    // Deduplicate across providers by phoneDigits while merging recency/trust metadata and alternate sources
    const byDigits = new Map();
    for (const list of results) {
      for (const item of list) {
        const prov = providerMap.get(item.provider);
        const itemTrustTier = item.trustTier || prov?.trustTier || 'standard';
        const itemTrustScore = Number.isFinite(item.trustScore) ? item.trustScore : (prov?.trustScore ?? 75);
        const existing = byDigits.get(item.phoneDigits);
        if (!existing) {
          byDigits.set(item.phoneDigits, {
            ...item,
            addedAt: item.addedAt ?? null,
            addedText: item.addedText ?? null,
            addedWindowDays: item.addedWindowDays ?? null,
            isNew: Boolean(item.isNew),
            lastActiveAt: item.lastActiveAt ?? null,
            lastActiveText: item.lastActiveText ?? null,
            inServiceSource: item.inServiceSource ?? null,
            trustTier: itemTrustTier,
            trustScore: itemTrustScore,
            altSources: [],
          });
        } else {
          if (item.addedAt && (!existing.addedAt || item.addedAt > existing.addedAt)) {
            existing.addedAt = item.addedAt;
            existing.addedText = item.addedText || existing.addedText;
          }
          if (item.isNew && !existing.isNew) {
            existing.isNew = true;
            if (!existing.addedAt && item.addedText) {
              existing.addedText = item.addedText;
              existing.addedWindowDays = item.addedWindowDays ?? 15;
            }
          }
          if (item.lastActiveAt && (!existing.lastActiveAt || item.lastActiveAt > existing.lastActiveAt)) {
            existing.lastActiveAt = item.lastActiveAt;
            existing.lastActiveText = item.lastActiveText || existing.lastActiveText;
          }
          existing.inServiceSource = existing.addedAt
            ? 'added'
            : existing.isNew
              ? 'new_badge'
              : existing.lastActiveAt
                ? 'activity'
                : existing.inServiceSource || null;
          if (itemTrustTier === 'high') existing.trustTier = 'high';
          if (itemTrustScore > (existing.trustScore ?? 0)) existing.trustScore = itemTrustScore;
          if (existing.provider !== item.provider) {
            existing.altSources.push({ provider: item.provider, sourceUrl: item.sourceUrl });
          }
        }
      }
    }

    return Array.from(byDigits.values()).sort(compareCatalogItems);
  }

  function getOrderedFailoverIds({ excludeProvider = null, excludeProviders = null } = {}) {
    const allIds = Array.from(providerMap.keys());
    const offset = allIds.length > 0 ? rrCursor % allIds.length : 0;
    rrCursor += 1;

    const indexMap = new Map();
    allIds.forEach((id, idx) => {
      indexMap.set(id, (idx - offset + allIds.length) % allIds.length);
    });

    const excludedSet = new Set(excludeProviders || []);
    if (excludeProvider) excludedSet.add(excludeProvider);

    return [...allIds].sort((a, b) => {
      const aCool = isInCooldown(a) ? 1 : 0;
      const bCool = isInCooldown(b) ? 1 : 0;
      if (aCool !== bCool) return aCool - bCool;

      const aHealth = healthCache.get(a)?.ok;
      const bHealth = healthCache.get(b)?.ok;
      const aFailed = aHealth === false ? 1 : 0;
      const bFailed = bHealth === false ? 1 : 0;
      if (aFailed !== bFailed) return aFailed - bFailed;

      const aExcl = excludedSet.has(a) ? 1 : 0;
      const bExcl = excludedSet.has(b) ? 1 : 0;
      if (aExcl !== bExcl) return aExcl - bExcl;

      const aHealthRank = aHealth === true ? 0 : aHealth === undefined || aHealth === null ? 1 : 2;
      const bHealthRank = bHealth === true ? 0 : bHealth === undefined || bHealth === null ? 1 : 2;
      if (aHealthRank !== bHealthRank) return aHealthRank - bHealthRank;

      const aHighTrust = providerMap.get(a)?.trustTier === 'high' ? 0 : 1;
      const bHighTrust = providerMap.get(b)?.trustTier === 'high' ? 0 : 1;
      if (aHighTrust !== bHighTrust) return aHighTrust - bHighTrust;

      const aM = getProviderMetrics(a);
      const bM = getProviderMetrics(b);
      const aPoorSla = aM.successCount + aM.failureCount >= 3 && (aM.successRate ?? 1) < 0.7 ? 1 : 0;
      const bPoorSla = bM.successCount + bM.failureCount >= 3 && (bM.successRate ?? 1) < 0.7 ? 1 : 0;
      if (aPoorSla !== bPoorSla) return aPoorSla - bPoorSla;

      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });
  }

  async function pickNumberWithFailover({
    provider = 'auto',
    country = '',
    phoneDigits = '',
    excludeDigits = new Set(),
    excludeProvider = null,
    excludeProviders = null,
    skipProviders = null,
  } = {}) {
    const wantedDigits = normalizePhoneDigits(phoneDigits);
    const wantedCountry = String(country || '').trim().toUpperCase();

    if (provider && provider !== 'auto' && !get(provider)) {
      throw new SmsProviderError(provider, `Unknown SMS provider "${provider}"`, { status: 400 });
    }

    const isAuto = !provider || provider === 'auto';
    const skipSet = skipProviders ? new Set(skipProviders) : null;
    let targetIds = isAuto
      ? getOrderedFailoverIds({ excludeProvider, excludeProviders })
      : [provider];
    if (isAuto && skipSet && skipSet.size > 0) {
      targetIds = targetIds.filter((id) => !skipSet.has(id));
    }

    const attempts = [];
    let deferredClaimedFallback = null;

    for (let i = 0; i < targetIds.length; i += 1) {
      const id = targetIds[i];
      try {
        const catalog = await fetchProviderCatalog(id, { country: wantedCountry, force: false });

        let chosen = null;
        if (wantedDigits) {
          chosen = catalog.find((item) => item.phoneDigits === wantedDigits) || null;
        } else {
          const countryMatches = wantedCountry
            ? catalog.filter((item) => item.country === wantedCountry)
            : catalog;

          const unclaimed = countryMatches.filter((item) => !excludeDigits.has(item.phoneDigits));
          if (unclaimed.length > 0) {
            const pool = unclaimed.slice(0, Math.min(unclaimed.length, TOP_FRESH_POOL_SIZE));
            const cursorKey = `${id}:${wantedCountry || 'ALL'}`;
            const cursor = numberCursors.get(cursorKey) || 0;
            chosen = pool[cursor % pool.length];
            numberCursors.set(cursorKey, (cursor + 1) % pool.length);
          } else if (countryMatches.length > 0) {
            if (isAuto) {
              if (!deferredClaimedFallback) {
                deferredClaimedFallback = {
                  providerId: id,
                  chosen: countryMatches[0],
                  index: i,
                  attemptIndex: attempts.length,
                };
              }
              attempts.push({
                providerId: id,
                ok: false,
                error: wantedCountry
                  ? `All ${wantedCountry} numbers already claimed`
                  : 'All numbers already claimed',
              });
              continue;
            }
            chosen = countryMatches[0];
          }
        }

        if (!chosen) {
          attempts.push({
            providerId: id,
            ok: false,
            error: wantedDigits
              ? `Number +${wantedDigits} not found`
              : wantedCountry
                ? `No ${wantedCountry} numbers available`
                : 'No numbers available',
          });
          continue;
        }

        attempts.push({ providerId: id, ok: true });
        return {
          providerId: id,
          chosen,
          attempts,
          fallbackUsed: i > 0,
        };
      } catch (err) {
        if (!isAuto) {
          if (err?.rateLimited || err?.status === 429) {
            if (err instanceof SmsProviderError) {
              throw err;
            }
            throw new SmsProviderError(id, err?.message || `SMS provider "${id}" rate-limited`, {
              status: 429,
              rateLimited: true,
              retryAfterMs: err?.retryAfterMs ?? null,
              blocked: Boolean(err?.blocked),
            });
          }
          if (err instanceof SmsProviderError) {
            throw err;
          }
        }
        attempts.push({
          providerId: id,
          ok: false,
          error: err?.message || 'Catalog fetch failed',
        });
      }
    }

    if (deferredClaimedFallback) {
      attempts[deferredClaimedFallback.attemptIndex] = {
        providerId: deferredClaimedFallback.providerId,
        ok: true,
      };
      return {
        providerId: deferredClaimedFallback.providerId,
        chosen: deferredClaimedFallback.chosen,
        attempts,
        fallbackUsed: deferredClaimedFallback.index > 0,
      };
    }

    const summary = attempts.map((a) => `${a.providerId}: ${a.error}`).join('; ');
    throw new SmsProviderError(provider || 'auto', `Could not claim a free SMS number (${summary})`, {
      status: 502,
    });
  }

  return {
    get,
    isInCooldown,
    markRateLimited,
    recordFailure,
    markDegraded: recordFailure,
    recordSuccess,
    checkProviderHealth,
    checkAllHealth,
    warmCatalog,
    getCachedUniqueCount,
    listProviders,
    getMetrics,
    listCatalog,
    pickNumberWithFailover,
  };
}
