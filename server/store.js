const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const { DatabaseSync } = require('node:sqlite');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const randomKey = () => crypto.randomBytes(32).toString('base64url');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 32, SCRYPT), key);
}

// Holds the admin login, browser sessions and paired devices.
// Session tokens and device keys are only ever stored as hashes.
class Store {
  constructor(dataDir) {
    let file = ':memory:';
    if (dataDir) {
      fs.mkdirSync(dataDir, { recursive: true });
      file = path.join(dataDir, 'pocketsentry.db');
    }
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen INTEGER,
        camera TEXT NOT NULL DEFAULT 'rear'
      );
      CREATE TABLE IF NOT EXISTS recordings (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        device_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        duration REAL NOT NULL DEFAULT 0,
        size INTEGER NOT NULL DEFAULT 0,
        video TEXT,
        audio TEXT,
        peaks TEXT,
        error TEXT,
        pocketsync_id TEXT
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // Databases from 0.2.0 don't have the camera column yet.
    const columns = this.db.prepare('PRAGMA table_info(devices)').all();
    if (!columns.some((column) => column.name === 'camera')) {
      this.db.exec("ALTER TABLE devices ADD COLUMN camera TEXT NOT NULL DEFAULT 'rear'");
    }
  }

  hasUser() {
    return Boolean(this.db.prepare('SELECT 1 FROM users LIMIT 1').get());
  }

  // Returns the new user's id, or null if somebody finished setup first.
  async createFirstUser(username, password) {
    const hash = await hashPassword(password);
    if (this.hasUser()) return null;
    const result = this.db
      .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
      .run(username, hash, Date.now());
    return Number(result.lastInsertRowid);
  }

  async verifyUser(username, password) {
    const user = this.db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username);
    if (!user) {
      // Do the same work as a real check, so timing doesn't reveal usernames.
      await hashPassword(password);
      return null;
    }
    return (await checkPassword(password, user.password_hash)) ? user.id : null;
  }

  // Removes the login and every session. Paired devices are kept.
  resetLogin() {
    this.db.exec('DELETE FROM sessions; DELETE FROM users;');
  }

  createSession(userId) {
    const token = randomKey();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), userId, Date.now() + SESSION_MS);
    return token;
  }

  getSession(token) {
    if (!token) return null;
    const row = this.db
      .prepare(`SELECT s.token_hash AS id, u.username FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ?`)
      .get(sha256(token), Date.now());
    return row || null;
  }

  isSessionActive(id) {
    return Boolean(
      this.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').get(id, Date.now())
    );
  }

  deleteSession(id) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(id);
  }

  createDevice(name) {
    const id = crypto.randomUUID();
    const key = randomKey();
    this.db
      .prepare('INSERT INTO devices (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(id, name, sha256(key), Date.now());
    return { id, name, key };
  }

  verifyDevice(id, key) {
    const row = this.db.prepare('SELECT key_hash FROM devices WHERE id = ?').get(id);
    return Boolean(row) && crypto.timingSafeEqual(Buffer.from(sha256(key)), Buffer.from(row.key_hash));
  }

  listDevices() {
    return this.db
      .prepare('SELECT id, name, last_seen AS lastSeen FROM devices ORDER BY created_at, id')
      .all();
  }

  renameDevice(id, name) {
    return this.db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(name, id).changes > 0;
  }

  deleteDevice(id) {
    return this.db.prepare('DELETE FROM devices WHERE id = ?').run(id).changes > 0;
  }

  getCamera(id) {
    return this.db.prepare('SELECT camera FROM devices WHERE id = ?').get(id)?.camera ?? 'rear';
  }

  setCamera(id, camera) {
    this.db.prepare('UPDATE devices SET camera = ? WHERE id = ?').run(camera, id);
  }

  touchDevice(id) {
    this.db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), id);
  }

  createRecording({ id, deviceName, kind }) {
    this.db
      .prepare("INSERT INTO recordings (id, device_name, kind, status, started_at) VALUES (?, ?, ?, 'recording', ?)")
      .run(id, deviceName, kind, Date.now());
  }

  listRecordings() {
    return this.db.prepare('SELECT * FROM recordings ORDER BY started_at DESC, id').all();
  }

  unfinishedRecordings() {
    return this.db.prepare("SELECT id FROM recordings WHERE status IN ('recording', 'processing')").all();
  }

  getRecording(id) {
    return this.db.prepare('SELECT * FROM recordings WHERE id = ?').get(id) || null;
  }

  // Column names come from our own code, never from a request.
  updateRecording(id, changes) {
    const columns = Object.keys(changes);
    return this.db
      .prepare(`UPDATE recordings SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
      .run(...Object.values(changes), id).changes > 0;
  }

  deleteRecording(id) {
    return this.db.prepare('DELETE FROM recordings WHERE id = ?').run(id).changes > 0;
  }

  getSetting(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  }

  setSetting(key, value) {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
  }

  close() {
    this.db.close();
  }
}

module.exports = { Store, SESSION_MS };
