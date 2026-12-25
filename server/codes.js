const crypto = require('crypto');

// No 0/O, 1/I/L, so codes are easy to read off a screen.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function generateCode() {
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

const normalizeCode = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Single-use pairing codes. Kept in memory: a restart just means making a new one.
class PairingCodes {
  constructor(ttlMs) {
    this.ttlMs = ttlMs;
    this.codes = new Map();
  }

  create(name) {
    const now = Date.now();
    for (const [key, entry] of this.codes) {
      if (entry.expiresAt <= now) this.codes.delete(key);
    }
    const code = generateCode();
    const expiresAt = now + this.ttlMs;
    this.codes.set(normalizeCode(code), { name, expiresAt });
    return { code, expiresAt };
  }

  // Returns { name } and burns the code, or null if it is unknown or expired.
  redeem(code) {
    const key = normalizeCode(code);
    const entry = this.codes.get(key);
    if (!entry) return null;
    this.codes.delete(key);
    return entry.expiresAt > Date.now() ? { name: entry.name } : null;
  }
}

// Counts attempts per key in a fixed window. Call reset() after a success.
class RateLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(key) {
    const now = Date.now();
    if (this.hits.size > 10000) {
      for (const [k, hit] of this.hits) if (hit.resetAt <= now) this.hits.delete(k);
    }
    let hit = this.hits.get(key);
    if (!hit || hit.resetAt <= now) {
      hit = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, hit);
    }
    hit.count += 1;
    return hit.count <= this.max;
  }

  reset(key) {
    this.hits.delete(key);
  }
}

module.exports = { generateCode, normalizeCode, PairingCodes, RateLimiter };
