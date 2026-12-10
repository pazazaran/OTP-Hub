import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SETTINGS } from '../../src/db/database.js';

export const LEGACY_FIXTURE_COUNTS = Object.freeze({
  inboxes: 6,
  messages: 6,
  smsNumbers: 5,
  smsMessages: 10,
  settings: 1,
  pairs: 5,
});

/**
 * Creates a deterministic pre-migration SQLite database (missing `session_id`
 * and `sms_numbers.expires_at`, using legacy `UNIQUE(provider, phone_digits)`)
 * populated exclusively with synthetic non-personal test fixtures.
 */
export function createLegacySqliteFixture(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE inboxes (
        id TEXT PRIMARY KEY,
        address TEXT NOT NULL,
        provider TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        pair_id TEXT,
        provider_account_id TEXT,
        credentials_json TEXT NOT NULL DEFAULT '{}',
        meta_json TEXT NOT NULL DEFAULT '{}',
        poll_interval_ms INTEGER NOT NULL DEFAULT 5000,
        auto_poll INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        last_polled_at INTEGER,
        last_error TEXT
      );

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        inbox_id TEXT NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        from_address TEXT NOT NULL DEFAULT '',
        from_name TEXT NOT NULL DEFAULT '',
        to_address TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        text_body TEXT NOT NULL DEFAULT '',
        html_body TEXT NOT NULL DEFAULT '',
        snippet TEXT NOT NULL DEFAULT '',
        received_at INTEGER NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_welcome INTEGER NOT NULL DEFAULT 0,
        primary_otp TEXT,
        otp_codes_json TEXT NOT NULL DEFAULT '[]',
        primary_link TEXT,
        action_links_json TEXT NOT NULL DEFAULT '[]',
        all_links_json TEXT NOT NULL DEFAULT '[]',
        raw_meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        UNIQUE(inbox_id, external_id)
      );

      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE sms_numbers (
        id TEXT PRIMARY KEY,
        phone_number TEXT NOT NULL,
        phone_digits TEXT NOT NULL,
        display_number TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT 'INTL',
        provider TEXT NOT NULL,
        source_url TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        pair_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        auto_poll INTEGER NOT NULL DEFAULT 1,
        poll_interval_ms INTEGER NOT NULL DEFAULT 8000,
        is_public_shared INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_polled_at INTEGER,
        last_error TEXT,
        UNIQUE(provider, phone_digits)
      );

      CREATE TABLE sms_messages (
        id TEXT PRIMARY KEY,
        number_id TEXT NOT NULL REFERENCES sms_numbers(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        sender TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        age_text TEXT NOT NULL DEFAULT '',
        received_at INTEGER NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_historical INTEGER NOT NULL DEFAULT 0,
        primary_otp TEXT,
        otp_codes_json TEXT NOT NULL DEFAULT '[]',
        primary_link TEXT,
        action_links_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        UNIQUE(number_id, external_id)
      );
    `);

    const baseTs = Date.UTC(2025, 0, 15, 12, 0, 0);

    const insertInbox = db.prepare(`
      INSERT INTO inboxes (
        id, address, provider, label, tags_json, status, pair_id,
        created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMessage = db.prepare(`
      INSERT INTO messages (
        id, inbox_id, external_id, from_address, from_name, to_address,
        subject, text_body, html_body, snippet, received_at,
        primary_otp, otp_codes_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (let i = 1; i <= LEGACY_FIXTURE_COUNTS.inboxes; i += 1) {
      const inboxId = `inb_legacy_${i}`;
      const address = `legacy${i}@example.test`;
      const pairId = i <= LEGACY_FIXTURE_COUNTS.pairs ? `pair_legacy_${i}` : null;
      const createdAt = baseTs + i * 60_000;
      insertInbox.run(
        inboxId,
        address,
        'mock_legacy_mail',
        `Legacy Inbox ${i}`,
        '["legacy"]',
        'active',
        pairId,
        createdAt,
        createdAt + 3_600_000
      );

      const otp = String(100000 + i);
      insertMessage.run(
        `msg_legacy_${i}`,
        inboxId,
        `ext_mail_${i}`,
        'security@example.test',
        'Example Security',
        address,
        `Verification code ${otp}`,
        `Use verification code ${otp} to continue.`,
        `<p>Use verification code <strong>${otp}</strong> to continue.</p>`,
        `Use verification code ${otp} to continue.`,
        createdAt + 5_000,
        otp,
        JSON.stringify([otp]),
        createdAt + 5_000
      );
    }

    const insertSmsNumber = db.prepare(`
      INSERT INTO sms_numbers (
        id, phone_number, phone_digits, display_number, country,
        provider, source_url, label, pair_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertSmsMessage = db.prepare(`
      INSERT INTO sms_messages (
        id, number_id, external_id, sender, body, age_text,
        received_at, is_historical, primary_otp, otp_codes_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let smsMsgSeq = 1;
    for (let i = 1; i <= LEGACY_FIXTURE_COUNTS.smsNumbers; i += 1) {
      const numberId = `sms_legacy_${i}`;
      const digits = `1555010000${i}`;
      const phoneNumber = `+${digits}`;
      const displayNumber = `+1 (555) 010-000${i}`;
      const pairId = `pair_legacy_${i}`;
      const createdAt = baseTs + i * 60_000;

      insertSmsNumber.run(
        numberId,
        phoneNumber,
        digits,
        displayNumber,
        'US',
        'mock_legacy_sms',
        `https://sms.example.test/${digits}`,
        `Legacy SMS ${i}`,
        pairId,
        createdAt
      );

      for (let j = 1; j <= 2; j += 1) {
        const otp = String(200000 + smsMsgSeq);
        insertSmsMessage.run(
          `smsg_legacy_${smsMsgSeq}`,
          numberId,
          `ext_sms_${smsMsgSeq}`,
          'ExampleAuth',
          `Your ExampleAuth OTP is ${otp}`,
          `${j}m ago`,
          createdAt + j * 10_000,
          1,
          otp,
          JSON.stringify([otp]),
          createdAt + j * 10_000
        );
        smsMsgSeq += 1;
      }
    }

    db.prepare('INSERT INTO settings (key, value_json) VALUES (?, ?)').run(
      'app',
      JSON.stringify(DEFAULT_SETTINGS)
    );
  } finally {
    db.close();
  }
  return dbPath;
}
