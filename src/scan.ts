import type { RestClient } from '@siebly/hyperliquid-api';
import { buildSpotMarketRows, matchSpotPair } from './spot.js';
import {
  computeLiquidityMetrics,
  DEFAULT_DEPTH_BAND_BPS,
  fetchOrderBooks,
  passesLiquidityFilters,
  round,
  simulateSlippage,
  type LiquidityMetrics,
  type OrderBookInput,
  type SlippageResult,
  type SlippageSide,
} from './liquidity.js';
import type { SpotMarketRow } from './types.js';

export type SpotScanSort = 'volume' | 'mcap' | 'change' | 'losers' | 'price' | 'spread' | 'depth';

export const SPOT_SCAN_SORTS: readonly SpotScanSort[] = ['volume', 'mcap', 'change', 'losers', 'price', 'spread', 'depth'];

export interface SpotScanOptions {
  sort?: SpotScanSort;
  limit?: number;
  quote?: string;
  search?: string;
  minVolume?: number;
  minChange?: number;
  maxChange?: number;
  /** Fetch live L2 books and add spread, depth, and imbalance columns. */
  book?: boolean;
  depthBandBps?: number;
  maxSpreadBps?: number;
  minDepthUsd?: number;
  /** Maximum number of candidate pairs whose L2 book is fetched (default 60). */
  bookLimit?: number;
}

export interface SpotScanRow extends SpotMarketRow {
  liquidity?: LiquidityMetrics;
}

export interface SpotScanResult {
  sort: SpotScanSort;
  bookEnriched: boolean;
  depthBandBps: number;
  candidatesChecked: number;
  booksFetched: number;
  bookErrors: number;
  matched: number;
  rows: SpotScanRow[];
}

export const DEFAULT_BOOK_LIMIT = 60;

export function needsBook(options: SpotScanOptions): boolean {
  return Boolean(
    options.book ||
      options.maxSpreadBps !== undefined ||
      options.minDepthUsd !== undefined ||
      options.sort === 'spread' ||
      options.sort === 'depth',
  );
}

/** Applies volume, quote, search, and 24h change filters to spot market rows. */
export function filterScanCandidates(rows: SpotMarketRow[], options: SpotScanOptions): SpotMarketRow[] {
  let list = rows.slice();
  if (options.minVolume !== undefined && options.minVolume > 0) {
    list = list.filter((r) => r.dayNtlVlm >= options.minVolume!);
  }
  if (options.quote) {
    const q = options.quote.trim().toUpperCase();
    list = list.filter((r) => r.quote.toUpperCase() === q);
  }
  if (options.search) {
    const s = options.search.trim().toLowerCase();
    list = list.filter(
      (r) =>
        r.pair.toLowerCase().includes(s) ||
        r.base.toLowerCase().includes(s) ||
        r.coin.toLowerCase().includes(s) ||
        r.tokenId.toLowerCase().includes(s),
    );
  }
  if (options.minChange !== undefined) {
    list = list.filter((r) => r.change24hPct !== null && r.change24hPct >= options.minChange!);
  }
  if (options.maxChange !== undefined) {
    list = list.filter((r) => r.change24hPct !== null && r.change24hPct <= options.maxChange!);
  }
  return list;
}

export function sortScanRows<T extends SpotScanRow>(rows: T[], sort: SpotScanSort): T[] {
  const list = rows.slice();
  const nullLast = (v: number | null | undefined, fallback: number) => (v === null || v === undefined ? fallback : v);
  list.sort((a, b) => {
    switch (sort) {
      case 'mcap':
        return b.marketCapUsd - a.marketCapUsd || b.dayNtlVlm - a.dayNtlVlm;
      case 'change':
        return nullLast(b.change24hPct, -Infinity) - nullLast(a.change24hPct, -Infinity) || b.dayNtlVlm - a.dayNtlVlm;
      case 'losers':
        return nullLast(a.change24hPct, Infinity) - nullLast(b.change24hPct, Infinity) || b.dayNtlVlm - a.dayNtlVlm;
      case 'price':
        return (b.midPx ?? b.markPx) - (a.midPx ?? a.markPx);
      case 'spread':
        return (
          nullLast(a.liquidity?.spreadBps, Infinity) - nullLast(b.liquidity?.spreadBps, Infinity) ||
          b.dayNtlVlm - a.dayNtlVlm
        );
      case 'depth':
        return (b.liquidity?.depthUsd ?? -1) - (a.liquidity?.depthUsd ?? -1) || b.dayNtlVlm - a.dayNtlVlm;
      case 'volume':
      default:
        return b.dayNtlVlm - a.dayNtlVlm;
    }
  });
  return list;
}

