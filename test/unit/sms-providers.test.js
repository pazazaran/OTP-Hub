import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAnonymSmsCatalog, parseAnonymSmsMessages } from '../../src/providers/sms/anonymsms.js';
import { parseFreePhoneNumCatalog, parseFreePhoneNumMessages } from '../../src/providers/sms/freephonenum.js';
import {
  detectCountryFromDigits,
  formatPhoneDisplay,
  formatServiceAge,
  parseRelativeAgeToTimestamp,
  parseUtcDateTimeToMs,
} from '../../src/providers/sms/helpers.js';
import { createSmsProviderRegistry } from '../../src/providers/sms/index.js';
import { parseMyTempSmsCatalog, parseMyTempSmsMessages } from '../../src/providers/sms/mytempsms.js';
import { parseReceiveSmsCcCatalog, parseReceiveSmsCcMessages } from '../../src/providers/sms/receive-sms-cc.js';
import { parseReceiveSmsCoCatalog, parseReceiveSmsCoMessages } from '../../src/providers/sms/receive-sms-co.js';
import {
  parseReceiveSmsFreeCatalog,
  parseReceiveSmsFreeMessages,
} from '../../src/providers/sms/receive-sms-free.js';
import { parseSmsOnlineCatalog, parseSmsOnlineMessages } from '../../src/providers/sms/sms-online.js';

