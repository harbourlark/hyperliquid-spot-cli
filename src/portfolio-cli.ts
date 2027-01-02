import { existsSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createRestClient } from './spot.js';
import { parseExportFormat, resolveExportFormat, serialiseExport, writeExportFile } from './export.js';
import { formatNumber, formatPrice, formatTable, formatUsd, shortenAddress } from './format.js';
import {
  buildSpotPortfolioReport, compareSpotPortfolios, fetchSpotPortfolioSnapshot,
  normaliseSpotAddress, parseSpotPortfolioSnapshot,
} from './portfolio.js';

type Flags = Map<string, string | boolean>;

function required(flags: Flags, key: string): string {
  const value = flags.get(key);
  if (typeof value !== 'string' || !value.trim()) throw new Error('--' + key + ' requires a value.');
  return value.trim();
}

function canonical(file: string): string {
  const absolute = resolve(file);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  if (existsSync(parent)) return join(realpathSync(parent), basename(absolute));
  return absolute;
}

function items(raw: string, label: string): string[] {
  const result = raw.split(',').map((s) => s.trim());
  if (result.some((s) => !s)) throw new Error('Empty item in ' + label + '.');
  return result;
}

function load(file: string) {
  return parseSpotPortfolioSnapshot(JSON.parse(readFileSync(file, 'utf8')) as unknown);
}

