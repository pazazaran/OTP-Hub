import { decodeRfc2047 } from '../../utils/mime.js';

export class ProviderError extends Error {
  constructor(providerId, message, options = {}) {
    super(message);
    this.name = 'ProviderError';
    this.providerId = providerId;
    this.status = options.status ?? 0;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.rateLimited = Boolean(options.rateLimited || options.status === 429);
    this.blocked = Boolean(options.blocked);
    this.expired = Boolean(options.expired);
  }
}

/**
 * Parses headers like `"Acme Security" <no-reply@acme.com>` or `no-reply@acme.com`.
 */
export function parseAddressHeader(raw) {
  const decoded = decodeRfc2047(String(raw || '')).trim();
  if (!decoded) return { name: '', address: '' };

  const angleMatch = /^(?:"?([^"<]*?)"?\s*)?<([^>\s]+@[^>\s]+)>$/.exec(decoded);
  if (angleMatch) {
    return {
      name: (angleMatch[1] || '').trim(),
      address: angleMatch[2].trim(),
    };
  }

  const emailMatch = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(decoded);
  if (emailMatch) {
    const addr = emailMatch[1];
    const name = decoded.replace(addr, '').replace(/[<>"]/g, '').trim();
    return { name, address: addr };
  }

  return { name: '', address: decoded };
}
