/**
 * L2 order book liquidity metrics and slippage simulation for Hyperliquid spot pairs.
 *
 * Uses RestClient.getOrderBook() (the Hyperliquid l2Book info endpoint, up to 20 levels per side)
 * with the spot wire coin name from spotMeta (for example "@107" for HYPE/USDC or "PURR/USDC").
 */

export interface BookLevelInput {
  px: string;
  sz: string;
  n?: number;
}

export interface OrderBookInput {
  coin?: string;
  levels: [BookLevelInput[], BookLevelInput[]];
  time?: number;
}

export interface Level {
  px: number;
  sz: number;
}

export interface LiquidityMetrics {
  bestBidPx: number | null;
  bestAskPx: number | null;
  bookMidPx: number | null;
  spreadBps: number | null;
  topBidDepthUsd: number;
  topAskDepthUsd: number;
  depthBandBps: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  depthUsd: number;
  /** Bid share of band depth minus ask share, from -1 (all asks) to +1 (all bids). */
  imbalance: number | null;
  /** True when the deepest returned level on a side is still inside the band, so depth may be understated. */
  bandTruncated: boolean;
}

export interface LiquidityFilters {
  maxSpreadBps?: number;
  minDepthUsd?: number;
}

export const DEFAULT_DEPTH_BAND_BPS = 50;

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function toLevels(raw: BookLevelInput[] | undefined): Level[] {
  if (!raw) return [];
  const out: Level[] = [];
  for (const level of raw) {
    const px = Number(level.px);
    const sz = Number(level.sz);
    if (Number.isFinite(px) && Number.isFinite(sz) && px > 0 && sz > 0) {
      out.push({ px, sz });
    }
  }
  return out;
}

export function computeLiquidityMetrics(
  book: OrderBookInput | null | undefined,
  depthBandBps = DEFAULT_DEPTH_BAND_BPS,
): LiquidityMetrics {
  if (!Number.isFinite(depthBandBps) || depthBandBps <= 0) {
    throw new Error('--depth-bps must be greater than 0.');
  }

  const bids = toLevels(book?.levels?.[0]).sort((a, b) => b.px - a.px);
  const asks = toLevels(book?.levels?.[1]).sort((a, b) => a.px - b.px);
  const bestBid = bids[0];
  const bestAsk = asks[0];
  const topBidDepthUsd = bestBid ? bestBid.px * bestBid.sz : 0;
  const topAskDepthUsd = bestAsk ? bestAsk.px * bestAsk.sz : 0;

  const base: LiquidityMetrics = {
    bestBidPx: bestBid ? bestBid.px : null,
    bestAskPx: bestAsk ? bestAsk.px : null,
    bookMidPx: null,
    spreadBps: null,
    topBidDepthUsd: round(topBidDepthUsd, 2),
    topAskDepthUsd: round(topAskDepthUsd, 2),
    depthBandBps,
    bidDepthUsd: 0,
    askDepthUsd: 0,
    depthUsd: 0,
    imbalance: null,
    bandTruncated: false,
  };

  if (!bestBid || !bestAsk) {
    return base;
  }

  const mid = (bestBid.px + bestAsk.px) / 2;
  const band = depthBandBps / 10_000;
  // Small tolerance so levels sitting exactly on the band edge are included despite floating point rounding.
  const tolerance = mid * 1e-9;
  const lowerBound = mid * (1 - band) - tolerance;
  const upperBound = mid * (1 + band) + tolerance;

  let bidDepthUsd = 0;
  for (const l of bids) if (l.px >= lowerBound) bidDepthUsd += l.px * l.sz;
  let askDepthUsd = 0;
  for (const l of asks) if (l.px <= upperBound) askDepthUsd += l.px * l.sz;
  const depthUsd = bidDepthUsd + askDepthUsd;

  const deepestBid = bids[bids.length - 1];
  const deepestAsk = asks[asks.length - 1];
  const bandTruncated =
    (deepestBid !== undefined && deepestBid.px >= lowerBound) ||
    (deepestAsk !== undefined && deepestAsk.px <= upperBound);

  return {
    ...base,
    bookMidPx: mid,
    spreadBps: round(((bestAsk.px - bestBid.px) / mid) * 10_000, 4),
    bidDepthUsd: round(bidDepthUsd, 2),
    askDepthUsd: round(askDepthUsd, 2),
    depthUsd: round(depthUsd, 2),
    imbalance: depthUsd > 0 ? round((bidDepthUsd - askDepthUsd) / depthUsd, 4) : null,
    bandTruncated,
  };
}

