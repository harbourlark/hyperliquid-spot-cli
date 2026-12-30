import type {
  FrontendOpenOrder,
  GetUserFillsByTimeRequest,
  RestClient,
  SpotMeta,
  SpotToken,
  UserFill,
} from '@siebly/hyperliquid-api';

const PAGE_SIZE = 2000;
const HOUR = 3_600_000;

export type WalletActivitySide = 'buy' | 'sell';

export interface WalletActivityFilters {
  /** Comma-separated pairs, wire coin names, or bare tokens matching every pair with that base. */
  pair?: string;
  side?: WalletActivitySide;
  minNotional?: number;
}

export interface WalletSpotFillsOptions extends WalletActivityFilters {
  from?: number;
  to?: number;
  maxPages?: number;
}

interface ActivityMarket {
  pair: string;
  coin: string;
  base: string;
  quote: string;
}

export interface WalletSpotFill extends ActivityMarket {
  time: number;
  timeIso: string;
  side: WalletActivitySide;
  price: number;
  size: number;
  notional: number;
  liquidity: 'maker' | 'taker';
  orderId: number;
  tradeId: number;
  hash: string;
}

export interface WalletSpotFillSummary extends ActivityMarket {
  fills: number;
  buyFills: number;
  sellFills: number;
  boughtSize: number;
  soldSize: number;
  netSize: number;
  boughtNotional: number;
  soldNotional: number;
  netQuoteCashFlow: number;
  averageBuyPrice: number | null;
  averageSellPrice: number | null;
  makerFills: number;
  takerFills: number;
}

export interface WalletSpotFillsReport {
  address: string;
  network: 'mainnet' | 'testnet';
  from: string;
  to: string;
  pages: number;
  scannedFills: number;
  complete: boolean;
  incompleteReason: 'page-limit' | 'pagination-stalled' | null;
  matched: number;
  summary: WalletSpotFillSummary[];
  fills: WalletSpotFill[];
}

export interface WalletSpotOrder extends ActivityMarket {
  orderId: number;
  parentOrderId: number | null;
  clientOrderId: string | null;
  time: number;
  timeIso: string;
  side: WalletActivitySide;
  orderType: string;
  price: number;
  remainingSize: number;
  originalSize: number;
  remainingNotional: number;
  timeInForce: string | null;
  isTrigger: boolean;
  triggerPrice: number | null;
  triggerCondition: string | null;
}

export interface WalletSpotOrderSummary extends ActivityMarket {
  orders: number;
  buyOrders: number;
  sellOrders: number;
  buySize: number;
  sellSize: number;
  buyNotional: number;
  sellNotional: number;
  bestBuyPrice: number | null;
  bestSellPrice: number | null;
}

export interface WalletSpotOrdersReport {
  address: string;
  network: 'mainnet' | 'testnet';
  matched: number;
  summary: WalletSpotOrderSummary[];
  orders: WalletSpotOrder[];
}

export type WalletFillsClient = Pick<RestClient, 'getSpotMetadata' | 'getUserFillsByTime'>;
export type WalletOrdersClient = Pick<RestClient, 'getSpotMetadata' | 'getFrontendOpenOrders'>;

function validateAddress(address: string): void {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
    throw new Error(`Invalid EVM address: "${address}". Expected a 42-character 0x hex address.`);
  }
}

function validateFilters(filters: WalletActivityFilters): void {
  if (filters.side !== undefined && filters.side !== 'buy' && filters.side !== 'sell') {
    throw new Error('Invalid --side. Expected buy or sell.');
  }
  if (filters.minNotional !== undefined && (!Number.isFinite(filters.minNotional) || filters.minNotional < 0)) {
    throw new Error('--min-notional must be a non-negative number.');
  }
}

function activityMarkets(meta: SpotMeta, filters: WalletActivityFilters): Map<string, ActivityMarket> {
  const tokens = new Map<number, SpotToken>(meta.tokens.map((t) => [t.index, t]));
  const all = new Map<string, ActivityMarket>();
  for (const p of meta.universe) {
    const baseToken = tokens.get(p.tokens[0]);
    const quoteToken = tokens.get(p.tokens[1]);
    if (!baseToken || !quoteToken) continue;
    all.set(p.name, {
      pair: `${baseToken.name}/${quoteToken.name}`,
      coin: p.name,
      base: baseToken.name,
      quote: quoteToken.name,
    });
  }
  if (filters.pair === undefined) return all;
  const selected = new Map<string, ActivityMarket>();
  for (const raw of filters.pair.split(',')) {
    const query = raw.trim().toUpperCase();
    const wire = [...all.values()].filter((m) => m.coin.toUpperCase() === query);
    const pairs = [...all.values()].filter((m) => m.pair.toUpperCase() === query);
    const base = [...all.values()].filter((m) => m.base.toUpperCase() === query);
    const found = query ? (wire.length ? wire : pairs.length ? pairs : base) : [];
    if (found.length === 0) {
      throw new Error(`Spot pair not found: "${raw.trim()}". Try e.g. HYPE/USDC, PURR/USDC, or @107.`);
    }
    for (const m of found) selected.set(m.coin, m);
  }
  return selected;
}

