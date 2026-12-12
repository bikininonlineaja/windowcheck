"use client";
import { fmtPct, HOUR, type Candle, type WindowResult } from "@/lib/window";

const W = 920;
const H = 300;
const PAD = { l: 14, r: 14, t: 26, b: 34 };

/** Price path with the fixed 24h window as a sliding band of light.
 *  Context is fixed to the anchor so the band — not the chart — moves. */
export function PriceChart({
  candles, anchorEnd, current, headline,
}: {
  candles: Candle[];
  anchorEnd: number;
  current: WindowResult | null;
  headline: WindowResult | null;
}) {
  const from = anchorEnd - 38 * HOUR;
  const to = anchorEnd + 14 * HOUR;
  const pts = candles.filter((c) => c.t >= from && c.t <= to);
  if (pts.length < 2) return <p className="muted">Not enough candles to draw a path.</p>;
  const lo = Math.min(...pts.map((c) => c.c));
  const hi = Math.max(...pts.map((c) => c.c));
  const span = hi - lo || hi * 0.01 || 1;
  const x = (t: number) => PAD.l + ((t - from) / (to - from)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - (lo - span * 0.08)) / (span * 1.16)) * (H - PAD.t - PAD.b);
  const line = pts.map((c, i) => `${i ? "L" : "M"}${x(c.t).toFixed(1)},${y(c.c).toFixed(1)}`).join(" ");
  const ticks: number[] = [];
  for (let t = from; t <= to; t += 6 * HOUR) ticks.push(t);
  const day = (t: number) => {
    // Points are hourly closes, so the axis shows close time (label + 1h),
    // the same times the headline text shows — not interval-start labels.
    const d = new Date((t + HOUR) * 1000);
    return `${String(d.getUTCDate()).padStart(2, "0")} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, "0")}:00`;
  };
  const band = current ?? headline;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={band ? `Hourly close price. The highlighted 24 hour window returns ${fmtPct(band.ret)}.` : "Hourly close price."}>
      {ticks.map((t, i) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={PAD.t - 8} y2={H - PAD.b} className="grid" />
          {i > 0 && i < ticks.length - 1 && <text x={x(t)} y={H - 10} textAnchor="middle" className="tick">{day(t)}</text>}
        </g>
      ))}
      {headline && (
        <rect x={x(headline.startLabel)} y={PAD.t - 12}
          width={Math.max(0, x(headline.endLabel) - x(headline.startLabel))}
          height={H - PAD.t - PAD.b + 12} className="ghost-band" />
      )}
      {band && (
        <g className="band">
          <rect x={x(band.startLabel)} y={PAD.t - 12}
            width={Math.max(0, x(band.endLabel) - x(band.startLabel))}
            height={H - PAD.t - PAD.b + 12} className={band.ret < 0 ? "band-fill neg" : "band-fill"} />
          <line x1={x(band.startLabel)} x2={x(band.startLabel)} y1={PAD.t - 12} y2={H - PAD.b} className="band-edge" />
          <line x1={x(band.endLabel)} x2={x(band.endLabel)} y1={PAD.t - 12} y2={H - PAD.b} className="band-edge" />
          <text x={(x(band.startLabel) + x(band.endLabel)) / 2} y={16} textAnchor="middle" className="band-label">
            24H WINDOW · {fmtPct(band.ret)}
          </text>
          <circle cx={x(band.startLabel)} cy={y(band.startClose)} r={5} className="dot" />
          <circle cx={x(band.endLabel)} cy={y(band.endClose)} r={5} className="dot" />
        </g>
      )}
      <path d={line} className="price-line" fill="none" />
    </svg>
  );
}

/** Every valid overlapping 24h window in the series, with the headline
 *  and the currently shifted window marked. Position, not probability. */
export function Histogram({
  windows, headline, current,
}: {
  windows: WindowResult[];
  headline: number | null;
  current: number | null;
}) {
  if (windows.length === 0) return <p className="muted">No valid windows.</p>;
  const rets = windows.map((w) => w.ret);
  const lo = Math.min(...rets, 0);
  const hi = Math.max(...rets, 0);
  const bins = 36;
  const width = (hi - lo) / bins || 0.01;
  const counts = Array(bins).fill(0) as number[];
  for (const r of rets) counts[Math.min(bins - 1, Math.floor((r - lo) / width))]++;
  const max = Math.max(...counts);
  const h = 196;
  const x = (v: number) => PAD.l + ((v - lo) / (hi - lo || 1)) * (W - PAD.l - PAD.r);
  const bw = (W - PAD.l - PAD.r) / bins;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${h}`} role="img"
      aria-label={`Distribution of ${windows.length} overlapping 24 hour windows from ${fmtPct(lo)} to ${fmtPct(hi)}.`}>
      {counts.map((c, i) => (
        <rect key={i} x={PAD.l + i * bw + 1} width={Math.max(1, bw - 2)}
          y={44 + (1 - c / max) * (h - 84)} height={(c / max) * (h - 84)}
          className={lo + (i + 0.5) * width < 0 ? "bar neg-bar" : "bar"} />
      ))}
      <line x1={x(0)} x2={x(0)} y1={40} y2={h - 34} className="zero" />
      <text x={x(0)} y={h - 12} textAnchor="middle" className="tick">0%</text>
      <text x={PAD.l} y={h - 12} className="tick">{fmtPct(lo, 0)}</text>
      <text x={W - PAD.r} y={h - 12} textAnchor="end" className="tick">{fmtPct(hi, 0)}</text>
      {headline !== null && (
        <g>
          <line x1={x(headline)} x2={x(headline)} y1={20} y2={h - 34} className="marker headline-marker" />
          <text x={Math.min(W - 70, Math.max(70, x(headline)))} y={14} textAnchor="middle" className="marker-label">HEADLINE {fmtPct(headline)}</text>
        </g>
      )}
      {current !== null && current !== headline && (
        <g>
          <line x1={x(current)} x2={x(current)} y1={38} y2={h - 34} className="marker current-marker" />
          <text x={Math.min(W - 60, Math.max(60, x(current)))} y={32} textAnchor="middle" className="marker-label current-label">NOW {fmtPct(current)}</text>
        </g>
      )}
    </svg>
  );
}
