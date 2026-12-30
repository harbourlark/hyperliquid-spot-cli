import { createRestClient } from './spot.js';
import { parseExportFormat, resolveExportFormat, serialiseExport, writeExportFile } from './export.js';
import { formatNumber, formatPrice, formatTable, shortenAddress } from './format.js';
import {
  fetchWalletSpotFills,
  fetchWalletSpotOrders,
  parseActivityTime,
  type WalletActivityFilters,
} from './wallet-activity.js';

type Flags = Map<string, string | boolean>;

function required(flags: Flags, key: string): string {
  const value = flags.get(key);
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`--${key} requires a value.`);
  return value.trim();
}

function numberFlag(flags: Flags, key: string, fallback: number, allowZero = false): number {
  if (!flags.has(key)) return fallback;
  const raw = required(flags, key);
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) {
    throw new Error(`Invalid numeric value for --${key}: "${raw}"`);
  }
  return n;
}

export async function runWalletActivityCommand(positional: string[], flags: Flags): Promise<void> {
  const command = positional[0];
  const isFills = command === 'fills';
  const address = positional[1];
  if (!address) throw new Error(`Missing wallet address. Example: hl-spot ${command} 0x...`);
  if (positional.length > 2) throw new Error(`Unexpected argument: "${positional[2]}". Use --pair to filter markets.`);

  const allowed = new Set(['pair', 'side', 'min-notional', 'limit', 'view', 'out', 'format', 'testnet', 'json']);
  if (isFills) for (const key of ['hours', 'from', 'to', 'max-pages']) allowed.add(key);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) throw new Error(`Unknown option for ${command}: --${key}`);
  }
  for (const key of ['testnet', 'json']) {
    if (flags.has(key) && flags.get(key) !== true) throw new Error(`--${key} does not take a value.`);
  }

  const filters: WalletActivityFilters = {};
  if (flags.has('pair')) filters.pair = required(flags, 'pair');
  if (flags.has('side')) {
    const side = required(flags, 'side').toLowerCase();
    if (side !== 'buy' && side !== 'sell') throw new Error('Invalid --side. Expected buy or sell.');
    filters.side = side;
  }
  if (flags.has('min-notional')) filters.minNotional = numberFlag(flags, 'min-notional', 0, true);
  const limit = numberFlag(flags, 'limit', 20);
  if (!Number.isInteger(limit)) throw new Error('--limit must be a positive integer.');
  const view = flags.has('view') ? required(flags, 'view') : 'details';
  if (view !== 'details' && view !== 'summary') throw new Error('Invalid --view. Expected details or summary.');

  const out = flags.has('out') ? required(flags, 'out') : undefined;
  if (flags.has('format') && !out) throw new Error('--format requires --out <file>.');
  const format = out ? resolveExportFormat(out, parseExportFormat(flags.has('format') ? required(flags, 'format') : undefined)) : undefined;

  const testnet = flags.get('testnet') === true;
  const client = createRestClient({ testnet });
  const network = testnet ? 'testnet' : 'mainnet';

  const exportRows = (rows: object[], summary: object[], report: object): void => {
    if (!out || !format) return;
    const selected = view === 'summary' ? summary : rows;
    const document = view === 'summary'
      ? (isFills
        ? Object.fromEntries(Object.entries(report).filter(([key]) => key !== 'fills'))
        : Object.fromEntries(Object.entries(report).filter(([key]) => key !== 'orders')))
      : report;
    const saved = writeExportFile(out, serialiseExport(selected.map((r) => ({ ...r })), format, undefined, document));
    console.error(`Exported ${selected.length} row(s) to ${saved}`);
  };

  if (isFills) {
    if (flags.has('hours') && flags.has('from')) throw new Error('Use either --hours or --from, not both.');
    const to = flags.has('to') ? parseActivityTime(required(flags, 'to'), 'to') : Date.now();
    const from = flags.has('from')
      ? parseActivityTime(required(flags, 'from'), 'from')
      : Math.round(to - numberFlag(flags, 'hours', 24) * 3_600_000);
    const maxPages = numberFlag(flags, 'max-pages', 5);
    const report = await fetchWalletSpotFills(client, address, { ...filters, from, to, maxPages }, testnet);
    exportRows(report.fills, report.summary, report);
    if (flags.has('json')) {
      const display = report.fills.slice(0, limit);
      console.log(JSON.stringify(view === 'summary'
        ? { ...report, fills: undefined }
        : { ...report, fills: display, displayed: display.length }, null, 2));
    } else {
      console.log(`Hyperliquid Spot Fills: ${shortenAddress(address)} [${network}]`);
      console.log(`${report.from} to ${report.to} | ${report.matched} matching spot fill(s) among ${report.scannedFills} retrieved fill(s)\n`);
      if (report.matched === 0) {
        console.log('No spot fills matched your filters.');
      } else if (view === 'summary') {
        console.log(formatTable(
          ['Pair', 'Fills', 'Bought', 'Sold', 'Net base', 'Avg buy', 'Avg sell', 'Net quote'],
          report.summary.map((s) => [
            s.pair, String(s.fills), formatNumber(s.boughtSize, 6), formatNumber(s.soldSize, 6),
            formatNumber(s.netSize, 6),
            s.averageBuyPrice === null ? '-' : formatPrice(s.averageBuyPrice),
            s.averageSellPrice === null ? '-' : formatPrice(s.averageSellPrice),
            `${formatNumber(s.netQuoteCashFlow, 4)} ${s.quote}`,
          ]),
          new Set([1, 2, 3, 4, 5, 6, 7]),
        ));
      } else {
        console.log(formatTable(
          ['Time (UTC)', 'Pair', 'Side', 'Price', 'Size', 'Notional', 'Liquidity', 'Order ID'],
          report.fills.slice(0, limit).map((f) => [
            f.timeIso, f.pair, f.side.toUpperCase(), formatPrice(f.price), formatNumber(f.size, 6),
            `${formatNumber(f.notional, 4)} ${f.quote}`, f.liquidity, String(f.orderId),
          ]),
          new Set([3, 4, 5]),
        ));
      }
    }
    if (!report.complete) {
      console.error(report.incompleteReason === 'page-limit'
        ? `Warning: stopped after ${report.pages} page(s); results cover only the earlier part of the range. Narrow the time range or increase --max-pages.`
        : 'Warning: Hyperliquid pagination did not advance; the reported history is incomplete. Narrow the time range.');
    }
    return;
  }

  const report = await fetchWalletSpotOrders(client, address, filters, testnet);
  exportRows(report.orders, report.summary, report);
  if (flags.has('json')) {
    const display = report.orders.slice(0, limit);
    console.log(JSON.stringify(view === 'summary'
      ? { ...report, orders: undefined }
      : { ...report, orders: display, displayed: display.length }, null, 2));
    return;
  }
  console.log(`Hyperliquid Open Spot Orders: ${shortenAddress(address)} [${network}] | ${report.matched} matching order(s)\n`);
  if (report.matched === 0) {
    console.log('No open spot orders matched your filters.');
  } else if (view === 'summary') {
    console.log(formatTable(
      ['Pair', 'Orders', 'Buy size', 'Sell size', 'Buy notional', 'Sell notional', 'Best buy', 'Best sell'],
      report.summary.map((s) => [
        s.pair, String(s.orders), formatNumber(s.buySize, 6), formatNumber(s.sellSize, 6),
        `${formatNumber(s.buyNotional, 4)} ${s.quote}`, `${formatNumber(s.sellNotional, 4)} ${s.quote}`,
        s.bestBuyPrice === null ? '-' : formatPrice(s.bestBuyPrice),
        s.bestSellPrice === null ? '-' : formatPrice(s.bestSellPrice),
      ]),
      new Set([1, 2, 3, 4, 5, 6, 7]),
    ));
  } else {
    console.log(formatTable(
      ['Time (UTC)', 'Pair', 'Side', 'Type', 'Price', 'Remaining', 'Notional', 'Trigger', 'Order ID'],
      report.orders.slice(0, limit).map((o) => [
        o.timeIso, o.pair, o.side.toUpperCase(), o.orderType, formatPrice(o.price),
        formatNumber(o.remainingSize, 6), `${formatNumber(o.remainingNotional, 4)} ${o.quote}`,
        o.triggerPrice === null ? '-' : formatPrice(o.triggerPrice), String(o.orderId),
      ]),
      new Set([4, 5, 6, 7]),
    ));
  }
}
