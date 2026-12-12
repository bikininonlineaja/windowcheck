/**
 * WindowCheck engine — pure functions, no I/O.
 *
 * Conventions (fixed in the data-gate method before examples were chosen):
 * - Hourly CoinGecko onchain candles. A candle timestamp labels the START of
 *   its hour; its close time is label + 1h.
 * - A window is close-to-close with a fixed duration. Shifting moves the
 *   whole window; the duration never changes.
 * - A 24h window is valid only when all 25 inclusive hourly labels exist,
 *   every OHLC price is > 0 and every candle volume is > 0. Missing or bad
 *   candles fail closed (null). Nothing is interpolated or filled.
 * - Window volume is the sum of the 24 candles labelled after the start
 *   label through the end label.
 * - Live data uses closed hourly candles only: a candle counts only once
 *   its close time (label + 1h) is at or before the server fetch instant.
 */

export interface Candle {
  /** Interval-start label, epoch seconds (UTC). */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface WindowResult {
  durationHours: number;
  startLabel: number;
  endLabel: number;
  startClose: number;
  endClose: number;
  /** Fractional return, e.g. 0.3106 for +31.06%. */
  ret: number;
  volumeUsd: number;
}

export type VerdictKind = "robust" | "window-sensitive" | "not-enough-data";

export interface ShiftPoint {
  hours: number;
  window: WindowResult | null;
}

export interface Verdict {
  kind: VerdictKind;
  /** Valid ±6h shift windows that were actually compared (excl. 0h). */
  shiftsCompared: number;
  /** Largest absolute drift vs the headline, in fraction (0.25 = 25pp). */
  maxDrift: number | null;
  maxDriftHours: number | null;
  signFlip: boolean;
  reason: string;
}

export const HOUR = 3600;
/** A shift this far from the headline is dramatic by the gate method. */
export const DRAMATIC_DRIFT = 0.25;
/** "Robust" is deliberately stricter than "not dramatic". */
export const ROBUST_BAND = 0.1;
export const VERDICT_RADIUS_HOURS = 6;
/** At least this many valid ±6h shifts are required before any verdict. */
export const MIN_SHIFTS_FOR_VERDICT = 6;

/** Parse CoinGecko ohlcv_list rows defensively. Bad rows are dropped, which
 *  later makes any window touching them fail closed. */
export function parseCandles(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) return [];
  const out: Candle[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const [t, o, h, l, c, v] = row.slice(0, 6).map(Number);
    if (![t, o, h, l, c, v].every(Number.isFinite)) continue;
    if (t % HOUR !== 0 || seen.has(t)) continue;
    seen.add(t);
    out.push({ t, o, h, l, c, v });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Keep only candles fully closed at `asOfMs` (epoch milliseconds).
 *
 * Boundary convention: closed means close time (label + 1h) <= asOf, so a
 * candle fetched at the exact instant it closes is accepted, while the
 * in-progress hour and any future-labelled candle are dropped. There is no
 * future tolerance and no extra safety buffer: the server clock is the one
 * reference, so clock skew can only delay a candle until the server reaches
 * its close, never admit a close time in the future, and legitimately closed
 * candles are not held back beyond that.
 */
export function closedCandles(candles: Candle[], asOfMs: number): Candle[] {
  if (!Number.isFinite(asOfMs)) return [];
  return candles.filter((c) => (c.t + HOUR) * 1000 <= asOfMs);
}

export function candleMap(candles: Candle[]): Map<number, Candle> {
  return new Map(candles.map((c) => [c.t, c]));
}

function validCandle(c: Candle | undefined): c is Candle {
  return !!c && c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0 && c.v > 0;
}

/** Close-to-close window ending at `endLabel`, or null if any required
 *  hourly candle is missing/invalid. */
export function windowAt(
  map: Map<number, Candle>,
  endLabel: number,
  durationHours = 24,
): WindowResult | null {
  if (!Number.isInteger(durationHours) || durationHours <= 0) return null;
  if (endLabel % HOUR !== 0) return null;
  const startLabel = endLabel - durationHours * HOUR;
  let volumeUsd = 0;
  for (let i = 0; i <= durationHours; i++) {
    const candle = map.get(startLabel + i * HOUR);
    if (!validCandle(candle)) return null;
    if (i > 0) volumeUsd += candle.v;
  }
  const start = map.get(startLabel)!;
  const end = map.get(endLabel)!;
  return {
    durationHours,
    startLabel,
    endLabel,
    startClose: start.c,
    endClose: end.c,
    ret: end.c / start.c - 1,
    volumeUsd,
  };
}

/** The same fixed-duration window shifted whole by each offset. */
export function shifts(
  map: Map<number, Candle>,
  endLabel: number,
  offsets: number[],
  durationHours = 24,
): ShiftPoint[] {
  return offsets.map((hours) => ({
    hours,
    window: windowAt(map, endLabel + hours * HOUR, durationHours),
  }));
}

/** Every valid overlapping window in the series. Overlapping windows are
 *  NOT independent observations; this is context, not a sample. */
export function distribution(
  candles: Candle[],
  durationHours = 24,
): WindowResult[] {
  const map = candleMap(candles);
  const out: WindowResult[] = [];
  for (const c of candles) {
    const w = windowAt(map, c.t, durationHours);
    if (w) out.push(w);
  }
  return out;
}

export interface DistributionStats {
  n: number;
  median: number;
  min: number;
  max: number;
  /** Share of windows with return <= the headline, 0–100. A position in
   *  this pool's own overlapping windows — never a probability. */
  percentile: number;
}

export function distributionStats(
  windows: WindowResult[],
  headline: number,
): DistributionStats | null {
  if (windows.length === 0) return null;
  const rets = windows.map((w) => w.ret).sort((a, b) => a - b);
  const mid = Math.floor(rets.length / 2);
  const median =
    rets.length % 2 ? rets[mid] : (rets[mid - 1] + rets[mid]) / 2;
  const atOrBelow = rets.filter((r) => r <= headline).length;
  return {
    n: rets.length,
    median,
    min: rets[0],
    max: rets[rets.length - 1],
    percentile: (atOrBelow / rets.length) * 100,
  };
}

const sign = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);

/**
 * Verdict rule (three outcomes only; never "lie", "manipulation" or "scam"):
 *
 * - not-enough-data: the headline window itself is invalid, or fewer than
 *   MIN_SHIFTS_FOR_VERDICT valid shift windows exist within ±6h.
 * - window-sensitive: any valid ±6h shift flips the sign, OR drifts at
 *   least 25 percentage points (the gate's dramatic threshold), OR drifts
 *   more than the 10pp robust band. In other words, anything that is not
 *   demonstrably tight is called sensitive rather than flattered as robust;
 *   the reason string states which threshold was crossed.
 * - robust: every valid ±6h shift keeps the headline's sign and stays
 *   within 10 percentage points of it.
 */
export function verdict(
  map: Map<number, Candle>,
  endLabel: number,
  durationHours = 24,
): Verdict {
  const headline = windowAt(map, endLabel, durationHours);
  if (!headline) {
    return {
      kind: "not-enough-data",
      shiftsCompared: 0,
      maxDrift: null,
      maxDriftHours: null,
      signFlip: false,
      reason:
        "The window itself is incomplete: a required hourly candle is missing or invalid, so nothing is computed.",
    };
  }
  const offsets: number[] = [];
  for (let h = -VERDICT_RADIUS_HOURS; h <= VERDICT_RADIUS_HOURS; h++) {
    if (h !== 0) offsets.push(h);
  }
  const points = shifts(map, endLabel, offsets, durationHours).filter(
    (p): p is { hours: number; window: WindowResult } => p.window !== null,
  );
  if (points.length < MIN_SHIFTS_FOR_VERDICT) {
    return {
      kind: "not-enough-data",
      shiftsCompared: points.length,
      maxDrift: null,
      maxDriftHours: null,
      signFlip: false,
      reason: `Only ${points.length} valid shifted windows exist within ±6 hours (at least ${MIN_SHIFTS_FOR_VERDICT} are required). Missing candles are never filled in.`,
    };
  }
  let maxDrift = 0;
  let maxDriftHours = points[0].hours;
  let signFlip = false;
  for (const p of points) {
    const drift = Math.abs(p.window.ret - headline.ret);
    if (drift > maxDrift) {
      maxDrift = drift;
      maxDriftHours = p.hours;
    }
    if (sign(p.window.ret) !== 0 && sign(headline.ret) !== 0 && sign(p.window.ret) !== sign(headline.ret)) {
      signFlip = true;
    }
  }
  const pp = (maxDrift * 100).toFixed(1);
  // Coverage is part of the verdict: the most recent live window has no
  // future shifts yet, so "every valid ±6h shift" can mean 6 of 12.
  const coverage = ` ${points.length} of ${VERDICT_RADIUS_HOURS * 2} possible ±6h shifts had complete data.`;
  const at = `${maxDriftHours > 0 ? "+" : ""}${maxDriftHours}h`;
  if (signFlip) {
    return {
      kind: "window-sensitive",
      shiftsCompared: points.length,
      maxDrift, maxDriftHours, signFlip,
      reason: `A same-length window within ±6 hours flips the sign. The largest drift is ${pp} percentage points (at ${at}). The story depends on where the clock starts.${coverage}`,
    };
  }
  if (maxDrift >= DRAMATIC_DRIFT) {
    return {
      kind: "window-sensitive",
      shiftsCompared: points.length,
      maxDrift, maxDriftHours, signFlip,
      reason: `Moving the whole window by ${at} changes the return by ${pp} percentage points — past the 25-point dramatic threshold fixed before examples were chosen.${coverage}`,
    };
  }
  if (maxDrift > ROBUST_BAND) {
    return {
      kind: "window-sensitive",
      shiftsCompared: points.length,
      maxDrift, maxDriftHours, signFlip,
      reason: `No sign flip and no 25-point collapse, but a ${at} shift still moves the return by ${pp} percentage points, outside the 10-point robust band. Quote it with its window.${coverage}`,
    };
  }
  return {
    kind: "robust",
    shiftsCompared: points.length,
    maxDrift, maxDriftHours, signFlip,
    reason: `Every valid ±6h shift keeps the sign and stays within 10 percentage points (largest drift ${pp} points at ${at}). This number does not depend much on the clock.${coverage}`,
  };
}

/**
 * Most recent valid window end label, or null. When `asOfMs` is given (live
 * lookups always pass it), in-progress and future candles are removed first,
 * so the returned end label's close time can never be after `asOfMs`.
 * Bundled historical snapshots omit it and are computed as recorded.
 */
export function latestValidEnd(
  candles: Candle[],
  durationHours = 24,
  asOfMs?: number,
): number | null {
  const usable = asOfMs === undefined ? candles : closedCandles(candles, asOfMs);
  const map = candleMap(usable);
  for (let i = usable.length - 1; i >= 0; i--) {
    if (windowAt(map, usable[i].t, durationHours)) return usable[i].t;
  }
  return null;
}

export const closeTime = (label: number) => label + HOUR;

/** Window ends that may be presented as a headline at `asOfMs`: the end
 *  candle must already have closed by then. Live series are filtered on the
 *  server anyway; this also keeps the bundled snapshot's final, still-open
 *  at capture candle (kept in the as-recorded distribution, and disclosed)
 *  from ever being selected as a headline window. */
export function closedWindowEnds(windows: WindowResult[], asOfMs: number): number[] {
  if (!Number.isFinite(asOfMs)) return [];
  return windows
    .map((w) => w.endLabel)
    .filter((end) => closeTime(end) * 1000 <= asOfMs);
}

export function fmtPct(ret: number, digits = 2): string {
  const v = ret * 100;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}%`;
}

export function fmtUsd(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `$${(n / 1_000).toFixed(1)}k`;
  return `$${n.toFixed(2)}`;
}

export function fmtPrice(n: number): string {
  if (n >= 100) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(4)}`;
}

/** "04 Dec 2026 · 13:00 UTC" from epoch seconds. */
export function fmtUtc(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getUTCDate())} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} · ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

export const isoUtc = (epochSeconds: number) =>
  new Date(epochSeconds * 1000).toISOString().replace(".000Z", "Z");