export async function scanSpotMarkets(client: RestClient, options: SpotScanOptions = {}): Promise<SpotScanResult> {
  const sort = options.sort ?? 'volume';
  if (!SPOT_SCAN_SORTS.includes(sort)) {
    throw new Error('Invalid --sort value: "' + sort + '". Use ' + SPOT_SCAN_SORTS.join(', ') + '.');
  }
  const depthBandBps = options.depthBandBps ?? DEFAULT_DEPTH_BAND_BPS;
  const limit = options.limit ?? 20;
  const bookLimit = options.bookLimit ?? DEFAULT_BOOK_LIMIT;

  const spotData = await client.getSpotAssetContexts();
  const candidates = filterScanCandidates(buildSpotMarketRows(spotData), options);
  const bookEnriched = needsBook(options);

  let rows: SpotScanRow[];
  let candidatesChecked = candidates.length;
  let booksFetched = 0;
  let bookErrors = 0;

  if (bookEnriched) {
    // Rank candidates by 24h volume first so the bounded book fetch covers the most traded pairs.
    const byVolume = sortScanRows(candidates, 'volume').slice(0, bookLimit);
    candidatesChecked = byVolume.length;
    const { books, errors } = await fetchOrderBooks(
      client,
      byVolume.map((r) => r.coin),
    );
    booksFetched = books.size - errors.size;
    bookErrors = errors.size;
    rows = byVolume.map((r) => ({
      ...r,
      liquidity: computeLiquidityMetrics(books.get(r.coin) ?? null, depthBandBps),
    }));
    rows = rows.filter((r) =>
      passesLiquidityFilters(r.liquidity, { maxSpreadBps: options.maxSpreadBps, minDepthUsd: options.minDepthUsd }),
    );
  } else {
    rows = candidates.slice();
  }

  const sorted = sortScanRows(rows, sort);
  return {
    sort,
    bookEnriched,
    depthBandBps,
    candidatesChecked,
    booksFetched,
    bookErrors,
    matched: sorted.length,
    rows: sorted.slice(0, limit),
  };
}

export interface SpotSlippageReport extends SlippageResult {
  pair: string;
  coin: string;
  base: string;
  quote: string;
  bookTimeIso: string | null;
  sizeMode: 'quote' | 'base';
  /** Estimated cost of slippage against mid, in quote token units. */
  slippageCostQuote: number | null;
}

export interface SpotSlippageOptions {
  side: SlippageSide;
  pair: string;
  sizeQuote?: number;
  sizeBase?: number;
}

export function buildSlippageReport(
  market: Pick<SpotMarketRow, 'pair' | 'coin' | 'base' | 'quote'>,
  book: OrderBookInput | null | undefined,
  options: { side: SlippageSide; sizeQuote?: number; sizeBase?: number },
): SpotSlippageReport {
  const sim = simulateSlippage(book, options);
  const slippageCostQuote =
    sim.midPx !== null && sim.vwap !== null
      ? round(Math.abs(sim.vwap - sim.midPx) * sim.filledBase * (sim.slippageBps !== null && sim.slippageBps < 0 ? -1 : 1), 6)
      : null;
  return {
    pair: market.pair,
    coin: market.coin,
    base: market.base,
    quote: market.quote,
    bookTimeIso: book?.time !== undefined && Number.isFinite(book.time) ? new Date(book.time).toISOString() : null,
    sizeMode: options.sizeQuote !== undefined ? 'quote' : 'base',
    ...sim,
    slippageCostQuote,
  };
}

export async function estimateSpotSlippage(client: RestClient, options: SpotSlippageOptions): Promise<SpotSlippageReport> {
  const spotData = await client.getSpotAssetContexts();
  const rows = buildSpotMarketRows(spotData);
  const market = matchSpotPair(rows, options.pair);
  if (!market) {
    throw new Error('Spot pair not found: "' + options.pair + '". Try e.g. HYPE/USDC, PURR/USDC, or @107.');
  }
  // Always query the wire coin name so pairs such as HYPE/USDC resolve to their "@107" book.
  const book = (await client.getOrderBook({ coin: market.coin })) as OrderBookInput | null;
  return buildSlippageReport(market, book, options);
}
