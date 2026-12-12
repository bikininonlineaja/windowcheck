import snapshot from "@/data/snapshot.json";
import { parseCandles, type Candle } from "./window";

export interface PoolData {
  id: string;
  label: string;
  symbol: string;
  name: string;
  pair: string;
  dex: string;
  pool: string;
  mint: string;
  coingeckoCoinId: string | null;
  reserveUsd: number | null;
  volumeH24Usd: number | null;
  poolCreatedAt: string | null;
  note: string | null;
  /** Default headline window end (candle label, epoch seconds). */
  headlineEnd: number;
  candles: Candle[];
  origin: "snapshot" | "live";
  capturedAt: string;
}

export const SNAPSHOT = snapshot;

export const EXAMPLES: PoolData[] = snapshot.examples.map((e) => ({
  id: e.id,
  label: e.label,
  symbol: e.symbol,
  name: e.name,
  pair: e.pair,
  dex: e.dex,
  pool: e.pool,
  mint: e.mint,
  coingeckoCoinId: e.coingeckoCoinId,
  reserveUsd: e.reserveUsd,
  volumeH24Usd: e.volumeH24Usd,
  poolCreatedAt: e.poolCreatedAt,
  note: e.note,
  headlineEnd: Math.floor(Date.parse(e.headlineEndLabel) / 1000),
  candles: parseCandles(e.candles),
  origin: "snapshot",
  capturedAt: snapshot.capturedAt,
}));