describe('Free Public SMS Provider Parsers & Helpers', () => {
  it('detects countries and formats E.164 display numbers cleanly', () => {
    assert.equal(detectCountryFromDigits('12543207600'), 'US');
    assert.equal(detectCountryFromDigits('447383360263'), 'UK');
    assert.equal(detectCountryFromDigits('3197058026599'), 'NL');
    assert.equal(detectCountryFromDigits('3584573996483'), 'FI');
    assert.equal(formatPhoneDisplay('12543207600'), '+1 (254) 320-7600');
    assert.equal(formatPhoneDisplay('447383360263'), '+44 7383 360263');
  });

  it('parses relative age strings into timestamps accurately', () => {
    const now = 1_700_000_000_000;
    assert.equal(parseRelativeAgeToTimestamp('just now', now), now);
    assert.equal(parseRelativeAgeToTimestamp('45 sec ago', now), now - 45_000);
    assert.equal(parseRelativeAgeToTimestamp('3 minutes ago', now), now - 180_000);
    assert.equal(parseRelativeAgeToTimestamp('2 hours ago', now), now - 7_200_000);
  });

  it('parses Receive-SMS-Free catalog & messages with age-invariant dedup IDs', () => {
    const catalogHtml = `
      <a href="/Free-USA-Phone-Number/12543207600/">+1 2543207600</a>
      <a href="/Free-USA-Phone-Number/12543207600/">duplicate</a>
      <a href="https://receive-sms-free.cc/Free-Netherlands-Phone-Number/3197058026599/">+31 97058026599</a>
    `;
    const catalog = parseReceiveSmsFreeCatalog(catalogHtml, 'US');
    assert.equal(catalog.length, 2);
    assert.equal(catalog[0].country, 'US');
    assert.equal(catalog[1].country, 'NL');

    const mkInboxHtml = (age) => `
      <div class="sms-item p-3 border-bottom bg-white">
        <div class="d-flex">
          <span class="sender-badge"><a target="_blank" href="/from/WeChat">WeChat</a></span>
          <span class="time-text"><i class='bx bx-time'></i> ${age}</span>
        </div>
        <p class="sms-content m-0">[WeChat] Use the code (153869) on WeChat to log in.</p>
      </div>
    `;
    const m1 = parseReceiveSmsFreeMessages(mkInboxHtml('51 sec ago'), '12543207600', 1_700_000_000_000);
    const m2 = parseReceiveSmsFreeMessages(mkInboxHtml('2 mins ago'), '12543207600', 1_700_000_000_000);

    assert.equal(m1.length, 1);
    assert.equal(m1[0].sender, 'WeChat');
    assert.ok(m1[0].body.includes('153869'));
    assert.equal(m1[0].externalId, m2[0].externalId);
  });

  it('parses AnonymSMS catalog & messages while ignoring the public lock banner', () => {
    const catalogHtml = `
      <a href="/number/447383360263">UK</a>
      <a href="/number/3584573996483">FI</a>
    `;
    const catalog = parseAnonymSmsCatalog(catalogHtml);
    assert.equal(catalog.length, 2);
    assert.equal(catalog[0].country, 'UK');
    assert.equal(catalog[1].country, 'FI');

    const inboxHtml = `
      <div class="ring-gradient mb-5 rounded-2xl bg-white/[0.03] p-5">
        <p class="font-semibold">This number is public: anyone can read its codes.</p>
      </div>
      <div class="ring-gradient rounded-2xl bg-white/[0.03] p-5">
        <div class="flex items-center justify-between text-xs">
          <a href="/shein">SHEIN</a>
          <time dateTime="2025-01-15T12:00:00.000Z">01/15/2025, 12:00:00 PM</time>
        </div>
        <p class="mt-2 text-[15px]">[SHEIN]Your SHEIN account verification code is 669211, valid 10 min.</p>
      </div>
    `;
    const msgs = parseAnonymSmsMessages(inboxHtml, '447383360263');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].sender, 'SHEIN');
    assert.equal(msgs[0].receivedAt, Date.parse('2025-01-15T12:00:00.000Z'));
  });

  it('parses SMS-Online.co catalog & messages while ignoring AdSense placeholder blocks', () => {
    const catalogHtml = `
      <a href="https://sms-online.co/receive-free-sms/13412178383">US</a>
      <a href="https://sms-online.co/receive-free-sms/40754574794">RO</a>
    `;
    const catalog = parseSmsOnlineCatalog(catalogHtml);
    assert.equal(catalog.length, 2);
    assert.equal(catalog[0].country, 'US');
    assert.equal(catalog[1].country, 'RO');

    const inboxHtml = `
      <div class="list-view">
        <div class="list-item">
          <ins class="adsbygoogle" data-ad-slot="123"></ins>
        </div>
        <div class="list-item">
          <div class="list-item-header">
            <h3 class="list-item-title"> 1833373XXXX </h3>
            <span class="list-item-meta"><span>1 minute ago</span></span>
          </div>
          <div class="list-item-content break-word"> Your verification code is 3844 </div>
        </div>
      </div>
    `;
    const msgs = parseSmsOnlineMessages(inboxHtml, '13412178383', 1_700_000_000_000);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].sender, '1833373XXXX');
    assert.equal(msgs[0].body, 'Your verification code is 3844');
    assert.equal(msgs[0].ageText, '1 minute ago');
  });

  it('preserves explicit CA country codes and parses Receive-SMS.cc catalogs & messages', () => {
    const caCatalog = parseReceiveSmsFreeCatalog(
      '<a href="/Free-Canada-Phone-Number/12368791999/">+1 2368791999</a>',
      'CA'
    );
    assert.equal(caCatalog.length, 1);
    assert.equal(caCatalog[0].country, 'CA');

    const ccCatalog = parseReceiveSmsCcCatalog(
      '<a href="/UK-Phone-Number/447877305301">+44 7877305301</a><a href="/Belgium-Phone-Number/32468797449">+32 468797449</a>',
      'UK'
    );
    assert.equal(ccCatalog.length, 2);
    assert.equal(ccCatalog[0].country, 'UK');
    assert.equal(ccCatalog[1].country, 'BE');

    const ccMsgs = parseReceiveSmsCcMessages(
      `<div class="row list-message"><div class="col-12"><div class="item">
        <div class="form">From 18446296406</div>
        <span class="time">37 seconds ago</span>
        <div class="con">Your verification code is 494488</div>
      </div></div></div>`,
      '12543207591',
      1_700_000_000_000
    );
    assert.equal(ccMsgs.length, 1);
    assert.equal(ccMsgs[0].sender, '18446296406');
    assert.equal(ccMsgs[0].body, 'Your verification code is 494488');
  });

  it('deduplicates identical phone digits across multiple SMS providers in listCatalog()', async () => {
    const reg = createSmsProviderRegistry([
      {
        id: 'p1',
        label: 'P1',
        description: 'P1',
        countries: ['US'],
        async checkHealth() { return { ok: true }; },
        async fetchCatalog() {
          return [{ provider: 'p1', phoneDigits: '12543207600', phoneNumber: '+12543207600', displayNumber: '+1 (254) 320-7600', country: 'US', sourceUrl: 'https://p1/1' }];
        },
        async fetchMessages() { return []; },
      },
      {
        id: 'p2',
        label: 'P2',
        description: 'P2',
        countries: ['US'],
        async checkHealth() { return { ok: true }; },
        async fetchCatalog() {
          return [
            { provider: 'p2', phoneDigits: '12543207600', phoneNumber: '+12543207600', displayNumber: '+1 (254) 320-7600', country: 'US', sourceUrl: 'https://p2/1' },
            { provider: 'p2', phoneDigits: '447877305301', phoneNumber: '+447877305301', displayNumber: '+44 7877 305301', country: 'UK', sourceUrl: 'https://p2/2' },
          ];
        },
        async fetchMessages() { return []; },
      },
    ]);

    const list = await reg.listCatalog({ force: true });
    assert.equal(list.length, 2);
    assert.equal(list[0].altSources.length, 1);
    assert.equal(list[0].altSources[0].provider, 'p2');
  });

  it('parses UTC service dates, ReceiveSMS.co, MyTempSMS JSON-LD/badges, FreePhoneNum, and Receive-SMS-Free <time>', async () => {
    const fixedNow = Date.UTC(2025, 0, 15, 20, 40, 0);

    const parsedMs = parseUtcDateTimeToMs('Added 2025-01-15 18:40 UTC');
    assert.equal(parsedMs, Date.UTC(2025, 0, 15, 18, 40, 0));
    assert.equal(formatServiceAge(parsedMs, fixedNow), '2h ago');

    // ReceiveSMS.co catalog + messages
    const coCatalog = parseReceiveSmsCoCatalog(
      `<div class="grid">
        <a class="card card-link" href="/us-phone-number/24812/">
          <div class="row"><strong>+1 707-401-4705</strong></div>
          <div class="muted added-at" title="Added 2025-01-15 18:40 UTC">2 hours ago</div>
        </a>
        <a class="card card-link" href="/french-phone-number/19901/">
          <div class="row"><strong>+33 7 57 05 02 41</strong></div>
          <div class="muted added-at" title="Added 2025-01-01 10:00 UTC">14 days ago</div>
        </a>
      </div>`,
      '',
      fixedNow
    );
    assert.equal(coCatalog.length, 2);
    assert.equal(coCatalog[0].provider, 'receivesmsco');
    assert.equal(coCatalog[0].country, 'US');
    assert.equal(coCatalog[0].trustTier, 'high');
    assert.equal(coCatalog[0].trustScore, 95);
    assert.equal(coCatalog[0].addedAt, Date.UTC(2025, 0, 15, 18, 40, 0));
    assert.equal(coCatalog[0].addedText, '2h ago');
    assert.equal(coCatalog[0].isNew, true);
    assert.equal(coCatalog[1].country, 'FR');
    assert.equal(coCatalog[1].isNew, false);

    const coMsgs = parseReceiveSmsCoMessages(
      `<article class="entry-card type--default">
        <div class="entry-head">
          <div class="entry-left"><strong class="from-label">From</strong> <a href="/from-47233/" class="from-link">47233</a></div>
          <div class="entry-right"><span class="muted">4 minutes ago</span></div>
        </div>
        <div class="entry-body"><div class="sms">Use 530809 to verify login</div></div>
      </article>`,
      '17074014705',
      fixedNow
    );
    assert.equal(coMsgs.length, 1);
    assert.equal(coMsgs[0].sender, '47233');
    assert.equal(coMsgs[0].body, 'Use 530809 to verify login');

    // MyTempSMS JSON-LD + NEW badge + messages
    const myHtml = `
      <script type="application/ld+json">
      {"@graph":[{"@type":"ItemList","itemListElement":[
        {"@type":"ListItem","position":1,"name":"+1 979 637 ****","url":"https://mytempsms.com/user/phone/buy_phone"},
        {"@type":"ListItem","position":2,"name":"+1 804 542 5475","url":"https://mytempsms.com/receive-sms-online/usa-phone-number-4203367985.html"},
        {"@type":"ListItem","position":3,"name":"+33 7 57 05 02 41","url":"https://mytempsms.com/receive-sms-online/france-phone-number-5767324785.html"}
      ]}]}
      </script>
      <div class="phone-card">
        <a class="phone-category-badge phone-new" href="/receive-sms-online/recently-added-phone-number.html">NEW</a>
        <a href="/receive-sms-online/usa-phone-number-4203367985.html">+&#xA001;</a>
      </div>
    `;
    const myCatalog = parseMyTempSmsCatalog(myHtml, 'US');
    assert.equal(myCatalog.length, 2);
    assert.equal(myCatalog[0].phoneNumber, '+18045425475');
    assert.equal(myCatalog[0].isNew, true);
    assert.equal(myCatalog[0].addedText, 'Added < 15d ago');
    assert.equal(myCatalog[0].trustTier, 'high');
    assert.equal(myCatalog[1].country, 'FR');
    assert.equal(myCatalog[1].isNew, false);

    const myMsgs = parseMyTempSmsMessages(
      `<article class="sms-item">
        <div class="sms-sender"><span class="sms-sender-name"><a href="/from/chime">Chime</a></span></div>
        <div class="sms-message">Code 334883</div>
        <time class="sms-time">3 min ago</time>
      </article>`,
      '18045425475',
      fixedNow
    );
    assert.equal(myMsgs.length, 1);
    assert.equal(myMsgs[0].sender, 'Chime');
    assert.equal(myMsgs[0].body, 'Code 334883');

    // FreePhoneNum catalog (skip Register to view, prepend dial codes) + messages
    const fpnCatalog = parseFreePhoneNumCatalog(
      `<a href="/us/receive-sms/5673239963"><span>+1 567</span> Register to view</a>
       <a href="/us/receive-sms/7077190993"><span>+1 707</span> SMS today: 0</a>
       <a href="/gb/receive-sms/7441910289"><span>+44 7441</span> SMS today: 2</a>
       <a href="/be/receive-sms/460210041"><span>+32 460</span> SMS today: 1</a>`,
      { maxPerCountry: 10 }
    );
    assert.equal(fpnCatalog.length, 3);
    assert.equal(fpnCatalog[0].phoneNumber, '+17077190993');
    assert.equal(fpnCatalog[0].country, 'US');
    assert.equal(fpnCatalog[1].phoneNumber, '+447441910289');
    assert.equal(fpnCatalog[1].country, 'UK');
    assert.equal(fpnCatalog[2].phoneNumber, '+32460210041');
    assert.equal(fpnCatalog[2].country, 'BE');

    const fpnMsgs = parseFreePhoneNumMessages(
      `<div class="msg" data-service="Amazon">
        <a href="https://freephonenum.com/receive-sms-from/9553640">856-658-****</a>
        <div class="text-ink break-words js-msgtext">Amazon login OTP - 226070</div>
      </div>`,
      '447441910289',
      fixedNow
    );
    assert.equal(fpnMsgs.length, 1);
    assert.equal(fpnMsgs[0].sender, 'Amazon');
    assert.equal(fpnMsgs[0].body, 'Amazon login OTP - 226070');

    // Receive-SMS-Free <time class="nr-t"> extraction
    const rsfWithTime = parseReceiveSmsFreeCatalog(
      `<a class="nr" href="/Free-USA-Phone-Number/12543207588/">
        <time class="nr-t" datetime="2025-01-15T20:26:41Z">13 min ago</time>
      </a>`,
      'US',
      fixedNow
    );
    assert.equal(rsfWithTime.length, 1);
    assert.equal(rsfWithTime[0].lastActiveAt, Date.UTC(2025, 0, 15, 20, 26, 41));
    assert.equal(rsfWithTime[0].inServiceSource, 'activity');

    // Merged listCatalog prioritizes freshest addedAt over undated items and merges metadata
    const mergedReg = createSmsProviderRegistry([
      {
        id: 'undated',
        label: 'Undated',
        description: 'U',
        trustTier: 'standard',
        trustScore: 76,
        countries: ['US'],
        async checkHealth() { return { ok: true }; },
        async fetchCatalog() {
          return [{ provider: 'undated', phoneDigits: '17074014705', phoneNumber: '+17074014705', displayNumber: '+1 (707) 401-4705', country: 'US', sourceUrl: 'https://u/1' }];
        },
        async fetchMessages() { return []; },
      },
      {
        id: 'dated',
        label: 'Dated',
        description: 'D',
        trustTier: 'high',
        trustScore: 95,
        countries: ['US'],
        async checkHealth() { return { ok: true }; },
        async fetchCatalog() {
          return coCatalog;
        },
        async fetchMessages() { return []; },
      },
    ]);
    const merged = await mergedReg.listCatalog({ force: true });
    assert.equal(merged.length, 2);
    assert.equal(merged[0].phoneDigits, '17074014705');
    assert.equal(merged[0].addedAt, Date.UTC(2025, 0, 15, 18, 40, 0));
    assert.equal(merged[0].trustScore, 95);
    assert.equal(merged[0].altSources.length, 1);
  });
});
