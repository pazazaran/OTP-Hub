const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  copy: '©',
  reg: '®',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  trade: '™',
  deg: '°',
  bull: '•',
  middot: '·',
  colon: ':',
  semi: ';',
  comma: ',',
  plus: '+',
  period: '.',
  hyphen: '-',
  dash: '\u2010',
  lowbar: '_',
  underbar: '_',
  num: '#',
  excl: '!',
  quest: '?',
  equals: '=',
  ast: '*',
  midast: '*',
  percnt: '%',
  verbar: '|',
  vert: '|',
  verticalline: '|',
  bsol: '\\',
  dollar: '$',
  commat: '@',
  lsqb: '[',
  lbrack: '[',
  rsqb: ']',
  rbrack: ']',
  lcub: '{',
  lbrace: '{',
  rcub: '}',
  rbrace: '}',
  hat: '^',
  grave: '`',
  tab: '\t',
  newline: '\n',
  sol: '/',
  lpar: '(',
  rpar: ')',
};

function decodeBufferWithCharset(bytes, charset = 'utf-8') {
  const normalized = String(charset || 'utf-8').trim().toLowerCase();
  try {
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

/**
 * Decodes RFC 2047 MIME encoded-word headers (=?UTF-8?B?...?= / =?UTF-8?Q?...?=).
 */
export function decodeRfc2047(input) {
  if (!input || typeof input !== 'string') return '';
  // Collapse whitespace between adjacent encoded-words per RFC 2047 section 6.2
  const collapsed = input.replace(/\?=\s+=\?/g, '?==?');
  return collapsed.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (full, charset, encoding, payload) => {
    try {
      if (encoding.toUpperCase() === 'B') {
        const bytes = Buffer.from(payload, 'base64');
        return decodeBufferWithCharset(bytes, charset);
      }
      // Q-encoding: underscores represent spaces
      const withSpaces = payload.replace(/_/g, ' ');
      const bytes = decodeQuotedPrintableToBuffer(withSpaces);
      return decodeBufferWithCharset(bytes, charset);
    } catch {
      return full;
    }
  });
}

function decodeQuotedPrintableToBuffer(str) {
  const normalized = String(str).replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < normalized.length; i += 1) {
    if (normalized[i] === '=' && i + 2 < normalized.length && /^[0-9A-Fa-f]{2}$/.test(normalized.slice(i + 1, i + 3))) {
      bytes.push(parseInt(normalized.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = normalized.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else {
        const utf8 = Buffer.from(normalized[i], 'utf8');
        for (const b of utf8) bytes.push(b);
      }
    }
  }
  return Uint8Array.from(bytes);
}

export function decodeQuotedPrintable(str, charset = 'utf-8') {
  if (!str) return '';
  return decodeBufferWithCharset(decodeQuotedPrintableToBuffer(str), charset);
}

export function decodeBase64(str, charset = 'utf-8') {
  if (!str) return '';
  const cleaned = String(str).replace(/\s+/g, '');
  return decodeBufferWithCharset(Buffer.from(cleaned, 'base64'), charset);
}

function parseHeaders(headerText) {
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
  const headers = new Map();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers.set(name, value);
  }
  return headers;
}

function parseHeaderParam(headerVal, paramName) {
  if (!headerVal) return '';
  const re = new RegExp(`${paramName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^;\\s]+))`, 'i');
  const match = re.exec(headerVal);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function decodeBodyByTransferEncoding(body, transferEncoding, charset) {
  const enc = String(transferEncoding || '').trim().toLowerCase();
  if (enc === 'quoted-printable') return decodeQuotedPrintable(body, charset);
  if (enc === 'base64') return decodeBase64(body, charset);
  return body;
}

function splitMultipartBody(body, boundary) {
  const delim = `--${boundary}`;
  const lines = body.split(/\r?\n/);
  const parts = [];
  let current = null;

  for (const line of lines) {
    if (line.trimEnd() === `${delim}--`) {
      if (current) parts.push(current.join('\n'));
      current = null;
      break;
    }
    if (line.trimEnd() === delim) {
      if (current) parts.push(current.join('\n'));
      current = [];
      continue;
    }
    if (current) {
      current.push(line);
    }
  }
  if (current && current.length > 0) {
    parts.push(current.join('\n'));
  }
  return parts;
}

/**
 * Extracts text and html bodies from a raw RFC822 / MIME email message.
 */
export function extractBodyFromRawRfc822(raw) {
  if (!raw || typeof raw !== 'string') return { text: '', html: '' };

  const sepMatch = /\r?\n\r?\n/.exec(raw);
  if (!sepMatch) {
    return { text: raw.trim(), html: '' };
  }

  const headerPart = raw.slice(0, sepMatch.index);
  const bodyPart = raw.slice(sepMatch.index + sepMatch[0].length);
  const headers = parseHeaders(headerPart);

  const contentType = (headers.get('content-type') || 'text/plain').toLowerCase();
  const transferEncoding = headers.get('content-transfer-encoding') || '';
  const charset = parseHeaderParam(headers.get('content-type') || '', 'charset') || 'utf-8';

  if (contentType.startsWith('multipart/')) {
    const boundary = parseHeaderParam(headers.get('content-type') || '', 'boundary');
    if (!boundary) {
      return { text: bodyPart.trim(), html: '' };
    }
    const rawParts = splitMultipartBody(bodyPart, boundary);
    let text = '';
    let html = '';
    for (const part of rawParts) {
      const extracted = extractBodyFromRawRfc822(part);
      if (!text && extracted.text) text = extracted.text;
      if (!html && extracted.html) html = extracted.html;
    }
    return { text, html };
  }

  const disposition = (headers.get('content-disposition') || '').toLowerCase();
  if (disposition.startsWith('attachment')) {
    return { text: '', html: '' };
  }

  const decoded = decodeBodyByTransferEncoding(bodyPart, transferEncoding, charset).trim();
  if (contentType.includes('text/html')) {
    return { text: '', html: decoded };
  }
  if (contentType.includes('text/plain') || !headers.has('content-type')) {
    return { text: decoded, html: '' };
  }
  return { text: '', html: '' };
}

export function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1]?.toLowerCase() === 'x';
      const codePoint = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
      return full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function decodeHtmlEntitiesForInspection(str) {
  let out = String(str || '');
  for (let pass = 0; pass < 2 && out.includes('&'); pass += 1) {
    out = out
      .replace(/&#(?:x([0-9a-fA-F]+)|([0-9]+));?/gi, (full, hex, dec) => {
        const codePoint = parseInt(hex || dec, hex ? 16 : 10);
        if (!Number.isFinite(codePoint) || codePoint <= 0) {
          return codePoint === 0 ? '' : full;
        }
        if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
          return '\ufffd';
        }
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      })
      .replace(/&([a-zA-Z]+);/g, (full, name) => NAMED_ENTITIES[name.toLowerCase()] ?? full);
  }
  return out;
}