function numeric(value: string, field: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) {
    throw new Error(`Hyperliquid returned an invalid ${field}: "${value}".`);
  }
  return n;
}

/** Parse a UTC calendar date (YYYY-MM-DD), an ISO timestamp with a zone, or Unix milliseconds. */
export function parseActivityTime(value: string, name: string): number {
  const text = value.trim();
  if (/^\d{10,16}$/.test(text)) {
    const n = Number(text);
    if (Number.isSafeInteger(n) && n <= 8_640_000_000_000_000) return n;
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const n = Date.parse(text + 'T00:00:00.000Z');
    if (Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === text) return n;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) {
    const day = text.slice(0, 10);
    const dayTime = Date.parse(day + 'T00:00:00.000Z');
    const n = Date.parse(text);
    if (Number.isFinite(dayTime) && new Date(dayTime).toISOString().slice(0, 10) === day && Number.isFinite(n) && n >= 0) {
      return n;
    }
  }
  throw new Error(`Invalid --${name}: "${value}". Use YYYY-MM-DD (UTC), an ISO timestamp with Z or a UTC offset, or Unix milliseconds.`);
}

function fillKey(f: UserFill): string {
  return [f.coin, f.time, f.tid, f.oid, f.side].join(':');
}

function marketFields(m: ActivityMarket): ActivityMarket {
  return { pair: m.pair, coin: m.coin, base: m.base, quote: m.quote };
}

export async function fetchWalletSpotFills(
  client: WalletFillsClient,
  address: string,
  options: WalletSpotFillsOptions = {},
  testnet = false,
): Promise<WalletSpotFillsReport> {
  validateAddress(address);
  validateFilters(options);
  const now = Date.now();
  const to = options.to ?? now;
  const from = options.from ?? to - 24 * HOUR;
  const maxPages = options.maxPages ?? 5;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < 0 || from > to) {
    throw new Error('Invalid time range: --from must be at or before --to, and both must be Unix millisecond timestamps.');
  }
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10) {
    throw new Error('--max-pages must be an integer between 1 and 10.');
  }

  const markets = activityMarkets(await client.getSpotMetadata(), options);
  const seen = new Set<string>();
  const fills: WalletSpotFill[] = [];
  let cursor = from;
  let pages = 0;
  let scannedFills = 0;
  let incompleteReason: WalletSpotFillsReport['incompleteReason'] = null;

  while (true) {
    const request: GetUserFillsByTimeRequest = { user: address, startTime: cursor, endTime: to, aggregateByTime: false };
    const page = await client.getUserFillsByTime(request);
    pages += 1;
    let added = 0;
    let lastTime = cursor;

    for (const f of page) {
      if (f.time < from || f.time > to) continue;
      lastTime = Math.max(lastTime, f.time);
      const key = fillKey(f);
      if (seen.has(key)) continue;
      seen.add(key);
      added += 1;
      scannedFills += 1;

      const market = markets.get(f.coin);
      if (!market) continue;
      const side: WalletActivitySide = f.side === 'B' ? 'buy' : 'sell';
      if (options.side && options.side !== side) continue;
      const price = numeric(f.px, 'fill price');
      const size = numeric(f.sz, 'fill size');
      const notional = price * size;
      if (options.minNotional !== undefined && notional < options.minNotional) continue;
      fills.push({
        ...marketFields(market),
        time: f.time,
        timeIso: new Date(f.time).toISOString(),
        side,
        price,
        size,
        notional,
        liquidity: f.crossed ? 'taker' : 'maker',
        orderId: f.oid,
        tradeId: f.tid,
        hash: f.hash,
      });
    }

    if (page.length < PAGE_SIZE || lastTime >= to) break;
    if (added === 0) {
      incompleteReason = 'pagination-stalled';
      break;
    }
    if (pages >= maxPages) {
      incompleteReason = 'page-limit';
      break;
    }
    // Restart at the last timestamp: several fills can share the same millisecond.
    cursor = lastTime;
  }

  fills.sort((a, b) => b.time - a.time || b.tradeId - a.tradeId || b.orderId - a.orderId);
  const summaries = new Map<string, WalletSpotFillSummary>();
  for (const f of fills) {
    let s = summaries.get(f.coin);
    if (!s) {
      s = {
        ...marketFields(f),
        fills: 0,
        buyFills: 0,
        sellFills: 0,
        boughtSize: 0,
        soldSize: 0,
        netSize: 0,
        boughtNotional: 0,
        soldNotional: 0,
        netQuoteCashFlow: 0,
        averageBuyPrice: null,
        averageSellPrice: null,
        makerFills: 0,
        takerFills: 0,
      };
      summaries.set(f.coin, s);
    }
    s.fills += 1;
    if (f.side === 'buy') {
      s.buyFills += 1;
      s.boughtSize += f.size;
      s.boughtNotional += f.notional;
    } else {
      s.sellFills += 1;
      s.soldSize += f.size;
      s.soldNotional += f.notional;
    }
    if (f.liquidity === 'maker') s.makerFills += 1;
    else s.takerFills += 1;
  }
  for (const s of summaries.values()) {
    s.netSize = s.boughtSize - s.soldSize;
    s.netQuoteCashFlow = s.soldNotional - s.boughtNotional;
    s.averageBuyPrice = s.boughtSize > 0 ? s.boughtNotional / s.boughtSize : null;
    s.averageSellPrice = s.soldSize > 0 ? s.soldNotional / s.soldSize : null;
  }
  const summary = [...summaries.values()].sort((a, b) => b.fills - a.fills || a.pair.localeCompare(b.pair));

  return {
    address,
    network: testnet ? 'testnet' : 'mainnet',
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    pages,
    scannedFills,
    complete: incompleteReason === null,
    incompleteReason,
    matched: fills.length,
    summary,
    fills,
  };
}

