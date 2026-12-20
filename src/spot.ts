import { RestClient, WebsocketClient } from '@siebly/hyperliquid-api';
import type {
  SpotAssetContext,
  SpotMeta,
  SpotMetaAndAssetContexts,
  SpotToken,
} from '@siebly/hyperliquid-api';
import type {
  AuctionWindow,
  SpotAuctionReport,
  SpotBookLevel,
  SpotBookReport,
  SpotMarketRow,
  SpotMarketsOptions,
  SpotOrderInput,
  SpotOrderPlan,
  SpotTokenReport,
  SpotTradeRow,
  SpotTransferInput,
  SpotTransferPlan,
  SpotWatchUpdate,
  WalletSpotBalanceRow,
  WalletSpotBalancesReport,
} from './types.js';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const BASE_SPOT_TAKER_FEE = 0.0007;
const BASE_SPOT_MAKER_FEE = 0.0004;

export interface ClientConfig {
  testnet?: boolean;
  privateKey?: string;
}

export function createRestClient(config: ClientConfig = {}): RestClient {
  return new RestClient({
    testnet: Boolean(config.testnet),
    ...(config.privateKey ? { privateKey: config.privateKey } : {}),
  });
}

function toNum(v: string | number | null | undefined): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function toNullableNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function computeChange24hPct(markPx: number, prevDayPx: number): number | null {
  if (!Number.isFinite(prevDayPx) || prevDayPx <= 0 || !Number.isFinite(markPx)) {
    return null;
  }
  return ((markPx - prevDayPx) / prevDayPx) * 100;
}

/**
 * Join spot universe entries with asset contexts by exact wire coin name (ctx.coin === u.name).
 */
export function buildSpotMarketRows(spotMetaAndCtxs: SpotMetaAndAssetContexts): SpotMarketRow[] {
  const [meta, ctxs] = spotMetaAndCtxs;
  const tokenByIndex = new Map<number, SpotToken>();
  for (const t of meta.tokens) {
    tokenByIndex.set(t.index, t);
  }

  const ctxByCoin = new Map<string, SpotAssetContext>();
  for (const c of ctxs) {
    if (c && typeof c.coin === 'string') {
      ctxByCoin.set(c.coin, c);
    }
  }

  const rows: SpotMarketRow[] = [];
  for (const u of meta.universe) {
    const baseToken = tokenByIndex.get(u.tokens[0]);
    const quoteToken = tokenByIndex.get(u.tokens[1]);
    if (!baseToken || !quoteToken) continue;

    const ctx = ctxByCoin.get(u.name);
    const markPx = toNum(ctx?.markPx);
    const midPx = toNullableNum(ctx?.midPx);
    const prevDayPx = toNum(ctx?.prevDayPx);
    const dayNtlVlm = toNum(ctx?.dayNtlVlm);
    const dayBaseVlm = toNum(ctx?.dayBaseVlm);
    const circulatingSupply = toNum(ctx?.circulatingSupply);
    const totalSupply = toNum(ctx?.totalSupply);
    const effectivePx = midPx ?? markPx;
    const isUsdQuote = quoteToken.name === 'USDC' || quoteToken.name === 'USDH' || quoteToken.name === 'USDT0';
    const marketCapUsd = isUsdQuote ? circulatingSupply * effectivePx : 0;
    const fdvUsd = isUsdQuote ? totalSupply * effectivePx : 0;

    rows.push({
      pair: `${baseToken.name}/${quoteToken.name}`,
      coin: u.name,
      base: baseToken.name,
      quote: quoteToken.name,
      tokenId: baseToken.tokenId,
      baseTokenIndex: baseToken.index,
      quoteTokenIndex: quoteToken.index,
      szDecimals: baseToken.szDecimals,
      isCanonical: Boolean(u.isCanonical || baseToken.isCanonical),
      markPx,
      midPx,
      prevDayPx,
      change24hPct: computeChange24hPct(markPx, prevDayPx),
      dayNtlVlm,
      dayBaseVlm,
      circulatingSupply,
      totalSupply,
      marketCapUsd,
      fdvUsd,
      evmAddress: baseToken.evmContract?.address ?? null,
    });
  }

  return rows;
}