function toAsciiLower(str) {
  let hasUpper = false;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      hasUpper = true;
      break;
    }
  }
  if (!hasUpper) return str;
  return str.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

function stripCommentsLinear(html) {
  if (!html) return '';
  let pos = 0;
  let chunks = null;
  while (pos < html.length) {
    const start = html.indexOf('<!--', pos);
    if (start === -1) {
      if (!chunks) return html;
      if (pos < html.length) chunks.push(html.slice(pos));
      break;
    }
    if (!chunks) chunks = [];
    if (start > pos) chunks.push(html.slice(pos, start));
    const end = html.indexOf('-->', start + 4);
    if (end === -1) {
      break;
    }
    pos = end + 3;
  }
  return chunks ? chunks.join('') : html;
}

function findTagNameEnd(str, startIdx) {
  let j = startIdx;
  while (j < str.length && /[a-zA-Z0-9:-]/.test(str[j])) {
    j += 1;
  }
  return j;
}

function findClosingTag(lowerHtml, tagName, fromIdx) {
  const needle = `</${tagName}`;
  let searchPos = fromIdx;
  while (searchPos < lowerHtml.length) {
    const idx = lowerHtml.indexOf(needle, searchPos);
    if (idx === -1) return null;
    const afterName = idx + needle.length;
    const nextCh = lowerHtml[afterName];
    if (nextCh === '>' || nextCh === '/' || (nextCh !== undefined && /\s/.test(nextCh))) {
      const gtIdx = lowerHtml.indexOf('>', afterName);
      if (gtIdx === -1) return null;
      return { start: idx, end: gtIdx + 1 };
    }
    searchPos = afterName;
  }
  return null;
}

