import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import {
  isSolanaAddress,
  parseOhlcv,
  parsePoolDetail,
  pickDeepestPool,
} from "@/lib/coingecko";
import { LookupGuard } from "@/lib/lookup-guard";
import { closedCandles, latestValidEnd } from "@/lib/window";

/**
 * Live lookup proxy. The CoinGecko key exists only in this server process:
 * it is read from process.env, sent as a header to pro-api.coingecko.com,
 * and never returned, logged, or placed in a URL.
 *
 * GET /api/pool?address=<Solana pool or token mint>
 * A pool address is used directly. If it is not a pool, it is treated as a
 * mint and the deepest-reserve pool CoinGecko returns for it where the
 * mint is the base token is checked and named in the response, so the
 * substitution is never silent.
 *
 * Abuse protection (lib/lookup-guard.ts): successes are cached 60 seconds
 * per address with their original capturedAt, errors are never cached, and
 * one client gets 30 upstream (cache-miss) lookups per rolling 10 minutes.
 * The state is in-memory per serverless instance — a speed bump for the
 * CoinGecko quota, not a global limit. Upstream 429 is still never retried.
 */
const HOST = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
const TIMEOUT_MS = 12_000;

type LookupPayload = Record<string, unknown>;
const guard = new LookupGuard<LookupPayload>();

function fail(status: number, error: string, headers?: Record<string, string>) {
  return NextResponse.json({ error }, { status, headers });
}

/** Opaque per-client key: a hash of the forwarded address, so the raw IP is
 *  never stored, logged or returned. Null when no address is identifiable —
 *  the guard then skips the limit instead of bucketing everyone together. */
function clientKey(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const raw = forwarded || request.headers.get("x-real-ip")?.trim() || "";
  if (!raw || raw.length > 64) return null;
  return createHash("sha256").update(raw).digest("hex");
}

/** Non-200 upstream: 429 stays 429 (no retry), anything else is a clean 502. */
function upstreamFail(status: number, what: string) {
  return status === 429
    ? fail(429, "CoinGecko is rate-limiting this deployment right now. Try again in a minute; the snapshot examples still work.")
    : fail(502, `CoinGecko did not answer the ${what}. Try again in a moment.`);
}


async function cg(path: string, key: string): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${HOST}${path}`, {
    headers: { "x-cg-pro-api-key": key, accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

export async function GET(request: Request) {
  const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  if (!isSolanaAddress(address)) {
    return fail(400, "Enter a Solana pool or token mint address (base58, 32–44 characters).");
  }
  const key = process.env.COINGECKO_API_KEY;
  if (!key) {
    return fail(503, "Live lookup is not configured on this deployment (no server API key). The bundled snapshot examples still work.");
  }

  // Success-only 60s cache: the payload keeps its original capturedAt and
  // the candles closed at that instant, so a hit can be briefly older but
  // can never carry a future close. Hits never count toward the limit.
  const cached = guard.getCached(address, Date.now());
  if (cached) {
    return NextResponse.json(cached, { headers: { "x-windowcheck-cache": "hit" } });
  }
  const decision = guard.checkAndRecordMiss(clientKey(request), Date.now());
  if (!decision.allowed) {
    return fail(
      429,
      "Too many new live lookups from this connection in a short window. Try again shortly; the snapshot examples still work.",
      { "retry-after": String(decision.retryAfterSeconds) },
    );
  }

  try {
    let poolAddress = address;
    let resolvedFromMint = false;
    let detailRes = await cg(
      `/pools/${poolAddress}?include=base_token,quote_token,dex`,
      key,
    );
    if (detailRes.status === 404) {
      const poolsRes = await cg(`/tokens/${address}/pools`, key);
      if (poolsRes.status === 404) return fail(404, "No Solana pool or token found for that address.");
      if (poolsRes.status !== 200) return upstreamFail(poolsRes.status, "token lookup");
      const deepest = pickDeepestPool(poolsRes.json, address);
      if (!deepest) return fail(404, "That token has no Solana pool on CoinGecko where it is the base token.");
      poolAddress = deepest;
      resolvedFromMint = true;
      detailRes = await cg(`/pools/${poolAddress}?include=base_token,quote_token,dex`, key);
    }
    if (detailRes.status === 404) return fail(404, "No Solana pool found for that address.");
    if (detailRes.status !== 200) return upstreamFail(detailRes.status, "pool lookup");
    const detail = parsePoolDetail(detailRes.json);
    if (!detail) return fail(502, "CoinGecko returned a pool shape WindowCheck does not recognise, so nothing was guessed.");
    if (resolvedFromMint && detail.mint !== address) {
      return fail(502, "The pool CoinGecko returned does not have that mint as its base token, so nothing was priced under the wrong name.");
    }

    const ohlcvRes = await cg(
      `/pools/${poolAddress}/ohlcv/hour?aggregate=1&limit=1000&currency=usd&token=base`,
      key,
    );
    if (ohlcvRes.status !== 200) return upstreamFail(ohlcvRes.status, "hourly OHLCV request");
    // One server instant, taken when the OHLCV response is in hand, is both
    // the reported fetch time and the closed-candle cutoff. CoinGecko also
    // returns the in-progress hour; counting it would stamp a partial close
    // with a close time still in the future, so it (and any future-labelled
    // candle) is dropped here, before any window, distribution or chart.
    const fetchedAtMs = Date.now();
    const candles = closedCandles(parseOhlcv(ohlcvRes.json), fetchedAtMs);
    const headlineEnd = latestValidEnd(candles, 24, fetchedAtMs);
    if (headlineEnd === null) {
      return fail(404, "This pool has no complete 24-hour run of closed hourly candles (25 labels, positive prices and volume). WindowCheck will not fill the gaps.");
    }

    const payload: LookupPayload = {
      ...detail,
      resolvedFromMint,
      headlineEnd,
      capturedAt: new Date(fetchedAtMs).toISOString(),
      candles: candles.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]),
    };
    // Only successes are cached, keyed by the address as pasted (a mint and
    // its resolved pool are separate entries, each truthful about itself),
    // with the TTL running from the fetch instant capturedAt reports.
    guard.storeSuccess(address, payload, fetchedAtMs);
    return NextResponse.json(payload, { headers: { "x-windowcheck-cache": "miss" } });
  } catch {
    return fail(502, "The live lookup timed out or could not reach CoinGecko. Try again in a moment.");
  }
}