export function filterAndSortMarkets(rows: SpotMarketRow[], options: SpotMarketsOptions = {}): SpotMarketRow[] {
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

  const sort = options.sort ?? 'volume';
  list.sort((a, b) => {
    switch (sort) {
      case 'mcap':
        return b.marketCapUsd - a.marketCapUsd || b.dayNtlVlm - a.dayNtlVlm;
      case 'change':
        return (b.change24hPct ?? -Infinity) - (a.change24hPct ?? -Infinity);
      case 'price':
        return (b.midPx ?? b.markPx) - (a.midPx ?? a.markPx);
      case 'volume':
      default:
        return b.dayNtlVlm - a.dayNtlVlm || b.marketCapUsd - a.marketCapUsd;
    }
  });

  if (options.limit && options.limit > 0) {
    return list.slice(0, options.limit);
  }
  return list;
}

export async function fetchSpotMarkets(
  client: RestClient,
  options: SpotMarketsOptions = {},
): Promise<SpotMarketRow[]> {
  const spotData = await client.getSpotAssetContexts();
  const rows = buildSpotMarketRows(spotData);
  return filterAndSortMarkets(rows, options);
}

export function matchSpotToken(meta: SpotMeta, query: string): SpotToken | null {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const upper = trimmed.toUpperCase();

  // Exact tokenId match
  const byId = meta.tokens.find((t) => t.tokenId.toLowerCase() === lower);
  if (byId) return byId;

  // Exact symbol match (prefer canonical if duplicates exist)
  const bySymbol = meta.tokens.filter((t) => t.name.toUpperCase() === upper);
  if (bySymbol.length > 0) {
    return bySymbol.find((t) => t.isCanonical) ?? bySymbol[0];
  }

  // Exact index match if numeric
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed);
    const byIdx = meta.tokens.find((t) => t.index === idx);
    if (byIdx) return byIdx;
  }

  // Partial fullName or symbol match
  return (
    meta.tokens.find(
      (t) =>
        t.name.toLowerCase().includes(lower) ||
        (t.fullName && t.fullName.toLowerCase().includes(lower)),
    ) ?? null
  );
}

export function matchSpotPair(rows: SpotMarketRow[], query: string): SpotMarketRow | null {
  const trimmed = query.trim();
  const upper = trimmed.toUpperCase();

  // Exact wire coin match (e.g. @107 or PURR/USDC)
  const byCoin = rows.find((r) => r.coin.toUpperCase() === upper);
  if (byCoin) return byCoin;

  // Exact pair match (e.g. HYPE/USDC)
  const byPair = rows.find((r) => r.pair.toUpperCase() === upper);
  if (byPair) return byPair;

  // Base symbol match (prefer USDC quote, then highest 24h volume)
  const byBase = rows
    .filter((r) => r.base.toUpperCase() === upper)
    .sort((a, b) => {
      const aUsdc = a.quote === 'USDC' ? 1 : 0;
      const bUsdc = b.quote === 'USDC' ? 1 : 0;
      return bUsdc - aUsdc || b.dayNtlVlm - a.dayNtlVlm;
    });
  return byBase[0] ?? null;
}

export async function fetchTokenReport(client: RestClient, query: string): Promise<SpotTokenReport> {
  const spotData = await client.getSpotAssetContexts();
  const [meta] = spotData;
  const token = matchSpotToken(meta, query);
  if (!token) {
    throw new Error(`Spot token not found: "${query}". Run "hl-spot markets --search <term>" to list matching tokens.`);
  }

  const allRows = buildSpotMarketRows(spotData);
  const pairs = allRows
    .filter((r) => r.baseTokenIndex === token.index)
    .sort((a, b) => b.dayNtlVlm - a.dayNtlVlm);

  const details = await client.getTokenDetails({ tokenId: token.tokenId });
  const markPx = toNum(details.markPx);
  const midPx = toNullableNum(details.midPx);
  const prevDayPx = toNum(details.prevDayPx);
  const effectivePx = midPx ?? markPx;
  const circulatingSupply = toNum(details.circulatingSupply);
  const totalSupply = toNum(details.totalSupply);
  const maxSupply = toNum(details.maxSupply);
  const futureEmissions = toNum(details.futureEmissions);
  const seededUsdc = toNum(details.seededUsdc);

  return {
    name: token.name,
    fullName: token.fullName ?? null,
    tokenId: token.tokenId,
    index: token.index,
    szDecimals: token.szDecimals,
    weiDecimals: token.weiDecimals,
    isCanonical: Boolean(token.isCanonical),
    evmAddress: token.evmContract?.address ?? null,
    markPx,
    midPx,
    prevDayPx,
    change24hPct: computeChange24hPct(markPx, prevDayPx),
    maxSupply,
    totalSupply,
    circulatingSupply,
    futureEmissions,
    marketCapUsd: circulatingSupply * effectivePx,
    fdvUsd: (maxSupply > 0 ? maxSupply : totalSupply) * effectivePx,
    deployer: details.deployer ?? null,
    deployTime: details.deployTime ?? null,
    deployGas: details.deployGas ?? null,
    seededUsdc,
    nonCirculatingAccountCount: Array.isArray(details.nonCirculatingUserBalances)
      ? details.nonCirculatingUserBalances.length
      : 0,
    pairs,
  };
}

