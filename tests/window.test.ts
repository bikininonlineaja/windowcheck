import { describe, expect, it } from "vitest";
import { EXAMPLES } from "@/lib/data";
import {
  candleMap, closedCandles, closeTime, distribution, distributionStats, fmtPct, HOUR, latestValidEnd,
  parseCandles, shifts, verdict, windowAt, type Candle,
} from "@/lib/window";
import { isSolanaAddress, parseOhlcv, parsePoolDetail, pickDeepestPool } from "@/lib/coingecko";

const zec = EXAMPLES.find((e) => e.symbol === "ZEC")!;
const trump = EXAMPLES.find((e) => e.symbol === "TRUMP")!;
const pct = (r: number) => fmtPct(r).replace("−", "-");

describe("gate numbers reproduced exactly from the bundled snapshot", () => {
  it("ZEC headline, shifts, distribution, 7d", () => {
    const m = candleMap(zec.candles);
    const w = windowAt(m, zec.headlineEnd)!;
    expect(pct(w.ret)).toBe("+31.06%");
    expect(w.startClose).toBeCloseTo(702.1852240063582, 9);
    expect(w.endClose).toBeCloseTo(920.3062977983255, 9);
    expect(w.volumeUsd).toBeCloseTo(28369154.97659694, 4);
    const s = Object.fromEntries(shifts(m, zec.headlineEnd, [-12, -6, -3, 3, 6, 12]).map((p) => [p.hours, pct(p.window!.ret)]));
    expect(s).toEqual({ "-12": "+22.46%", "-6": "+24.15%", "-3": "+27.22%", "3": "+1.39%", "6": "+1.78%", "12": "-6.72%" });
    const stats = distributionStats(distribution(zec.candles), w.ret)!;
    expect(stats.n).toBe(976);
    expect(pct(stats.median)).toBe("-1.61%");
    expect(pct(stats.min)).toBe("-20.14%");
    expect(pct(stats.max)).toBe("+31.06%");
    expect(stats.percentile).toBe(100);
    const week = windowAt(m, zec.headlineEnd, 168)!;
    expect(pct(week.ret)).toBe("+20.58%");
    expect(week.volumeUsd).toBeCloseTo(48182956.551757574, 4);
    expect(verdict(m, zec.headlineEnd).kind).toBe("window-sensitive");
  });

  it("TRUMP headline, shifts, distribution, 7d", () => {
    const m = candleMap(trump.candles);
    const w = windowAt(m, trump.headlineEnd)!;
    expect(pct(w.ret)).toBe("+48.82%");
    expect(w.volumeUsd).toBeCloseTo(5528188.1417556, 4);
    const s = Object.fromEntries(shifts(m, trump.headlineEnd, [-12, -6, -3, 3, 6, 12]).map((p) => [p.hours, pct(p.window!.ret)]));
    expect(s).toEqual({ "-12": "+14.79%", "-6": "+12.51%", "-3": "+14.00%", "3": "+18.67%", "6": "+13.98%", "12": "+1.74%" });
    const stats = distributionStats(distribution(trump.candles), w.ret)!;
    expect(stats.n).toBe(976);
    expect(pct(stats.median)).toBe("-1.23%");
    expect(pct(stats.min)).toBe("-23.18%");
    expect(stats.percentile).toBe(100);
    expect(pct(windowAt(m, trump.headlineEnd, 168)!.ret)).toBe("+24.68%");
    expect(verdict(m, trump.headlineEnd).kind).toBe("window-sensitive");
  });
});

/** Synthetic hourly series from closes, starting 2026-01-01T00:00Z. */
function series(closes: number[], volume = 1000): Candle[] {
  const t0 = Date.parse("2026-01-01T00:00:00Z") / 1000;
  return closes.map((c, i) => ({ t: t0 + i * HOUR, o: c, h: c, l: c, c, v: volume }));
}
const flat = (n: number, c = 100) => Array(n).fill(c);

