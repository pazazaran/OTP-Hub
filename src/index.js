import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { HubDatabase } from './db/database.js';
import { createProviderRegistry } from './providers/mail/index.js';
import { createApp } from './server/app.js';
import { createRateLimiter } from './server/rate-limit.js';
import { buildPoolSummary } from './server/routes.js';
import { createSessionManager } from './server/session.js';
import { createSmsProviderRegistry } from './providers/sms/index.js';
import { HubEvents } from './services/events.js';
import { HubService } from './services/hub-service.js';
import { InboxPoller } from './services/poller.js';
import { SmsPoller } from './services/sms-poller.js';
import { SmsService } from './services/sms-service.js';

function formatHostForUrl(host) {
  const h = String(host || '127.0.0.1').trim();
  if (h.includes(':') && !h.startsWith('[')) {
    return `[${h}]`;
  }
  return h;
}

export function startHub(overrides = {}) {
  const config = loadConfig(overrides);
  const db = new HubDatabase(config.dbPath);
  const registry = overrides.registry || createProviderRegistry();
  const smsRegistry = overrides.smsRegistry || createSmsProviderRegistry();
  const events = new HubEvents();
  events.setMaxListeners(Math.max(200, config.rateLimit.maxSseGlobal + 20));
  const session = overrides.session || createSessionManager({ config, db });
  const rateLimiter =
    overrides.rateLimiter ||
    createRateLimiter(config.rateLimit, {
      trustProxy: config.trustProxy,
      proxyMode: config.proxyMode,
      trustProxyHops: config.trustProxyHops,
    });
  const poller = new InboxPoller({ db, registry, events, config });
  const smsPoller = new SmsPoller({ db, smsRegistry, events, config });
  const hub = new HubService({ config, db, registry, events, poller });
  const smsService = new SmsService({ config, db, smsRegistry, events, smsPoller, hub });
  const shutdownController = new AbortController();
  const server = createApp({
    config,
    db,
    registry,
    smsRegistry,
    events,
    poller,
    smsPoller,
    hub,
    smsService,
    session,
    rateLimiter,
    shutdownSignal: shutdownController.signal,
  });

  const cleanupResources = () => {
    try { shutdownController.abort(); } catch {}
    try { poller.stop(); } catch {}
    try { smsPoller.stop(); } catch {}
    try { events.closeAll(); } catch {}
    try { rateLimiter.close?.(); } catch {}
    try { db.close(); } catch {}
  };

  return new Promise((resolve, reject) => {
    const onListenError = (err) => {
      cleanupResources();
      reject(err);
    };
    server.once('error', onListenError);
    server.listen(config.port, config.host, () => {
      server.removeListener('error', onListenError);
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      const isWildcardHost =
        config.host === '0.0.0.0' || config.host === '::' || config.host === '[::]';
      const boundHost = formatHostForUrl(config.host);
      const boundUrl = `http://${boundHost}:${port}`;
      const url = isWildcardHost ? `http://127.0.0.1:${port}` : boundUrl;

      poller.start();
      smsPoller.start();

      const refreshPools = () => {
        Promise.all([
          registry.checkAllHealth(true),
          registry.warmDomains(),
          smsRegistry.checkAllHealth(true),
          smsRegistry.warmCatalog(),
        ])
          .then(() => {
            events.publish(
              'providers.checked',
              {
                providers: registry.listProviders(),
                smsProviders: smsRegistry.listProviders(),
                poolSummary: buildPoolSummary(registry, smsRegistry),
              },
              { broadcast: true }
            );
          })
          .catch(() => {});
      };

      const shouldAutoWarm =
        overrides.autoWarm !== undefined ? Boolean(overrides.autoWarm) : config.dbPath !== ':memory:';

      let warmTimer = null;
      let pruneTimer = null;
      if (shouldAutoWarm) {
        // Warm domains, SMS catalog, and health checks without delaying startup
        refreshPools();
        warmTimer = setInterval(refreshPools, 3 * 60_000);
        warmTimer.unref();
      }
      if (config.dbPath !== ':memory:') {
        const retentionMs = config.retentionHours * 3_600_000;
        const runPrune = () => {
          try {
            db.pruneExpiredData({ retentionMs });
          } catch {
            // ignore background cleanup errors
          }
        };
        pruneTimer = setInterval(runPrune, 30 * 60_000);
        pruneTimer.unref();
      }

      let closePromise = null;
      const close = () => {
        if (closePromise) return closePromise;
        closePromise = (async () => {
          if (warmTimer) clearInterval(warmTimer);
          if (pruneTimer) clearInterval(pruneTimer);
          shutdownController.abort();
          poller.stop();
          smsPoller.stop();
          events.closeAll();
          rateLimiter.close?.();
          await new Promise((resolveClose) => {
            let done = false;
            let idleSweep = null;
            let forceCloseTimer = null;
            const finish = () => {
              if (done) return;
              done = true;
              if (idleSweep) clearInterval(idleSweep);
              if (forceCloseTimer) clearTimeout(forceCloseTimer);
              resolveClose();
            };
            server.close(finish);
            server.closeIdleConnections?.();
            idleSweep = setInterval(() => server.closeIdleConnections?.(), 25);
            idleSweep.unref?.();
            forceCloseTimer = setTimeout(() => {
              server.closeAllConnections?.();
            }, 300);
            forceCloseTimer.unref?.();
          });
          db.close();
        })();
        return closePromise;
      };

      resolve({
        config,
        db,
        registry,
        smsRegistry,
        events,
        poller,
        smsPoller,
        hub,
        smsService,
        session,
        rateLimiter,
        server,
        port,
        url,
        boundUrl,
        close,
      });
    });
  });
}

// Execute when run directly as CLI/server entry point
const isEntryPoint =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntryPoint) {
  startHub()
    .then((app) => {
      console.log('');
      console.log('  OTP Hub is live');
      if (app.config.host === '0.0.0.0' || app.config.host === '::') {
        console.log(`  Local URL       : ${app.url}`);
        console.log(`  Bound Address   : ${app.boundUrl}`);
      } else {
        console.log(`  Dashboard & API : ${app.url}`);
      }
      console.log(`  SQLite Store    : ${app.config.dbPath}`);
      console.log('  Press Ctrl+C to stop');
      console.log('');

      let shuttingDown = false;
      const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log('\nShutting down OTP Hub...');
        await app.close();
        process.exit(0);
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start OTP Hub:', err);
      process.exit(1);
    });
}