export function buildAuctionWindow(
  kind: 'token-deploy' | 'pair-deploy',
  raw: {
    startTimeSeconds: number;
    durationSeconds: number;
    startGas: string;
    currentGas?: string | null;
    endGas?: string | null;
  },
  nowMs = Date.now(),
): AuctionWindow {
  const startMs = raw.startTimeSeconds * 1000;
  const endMs = (raw.startTimeSeconds + raw.durationSeconds) * 1000;
  let status: AuctionWindow['status'] = 'active';
  let remainingSeconds = Math.max(0, Math.floor((endMs - nowMs) / 1000));

  if (nowMs < startMs) {
    status = 'upcoming';
    remainingSeconds = Math.floor((startMs - nowMs) / 1000);
  } else if (nowMs >= endMs) {
    status = 'completed';
    remainingSeconds = 0;
  }

  return {
    kind,
    status,
    startTimeIso: new Date(startMs).toISOString(),
    endTimeIso: new Date(endMs).toISOString(),
    durationSeconds: raw.durationSeconds,
    remainingSeconds,
    startGas: raw.startGas,
    currentGas: raw.currentGas ?? null,
    endGas: raw.endGas ?? null,
  };
}

export async function fetchSpotAuctions(
  client: RestClient,
  testnet = false,
): Promise<SpotAuctionReport> {
  const [tokenState, pairAuction] = await Promise.all([
    client.getSpotDeployAuctionStatus({ user: ZERO_ADDRESS }),
    client.getSpotPairDeployAuctionStatus(),
  ]);

  const nowMs = Date.now();
  return {
    network: testnet ? 'testnet' : 'mainnet',
    checkedAtIso: new Date(nowMs).toISOString(),
    tokenDeployAuction: buildAuctionWindow('token-deploy', tokenState.gasAuction, nowMs),
    pairDeployAuction: buildAuctionWindow('pair-deploy', pairAuction, nowMs),
  };
}

export async function fetchSpotBook(
  client: RestClient,
  pairQuery: string,
  options: { depth?: number; trades?: number } = {},
): Promise<SpotBookReport> {
  const depth = options.depth ?? 10;
  const tradeLimit = options.trades ?? 8;

  const spotData = await client.getSpotAssetContexts();
  const rows = buildSpotMarketRows(spotData);
  const market = matchSpotPair(rows, pairQuery);
  if (!market) {
    throw new Error(`Spot pair not found: "${pairQuery}". Try e.g. HYPE/USDC, PURR/USDC, or @107.`);
  }

  const [book, rawTrades] = await Promise.all([
    client.getOrderBook({ coin: market.coin }),
    client.getRecentTrades({ coin: market.coin }),
  ]);

  const rawBids = book?.levels?.[0] ?? [];
  const rawAsks = book?.levels?.[1] ?? [];

  let cumBid = 0;
  const bids: SpotBookLevel[] = rawBids.slice(0, depth).map((lvl) => {
    const price = toNum(lvl.px);
    const size = toNum(lvl.sz);
    const notionalUsd = price * size;
    cumBid += notionalUsd;
    return { price, size, orders: lvl.n, notionalUsd, cumulativeUsd: cumBid };
  });

  let cumAsk = 0;
  const asks: SpotBookLevel[] = rawAsks.slice(0, depth).map((lvl) => {
    const price = toNum(lvl.px);
    const size = toNum(lvl.sz);
    const notionalUsd = price * size;
    cumAsk += notionalUsd;
    return { price, size, orders: lvl.n, notionalUsd, cumulativeUsd: cumAsk };
  });

  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midPx = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const spreadUsd = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
  const spreadBps = spreadUsd !== null && midPx && midPx > 0 ? (spreadUsd / midPx) * 10_000 : null;

  const recentTrades: SpotTradeRow[] = (rawTrades ?? []).slice(0, tradeLimit).map((t) => {
    const price = toNum(t.px);
    const size = toNum(t.sz);
    return {
      timeIso: new Date(t.time).toISOString(),
      side: t.side === 'B' ? 'BUY' : 'SELL',
      price,
      size,
      notionalUsd: price * size,
      hash: t.hash,
    };
  });

  return {
    pair: market.pair,
    coin: market.coin,
    bestBid,
    bestAsk,
    midPx,
    spreadUsd,
    spreadBps,
    bids,
    asks,
    recentTrades,
  };
}