describe("fail-closed windows", () => {
  it("missing candle inside the window -> null, never interpolated", () => {
    const cs = series(flat(60)).filter((_, i) => i !== 30);
    expect(windowAt(candleMap(cs), cs[40].t)).toBeNull();
  });
  it("zero volume -> null", () => {
    const cs = series(flat(60));
    cs[30] = { ...cs[30], v: 0 };
    expect(windowAt(candleMap(cs), cs[40].t)).toBeNull();
  });
  it("non-positive price -> null", () => {
    const cs = series(flat(60));
    cs[30] = { ...cs[30], c: 0 };
    expect(windowAt(candleMap(cs), cs[40].t)).toBeNull();
  });
  it("short series: no 24h window, verdict is not-enough-data", () => {
    const cs = series(flat(20));
    expect(latestValidEnd(cs)).toBeNull();
    expect(verdict(candleMap(cs), cs[19].t).kind).toBe("not-enough-data");
  });
  it("needs all 25 inclusive labels: 24 candles are not a 24h window", () => {
    const cs = series(flat(24));
    expect(windowAt(candleMap(cs), cs[23].t)).toBeNull();
    expect(windowAt(candleMap(series(flat(25))), series(flat(25))[24].t)).not.toBeNull();
  });
  it("shift bounds: shifts past the data are null, not clamped", () => {
    const cs = series(flat(60));
    const pts = shifts(candleMap(cs), cs[59].t, [-12, 0, 1, 12]);
    expect(pts[0].window).not.toBeNull();
    expect(pts[1].window).not.toBeNull();
    expect(pts[2].window).toBeNull();
    expect(pts[3].window).toBeNull();
  });
  it("too few valid shifts -> not-enough-data even if headline exists", () => {
    const cs = series(flat(28)); // headline at end, only 3 earlier shifts
    expect(verdict(candleMap(cs), cs[27].t).kind).toBe("not-enough-data");
  });
  it("parseCandles drops malformed, duplicate and off-hour rows", () => {
    const t0 = Date.parse("2026-01-01T00:00:00Z") / 1000;
    const rows = [[t0, 1, 1, 1, 1, 5], [t0, 2, 2, 2, 2, 5], [t0 + 60, 1, 1, 1, 1, 5], ["x"], null, [t0 + HOUR, 1, 1, 1, Number.NaN, 5]];
    expect(parseCandles(rows)).toHaveLength(1);
    expect(parseCandles("nope")).toEqual([]);
  });
});

describe("verdict rule", () => {
  it("sign flip within ±6h is window-sensitive", () => {
    // +30% spike exactly at the headline end, gone a few hours later.
    const closes = flat(80);
    closes[48] = 130;
    for (let i = 49; i < 80; i++) closes[i] = 95;
    const cs = series(closes);
    const v = verdict(candleMap(cs), cs[48].t);
    expect(windowAt(candleMap(cs), cs[48].t)!.ret).toBeCloseTo(0.3);
    expect(v.kind).toBe("window-sensitive");
    expect(v.signFlip).toBe(true);
  });
  it("a steady climb is robust", () => {
    const cs = series(Array.from({ length: 120 }, (_, i) => 100 * 1.002 ** i));
    const v = verdict(candleMap(cs), cs[60].t);
    expect(v.kind).toBe("robust");
    expect(v.maxDrift!).toBeLessThan(0.01);
  });
  it("moderate drift (10-25pp, no flip) is sensitive, not flattered", () => {
    const closes = flat(100, 100);
    for (let i = 42; i <= 54; i++) closes[i] = 105;
    closes[48] = 120; // +20% headline, every ±6h shift +5%: 15pp drift
    const cs = series(closes);
    const v = verdict(candleMap(cs), cs[48].t);
    expect(v.kind).toBe("window-sensitive");
    expect(v.signFlip).toBe(false);
  });
  it("percentile is share <= headline", () => {
    const wins = [0.1, -0.1, 0, 0.2].map((ret) => ({ ret })) as never[];
    const s = distributionStats(wins, 0.1)!;
    expect(s.percentile).toBe(75);
    expect(s.median).toBeCloseTo(0.05);
  });
});