function stripElementsLinear(html, pairedTags, voidTags = new Set()) {
  if (!html) return '';
  const lower = toAsciiLower(html);
  const deadClosings = new Set();
  let pos = 0;
  let changed = false;
  const chunks = [];

  while (pos < html.length) {
    const ltIdx = html.indexOf('<', pos);
    if (ltIdx === -1) {
      if (pos < html.length) chunks.push(html.slice(pos));
      break;
    }
    if (ltIdx > pos) chunks.push(html.slice(pos, ltIdx));

    if (ltIdx + 1 >= html.length) {
      chunks.push('<');
      break;
    }

    const ch = html[ltIdx + 1];
    if (ch === '/') {
      const nameEnd = findTagNameEnd(lower, ltIdx + 2);
      const tagName = lower.slice(ltIdx + 2, nameEnd);
      if (tagName && (pairedTags.has(tagName) || voidTags.has(tagName))) {
        changed = true;
        const gtIdx = html.indexOf('>', nameEnd);
        if (gtIdx === -1) break;
        pos = gtIdx + 1;
        continue;
      }
      chunks.push('<');
      pos = ltIdx + 1;
      continue;
    }

    if (!/[a-z]/.test(lower[ltIdx + 1])) {
      chunks.push('<');
      pos = ltIdx + 1;
      continue;
    }

    const nameEnd = findTagNameEnd(lower, ltIdx + 1);
    const tagName = lower.slice(ltIdx + 1, nameEnd);
    const boundary = lower[nameEnd];
    if (boundary !== undefined && !/[\s/>]/.test(boundary)) {
      chunks.push('<');
      pos = ltIdx + 1;
      continue;
    }

    if (pairedTags.has(tagName)) {
      changed = true;
      const gtIdx = html.indexOf('>', nameEnd);
      if (gtIdx === -1) {
        break;
      }
      if (!deadClosings.has(tagName)) {
        const closing = findClosingTag(lower, tagName, gtIdx + 1);
        if (closing) {
          pos = closing.end;
          continue;
        }
        deadClosings.add(tagName);
      }
      pos = gtIdx + 1;
      continue;
    }

    if (voidTags.has(tagName)) {
      changed = true;
      const gtIdx = html.indexOf('>', nameEnd);
      if (gtIdx === -1) {
        break;
      }
      pos = gtIdx + 1;
      continue;
    }

    chunks.push('<');
    pos = ltIdx + 1;
  }

  return changed ? chunks.join('') : html;
}

/**
 * Converts HTML email markup into readable plain text.
 */
export function htmlToPlainText(html) {
  if (!html || typeof html !== 'string') return '';
  let out = stripCommentsLinear(html);
  out = stripElementsLinear(out, new Set(['head', 'style', 'script']));
  out = out
    .replace(/<br\s{0,8}\/?>/gi, '\n')
    .replace(/<hr\b[^<>]*>/gi, '\n---\n')
    .replace(/<\/(p|div|section|article|header|footer|tr|table|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li\b[^<>]*>/gi, '\n• ')
    .replace(/<\/li>/gi, '')
    .replace(/<td\b[^<>]*>/gi, ' ')
    .replace(/<[^<>]+>/g, '');

  out = decodeHtmlEntities(out);
  out = out
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return out;
}

const DANGEROUS_PAIRED_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'noscript',
  'xmp',
  'noembed',
  'noframes',
  'textarea',
  'title',
]);
const DANGEROUS_VOID_TAGS = new Set([
  'base',
  'form',
  'meta',
  'link',
  'plaintext',
  'set',
  'animate',
  'animatetransform',
  'animatecolor',
  'animatemotion',
]);
const DANGEROUS_ALL_TAGS = new Set([...DANGEROUS_PAIRED_TAGS, ...DANGEROUS_VOID_TAGS]);
const DANGEROUS_TAG_RE = new RegExp(`<(?:${[...DANGEROUS_ALL_TAGS].join('|')})\\b`, 'i');
const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
const URL_ATTRS = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'xlink:href',
  'poster',
  'background',
  'data',
  'codebase',
  'cite',
  'profile',
  'usemap',
  'longdesc',
]);