export function validateLiquidityFilters(filters: LiquidityFilters): void {
  if (filters.maxSpreadBps !== undefined && (!(filters.maxSpreadBps >= 0) || !Number.isFinite(filters.maxSpreadBps))) {
    throw new Error('--max-spread-bps must be 0 or greater.');
  }
  if (filters.minDepthUsd !== undefined && (!(filters.minDepthUsd >= 0) || !Number.isFinite(filters.minDepthUsd))) {
    throw new Error('--min-depth-usd must be 0 or greater.');
  }
}

/** Books without a two-sided quote never pass a spread or depth filter. */
export function passesLiquidityFilters(metrics: LiquidityMetrics | undefined, filters: LiquidityFilters): boolean {
  validateLiquidityFilters(filters);
  if (filters.maxSpreadBps === undefined && filters.minDepthUsd === undefined) {
    return true;
  }
  if (!metrics) return false;
  if (filters.maxSpreadBps !== undefined) {
    if (metrics.spreadBps === null || metrics.spreadBps > filters.maxSpreadBps) return false;
  }
  if (filters.minDepthUsd !== undefined && metrics.depthUsd < filters.minDepthUsd) {
    return false;
  }
  return true;
}

export interface OrderBookFetcher {
  getOrderBook(params: { coin: string }): Promise<OrderBookInput | null>;
}

export interface BookFetchResult {
  books: Map<string, OrderBookInput | null>;
  errors: Map<string, string>;
}

