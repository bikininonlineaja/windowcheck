import { describe, expect, it } from "vitest";
import {
  LOOKUP_CACHE_TTL_MS, LOOKUP_RATE_MAX_MISSES, LOOKUP_RATE_WINDOW_MS,
  LookupGuard, normalizeAddress,
} from "@/lib/lookup-guard";

const POOL = "2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C";
const T0 = Date.parse("2026-12-12T10:34:49.755Z");
// A live payload whose headline closes at 10:00 UTC, before its capture.
const payload = { capturedAt: "2026-12-12T10:34:49.755Z", headlineEnd: Date.parse("2026-12-12T09:00:00Z") / 1000 };

describe("live lookup guard: success-only short cache", () => {
  it("serves the original payload, capturedAt untouched, within the TTL", () => {
    const g = new LookupGuard<typeof payload>();
    g.storeSuccess(POOL, payload, T0);
    const hit = g.getCached(POOL, T0 + LOOKUP_CACHE_TTL_MS - 1)!;
    expect(hit).toBe(payload);
    // Closed-candle truth survives the cache: close (label + 1h) <= capture.
    expect((hit.headlineEnd + 3600) * 1000).toBeLessThanOrEqual(Date.parse(hit.capturedAt));
  });

  it("expires at exactly storedAt + TTL, never serving stale data longer", () => {
    const g = new LookupGuard<typeof payload>();
    g.storeSuccess(POOL, payload, T0);
    expect(g.getCached(POOL, T0 + LOOKUP_CACHE_TTL_MS)).toBeNull();
    expect(g.getCached(POOL, T0 + LOOKUP_CACHE_TTL_MS + 60_000)).toBeNull();
  });

  it("an unstored (failed) lookup stays a miss, so errors cannot lock anyone out", () => {
    const g = new LookupGuard<typeof payload>();
    // The route only ever calls storeSuccess; a 404/429/502 stores nothing.
    expect(g.getCached(POOL, T0)).toBeNull();
    expect(g.getCached(POOL, T0 + 1)).toBeNull();
  });

  it("normalisation trims only: base58 case stays significant", () => {
    expect(normalizeAddress(`  ${POOL} `)).toBe(POOL);
    const g = new LookupGuard<typeof payload>();
    g.storeSuccess(` ${POOL} `, payload, T0);
    expect(g.getCached(POOL, T0)).toBe(payload);
    expect(g.getCached(POOL.toLowerCase(), T0)).toBeNull();
  });

  it("cache is bounded: the oldest entry is evicted, not unbounded growth", () => {
    const g = new LookupGuard<number>(60_000, 30, 600_000, 3);
    for (let i = 0; i < 5; i++) g.storeSuccess(`addr${i}`, i, T0 + i);
    expect(g.getCached("addr0", T0 + 5)).toBeNull();
    expect(g.getCached("addr1", T0 + 5)).toBeNull();
    expect(g.getCached("addr4", T0 + 5)).toBe(4);
  });
});

describe("live lookup guard: loose per-client miss limit", () => {
  it("allows a judge-sized burst, then blocks with a sane Retry-After", () => {
    const g = new LookupGuard<typeof payload>();
    for (let i = 0; i < LOOKUP_RATE_MAX_MISSES; i++) {
      expect(g.checkAndRecordMiss("client-a", T0 + i * 1000).allowed).toBe(true);
    }
    const blocked = g.checkAndRecordMiss("client-a", T0 + 30_000);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
      expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(LOOKUP_RATE_WINDOW_MS / 1000);
    }
  });

  it("cache hits never consume the limit", () => {
    const g = new LookupGuard<typeof payload>(60_000, 2, 600_000);
    g.storeSuccess(POOL, payload, T0);
    for (let i = 0; i < 100; i++) expect(g.getCached(POOL, T0 + i)).toBe(payload);
    expect(g.checkAndRecordMiss("client-a", T0).allowed).toBe(true);
    expect(g.checkAndRecordMiss("client-a", T0).allowed).toBe(true);
    expect(g.checkAndRecordMiss("client-a", T0).allowed).toBe(false);
  });

  it("rolling window recovers, and blocked attempts do not extend it", () => {
    const g = new LookupGuard<typeof payload>(60_000, 2, 600_000);
    expect(g.checkAndRecordMiss("a", T0).allowed).toBe(true);
    expect(g.checkAndRecordMiss("a", T0 + 1000).allowed).toBe(true);
    for (let m = 1; m < 10; m++) {
      expect(g.checkAndRecordMiss("a", T0 + m * 60_000).allowed).toBe(false);
    }
    // First miss leaves the window at T0 + 10min, despite the hammering.
    expect(g.checkAndRecordMiss("a", T0 + 600_000).allowed).toBe(true);
  });

  it("clients are independent; an unidentifiable client is never bucketed", () => {
    const g = new LookupGuard<typeof payload>(60_000, 1, 600_000);
    expect(g.checkAndRecordMiss("a", T0).allowed).toBe(true);
    expect(g.checkAndRecordMiss("a", T0).allowed).toBe(false);
    expect(g.checkAndRecordMiss("b", T0).allowed).toBe(true);
    for (let i = 0; i < 50; i++) expect(g.checkAndRecordMiss(null, T0).allowed).toBe(true);
  });

  it("tracked clients are bounded", () => {
    const g = new LookupGuard<typeof payload>(60_000, 1, 600_000, 200, 3);
    for (let i = 0; i < 5; i++) g.checkAndRecordMiss(`c${i}`, T0 + i);
    // c0 was evicted, so it is treated as new rather than growing memory.
    expect(g.checkAndRecordMiss("c0", T0 + 10).allowed).toBe(true);
    expect(g.checkAndRecordMiss("c4", T0 + 10).allowed).toBe(false);
  });
});