export function valueSpotBalances(
  rawBalances: Array<{ coin: string; token: number; total: string; hold: string; entryNtl: string }>,
  marketRows: SpotMarketRow[],
): { totalValueUsd: number; balances: WalletSpotBalanceRow[] } {
  const priceByTokenIndex = new Map<number, number>();
  const priceBySymbol = new Map<string, number>();
  priceBySymbol.set('USDC', 1);
  priceBySymbol.set('USDT0', 1);
  priceBySymbol.set('USDH', 1);

  for (const r of marketRows) {
    if (r.quote === 'USDC' || r.quote === 'USDH' || r.quote === 'USDT0') {
      const px = r.midPx ?? r.markPx;
      if (px > 0) {
        if (!priceByTokenIndex.has(r.baseTokenIndex)) {
          priceByTokenIndex.set(r.baseTokenIndex, px);
        }
        if (!priceBySymbol.has(r.base)) {
          priceBySymbol.set(r.base, px);
        }
      }
    }
  }

  const items: WalletSpotBalanceRow[] = [];
  for (const b of rawBalances) {
    const total = toNum(b.total);
    if (total <= 0) continue;
    const hold = toNum(b.hold);
    const available = Math.max(0, total - hold);
    const priceUsd =
      priceBySymbol.get(b.coin) ??
      priceByTokenIndex.get(b.token) ??
      0;
    const valueUsd = total * priceUsd;

    items.push({
      token: b.coin,
      tokenIndex: b.token,
      total,
      hold,
      available,
      priceUsd,
      valueUsd,
      sharePct: 0,
      entryNtlUsd: toNum(b.entryNtl),
    });
  }

  const totalValueUsd = items.reduce((acc, item) => acc + item.valueUsd, 0);
  for (const item of items) {
    item.sharePct = totalValueUsd > 0 ? (item.valueUsd / totalValueUsd) * 100 : 0;
  }
  items.sort((a, b) => b.valueUsd - a.valueUsd || b.total - a.total);

  return { totalValueUsd, balances: items };
}

export async function fetchWalletSpotBalances(
  client: RestClient,
  address: string,
  testnet = false,
): Promise<WalletSpotBalancesReport> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
    throw new Error(`Invalid EVM address: "${address}". Expected a 42-character 0x hex address.`);
  }

  const [balRes, spotData] = await Promise.all([
    client.getSpotBalances({ user: address }),
    client.getSpotAssetContexts(),
  ]);

  const marketRows = buildSpotMarketRows(spotData);
  const { totalValueUsd, balances } = valueSpotBalances(balRes.balances ?? [], marketRows);

  return {
    address,
    network: testnet ? 'testnet' : 'mainnet',
    totalValueUsd,
    tokenCount: balances.length,
    balances,
  };
}

export function roundToDecimals(value: number, decimals: number): string {
  const factor = 10 ** Math.max(0, decimals);
  const rounded = Math.floor(value * factor) / factor;
  return rounded.toFixed(Math.max(0, decimals)).replace(/\.?0+$/, '') || '0';
}

