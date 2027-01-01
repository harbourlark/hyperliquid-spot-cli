import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { createRestClient } from './spot.js';
import { fetchSpotCandles, parseSpotCandleInterval, type SpotCandleOptions } from './candles.js';
import { parseActivityTime } from './wallet-activity.js';
import { parseExportFormat, resolveExportFormat, serialiseExport, writeExportFile } from './export.js';
import { formatNumber, formatPercent, formatPrice, formatTable } from './format.js';

function canonical(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return existsSync(parent) ? resolve(realpathSync(parent), basename(absolute)) : absolute;
}

export async function runCandlesCommand(positional: string[], flags: Map<string, string | boolean>): Promise<void> {
  const pair = positional[1];
  if (!pair) throw new Error('Missing spot pair. Example: hl-spot candles HYPE/USDC --interval 4h');
  if (positional.length > 2) throw new Error(`Unexpected argument: "${positional[2]}".`);
  const bools = new Set(['testnet', 'json', 'closed-only', 'offline']);
  const values = new Set(['interval', 'from', 'to', 'count', 'aggregate', 'indicators', 'archive', 'limit', 'view', 'out', 'format']);
  for (const [key, value] of flags) {
    if (bools.has(key)) {
      if (value !== true) throw new Error(`--${key} does not take a value.`);
    } else if (values.has(key)) {
      if (typeof value !== 'string' || !value.trim()) throw new Error(`--${key} requires a value.`);
    } else {
      throw new Error(`Unknown option for candles: --${key}`);
    }
  }
  const get = (key: string): string | undefined => {
    const value = flags.get(key);
    return typeof value === 'string' ? value.trim() : undefined;
  };
  const integer = (key: string): number | undefined => {
    const value = get(key);
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) throw new Error(`--${key} must be a positive integer.`);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--${key} must be a positive integer.`);
    return n;
  };

  const options: SpotCandleOptions = {
    interval: parseSpotCandleInterval(get('interval') ?? '1h'),
    closedOnly: flags.has('closed-only'),
    offline: flags.has('offline'),
  };
  const from = get('from'), to = get('to');
  if (from !== undefined) options.from = parseActivityTime(from, 'from');
  if (to !== undefined) options.to = parseActivityTime(to, 'to');
  if (flags.has('count')) options.count = integer('count');
  if (flags.has('indicators')) options.indicators = integer('indicators');
  if (get('aggregate') !== undefined) options.aggregate = get('aggregate');
  if (get('archive') !== undefined) options.archive = get('archive');

  const limit = integer('limit') ?? 24;
  const view = get('view') ?? 'details';
  if (view !== 'details' && view !== 'summary' && view !== 'gaps') {
    throw new Error('Invalid --view. Expected details, summary or gaps.');
  }
  const out = get('out');
  if (flags.has('format') && !out) throw new Error('--format requires --out <file>.');
  const format = out ? resolveExportFormat(out, parseExportFormat(get('format'))) : undefined;
  if (out && options.archive && canonical(out) === canonical(options.archive)) {
    throw new Error('--out and --archive must refer to different files.');
  }

  const testnet = flags.get('testnet') === true;
  const report = await fetchSpotCandles(createRestClient({ testnet }), pair, options, testnet);
  // Also catch output paths whose parent directories the archive creation just made.
  if (out && options.archive && canonical(out) === canonical(options.archive)) {
    throw new Error('--out and --archive must refer to different files.');
  }

  const metadata = { network: report.network, pair: report.pair, coin: report.coin, base: report.base, quote: report.quote };
  const summaryRows = report.summary ? [{ ...metadata, from: report.from, to: report.to, interval: report.aggregate ?? report.interval, candles: report.candles.length, ...report.summary }] : [];
  const detailRows = report.candles.map((c) => ({ pair: report.pair, coin: report.coin, interval: report.aggregate ?? report.interval, ...c }));
  const gapRows = report.gaps.map((g) => ({ pair: report.pair, coin: report.coin, interval: report.interval, ...g }));
  const rows = view === 'summary' ? summaryRows : view === 'gaps' ? gapRows : detailRows;
  const document = view === 'summary'
    ? { ...report, candles: undefined, candleCount: report.candles.length }
    : view === 'gaps'
      ? { ...metadata, interval: report.interval, from: report.from, to: report.to, complete: report.complete, gaps: report.gaps }
      : report;

  if (out && format) {
    const saved = writeExportFile(out, serialiseExport(rows, format, undefined, document));
    console.error(`Exported ${rows.length} row(s) to ${saved}`);
  }
  if (flags.has('json')) {
    console.log(JSON.stringify(view === 'details'
      ? { ...report, candles: report.candles.slice(-limit), displayed: Math.min(limit, report.candles.length) }
      : document, null, 2));
  } else {
    console.log(`Hyperliquid Spot Candles: ${report.pair} (${report.coin}) [${report.network}] | ${report.interval}${report.aggregate ? ' resampled to ' + report.aggregate : ''}`);
    console.log(`${report.from} to ${report.to} | ${report.candles.length} candle(s) | ${report.requests} candle request(s)`);
    if (report.archivedCandles !== null) console.log(`Archive: ${report.archivedCandles} candle(s) in ${report.archive}`);
    console.log();
    if (report.candles.length === 0) {
      console.log('No spot candles found for this time range.');
    } else if (view === 'details') {
      const shown = report.candles.slice(-limit);
      const headers = ['Open time (UTC)', 'Open', 'High', 'Low', 'Close', `Volume (${report.base})`, 'Trades', 'State'];
      if (options.indicators !== undefined) headers.splice(5, 0, `SMA ${options.indicators}`, `RSI ${options.indicators}`);
      console.log(formatTable(headers, shown.map((c) => {
        const row = [c.openTimeIso, formatPrice(c.open), formatPrice(c.high), formatPrice(c.low), formatPrice(c.close),
          formatNumber(c.volume, 4), String(c.trades), !c.closed ? 'open' : c.partial ? 'partial' : 'closed'];
        if (options.indicators !== undefined) row.splice(5, 0, c.sma == null ? '-' : formatPrice(c.sma), c.rsi == null ? '-' : c.rsi.toFixed(2));
        return row;
      })));
      if (shown.length < report.candles.length) console.log(`\nShowing the latest ${shown.length}; exports include all ${report.candles.length} candles.`);
    }
    if (report.summary && view === 'summary') {
      const s = report.summary;
      console.log(formatTable(['Open', 'High', 'Low', 'Close', 'Change', `Volume (${report.base})`, 'Trades', 'Weighted typical price', 'Max close drawdown'], [[
        formatPrice(s.open), formatPrice(s.high), formatPrice(s.low), formatPrice(s.close), formatPercent(s.changePct),
        formatNumber(s.volume, 4), String(s.trades), formatPrice(s.weightedTypicalPrice), formatNumber(s.maxCloseDrawdownPct) + '%',
      ]]));
    }
    if (view === 'gaps') {
      if (report.gaps.length) {
        console.log(formatTable(['Gap start (UTC)', 'Gap end (UTC)', 'Missing intervals'],
          report.gaps.map((g) => [g.from, g.to, String(g.missingIntervals)])));
      } else {
        console.log(report.interval === '1M' ? 'Gap detection is not available for monthly candles.' : 'No gaps between the returned source candles.');
      }
    } else if (report.gaps.length) {
      console.log(`\n${report.gaps.length} gap(s) between source candles; use --view gaps to inspect them.`);
    }
  }
  if (!report.complete) {
    console.error(options.offline
      ? 'Warning: the requested time range extends beyond the archive coverage.'
      : 'Warning: candle pagination stopped before covering the requested range. Narrow the time range.');
  }
}
