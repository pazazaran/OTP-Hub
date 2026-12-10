import { decodeHtmlEntities, htmlToPlainText } from '../utils/mime.js';

const OTP_KEYWORD_CORE =
  '(?:verification|security|login|sign[-\\s]?in|one[-\\s]?time|passcode|otp|2fa|two[-\\s]?factor|mfa|auth(?:entication)?|confirm(?:ation)?|verify|pin|secret|access|validation|recovery|c[oó]digo|verificaci[oó]n|seguridad|autenticaci[oó]n|v[eé]rification|s[eé]curit[eé]|connexion|best[aä]tigung(?:scode)?|sicherheitscode|verifizierungscode|einmalcode|verifica[cç][aã]o|seguran[cç]a|sicurezza)';
const OTP_KEYWORD_PHRASE = `(?:${OTP_KEYWORD_CORE}\\s+(?:code|pin|password|token|de\\s+verificaci[oó]n|de\\s+seguridad|de\\s+v[eé]rification|de\\s+s[eé]curit[eé]|de\\s+verifica[cç][aã]o)?|\\b(?:otp|passcode|2fa|pin|code|c[oó]digo)|(?:your|use|enter|input|type|tu|su|votre|ihr)\\s+(?:the\\s+)?(?:code|pin|passcode|otp|c[oó]digo))`;

const MAX_SUBJECT_CHARS = 16 * 1024;
const MAX_BODY_CHARS = 1024 * 1024;

const WEBOTP_RE = /(?:^|\s)@([a-z0-9.-]+\.[a-z]{2,})\s+#([A-Z0-9-]{4,10})\b/gi;

