import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRateLimiter } from './rate-limit.js';
import { writeCompressedResponse } from './respond.js';
import { handleApiRoute, sendError } from './routes.js';
import { createSessionManager, isHttpsRequest } from './session.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "frame-src 'self' about: data:",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

function applySecurityHeaders(req, res, config = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP_DIRECTIVES);
  if (isHttpsRequest(req, config)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

export function isAllowedCorsOrigin(req, origin, config = {}) {
  if (!origin || origin === 'null') return false;
  const normalizedOrigin = origin.replace(/\/+$/, '');
  if (Array.isArray(config.corsOrigins) && config.corsOrigins.includes(normalizedOrigin)) {
    return true;
  }
  const host = req.headers.host;
  if (!host) return false;
  const proto = isHttpsRequest(req, config) ? 'https' : 'http';
  return normalizedOrigin === `${proto}://${host}`;
}

function applyCorsHeaders(req, res, config = {}) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && isAllowedCorsOrigin(req, origin, config)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Session-Token');
  }
}

async function fileExists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function serveStaticFile(req, res, publicDir, requestPathname, session) {
  const relPath = requestPathname === '/' ? 'index.html' : requestPathname.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(publicDir);
  const resolvedFile = path.resolve(resolvedRoot, relPath);

  if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(resolvedRoot + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(resolvedFile);
    if (!stat.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    if (requestPathname === '/' && req.method === 'GET' && session) {
      session.ensure(req, res);
    }

    const ext = path.extname(resolvedFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = await fs.readFile(resolvedFile);
    writeCompressedResponse(
      req,
      res,
      200,
      {
        'content-type': contentType,
        'cache-control': 'no-cache',
      },
      content
    );
  } catch (err) {
    if (err?.code === 'ENOENT') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Failed to read static asset');
  }
}

export function createApp(ctx) {
  const session = ctx.session || createSessionManager({ config: ctx.config, db: ctx.db });
  const rateLimiter =
    ctx.rateLimiter ||
    createRateLimiter(ctx.config?.rateLimit, {
      trustProxy: ctx.config?.trustProxy,
      proxyMode: ctx.config?.proxyMode,
      trustProxyHops: ctx.config?.trustProxyHops,
    });
  const appCtx = ctx.session && ctx.rateLimiter ? ctx : { ...ctx, session, rateLimiter };

  const server = http.createServer(async (req, res) => {
    try {
      applySecurityHeaders(req, res, appCtx.config);
      applyCorsHeaders(req, res, appCtx.config);

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      let urlObj;
      try {
        const rawHost = String(appCtx.config?.host || '127.0.0.1').trim() || '127.0.0.1';
        const fallbackHost = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
        const fallbackPort = req.socket?.localPort || appCtx.config?.port || 80;
        const hostHeader = req.headers.host || `${fallbackHost}:${fallbackPort}`;
        urlObj = new URL(req.url || '/', `http://${hostHeader}`);
      } catch {
        sendError(res, 400, 'Malformed request URL');
        return;
      }

      if (urlObj.pathname.startsWith('/api/')) {
        await handleApiRoute(req, res, urlObj, appCtx);
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'Method not allowed');
        return;
      }

      if (urlObj.pathname === '/favicon.ico') {
        const resolvedRoot = path.resolve(appCtx.config.publicDir);
        if (await fileExists(path.join(resolvedRoot, 'favicon.ico'))) {
          await serveStaticFile(req, res, appCtx.config.publicDir, '/favicon.ico', session);
          return;
        }
        if (await fileExists(path.join(resolvedRoot, 'favicon.svg'))) {
          await serveStaticFile(req, res, appCtx.config.publicDir, '/favicon.svg', session);
          return;
        }
        res.writeHead(204);
        res.end();
        return;
      }

      await serveStaticFile(req, res, appCtx.config.publicDir, urlObj.pathname, session);
    } catch (err) {
      if (!res.writableEnded && !res.headersSent) {
        const isProd = process.env.NODE_ENV === 'production';
        if (isProd) console.error('Unhandled request error:', err);
        sendError(res, 500, isProd ? 'Internal server error' : err?.message || 'Internal server error');
      } else if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
  });

  return server;
}
