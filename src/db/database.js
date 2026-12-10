import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_SETTINGS = Object.freeze({
  defaultProvider: 'auto',
  pollIntervalMs: 5000,
  defaultTtlMinutes: 60,
  hideWelcomeEmails: false,
  autoCopyOtp: false,
  soundOnNewMail: true,
  browserNotifications: false,
});

function safeParseJson(str, fallback) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function hasSessionFilter(sessionId) {
  return sessionId !== null && sessionId !== undefined;
}

function mapInboxRow(row, { includeCredentials = false } = {}) {
  if (!row) return null;
  const mapped = {
    id: row.id,
    address: row.address,
    provider: row.provider,
    label: row.label || '',
    tags: safeParseJson(row.tags_json, []),
    status: row.status,
    pairId: row.pair_id || null,
    sessionId: row.session_id ?? null,
    providerAccountId: row.provider_account_id || null,
    meta: safeParseJson(row.meta_json, {}),
    pollIntervalMs: row.poll_interval_ms,
    autoPoll: Boolean(row.auto_poll),
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    lastPolledAt: row.last_polled_at ?? null,
    lastError: row.last_error || null,
    messageCount: Number(row.message_count ?? 0),
    unreadCount: Number(row.unread_count ?? 0),
    latestOtp: row.latest_otp || null,
    latestMessageAt: row.latest_message_at ?? null,
  };
  if (includeCredentials) {
    mapped.credentials = safeParseJson(row.credentials_json, {});
  }
  return mapped;
}

function mapSmsNumberRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    phoneNumber: row.phone_number,
    phoneDigits: row.phone_digits,
    displayNumber: row.display_number || row.phone_number,
    country: row.country || 'INTL',
    provider: row.provider,
    sourceUrl: row.source_url,
    label: row.label || '',
    pairId: row.pair_id || null,
    sessionId: row.session_id ?? null,
    status: row.status || 'active',
    autoPoll: Boolean(row.auto_poll),
    pollIntervalMs: row.poll_interval_ms,
    isPublicShared: Boolean(row.is_public_shared),
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    lastPolledAt: row.last_polled_at ?? null,
    lastError: row.last_error || null,
    messageCount: Number(row.message_count ?? 0),
    unreadCount: Number(row.unread_count ?? 0),
    newCount: Number(row.new_count ?? 0),
    latestOtp: row.latest_otp || null,
    latestMessageAt: row.latest_message_at ?? null,
  };
}

function mapSmsMessageRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    numberId: row.number_id,
    phoneNumber: row.phone_number || undefined,
    displayNumber: row.display_number || undefined,
    country: row.number_country || undefined,
    provider: row.number_provider || undefined,
    externalId: row.external_id,
    sender: row.sender || '',
    body: row.body || '',
    ageText: row.age_text || '',
    receivedAt: row.received_at,
    isRead: Boolean(row.is_read),
    isHistorical: Boolean(row.is_historical),
    primaryOtp: row.primary_otp || null,
    otpCodes: safeParseJson(row.otp_codes_json, []),
    primaryLink: row.primary_link || null,
    actionLinks: safeParseJson(row.action_links_json, []),
    createdAt: row.created_at,
  };
}

function mapMessageRow(row) {
  if (!row) return null;
  const rawMeta = safeParseJson(row.raw_meta_json, {});
  return {
    id: row.id,
    inboxId: row.inbox_id,
    inboxAddress: row.inbox_address || undefined,
    provider: row.inbox_provider || undefined,
    externalId: row.external_id,
    fromAddress: row.from_address,
    fromName: row.from_name,
    toAddress: row.to_address,
    subject: row.subject,
    textBody: row.text_body,
    htmlBody: row.html_body,
    snippet: row.snippet,
    receivedAt: row.received_at,
    isRead: Boolean(row.is_read),
    isWelcome: Boolean(row.is_welcome),
    primaryOtp: row.primary_otp || null,
    otpCodes: safeParseJson(row.otp_codes_json, []),
    primaryLink: row.primary_link || null,
    actionLinks: safeParseJson(row.action_links_json, []),
    allLinks: safeParseJson(row.all_links_json, []),
    rawMeta,
    serviceName: rawMeta.serviceName || null,
    trackerCount: Number(rawMeta.trackerCount || 0),
    recoveryCodes: Array.isArray(rawMeta.recoveryCodes) ? rawMeta.recoveryCodes : [],
    totpUris: Array.isArray(rawMeta.totpUris) ? rawMeta.totpUris : [],
    createdAt: row.created_at,
  };
}

export class HubDatabase {
  constructor(dbPath = ':memory:') {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.init();
  }