function stripCssCommentsLinear(css) {
  if (!css) return '';
  let pos = 0;
  let chunks = null;
  while (pos < css.length) {
    const start = css.indexOf('/*', pos);
    if (start === -1) {
      if (!chunks) return css;
      if (pos < css.length) chunks.push(css.slice(pos));
      break;
    }
    if (!chunks) chunks = [];
    if (start > pos) chunks.push(css.slice(pos, start));
    const end = css.indexOf('*/', start + 2);
    if (end === -1) break;
    pos = end + 2;
  }
  return chunks ? chunks.join('') : css;
}

function decodeCodePointSafe(codePoint) {
  if (!Number.isFinite(codePoint) || codePoint <= 0) return '';
  if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
    return '\ufffd';
  }
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return '\ufffd';
  }
}

function decodeCssEscapes(str) {
  if (!str || !str.includes('\\')) return str;
  return str.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n\f])/g, (full, hex, ch) => {
    if (hex !== undefined) {
      return decodeCodePointSafe(parseInt(hex, 16));
    }
    return ch;
  });
}

function decodeCssEscapesWithMap(raw) {
  if (!raw || !raw.includes('\\')) {
    return { decoded: raw, srcStart: null, srcEnd: null };
  }
  const len = raw.length;
  const srcStart = new Int32Array(len);
  const srcEnd = new Int32Array(len);
  const chunks = [];
  let decLen = 0;
  let last = 0;
  const re = /\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n\f])/g;
  let m;

  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) {
      for (let i = last; i < m.index; i += 1) {
        srcStart[decLen] = i;
        srcEnd[decLen] = i + 1;
        decLen += 1;
      }
      chunks.push(raw.slice(last, m.index));
    }

    const matchStart = m.index;
    const matchEnd = matchStart + m[0].length;
    const rep = m[1] !== undefined ? decodeCodePointSafe(parseInt(m[1], 16)) : m[2];

    for (let j = 0; j < rep.length; j += 1) {
      srcStart[decLen] = matchStart;
      srcEnd[decLen] = matchEnd;
      decLen += 1;
    }
    if (rep) chunks.push(rep);
    last = matchEnd;
  }

  if (last < len) {
    for (let i = last; i < len; i += 1) {
      srcStart[decLen] = i;
      srcEnd[decLen] = i + 1;
      decLen += 1;
    }
    chunks.push(raw.slice(last));
  }

  return { decoded: chunks.join(''), srcStart, srcEnd };
}

function isDangerousScheme(rawValue) {
  const decoded = decodeHtmlEntitiesForInspection(rawValue);
  const normalized = decoded.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (/^(?:javascript|vbscript):/.test(normalized)) return true;
  if (
    /^data:(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml)(?:[;,:]|$)/.test(
      normalized
    )
  ) {
    return true;
  }
  return false;
}

function buildCssParenMap(css) {
  const len = css.length;
  const map = new Int32Array(len);
  map.fill(-1);
  const stack = [];
  let inQuote = null;
  for (let i = 0; i < len; i += 1) {
    const ch = css[i];
    if (inQuote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === inQuote) inQuote = null;
    } else if (ch === '\\') {
      i += 1;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === '(') {
      stack.push(i);
    } else if (ch === ')') {
      if (stack.length > 0) {
        map[stack.pop()] = i;
      }
    }
  }
  return map;
}

function isIgnorableUrlCode(code) {
  return code <= 0x20 || code === 0x7f || code === 0x5c;
}

function appendLowerNormalized(buf, str, maxChars) {
  for (let j = 0; j < str.length && buf.length < maxChars; j += 1) {
    const code = str.charCodeAt(j);
    if (isIgnorableUrlCode(code)) continue;
    buf.push(code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : str[j]);
  }
}

