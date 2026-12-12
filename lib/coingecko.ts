/** Defensive parsers for CoinGecko onchain (GeckoTerminal) JSON:API shapes.
 *  Pure and unit-tested with fixtures; unknown shapes return null so the
 *  route can fail closed with a clean error instead of guessing. */
import { parseCandles, type Candle } from "./window";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isSolanaAddress = (s: string) => BASE58.test(s);

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj | null =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : null;
const str = (x: unknown): string | null =>
  typeof x === "string" && x.length > 0 ? x : null;
const num = (x: unknown): number | null => {
  const n = typeof x === "string" ? Number(x) : x;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export interface PoolDetail {
  pool: string;
  name: string;
  dex: string;
  mint: string;
  symbol: string;
  tokenName: string;
  quoteSymbol: string | null;
  coingeckoCoinId: string | null;
  reserveUsd: number | null;
  volumeH24Usd: number | null;
  poolCreatedAt: string | null;
}

export function parsePoolDetail(json: unknown): PoolDetail | null {
  const root = obj(json);
  const data = obj(root?.data);
  const a = obj(data?.attributes);
  if (!root || !data || !a) return null;
  const pool = str(a.address);
  const name = str(a.name);
  if (!pool || !name || !isSolanaAddress(pool)) return null;

  const included = Array.isArray(root.included) ? root.included : [];
  const byId = new Map<string, Obj>();
  for (const item of included) {
    const it = obj(item);
    if (it && typeof it.id === "string") byId.set(it.id, it);
  }
  const rel = obj(data.relationships);
  const relItem = (key: string): Obj | null => {
    const id = str(obj(obj(rel?.[key])?.data)?.id);
    return id ? (byId.get(id) ?? null) : null;
  };
  const base = obj(relItem("base_token")?.attributes);
  const quote = obj(relItem("quote_token")?.attributes);
  const dex = obj(relItem("dex")?.attributes);
  const mint = str(base?.address);
  const symbol = str(base?.symbol);
  if (!mint || !symbol || !isSolanaAddress(mint)) return null;

  return {
    pool,
    name,
    dex: str(dex?.name) ?? "Unknown DEX",
    mint,
    symbol,
    tokenName: str(base?.name) ?? symbol,
    quoteSymbol: str(quote?.symbol),
    coingeckoCoinId: str(base?.coingecko_coin_id),
    reserveUsd: num(a.reserve_in_usd),
    volumeH24Usd: num(obj(a.volume_usd)?.h24),
    poolCreatedAt: str(a.pool_created_at),
  };
}

export function parseOhlcv(json: unknown): Candle[] {
  const attrs = obj(obj(obj(json)?.data)?.attributes);
  return parseCandles(attrs?.ohlcv_list);
}

/** From a token's pools, pick the deepest reserve. Returns its address.
 *  When `mint` is given, only pools where that mint is the BASE token count:
 *  OHLCV is fetched for the base token, so a pool where the mint is merely
 *  the quote would silently price a different token. Unknown or missing
 *  relationships fail closed. */
export function pickDeepestPool(json: unknown, mint?: string): string | null {
  const data = obj(json)?.data;
  if (!Array.isArray(data)) return null;
  let best: { address: string; reserve: number } | null = null;
  for (const item of data) {
    const a = obj(obj(item)?.attributes);
    const address = str(a?.address);
    if (!address || !isSolanaAddress(address)) continue;
    if (mint) {
      const rel = obj(obj(item)?.relationships);
      const baseId = str(obj(obj(rel?.base_token)?.data)?.id);
      if (baseId !== `solana_${mint}`) continue;
    }
    const reserve = num(a?.reserve_in_usd) ?? 0;
    if (!best || reserve > best.reserve) best = { address, reserve };
  }
  return best?.address ?? null;
}