describe("CoinGecko response parsing (fixtures in the proven shapes)", () => {
  const poolFixture = {
    data: {
      id: "solana_2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C", type: "pool",
      attributes: {
        name: "ZEC / SOL", address: "2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C",
        reserve_in_usd: "2855876.7453", volume_usd: { h24: "5223132.56788011" },
        pool_created_at: "2026-05-09T02:35:31Z",
      },
      relationships: {
        base_token: { data: { id: "solana_A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", type: "token" } },
        quote_token: { data: { id: "solana_So11111111111111111111111111111111111111112", type: "token" } },
        dex: { data: { id: "orca", type: "dex" } },
      },
    },
    included: [
      { id: "solana_A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", type: "token", attributes: { address: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", name: "Zcash", symbol: "ZEC", coingecko_coin_id: "omnibridge-bridged-zcash-solana" } },
      { id: "solana_So11111111111111111111111111111111111111112", type: "token", attributes: { address: "So11111111111111111111111111111111111111112", name: "Wrapped SOL", symbol: "SOL" } },
      { id: "orca", type: "dex", attributes: { name: "Orca" } },
    ],
  };
  it("parses pool detail", () => {
    const d = parsePoolDetail(poolFixture)!;
    expect(d.dex).toBe("Orca");
    expect(d.symbol).toBe("ZEC");
    expect(d.reserveUsd).toBeCloseTo(2855876.7453);
    expect(d.volumeH24Usd).toBeCloseTo(5223132.56788011);
  });
  it("rejects unknown shapes instead of guessing", () => {
    expect(parsePoolDetail({ data: { attributes: {} } })).toBeNull();
    expect(parsePoolDetail(null)).toBeNull();
    expect(parseOhlcv({})).toEqual([]);
    expect(pickDeepestPool({ data: "x" })).toBeNull();
  });
  it("parses ohlcv_list and picks deepest pool", () => {
    const t0 = Date.parse("2026-01-01T00:00:00Z") / 1000;
    expect(parseOhlcv({ data: { attributes: { ohlcv_list: [[t0, 1, 2, 1, 2, 9]] } } })).toHaveLength(1);
    const pools = { data: [
      { attributes: { address: "2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C", reserve_in_usd: "100" } },
      { attributes: { address: "3C5YE97HADPDxZehYq9Cis8AXr9aNyrUsczKzE1nDbW9", reserve_in_usd: "999" } },
    ]};
    expect(pickDeepestPool(pools)).toBe("3C5YE97HADPDxZehYq9Cis8AXr9aNyrUsczKzE1nDbW9");
  });
  it("validates base58 addresses", () => {
    expect(isSolanaAddress("A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS")).toBe(true);
    expect(isSolanaAddress("0OIl-not-base58")).toBe(false);
    expect(isSolanaAddress("short")).toBe(false);
    expect(isSolanaAddress("../../etc/passwd")).toBe(false);
  });
});

describe("closed hourly candles only (live lookup regression)", () => {
  // Mirrors the production bug of 2026-12-12: fetched 10:34:49.755Z, the
  // in-progress 10:00-labelled candle was counted and its partial close was
  // stamped 11:00 UTC, in the future.
  const inProgress = Date.parse("2026-12-12T10:00:00Z") / 1000;
  const fetchedAtMs = Date.parse("2026-12-12T10:34:49.755Z");
  const endingAt = (lastLabel: number, n = 60): Candle[] =>
    Array.from({ length: n }, (_, i) => {
      const t = lastLabel - (n - 1 - i) * HOUR;
      return { t, o: 100, h: 100, l: 100, c: 100 + i, v: 1000 };
    });

  it("drops the in-progress hour; headline closes at 10:00, not 11:00", () => {
    const cs = endingAt(inProgress);
    const usable = closedCandles(cs, fetchedAtMs);
    expect(usable).toHaveLength(59);
    expect(usable[usable.length - 1].t).toBe(inProgress - HOUR);
    const end = latestValidEnd(cs, 24, fetchedAtMs)!;
    expect(end).toBe(inProgress - HOUR);
    expect(closeTime(end) * 1000).toBeLessThanOrEqual(fetchedAtMs);
  });

  it("accepts a candle at the exact instant it closes", () => {
    const cs = endingAt(inProgress);
    const exactCloseMs = closeTime(inProgress) * 1000;
    expect(closedCandles(cs, exactCloseMs)).toHaveLength(60);
    expect(latestValidEnd(cs, 24, exactCloseMs)).toBe(inProgress);
    // One millisecond earlier it is still in progress.
    expect(closedCandles(cs, exactCloseMs - 1)).toHaveLength(59);
  });

  it("drops future-labelled candles, however complete they look", () => {
    const cs = endingAt(inProgress + 5 * HOUR);
    const usable = closedCandles(cs, fetchedAtMs);
    expect(usable[usable.length - 1].t).toBe(inProgress - HOUR);
    expect(latestValidEnd(cs, 24, fetchedAtMs)).toBe(inProgress - HOUR);
  });

  it("latestValidEnd never returns a future close, at any fetch instant", () => {
    const cs = endingAt(inProgress + 3 * HOUR, 120);
    for (let m = -180; m <= 600; m += 7) {
      const asOfMs = fetchedAtMs + m * 60_000;
      const end = latestValidEnd(cs, 24, asOfMs);
      if (end !== null) expect(closeTime(end) * 1000).toBeLessThanOrEqual(asOfMs);
      for (const c of closedCandles(cs, asOfMs)) {
        expect(closeTime(c.t) * 1000).toBeLessThanOrEqual(asOfMs);
      }
    }
  });

  it("a pool whose only complete run needs the in-progress candle fails closed", () => {
    const cs = endingAt(inProgress, 25); // exactly one 24h window, unfinished
    expect(latestValidEnd(cs, 24, fetchedAtMs)).toBeNull();
    expect(closedCandles(cs, Number.NaN)).toEqual([]);
  });
});

import { closedWindowEnds } from "@/lib/window";

describe("skeptical-judge audit regressions (2026-12-12)", () => {
  it("snapshot tail candle still open at capture cannot be a headline", () => {
    for (const e of [zec, trump]) {
      const windows = distribution(e.candles);
      expect(windows).toHaveLength(976); // as recorded, disclosed
      const ends = closedWindowEnds(windows, Date.parse(e.capturedAt));
      expect(ends).toHaveLength(975);
      expect(Math.max(...ends)).toBe(Date.parse("2026-12-12T08:00:00Z") / 1000);
      expect(ends).toContain(e.headlineEnd);
    }
    expect(closedWindowEnds(distribution(zec.candles), Number.NaN)).toEqual([]);
  });

  it("verdict reason discloses shift coverage (live tail has no future)", () => {
    const cs = series(Array.from({ length: 60 }, (_, i) => 100 * 1.002 ** i));
    const v = verdict(candleMap(cs), cs[59].t); // latest window: only -6..-1
    expect(v.shiftsCompared).toBe(6);
    expect(v.reason).toContain("6 of 12 possible");
    expect(verdict(candleMap(zec.candles), zec.headlineEnd).reason)
      .toContain("12 of 12 possible");
  });

  it("mint lookup only accepts pools where the mint is the base token", () => {
    const mint = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS";
    const pools = { data: [
      // Deeper, but the mint is only the quote here: pricing it would
      // silently price a different token.
      { attributes: { address: "3C5YE97HADPDxZehYq9Cis8AXr9aNyrUsczKzE1nDbW9", reserve_in_usd: "999999" },
        relationships: { base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } } } },
      { attributes: { address: "2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C", reserve_in_usd: "100" },
        relationships: { base_token: { data: { id: `solana_${mint}` } } } },
      // No relationships at all: fail closed, never guess.
      { attributes: { address: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", reserve_in_usd: "888888" } },
    ]};
    expect(pickDeepestPool(pools, mint)).toBe("2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C");
    expect(pickDeepestPool({ data: [pools.data[0]] }, mint)).toBeNull();
  });

});
