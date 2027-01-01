import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Candle, GetCandlesRequest, RestClient } from '@siebly/hyperliquid-api';
import { buildSpotMarketRows, matchSpotPair } from './spot.js';

export type SpotCandleInterval = GetCandlesRequest['interval'];
export type SpotCandleClient = Pick<RestClient, 'getSpotAssetContexts' | 'getCandles'>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const INTERVALS: Record<Exclude<SpotCandleInterval, '1M'>, number> = {
  '1m': MINUTE, '3m': 3 * MINUTE, '5m': 5 * MINUTE, '15m': 15 * MINUTE, '30m': 30 * MINUTE,
  '1h': HOUR, '2h': 2 * HOUR, '4h': 4 * HOUR, '8h': 8 * HOUR, '12h': 12 * HOUR,
  '1d': DAY, '3d': 3 * DAY, '1w': 7 * DAY,
};

export const SPOT_CANDLE_INTERVALS: readonly SpotCandleInterval[] = [
  '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '3d', '1w', '1M',
];

export interface SpotCandle {
  openTime: number;
  openTimeIso: string;
  closeTime: number;
  closeTimeIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
  closed: boolean;
  /** Present on resampled candles: number of source candles combined. */
  sourceCandles?: number;
  /** Present on resampled candles that do not cover the whole bucket. */
  partial?: boolean;
  sma?: number | null;
  rsi?: number | null;
}

export interface SpotCandleGap {
  from: string;
  to: string;
  missingIntervals: number;
}

export interface SpotCandleSummary {
  open: number;
  high: number;
  low: number;
  close: number;
  changePct: number | null;
  volume: number;
  trades: number;
  /** Volume-weighted typical price, an approximation of the average traded price. */
  weightedTypicalPrice: number | null;
  maxCloseDrawdownPct: number | null;
}

export interface SpotCandleOptions {
  interval?: SpotCandleInterval;
  from?: number;
  to?: number;
  /** Number of recent intervals to retrieve when from is omitted (default: 24). */
  count?: number;
  closedOnly?: boolean;
  /** Resample into a larger fixed duration, for example 6h or 2d. */
  aggregate?: string;
  /** Add a simple moving average and RSI over this number of output candles. */
  indicators?: number;
  archive?: string;
  offline?: boolean;
}

export interface SpotCandlesReport {
  network: 'mainnet' | 'testnet';
  pair: string;
  coin: string;
  base: string;
  quote: string;
  interval: SpotCandleInterval;
  aggregate: string | null;
  from: string;
  to: string;
  requests: number;
  archive: string | null;
  archivedCandles: number | null;
  complete: boolean;
  sourceCount: number;
  summary: SpotCandleSummary | null;
  gaps: SpotCandleGap[];
  candles: SpotCandle[];
}

interface SpotCandleArchive {
  version: 1;
  network: 'mainnet' | 'testnet';
  pair: string;
  coin: string;
  base: string;
  quote: string;
  interval: SpotCandleInterval;
  fetchedFrom: number;
  fetchedTo: number;
  updatedAt: string;
  candles: Candle[];
}

export function parseSpotCandleInterval(value: string): SpotCandleInterval {
  const found = SPOT_CANDLE_INTERVALS.find((i) => i === value);
  if (!found) throw new Error(`Invalid --interval: "${value}". Use one of: ${SPOT_CANDLE_INTERVALS.join(', ')}.`);
  return found;
}

function duration(interval: SpotCandleInterval): number {
  return interval === '1M' ? 31 * DAY : INTERVALS[interval];
}