/** Fetches L2 books for the given wire coins with bounded concurrency. */
export async function fetchOrderBooks(
  client: OrderBookFetcher,
  coins: string[],
  concurrency = 4,
): Promise<BookFetchResult> {
  const books = new Map<string, OrderBookInput | null>();
  const errors = new Map<string, string>();
  const queue = [...coins];
  const workers = Math.max(1, Math.min(concurrency, queue.length));

  async function worker(): Promise<void> {
    for (;;) {
      const coin = queue.shift();
      if (coin === undefined) return;
      try {
        const book = await client.getOrderBook({ coin });
        books.set(coin, book ?? null);
      } catch (err) {
        books.set(coin, null);
        errors.set(coin, err instanceof Error ? err.message : String(err));
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { books, errors };
}

export type SlippageSide = 'buy' | 'sell';

export interface SlippageRequest {
  side: SlippageSide;
  /** Order size in quote token notional (USD for USDC quoted pairs). */
  sizeQuote?: number;
  /** Order size in base token quantity. */
  sizeBase?: number;
}

export interface SlippageFill {
  price: number;
  size: number;
  notional: number;
  /** Share of this level's visible size consumed, from 0 to 1. */
  levelShare: number;
}

export interface SlippageResult {
  side: SlippageSide;
  bestBidPx: number | null;
  bestAskPx: number | null;
  midPx: number | null;
  requestedBase: number | null;
  requestedQuote: number | null;
  filledBase: number;
  filledQuote: number;
  vwap: number | null;
  worstPx: number | null;
  /** VWAP distance from the mid price in basis points, positive means a worse price than mid. */
  slippageBps: number | null;
  /** VWAP distance from the best price on the same side in basis points. */
  impactBps: number | null;
  levelsConsumed: number;
  levelsAvailable: number;
  visibleDepthBase: number;
  visibleDepthQuote: number;
  fullyFilled: boolean;
  unfilledBase: number;
  unfilledQuote: number;
  fills: SlippageFill[];
}

/**
 * Walks the visible L2 book for a market buy (asks) or market sell (bids) and reports the VWAP,
 * slippage against the mid price, and whether the visible depth covers the requested size.
 */
export function simulateSlippage(book: OrderBookInput | null | undefined, request: SlippageRequest): SlippageResult {
  const { side } = request;
  if (side !== 'buy' && side !== 'sell') {
    throw new Error('Side must be buy or sell.');
  }
  const hasQuote = request.sizeQuote !== undefined;
  const hasBase = request.sizeBase !== undefined;
  if (hasQuote === hasBase) {
    throw new Error('Provide exactly one of --size-usd or --size.');
  }
  const requested = hasQuote ? request.sizeQuote! : request.sizeBase!;
  if (!Number.isFinite(requested) || requested <= 0) {
    throw new Error('Order size must be greater than 0.');
  }

  const bids = toLevels(book?.levels?.[0]).sort((a, b) => b.px - a.px);
  const asks = toLevels(book?.levels?.[1]).sort((a, b) => a.px - b.px);
  const levels = side === 'buy' ? asks : bids;
  const bestBid = bids[0]?.px ?? null;
  const bestAsk = asks[0]?.px ?? null;
  const midPx = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;

  let remaining = requested;
  let filledBase = 0;
  let filledQuote = 0;
  const fills: SlippageFill[] = [];

  for (const level of levels) {
    if (remaining <= 1e-12) break;
    let takeBase: number;
    if (hasQuote) {
      takeBase = Math.min(level.sz, remaining / level.px);
    } else {
      takeBase = Math.min(level.sz, remaining);
    }
    // Ignore dust remainders that would otherwise count an untouched level as consumed.
    if (takeBase <= level.sz * 1e-9) break;
    const takeQuote = takeBase * level.px;
    filledBase += takeBase;
    filledQuote += takeQuote;
    remaining -= hasQuote ? takeQuote : takeBase;
    fills.push({
      price: level.px,
      size: takeBase,
      notional: takeQuote,
      levelShare: round(takeBase / level.sz, 6),
    });
  }

  const fullyFilled = remaining <= Math.max(requested * 1e-9, 1e-12);
  const vwap = filledBase > 0 ? filledQuote / filledBase : null;
  const bestSameSide = side === 'buy' ? bestAsk : bestBid;

  let slippageBps: number | null = null;
  if (vwap !== null && midPx !== null && midPx > 0) {
    slippageBps = side === 'buy' ? ((vwap - midPx) / midPx) * 10_000 : ((midPx - vwap) / midPx) * 10_000;
  }
  let impactBps: number | null = null;
  if (vwap !== null && bestSameSide !== null && bestSameSide > 0) {
    impactBps = side === 'buy' ? ((vwap - bestSameSide) / bestSameSide) * 10_000 : ((bestSameSide - vwap) / bestSameSide) * 10_000;
  }

  let visibleDepthBase = 0;
  let visibleDepthQuote = 0;
  for (const l of levels) {
    visibleDepthBase += l.sz;
    visibleDepthQuote += l.px * l.sz;
  }

  return {
    side,
    bestBidPx: bestBid,
    bestAskPx: bestAsk,
    midPx,
    requestedBase: hasBase ? requested : null,
    requestedQuote: hasQuote ? requested : null,
    filledBase,
    filledQuote,
    vwap,
    worstPx: fills.length > 0 ? fills[fills.length - 1].price : null,
    slippageBps: slippageBps === null ? null : round(slippageBps, 4),
    impactBps: impactBps === null ? null : round(impactBps, 4),
    levelsConsumed: fills.length,
    levelsAvailable: levels.length,
    visibleDepthBase,
    visibleDepthQuote,
    fullyFilled,
    unfilledBase: hasBase && !fullyFilled ? Math.max(0, remaining) : 0,
    unfilledQuote: hasQuote && !fullyFilled ? Math.max(0, remaining) : 0,
    fills,
  };
}
