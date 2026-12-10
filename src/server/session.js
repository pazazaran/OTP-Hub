import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'tmh_sid';
const SESSION_ID_RE = /^ses_[a-f0-9]{16,64}$/;
const SIG_HEX_RE = /^[a-f0-9]{64}$/;

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function isHttpsRequest(req, config = {}) {
  if (req?.socket?.encrypted) return true;
  if (config?.trustProxy) {
    const proto = String(req?.headers?.['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

export function signSessionId(sessionId, secret) {
  const sigHex = crypto.createHmac('sha256', secret).update(sessionId).digest('hex');
  return `${sessionId}.${sigHex}`;
}

export function verifySessionToken(token, secret) {
  if (typeof token !== 'string' || !secret) return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 200) return null;
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf('.')) return null;

  const sessionId = trimmed.slice(0, dotIdx);
  const sigHex = trimmed.slice(dotIdx + 1).toLowerCase();
  if (!SESSION_ID_RE.test(sessionId) || !SIG_HEX_RE.test(sigHex)) return null;

  const expectedHex = crypto.createHmac('sha256', secret).update(sessionId).digest('hex');
  const providedBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  return { sessionId, token: `${sessionId}.${expectedHex}` };
}

export function buildSessionCookie(token, req, config = {}) {
  const securePart = isHttpsRequest(req, config) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax${securePart}`;
}

export function appendSetCookie(res, cookieValue) {
  const existing = res.getHeader('set-cookie');
  if (!existing) {
    res.setHeader('set-cookie', cookieValue);
  } else if (Array.isArray(existing)) {
    res.setHeader('set-cookie', [...existing, cookieValue]);
  } else {
    res.setHeader('set-cookie', [String(existing), cookieValue]);
  }
}

export function createSessionManager({ config = {}, db, secret = null, trustProxy = null } = {}) {
  const effectiveConfig = {
    ...config,
    trustProxy: trustProxy !== null && trustProxy !== undefined ? Boolean(trustProxy) : Boolean(config.trustProxy),
  };
  let cachedSecret = config.sessionSecret || secret || null;

  function getSecret() {
    if (cachedSecret) return cachedSecret;
    if (config.sessionSecret) {
      cachedSecret = String(config.sessionSecret);
      return cachedSecret;
    }
    if (db && typeof db.getOrCreateSessionSecret === 'function') {
      cachedSecret = db.getOrCreateSessionSecret();
      return cachedSecret;
    }
    cachedSecret = crypto.randomBytes(32).toString('hex');
    return cachedSecret;
  }

  function extractCandidates(req) {
    const candidates = [];
    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string') {
      const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (m?.[1]) candidates.push({ source: 'header', raw: m[1].trim() });
    }
    const headerToken = req?.headers?.['x-session-token'];
    if (typeof headerToken === 'string' && headerToken.trim()) {
      candidates.push({ source: 'header', raw: headerToken.trim() });
    } else if (Array.isArray(headerToken) && headerToken[0]) {
      candidates.push({ source: 'header', raw: String(headerToken[0]).trim() });
    }
    const cookies = parseCookies(req?.headers?.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      candidates.push({ source: 'cookie', raw: cookies[SESSION_COOKIE_NAME] });
    }
    return candidates;
  }

  function resolve(req) {
    const currentSecret = getSecret();
    for (const candidate of extractCandidates(req)) {
      const verified = verifySessionToken(candidate.raw, currentSecret);
      if (verified) {
        return {
          sessionId: verified.sessionId,
          sessionToken: verified.token,
          created: false,
          source: candidate.source,
        };
      }
    }
    return null;
  }

  function ensure(req, res, { setCookie = true } = {}) {
    const existing = resolve(req);
    if (existing) {
      if (setCookie && res && existing.source !== 'cookie') {
        const cookies = parseCookies(req?.headers?.cookie);
        if (!verifySessionToken(cookies[SESSION_COOKIE_NAME], getSecret())) {
          appendSetCookie(res, buildSessionCookie(existing.sessionToken, req, effectiveConfig));
        }
      }
      return existing;
    }

    const sessionId = `ses_${crypto.randomBytes(16).toString('hex')}`;
    const sessionToken = signSessionId(sessionId, getSecret());
    if (setCookie && res) {
      appendSetCookie(res, buildSessionCookie(sessionToken, req, effectiveConfig));
    }
    return {
      sessionId,
      sessionToken,
      created: true,
      source: 'minted',
    };
  }

  function importToken(rawToken, req, res) {
    const verified = verifySessionToken(rawToken, getSecret());
    if (!verified) return null;
    if (res) {
      appendSetCookie(res, buildSessionCookie(verified.token, req, effectiveConfig));
    }
    return {
      sessionId: verified.sessionId,
      sessionToken: verified.token,
      imported: true,
    };
  }

  return {
    getSecret,
    resolve,
    ensure,
    importToken,
  };
}