function parseAggregate(value: string, interval: SpotCandleInterval): number {
  const match = /^([1-9]\d*)(m|h|d|w)$/.exec(value);
  if (!match) throw new Error(`Invalid --aggregate: "${value}". Use a duration such as 6h, 2d or 1w.`);
  const unit = match[2] === 'm' ? MINUTE : match[2] === 'h' ? HOUR : match[2] === 'd' ? DAY : 7 * DAY;
  const ms = Number(match[1]) * unit;
  if (!Number.isSafeInteger(ms) || ms > 366 * DAY) throw new Error('--aggregate must not exceed 366 days.');
  if (interval === '1M' || ms <= duration(interval) || ms % duration(interval) !== 0) {
    throw new Error(`--aggregate ${value} must be a larger whole multiple of --interval ${interval}; monthly candles cannot be resampled.`);
  }
  return ms;
}

function numeric(value: unknown, name: string): number {
  if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'string' && value.trim() === '')) {
    throw new Error(`Invalid candle ${name}.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Invalid candle ${name}.`);
  return n;
}

function validateCandle(c: Candle, coin: string, interval: SpotCandleInterval): Candle {
  if (!c || typeof c !== 'object') throw new Error('Invalid candle data.');
  if (c.s !== coin || c.i !== interval) {
    throw new Error(`Unexpected candle for "${String(c.s)}" at ${String(c.i)}; expected ${coin} at ${interval}.`);
  }
  if (!Number.isSafeInteger(c.t) || !Number.isSafeInteger(c.T) || c.t < 0 || c.T < c.t || c.T > 8_640_000_000_000_000) {
    throw new Error('Invalid candle timestamps.');
  }
  const o = numeric(c.o, 'open'), h = numeric(c.h, 'high'), l = numeric(c.l, 'low'), cl = numeric(c.c, 'close');
  const v = numeric(c.v, 'volume');
  if (l < 0 || h < l || o < l || o > h || cl < l || cl > h || v < 0 || !Number.isSafeInteger(c.n) || c.n < 0) {
    throw new Error(`Invalid OHLCV values in candle at ${new Date(c.t).toISOString()}.`);
  }
  return c;
}

function sorted(candles: Iterable<Candle>): Candle[] {
  return [...candles].sort((a, b) => a.t - b.t);
}

function marketMatches(m: Pick<SpotCandleArchive, 'pair' | 'coin' | 'base'>, query: string): boolean {
  const q = query.trim().toUpperCase();
  return [m.pair, m.coin, m.base].some((v) => v.toUpperCase() === q);
}

function loadArchive(path: string): SpotCandleArchive | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const a = JSON.parse(text) as SpotCandleArchive;
    if (!a || a.version !== 1 || (a.network !== 'mainnet' && a.network !== 'testnet') ||
        typeof a.pair !== 'string' || typeof a.coin !== 'string' || typeof a.base !== 'string' ||
        typeof a.quote !== 'string' || !Number.isSafeInteger(a.fetchedFrom) ||
        !Number.isSafeInteger(a.fetchedTo) || a.fetchedFrom < 0 || a.fetchedTo < a.fetchedFrom ||
        !Array.isArray(a.candles)) {
      throw new Error('unsupported archive structure');
    }
    parseSpotCandleInterval(a.interval);
    for (const c of a.candles) validateCandle(c, a.coin, a.interval);
    return a;
  } catch (error) {
    throw new Error(`Cannot read candle archive ${path}: ${error instanceof Error ? error.message : String(error)}. The file was not changed.`);
  }
}