export async function planSpotOrder(
  client: RestClient,
  input: SpotOrderInput,
  testnet = false,
): Promise<SpotOrderPlan> {
  const sizeNum = Number(input.size);
  if (!Number.isFinite(sizeNum) || sizeNum <= 0) {
    throw new Error(`Invalid order size: "${input.size}". Must be a positive number.`);
  }

  const orderType = input.type ?? (input.price ? 'limit' : 'market');
  if (orderType === 'limit' && (!input.price || !Number.isFinite(Number(input.price)) || Number(input.price) <= 0)) {
    throw new Error('Limit orders require a positive --price value.');
  }

  const spotData = await client.getSpotAssetContexts();
  const rows = buildSpotMarketRows(spotData);
  const market = matchSpotPair(rows, input.pair);
  if (!market) {
    throw new Error(`Spot pair not found: "${input.pair}".`);
  }

  const book = await client.getOrderBook({ coin: market.coin });
  const bestBid = toNullableNum(book?.levels?.[0]?.[0]?.px);
  const bestAsk = toNullableNum(book?.levels?.[1]?.[0]?.px);
  const referencePrice =
    input.price !== undefined
      ? Number(input.price)
      : input.side === 'buy'
        ? (bestAsk ?? market.midPx ?? market.markPx)
        : (bestBid ?? market.midPx ?? market.markPx);

  const normalizedSize = roundToDecimals(sizeNum, market.szDecimals);
  const estimatedNotionalUsd = Number(normalizedSize) * referencePrice;
  const feeRate = orderType === 'limit' && input.postOnly ? BASE_SPOT_MAKER_FEE : BASE_SPOT_TAKER_FEE;
  const estimatedFeeUsd = estimatedNotionalUsd * feeRate;

  const sdkMethod = orderType === 'limit' ? 'submitLimitOrder' : 'submitMarketOrder';
  const payload: Record<string, unknown> =
    orderType === 'limit'
      ? {
          symbol: market.coin,
          side: input.side,
          size: normalizedSize,
          price: String(input.price),
          timeInForce: input.timeInForce ?? 'GTC',
          ...(input.postOnly ? { postOnly: true } : {}),
        }
      : {
          symbol: market.coin,
          side: input.side,
          size: normalizedSize,
          ...(input.maxSlippage !== undefined ? { maxSlippage: input.maxSlippage } : { maxSlippage: 0.01 }),
        };

  return {
    mode: input.live ? 'live' : 'dry-run',
    network: testnet ? 'testnet' : 'mainnet',
    pair: market.pair,
    coin: market.coin,
    side: input.side,
    orderType,
    size: normalizedSize,
    limitPrice: orderType === 'limit' ? String(input.price) : null,
    referencePrice,
    estimatedNotionalUsd,
    estimatedFeeUsd,
    timeInForce: orderType === 'limit' ? (input.timeInForce ?? 'GTC') : undefined,
    postOnly: input.postOnly,
    maxSlippage: orderType === 'market' ? (input.maxSlippage ?? 0.01) : undefined,
    sdkMethod,
    payload,
  };
}

export async function executeSpotOrder(
  client: RestClient,
  input: SpotOrderInput,
  testnet = false,
): Promise<{ plan: SpotOrderPlan; response?: unknown }> {
  const plan = await planSpotOrder(client, input, testnet);
  if (!input.live) {
    return { plan };
  }

  if (plan.orderType === 'limit') {
    const response = await client.submitLimitOrder({
      symbol: plan.coin,
      side: plan.side,
      size: plan.size,
      price: plan.limitPrice!,
      timeInForce: plan.timeInForce ?? 'GTC',
      ...(plan.postOnly ? { postOnly: true } : {}),
    });
    return { plan, response };
  }

  const response = await client.submitMarketOrder({
    symbol: plan.coin,
    side: plan.side,
    size: plan.size,
    maxSlippage: plan.maxSlippage ?? 0.01,
  });
  return { plan, response };
}