export async function fetchWalletSpotOrders(
  client: WalletOrdersClient,
  address: string,
  filters: WalletActivityFilters = {},
  testnet = false,
): Promise<WalletSpotOrdersReport> {
  validateAddress(address);
  validateFilters(filters);
  const [meta, open] = await Promise.all([
    client.getSpotMetadata(),
    client.getFrontendOpenOrders({ user: address }),
  ]);
  const markets = activityMarkets(meta, filters);
  const orders: WalletSpotOrder[] = [];
  const seen = new Set<number>();

  function collect(list: FrontendOpenOrder[], parentOrderId: number | null): void {
    for (const o of list) {
      if (seen.has(o.oid)) continue;
      seen.add(o.oid);
      const market = markets.get(o.coin);
      const side: WalletActivitySide = o.side === 'B' ? 'buy' : 'sell';
      if (market && (!filters.side || filters.side === side)) {
        const price = numeric(o.limitPx, 'order price');
        const remainingSize = numeric(o.sz, 'order size');
        const remainingNotional = price * remainingSize;
        if (filters.minNotional === undefined || remainingNotional >= filters.minNotional) {
          orders.push({
            ...marketFields(market),
            orderId: o.oid,
            parentOrderId,
            clientOrderId: o.cloid ?? null,
            time: o.timestamp,
            timeIso: new Date(o.timestamp).toISOString(),
            side,
            orderType: o.orderType,
            price,
            remainingSize,
            originalSize: numeric(o.origSz, 'original order size'),
            remainingNotional,
            timeInForce: o.tif ?? null,
            isTrigger: o.isTrigger,
            triggerPrice: o.isTrigger ? numeric(o.triggerPx, 'trigger price') : null,
            triggerCondition: o.isTrigger ? o.triggerCondition : null,
          });
        }
      }
      if (o.children?.length) collect(o.children, o.oid);
    }
  }
  collect(open, null);
  orders.sort((a, b) => b.time - a.time || b.orderId - a.orderId);

  const summaries = new Map<string, WalletSpotOrderSummary>();
  for (const o of orders) {
    let s = summaries.get(o.coin);
    if (!s) {
      s = {
        ...marketFields(o),
        orders: 0,
        buyOrders: 0,
        sellOrders: 0,
        buySize: 0,
        sellSize: 0,
        buyNotional: 0,
        sellNotional: 0,
        bestBuyPrice: null,
        bestSellPrice: null,
      };
      summaries.set(o.coin, s);
    }
    s.orders += 1;
    if (o.side === 'buy') {
      s.buyOrders += 1;
      s.buySize += o.remainingSize;
      s.buyNotional += o.remainingNotional;
      if (!o.isTrigger) s.bestBuyPrice = s.bestBuyPrice === null ? o.price : Math.max(s.bestBuyPrice, o.price);
    } else {
      s.sellOrders += 1;
      s.sellSize += o.remainingSize;
      s.sellNotional += o.remainingNotional;
      if (!o.isTrigger) s.bestSellPrice = s.bestSellPrice === null ? o.price : Math.min(s.bestSellPrice, o.price);
    }
  }
  return {
    address,
    network: testnet ? 'testnet' : 'mainnet',
    matched: orders.length,
    summary: [...summaries.values()].sort((a, b) => b.orders - a.orders || a.pair.localeCompare(b.pair)),
    orders,
  };
}
