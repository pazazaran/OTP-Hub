import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractArtifacts } from '../../src/services/extractor.js';

describe('extractArtifacts - OTP & Verification Link Engine', () => {
  it('extracts a 6-digit OTP after an explicit keyword', () => {
    const res = extractArtifacts({
      subject: 'Account verification',
      text: 'Hello! Your verification code is 849201. It expires in 10 minutes.',
    });
    assert.equal(res.primaryOtp, '849201');
    assert.ok(res.otpCodes[0].confidence >= 95);
  });

  it('extracts 4-digit and 8-digit OTP codes with explicit labels', () => {
    const pinRes = extractArtifacts({ text: 'Your PIN code: 4829' });
    assert.equal(pinRes.primaryOtp, '4829');

    const longRes = extractArtifacts({ text: 'Security code: 91827364' });
    assert.equal(longRes.primaryOtp, '91827364');
  });

  it('extracts hyphenated and space-grouped OTP codes', () => {
    const hyphen = extractArtifacts({ text: 'Enter verification code 123-456 to continue.' });
    assert.equal(hyphen.primaryOtp, '123-456');
    assert.equal(hyphen.otpCodes[0].normalized, '123456');

    const spaced = extractArtifacts({ text: 'Your one-time code is 742 918.' });
    assert.equal(spaced.primaryOtp, '742 918');
    assert.equal(spaced.otpCodes[0].normalized, '742918');
  });

  it('extracts Google-style prefixed OTP codes', () => {
    const res = extractArtifacts({
      text: 'G-849201 is your Google verification code.',
    });
    assert.equal(res.primaryOtp, 'G-849201');
    assert.equal(res.otpCodes[0].normalized, 'G849201');
  });

  it('extracts keyword-adjacent alphanumeric codes containing letters and digits', () => {
    const res = extractArtifacts({
      text: 'Use access code: A7K92M to unlock your workspace.',
    });
    assert.equal(res.primaryOtp, 'A7K92M');
  });

  it('extracts OTP placed before "is your ... code" phrase', () => {
    const res = extractArtifacts({
      text: '583920 is your GitHub authentication code.',
    });
    assert.equal(res.primaryOtp, '583920');
  });

  it('extracts subject-line OTP codes', () => {
    const res = extractArtifacts({
      subject: '492817 is your Acme verification code',
      text: 'Thanks for signing in.',
    });
    assert.equal(res.primaryOtp, '492817');
  });

  it('extracts standalone OTP line when authentication context exists', () => {
    const res = extractArtifacts({
      subject: 'Verify your login',
      text: 'Please enter the following code on the sign in page:\n\n609412\n\nIf this was not you, ignore this email.',
    });
    assert.equal(res.primaryOtp, '609412');
  });

  it('ignores CSS hex colors in HTML emails while finding real OTPs', () => {
    const res = extractArtifacts({
      subject: 'Confirm login',
      html: `
        <div style="background:#482910;color:#10b981;padding:12px;">
          <p>Your login code is <strong>339104</strong></p>
        </div>
      `,
    });
    assert.equal(res.primaryOtp, '339104');
    assert.equal(res.otpCodes.some((o) => o.normalized === '482910'), false);
  });

  it('rejects copyright years, order numbers, prices, phones, and US ZIP codes', () => {
    const res = extractArtifacts({
      subject: 'Order confirmation',
      text: [
        'Thank you for Order #981241 and Invoice 554120.',
        'Total charged: $1999 USD.',
        'Shipped to 100 Main St, San Francisco, CA 94107.',
        'Support phone: 555-123-4567.',
        'Copyright © 2026 Acme Corp.',
      ].join('\n'),
    });
    assert.equal(res.primaryOtp, null);
    assert.equal(res.otpCodes.length, 0);
  });

  it('ignores numeric tokens inside URLs', () => {
    const res = extractArtifacts({
      text: 'Click here: https://app.example.com/track/998877?uid=112233&code=884422',
    });
    assert.equal(res.primaryOtp, null);
  });

  it('ranks verification links above unsubscribe, privacy, and social footer links', () => {
    const res = extractArtifacts({
      subject: 'Confirm your email',
      html: `
        <p><a href="https://twitter.com/acme">Twitter</a></p>
        <p><a href="https://acme.io/privacy">Privacy Policy</a></p>
        <p><a href="https://acme.io/unsubscribe?id=12">Unsubscribe</a></p>
        <p><a href="https://auth.acme.io/verify-email?token=xyz123&amp;src=mail" style="background-color:#10b981;">Verify Email</a></p>
      `,
    });
    assert.equal(res.primaryLink, 'https://auth.acme.io/verify-email?token=xyz123&src=mail');
    assert.equal(res.actionLinks.length, 1);
    assert.equal(res.actionLinks[0].category, 'verify');
  });

  it('categorizes magic login, password reset, and team invite links accurately', () => {
    const login = extractArtifacts({
      html: '<a href="https://app.example.com/auth/magic?token=abc">Sign in now</a>',
    });
    assert.equal(login.actionLinks[0].category, 'login');

    const reset = extractArtifacts({
      html: '<a href="https://app.example.com/password/reset?key=def">Reset your password</a>',
    });
    assert.equal(reset.actionLinks[0].category, 'reset');

    const invite = extractArtifacts({
      html: '<a href="https://app.example.com/workspaces/accept-invite?ticket=ghi">Accept Invitation</a>',
    });
    assert.equal(invite.actionLinks[0].category, 'invite');
  });

  it('strips trailing punctuation from plain-text URLs', () => {
    const res = extractArtifacts({
      text: 'Verify your account here: https://auth.example.com/confirm?token=abc123.',
    });
    assert.equal(res.primaryLink, 'https://auth.example.com/confirm?token=abc123');
  });

  it('ignores static images and 1x1 tracking pixel anchors', () => {
    const res = extractArtifacts({
      html: `
        <a href="https://tracker.example.com/open"><img src="https://tracker.example.com/pixel.png" width="1" height="1" /></a>
        <img src="https://cdn.example.com/logo.png" />
        <a href="https://example.com/activate?token=real99">Activate Account</a>
      `,
    });
    assert.equal(res.primaryLink, 'https://example.com/activate?token=real99');
    assert.equal(res.allLinks.some((l) => l.url.endsWith('.png')), false);
    assert.equal(res.allLinks.some((l) => l.url.includes('tracker.example.com')), false);
  });

  it('extracts parenthesized OTP codes from SMS messages like WeChat', () => {
    const res = extractArtifacts({
      subject: 'WeChat',
      text: "[WeChat] Use the code (153869) on WeChat to log in to your account. Don't forward the code!",
    });
    assert.equal(res.primaryOtp, '153869');
  });

  it('extracts "Use XXXXXX to verify" SMS OTP and ignores trailing platform/version numbers', () => {
    const res = extractArtifacts({
      text: 'Use 345831 to verify using Mobile Chrome 158 on Platform 5260',
    });
    assert.equal(res.primaryOtp, '345831');
    assert.equal(res.otpCodes.some((o) => o.normalized === '5260'), false);
  });

  it('extracts brand-prefixed SMS codes like SHEIN, Uber, WhatsApp, and WebOTP', () => {
    const shein = extractArtifacts({
      subject: 'SHEIN',
      text: '[SHEIN]Your SHEIN account verification code is 669211, which will be valid within 10 minutes.',
    });
    assert.equal(shein.primaryOtp, '669211');

    const uber = extractArtifacts({ text: 'Your Uber code is 4921.' });
    assert.equal(uber.primaryOtp, '4921');

    const wa = extractArtifacts({ text: 'Your WhatsApp code: 839-201' });
    assert.equal(wa.primaryOtp, '839-201');
    assert.equal(wa.otpCodes[0].normalized, '839201');

    const webOtp = extractArtifacts({
      text: '<#> Your ExampleApp code is: 718293\nFA+9qCX9VSu',
    });
    assert.equal(webOtp.primaryOtp, '718293');
  });

  it('extracts SMS verification link without false-positive OTP from URL tokens', () => {
    const res = extractArtifacts({
      text: 'Hello from Sophia Learning. Set your mobile typing pattern here: https://app.sophia.org/typing-dna?flow=sms&token=124550',
    });
    assert.equal(res.primaryOtp, null);
    assert.equal(res.primaryLink, 'https://app.sophia.org/typing-dna?flow=sms&token=124550');
  });

  it('does not falsely extract all-letter tokens before unrelated digits via KEYWORD_ALNUM_RE', () => {
    const res = extractArtifacts({
      text: 'Your code AAAAA 1 is not an alphanumeric OTP.',
    });
    assert.equal(res.primaryOtp, null);
    assert.equal(res.otpCodes.length, 0);
  });

  it('processes 1 MiB adversarial non-OTP and malformed-anchor payloads in linear time', () => {
    const cases = [
      { name: '1MB x', input: { subject: 'big', text: 'x'.repeat(1_048_576) } },
      { name: '1MB 1', input: { subject: 'big', text: '1'.repeat(1_048_576) } },
      { name: '1MB dotted email', input: { text: 'a@' + 'b.'.repeat(500_000) } },
      { name: '600KB code AAAAA', input: { text: 'code AAAAA '.repeat(50_000) } },
      { name: '600KB unclosed anchors', input: { html: '<a href="x" '.repeat(50_000) } },
    ];

    for (const c of cases) {
      const start = performance.now();
      const res = extractArtifacts(c.input);
      const elapsedMs = performance.now() - start;
      assert.equal(res.primaryOtp, null, `${c.name} unexpected primaryOtp`);
      assert.equal(res.primaryLink, null, `${c.name} unexpected primaryLink`);
      assert.ok(elapsedMs < 500, `${c.name} took ${elapsedMs.toFixed(1)}ms (expected < 500ms)`);
    }
  });
});