const CJK_OTP_RE =
  /(?:验证码|驗證碼|校验码|校驗碼|安全码|安全碼|动态码|動態碼|認証コード|確認コード|セキュリティコード|인증번호|인증코드|보안코드)\s*(?:为|為|是|:|：|=)?\s*[*(\["'`「【]{0,2}([A-Z]-\d{5,8}|\d{3}[-\s]\d{3}|\d{4,8})\b[*)"'`\]」】]{0,2}/gi;

const KEYWORD_BEFORE_RE = new RegExp(
  `\\b(${OTP_KEYWORD_PHRASE})\\b[^\\n]{0,40}?(?:(?:is|are|es|est|ist|é|[:=#-])\\s*|\\s+)[*(\["'\`「【]{0,2}([A-Z]-\\d{5,8}|\\d{3}[-\\s]\\d{3}|\\d{4}[-\\s]\\d{4}|\\d{4,8})\\b[*)"'\`\\]」】]{0,2}`,
  'gi'
);

const KEYWORD_ALNUM_RE = new RegExp(
  `\\b(${OTP_KEYWORD_PHRASE})(?:\\s*(?:is|are|es|est|ist|[:=#-])\\s*|\\s+)[*(\["'\`「【]{0,2}((?=[A-Z0-9]{5,8}\\b)(?=[A-Z0-9]{0,7}[A-Z])(?=[A-Z0-9]{0,7}\\d)[A-Z0-9]{5,8})\\b[*)"'\`\\]」】]{0,2}`,
  'g'
);

const KEYWORD_AFTER_RE = new RegExp(
  `\\b([A-Z]-\\d{5,8}|\\d{3}[-\\s]\\d{3}|\\d{4}[-\\s]\\d{4}|\\d{4,8})\\s+(?:is\\s+(?:your|the))\\s+(?:[A-Za-z0-9'&.-]+\\s+){0,3}${OTP_KEYWORD_CORE}(?:\\s+(?:code|pin|passcode|otp))?\\b`,
  'gi'
);

const SMS_USE_VERIFY_RE =
  /\b(?:use|enter|input)\s+[*(\["'`「【]{0,2}([A-Z]-\d{5,8}|\d{3}[-\s]\d{3}|\d{4}[-\s]\d{4}|\d{4,8})\b[*)"'`\]」】]{0,2}\s+(?:to\s+(?:verify|confirm|log\s*in|sign\s*in|authenticate|complete)|as\s+your\s+(?:verification|login|security|one-time)?\s*code)\b/gi;

const SMS_BRAND_CODE_RE =
  /\b(?:your\s+[A-Za-z0-9'.& -]{1,24}\s+code)\s*(?:is\s*:?|are|:|=)\s*[*(\["'`「【]{0,2}([A-Z]-\d{5,8}|\d{3}[-\s]\d{3}|\d{4}[-\s]\d{4}|\d{4,8})\b[*)"'`\]」】]{0,2}/gi;

const RECOVERY_CONTEXT_RE = /\b(?:recovery|backup|scratch|emergency|2fa|two[- ]factor|mfa)\s+(?:codes?|keys?|tokens?)\b/i;
const RECOVERY_CODE_RE = /\b([A-Za-z0-9]{4,5}(?:-[A-Za-z0-9]{4,5}){1,3})\b/g;
const TOTP_URI_RE = /\botpauth:\/\/(?:totp|hotp)\/[^\s<>"')]+/gi;

const KNOWN_SERVICE_BRANDS = {
  'github.com': 'GitHub',
  'google.com': 'Google',
  'discord.com': 'Discord',
  'stripe.com': 'Stripe',
  'openai.com': 'OpenAI',
  'anthropic.com': 'Anthropic',
  'amazon.com': 'Amazon',
  'amazonaws.com': 'AWS',
  'vercel.com': 'Vercel',
  'slack.com': 'Slack',
  'microsoft.com': 'Microsoft',
  'microsoftonline.com': 'Microsoft',
  'live.com': 'Microsoft',
  'apple.com': 'Apple',
  'paypal.com': 'PayPal',
  'cloudflare.com': 'Cloudflare',
  'linear.app': 'Linear',
  'notion.so': 'Notion',
  'makenotion.com': 'Notion',
  'supabase.com': 'Supabase',
  'supabase.io': 'Supabase',
  'x.com': 'X',
  'twitter.com': 'X',
  'facebookmail.com': 'Meta',
  'meta.com': 'Meta',
  'twitch.tv': 'Twitch',
  'figma.com': 'Figma',
  'redditmail.com': 'Reddit',
  'reddit.com': 'Reddit',
  'netlify.com': 'Netlify',
  'heroku.com': 'Heroku',
  'digitalocean.com': 'DigitalOcean',
  'coinbase.com': 'Coinbase',
  'binance.com': 'Binance',
  'wechat.com': 'WeChat',
};

const SUBJECT_START_RE = /^\s*(\d{4,8}|[A-Z]-\d{5,8}|\d{3}[-\s]\d{3})\s+is\s+your\b/i;
const SUBJECT_CODE_RE = /(?:code|otp|pin|passcode)\s*[:#\-\s]\s*(\d{4,8}|\d{3}[-\s]\d{3}|[A-Z]-\d{5,8})\b/i;
const AUTH_CONTEXT_RE = /\b(verify|verification|confirm|confirmation|login|sign\s*in|signin|code|otp|passcode|security|authenticate|2fa|mfa|one-time)\b/i;
const STANDALONE_LINE_RE = /^\s*(\d{4,8}|\d{3}[-\s]\d{3}|[A-Z]-\d{5,8})\s*$/;

const NEGATIVE_BEFORE_RE =
  /(?:[$€£¥₹]|©|copyright|since|\b(?:order|invoice|receipt|ticket|case|tracking|reference|ref|phone|tel|fax|ext|zip|postal|area\s+code|zip\s+code|postal\s+code|promo\s+code|coupon\s+code|discount\s+code|error\s+code|status\s+code|port|platform|member|acct|account\s+number|card\s+ending|year|ver|usd|eur|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december))\s*#?:?\s*$/i;
const NEGATIVE_AFTER_RE = /^\s*(?:px|pt|em|rem|%|kb|mb|gb|ms|usd|eur|dollars|items|users|\/\d{2}|-\d{2}-\d{2})\b/i;
const US_STATE_BEFORE_RE = /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s+$/;

const STATIC_EXT_RE = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|mp4|webm|mp3|wav)$/i;
const NEGATIVE_LINK_RE =
  /\b(?:unsubscribe|opt[-_]?out|email[-_]?preferences|manage[-_]?preferences|preferences|privacy[-_]?policy|privacy|terms(?:[-_]?of[-_]?(?:service|use))?|tos|cookie[-_]?policy|legal|help[-_]?center|support|contact[-_]?us|faq|feedback)\b/i;
const SOCIAL_HOSTS = new Set([
  'twitter.com',
  'www.twitter.com',
  'x.com',
  'www.x.com',
  'facebook.com',
  'www.facebook.com',
  'instagram.com',
  'www.instagram.com',
  'linkedin.com',
  'www.linkedin.com',
  'youtube.com',
  'www.youtube.com',
  'tiktok.com',
  'www.tiktok.com',
]);

function normalizeOtp(code) {
  return String(code).replace(/[\s-]+/g, '').toUpperCase();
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

function maskUrlsAndAddresses(input) {
  let out = String(input || '');
  if (out.includes('://')) {
    out = out.replace(/https?:\/\/[^\s<>"')]+/gi, (m) => ' '.repeat(m.length));
  }
  if (out.includes('@')) {
    out = out.replace(
      /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,128}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,16}\.[A-Za-z]{2,24}\b/g,
      (m) => ' '.repeat(m.length)
    );
  }
  if (out.includes('#')) {
    out = out.replace(/#[0-9a-fA-F]{3,8}\b/g, (m) => ' '.repeat(m.length));
  }
  return out;
}

function isFalsePositiveOtp(candidate, before, after, hasExplicitKeyword) {
  const trimmed = candidate.trim();
  const normalized = normalizeOtp(trimmed);

  if (normalized.length < 4 || normalized.length > 9) return true;

  // Phone numbers like 555-123-4567
  if (/^-\d{4}\b/.test(after) || /\b\d{3}-\s*$/.test(before)) return true;

  // Reject characters directly glued via slash/dot (dates, IPs, decimals) while allowing trailing sentence periods
  if (/(?:\d\.|\/)$/.test(before) || /^(?:\.\d|\/)/.test(after)) return true;

  // Currency / order / copyright / month / address / units
  if (NEGATIVE_BEFORE_RE.test(before)) return true;
  if (NEGATIVE_AFTER_RE.test(after)) return true;

  // US state + 5-digit ZIP code (e.g. "CA 94107")
  if (/^\d{5}$/.test(normalized) && US_STATE_BEFORE_RE.test(before)) return true;

  // Trailing '#' unless explicitly "code #" or WebOTP "@domain #"
  if (
    /#\s*$/.test(before) &&
    !/(?:code|pin|otp|passcode)\s*#\s*$/i.test(before) &&
    !/\@[a-z0-9.-]+\.[a-z]{2,}\s+#\s*$/i.test(before)
  ) {
    return true;
  }

  // Year guard (1900-2099): only allow if explicitly attached to OTP keyword and not inside a copyright/date context
  if (/^\d{4}$/.test(normalized)) {
    const num = Number(normalized);
    if (num >= 1900 && num <= 2099) {
      if (!hasExplicitKeyword) return true;
      if (/(?:©|copyright|since|\b20\d{2}\b|\b19\d{2}\b)/i.test(before.slice(-18))) return true;
    }
  }

  return false;
}

function addOtpCandidate(map, rawCode, confidence, reason, before, after, hasExplicitKeyword) {
  const code = String(rawCode || '').trim().replace(/\s+/g, ' ');
  if (!code) return;
  if (isFalsePositiveOtp(code, before, after, hasExplicitKeyword)) return;

  const normalized = normalizeOtp(code);
  const existing = map.get(normalized);
  if (!existing || confidence > existing.confidence) {
    map.set(normalized, {
      code,
      normalized,
      confidence,
      reason,
    });
  }
}

function collectRegexMatches(regex, masked, groupIndex, score, reason, map) {
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(masked)) !== null) {
    const code = match[groupIndex];
    if (!code) continue;
    const codeOffset = groupIndex === 1 && match[0].startsWith(code)
      ? match.index
      : match.index + match[0].lastIndexOf(code);
    const before = masked.slice(Math.max(0, codeOffset - 45), codeOffset);
    const after = masked.slice(codeOffset + code.length, codeOffset + code.length + 25);
    addOtpCandidate(map, code, score, reason, before, after, true);
  }
}

function scanTextForOtps(text, baseScore, map, allowAlnum = true) {
  // Check WICG WebOTP before masking @domains
  if (text.includes('#') && text.includes('@')) {
    collectRegexMatches(WEBOTP_RE, text, 2, baseScore + 1, 'webotp', map);
  }

  const masked = maskUrlsAndAddresses(text);

  collectRegexMatches(KEYWORD_BEFORE_RE, masked, 2, baseScore, 'keyword_before', map);
  collectRegexMatches(CJK_OTP_RE, masked, 1, baseScore, 'cjk_keyword', map);
  if (allowAlnum) {
    collectRegexMatches(KEYWORD_ALNUM_RE, masked, 2, baseScore - 1, 'keyword_alnum', map);
  }
  collectRegexMatches(SMS_USE_VERIFY_RE, masked, 1, baseScore - 2, 'sms_use_verify', map);
  collectRegexMatches(KEYWORD_AFTER_RE, masked, 1, baseScore - 3, 'keyword_after', map);
  collectRegexMatches(SMS_BRAND_CODE_RE, masked, 1, baseScore - 4, 'sms_brand_code', map);
}

function extractRecoveryCodes(combinedText) {
  if (!combinedText || !RECOVERY_CONTEXT_RE.test(combinedText)) return [];
  const seen = new Set();
  const masked = maskUrlsAndAddresses(combinedText);
  RECOVERY_CODE_RE.lastIndex = 0;
  let m;
  while ((m = RECOVERY_CODE_RE.exec(masked)) !== null) {
    const code = m[1];
    // Skip dates/phone-like sequences if all digits and starts with 19xx/20xx
    if (/^(?:19|20)\d{2}-/.test(code)) continue;
    seen.add(code);
    if (seen.size >= 16) break;
  }
  return Array.from(seen);
}

function extractTotpUris(combinedText) {
  if (!combinedText || !combinedText.toLowerCase().includes('otpauth://')) return [];
  const seen = new Set();
  TOTP_URI_RE.lastIndex = 0;
  let m;
  while ((m = TOTP_URI_RE.exec(combinedText)) !== null) {
    seen.add(decodeHtmlEntities(m[0].trim()));
    if (seen.size >= 5) break;
  }
  return Array.from(seen);
}

export function detectServiceName({ fromAddress = '', fromName = '', subject = '' } = {}) {
  const addr = String(fromAddress || '').trim().toLowerCase();
  const atIdx = addr.lastIndexOf('@');
  if (atIdx !== -1) {
    const host = addr.slice(atIdx + 1).replace(/>+$/, '');
    const parts = host.split('.').filter(Boolean);
    for (let i = 0; i < parts.length - 1; i += 1) {
      const candidate = parts.slice(i).join('.');
      if (KNOWN_SERVICE_BRANDS[candidate]) {
        return KNOWN_SERVICE_BRANDS[candidate];
      }
    }
    const genericSub = new Set(['mail', 'email', 'notify', 'notifications', 'auth', 'accounts', 'account', 'noreply', 'no-reply', 'support', 'security', 'team', 'info', 'news', 'updates', 'mg', 'em', 'send', 'bounce', 'post']);
    const meaningful = parts.slice(0, -1).filter((p) => !genericSub.has(p));
    const chosen = meaningful[meaningful.length - 1] || (parts.length >= 2 ? parts[parts.length - 2] : '');
    if (chosen && chosen.length >= 2 && !['gmail', 'outlook', 'yahoo', 'proton'].includes(chosen)) {
      return chosen.charAt(0).toUpperCase() + chosen.slice(1);
    }
  }

  const cleanName = String(fromName || '')
    .replace(/\b(?:team|support|security|notifications?|no-?reply|verify|verification|auth)\b/gi, '')
    .replace(/[^A-Za-z0-9.& -]/g, '')
    .trim();
  if (cleanName.length >= 2 && cleanName.length <= 28) {
    return cleanName;
  }

  const subMatch = /\b(?:your|from|for|welcome to)\s+([A-Z][A-Za-z0-9.&-]{1,20})\b/.exec(String(subject || ''));
  if (subMatch && !['Verification', 'Security', 'Login', 'Account', 'Code'].includes(subMatch[1])) {
    return subMatch[1];
  }

  return null;
}

export function countTrackingPixels(html) {
  if (!html || typeof html !== 'string') return 0;
  let count = 0;
  const imgRe = /<img\b([^<>]*)>/gi;
  let m;
  while ((m = imgRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const hasTinyDim =
      (/\bwidth\s*=\s*["']?\s*[01](?:px)?\s*["']?/i.test(attrs) &&
        /\bheight\s*=\s*["']?\s*[01](?:px)?\s*["']?/i.test(attrs)) ||
      /display\s*:\s*none/i.test(attrs) ||
      /visibility\s*:\s*hidden/i.test(attrs);
    const hasPixelPath = /\bsrc\s*=\s*["'][^"']*(?:\/pixel|\/beacon|\/track\/open|\/open\.gif|email\.mg\.)/i.test(attrs);
    if (hasTinyDim || hasPixelPath) {
      count += 1;
    }
  }
  return count;
}

function cleanExtractedUrl(rawUrl) {
  let url = decodeHtmlEntities(String(rawUrl || '').trim());
  // Strip common trailing punctuation from plain-text URLs
  while (/[.,;!?'"\]]$/.test(url)) {
    url = url.slice(0, -1);
  }
  // Strip unmatched trailing ')'
  while (url.endsWith(')')) {
    const opens = (url.match(/\(/g) || []).length;
    const closes = (url.match(/\)/g) || []).length;
    if (closes > opens) {
      url = url.slice(0, -1);
    } else {
      break;
    }
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (STATIC_EXT_RE.test(parsed.pathname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function classifyAndScoreLink(parsedUrl, anchorLabel = '', isStyledButton = false) {
  const full = parsedUrl.href;
  const host = parsedUrl.hostname.toLowerCase();
  const pathAndQuery = `${parsedUrl.pathname}${parsedUrl.search}`.toLowerCase();
  const label = String(anchorLabel || '').trim();
  const combined = `${pathAndQuery} ${label.toLowerCase()}`;

  // Tracking pixel or tiny beacon heuristics
  if (/\/(?:pixel|beacon|open|track\/open)\b/i.test(parsedUrl.pathname)) {
    return { category: 'ignore', confidence: 0 };
  }

  if (NEGATIVE_LINK_RE.test(combined)) {
    return { category: 'utility', confidence: 15 };
  }

  const hasTokenParam = /[?&](?:token|code|key|otp|hash|sig|secret|ticket|magic|confirmation_token|verify_token)=/i.test(
    parsedUrl.search
  );

  if (SOCIAL_HOSTS.has(host) && !/\b(?:verify|confirm|auth|oauth|login|token=)\b/i.test(pathAndQuery)) {
    return { category: 'social', confidence: 10 };
  }

  let category = 'link';
  let confidence = 35;

  if (/\b(?:verify|verification|confirm|confirmation|activate|activation|validate|email[-_]?confirm|confirm[-_]?email)\b/i.test(combined)) {
    category = 'verify';
    confidence = 86;
  } else if (/\b(?:magic|sign[-_]?in|log[-_]?in|auth|oauth|sso|authenticate)\b/i.test(combined)) {
    category = 'login';
    confidence = 83;
  } else if (/\b(?:reset|password|recover|recovery|forgot)\b/i.test(combined)) {
    category = 'reset';
    confidence = 83;
  } else if (/\b(?:accept|invite|invitation)\b/i.test(combined)) {
    category = 'invite';
    confidence = 78;
  } else if (hasTokenParam) {
    category = 'verify';
    confidence = 72;
  }

  if (hasTokenParam && confidence >= 72) {
    confidence += 8;
  }
  if (isStyledButton && confidence >= 60) {
    confidence += 6;
  }
  // Slightly prefer links with meaningful label text over bare URLs
  if (label && label.length >= 4 && label.length <= 50 && !label.startsWith('http') && confidence >= 60) {
    confidence += 3;
  }

  // Root-only URLs without path/query and without strong label shouldn't count as action links
  if (parsedUrl.pathname === '/' && !parsedUrl.search && category !== 'link' && !isStyledButton) {
    confidence = Math.min(confidence, 55);
  }

  return {
    category,
    confidence: Math.min(100, confidence),
  };
}

function extractLinksFromSources(rawText, rawHtml) {
  const linkMap = new Map();

  const registerLink = (rawUrl, rawLabel = '', isStyledButton = false) => {
    const parsed = cleanExtractedUrl(rawUrl);
    if (!parsed) return;

    const cleanLabel = rawLabel
      ? htmlToPlainText(rawLabel).replace(/\s+/g, ' ').trim().slice(0, 80)
      : '';
    const { category, confidence } = classifyAndScoreLink(parsed, cleanLabel, isStyledButton);
    if (category === 'ignore') return;

    const existing = linkMap.get(parsed.href);
    if (!existing || confidence > existing.confidence || (!existing.label && cleanLabel)) {
      linkMap.set(parsed.href, {
        url: parsed.href,
        label: cleanLabel || existing?.label || parsed.hostname,
        host: parsed.hostname,
        category,
        confidence: Math.max(confidence, existing?.confidence || 0),
      });
    }
  };

  if (rawHtml) {
    const lowerHtml = toAsciiLower(rawHtml);
    let pos = 0;
    while (pos < rawHtml.length) {
      const openIdx = lowerHtml.indexOf('<a', pos);
      if (openIdx === -1) break;
      const nextCh = lowerHtml[openIdx + 2];
      if (nextCh !== undefined && !/[\s/>]/.test(nextCh)) {
        pos = openIdx + 2;
        continue;
      }
      const gtIdx = rawHtml.indexOf('>', openIdx + 2);
      if (gtIdx === -1) break;
      const closeIdx = lowerHtml.indexOf('</a>', gtIdx + 1);
      if (closeIdx === -1) break;

      const tagAttrs = rawHtml.slice(openIdx + 2, gtIdx);
      const inner = rawHtml.slice(gtIdx + 1, closeIdx);
      pos = closeIdx + 4;

      const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tagAttrs);
      if (!hrefMatch) continue;
      const href = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '';
      const isPixelImg = /<img\b[^<>]*(?:width\s*=\s*["']?1["']?|height\s*=\s*["']?1["']?)/i.test(inner);
      if (isPixelImg && !htmlToPlainText(inner).trim()) continue;
      const isStyledButton = /(?:background(?:-color)?\s*:|btn|button|role\s*=\s*["']button["'])/i.test(tagAttrs);
      registerLink(href, inner, isStyledButton);
    }
  }

  if (rawText) {
    const urlRe = /\bhttps?:\/\/[^\s<>"')]+(?:\([^\s<>"')]*\)[^\s<>"')]*)?/gi;
    let m;
    while ((m = urlRe.exec(rawText)) !== null) {
      registerLink(m[0], '', false);
    }
  }

  const allLinks = Array.from(linkMap.values())
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 30);

  const actionLinks = allLinks
    .filter((item) => item.confidence >= 60)
    .slice(0, 10);

  return {
    primaryLink: actionLinks[0]?.url || null,
    actionLinks,
    allLinks,
  };
}

/**
 * Extracts OTP codes and verification/action links from an email's subject, text, and HTML.
 */
export function extractArtifacts({ subject = '', text = '', html = '', fromAddress = '', fromName = '' } = {}) {
  const cleanSubject = String(subject || '').trim().slice(0, MAX_SUBJECT_CHARS);
  const cleanText = String(text || '').trim().slice(0, MAX_BODY_CHARS);
  const cleanHtml = String(html || '').slice(0, MAX_BODY_CHARS);
  const htmlPlain = cleanHtml ? htmlToPlainText(cleanHtml) : '';

  const otpMap = new Map();

  // 1. Scan subject with high priority
  if (cleanSubject) {
    const subStart = SUBJECT_START_RE.exec(cleanSubject);
    if (subStart) {
      addOtpCandidate(
        otpMap,
        subStart[1],
        96,
        'subject_prefix',
        '',
        cleanSubject.slice(subStart[0].length),
        true
      );
    }
    const subCode = SUBJECT_CODE_RE.exec(cleanSubject);
    if (subCode) {
      const idx = subCode.index + subCode[0].lastIndexOf(subCode[1]);
      addOtpCandidate(
        otpMap,
        subCode[1],
        95,
        'subject_keyword',
        cleanSubject.slice(0, idx),
        cleanSubject.slice(idx + subCode[1].length),
        true
      );
    }
    scanTextForOtps(cleanSubject, 97, otpMap, true);
  }

  // 2. Scan plain text & HTML-converted text
  if (cleanText) {
    scanTextForOtps(cleanText, 98, otpMap, true);
  }
  if (htmlPlain) {
    scanTextForOtps(htmlPlain, 96, otpMap, true);
  }

  // 3. Standalone isolated line fallback when email has authentication context
  const combinedText = [cleanSubject, cleanText, htmlPlain].filter(Boolean).join('\n');
  if (AUTH_CONTEXT_RE.test(combinedText)) {
    const sources = [cleanText, htmlPlain].filter(Boolean);
    for (const src of sources) {
      const lines = src.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        const m = STANDALONE_LINE_RE.exec(line);
        if (m) {
          const prevLine = lines[i - 1] || '';
          const nextLine = lines[i + 1] || '';
          addOtpCandidate(otpMap, m[1], 78, 'standalone_line', prevLine, nextLine, false);
        }
      }
    }
  }

  const otpCodes = Array.from(otpMap.values()).sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    const aLen = a.normalized.length === 6 ? 1 : 0;
    const bLen = b.normalized.length === 6 ? 1 : 0;
    return bLen - aLen;
  });

  // Extract links from both plain text (raw text + html plain fallback) and HTML
  const linkSourceText = [cleanText, htmlPlain].filter(Boolean).join('\n');
  const { primaryLink, actionLinks, allLinks } = extractLinksFromSources(linkSourceText, cleanHtml);
  const recoveryCodes = extractRecoveryCodes(combinedText);
  const totpUris = extractTotpUris(combinedText);
  const serviceName = detectServiceName({ fromAddress, fromName, subject: cleanSubject });
  const trackerCount = countTrackingPixels(cleanHtml);

  return {
    primaryOtp: otpCodes[0]?.code || null,
    otpCodes,
    primaryLink,
    actionLinks,
    allLinks,
    recoveryCodes,
    totpUris,
    serviceName,
    trackerCount,
  };
}