function isDangerousCssUrlArg(raw, startIdx, endIdx) {
  let i = startIdx;
  while (i < endIdx) {
    const code = raw.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      i += 1;
    } else {
      break;
    }
  }
  if (i < endIdx && (raw[i] === '"' || raw[i] === "'")) {
    i += 1;
  }

  const maxChars = 48;
  const buf = [];
  while (i < endIdx && buf.length < maxChars) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < endIdx) {
      const next = raw[i + 1];
      if (next === '\r' || next === '\n' || next === '\f') {
        i += 2;
        if (next === '\r' && i < endIdx && raw[i] === '\n') i += 1;
        continue;
      }
      if (/[0-9a-fA-F]/.test(next)) {
        let hexEnd = i + 1;
        while (hexEnd < endIdx && hexEnd < i + 7 && /[0-9a-fA-F]/.test(raw[hexEnd])) {
          hexEnd += 1;
        }
        const cp = parseInt(raw.slice(i + 1, hexEnd), 16);
        if (hexEnd < endIdx) {
          const ws = raw[hexEnd];
          if (ws === '\r' && hexEnd + 1 < endIdx && raw[hexEnd + 1] === '\n') {
            hexEnd += 2;
          } else if (ws === ' ' || ws === '\t' || ws === '\r' || ws === '\n' || ws === '\f') {
            hexEnd += 1;
          }
        }
        appendLowerNormalized(buf, decodeCodePointSafe(cp), maxChars);
        i = hexEnd;
        continue;
      }
      appendLowerNormalized(buf, next, maxChars);
      i += 2;
      continue;
    }

    if (ch === '&' && i + 1 < endIdx) {
      if (raw[i + 1] === '#') {
        const isHex = raw[i + 2] === 'x' || raw[i + 2] === 'X';
        const digitStart = i + (isHex ? 3 : 2);
        let digitEnd = digitStart;
        while (
          digitEnd < endIdx &&
          (isHex ? /[0-9a-fA-F]/.test(raw[digitEnd]) : /[0-9]/.test(raw[digitEnd]))
        ) {
          digitEnd += 1;
        }
        if (digitEnd > digitStart) {
          const cp = parseInt(raw.slice(digitStart, digitEnd), isHex ? 16 : 10);
          if (digitEnd < endIdx && raw[digitEnd] === ';') digitEnd += 1;
          appendLowerNormalized(buf, decodeCodePointSafe(cp), maxChars);
          i = digitEnd;
          continue;
        }
      } else if (/[a-zA-Z]/.test(raw[i + 1])) {
        let nameEnd = i + 1;
        while (nameEnd < endIdx && nameEnd < i + 33 && /[a-zA-Z]/.test(raw[nameEnd])) {
          nameEnd += 1;
        }
        if (nameEnd < endIdx && raw[nameEnd] === ';') {
          const entity = NAMED_ENTITIES[raw.slice(i + 1, nameEnd).toLowerCase()];
          if (entity !== undefined) {
            appendLowerNormalized(buf, entity, maxChars);
            i = nameEnd + 1;
            continue;
          }
        }
      }
    }

    const code = raw.charCodeAt(i);
    if (!isIgnorableUrlCode(code)) {
      buf.push(code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : ch);
    }
    i += 1;
  }

  const normalized = buf.join('');
  return (
    /^(?:javascript|vbscript):/.test(normalized) ||
    /^data:(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml)(?:[;,:]|$)/.test(
      normalized
    )
  );
}