export async function runPortfolioCommand(positional: string[], flags: Flags): Promise<void> {
  const allowed = new Set([
    'wallets-file', 'subaccounts', 'token', 'save', 'input', 'compare',
    'view', 'limit', 'out', 'format', 'testnet', 'json',
  ]);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) throw new Error('Unknown option for portfolio: --' + key);
  }
  for (const key of ['subaccounts', 'testnet', 'json']) {
    if (flags.has(key) && flags.get(key) !== true) throw new Error('--' + key + ' does not take a value.');
  }
  for (const key of flags.keys()) {
    if (!['subaccounts', 'testnet', 'json'].includes(key)) required(flags, key);
  }

  const input = flags.has('input') ? required(flags, 'input') : undefined;
  const save = flags.has('save') ? required(flags, 'save') : undefined;
  const compare = flags.has('compare') ? required(flags, 'compare') : undefined;
  const out = flags.has('out') ? required(flags, 'out') : undefined;
  const view = flags.has('view') ? required(flags, 'view') : (compare ? 'changes' : 'tokens');
  if (!['tokens', 'wallets', 'changes'].includes(view)) {
    throw new Error('Invalid --view. Expected tokens, wallets or changes.');
  }
  if (view === 'changes' && !compare) throw new Error('--view changes requires --compare <file>.');
  const limit = flags.has('limit') ? Number(required(flags, 'limit')) : 20;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('--limit must be a positive integer.');
  if (flags.has('format') && !out) throw new Error('--format requires --out <file>.');
  const format = out ? resolveExportFormat(out, parseExportFormat(flags.has('format') ? required(flags, 'format') : undefined)) : undefined;
  const tokenFilter = flags.has('token') ? items(required(flags, 'token'), '--token') : [];

  const sources = [input, compare, flags.has('wallets-file') ? required(flags, 'wallets-file') : undefined]
    .filter((f): f is string => f !== undefined).map(canonical);
  const destinations = [save, out].filter((f): f is string => f !== undefined).map(canonical);
  for (const destination of destinations) {
    if (sources.includes(destination)) throw new Error('Output file would overwrite an input file: ' + destination);
  }
  if (save && existsSync(save)) throw new Error('Snapshot already exists: ' + save + '. Choose another --save path.');
  if (destinations.length === 2 && destinations[0] === destinations[1]) {
    throw new Error('--save and --out must use different files.');
  }

  const addresses = positional.slice(1).flatMap((a) => items(a, 'wallet addresses'));
  if (flags.has('wallets-file')) {
    const lines = readFileSync(required(flags, 'wallets-file'), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const clean = line.split('#')[0].trim();
      if (clean) addresses.push(...items(clean, '--wallets-file'));
    }
  }

  let snapshot;
  const previous = compare ? load(compare) : undefined;
  if (input) {
    if (positional.length > 1 || flags.has('wallets-file') || flags.has('subaccounts') || flags.has('testnet')) {
      throw new Error('--input cannot be combined with wallet addresses, --wallets-file, --subaccounts or --testnet.');
    }
    snapshot = load(input);
  } else {
    if (!addresses.length) throw new Error('Provide a wallet address or --input <snapshot>. Example: hl-spot portfolio 0x...');
    const unique = [...new Set(addresses.map(normaliseSpotAddress))];
    snapshot = await fetchSpotPortfolioSnapshot(
      createRestClient({ testnet: flags.get('testnet') === true }),
      unique,
      { testnet: flags.get('testnet') === true, includeSubaccounts: flags.get('subaccounts') === true },
    );
  }

  const report = buildSpotPortfolioReport(snapshot, tokenFilter);
  const comparison = previous ? compareSpotPortfolios(previous, snapshot, tokenFilter) : undefined;
  if (save) {
    mkdirSync(dirname(resolve(save)), { recursive: true });
    writeFileSync(save, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
    console.error('Saved snapshot to ' + resolve(save));
  }

  const rows = view === 'changes' ? comparison!.changes : view === 'wallets' ? report.wallets : report.holdings;
  const document = { ...report, ...(comparison ? { comparison } : {}) };
  if (out && format) {
    const saved = writeExportFile(out, serialiseExport(rows.map((r) => ({ ...r })), format, undefined, document));
    console.error('Exported ' + rows.length + ' row(s) to ' + saved);
  }
  if (flags.has('json')) {
    console.log(JSON.stringify(document, null, 2));
    return;
  }

  console.log('Hyperliquid Spot Portfolio [' + report.network + '] | ' + report.wallets.length + ' wallet(s) | ' + report.capturedAt);
  console.log('Priced value: ' + formatUsd(report.totalValueUsd) + ' | Available: ' + formatUsd(report.availableValueUsd) + ' | Held: ' + formatUsd(report.heldValueUsd));
  if (comparison) {
    console.log('Change since ' + comparison.previousCapturedAt + ': ' + formatUsd(comparison.totalChangeUsd)
      + ' | Quantity effect: ' + formatUsd(comparison.quantityEffectUsd)
      + ' | Price effect: ' + formatUsd(comparison.priceEffectUsd)
      + ' | Price availability effect: ' + formatUsd(comparison.valuationAvailabilityEffectUsd));
  }
  console.log('');
  const usd = (n: number | null): string => n === null ? '-' : formatUsd(n);
  if (rows.length === 0) {
    console.log(view === 'changes' ? 'No matching holdings changed.' : 'No matching spot balances found.');
  } else if (view === 'changes') {
    console.log(formatTable(
      ['Token', 'Quantity change', 'Quantity effect', 'Price effect', 'Price availability', 'Value change'],
      comparison!.changes.slice(0, limit).map((c) => [
        c.token, formatNumber(c.quantityChange, 6), usd(c.quantityEffectUsd), usd(c.priceEffectUsd),
        usd(c.valuationAvailabilityEffectUsd), usd(c.totalChangeUsd),
      ]),
      new Set([1, 2, 3, 4, 5]),
    ));
  } else if (view === 'wallets') {
    console.log(formatTable(
      ['Wallet', 'Name', 'Master', 'Priced value', 'Unpriced tokens'],
      report.wallets.slice(0, limit).map((w) => [
        shortenAddress(w.address), w.name ?? '-', w.master ? shortenAddress(w.master) : '-',
        formatUsd(w.totalValueUsd), w.unpricedTokens.join(', ') || '-',
      ]),
      new Set([3]),
    ));
  } else {
    console.log(formatTable(
      ['Token', 'Total', 'Available', 'Held', 'Price', 'Value', 'Share', 'Price path'],
      report.holdings.slice(0, limit).map((h) => [
        h.token, formatNumber(h.total, 6), formatNumber(h.available, 6), formatNumber(h.hold, 6),
        h.priceUsd === null ? '-' : formatPrice(h.priceUsd), usd(h.valueUsd),
        h.sharePct === null ? '-' : h.sharePct.toFixed(1) + '%',
        h.priceUsd === null ? 'unpriced' : h.pricePath.join(' > ') || 'USDC',
      ]),
      new Set([1, 2, 3, 4, 5, 6]),
    ));
  }
  if (rows.length > limit) console.error('Showing ' + limit + ' of ' + rows.length + ' rows. Increase --limit or use --out to export all.');
  if (report.unpricedTokens.length) {
    console.error('Warning: no USD price path for ' + report.unpricedTokens.join(', ') + '. These tokens are excluded from value totals.');
  }
}
