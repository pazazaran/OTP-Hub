import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { HubDatabase } from '../../src/db/database.js';
import { createLegacySqliteFixture, LEGACY_FIXTURE_COUNTS } from '../helpers/legacy-db-fixture.js';

function readSnapshotCounts(sqliteDb) {
  const inboxes = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM inboxes').get().cnt;
  const messages = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM messages').get().cnt;
  const smsNumbers = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM sms_numbers').get().cnt;
  const smsMessages = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM sms_messages').get().cnt;
  const settings = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM settings').get().cnt;
  const pairs = sqliteDb
    .prepare(
      `SELECT COUNT(*) AS cnt FROM (
        SELECT pair_id FROM inboxes WHERE pair_id IS NOT NULL
        UNION
        SELECT pair_id FROM sms_numbers WHERE pair_id IS NOT NULL
      )`
    )
    .get().cnt;
  return { inboxes, messages, smsNumbers, smsMessages, settings, pairs };
}

describe('SQLite Data-Preserving Migration (F2)', () => {
  let tmpDir;
  let tempDbPath;
  let beforeCounts;
  let hubDb;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmh-migration-'));
    tempDbPath = path.join(tmpDir, 'otp-hub.sqlite');
    createLegacySqliteFixture(tempDbPath);

    const roDb = new DatabaseSync(tempDbPath, { readOnly: true });
    try {
      beforeCounts = readSnapshotCounts(roDb);
    } finally {
      roDb.close();
    }

    assert.equal(beforeCounts.inboxes, LEGACY_FIXTURE_COUNTS.inboxes);
    assert.equal(beforeCounts.messages, LEGACY_FIXTURE_COUNTS.messages);
    assert.equal(beforeCounts.smsNumbers, LEGACY_FIXTURE_COUNTS.smsNumbers);
    assert.equal(beforeCounts.smsMessages, LEGACY_FIXTURE_COUNTS.smsMessages);
    assert.equal(beforeCounts.settings, LEGACY_FIXTURE_COUNTS.settings);
    assert.equal(beforeCounts.pairs, LEGACY_FIXTURE_COUNTS.pairs);
  });

  after(() => {
    try {
      hubDb?.close();
    } catch {
      // ignore
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves 100% of legacy rows, passes foreign_key_check, and scopes legacy NULL rows away from visitor sessions', () => {
    hubDb = new HubDatabase(tempDbPath);
    const afterCounts = readSnapshotCounts(hubDb.db);

    assert.equal(afterCounts.inboxes, beforeCounts.inboxes);
    assert.equal(afterCounts.messages, beforeCounts.messages);
    assert.equal(afterCounts.smsNumbers, beforeCounts.smsNumbers);
    assert.equal(afterCounts.smsMessages, beforeCounts.smsMessages);
    assert.equal(afterCounts.pairs, beforeCounts.pairs);
    assert.ok(afterCounts.settings >= beforeCounts.settings);

    const fkViolations = hubDb.db.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkViolations, []);

    const inboxCols = hubDb.db.prepare('PRAGMA table_info(inboxes)').all().map((c) => c.name);
    assert.ok(inboxCols.includes('session_id'));
    assert.ok(inboxCols.includes('pair_id'));

    const smsCols = hubDb.db.prepare('PRAGMA table_info(sms_numbers)').all().map((c) => c.name);
    assert.ok(smsCols.includes('session_id'));
    assert.ok(smsCols.includes('expires_at'));

    const smsTableRow = hubDb.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sms_numbers'")
      .get();
    assert.match(smsTableRow.sql, /UNIQUE\s*\(\s*session_id\s*,\s*provider\s*,\s*phone_digits\s*\)/i);

    // Legacy NULL rows must not leak to any visitor session
    assert.deepEqual(hubDb.listInboxes({ sessionId: 'ses_visitor_1' }), []);
    assert.deepEqual(hubDb.listSmsNumbers({ sessionId: 'ses_visitor_1' }), []);
    assert.deepEqual(hubDb.listPairs({ sessionId: 'ses_visitor_1' }), []);
    const visitorStats = hubDb.getStats({ sessionId: 'ses_visitor_1' });
    assert.equal(visitorStats.totalInboxes, 0);
    assert.equal(visitorStats.totalSmsNumbers, 0);
    assert.equal(visitorStats.totalSmsMessages, 0);
  });

  it('is idempotent across repeated startups on the migrated database', () => {
    hubDb.close();
    hubDb = new HubDatabase(tempDbPath);

    const secondCounts = readSnapshotCounts(hubDb.db);
    assert.equal(secondCounts.inboxes, beforeCounts.inboxes);
    assert.equal(secondCounts.messages, beforeCounts.messages);
    assert.equal(secondCounts.smsNumbers, beforeCounts.smsNumbers);
    assert.equal(secondCounts.smsMessages, beforeCounts.smsMessages);
    assert.equal(secondCounts.pairs, beforeCounts.pairs);
    assert.deepEqual(hubDb.db.prepare('PRAGMA foreign_key_check').all(), []);
  });

  it('allows distinct sessions to claim the same public SMS number while enforcing per-session uniqueness and isolated settings', () => {
    const numA = hubDb.createSmsNumber({
      id: 'num_mig_a',
      phoneNumber: '+15559990001',
      phoneDigits: '15559990001',
      displayNumber: '+1 (555) 999-0001',
      country: 'US',
      provider: 'mock_sms',
      sourceUrl: 'https://mock.sms/15559990001',
      pairId: 'pair_a',
      sessionId: 'ses_alpha',
    });
    const numB = hubDb.createSmsNumber({
      id: 'num_mig_b',
      phoneNumber: '+15559990001',
      phoneDigits: '15559990001',
      displayNumber: '+1 (555) 999-0001',
      country: 'US',
      provider: 'mock_sms',
      sourceUrl: 'https://mock.sms/15559990001',
      pairId: 'pair_b',
      sessionId: 'ses_beta',
    });

    assert.equal(hubDb.getSmsNumber(numA.id, { sessionId: 'ses_alpha' }).pairId, 'pair_a');
    assert.equal(hubDb.getSmsNumber(numB.id, { sessionId: 'ses_beta' }).pairId, 'pair_b');
    assert.equal(hubDb.getSmsNumber(numA.id, { sessionId: 'ses_beta' }), null);

    assert.throws(() => {
      hubDb.createSmsNumber({
        id: 'num_mig_dup',
        phoneNumber: '+15559990001',
        phoneDigits: '15559990001',
        displayNumber: '+1 (555) 999-0001',
        country: 'US',
        provider: 'mock_sms',
        sourceUrl: 'https://mock.sms/15559990001',
        pairId: 'pair_a2',
        sessionId: 'ses_alpha',
      });
    });

    // Settings isolation
    const baselineGlobal = hubDb.getSettings();
    const updatedA = hubDb.updateSettings({ autoCopyOtp: !baselineGlobal.autoCopyOtp, defaultTtlMinutes: 15 }, 'ses_alpha');
    assert.equal(updatedA.defaultTtlMinutes, 15);
    assert.equal(hubDb.getSettings().defaultTtlMinutes, baselineGlobal.defaultTtlMinutes);
    assert.equal(hubDb.getSettings('ses_beta').defaultTtlMinutes, baselineGlobal.defaultTtlMinutes);

    // Persisted session_secret
    const secret1 = hubDb.getOrCreateSessionSecret();
    assert.ok(typeof secret1 === 'string' && secret1.length >= 32);
    hubDb.close();
    hubDb = new HubDatabase(tempDbPath);
    assert.equal(hubDb.getOrCreateSessionSecret(), secret1);
  });
});