function saveArchive(path: string, archive: SpotCandleArchive): void {
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true });
  const temp = `${absolute}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(archive) + '\n', { flag: 'wx' });
    renameSync(temp, absolute);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function download(
  client: SpotCandleClient,
  coin: string,
  interval: SpotCandleInterval,
  from: number,
  to: number,
): Promise<{ candles: Candle[]; requests: number; complete: boolean }> {
  const collected = new Map<number, Candle>();
  let endTime = to;
  let requests = 0;
  let complete = true;
  for (;;) {
    const params: GetCandlesRequest = { coin, interval, startTime: from, endTime };
    const page = await client.getCandles(params);
    requests += 1;
    if (!Array.isArray(page)) throw new Error('Unexpected candle response from Hyperliquid.');
    for (const c of page) {
      validateCandle(c, coin, interval);
      if (!collected.has(c.t)) collected.set(c.t, c);
    }
    if (page.length < 5000) break;
    const earliest = Math.min(...page.map((c) => c.t));
    if (earliest <= from) break;
    if (earliest - 1 >= endTime || requests >= 4) {
      complete = false;
      break;
    }
    endTime = earliest - 1;
  }
  return { candles: sorted(collected.values()), requests, complete };
}

function normalise(c: Candle, now: number): SpotCandle {
  return {
    openTime: c.t,
    openTimeIso: new Date(c.t).toISOString(),
    closeTime: c.T,
    closeTimeIso: new Date(c.T).toISOString(),
    open: Number(c.o),
    high: Number(c.h),
    low: Number(c.l),
    close: Number(c.c),
    volume: Number(c.v),
    trades: c.n,
    closed: c.T < now,
  };
}

export function findSpotCandleGaps(candles: readonly Candle[], interval: SpotCandleInterval): SpotCandleGap[] {
  const gaps: SpotCandleGap[] = [];
  if (interval === '1M') return gaps;
  const step = duration(interval);
  for (let i = 1; i < candles.length; i += 1) {
    const previous = candles[i - 1];
    const current = candles[i];
    const missing = Math.round((current.t - previous.t) / step) - 1;
    if (missing > 0) {
      gaps.push({
        from: new Date(previous.t + step).toISOString(),
        to: new Date(current.t - 1).toISOString(),
        missingIntervals: missing,
      });
    }
  }
  return gaps;
}

export function resampleSpotCandles(
  candles: readonly SpotCandle[],
  interval: SpotCandleInterval,
  aggregate: string,
  from: number,
  to: number,
  now = Date.now(),
): SpotCandle[] {
  const size = parseAggregate(aggregate, interval);
  const step = duration(interval);
  // Weekly and multi-week buckets start on Monday; 5 January 1970 was a Monday.
  const offset = aggregate.endsWith('w') ? 4 * DAY : 0;
  const buckets = new Map<number, SpotCandle[]>();
  for (const c of candles) {
    const start = Math.floor((c.openTime - offset) / size) * size + offset;
    const bucket = buckets.get(start);
    if (bucket) bucket.push(c);
    else buckets.set(start, [c]);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([start, group]) => {
    group.sort((a, b) => a.openTime - b.openTime);
    const end = start + size - 1;
    const closed = end < now && group.every((c) => c.closed);
    return {
      openTime: start,
      openTimeIso: new Date(start).toISOString(),
      closeTime: end,
      closeTimeIso: new Date(end).toISOString(),
      open: group[0].open,
      high: Math.max(...group.map((c) => c.high)),
      low: Math.min(...group.map((c) => c.low)),
      close: group[group.length - 1].close,
      volume: group.reduce((sum, c) => sum + c.volume, 0),
      trades: group.reduce((sum, c) => sum + c.trades, 0),
      closed,
      sourceCandles: group.length,
      partial: !closed || start < from || end > to || group.length < size / step,
    };
  });
}

function addIndicators(candles: SpotCandle[], period: number): void {
  let gain = 0;
  let loss = 0;
  let window = 0;
  for (let i = 0; i < candles.length; i += 1) {
    window += candles[i].close;
    if (i >= period) window -= candles[i - period].close;
    candles[i].sma = i >= period - 1 ? window / period : null;
    candles[i].rsi = null;
    if (i === 0) continue;
    const change = candles[i].close - candles[i - 1].close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i >= period) {
      candles[i].rsi = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
    }
  }
}

function summarise(candles: readonly SpotCandle[]): SpotCandleSummary | null {
  if (!candles.length) return null;
  let volume = 0, weighted = 0, trades = 0;
  let high = -Infinity, low = Infinity;
  let peak = candles[0].open;
  let drawdown = 0;
  for (const c of candles) {
    high = Math.max(high, c.high);
    low = Math.min(low, c.low);
    volume += c.volume;
    weighted += ((c.high + c.low + c.close) / 3) * c.volume;
    trades += c.trades;
    peak = Math.max(peak, c.close);
    if (peak > 0) drawdown = Math.max(drawdown, ((peak - c.close) / peak) * 100);
  }
  const open = candles[0].open;
  const close = candles[candles.length - 1].close;
  return {
    open, high, low, close,
    changePct: open !== 0 ? ((close - open) / open) * 100 : null,
    volume, trades,
    weightedTypicalPrice: volume > 0 ? weighted / volume : null,
    maxCloseDrawdownPct: drawdown,
  };
}

/** Read public historical OHLCV data for a Hyperliquid spot pair. */
export async function fetchSpotCandles(
  client: SpotCandleClient,
  pairQuery: string,
  options: SpotCandleOptions = {},
  testnet = false,
): Promise<SpotCandlesReport> {
  const now = Date.now();
  const network = testnet ? 'testnet' : 'mainnet';
  const interval = parseSpotCandleInterval(options.interval ?? '1h');
  if (!pairQuery || !pairQuery.trim()) throw new Error('Missing spot pair. Example: hl-spot candles HYPE/USDC');
  const count = options.count ?? 24;
  if (!Number.isInteger(count) || count < 1 || count > 20000) throw new Error('--count must be an integer between 1 and 20000.');
  if (options.from !== undefined && options.count !== undefined) throw new Error('Use either --from or --count, not both.');
  if (options.indicators !== undefined && (!Number.isInteger(options.indicators) || options.indicators < 2 || options.indicators > 1000)) {
    throw new Error('--indicators must be an integer between 2 and 1000.');
  }
  if (options.aggregate !== undefined) parseAggregate(options.aggregate, interval);
  if (options.offline && !options.archive) throw new Error('--offline requires --archive <file>.');

  const archivePath = options.archive ? resolve(options.archive) : undefined;
  const existing = archivePath ? loadArchive(archivePath) : null;
  if (options.offline && !existing) throw new Error(`Candle archive not found: ${archivePath}.`);
  if (existing) {
    if (existing.network !== network || existing.interval !== interval || !marketMatches(existing, pairQuery)) {
      throw new Error(`Candle archive belongs to ${existing.pair} (${existing.coin}), ${existing.interval}, ${existing.network}. Use a separate archive file.`);
    }
  }

  const to = options.to ?? (options.offline && existing ? existing.fetchedTo : now);
  const from = options.from ?? Math.max(0, to - count * duration(interval) + 1);
  for (const [name, value] of [['from', from], ['to', to]] as const) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) {
      throw new Error(`Invalid --${name}: expected a Unix millisecond timestamp.`);
    }
  }
  if (from > to) throw new Error('Invalid time range: --from must be at or before --to.');
  if (from > now) throw new Error('--from cannot be in the future.');

  let market: Pick<SpotCandleArchive, 'pair' | 'coin' | 'base' | 'quote'>;
  if (existing) {
    market = { pair: existing.pair, coin: existing.coin, base: existing.base, quote: existing.quote };
  } else {
    const rows = buildSpotMarketRows(await client.getSpotAssetContexts());
    const found = matchSpotPair(rows, pairQuery);
    if (!found) throw new Error(`Spot pair not found: "${pairQuery}". Try e.g. HYPE/USDC, PURR/USDC, or @107.`);
    market = { pair: found.pair, coin: found.coin, base: found.base, quote: found.quote };
  }

  const merged = new Map<number, Candle>();
  if (existing) for (const c of existing.candles) merged.set(c.t, c);
  let requests = 0;
  let complete = true;
  const ranges: Array<[number, number]> = [];
  const requestTo = Math.min(to, now);

  if (!options.offline && from <= now) {
    if (!existing) {
      ranges.push([from, requestTo]);
    } else {
      // Fetch only the uncovered beginning, and refresh from the first candle that
      // was still open during the previous download.
      if (from < existing.fetchedFrom) {
        ranges.push([Math.max(0, from - duration(interval)), existing.fetchedFrom - 1]);
      }
      let refresh = existing.fetchedTo + 1;
      for (const c of existing.candles) {
        if (c.T >= existing.fetchedTo && c.t < refresh) refresh = c.t;
      }
      // Extending backwards or reading an older covered range should not require new data.
      if (requestTo >= refresh || (requestTo > existing.fetchedTo)) {
        ranges.push([Math.min(refresh, requestTo), Math.max(requestTo, existing.fetchedTo)]);
      } else if (existing.candles.some((c) => c.t <= requestTo && c.T >= from && c.T >= existing.fetchedTo)) {
        const open = existing.candles.find((c) => c.t <= requestTo && c.T >= from && c.T >= existing.fetchedTo);
        if (open) ranges.push([open.t, Math.max(requestTo, existing.fetchedTo)]);
      }
    }
  }

  // Combine overlapping or adjacent ranges, which can occur for disjoint requests.
  ranges.sort((a, b) => a[0] - b[0]);
  const combined: Array<[number, number]> = [];
  for (const range of ranges) {
    if (range[0] > range[1]) continue;
    const last = combined[combined.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else combined.push([...range]);
  }
  for (const [start, end] of combined) {
    const result = await download(client, market.coin, interval, start, end);
    requests += result.requests;
    complete = complete && result.complete;
    for (const c of result.candles) merged.set(c.t, c);
  }

  if (archivePath && !options.offline) {
    if (!complete) throw new Error('Candle download did not complete; the existing archive was not changed. Narrow the time range and retry.');
    const fetchedFrom = existing && combined.some(([start]) => start < existing.fetchedFrom)
      ? Math.min(existing.fetchedFrom, ...combined.map(([start]) => start))
      : existing?.fetchedFrom ?? from;
    // Preserve the time of the latest download so candles open at that time are refreshed later.
    const coverageEnd = combined.length ? Math.max(...combined.map(([, end]) => end)) : requestTo;
    let fetchedTo = existing?.fetchedTo ?? coverageEnd;
    if (combined.length && coverageEnd >= fetchedTo) {
      fetchedTo = coverageEnd;
    } else if (combined.length && existing) {
      // An earlier open candle was refreshed; retain the previous boundary information.
      fetchedTo = existing.fetchedTo;
    }
    saveArchive(archivePath, {
      version: 1,
      network,
      ...market,
      interval,
      fetchedFrom,
      fetchedTo,
      updatedAt: new Date(now).toISOString(),
      candles: sorted(merged.values()),
    });
  }

  const selected = sorted(merged.values()).filter((c) =>
    c.t <= requestTo && c.T >= from && (!options.closedOnly || c.T < now));
  const gaps = findSpotCandleGaps(selected, interval);
  let candles = selected.map((c) => normalise(c, now));
  if (options.aggregate !== undefined) {
    candles = resampleSpotCandles(candles, interval, options.aggregate, from, requestTo, now);
    if (options.closedOnly) candles = candles.filter((c) => c.closed);
  }
  if (options.indicators !== undefined) addIndicators(candles, options.indicators);

  if (options.offline && existing && (from < existing.fetchedFrom || requestTo > existing.fetchedTo)) complete = false;

  return {
    network,
    ...market,
    interval,
    aggregate: options.aggregate ?? null,
    from: new Date(from).toISOString(),
    to: new Date(requestTo).toISOString(),
    requests,
    archive: archivePath ?? null,
    archivedCandles: archivePath ? merged.size : null,
    complete,
    sourceCount: selected.length,
    summary: summarise(candles),
    gaps,
    candles,
  };
}
