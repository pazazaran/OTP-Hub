import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeBase64,
  decodeQuotedPrintable,
  decodeRfc2047,
  extractBodyFromRawRfc822,
  htmlToPlainText,
  sanitizeEmailHtml,
} from '../../src/utils/mime.js';

describe('MIME & HTML Utilities', () => {
  it('decodes RFC 2047 Base64 and Quoted-Printable headers', () => {
    const b64 = decodeRfc2047('=?UTF-8?B?VmVyaWZ5IHlvdXIgYWNjb3VudA==?=');
    assert.equal(b64, 'Verify your account');

    const qp = decodeRfc2047('=?UTF-8?Q?Acme_Security_=E2=9C=85?= =?UTF-8?Q?_Alert?=');
    assert.equal(qp, 'Acme Security ✅ Alert');
  });

  it('decodes quoted-printable strings with soft line breaks and UTF-8 bytes', () => {
    const decoded = decodeQuotedPrintable('Your code is =\r\n492817 =F0=9F=94=90');
    assert.equal(decoded, 'Your code is 492817 🔐');
  });

  it('decodes base64 body payloads', () => {
    const encoded = Buffer.from('Login code: 771122', 'utf8').toString('base64');
    assert.equal(decodeBase64(encoded), 'Login code: 771122');
  });

  it('extracts text and html parts from multipart/alternative RFC822 messages', () => {
    const raw = [
      'From: Security <sec@example.com>',
      'Subject: Login OTP',
      'Content-Type: multipart/alternative; boundary="bndry_123"',
      '',
      '--bndry_123',
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Your OTP is 884210=2E',
      '--bndry_123',
      'Content-Type: text/html; charset="utf-8"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('<p>Your OTP is <b>884210</b>.</p>', 'utf8').toString('base64'),
      '--bndry_123--',
    ].join('\r\n');

    const extracted = extractBodyFromRawRfc822(raw);
    assert.equal(extracted.text, 'Your OTP is 884210.');
    assert.equal(extracted.html, '<p>Your OTP is <b>884210</b>.</p>');
  });

  it('converts HTML markup into clean plain text', () => {
    const text = htmlToPlainText(
      '<style>.x{color:red}</style><h1>Verify</h1><p>Code: <b>123456</b> &amp; ready<br>Thanks!</p>'
    );
    assert.equal(text, 'Verify\nCode: 123456 & ready\nThanks!');
  });

  it('sanitizes dangerous scripts, handlers, and javascript: links while hardening anchors', () => {
    const dirty = `
      <script>alert("xss")</script>
      <iframe src="https://evil.test"></iframe>
      <img src="x" onerror="alert(1)">
      <a href="javascript:alert(2)" onclick="steal()">Bad</a>
      <a href="https://auth.example.com/verify?t=1">Verify</a>
    `;
    const clean = sanitizeEmailHtml(dirty);
    assert.equal(clean.includes('<script'), false);
    assert.equal(clean.includes('<iframe'), false);
    assert.equal(/onerror\s*=/i.test(clean), false);
    assert.equal(/onclick\s*=/i.test(clean), false);
    assert.equal(/javascript:/i.test(clean), false);
    assert.ok(clean.includes('href="https://auth.example.com/verify?t=1"'));
    assert.ok(clean.includes('rel="noopener noreferrer"'));
  });

  it('neutralizes slash/tab/quote/entity-obfuscated XSS vectors while preserving data-onerror="safe"', () => {
    const vectors = [
      '<svg/onload=alert(1)>',
      '<img/onerror=alert(1)>',
      '<img src="x"/onerror=alert(1)>',
      '<img src="x"onerror="alert(1)">',
      '<body\tonload=alert(1)>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<div srcdoc="xss">ok</div>',
      '<script>alert(1)',
      '<<script>script>alert(1)</script>',
      '<a href="&#106;avascript:alert(1)">a</a>',
      '<a href="&#x6a;avascript:alert(1)">b</a>',
      '<a href="&#0000106avascript:alert(1)">c</a>',
      '<a href="java&#x09;script:alert(1)">d</a>',
      '<a href="javascript&colon;alert(1)">e</a>',
      '<a href="vbscript:msgbox(1)">f</a>',
      '<a href="data:text/html,<script>alert(1)</script>">g</a>',
      '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">h</a>',
      '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
      '<div style="background:url(&#106;avascript:alert(1))">i</div>',
      '<div style="width:ex&#112;ression(alert(1))">j</div>',
    ].join('\n');

    const safeSnippet = [
      '<p data-onerror="safe">Code 556677</p>',
      '<a href="https://example.com/onload=1">Path</a>',
    ].join('\n');

    const cleanVectors = sanitizeEmailHtml(vectors);
    assert.equal(/<script/i.test(cleanVectors), false);
    assert.equal(/<iframe/i.test(cleanVectors), false);
    assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(cleanVectors), false, `Found event handler in: ${cleanVectors}`);
    assert.equal(/srcdoc\s*=/i.test(cleanVectors), false);
    assert.equal(/javascript:/i.test(cleanVectors), false);
    assert.equal(/vbscript:/i.test(cleanVectors), false);
    assert.equal(/data:text\/html/i.test(cleanVectors), false);
    assert.equal(/data:image\/svg\+xml/i.test(cleanVectors), false);
    assert.equal(/expression\s*\(/i.test(cleanVectors), false);

    const cleanWithSafe = sanitizeEmailHtml(`${vectors}\n${safeSnippet}`);
    assert.equal(cleanWithSafe.includes('data-onerror="safe"'), true);
    assert.equal(
      cleanWithSafe.includes('href="https://example.com/onload=1" target="_blank" rel="noopener noreferrer"'),
      true
    );

    const unclosedTail = sanitizeEmailHtml('<img/onerror=alert(1)');
    assert.equal(/<img/i.test(unclosedTail), false);
  });

  it('runs sanitizeEmailHtml and htmlToPlainText in linear time on large adversarial payloads', () => {
    const inputs = [
      ' '.repeat(1_000_000),
      '<a '.repeat(200_000),
      '<!-- '.repeat(100_000),
      '<script>'.repeat(100_000),
      '<style>'.repeat(100_000),
    ];

    for (const payload of inputs) {
      const t1 = performance.now();
      sanitizeEmailHtml(payload);
      const d1 = performance.now() - t1;
      assert.ok(d1 < 1000, `sanitizeEmailHtml took ${d1.toFixed(1)}ms on payload length ${payload.length}`);

      const t2 = performance.now();
      htmlToPlainText(payload);
      const d2 = performance.now() - t2;
      assert.ok(d2 < 1000, `htmlToPlainText took ${d2.toFixed(1)}ms on payload length ${payload.length}`);
    }
  });

  it('handles stray "=" in tag attributes without hanging and strips any following handlers', () => {
    const out1 = sanitizeEmailHtml('<img =x>');
    assert.equal(out1.includes('<img'), true);

    const out2 = sanitizeEmailHtml('<a href="https://example.com" =foo>ok</a>');
    assert.ok(out2.includes('href="https://example.com"'));
    assert.ok(out2.includes('target="_blank" rel="noopener noreferrer"'));

    const out3 = sanitizeEmailHtml('<img =onerror=alert(1)><img src="x"=onload=alert(1)><p data-onerror="safe">ok</p>');
    assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(out3), false);
    assert.equal(out3.includes('data-onerror="safe"'), true);
  });

  it('sanitizes 70k paired <style></style> tags and 50k nested <scr...<script> payloads in linear time', () => {
    const pairedStyles = '<style></style>'.repeat(70_000);
    const t1 = performance.now();
    const outStyles = sanitizeEmailHtml(pairedStyles);
    const d1 = performance.now() - t1;
    assert.ok(d1 < 1000, `70k paired <style></style> took ${d1.toFixed(1)}ms`);
    assert.equal(outStyles.length, pairedStyles.length);

    const deepNestedScript = `${'<scr'.repeat(50_000)}<script></script>${'ipt>'.repeat(50_000)}`;
    const t2 = performance.now();
    const outNested = sanitizeEmailHtml(deepNestedScript);
    const d2 = performance.now() - t2;
    assert.ok(d2 < 1000, `50k nested <scr...<script> took ${d2.toFixed(1)}ms`);
    assert.equal(/<script/i.test(outNested), false);
  });

  it('blocks >8-digit zero-padded numeric HTML entities in URLs and styles', () => {
    const payloads = [
      '<a href="&#000000000106;avascript:alert(1)">a</a>',
      '<a href="&#x000000006a;avascript:alert(1)">b</a>',
      '<a href="javascript&#00000000058;alert(1)">c</a>',
    ];
    for (const html of payloads) {
      const clean = sanitizeEmailHtml(html);
      assert.equal(clean.includes('href="#blocked"'), true, `Expected #blocked in: ${clean}`);
      assert.equal(clean.includes('target="_blank" rel="noopener noreferrer"'), true);
    }

    const styleClean = sanitizeEmailHtml('<div style="background:url(&#000000000106;avascript:alert(1))">ok</div>');
    assert.equal(/avascript:/i.test(styleClean), false);
  });

  it('strips foreign-content <svg>/<math>, <set>/<animate>, and 3-level nested <script> mXSS payloads', () => {
    const mxssCases = [
      '<svg><style><img src=x onerror=alert(1)></style></svg>',
      '<math><style><img src=x onerror=alert(1)></style></math>',
      '<scr<scr<script></script>ipt></script>ipt>alert(1)</script>',
      '<svg><style><scr<scr<script></script>ipt></script>ipt>alert(1)</script></style></svg>',
      '<svg><a><set attributeName="href" to="javascript:alert(1)"/>click</a></svg>',
      '<animate attributeName="href" values="javascript:alert(1)"/>',
    ];
    for (const html of mxssCases) {
      const clean = sanitizeEmailHtml(html);
      assert.equal(/<svg|<math|<script|<set|<animate/i.test(clean), false, `Dangerous tag survived in: ${clean}`);
      assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(clean), false, `Handler survived in: ${clean}`);
      assert.equal(/javascript:/i.test(clean), false, `javascript: survived in: ${clean}`);
    }
  });

  it('keeps Unicode U+0130 (İ) index-aligned in sanitizeEmailHtml and htmlToPlainText', () => {
    const prefix = '\u0130'.repeat(40);
    const cleanScript = sanitizeEmailHtml(`${prefix}<style></style><script>alert(1)</script>`);
    assert.equal(/<script/i.test(cleanScript), false, `Script survived: ${cleanScript}`);
    assert.equal(cleanScript.startsWith(prefix), true);

    const cleanImg = sanitizeEmailHtml(`${prefix}<style></style><img src=x onerror=alert(1)>`);
    assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(cleanImg), false, `Handler survived: ${cleanImg}`);
    assert.equal(cleanImg.includes('<img src="x">'), true);

    const plain = htmlToPlainText('\u0130<script>alert(1)</script>hello');
    assert.equal(plain, '\u0130hello');
  });

  it('handles </style/> slash boundary and disables self-closing <style /> RAWTEXT bypass', () => {
    const slashCloseImg = sanitizeEmailHtml('<style></style/><img src=x onerror=alert(1)></style>');
    assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(slashCloseImg), false, `Handler survived: ${slashCloseImg}`);
    assert.equal(slashCloseImg.includes('<img src="x">'), true);

    const slashCloseLink = sanitizeEmailHtml('<style></style/><a href="javascript:alert(1)">click</a></style>');
    assert.equal(/javascript:/i.test(slashCloseLink), false, `javascript: survived: ${slashCloseLink}`);
    assert.equal(slashCloseLink.includes('href="#blocked"'), true);

    const selfClosingStyle = sanitizeEmailHtml('<style /><p title="</style><img src=x onerror=alert(1)>">');
    assert.equal(/<style\s*\/>/i.test(selfClosingStyle), false, `Self-closing <style /> emitted: ${selfClosingStyle}`);
    assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(selfClosingStyle), false, `Handler survived: ${selfClosingStyle}`);
    assert.equal(selfClosingStyle.includes('<img src="x">'), true);
  });

  it('neutralizes HTML5 RCDATA/RAWTEXT breakouts and escapes < and > in attribute values while keeping safe attrs', () => {
    const rawtextCases = [
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>">hi</p></noscript>',
      '<textarea><p title="</textarea><img src=x onerror=alert(1)>"></textarea>',
      '<title><p title="</title><img src=x onerror=alert(1)>"></title>',
      '<xmp><p title="</xmp><img src=x onerror=alert(1)>"></xmp>',
      '<noembed><p title="</noembed><img src=x onerror=alert(1)>"></noembed>',
      '<noframes><p title="</noframes><img src=x onerror=alert(1)>"></noframes>',
      '<noscript><p title="</noscript><a href=javascript:alert(1)>click</a>">',
      `<noscript><p title="</noscript>${'<scr'.repeat(12)}<script></script>${'ipt></script>'.repeat(12)}alert(1)</script>">`,
    ];

    for (const html of rawtextCases) {
      const clean = sanitizeEmailHtml(html);
      assert.equal(
        /<\/?(?:noscript|textarea|title|xmp|noembed|noframes|script)\b/i.test(clean),
        false,
        `RCDATA/RAWTEXT/script tag survived in: ${clean}`
      );
      assert.equal(/(?<![\w-])on[a-z]+\s*=/i.test(clean), false, `Handler survived in: ${clean}`);
      assert.equal(/javascript:/i.test(clean), false, `javascript: survived in: ${clean}`);
    }

    const plaintextClean = sanitizeEmailHtml('<plaintext><p title="</plaintext><img src=x onerror=alert(1)>">');
    assert.equal(plaintextClean, '<p title="&lt;img src=x onerror=alert(1)&gt;">');
    const plaintextImg = sanitizeEmailHtml('<plaintext><img src=x onerror=alert(1)>');
    assert.equal(plaintextImg, '<img src="x">');

    const escapedAttr = sanitizeEmailHtml('<p title="<img src=x onerror=alert(1)>" data-onerror="safe">Code 556677</p>');
    assert.equal(escapedAttr.includes('title="&lt;img src=x onerror=alert(1)&gt;"'), true);
    assert.equal(escapedAttr.includes('data-onerror="safe"'), true);
    assert.equal(escapedAttr.includes('Code 556677'), true);
  });

  it('blocks CSS hex escapes, <link> tags, and data:text/xml or data:application/xml URIs', () => {
    const cssHex1 = sanitizeEmailHtml('<div style="background:url(\\6a avascript:alert(1))">css</div>');
    assert.equal(/javascript:/i.test(cssHex1), false, `CSS hex url survived: ${cssHex1}`);

    const cssHex2 = sanitizeEmailHtml('<style>body{background:url(\\6a avascript:alert(1))}</style>');
    assert.equal(/javascript:/i.test(cssHex2), false, `Style tag CSS hex url survived: ${cssHex2}`);

    const cssHex3 = sanitizeEmailHtml('<div style="width:ex\\70 ression(alert(1))">expr</div>');
    assert.equal(/expression\s*\(/i.test(cssHex3), false, `CSS hex expression survived: ${cssHex3}`);

    const cssHex4 = sanitizeEmailHtml('<div style="background:\\75\\72\\6c(\\6a\\61\\76\\61\\73\\63\\72\\69\\70\\74:alert(1))">x</div>');
    assert.equal(/javascript:/i.test(cssHex4), false, `Full CSS hex url survived: ${cssHex4}`);

    const linkClean = sanitizeEmailHtml('<link rel="stylesheet" href="https://evil.test/steal.css"><p>ok</p>');
    assert.equal(/<link\b/i.test(linkClean), false, `<link> survived: ${linkClean}`);
    assert.equal(linkClean, '<p>ok</p>');

    const xmlUri1 = sanitizeEmailHtml(
      '<a href="data:text/xml,<img xmlns=\'http://www.w3.org/1999/xhtml\' src=\'x\' onerror=\'alert(1)\'/>">xml</a>'
    );
    assert.equal(xmlUri1.includes('href="#blocked"'), true, `data:text/xml not blocked: ${xmlUri1}`);

    const xmlUri2 = sanitizeEmailHtml('<a href="data:application/xml,<root/>">appxml</a>');
    assert.equal(xmlUri2.includes('href="#blocked"'), true, `data:application/xml not blocked: ${xmlUri2}`);

    const xmlStyle = sanitizeEmailHtml('<div style="background:url(data:text/xml,<root/>)">x</div>');
    assert.equal(/data:text\/xml/i.test(xmlStyle), false, `CSS data:text/xml not blocked: ${xmlStyle}`);
  });

  it('maintains sub-second performance across consecutive multi-tag scaling and 1 MB payloads in one process', () => {
    const steps = [
      ['img_eq_5k', '<img =x>'.repeat(5_000)],
      ['img_eq_10k', '<img =x>'.repeat(10_000)],
      ['img_eq_20k', '<img =x>'.repeat(20_000)],
      ['img_eq_40k', '<img =x>'.repeat(40_000)],
      ['img_attr_5k', '<img a=x>'.repeat(5_000)],
      ['img_attr_10k', '<img a=x>'.repeat(10_000)],
      ['img_attr_20k', '<img a=x>'.repeat(20_000)],
      ['img_attr_40k', '<img a=x>'.repeat(40_000)],
      ['div_plain_5k', '<div></div>'.repeat(5_000)],
      ['div_plain_10k', '<div></div>'.repeat(10_000)],
      ['div_plain_20k', '<div></div>'.repeat(20_000)],
      ['div_plain_40k', '<div></div>'.repeat(40_000)],
      ['style_70k_1MB', '<style></style>'.repeat(70_000)],
      ['unclosed_style_1MB', '<style>'.repeat(143_000)],
      ['img_attr_1MB', '<img a=x>'.repeat(125_000)],
      ['stray_eq_1MB', '<img =x>'.repeat(125_000)],
    ];

    for (const [label, payload] of steps) {
      const t1 = performance.now();
      sanitizeEmailHtml(payload);
      const d1 = performance.now() - t1;
      assert.ok(d1 < 1000, `${label} sanitizeEmailHtml took ${d1.toFixed(1)}ms (expected < 1000ms)`);

      const t2 = performance.now();
      htmlToPlainText(payload);
      const d2 = performance.now() - t2;
      assert.ok(d2 < 1000, `${label} htmlToPlainText took ${d2.toFixed(1)}ms (expected < 1000ms)`);
    }
  });

  it('prevents CSS hex-escape <style> mXSS breakouts while preserving valid CSS string escapes', () => {
    const breakoutPayloads = [
      '<style>\\3c/style\\3e\\3cimg src=x onerror=alert(1)\\3e</style>',
      '<style>\\00003c/style\\00003e\\00003cimg src=x onerror=alert(1)\\00003e</style>',
      '<style>body{content:"\\3c /style\\3e \\3c img src=x onerror=alert(1)\\3e "}</style>',
      '<style>\\3c /style\\3e \\3c a href=javascript:alert(1)\\3e click\\3c /a\\3e </style>',
    ];

    for (const html of breakoutPayloads) {
      const clean = sanitizeEmailHtml(html);
      const outsideStyle = clean.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
      assert.equal(outsideStyle, '', `Content escaped <style> boundary in: ${clean}`);
      assert.equal(/<img|<a\b/i.test(clean), false, `Decoded HTML tag emitted in: ${clean}`);
    }

    const quotAttr = sanitizeEmailHtml('<div style=\'content:"\\22"\'>x</div>');
    assert.equal(quotAttr, '<div style="content:&quot;\\22&quot;">x</div>');

    const bsolAttr = sanitizeEmailHtml('<div style="content:\'\\5c\'">x</div>');
    assert.equal(bsolAttr, '<div style="content:\'\\5c\'">x</div>');

    const bulletStyle = sanitizeEmailHtml('<style>p::before{content:"\\2022"}</style>');
    assert.equal(bulletStyle, '<style>p::before{content:"\\2022"}</style>');

    const childCombinator = sanitizeEmailHtml('<style>div > p { color: red }</style>');
    assert.equal(childCombinator, '<style>div > p { color: red }</style>');

    const escapedQuoteThenJsUrl = sanitizeEmailHtml(
      '<style>p::before{content:\'\\5c\'} body{background:url(javascript:alert(1))}</style>'
    );
    assert.equal(escapedQuoteThenJsUrl, '<style>p::before{content:\'\\5c\'} body{background:none}</style>');

    const escapedExprAndUrl = sanitizeEmailHtml(
      '<div style="width:ex\\70 ression(alert(1));background:\\75\\72\\6c(\\6a avascript:alert(1))" data-onerror="safe">ok</div>'
    );
    assert.equal(/expression\s*\(|javascript:/i.test(escapedExprAndUrl), false);
    assert.equal(escapedExprAndUrl.includes('data-onerror="safe"'), true);
  });

  it('blocks &semi;, &comma;, and &plus; entity-obfuscated data: URIs in HTML attributes and CSS url()', () => {
    const blockedLinks = [
      '<a href="data:text/html&semi;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">a</a>',
      '<a href="data:text/html&comma;&lt;script&gt;alert(1)&lt;/script&gt;">b</a>',
      '<a href="data:application/xhtml&plus;xml,&lt;html/&gt;">c</a>',
      '<a href="data:text/xml&semi;charset=utf-8,&lt;x/&gt;">d</a>',
      '<a href="data:text/xml&comma;&lt;x/&gt;">e</a>',
    ];
    for (const html of blockedLinks) {
      const clean = sanitizeEmailHtml(html);
      assert.equal(clean.includes('href="#blocked"'), true, `Expected #blocked in: ${clean}`);
    }

    const blockedImgs = [
      '<img src="data:image/svg+xml&comma;&lt;svg onload=alert(1)&gt;">',
      '<img src="data:image/svg&plus;xml,&lt;svg onload=alert(1)&gt;">',
    ];
    for (const html of blockedImgs) {
      const clean = sanitizeEmailHtml(html);
      assert.equal(clean, '<img src="#blocked">', `Expected blocked img in: ${clean}`);
    }

    const blockedCss = sanitizeEmailHtml(
      '<div style="background:url(data:image/svg&plus;xml,&lt;svg onload=alert(1)&gt;)">x</div>'
    );
    assert.equal(blockedCss, '<div style="background:none">x</div>');
  });

  it('handles 1 MB unclosed and nested CSS url()/expression() payloads in linear time (< 1000 ms)', () => {
    const cases = [
      ['css_unclosed_url_1MB', `<style>${'url('.repeat(250_000)}</style>`],
      ['style_attr_unclosed_url_1MB', `<div style="${'url('.repeat(240_000)}">hi</div>`],
      ['css_unclosed_url_trailing_paren_1MB', `<style>${'url('.repeat(249_000)})</style>`],
      ['css_unclosed_expr_1MB', `<style>${'expression('.repeat(90_000)}</style>`],
      ['css_nested_url_1MB', `<style>${'url('.repeat(125_000)}${')'.repeat(125_000)}</style>`],
    ];

    for (const [label, payload] of cases) {
      const t0 = performance.now();
      const out = sanitizeEmailHtml(payload);
      const elapsed = performance.now() - t0;
      assert.ok(elapsed < 1000, `${label} took ${elapsed.toFixed(1)}ms (expected < 1000ms)`);
      assert.equal(/expression\s*\(/i.test(out), false, `expression( survived in ${label}`);
    }
  });
});