  init() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS inboxes (
        id TEXT PRIMARY KEY,
        address TEXT NOT NULL,
        provider TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        pair_id TEXT,
        session_id TEXT,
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

      CREATE INDEX IF NOT EXISTS idx_inboxes_status ON inboxes(status, auto_poll);
      CREATE INDEX IF NOT EXISTS idx_inboxes_created_at ON inboxes(created_at DESC);

      CREATE TABLE IF NOT EXISTS messages (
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

      CREATE INDEX IF NOT EXISTS idx_messages_inbox_received ON messages(inbox_id, received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_received_at ON messages(received_at DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sms_numbers (
        id TEXT PRIMARY KEY,
        phone_number TEXT NOT NULL,
        phone_digits TEXT NOT NULL,
        display_number TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT 'INTL',
        provider TEXT NOT NULL,
        source_url TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        pair_id TEXT,
        session_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        auto_poll INTEGER NOT NULL DEFAULT 1,
        poll_interval_ms INTEGER NOT NULL DEFAULT 8000,
        is_public_shared INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        last_polled_at INTEGER,
        last_error TEXT,
        UNIQUE(session_id, provider, phone_digits)
      );

      CREATE INDEX IF NOT EXISTS idx_sms_numbers_status ON sms_numbers(status, auto_poll);
      CREATE INDEX IF NOT EXISTS idx_sms_numbers_created_at ON sms_numbers(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sms_numbers_pair_id ON sms_numbers(pair_id);
      CREATE INDEX IF NOT EXISTS idx_messages_otp ON messages(primary_otp);

      CREATE TABLE IF NOT EXISTS sms_messages (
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

      CREATE INDEX IF NOT EXISTS idx_sms_messages_number_received ON sms_messages(number_id, received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sms_messages_received_at ON sms_messages(received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sms_messages_otp ON sms_messages(primary_otp);
    `);

    // Safe backwards-compatible migration for existing inboxes table
    const inboxCols = this.db.prepare('PRAGMA table_info(inboxes)').all();
    if (!inboxCols.some((c) => c.name === 'pair_id')) {
      this.db.exec('ALTER TABLE inboxes ADD COLUMN pair_id TEXT;');
    }
    if (!inboxCols.some((c) => c.name === 'session_id')) {
      this.db.exec('ALTER TABLE inboxes ADD COLUMN session_id TEXT;');
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_inboxes_pair_id ON inboxes(pair_id);
      CREATE INDEX IF NOT EXISTS idx_inboxes_session ON inboxes(session_id);
    `);

    // Safe backwards-compatible migration for existing sms_numbers table
    const smsCols = this.db.prepare('PRAGMA table_info(sms_numbers)').all();
    const hasSmsSessionId = smsCols.some((c) => c.name === 'session_id');
    const hasSmsExpiresAt = smsCols.some((c) => c.name === 'expires_at');
    const smsTableRow = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sms_numbers'")
      .get();
    const smsTableSql = smsTableRow?.sql || '';
    const hasScopedUnique = /UNIQUE\s*\(\s*session_id\s*,\s*provider\s*,\s*phone_digits\s*\)/i.test(smsTableSql);
    const needsSmsRebuild = !hasSmsSessionId || !hasScopedUnique;

    if (needsSmsRebuild) {
      const selectSessionId = hasSmsSessionId ? 'session_id' : 'NULL';
      const selectExpiresAt = hasSmsExpiresAt ? 'expires_at' : 'NULL';
      this.db.exec('PRAGMA foreign_keys = OFF;');
      try {
        this.db.exec('BEGIN IMMEDIATE;');
        try {
          this.db.exec(`
            CREATE TABLE sms_numbers_new (
              id TEXT PRIMARY KEY,
              phone_number TEXT NOT NULL,
              phone_digits TEXT NOT NULL,
              display_number TEXT NOT NULL,
              country TEXT NOT NULL DEFAULT 'INTL',
              provider TEXT NOT NULL,
              source_url TEXT NOT NULL,
              label TEXT NOT NULL DEFAULT '',
              pair_id TEXT,
              session_id TEXT,
              status TEXT NOT NULL DEFAULT 'active',
              auto_poll INTEGER NOT NULL DEFAULT 1,
              poll_interval_ms INTEGER NOT NULL DEFAULT 8000,
              is_public_shared INTEGER NOT NULL DEFAULT 1,
              created_at INTEGER NOT NULL,
              expires_at INTEGER,
              last_polled_at INTEGER,
              last_error TEXT,
              UNIQUE(session_id, provider, phone_digits)
            );

            INSERT INTO sms_numbers_new (
              id, phone_number, phone_digits, display_number, country,
              provider, source_url, label, pair_id, session_id, status,
              auto_poll, poll_interval_ms, is_public_shared,
              created_at, expires_at, last_polled_at, last_error
            )
            SELECT
              id, phone_number, phone_digits, display_number, country,
              provider, source_url, label, pair_id, ${selectSessionId}, status,
              auto_poll, poll_interval_ms, is_public_shared,
              created_at, ${selectExpiresAt}, last_polled_at, last_error
            FROM sms_numbers;

            DROP TABLE sms_numbers;
            ALTER TABLE sms_numbers_new RENAME TO sms_numbers;

            CREATE INDEX IF NOT EXISTS idx_sms_numbers_status ON sms_numbers(status, auto_poll);
            CREATE INDEX IF NOT EXISTS idx_sms_numbers_created_at ON sms_numbers(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_sms_numbers_pair_id ON sms_numbers(pair_id);
            CREATE INDEX IF NOT EXISTS idx_sms_numbers_session ON sms_numbers(session_id);
          `);
          this.db.exec('COMMIT;');
        } catch (err) {
          this.db.exec('ROLLBACK;');
          throw err;
        }
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON;');
      }

      const fkViolations = this.db.prepare('PRAGMA foreign_key_check').all();
      if (fkViolations.length > 0) {
        throw new Error(`SQLite foreign_key_check failed after migration: ${JSON.stringify(fkViolations)}`);
      }
    } else if (!hasSmsExpiresAt) {
      this.db.exec('ALTER TABLE sms_numbers ADD COLUMN expires_at INTEGER;');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_sms_numbers_session ON sms_numbers(session_id);');

    const existing = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get('app');
    if (!existing) {
      this.db
        .prepare('INSERT INTO settings (key, value_json) VALUES (?, ?)')
        .run('app', JSON.stringify(DEFAULT_SETTINGS));
    }
  }

  createInbox(inbox) {
    const stmt = this.db.prepare(`
      INSERT INTO inboxes (
        id, address, provider, label, tags_json, status, pair_id, session_id,
        provider_account_id, credentials_json, meta_json,
        poll_interval_ms, auto_poll, created_at, expires_at,
        last_polled_at, last_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      inbox.id,
      inbox.address,
      inbox.provider,
      inbox.label || '',
      JSON.stringify(inbox.tags || []),
      inbox.status || 'active',
      inbox.pairId ?? null,
      inbox.sessionId ?? null,
      inbox.providerAccountId ?? null,
      JSON.stringify(inbox.credentials || {}),
      JSON.stringify(inbox.meta || {}),
      inbox.pollIntervalMs ?? 5000,
      inbox.autoPoll === false ? 0 : 1,
      inbox.createdAt ?? Date.now(),
      inbox.expiresAt ?? null,
      inbox.lastPolledAt ?? null,
      inbox.lastError ?? null
    );

    return this.getInbox(inbox.id);
  }

  getInbox(id, { includeCredentials = false, sessionId = null } = {}) {
    const where = ['i.id = ?'];
    const params = [id];
    if (hasSessionFilter(sessionId)) {
      where.push('i.session_id = ?');
      params.push(sessionId);
    }
    const row = this.db
      .prepare(`
        SELECT
          i.*,
          COUNT(m.id) AS message_count,
          COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
          MAX(m.received_at) AS latest_message_at,
          (
            SELECT m2.primary_otp
            FROM messages m2
            WHERE m2.inbox_id = i.id AND m2.primary_otp IS NOT NULL
            ORDER BY m2.received_at DESC, m2.created_at DESC
            LIMIT 1
          ) AS latest_otp
        FROM inboxes i
        LEFT JOIN messages m ON m.inbox_id = i.id
        WHERE ${where.join(' AND ')}
        GROUP BY i.id
      `)
      .get(...params);
    return mapInboxRow(row, { includeCredentials });
  }

  listInboxes({ status = null, sessionId = null, includeCredentials = false } = {}) {
    const where = [];
    const params = [];
    if (status) {
      where.push('i.status = ?');
      params.push(status);
    }
    if (hasSessionFilter(sessionId)) {
      where.push('i.session_id = ?');
      params.push(sessionId);
    }
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT
          i.*,
          COUNT(m.id) AS message_count,
          COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
          MAX(m.received_at) AS latest_message_at,
          (
            SELECT m2.primary_otp
            FROM messages m2
            WHERE m2.inbox_id = i.id AND m2.primary_otp IS NOT NULL
            ORDER BY m2.received_at DESC, m2.created_at DESC
            LIMIT 1
          ) AS latest_otp
        FROM inboxes i
        LEFT JOIN messages m ON m.inbox_id = i.id
        ${whereClause}
        GROUP BY i.id
        ORDER BY i.created_at DESC
      `)
      .all(...params);
    return rows.map((row) => mapInboxRow(row, { includeCredentials }));
  }

  getActiveAutoPollInboxes() {
    const rows = this.db
      .prepare(`
        SELECT i.*, 0 AS message_count, 0 AS unread_count, NULL AS latest_message_at, NULL AS latest_otp
        FROM inboxes i
        WHERE i.status = 'active' AND i.auto_poll = 1
        ORDER BY COALESCE(i.last_polled_at, 0) ASC
      `)
      .all();
    return rows.map((row) => mapInboxRow(row, { includeCredentials: true }));
  }

  updateInbox(id, patch = {}, { sessionId = null } = {}) {
    const assignments = [];
    const values = [];

    const assign = (col, val) => {
      assignments.push(`${col} = ?`);
      values.push(val);
    };

    if (patch.label !== undefined) assign('label', String(patch.label));
    if (patch.tags !== undefined) assign('tags_json', JSON.stringify(patch.tags));
    if (patch.status !== undefined) assign('status', String(patch.status));
    if (patch.providerAccountId !== undefined) assign('provider_account_id', patch.providerAccountId);
    if (patch.credentials !== undefined) assign('credentials_json', JSON.stringify(patch.credentials));
    if (patch.meta !== undefined) assign('meta_json', JSON.stringify(patch.meta));
    if (patch.pollIntervalMs !== undefined) assign('poll_interval_ms', Number(patch.pollIntervalMs));
    if (patch.autoPoll !== undefined) assign('auto_poll', patch.autoPoll ? 1 : 0);
    if (patch.expiresAt !== undefined) assign('expires_at', patch.expiresAt);
    if (patch.lastPolledAt !== undefined) assign('last_polled_at', patch.lastPolledAt);
    if (patch.lastError !== undefined) assign('last_error', patch.lastError);

    if (assignments.length === 0) {
      return this.getInbox(id, { sessionId });
    }

    values.push(id);
    if (hasSessionFilter(sessionId)) {
      values.push(sessionId);
      this.db
        .prepare(`UPDATE inboxes SET ${assignments.join(', ')} WHERE id = ? AND session_id = ?`)
        .run(...values);
    } else {
      this.db.prepare(`UPDATE inboxes SET ${assignments.join(', ')} WHERE id = ?`).run(...values);
    }
    return this.getInbox(id, { sessionId });
  }

  deleteInbox(id, { sessionId = null } = {}) {
    const result = hasSessionFilter(sessionId)
      ? this.db.prepare('DELETE FROM inboxes WHERE id = ? AND session_id = ?').run(id, sessionId)
      : this.db.prepare('DELETE FROM inboxes WHERE id = ?').run(id);
    return result.changes > 0;
  }

  getKnownExternalIds(inboxId) {
    const rows = this.db
      .prepare('SELECT external_id FROM messages WHERE inbox_id = ?')
      .all(inboxId);
    return new Set(rows.map((r) => r.external_id));
  }

  insertMessageIfNew(msg) {
    const result = this.db
      .prepare(`
        INSERT OR IGNORE INTO messages (
          id, inbox_id, external_id, from_address, from_name, to_address,
          subject, text_body, html_body, snippet, received_at, is_read,
          is_welcome, primary_otp, otp_codes_json, primary_link,
          action_links_json, all_links_json, raw_meta_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        msg.id,
        msg.inboxId,
        msg.externalId,
        msg.fromAddress || '',
        msg.fromName || '',
        msg.toAddress || '',
        msg.subject || '',
        msg.textBody || '',
        msg.htmlBody || '',
        msg.snippet || '',
        msg.receivedAt ?? Date.now(),
        msg.isRead ? 1 : 0,
        msg.isWelcome ? 1 : 0,
        msg.primaryOtp ?? null,
        JSON.stringify(msg.otpCodes || []),
        msg.primaryLink ?? null,
        JSON.stringify(msg.actionLinks || []),
        JSON.stringify(msg.allLinks || []),
        JSON.stringify(msg.rawMeta || {}),
        msg.createdAt ?? Date.now()
      );

    if (result.changes === 0) {
      return { inserted: false, message: null };
    }
    return { inserted: true, message: this.getMessage(msg.id) };
  }

  getMessage(id, { sessionId = null } = {}) {
    const where = ['m.id = ?'];
    const params = [id];
    if (hasSessionFilter(sessionId)) {
      where.push('i.session_id = ?');
      params.push(sessionId);
    }
    const row = this.db
      .prepare(`
        SELECT m.*, i.address AS inbox_address, i.provider AS inbox_provider
        FROM messages m
        JOIN inboxes i ON i.id = m.inbox_id
        WHERE ${where.join(' AND ')}
      `)
      .get(...params);
    return mapMessageRow(row);
  }

  listMessages(filters = {}) {
    const where = [];
    const params = [];

    if (hasSessionFilter(filters.sessionId)) {
      where.push('i.session_id = ?');
      params.push(filters.sessionId);
    }
    if (filters.inboxId) {
      where.push('m.inbox_id = ?');
      params.push(filters.inboxId);
    }
    if (filters.otpOnly) {
      where.push('m.primary_otp IS NOT NULL');
    }
    if (filters.hasLinkOnly) {
      where.push('m.primary_link IS NOT NULL');
    }
    if (filters.unreadOnly) {
      where.push('m.is_read = 0');
    }
    if (filters.hideWelcome) {
      where.push('m.is_welcome = 0');
    }
    if (filters.since !== undefined && filters.since !== null && Number.isFinite(Number(filters.since))) {
      where.push('m.received_at >= ?');
      params.push(Number(filters.since));
    }
    if (filters.search && String(filters.search).trim()) {
      const like = `%${String(filters.search).trim()}%`;
      where.push('(m.subject LIKE ? OR m.from_address LIKE ? OR m.from_name LIKE ? OR m.text_body LIKE ? OR COALESCE(m.primary_otp, \'\') LIKE ?)');
      params.push(like, like, like, like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rawLimit = Number(filters.limit || 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 100;
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT m.*, i.address AS inbox_address, i.provider AS inbox_provider
        FROM messages m
        JOIN inboxes i ON i.id = m.inbox_id
        ${whereSql}
        ORDER BY m.received_at DESC, m.created_at DESC
        LIMIT ?
      `)
      .all(...params);

    return rows.map(mapMessageRow);
  }

  markMessageRead(id, isRead = true, { sessionId = null } = {}) {
    const res = hasSessionFilter(sessionId)
      ? this.db
          .prepare('UPDATE messages SET is_read = ? WHERE id = ? AND inbox_id IN (SELECT id FROM inboxes WHERE session_id = ?)')
          .run(isRead ? 1 : 0, id, sessionId)
      : this.db
          .prepare('UPDATE messages SET is_read = ? WHERE id = ?')
          .run(isRead ? 1 : 0, id);
    if (res.changes === 0) return null;
    return this.getMessage(id, { sessionId });
  }

  deleteMessage(id, { sessionId = null } = {}) {
    const res = hasSessionFilter(sessionId)
      ? this.db
          .prepare('DELETE FROM messages WHERE id = ? AND inbox_id IN (SELECT id FROM inboxes WHERE session_id = ?)')
          .run(id, sessionId)
      : this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    return res.changes > 0;
  }

  markAllMessagesRead({ sessionId = null, channel = 'all' } = {}) {
    if (!hasSessionFilter(sessionId)) {
      return { mailUpdated: 0, smsUpdated: 0, totalUpdated: 0 };
    }
    const mode = String(channel || 'all').toLowerCase();
    let mailUpdated = 0;
    let smsUpdated = 0;
    if (mode === 'all' || mode === 'mail') {
      const resMail = this.db
        .prepare(
          'UPDATE messages SET is_read = 1 WHERE is_read = 0 AND inbox_id IN (SELECT id FROM inboxes WHERE session_id = ?)'
        )
        .run(sessionId);
      mailUpdated = Number(resMail.changes || 0);
    }
    if (mode === 'all' || mode === 'sms') {
      const resSms = this.db
        .prepare(
          'UPDATE sms_messages SET is_read = 1 WHERE is_read = 0 AND number_id IN (SELECT id FROM sms_numbers WHERE session_id = ?)'
        )
        .run(sessionId);
      smsUpdated = Number(resSms.changes || 0);
    }
    return {
      mailUpdated,
      smsUpdated,
      totalUpdated: mailUpdated + smsUpdated,
    };
  }

  // --- Temp-SMS Numbers & Messages ---

  createSmsNumber(num) {
    this.db
      .prepare(`
        INSERT INTO sms_numbers (
          id, phone_number, phone_digits, display_number, country,
          provider, source_url, label, pair_id, session_id, status,
          auto_poll, poll_interval_ms, is_public_shared,
          created_at, expires_at, last_polled_at, last_error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        num.id,
        num.phoneNumber,
        num.phoneDigits,
        num.displayNumber || num.phoneNumber,
        num.country || 'INTL',
        num.provider,
        num.sourceUrl,
        num.label || '',
        num.pairId ?? null,
        num.sessionId ?? null,
        num.status || 'active',
        num.autoPoll === false ? 0 : 1,
        num.pollIntervalMs ?? 8000,
        num.isPublicShared === false ? 0 : 1,
        num.createdAt ?? Date.now(),
        num.expiresAt ?? null,
        num.lastPolledAt ?? null,
        num.lastError ?? null
      );

    return this.getSmsNumber(num.id);
  }

  getSmsNumber(id, { sessionId = null } = {}) {
    const where = ['n.id = ?'];
    const params = [id];
    if (hasSessionFilter(sessionId)) {
      where.push('n.session_id = ?');
      params.push(sessionId);
    }
    const row = this.db
      .prepare(`
        SELECT
          n.*,
          COUNT(m.id) AS message_count,
          COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
          COALESCE(SUM(CASE WHEN m.is_historical = 0 THEN 1 ELSE 0 END), 0) AS new_count,
          MAX(m.received_at) AS latest_message_at,
          (
            SELECT m2.primary_otp
            FROM sms_messages m2
            WHERE m2.number_id = n.id AND m2.primary_otp IS NOT NULL
            ORDER BY m2.is_historical ASC, m2.received_at DESC, m2.created_at DESC
            LIMIT 1
          ) AS latest_otp
        FROM sms_numbers n
        LEFT JOIN sms_messages m ON m.number_id = n.id
        WHERE ${where.join(' AND ')}
        GROUP BY n.id
      `)
      .get(...params);
    return mapSmsNumberRow(row);
  }

  getSmsNumberByProviderDigits(provider, phoneDigits, { sessionId = null } = {}) {
    if (hasSessionFilter(sessionId)) {
      const row = this.db
        .prepare('SELECT id FROM sms_numbers WHERE session_id = ? AND provider = ? AND phone_digits = ?')
        .get(sessionId, provider, phoneDigits);
      return row ? this.getSmsNumber(row.id, { sessionId }) : null;
    }
    const row = this.db
      .prepare('SELECT id FROM sms_numbers WHERE session_id IS NULL AND provider = ? AND phone_digits = ?')
      .get(provider, phoneDigits);
    return row ? this.getSmsNumber(row.id) : null;
  }

  listSmsNumbers({ status = null, sessionId = null } = {}) {
    const where = [];
    const params = [];
    if (status) {
      where.push('n.status = ?');
      params.push(status);
    }
    if (hasSessionFilter(sessionId)) {
      where.push('n.session_id = ?');
      params.push(sessionId);
    }
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT
          n.*,
          COUNT(m.id) AS message_count,
          COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
          COALESCE(SUM(CASE WHEN m.is_historical = 0 THEN 1 ELSE 0 END), 0) AS new_count,
          MAX(m.received_at) AS latest_message_at,
          (
            SELECT m2.primary_otp
            FROM sms_messages m2
            WHERE m2.number_id = n.id AND m2.primary_otp IS NOT NULL
            ORDER BY m2.is_historical ASC, m2.received_at DESC, m2.created_at DESC
            LIMIT 1
          ) AS latest_otp
        FROM sms_numbers n
        LEFT JOIN sms_messages m ON m.number_id = n.id
        ${whereClause}
        GROUP BY n.id
        ORDER BY n.created_at DESC
      `)
      .all(...params);
    return rows.map(mapSmsNumberRow);
  }

  getActiveAutoPollSmsNumbers() {
    const rows = this.db
      .prepare(`
        SELECT n.*, 0 AS message_count, 0 AS unread_count, 0 AS new_count, NULL AS latest_message_at, NULL AS latest_otp
        FROM sms_numbers n
        WHERE n.status = 'active' AND n.auto_poll = 1
        ORDER BY COALESCE(n.last_polled_at, 0) ASC
      `)
      .all();
    return rows.map(mapSmsNumberRow);
  }

  updateSmsNumber(id, patch = {}, { sessionId = null } = {}) {
    const assignments = [];
    const values = [];
    const assign = (col, val) => {
      assignments.push(`${col} = ?`);
      values.push(val);
    };

    if (patch.label !== undefined) assign('label', String(patch.label));
    if (patch.pairId !== undefined) assign('pair_id', patch.pairId);
    if (patch.status !== undefined) assign('status', String(patch.status));
    if (patch.autoPoll !== undefined) assign('auto_poll', patch.autoPoll ? 1 : 0);
    if (patch.pollIntervalMs !== undefined) assign('poll_interval_ms', Number(patch.pollIntervalMs));
    if (patch.expiresAt !== undefined) assign('expires_at', patch.expiresAt);
    if (patch.lastPolledAt !== undefined) assign('last_polled_at', patch.lastPolledAt);
    if (patch.lastError !== undefined) assign('last_error', patch.lastError);

    if (assignments.length === 0) return this.getSmsNumber(id, { sessionId });
    values.push(id);
    if (hasSessionFilter(sessionId)) {
      values.push(sessionId);
      this.db
        .prepare(`UPDATE sms_numbers SET ${assignments.join(', ')} WHERE id = ? AND session_id = ?`)
        .run(...values);
    } else {
      this.db.prepare(`UPDATE sms_numbers SET ${assignments.join(', ')} WHERE id = ?`).run(...values);
    }
    return this.getSmsNumber(id, { sessionId });
  }

  deleteSmsNumber(id, { sessionId = null } = {}) {
    const res = hasSessionFilter(sessionId)
      ? this.db.prepare('DELETE FROM sms_numbers WHERE id = ? AND session_id = ?').run(id, sessionId)
      : this.db.prepare('DELETE FROM sms_numbers WHERE id = ?').run(id);
    return res.changes > 0;
  }

  getKnownSmsExternalIds(numberId) {
    const rows = this.db
      .prepare('SELECT external_id FROM sms_messages WHERE number_id = ?')
      .all(numberId);
    return new Set(rows.map((r) => r.external_id));
  }

  insertSmsMessageIfNew(msg) {
    const result = this.db
      .prepare(`
        INSERT OR IGNORE INTO sms_messages (
          id, number_id, external_id, sender, body, age_text,
          received_at, is_read, is_historical, primary_otp,
          otp_codes_json, primary_link, action_links_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        msg.id,
        msg.numberId,
        msg.externalId,
        msg.sender || '',
        msg.body || '',
        msg.ageText || '',
        msg.receivedAt ?? Date.now(),
        msg.isRead ? 1 : 0,
        msg.isHistorical ? 1 : 0,
        msg.primaryOtp ?? null,
        JSON.stringify(msg.otpCodes || []),
        msg.primaryLink ?? null,
        JSON.stringify(msg.actionLinks || []),
        msg.createdAt ?? Date.now()
      );

    if (result.changes === 0) {
      return { inserted: false, message: null };
    }
    return { inserted: true, message: this.getSmsMessage(msg.id) };
  }

  getSmsMessage(id, { sessionId = null } = {}) {
    const where = ['m.id = ?'];
    const params = [id];
    if (hasSessionFilter(sessionId)) {
      where.push('n.session_id = ?');
      params.push(sessionId);
    }
    const row = this.db
      .prepare(`
        SELECT m.*, n.phone_number, n.display_number, n.country AS number_country, n.provider AS number_provider
        FROM sms_messages m
        JOIN sms_numbers n ON n.id = m.number_id
        WHERE ${where.join(' AND ')}
      `)
      .get(...params);
    return mapSmsMessageRow(row);
  }

  listSmsMessages(filters = {}) {
    const where = [];
    const params = [];

    if (hasSessionFilter(filters.sessionId)) {
      where.push('n.session_id = ?');
      params.push(filters.sessionId);
    }
    if (filters.numberId) {
      where.push('m.number_id = ?');
      params.push(filters.numberId);
    }
    if (filters.otpOnly) {
      where.push('m.primary_otp IS NOT NULL');
    }
    if (filters.hasLinkOnly) {
      where.push('m.primary_link IS NOT NULL');
    }
    if (filters.unreadOnly) {
      where.push('m.is_read = 0');
    }
    if (filters.hideHistorical) {
      where.push('m.is_historical = 0');
    }
    if (filters.since !== undefined && filters.since !== null && Number.isFinite(Number(filters.since))) {
      where.push('m.received_at >= ?');
      params.push(Number(filters.since));
    }
    if (filters.search && String(filters.search).trim()) {
      const like = `%${String(filters.search).trim()}%`;
      where.push('(m.sender LIKE ? OR m.body LIKE ? OR COALESCE(m.primary_otp, \'\') LIKE ?)');
      params.push(like, like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rawLimit = Number(filters.limit || 150);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 150;
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT m.*, n.phone_number, n.display_number, n.country AS number_country, n.provider AS number_provider
        FROM sms_messages m
        JOIN sms_numbers n ON n.id = m.number_id
        ${whereSql}
        ORDER BY m.is_historical ASC, m.received_at DESC, m.created_at DESC
        LIMIT ?
      `)
      .all(...params);

    return rows.map(mapSmsMessageRow);
  }

  markSmsMessageRead(id, isRead = true, { sessionId = null } = {}) {
    const res = hasSessionFilter(sessionId)
      ? this.db
          .prepare('UPDATE sms_messages SET is_read = ? WHERE id = ? AND number_id IN (SELECT id FROM sms_numbers WHERE session_id = ?)')
          .run(isRead ? 1 : 0, id, sessionId)
      : this.db
          .prepare('UPDATE sms_messages SET is_read = ? WHERE id = ?')
          .run(isRead ? 1 : 0, id);
    if (res.changes === 0) return null;
    return this.getSmsMessage(id, { sessionId });
  }

  deleteSmsMessage(id, { sessionId = null } = {}) {
    const res = hasSessionFilter(sessionId)
      ? this.db
          .prepare('DELETE FROM sms_messages WHERE id = ? AND number_id IN (SELECT id FROM sms_numbers WHERE session_id = ?)')
          .run(id, sessionId)
      : this.db.prepare('DELETE FROM sms_messages WHERE id = ?').run(id);
    return res.changes > 0;
  }

  getOrCreateSessionSecret() {
    const existing = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get('session_secret');
    const parsed = safeParseJson(existing?.value_json, null);
    if (typeof parsed === 'string' && parsed.length >= 32) {
      return parsed;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)')
      .run('session_secret', JSON.stringify(generated));
    const after = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get('session_secret');
    const afterParsed = safeParseJson(after?.value_json, null);
    return typeof afterParsed === 'string' && afterParsed.length >= 32 ? afterParsed : generated;
  }

  getSettings(sessionId = null) {
    const globalRow = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get('app');
    const globalSaved = safeParseJson(globalRow?.value_json, {});
    if (!sessionId) {
      return { ...DEFAULT_SETTINGS, ...globalSaved };
    }
    const sessionRow = this.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(`app:${sessionId}`);
    const sessionSaved = safeParseJson(sessionRow?.value_json, {});
    return { ...DEFAULT_SETTINGS, ...globalSaved, ...sessionSaved };
  }

  updateSettings(patch = {}, sessionId = null) {
    const current = this.getSettings(sessionId);
    const next = { ...current };

    if (typeof patch.defaultProvider === 'string' && patch.defaultProvider.trim()) {
      next.defaultProvider = patch.defaultProvider.trim();
    }
    if (patch.pollIntervalMs !== undefined) {
      const val = Number(patch.pollIntervalMs);
      if (Number.isFinite(val)) {
        next.pollIntervalMs = Math.max(2000, Math.min(300000, Math.round(val)));
      }
    }
    if (patch.defaultTtlMinutes !== undefined) {
      const val = Number(patch.defaultTtlMinutes);
      if (Number.isFinite(val)) {
        next.defaultTtlMinutes = Math.max(1, Math.min(10080, Math.round(val)));
      }
    }
    if (typeof patch.hideWelcomeEmails === 'boolean') next.hideWelcomeEmails = patch.hideWelcomeEmails;
    if (typeof patch.autoCopyOtp === 'boolean') next.autoCopyOtp = patch.autoCopyOtp;
    if (typeof patch.soundOnNewMail === 'boolean') next.soundOnNewMail = patch.soundOnNewMail;
    if (typeof patch.browserNotifications === 'boolean') next.browserNotifications = patch.browserNotifications;

    const key = sessionId ? `app:${sessionId}` : 'app';
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)')
      .run(key, JSON.stringify(next));
    return next;
  }

  getStats(options = {}) {
    const sessionId = typeof options === 'string' ? options : options?.sessionId ?? null;
    const scoped = hasSessionFilter(sessionId);

    const inboxRow = scoped
      ? this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_inboxes,
              COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active_inboxes
            FROM inboxes
            WHERE session_id = ?
          `)
          .get(sessionId)
      : this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_inboxes,
              COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active_inboxes
            FROM inboxes
          `)
          .get();

    const msgRow = scoped
      ? this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_messages,
              COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_messages,
              COALESCE(SUM(CASE WHEN m.primary_otp IS NOT NULL THEN 1 ELSE 0 END), 0) AS otp_messages
            FROM messages m
            JOIN inboxes i ON i.id = m.inbox_id
            WHERE i.session_id = ?
          `)
          .get(sessionId)
      : this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_messages,
              COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_messages,
              COALESCE(SUM(CASE WHEN primary_otp IS NOT NULL THEN 1 ELSE 0 END), 0) AS otp_messages
            FROM messages
          `)
          .get();

    const smsNumRow = scoped
      ? this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_sms_numbers,
              COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active_sms_numbers
            FROM sms_numbers
            WHERE session_id = ?
          `)
          .get(sessionId)
      : this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_sms_numbers,
              COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active_sms_numbers
            FROM sms_numbers
          `)
          .get();

    const smsMsgRow = scoped
      ? this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_sms_messages,
              COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_sms_messages,
              COALESCE(SUM(CASE WHEN m.primary_otp IS NOT NULL THEN 1 ELSE 0 END), 0) AS sms_otp_messages
            FROM sms_messages m
            JOIN sms_numbers n ON n.id = m.number_id
            WHERE n.session_id = ?
          `)
          .get(sessionId)
      : this.db
          .prepare(`
            SELECT
              COUNT(*) AS total_sms_messages,
              COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_sms_messages,
              COALESCE(SUM(CASE WHEN primary_otp IS NOT NULL THEN 1 ELSE 0 END), 0) AS sms_otp_messages
            FROM sms_messages
          `)
          .get();

    const otpMessages = Number(msgRow?.otp_messages ?? 0);
    const smsOtpMessages = Number(smsMsgRow?.sms_otp_messages ?? 0);

    return {
      totalInboxes: Number(inboxRow?.total_inboxes ?? 0),
      activeInboxes: Number(inboxRow?.active_inboxes ?? 0),
      totalMessages: Number(msgRow?.total_messages ?? 0),
      unreadMessages: Number(msgRow?.unread_messages ?? 0),
      otpMessages,
      totalSmsNumbers: Number(smsNumRow?.total_sms_numbers ?? 0),
      activeSmsNumbers: Number(smsNumRow?.active_sms_numbers ?? 0),
      totalSmsMessages: Number(smsMsgRow?.total_sms_messages ?? 0),
      unreadSmsMessages: Number(smsMsgRow?.unread_sms_messages ?? 0),
      smsOtpMessages,
      totalOtpMessages: otpMessages + smsOtpMessages,
    };
  }

  countActiveChannels(sessionId) {
    if (!sessionId) {
      return { inboxes: 0, smsNumbers: 0, total: 0 };
    }
    const inboxRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM inboxes WHERE session_id = ? AND status = 'active'`)
      .get(sessionId);
    const smsRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM sms_numbers WHERE session_id = ? AND status = 'active'`)
      .get(sessionId);
    const inboxes = Number(inboxRow?.cnt ?? 0);
    const smsNumbers = Number(smsRow?.cnt ?? 0);
    return {
      inboxes,
      smsNumbers,
      total: inboxes + smsNumbers,
    };
  }

  getActiveInboxCountsByProvider() {
    const rows = this.db
      .prepare(`SELECT provider, COUNT(*) AS cnt FROM inboxes WHERE status = 'active' GROUP BY provider`)
      .all();
    const counts = {};
    for (const row of rows) {
      counts[row.provider] = Number(row.cnt || 0);
    }
    return counts;
  }

  listPairs(options = {}) {
    const sessionId = typeof options === 'string' ? options : options?.sessionId ?? null;
    const inboxes = this.listInboxes({ sessionId });
    const numbers = this.listSmsNumbers({ sessionId });
    const byPair = new Map();

    const ensure = (pairId) => {
      if (!byPair.has(pairId)) {
        byPair.set(pairId, {
          pairId,
          label: '',
          createdAt: 0,
          inbox: null,
          smsNumber: null,
          persona: null,
          unreadCount: 0,
          latestOtp: null,
        });
      }
      return byPair.get(pairId);
    };

    for (const inb of inboxes) {
      if (!inb.pairId) continue;
      const entry = ensure(inb.pairId);
      entry.inbox = inb;
      if (inb.label) entry.label = inb.label;
      if (inb.meta?.persona) entry.persona = inb.meta.persona;
      entry.createdAt = Math.max(entry.createdAt, inb.createdAt || 0);
      entry.unreadCount += inb.unreadCount || 0;
      if (inb.latestOtp && !entry.latestOtp) entry.latestOtp = inb.latestOtp;
    }

    for (const num of numbers) {
      if (!num.pairId) continue;
      const entry = ensure(num.pairId);
      entry.smsNumber = num;
      if (!entry.label && num.label) entry.label = num.label;
      entry.createdAt = Math.max(entry.createdAt, num.createdAt || 0);
      entry.unreadCount += num.unreadCount || 0;
      if (num.latestOtp && !entry.latestOtp) entry.latestOtp = num.latestOtp;
    }

    return Array.from(byPair.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  getPair(pairId, options = {}) {
    const sessionId = typeof options === 'string' ? options : options?.sessionId ?? null;
    return this.listPairs({ sessionId }).find((p) => p.pairId === pairId) || null;
  }

  pruneExpiredData({ retentionMs = 24 * 3_600_000, now = Date.now() } = {}) {
    const safeRetentionMs = Math.max(60_000, Number(retentionMs) || 24 * 3_600_000);
    const cutoff = now - safeRetentionMs;

    let deletedInboxes = 0;
    let deletedSmsNumbers = 0;
    let deletedSettings = 0;

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const inbRes = this.db
        .prepare('DELETE FROM inboxes WHERE expires_at IS NOT NULL AND expires_at < ?')
        .run(cutoff);
      deletedInboxes = Number(inbRes?.changes || 0);

      const smsRes = this.db
        .prepare('DELETE FROM sms_numbers WHERE expires_at IS NOT NULL AND expires_at < ?')
        .run(cutoff);
      deletedSmsNumbers = Number(smsRes?.changes || 0);

      const setRes = this.db
        .prepare(`
          DELETE FROM settings
          WHERE key LIKE 'app:%'
            AND NOT EXISTS (SELECT 1 FROM inboxes i WHERE i.session_id = substr(settings.key, 5))
            AND NOT EXISTS (SELECT 1 FROM sms_numbers s WHERE s.session_id = substr(settings.key, 5))
        `)
        .run();
      deletedSettings = Number(setRes?.changes || 0);

      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    return { deletedInboxes, deletedSmsNumbers, deletedSettings };
  }

  close() {
    this.db.close();
  }
}
