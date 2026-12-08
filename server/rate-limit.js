'use strict';

// Per-IP hourly and global daily request caps, counted in Firestore so the
// counts hold across Cloud Run instances. Same rules as the Amplify Lambda's
// DynamoDB limiter (amplify/functions/generate-shader/rate-limit.ts).

const DEFAULT_LIMITS = { perIpPerHour: 60, perDay: 500 };

class RateLimitError extends Error {
  constructor() {
    super('Rate limit exceeded. Please try again later.');
    this.name = 'RateLimitError';
  }
}

// Atomically counts one hit on `key` and rejects once it has reached `max`.
// Documents carry expiresAt for Firestore's TTL policy on collection "ratelimit".
async function hit(db, key, max, expiresAtSec) {
  const ref = db.collection('ratelimit').doc(key);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const hits = snap.exists ? snap.get('hits') || 0 : 0;
    if (hits >= max) throw new RateLimitError();
    tx.set(ref, { hits: hits + 1, expiresAt: new Date(expiresAtSec * 1000) });
  });
}

/** Counts one request against the caller's hourly cap and the global daily cap. */
async function enforceRateLimit(db, ip, limits = DEFAULT_LIMITS, nowMs = Date.now()) {
  const sec = Math.floor(nowMs / 1000);
  const day = Math.floor(sec / 86400);
  const hour = Math.floor(sec / 3600);
  // Per-IP first, so a blocked caller cannot burn the shared daily budget.
  await hit(db, `ip#${docId(ipBucket(ip))}#${hour}`, limits.perIpPerHour, (hour + 2) * 3600);
  await hit(db, `global#${day}`, limits.perDay, (day + 2) * 86400);
}

/**
 * A Firestore document id cannot contain '/'. The IPv6 bucket does ("…::/64"):
 * until 2026-12-08 every IPv6 caller's hit threw, the limiter failed open, and
 * IPv6 clients had neither the hourly nor the daily cap (88 unlimited Gemini
 * calls from one /64 in an hour on 2026-12-07).
 */
function docId(s) {
  return s.replace(/\//g, '_');
}

/**
 * The unit a per-caller cap applies to: an IPv4 address, or the /64 network of
 * an IPv6 address (one host usually holds a whole /64 and can rotate within it).
 */
function ipBucket(ip) {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::')
    ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * Client address on Cloud Run. Google's front end appends the address it saw
 * to X-Forwarded-For, after anything the caller sent, so only the LAST entry
 * is trustworthy. Measured 2026-12-07 on the run.app URL: requests sent with
 * no header, "6.6.6.6" and "6.6.6.6, 7.7.7.7" all counted against the real
 * client address.
 */
function clientIp(headers) {
  const parts = String(headers['x-forwarded-for'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'unknown';
}

module.exports = { enforceRateLimit, clientIp, ipBucket, RateLimitError, DEFAULT_LIMITS };
