import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { enforceRateLimit, clientIp, ipBucket, RateLimitError } = require('./rate-limit.js');

// In-memory stand-in for the Firestore calls rate-limit.js makes.
function fakeDb() {
  const docs = new Map();
  return {
    docs,
    collection: () => ({
      doc: (id) => {
        // Firestore rejects these ids at runtime; the stand-in must too.
        if (id.includes('/')) throw new Error(`documentPath must point to a document: ${id}`);
        return { id };
      },
    }),
    runTransaction: async (fn) =>
      fn({
        get: async (ref) => ({
          exists: docs.has(ref.id),
          get: (field) => docs.get(ref.id)?.[field],
        }),
        set: (ref, data) => docs.set(ref.id, data),
      }),
  };
}

describe('enforceRateLimit', () => {
  const now = Date.UTC(2026, 11, 7, 12, 0, 0);

  it('blocks a caller after the hourly cap without spending the daily budget', async () => {
    const db = fakeDb();
    const limits = { perIpPerHour: 2, perDay: 10 };
    await enforceRateLimit(db, '1.2.3.4', limits, now);
    await enforceRateLimit(db, '1.2.3.4', limits, now);
    await expect(enforceRateLimit(db, '1.2.3.4', limits, now)).rejects.toBeInstanceOf(RateLimitError);
    const day = Math.floor(now / 86400000);
    expect(db.docs.get(`global#${day}`).hits).toBe(2);
  });

  it('enforces the global daily cap across callers', async () => {
    const db = fakeDb();
    const limits = { perIpPerHour: 5, perDay: 2 };
    await enforceRateLimit(db, 'a', limits, now);
    await enforceRateLimit(db, 'b', limits, now);
    await expect(enforceRateLimit(db, 'c', limits, now)).rejects.toBeInstanceOf(RateLimitError);
  });

  it('caps an IPv6 caller per /64 network', async () => {
    const db = fakeDb();
    const limits = { perIpPerHour: 2, perDay: 10 };
    await enforceRateLimit(db, '2001:db8:abcd:12::1', limits, now);
    await enforceRateLimit(db, '2001:db8:abcd:12:aaaa::2', limits, now);
    await expect(enforceRateLimit(db, '2001:db8:abcd:12::3', limits, now)).rejects.toBeInstanceOf(
      RateLimitError,
    );
  });

  it('sets an expiry for the TTL policy', async () => {
    const db = fakeDb();
    await enforceRateLimit(db, 'a', undefined, now);
    for (const doc of db.docs.values()) expect(doc.expiresAt.getTime()).toBeGreaterThan(now);
  });
});

describe('clientIp', () => {
  it('takes the last X-Forwarded-For entry, which the caller cannot forge', () => {
    expect(clientIp({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4' })).toBe('1.2.3.4');
    expect(clientIp({ 'x-forwarded-for': '1.2.3.4' })).toBe('1.2.3.4');
    expect(clientIp({})).toBe('unknown');
  });
});

describe('ipBucket', () => {
  it('keeps IPv4 as is', () => expect(ipBucket('1.2.3.4')).toBe('1.2.3.4'));
  it('groups IPv6 by /64', () => {
    expect(ipBucket('2a02:14f:176:de2:cb22:59af:160f:e0a2')).toBe('2a02:14f:176:de2::/64');
    expect(ipBucket('2a02:14f:176:de2::1')).toBe('2a02:14f:176:de2::/64');
    expect(ipBucket('2A02:014F:0176:0DE2:0:0:0:9')).toBe('2a02:14f:176:de2::/64');
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });
});
