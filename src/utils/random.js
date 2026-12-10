import crypto from 'node:crypto';

const FIRST_NAMES = [
  'alex', 'maya', 'jordan', 'claire', 'ethan', 'nora',
  'liam', 'chloe', 'lucas', 'sofia', 'owen', 'elena',
  'caleb', 'aria', 'miles', 'ruby', 'noah', 'emma',
  'leo', 'hazel', 'sam', 'iris', 'julian', 'lena',
];

const LAST_NAMES = [
  'carter', 'brooks', 'hayes', 'bennett', 'foster', 'reed',
  'parker', 'cole', 'morgan', 'price', 'ward', 'cooper',
  'ross', 'bailey', 'miller', 'turner', 'collins', 'stewart',
  'perry', 'barnes', 'fisher', 'murphy', 'hunter', 'ellis',
];

const ALNUM_LOWER = 'abcdefghijklmnopqrstuvwxyz0123456789';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*_-';

/**
 * Normalizes a requested email local-part prefix for broad provider compatibility.
 */
export function sanitizePrefix(prefix) {
  if (typeof prefix !== 'string') return '';
  const cleaned = prefix
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 24)
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned;
}

/**
 * Generates a realistic, natural-looking email local-part (e.g. alex.carter84).
 */
export function generateHumanPrefix({ allowDot = true } = {}) {
  const first = FIRST_NAMES[crypto.randomInt(FIRST_NAMES.length)];
  const last = LAST_NAMES[crypto.randomInt(LAST_NAMES.length)];
  const num = crypto.randomInt(10, 999);
  const sep = allowDot ? (crypto.randomInt(2) === 0 ? '.' : '') : '';
  return `${first}${sep}${last}${num}`.slice(0, 22);
}

/**
 * Generates a clean default email prefix.
 */
export function generatePrefix(options = {}) {
  return generateHumanPrefix(options);
}

/**
 * Generates a random alphanumeric string for fallback retries.
 */
export function generateRandomCode(len = 8) {
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += ALNUM_LOWER[crypto.randomInt(ALNUM_LOWER.length)];
  }
  return out;
}

/**
 * Generates a strong 16-character password for authenticated temp-mail providers.
 */
export function generatePassword() {
  const chars = [
    UPPER[crypto.randomInt(UPPER.length)],
    LOWER[crypto.randomInt(LOWER.length)],
    DIGITS[crypto.randomInt(DIGITS.length)],
    SYMBOLS[crypto.randomInt(SYMBOLS.length)],
  ];
  const all = UPPER + LOWER + DIGITS + SYMBOLS;
  for (let i = chars.length; i < 16; i += 1) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

export function generateId(prefix = '') {
  const hex = crypto.randomBytes(8).toString('hex');
  return prefix ? `${prefix}_${hex}` : hex;
}