function sanitizeCssBody(cssText) {
  if (!cssText) return '';
  const raw = stripCssCommentsLinear(String(cssText));
  const { decoded, srcStart, srcEnd } = decodeCssEscapesWithMap(raw);
  const re = /\b(expression|url)\s*\(/gi;
  let m = re.exec(decoded);
  if (m === null) return raw;

  const closeParenMap = buildCssParenMap(raw);
  let chunks = null;
  let rawPos = 0;

  do {
    const rawMatchStart = srcStart ? srcStart[m.index] : m.index;
    if (rawMatchStart < rawPos) continue;

    const fnName = m[1].toLowerCase();
    const decOpenParenIdx = m.index + m[0].length - 1;
    const rawOpenParenIdx = srcStart ? srcStart[decOpenParenIdx] : decOpenParenIdx;
    const rawOpenParenEnd = srcEnd ? srcEnd[decOpenParenIdx] : decOpenParenIdx + 1;

    if (raw[rawOpenParenIdx] !== '(') {
      if (!chunks) chunks = [];
      if (rawMatchStart > rawPos) chunks.push(raw.slice(rawPos, rawMatchStart));
      chunks.push('none');
      rawPos = rawOpenParenEnd;
      continue;
    }

    const rawCloseParenIdx = closeParenMap[rawOpenParenIdx];
    if (rawCloseParenIdx === -1) {
      if (!chunks) chunks = [];
      if (rawMatchStart > rawPos) chunks.push(raw.slice(rawPos, rawMatchStart));
      chunks.push('none');
      rawPos = rawOpenParenIdx + 1;
      continue;
    }

    if (fnName === 'expression' || isDangerousCssUrlArg(raw, rawOpenParenIdx + 1, rawCloseParenIdx)) {
      if (!chunks) chunks = [];
      if (rawMatchStart > rawPos) chunks.push(raw.slice(rawPos, rawMatchStart));
      chunks.push('none');
      rawPos = rawCloseParenIdx + 1;
    }
  } while ((m = re.exec(decoded)) !== null);

  if (!chunks) return raw;
  if (rawPos < raw.length) chunks.push(raw.slice(rawPos));
  return chunks.join('');
}

function sanitizeStyleAttribute(rawStyle) {
  const decoded = decodeHtmlEntitiesForInspection(rawStyle).replace(/[\u0000-\u001f\u007f]+/g, ' ');
  const cleaned = sanitizeCssBody(decoded);
  const compact = decodeCssEscapes(cleaned).replace(/[\s\\]+/g, '').toLowerCase();
  if (
    compact.includes('javascript:') ||
    compact.includes('vbscript:') ||
    compact.includes('expression(') ||
    compact.includes('data:text/html') ||
    compact.includes('data:application/xhtml+xml') ||
    compact.includes('data:image/svg+xml') ||
    compact.includes('data:text/xml') ||
    compact.includes('data:application/xml')
  ) {
    return '';
  }
  return cleaned;
}

function parseTagAttributes(rawAttrs) {
  const attrs = [];
  let i = 0;
  const len = rawAttrs.length;
  let selfClosing = false;

  while (i < len) {
    while (i < len && (rawAttrs[i] === '/' || /\s/.test(rawAttrs[i]))) {
      if (rawAttrs[i] === '/' && i === len - 1) {
        selfClosing = true;
      }
      i += 1;
    }
    if (i >= len) break;

    const nameStart = i;
    while (i < len && rawAttrs[i] !== '=' && rawAttrs[i] !== '/' && !/\s/.test(rawAttrs[i])) {
      i += 1;
    }
    const name = rawAttrs.slice(nameStart, i);
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(rawAttrs[i])) i += 1;

    let hasEq = false;
    let value = '';
    if (i < len && rawAttrs[i] === '=') {
      hasEq = true;
      i += 1;
      while (i < len && /\s/.test(rawAttrs[i])) i += 1;

      if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i];
        i += 1;
        const valStart = i;
        while (i < len && rawAttrs[i] !== quote) i += 1;
        value = rawAttrs.slice(valStart, i);
        if (i < len && rawAttrs[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/\s/.test(rawAttrs[i])) i += 1;
        value = rawAttrs.slice(valStart, i);
      }
    }

    attrs.push({ name, hasEq, value });
  }

  return { attrs, selfClosing };
}

