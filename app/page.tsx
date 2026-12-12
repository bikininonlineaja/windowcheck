"use client";
import { useMemo, useState } from "react";
import { Histogram, PriceChart } from "@/components/Charts";
import { EXAMPLES, SNAPSHOT, type PoolData } from "@/lib/data";
import {
  candleMap, closedWindowEnds, closeTime, distribution, distributionStats, fmtPct, fmtPrice,
  fmtUsd, fmtUtc, HOUR, isoUtc, parseCandles, shifts, verdict, windowAt,
} from "@/lib/window";

const CHIPS = [-12, -6, -3, 0, 3, 6, 12];
const trunc = (s: string) => `${s.slice(0, 6)}…${s.slice(-6)}`;
const signed = (h: number) => (h === 0 ? "0h" : `${h > 0 ? "+" : "−"}${Math.abs(h)}h`);

function Attribution() {
  return (
    <p className="attribution">
      On-chain data powered by{" "}
      <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">
        GeckoTerminal (CoinGecko API)
      </a>
    </p>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="mini" aria-label={`Copy ${label}`}
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1600); } catch { /* clipboard unavailable */ }
      }}>
      {done ? "copied" : "copy"}
    </button>
  );
}

export default function Page() {
  const [pool, setPool] = useState<PoolData>(EXAMPLES[0]);
  const [anchor, setAnchor] = useState(EXAMPLES[0].headlineEnd);
  const [shift, setShift] = useState(0);
  const [address, setAddress] = useState("");
  const [claimed, setClaimed] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const map = useMemo(() => candleMap(pool.candles), [pool]);
  const windows = useMemo(() => distribution(pool.candles), [pool]);
  const headline = windowAt(map, anchor);
  const current = windowAt(map, anchor + shift * HOUR);
  const stats = headline ? distributionStats(windows, headline.ret) : null;
  const v = useMemo(() => verdict(map, anchor), [map, anchor]);
  const week = windowAt(map, anchor, 168);
  const chipPoints = shifts(map, anchor, CHIPS);
  // A headline may only end on a candle already closed at capture/fetch.
  // This keeps the snapshot's final still-open-at-capture candle (disclosed
  // in the distribution) from ever being presented as a close.
  const ends = useMemo(
    () => closedWindowEnds(windows, Date.parse(pool.capturedAt)),
    [windows, pool.capturedAt],
  );
  const anchorIdx = Math.max(0, ends.indexOf(anchor));
  const isExample = pool.origin === "snapshot";
  const claimedNum = claimed.trim() === "" ? null : Number(claimed);

  function load(p: PoolData) {
    setPool(p); setAnchor(p.headlineEnd); setShift(0); setError(null);
  }

  async function lookup(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/pool?address=${encodeURIComponent(address.trim())}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setError(j.error ?? "Live lookup failed."); return; }
      load({
        id: j.pool, label: j.name, symbol: j.symbol, name: j.tokenName,
        pair: j.name, dex: j.dex, pool: j.pool, mint: j.mint,
        coingeckoCoinId: j.coingeckoCoinId, reserveUsd: j.reserveUsd,
        volumeH24Usd: j.volumeH24Usd, poolCreatedAt: j.poolCreatedAt,
        note: j.resolvedFromMint
          ? "You entered a mint; this is the deepest-reserve pool CoinGecko returned for it where the mint is the base token, named here so the choice is never silent."
          : null,
        headlineEnd: j.headlineEnd, candles: parseCandles(j.candles),
        origin: "live", capturedAt: j.capturedAt,
      });
    } catch {
      setError("Could not reach the WindowCheck lookup route.");
    } finally { setLoading(false); }
  }

  const cardText = headline ? [
    `WindowCheck — ${pool.label} (${pool.dex}, Solana)`,
    ``,
    `Headline window: ${fmtPct(headline.ret)} in 24h, close-to-close`,
    `${fmtUtc(closeTime(headline.startLabel))} → ${fmtUtc(closeTime(headline.endLabel))}`,
    `Same 24h, moved: ${chipPoints.filter((p) => p.hours !== 0).map((p) => `${signed(p.hours)} ${p.window ? fmtPct(p.window.ret) : "no complete window"}`).join(" · ")}`,
    stats ? `Context: ${stats.n} overlapping 24h windows in this pool, median ${fmtPct(stats.median)}, range ${fmtPct(stats.min)} to ${fmtPct(stats.max)}. Headline percentile ${stats.percentile.toFixed(0)} (position, not probability).` : "",
    week ? `7 days to the same end: ${fmtPct(week.ret)}.` : `7-day window: not complete.`,
    `Verdict: ${v.kind}. ${v.reason}`,
    ``,
    `Pool ${pool.pool} · Mint ${pool.mint}`,
    isExample
      ? `Generated example from a scan of ${SNAPSHOT.scan.uniquePools} Solana pools (${SNAPSHOT.scan.eligiblePools} eligible) — not a claim anyone posted. Snapshot ${pool.capturedAt}.`
      : `Fetched ${pool.capturedAt}. One pool, not a global price.`,
    isExample
      ? `Method: hourly close-to-close, fixed duration, whole window shifted, missing candles never filled. Snapshot as recorded: its final 09:00 UTC candle was still open at the 09:40 UTC capture, so it sits only in the distribution's last window and cannot be a headline. Verdict and percentile are WindowCheck calculations, not CoinGecko fields. On-chain data powered by GeckoTerminal (CoinGecko API).`
      : `Method: closed hourly candles only, fixed duration, whole window shifted, missing candles never filled. Verdict and percentile are WindowCheck calculations, not CoinGecko fields. On-chain data powered by GeckoTerminal (CoinGecko API).`,
  ].filter(Boolean).join("\n") : "";

  function downloadJson() {
    if (!headline) return;
    const payload = {
      tool: "WindowCheck", pool: pool.pool, mint: pool.mint, dex: pool.dex,
      pair: pool.pair, origin: pool.origin, capturedAt: pool.capturedAt,
      generatedExample: isExample,
      headline: { ...headline, startCloseTimeUtc: isoUtc(closeTime(headline.startLabel)), endCloseTimeUtc: isoUtc(closeTime(headline.endLabel)) },
      shifts: chipPoints.map((p) => ({ hours: p.hours, return: p.window?.ret ?? null, volumeUsd: p.window?.volumeUsd ?? null })),
      distribution: stats, sevenDaySameEnd: week, verdict: v,
      method: isExample
        ? "Hourly close-to-close, fixed 24h, all 25 inclusive labels required, prices and volumes > 0, no interpolation. Percentile is position among overlapping windows, not probability. Snapshot as recorded: its final 09:00 UTC candle was still open at the 09:40 UTC capture, so it sits only in the distribution's last window and cannot be a headline; the example headline, shifts and 7 days do not touch it."
        : "Closed hourly candles only, close-to-close, fixed 24h, all 25 inclusive labels required, prices and volumes > 0, no interpolation. Percentile is position among overlapping windows, not probability.",
      attribution: "On-chain data powered by GeckoTerminal (CoinGecko API), https://www.geckoterminal.com",
    };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    a.download = `windowcheck-${pool.symbol.toLowerCase()}-${anchor}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <main>
      <header className="topbar">
        <a className="wordmark" href="#top"><span className="dial" aria-hidden="true" />WINDOWCHECK</a>
        <p>Solana return claims, cross-examined by the clock</p>
        <nav><a href="#check">Check a pool</a><a href="#method">Method</a></nav>
      </header>

      <section className="hero" id="top">
        <div className="hero-head">
          <h1>Move the clock.<br /><em>Watch the headline change.</em></h1>
          <div className="examples" role="group" aria-label="Examples">
            {EXAMPLES.map((e) => (
              <button key={e.id} type="button" onClick={() => load(e)}
                className={pool.id === e.id ? "tab active" : "tab"} aria-pressed={pool.id === e.id}>
                {e.label}<small>{e.dex}</small>
              </button>
            ))}
            {!isExample && <span className="tab active">{pool.label}<small>live lookup</small></span>}
          </div>
        </div>

        <p className="provenance-line">
          {isExample ? (
            <><strong>Generated example — not a claim anyone posted.</strong> Found by scanning {SNAPSHOT.scan.uniquePools} Solana pools → {SNAPSHOT.scan.eligiblePools} eligible → {SNAPSHOT.scan.dramaticCandidates} dramatic. Snapshot {fmtUtc(Date.parse(pool.capturedAt) / 1000)}, not live.</>
          ) : (
            <><strong>Live lookup</strong> fetched {fmtUtc(Date.parse(pool.capturedAt) / 1000)}. Closed hourly candles only — the still-open hour never counts. Default window: the most recent complete 24 hours. Move the anchor below to interrogate another moment.</>
          )}
        </p>

        <div className="stage">
          <div className="number-block">
            <p className="kicker">{pool.label} · {pool.dex} · 24 hours {shift === 0 ? "unshifted" : `shifted ${signed(shift)}`}</p>
            <p className={`big ${current && current.ret < 0 ? "neg" : ""}`} aria-live="polite">
              {current ? fmtPct(current.ret) : "—"}
            </p>
            {current ? (
              <p className="window-times">
                {fmtPrice(current.startClose)} → {fmtPrice(current.endClose)}<br />
                {fmtUtc(closeTime(current.startLabel))} →<br />{fmtUtc(closeTime(current.endLabel))}
              </p>
            ) : (
              <p className="window-times">No complete 24h window there. A required hourly candle is missing, and WindowCheck never fills gaps.</p>
            )}
            <p className={`stamp ${v.kind}`}>{v.kind.replaceAll("-", " ")}</p>
          </div>

          <div className="chart-block">
            <PriceChart candles={pool.candles} anchorEnd={anchor} current={current} headline={headline} />
            <Attribution />
          </div>
        </div>

        <div className="clock">
          <label htmlFor="shift">
            <span>Drag the clock — same 24 hours, whole window moved</span>
            <strong>{signed(shift)}</strong>
          </label>
          <input id="shift" type="range" min={-12} max={12} step={1} value={shift}
            onChange={(e) => setShift(Number(e.target.value))}
            aria-valuetext={`Window shifted ${signed(shift)}${current ? `, return ${fmtPct(current.ret)}` : ", no complete window"}`} />
          <div className="ticks" aria-hidden="true">
            {Array.from({ length: 25 }, (_, i) => <span key={i} className={i % 3 === 0 ? "major" : ""} />)}
          </div>
          <div className="chips">
            {chipPoints.map((p) => (
              <button key={p.hours} type="button" onClick={() => setShift(p.hours)}
                className={shift === p.hours ? "chip active" : "chip"} aria-pressed={shift === p.hours}>
                <small>{signed(p.hours)}</small>
                <strong className={p.window && p.window.ret < 0 ? "neg" : ""}>{p.window ? fmtPct(p.window.ret) : "no data"}</strong>
              </button>
            ))}
          </div>
        </div>

        <p className="verdict-reason"><strong>Why this verdict:</strong> {v.reason} A fragile window is not proof anyone lied — it is a reason to publish the window with the number.</p>
      </section>

      <section className="grid">
        <article className="panel wide">
          <h2>Where the headline sits</h2>
          {stats && headline ? (
            <>
              <p className="lede">
                All <strong>{stats.n.toLocaleString()}</strong> valid overlapping 24h windows in this pool&apos;s series:
                median <strong>{fmtPct(stats.median)}</strong>, range {fmtPct(stats.min)} to {fmtPct(stats.max)}.
                The headline sits at percentile <strong>{stats.percentile.toFixed(0)}</strong> — a position, not a probability.
                {isExample && stats.percentile.toFixed(0) === "100" && " Percentile 100 is partly a selection artifact: a scan that hunts extremes finds the maximum."}
              </p>
              <Histogram windows={windows} headline={headline.ret} current={current?.ret ?? null} />
              <p className="muted">Overlapping windows share most of their hours. They are context, not independent observations, and this says nothing about what happens next.{isExample && " Snapshot as recorded: the final 09:00 UTC candle was still open at the 09:40 UTC capture, so it sits only in this distribution's last window — it cannot be selected as a headline, and the example headline, shifts and 7 days do not touch it."}</p>
              <Attribution />
            </>
          ) : <p className="muted">Not enough complete windows.</p>}
        </article>

        <article className="panel">
          <h2>The honest context</h2>
          {week ? (
            <p className="lede">
              7 days to the same end: <strong className="acid">{fmtPct(week.ret)}</strong> on {fmtUsd(week.volumeUsd)} of window volume.
              {pool.symbol === "ZEC" && isExample && anchor === pool.headlineEnd && week.ret > 0
                ? " Bridged ZEC really did rise that week. The direction was real; the 24-hour magnitude was fragile."
                : " A longer window is a different claim — check it before repeating either."}
            </p>
          ) : <p className="muted">The 7-day window to this end is incomplete, so it is not shown as a number.</p>}
          {pool.note && <p>{pool.note}</p>}
          <p>One pool can differ from the wider market. No wallet, no trading, no signals, no forecast.</p>
          <Attribution />
        </article>

        <article className="panel">
          <h2>Provenance</h2>
          <dl>
            <div><dt>Pool</dt><dd><code title={pool.pool}>{trunc(pool.pool)}</code> <CopyButton text={pool.pool} label="pool address" /></dd></div>
            <div><dt>Mint</dt><dd><code title={pool.mint}>{trunc(pool.mint)}</code> <CopyButton text={pool.mint} label="mint address" /></dd></div>
            <div><dt>DEX / chain</dt><dd>{pool.dex} · Solana</dd></div>
            <div><dt>Reserve {isExample ? "(snapshot)" : ""}</dt><dd>{pool.reserveUsd ? fmtUsd(pool.reserveUsd) : "—"}</dd></div>
            <div><dt>Pool 24h volume {isExample ? "(snapshot)" : ""}</dt><dd>{pool.volumeH24Usd ? fmtUsd(pool.volumeH24Usd) : "—"}</dd></div>
            <div><dt>Headline window volume</dt><dd>{headline ? fmtUsd(headline.volumeUsd) : "—"}</dd></div>
            <div><dt>Pool created</dt><dd>{pool.poolCreatedAt ? fmtUtc(Date.parse(pool.poolCreatedAt) / 1000) : "—"}</dd></div>
            {pool.coingeckoCoinId && <div><dt>CoinGecko id</dt><dd><code>{pool.coingeckoCoinId}</code></dd></div>}
          </dl>
          <Attribution />
        </article>
      </section>

      <section className="panel anchor-panel">
        <h2>Interrogate another moment</h2>
        <p>Move the anchor to any complete 24h window in the series, then drag the clock again. The verdict, distribution position and card all follow.</p>
        <label htmlFor="anchor">
          <span>Headline window ends</span>
          <strong>{fmtUtc(closeTime(anchor))}</strong>
        </label>
        <input id="anchor" type="range" min={0} max={Math.max(0, ends.length - 1)} step={1}
          value={anchorIdx} disabled={ends.length === 0}
          onChange={(e) => { setAnchor(ends[Number(e.target.value)]); setShift(0); }}
          aria-valuetext={`Window ending ${fmtUtc(closeTime(anchor))}`} />
        <div className="row">
          <button type="button" className="ghost" onClick={() => { setAnchor(pool.headlineEnd); setShift(0); }}>
            {isExample ? "Back to the generated example" : "Back to the most recent window"}
          </button>
          <label className="claimed">
            Someone claimed
            <input inputMode="decimal" placeholder="e.g. 31" value={claimed} onChange={(e) => setClaimed(e.target.value)} aria-label="Claimed percent" />
            % in 24h
          </label>
        </div>
        {claimedNum !== null && Number.isFinite(claimedNum) && headline && (
          <p className="claim-note">
            Claimed {claimedNum.toFixed(2)}% vs {fmtPct(headline.ret)} computed close-to-close for this pool and window —
            a gap of {Math.abs(claimedNum - headline.ret * 100).toFixed(2)} percentage points.
            A different pool, price source or window could explain it; WindowCheck only shows what this window supports.
          </p>
        )}
      </section>

      <section className="grid" id="check">
        <article className="panel">
          <h2>Check a Solana pool</h2>
          <p>Paste a pool address, or a token mint to use the deepest-reserve pool CoinGecko returns for it where the mint is the base token. Closed hourly CoinGecko onchain candles are fetched server-side (the in-progress hour is dropped); the key never reaches your browser.</p>
          <form onSubmit={lookup} className="lookup">
            <label htmlFor="address">Pool or mint address</label>
            <input id="address" value={address} onChange={(e) => setAddress(e.target.value)}
              placeholder="2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C" autoComplete="off" spellCheck={false} />
            <button type="submit" className="primary" disabled={loading || !address.trim()}>
              {loading ? "Checking…" : "Check the window"}
            </button>
          </form>
          {error && <p className="error" role="alert">{error}</p>}
          <Attribution />
        </article>

        <article className="panel">
          <h2>Correction card</h2>
          <p>Publish the number with its window, or don&apos;t publish the number.</p>
          <pre className="card">{cardText || "No complete headline window to card."}</pre>
          <div className="row">
            <button type="button" className="primary" disabled={!headline}
              onClick={async () => { try { await navigator.clipboard.writeText(cardText); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* unavailable */ } }}>
              {copied ? "Copied" : "Copy card (Markdown-ready text)"}
            </button>
            <button type="button" className="ghost" disabled={!headline} onClick={downloadJson}>Download provenance JSON</button>
          </div>
        </article>
      </section>

      <section className="method" id="method">
        <h2>Method, fixed before the examples were chosen</h2>
        <div className="method-grid">
          <div><h3>The window</h3><p>Close-to-close, fixed 24 hours. In a live lookup the still-open hour never counts, so no headline carries a close time in the future; the bundled snapshot is computed as recorded and its one still-open-at-capture tail candle is disclosed with the distribution and cannot be a headline. A candle timestamp labels the start of its hour; times shown are closes, in UTC. Shifting moves the whole window — the duration never changes to make a point.</p></div>
          <div><h3>Fail closed</h3><p>All 25 inclusive hourly labels must exist, with positive prices and volume. One missing candle and the window does not exist. Nothing is interpolated, forward-filled or quietly shortened.</p></div>
          <div><h3>The verdict</h3><p>Robust, window-sensitive, or not enough data — never &ldquo;lie&rdquo; or &ldquo;scam&rdquo;. Robust means every valid ±6h shift keeps the sign and stays within 10 percentage points. A sign flip, a 25-point collapse, or drift past the robust band is sensitive, and the reason says which — and how many of the 12 shifts had complete data. The verdict and percentile are WindowCheck calculations, not CoinGecko fields.</p></div>
          <div><h3>Selection, disclosed</h3><p>The examples came from scanning {SNAPSHOT.scan.uniquePools} pools; {SNAPSHOT.scan.eligiblePools} passed reserve, volume and age filters, {SNAPSHOT.scan.dramaticCandidates} looked dramatic. Hunting extremes finds extremes. This proves fragile headlines exist, not that most claims are fragile.</p></div>
          <div><h3>What it is not</h3><p>Not a price oracle, signal, forecast or accusation. One pool, hourly closes, overlapping comparison windows. Percentile is position in this pool&apos;s own history, never a probability.</p></div>
          <div><h3>Why it exists</h3><p>A return without its window is half a fact. Journalists, newsletter writers and community teams can test the other half before publishing, then publish the card instead of the bare percentage.</p></div>
        </div>
      </section>

      <footer>
        <p><strong>WindowCheck</strong> — built during the CoinGecko × Superteam Long Tail hackathon. Snapshot examples captured {SNAPSHOT.capturedAt}.</p>
        <Attribution />
      </footer>
    </main>
  );
}