export function planSpotTransfer(input: SpotTransferInput, testnet = false): SpotTransferPlan {
  const amtNum = Number(input.amount);
  if (!Number.isFinite(amtNum) || amtNum <= 0) {
    throw new Error(`Invalid transfer amount: "${input.amount}". Must be a positive number.`);
  }

  const token = (input.token ?? 'USDC').trim();

  if (input.direction === 'send') {
    if (!input.destination || !/^0x[a-fA-F0-9]{40}$/.test(input.destination)) {
      throw new Error('Spot send transfers require a valid 0x40-hex --to destination address.');
    }
    return {
      mode: input.live ? 'live' : 'dry-run',
      network: testnet ? 'testnet' : 'mainnet',
      direction: 'send',
      amount: String(input.amount),
      token,
      destination: input.destination,
      sdkMethod: 'sendSpotAsset',
      payload: {
        destination: input.destination,
        token,
        amount: String(input.amount),
      },
    };
  }

  const toPerp = input.direction === 'to-perp';
  return {
    mode: input.live ? 'live' : 'dry-run',
    network: testnet ? 'testnet' : 'mainnet',
    direction: input.direction,
    amount: String(input.amount),
    token: 'USDC',
    sdkMethod: 'transferUsdBetweenSpotAndPerp',
    payload: {
      amount: String(input.amount),
      toPerp,
    },
  };
}

export async function executeSpotTransfer(
  client: RestClient,
  input: SpotTransferInput,
  testnet = false,
): Promise<{ plan: SpotTransferPlan; response?: unknown }> {
  const plan = planSpotTransfer(input, testnet);
  if (!input.live) {
    return { plan };
  }

  if (plan.direction === 'send') {
    const response = await client.sendSpotAsset({
      destination: plan.destination!,
      token: plan.token,
      amount: plan.amount,
    });
    return { plan, response };
  }

  const response = await client.transferUsdBetweenSpotAndPerp({
    amount: plan.amount,
    toPerp: plan.direction === 'to-perp',
  });
  return { plan, response };
}

export interface WatchSpotOptions {
  pair: string;
  durationSeconds?: number;
  testnet?: boolean;
  onUpdate: (update: SpotWatchUpdate) => void;
}

export async function watchSpotPair(options: WatchSpotOptions): Promise<{ pair: string; coin: string; updates: number }> {
  const rest = createRestClient({ testnet: options.testnet });
  const spotData = await rest.getSpotAssetContexts();
  const rows = buildSpotMarketRows(spotData);
  const market = matchSpotPair(rows, options.pair);
  if (!market) {
    throw new Error(`Spot pair not found: "${options.pair}".`);
  }

  const durationMs = Math.max(2, options.durationSeconds ?? 15) * 1000;
  let updates = 0;

  const silentLogger = {
    trace: () => {},
    info: () => {},
    error: () => {},
  };
  const ws = new WebsocketClient(
    {
      testnet: Boolean(options.testnet),
      connectionTimeout: 10_000,
    },
    silentLogger,
  );

  ws.on('message', (msg: unknown) => {
    const event = msg as { channel?: string; data?: unknown };
    if (event.channel === 'l2Book') {
      const data = event.data as { levels?: Array<Array<{ px: string; sz: string }>> };
      const bestBid = toNullableNum(data?.levels?.[0]?.[0]?.px);
      const bestAsk = toNullableNum(data?.levels?.[1]?.[0]?.px);
      if (bestBid !== null && bestAsk !== null) {
        const midPx = (bestBid + bestAsk) / 2;
        const spreadBps = midPx > 0 ? ((bestAsk - bestBid) / midPx) * 10_000 : 0;
        updates += 1;
        options.onUpdate({
          kind: 'book',
          timeIso: new Date().toISOString(),
          pair: market.pair,
          coin: market.coin,
          bestBid,
          bestAsk,
          midPx,
          spreadBps,
        });
      }
    } else if (event.channel === 'trades' && Array.isArray(event.data)) {
      for (const raw of event.data as Array<{ px: string; sz: string; side: string; time: number }>) {
        const price = toNum(raw.px);
        const size = toNum(raw.sz);
        updates += 1;
        options.onUpdate({
          kind: 'trade',
          timeIso: new Date(raw.time || Date.now()).toISOString(),
          pair: market.pair,
          coin: market.coin,
          side: raw.side === 'B' ? 'BUY' : 'SELL',
          price,
          size,
          notionalUsd: price * size,
        });
      }
    }
  });

  await ws.subscribe([
    { type: 'l2Book', coin: market.coin },
    { type: 'trades', coin: market.coin },
  ]);

  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      ws.close();
      resolve();
    }, durationMs);
    timer.unref?.();
  });

  return { pair: market.pair, coin: market.coin, updates };
}