function sanitizeTagAttributes(html) {
  const lowerHtml = toAsciiLower(html);
  let pos = 0;
  const chunks = [];

  while (pos < html.length) {
    const ltIdx = html.indexOf('<', pos);
    if (ltIdx === -1) {
      if (pos < html.length) chunks.push(html.slice(pos));
      break;
    }
    if (ltIdx > pos) chunks.push(html.slice(pos, ltIdx));

    if (ltIdx + 1 >= html.length) {
      chunks.push('&lt;');
      break;
    }

    const next = html[ltIdx + 1];
    if (next === '!') {
      if (html.startsWith('<!--', ltIdx)) {
        const end = html.indexOf('-->', ltIdx + 4);
        if (end === -1) break;
        pos = end + 3;
        continue;
      }
      const gtIdx = html.indexOf('>', ltIdx + 2);
      if (gtIdx === -1) {
        chunks.push(html.slice(ltIdx).replace(/</g, '&lt;'));
        break;
      }
      pos = gtIdx + 1;
      continue;
    }

    if (next === '/') {
      const gtIdx = html.indexOf('>', ltIdx + 2);
      if (gtIdx === -1) {
        chunks.push(html.slice(ltIdx).replace(/</g, '&lt;'));
        break;
      }
      const nameEnd = findTagNameEnd(html, ltIdx + 2);
      const tagName = toAsciiLower(html.slice(ltIdx + 2, nameEnd));
      if (!tagName || DANGEROUS_ALL_TAGS.has(tagName)) {
        pos = gtIdx + 1;
        continue;
      }
      chunks.push(`</${tagName}>`);
      pos = gtIdx + 1;
      continue;
    }

    if (!/[a-zA-Z]/.test(next)) {
      chunks.push('&lt;');
      pos = ltIdx + 1;
      continue;
    }

    const nameEnd = findTagNameEnd(html, ltIdx + 1);
    const tagName = html.slice(ltIdx + 1, nameEnd);
    const lowerTag = toAsciiLower(tagName);
    const boundary = html[nameEnd];
    if (boundary !== undefined && !/[\s/>]/.test(boundary)) {
      chunks.push('&lt;');
      pos = ltIdx + 1;
      continue;
    }

    // Quote-aware forward scan for closing '>' of opening tag
    let k = nameEnd;
    let inQuote = null;
    while (k < html.length) {
      const ch = html[k];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        break;
      }
      k += 1;
    }

    if (k >= html.length) {
      if (!DANGEROUS_ALL_TAGS.has(lowerTag)) {
        chunks.push(html.slice(ltIdx).replace(/</g, '&lt;'));
      }
      break;
    }

    if (DANGEROUS_ALL_TAGS.has(lowerTag)) {
      pos = k + 1;
      continue;
    }

    if (nameEnd === k) {
      if (lowerTag === 'a') {
        chunks.push(`<${tagName} target="_blank" rel="noopener noreferrer">`);
      } else {
        chunks.push(`<${tagName}>`);
      }
      pos = k + 1;
    } else {
      const rawAttrs = html.slice(nameEnd, k);
      const { attrs, selfClosing } = parseTagAttributes(rawAttrs);
      const keptAttrs = [];

      for (const attr of attrs) {
        const lowerAttr = toAsciiLower(attr.name);
        if (!/^[a-z_:][a-z0-9_.:-]*$/.test(lowerAttr)) continue;
        if (lowerAttr === 'srcdoc') continue;
        if (attr.hasEq && /^on[a-z]+$/.test(lowerAttr)) continue;
        if (lowerTag === 'a' && (lowerAttr === 'target' || lowerAttr === 'rel')) continue;

        if (!attr.hasEq) {
          keptAttrs.push(attr.name);
          continue;
        }

        let val = attr.value;
        if (URL_ATTRS.has(lowerAttr) && isDangerousScheme(val)) {
          val = '#blocked';
        } else if (lowerAttr === 'style') {
          val = sanitizeStyleAttribute(val);
        }

        keptAttrs.push(
          `${attr.name}="${val.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`
        );
      }

      if (lowerTag === 'a') {
        keptAttrs.push('target="_blank"', 'rel="noopener noreferrer"');
      }

      const attrPart = keptAttrs.length > 0 ? ` ${keptAttrs.join(' ')}` : '';
      const closePart = selfClosing && HTML_VOID_TAGS.has(lowerTag) ? ' /' : '';
      chunks.push(`<${tagName}${attrPart}${closePart}>`);
      pos = k + 1;
    }

    if (lowerTag === 'style') {
      const closing = findClosingTag(lowerHtml, 'style', pos);
      if (closing) {
        const cssOut = sanitizeCssBody(html.slice(pos, closing.start)).replace(/</g, '\\3c ');
        if (cssOut) chunks.push(cssOut);
        chunks.push('</style>');
        pos = closing.end;
      } else {
        const cssOut = sanitizeCssBody(html.slice(pos)).replace(/</g, '\\3c ');
        if (cssOut) chunks.push(cssOut);
        chunks.push('</style>');
        pos = html.length;
      }
    }
  }

  return chunks.join('');
}

/**
 * Strips executable markup, event handlers, and dangerous URI schemes from HTML email bodies.
 */
export function sanitizeEmailHtml(html) {
  if (!html || typeof html !== 'string') return '';

  let clean = html;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = stripElementsLinear(clean, DANGEROUS_PAIRED_TAGS, DANGEROUS_VOID_TAGS);
    if (next === clean) break;
    clean = next;
  }

  clean = sanitizeTagAttributes(clean);
  if (DANGEROUS_TAG_RE.test(clean)) {
    for (let pass = 0; pass < 4; pass += 1) {
      const next = stripElementsLinear(clean, DANGEROUS_PAIRED_TAGS, DANGEROUS_VOID_TAGS);
      if (next === clean) break;
      clean = next;
    }
    clean = sanitizeTagAttributes(clean);
  }
  return clean;
}
