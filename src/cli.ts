#!/usr/bin/env node
import { runPortfolioCommand } from './portfolio-cli.js';
import { runCandlesCommand } from './candles-cli.js';
import { runWalletActivityCommand } from './wallet-activity-cli.js';
import {
  createRestClient,
  executeSpotOrder,
  executeSpotTransfer,
  fetchSpotAuctions,
  fetchSpotBook,
  fetchSpotMarkets,
  fetchTokenReport,
  fetchWalletSpotBalances,
  watchSpotPair,
} from './spot.js';
import {
  formatDuration,
  formatNumber,
  formatPercent,
  formatPrice,
  formatTable,
  formatUsd,
  shortenAddress,
} from './format.js';
import {
  estimateSpotSlippage,
  scanSpotMarkets,
  SPOT_SCAN_SORTS,
  type SpotScanRow,
  type SpotScanSort,
  type SpotSlippageReport,
} from './scan.js';
import {
  parseExportFormat,
  resolveExportFormat,
  serialiseExport,
  writeExportFile,
  type ExportRow,
} from './export.js';
import type { SlippageSide } from './liquidity.js';
import type { SpotMarketSort } from './types.js';

const VERSION = '1.1.0';

process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') process.exit(0);
});

function printHelp(): void {
  console.log(`hl-spot v${VERSION} - Hyperliquid spot token, market cap, auction, and order CLI (@siebly/hyperliquid-api)

Usage:
  hl-spot <command> [arguments] [options]

Commands:
  markets                     List Hyperliquid spot markets, prices, 24h volume, and market cap
    --sort <volume|mcap|change|price>  Sort order (default: volume)
    --limit <n>                        Max rows to show (default: 20)
    --quote <USDC|...>                 Filter by quote token
    --min-vol <usd>                    Minimum 24h notional volume in USD
    --search <term>                    Filter by symbol, pair, wire coin, or tokenId
    --out <file>                       Export results to a file
    --format <csv|json|jsonl>          Export format (default: from file extension, else json)

  portfolio <address> [...]   Combine spot balances across wallets and optional subaccounts
    --wallets-file <file>              Read wallet addresses from a text file
    --subaccounts                      Include subaccounts without counting wallets twice
    --token <A,B>                      Filter by token name or index
    --save <file>                      Save a new snapshot for offline analysis
    --input <file>                     Read a saved snapshot offline
    --compare <file>                   Compare with an earlier snapshot
    --view <tokens|wallets|changes>    Display and export view
    --limit <n>                        Max table rows (default: 20)
    --out <file>                       Export results to a file
    --format <csv|json|jsonl>          Export format

  scan                        Scan spot pairs by 24h volume, price change, and live L2 book liquidity
    --sort <volume|mcap|change|losers|price|spread|depth>  Sort order (default: volume)
    --limit <n>                        Max rows to show (default: 20)
    --quote <USDC|...>                 Filter by quote token
    --min-vol <usd>                    Minimum 24h notional volume in USD
    --search <term>                    Filter by symbol, pair, wire coin, or tokenId
    --min-change <pct>                 Minimum 24h price change in percent (can be negative)
    --max-change <pct>                 Maximum 24h price change in percent (can be negative)
    --book                             Add live L2 spread, depth, and imbalance columns
    --depth-bps <bps>                  Depth band around the mid price (default: 50)
    --max-spread-bps <bps>             Keep pairs with a spread at or below this value (implies --book)
    --min-depth-usd <usd>              Keep pairs with band depth at or above this value (implies --book)
    --book-limit <n>                   Max candidate pairs whose L2 book is fetched (default: 60)
    --out <file>                       Export results to a file
    --format <csv|json|jsonl>          Export format (default: from file extension, else json)

  slippage <buy|sell> <pair>  Estimate market order slippage by walking the live spot L2 book
    --size-usd <amount>                Order size in quote token notional (USD for USDC pairs)
    --size <qty>                       Order size in base token quantity
    --levels                           Show each L2 level consumed by the simulated order
    --out <file>                       Export the result to a file
    --format <csv|json|jsonl>          Export format (default: from file extension, else json)

  token <symbol|tokenId>      Inspect HIP-1/HIP-2 spot token supply, market cap, FDV, and pairs

  auction                     Show live HIP-1 token deploy and spot pair deploy Dutch auctions

  book <pair>                 Show live spot L2 order book depth, spread, and recent trades
    --depth <n>                        Levels per side (default: 10)
    --trades <n>                       Recent trades to display (default: 8)

  balances <0xAddress>        Show zero-API-key wallet spot token holdings with live USD values

  fills <0xAddress>           Show public wallet spot trade history with per-pair summaries
    --hours <n>                        Look back this many hours (default: 24)
    --from <time>                      Start: YYYY-MM-DD (UTC), ISO timestamp, or Unix milliseconds
    --to <time>                        End of the time range (default: now)
    --max-pages <n>                    Maximum pages of 2000 fills to retrieve, 1 to 10 (default: 5)
  orders <0xAddress>          Show public wallet open spot orders, including attached child orders

  fills and orders filters and output:
    --pair <pairs>                     Comma-separated pairs, wire names, or base tokens
    --side <buy|sell>                  Filter by side
    --min-notional <amount>            Minimum notional in the pair's quote token
    --limit <n>                        Maximum detail rows to display (default: 20)
    --view <details|summary>           Show individual rows or per-pair summaries
    --out <file>                       Export all matching rows to a file
    --format <csv|json|jsonl>          Export format (default: from file extension, else json)

  candles <pair>              Show historical spot OHLCV candles, indicators and gaps
    --interval <interval>              1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 8h, 12h, 1d, 3d, 1w, 1M (default: 1h)
    --count <n>                        Recent intervals to retrieve (default: 24)
    --from <time>                      Start: YYYY-MM-DD (UTC), ISO timestamp, or Unix milliseconds
    --to <time>                        End of the time range (default: now)
    --aggregate <duration>             Resample into larger UTC buckets, for example 6h or 2d
    --indicators <period>              Add a simple moving average and RSI
    --closed-only                      Exclude candles that are still open
    --archive <file>                   Maintain an incremental local candle archive
    --offline                          Read the archive without network requests
    --view <details|summary|gaps>      Show candles, a range summary or gaps
    --limit <n>                        Latest candles to display (default: 24)
    --out <file>                       Export all matching rows to a file
    --format <csv|json|jsonl>          Export format (default: from file extension, else json)

  watch <pair>                Stream live spot L2 top-of-book and trades over WebSocket
    --duration <sec>                   Stream duration in seconds (default: 15)

  order <buy|sell> <pair>     Plan or submit a spot limit/market order (dry-run by default)
    --size <qty>                       Base token quantity (required)
    --price <px>                       Limit price (omit for market order)
    --type <limit|market>              Order type (default: limit if --price given, else market)
    --tif <GTC|IOC>                    Time in force for limit orders (default: GTC)
    --post-only                        Maker-only limit order (ALO)
    --max-slippage <ratio>             Max slippage for market orders (default: 0.01)
    --live                             Execute live order (requires HYPERLIQUID_PRIVATE_KEY)

  transfer <to-perp|to-spot|send>  Plan or execute a spot USDC or token transfer (dry-run by default)
    --amount <qty>                     Amount to transfer (required)
    --token <symbol>                   Token for "send" (default: USDC)
    --to <0xAddress>                   Recipient address for "send"
    --live                             Execute live transfer (requires HYPERLIQUID_PRIVATE_KEY)

Global options:
  --testnet                   Use Hyperliquid testnet instead of mainnet
  --json                      Output structured JSON
  --help, -h                  Show this help
  --version, -v               Show CLI version
`);
}

function parseArgs(argv: string[]): { positional: string[]; flags: Map<string, string | boolean> } {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags.set(arg.slice(2, eqIdx), arg.slice(eqIdx + 1));
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && (!next.startsWith('-') || /^-\d*\.?\d+$/.test(next))) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
    } else if (arg === '-h') {
      flags.set('help', true);
    } else if (arg === '-v') {
      flags.set('version', true);
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

function getStringFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === 'string' ? val : undefined;
}

function getNumberFlag(flags: Map<string, string | boolean>, key: string, fallback: number): number {
  const val = getStringFlag(flags, key);
  if (!val) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid numeric value for --${key}: "${val}"`);
  }
  return n;
}


function getSignedNumberFlag(flags: Map<string, string | boolean>, key: string): number | undefined {
  const val = flags.get(key);
  if (val === undefined) return undefined;
  const n = typeof val === 'string' ? Number(val) : NaN;
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid numeric value for --${key}: "${String(val)}"`);
  }
  return n;
}

function getOptionalPositiveFlag(flags: Map<string, string | boolean>, key: string): number | undefined {
  if (!flags.has(key)) return undefined;
  const val = getStringFlag(flags, key);
  const n = val === undefined ? NaN : Number(val);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid numeric value for --${key}: "${String(val)}"`);
  }
  return n;
}

function marketExportRow(r: SpotScanRow): ExportRow {
  const row: ExportRow = {
    pair: r.pair,
    coin: r.coin,
    base: r.base,
    quote: r.quote,
    price: r.midPx ?? r.markPx,
    markPx: r.markPx,
    midPx: r.midPx,
    change24hPct: r.change24hPct === null ? null : Math.round(r.change24hPct * 10000) / 10000,
    dayNtlVlm: r.dayNtlVlm,
    marketCapUsd: r.marketCapUsd,
    fdvUsd: r.fdvUsd,
  };
  if (r.liquidity) {
    const l = r.liquidity;
    Object.assign(row, {
      bestBidPx: l.bestBidPx,
      bestAskPx: l.bestAskPx,
      spreadBps: l.spreadBps,
      depthBandBps: l.depthBandBps,
      bidDepthUsd: l.bidDepthUsd,
      askDepthUsd: l.askDepthUsd,
      depthUsd: l.depthUsd,
      imbalance: l.imbalance,
      bandTruncated: l.bandTruncated,
    });
  }
  return row;
}

function maybeExport(
  flags: Map<string, string | boolean>,
  rows: ExportRow[],
  jsonDocument: unknown,
): string | null {
  const out = getStringFlag(flags, 'out');
  if (flags.has('out') && !out) {
    throw new Error('Missing file path for --out. Example: --out spot-scan.csv');
  }
  const formatFlag = flags.get('format');
  if (formatFlag !== undefined && !out) {
    throw new Error('--format requires --out <file>.');
  }
  if (!out) return null;
  const format = resolveExportFormat(out, parseExportFormat(typeof formatFlag === 'string' ? formatFlag : undefined));
  return writeExportFile(out, serialiseExport(rows, format, undefined, jsonDocument));
}

function fmtBps(v: number | null | undefined): string {
  return v === null || v === undefined ? '-' : v.toFixed(2);
}

function fmtImbalance(v: number | null | undefined): string {
  if (v === null || v === undefined) return '-';
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));

  if (flags.get('version')) {
    console.log(VERSION);
    return;
  }

  const command = positional[0];
  if (!command || flags.get('help')) {
    printHelp();
    return;
  }

  const testnet = Boolean(flags.get('testnet'));
  const jsonOutput = Boolean(flags.get('json'));
  const networkLabel = testnet ? 'testnet' : 'mainnet';

  if (command === 'markets') {
    const sortRaw = (getStringFlag(flags, 'sort') ?? 'volume') as SpotMarketSort;
    if (!['volume', 'mcap', 'change', 'price'].includes(sortRaw)) {
      throw new Error(`Invalid --sort value: "${sortRaw}". Use volume, mcap, change, or price.`);
    }
    const limit = getNumberFlag(flags, 'limit', 20);
    const search = getStringFlag(flags, 'search');
    const quote = getStringFlag(flags, 'quote');
    const minVolume = flags.has('min-vol') ? getNumberFlag(flags, 'min-vol', 0) : undefined;

    const client = createRestClient({ testnet });
    const rows = await fetchSpotMarkets(client, { sort: sortRaw, limit, search, quote, minVolume });

    const marketsDoc = { network: networkLabel, count: rows.length, markets: rows };
    const marketsFile = maybeExport(flags, rows.map((r) => marketExportRow(r)), marketsDoc);
    if (jsonOutput) {
      console.log(JSON.stringify(marketsDoc, null, 2));
      if (marketsFile) console.error(`Exported ${rows.length} row(s) to ${marketsFile}`);
      return;
    }

    console.log(`Hyperliquid Spot Markets (${networkLabel}) | sorted by ${sortRaw} | showing ${rows.length}\n`);
    if (rows.length === 0) {
      console.log('No spot markets matched your filter.');
      return;
    }

    const table = formatTable(
      ['Pair', 'Coin', 'Price', '24h %', '24h Vol', 'Market Cap', 'FDV'],
      rows.map((r) => [
        r.pair,
        r.coin,
        formatPrice(r.midPx ?? r.markPx),
        formatPercent(r.change24hPct),
        formatUsd(r.dayNtlVlm),
        r.marketCapUsd > 0 ? formatUsd(r.marketCapUsd) : '-',
        r.fdvUsd > 0 ? formatUsd(r.fdvUsd) : '-',
      ]),
      new Set([2, 3, 4, 5, 6]),
    );
    console.log(table);
    if (marketsFile) {
      console.log(`\nExported ${rows.length} row(s) to ${marketsFile}`);
    }
    return;
  }

  if (command === 'scan') {
    const sortRaw = (getStringFlag(flags, 'sort') ?? 'volume') as SpotScanSort;
    if (!SPOT_SCAN_SORTS.includes(sortRaw)) {
      throw new Error(`Invalid --sort value: "${sortRaw}". Use ${SPOT_SCAN_SORTS.join(', ')}.`);
    }
    const options = {
      sort: sortRaw,
      limit: getNumberFlag(flags, 'limit', 20),
      quote: getStringFlag(flags, 'quote'),
      search: getStringFlag(flags, 'search'),
      minVolume: flags.has('min-vol') ? getNumberFlag(flags, 'min-vol', 0) : undefined,
      minChange: getSignedNumberFlag(flags, 'min-change'),
      maxChange: getSignedNumberFlag(flags, 'max-change'),
      book: Boolean(flags.get('book')),
      depthBandBps: flags.has('depth-bps') ? getNumberFlag(flags, 'depth-bps', 50) : undefined,
      maxSpreadBps: getOptionalPositiveFlag(flags, 'max-spread-bps'),
      minDepthUsd: getOptionalPositiveFlag(flags, 'min-depth-usd'),
      bookLimit: flags.has('book-limit') ? getNumberFlag(flags, 'book-limit', 60) : undefined,
    };

    const client = createRestClient({ testnet });
    const result = await scanSpotMarkets(client, options);
    const doc = {
      network: networkLabel,
      sort: result.sort,
      bookEnriched: result.bookEnriched,
      depthBandBps: result.bookEnriched ? result.depthBandBps : null,
      candidatesChecked: result.candidatesChecked,
      booksFetched: result.bookEnriched ? result.booksFetched : null,
      matched: result.matched,
      count: result.rows.length,
      markets: result.rows,
    };
    const exported = maybeExport(flags, result.rows.map((r) => marketExportRow(r)), doc);

    if (jsonOutput) {
      console.log(JSON.stringify(doc, null, 2));
      if (exported) console.error(`Exported ${result.rows.length} row(s) to ${exported}`);
      return;
    }

    const bookNote = result.bookEnriched
      ? ` | L2 books checked: ${result.candidatesChecked} | depth band: ${result.depthBandBps} bps`
      : '';
    console.log(
      `Hyperliquid Spot Scan (${networkLabel}) | sorted by ${result.sort} | matched ${result.matched} | showing ${result.rows.length}${bookNote}
`,
    );
    if (result.rows.length === 0) {
      console.log('No spot markets matched your filters.');
    } else if (result.bookEnriched) {
      console.log(
        formatTable(
          ['Pair', 'Coin', 'Price', '24h %', '24h Vol', 'Spread bps', `Depth ${result.depthBandBps}bps`, 'Imbalance'],
          result.rows.map((r) => [
            r.pair,
            r.coin,
            formatPrice(r.midPx ?? r.markPx),
            formatPercent(r.change24hPct),
            formatUsd(r.dayNtlVlm),
            fmtBps(r.liquidity?.spreadBps),
            r.liquidity ? formatUsd(r.liquidity.depthUsd) + (r.liquidity.bandTruncated ? '*' : '') : '-',
            fmtImbalance(r.liquidity?.imbalance),
          ]),
          new Set([2, 3, 4, 5, 6, 7]),
        ),
      );
      if (result.rows.some((r) => r.liquidity?.bandTruncated)) {
        console.log('\n* The visible 20 L2 levels end inside the depth band, so depth may be understated.');
      }
      console.log('\nImbalance ranges from -1 (all asks) to +1 (all bids) within the depth band.');
    } else {
      console.log(
        formatTable(
          ['Pair', 'Coin', 'Price', '24h %', '24h Vol', 'Market Cap', 'FDV'],
          result.rows.map((r) => [
            r.pair,
            r.coin,
            formatPrice(r.midPx ?? r.markPx),
            formatPercent(r.change24hPct),
            formatUsd(r.dayNtlVlm),
            r.marketCapUsd > 0 ? formatUsd(r.marketCapUsd) : '-',
            r.fdvUsd > 0 ? formatUsd(r.fdvUsd) : '-',
          ]),
          new Set([2, 3, 4, 5, 6]),
        ),
      );
    }
    if (exported) {
      console.log(`\nExported ${result.rows.length} row(s) to ${exported}`);
    }
    return;
  }

  if (command === 'slippage') {
    const sideRaw = (positional[1] ?? '').toLowerCase();
    const pairQuery = positional[2];
    if ((sideRaw !== 'buy' && sideRaw !== 'sell') || !pairQuery) {
      throw new Error('Usage: hl-spot slippage <buy|sell> <pair> (--size-usd <amount> | --size <qty>). Example: hl-spot slippage buy HYPE/USDC --size-usd 25000');
    }
    const side = sideRaw as SlippageSide;
    const sizeQuote = flags.has('size-usd') ? getNumberFlag(flags, 'size-usd', 0) : undefined;
    const sizeBase = flags.has('size') ? getNumberFlag(flags, 'size', 0) : undefined;
    if ((sizeQuote === undefined) === (sizeBase === undefined)) {
      throw new Error('Provide exactly one of --size-usd <amount> or --size <qty>.');
    }
    if (sizeQuote === 0 || sizeBase === 0) {
      throw new Error('Order size must be greater than 0.');
    }

    const client = createRestClient({ testnet });
    const report: SpotSlippageReport = await estimateSpotSlippage(client, { side, pair: pairQuery, sizeQuote, sizeBase });
    const doc = { network: networkLabel, slippage: report };
    const exportRow: ExportRow = {
      pair: report.pair,
      coin: report.coin,
      side: report.side,
      requestedQuote: report.requestedQuote,
      requestedBase: report.requestedBase,
      midPx: report.midPx,
      bestBidPx: report.bestBidPx,
      bestAskPx: report.bestAskPx,
      vwap: report.vwap,
      worstPx: report.worstPx,
      slippageBps: report.slippageBps,
      impactBps: report.impactBps,
      slippageCostQuote: report.slippageCostQuote,
      filledBase: report.filledBase,
      filledQuote: report.filledQuote,
      levelsConsumed: report.levelsConsumed,
      levelsAvailable: report.levelsAvailable,
      visibleDepthBase: report.visibleDepthBase,
      visibleDepthQuote: report.visibleDepthQuote,
      fullyFilled: report.fullyFilled,
      unfilledQuote: report.unfilledQuote,
      unfilledBase: report.unfilledBase,
      bookTimeIso: report.bookTimeIso,
    };
    const exported = maybeExport(flags, [exportRow], doc);

    if (jsonOutput) {
      console.log(JSON.stringify(doc, null, 2));
      if (exported) console.error(`Exported slippage estimate to ${exported}`);
      return;
    }

    const q = report.quote;
    const sizeLabel =
      report.requestedQuote !== null
        ? `${formatNumber(report.requestedQuote, 2)} ${q}`
        : `${formatNumber(report.requestedBase ?? 0, 6)} ${report.base}`;
    console.log(`Hyperliquid Spot Slippage Estimate: ${report.side.toUpperCase()} ${sizeLabel} of ${report.pair} (${report.coin}) [${networkLabel}]`);
    if (report.bookTimeIso) {
      console.log(`Book snapshot: ${report.bookTimeIso.replace('T', ' ').slice(0, 19)} UTC`);
    }
    console.log('');
    const rows: string[][] = [
      ['Best bid / best ask', `${formatPrice(report.bestBidPx)} / ${formatPrice(report.bestAskPx)}`],
      ['Mid price', formatPrice(report.midPx)],
      ['VWAP', formatPrice(report.vwap)],
      ['Worst fill price', formatPrice(report.worstPx)],
      ['Slippage vs mid', report.slippageBps === null ? '-' : `${report.slippageBps.toFixed(2)} bps`],
      ['Impact vs best ' + (report.side === 'buy' ? 'ask' : 'bid'), report.impactBps === null ? '-' : `${report.impactBps.toFixed(2)} bps`],
      ['Slippage cost vs mid', report.slippageCostQuote === null ? '-' : `${formatNumber(report.slippageCostQuote, 4)} ${q}`],
      ['Filled', `${formatNumber(report.filledBase, 6)} ${report.base} for ${formatNumber(report.filledQuote, 2)} ${q}`],
      ['L2 levels consumed', `${report.levelsConsumed} of ${report.levelsAvailable} visible`],
      [
        `Visible ${report.side === 'buy' ? 'ask' : 'bid'} depth`,
        `${formatNumber(report.visibleDepthBase, 4)} ${report.base} (${formatNumber(report.visibleDepthQuote, 2)} ${q})`,
      ],
      ['Visible depth covers order', report.fullyFilled ? 'yes' : 'no'],
    ];
    if (!report.fullyFilled) {
      rows.push([
        'Unfilled',
        report.sizeMode === 'quote'
          ? `${formatNumber(report.unfilledQuote, 2)} ${q}`
          : `${formatNumber(report.unfilledBase, 6)} ${report.base}`,
      ]);
    }
    console.log(formatTable(['Metric', 'Value'], rows, new Set([1])));

    if (flags.get('levels') && report.fills.length > 0) {
      console.log('\nLevels consumed:');
      console.log(
        formatTable(
          ['#', 'Price', 'Size', `Notional ${q}`, 'Level used'],
          report.fills.map((f, i) => [
            String(i + 1),
            formatPrice(f.price),
            formatNumber(f.size, 6),
            formatNumber(f.notional, 2),
            `${(f.levelShare * 100).toFixed(1)}%`,
          ]),
          new Set([0, 1, 2, 3, 4]),
        ),
      );
    }
    if (exported) {
      console.log(`\nExported slippage estimate to ${exported}`);
    }
    return;
  }

  if (command === 'token') {
    const query = positional[1];
    if (!query) {
      throw new Error('Missing token symbol or tokenId. Example: hl-spot token HYPE');
    }
    const client = createRestClient({ testnet });
    const report = await fetchTokenReport(client, query);

    if (jsonOutput) {
      console.log(JSON.stringify({ network: networkLabel, token: report }, null, 2));
      return;
    }

    const title = report.fullName ? `${report.name} (${report.fullName})` : report.name;
    console.log(`Hyperliquid Spot Token: ${title} [${networkLabel}]`);
    console.log(`Token ID:     ${report.tokenId} (index ${report.index}, canonical: ${report.isCanonical ? 'yes' : 'no'})`);
    if (report.evmAddress) {
      console.log(`HyperEVM:     ${report.evmAddress}`);
    }
    console.log(`Price:        $${formatPrice(report.midPx ?? report.markPx)} (24h: ${formatPercent(report.change24hPct)})`);
    console.log(`Market Cap:   ${formatUsd(report.marketCapUsd)}  |  FDV: ${formatUsd(report.fdvUsd)}`);
    console.log(
      `Supply:       ${formatNumber(report.circulatingSupply)} circ / ${formatNumber(report.totalSupply)} total / ${formatNumber(report.maxSupply)} max`,
    );
    console.log(
      `Deploy:       ${report.deployTime ?? '-'}  |  Deployer: ${shortenAddress(report.deployer)}  |  Seed USDC: ${formatUsd(report.seededUsdc)}`,
    );
    if (report.futureEmissions > 0) {
      console.log(`Emissions:    ${formatNumber(report.futureEmissions)} future emissions`);
    }

    if (report.pairs.length > 0) {
      console.log('\nActive Spot Pairs:');
      const table = formatTable(
        ['Pair', 'Coin', 'Mid Price', '24h %', '24h Vol'],
        report.pairs.map((p) => [
          p.pair,
          p.coin,
          formatPrice(p.midPx ?? p.markPx),
          formatPercent(p.change24hPct),
          formatUsd(p.dayNtlVlm),
        ]),
        new Set([2, 3, 4]),
      );
      console.log(table);
    }
    return;
  }

  if (command === 'auction') {
    const client = createRestClient({ testnet });
    const report = await fetchSpotAuctions(client, testnet);

    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`Hyperliquid HIP-1 / Spot Deploy Auctions (${networkLabel}) | ${report.checkedAtIso}\n`);
    const windows = [
      { label: 'HIP-1 Token Deploy', data: report.tokenDeployAuction },
      { label: 'Spot Pair Deploy', data: report.pairDeployAuction },
    ];
    const table = formatTable(
      ['Auction', 'Status', 'Start Gas', 'Current Gas', 'End Gas', 'Window Remaining', 'Ends (UTC)'],
      windows.map(({ label, data }) => [
        label,
        data.status.toUpperCase(),
        `${data.startGas} HYPE`,
        data.currentGas ? `${data.currentGas} HYPE` : '-',
        data.endGas ? `${data.endGas} HYPE` : '-',
        data.status === 'completed' ? '0s' : formatDuration(data.remainingSeconds),
        data.endTimeIso.replace('T', ' ').slice(0, 19),
      ]),
      new Set([2, 3, 4, 5]),
    );
    console.log(table);
    return;
  }

  if (command === 'book') {
    const pairQuery = positional[1];
    if (!pairQuery) {
      throw new Error('Missing spot pair. Example: hl-spot book HYPE/USDC');
    }
    const depth = getNumberFlag(flags, 'depth', 10);
    const trades = getNumberFlag(flags, 'trades', 8);

    const client = createRestClient({ testnet });
    const report = await fetchSpotBook(client, pairQuery, { depth, trades });

    if (jsonOutput) {
      console.log(JSON.stringify({ network: networkLabel, book: report }, null, 2));
      return;
    }

    const spreadStr =
      report.spreadUsd !== null && report.spreadBps !== null
        ? `$${formatPrice(report.spreadUsd)} (${report.spreadBps.toFixed(2)} bps)`
        : '-';
    console.log(`Hyperliquid Spot Order Book: ${report.pair} (${report.coin}) [${networkLabel}]`);
    console.log(
      `Best Bid: ${formatPrice(report.bestBid)}  |  Best Ask: ${formatPrice(report.bestAsk)}  |  Mid: ${formatPrice(report.midPx)}  |  Spread: ${spreadStr}\n`,
    );

    const maxRows = Math.max(report.bids.length, report.asks.length);
    const bookRows: string[][] = [];
    for (let i = 0; i < maxRows; i += 1) {
      const b = report.bids[i];
      const a = report.asks[i];
      bookRows.push([
        b ? formatUsd(b.cumulativeUsd) : '',
        b ? formatNumber(b.size, 4) : '',
        b ? formatPrice(b.price) : '',
        '|',
        a ? formatPrice(a.price) : '',
        a ? formatNumber(a.size, 4) : '',
        a ? formatUsd(a.cumulativeUsd) : '',
      ]);
    }
    console.log(
      formatTable(
        ['Bid Cum $', 'Bid Size', 'Bid Px', '|', 'Ask Px', 'Ask Size', 'Ask Cum $'],
        bookRows,
        new Set([0, 1, 2, 4, 5, 6]),
      ),
    );

    if (report.recentTrades.length > 0) {
      console.log('\nRecent Spot Trades:');
      console.log(
        formatTable(
          ['Time (UTC)', 'Side', 'Price', 'Size', 'Notional'],
          report.recentTrades.map((t) => [
            t.timeIso.slice(11, 19),
            t.side,
            formatPrice(t.price),
            formatNumber(t.size, 4),
            formatUsd(t.notionalUsd),
          ]),
          new Set([2, 3, 4]),
        ),
      );
    }
    return;
  }

  if (command === 'balances') {
    const address = positional[1];
    if (!address) {
      throw new Error('Missing wallet address. Example: hl-spot balances 0x...');
    }
    const client = createRestClient({ testnet });
    const report = await fetchWalletSpotBalances(client, address, testnet);

    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`Hyperliquid Spot Balances: ${shortenAddress(report.address)} [${networkLabel}]`);
    console.log(`Total Spot Value: ${formatUsd(report.totalValueUsd)} across ${report.tokenCount} token(s)\n`);

    if (report.balances.length === 0) {
      console.log('No positive spot token balances found for this address.');
      return;
    }

    console.log(
      formatTable(
        ['Token', 'Total', 'Available', 'In Orders', 'Price', 'Value USD', 'Share'],
        report.balances.map((b) => [
          b.token,
          formatNumber(b.total, 4),
          formatNumber(b.available, 4),
          formatNumber(b.hold, 4),
          b.priceUsd > 0 ? `$${formatPrice(b.priceUsd)}` : '-',
          formatUsd(b.valueUsd),
          `${b.sharePct.toFixed(1)}%`,
        ]),
        new Set([1, 2, 3, 4, 5, 6]),
      ),
    );
    return;
  }

  if (command === 'fills' || command === 'orders') {
    await runWalletActivityCommand(positional, flags);
    return;
  }

  if (command === 'portfolio') {
    await runPortfolioCommand(positional, flags);
    return;
  }

  if (command === 'candles') {
    await runCandlesCommand(positional, flags);
    return;
  }

  if (command === 'watch') {
    const pair = positional[1];
    if (!pair) {
      throw new Error('Missing spot pair. Example: hl-spot watch HYPE/USDC --duration 10');
    }
    const durationSeconds = getNumberFlag(flags, 'duration', 15);
    if (!jsonOutput) {
      console.log(`Streaming ${pair} spot L2 book & trades on ${networkLabel} for ${durationSeconds}s...`);
    }

    const summary = await watchSpotPair({
      pair,
      durationSeconds,
      testnet,
      onUpdate: (u) => {
        if (jsonOutput) {
          console.log(JSON.stringify(u));
          return;
        }
        const ts = u.timeIso.slice(11, 19);
        if (u.kind === 'book') {
          console.log(
            `[${ts}] BOOK  ${u.pair}  bid ${formatPrice(u.bestBid)}  ask ${formatPrice(u.bestAsk)}  mid ${formatPrice(u.midPx)}  spread ${u.spreadBps?.toFixed(2)} bps`,
          );
        } else {
          console.log(
            `[${ts}] TRADE ${u.pair}  ${u.side?.padEnd(4)}  ${formatNumber(u.size, 4)} @ ${formatPrice(u.price)} (${formatUsd(u.notionalUsd)})`,
          );
        }
      },
    });

    if (!jsonOutput) {
      console.log(`\nStream closed: ${summary.pair} (${summary.coin}), ${summary.updates} updates received.`);
    }
    return;
  }

  if (command === 'order') {
    const side = positional[1]?.toLowerCase();
    const pair = positional[2];
    if ((side !== 'buy' && side !== 'sell') || !pair) {
      throw new Error('Usage: hl-spot order <buy|sell> <pair> --size <qty> [--price <px>] [--live]');
    }
    const size = getStringFlag(flags, 'size');
    if (!size) {
      throw new Error('Missing --size <qty>. Example: hl-spot order buy HYPE/USDC --size 1 --price 60');
    }
    const price = getStringFlag(flags, 'price');
    const typeRaw = getStringFlag(flags, 'type') as 'limit' | 'market' | undefined;
    const tifRaw = getStringFlag(flags, 'tif')?.toUpperCase() as 'GTC' | 'IOC' | undefined;
    const postOnly = Boolean(flags.get('post-only'));
    const maxSlippage = flags.has('max-slippage') ? getNumberFlag(flags, 'max-slippage', 0.01) : undefined;
    const live = Boolean(flags.get('live'));

    const privateKey = process.env.HYPERLIQUID_PRIVATE_KEY;
    if (live && !privateKey) {
      throw new Error('Live orders require HYPERLIQUID_PRIVATE_KEY in your environment. Omit --live for a dry run.');
    }

    const client = createRestClient({ testnet, privateKey: live ? privateKey : undefined });
    const result = await executeSpotOrder(
      client,
      { side, pair, size, price, type: typeRaw, timeInForce: tifRaw, postOnly, maxSlippage, live },
      testnet,
    );

    if (jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    const { plan } = result;
    console.log(`Hyperliquid Spot Order [${plan.mode.toUpperCase()} | ${plan.network}]`);
    console.log(`Pair:       ${plan.pair} (${plan.coin})`);
    console.log(`Action:     ${plan.side.toUpperCase()} ${plan.size} (${plan.orderType})`);
    console.log(`Price:      ${plan.limitPrice ? `$${plan.limitPrice} (limit)` : `~$${formatPrice(plan.referencePrice)} (market ref)`}`);
    console.log(`Notional:   ${formatUsd(plan.estimatedNotionalUsd)}  |  Est. Spot Fee: ${formatUsd(plan.estimatedFeeUsd)}`);
    console.log(`SDK Call:   client.${plan.sdkMethod}(${JSON.stringify(plan.payload)})`);
    if (!live) {
      console.log('\nDry-run only. Pass --live with HYPERLIQUID_PRIVATE_KEY set to submit.');
    } else {
      console.log('\nExchange response:', JSON.stringify(result.response, null, 2));
    }
    return;
  }

  if (command === 'transfer') {
    const direction = positional[1]?.toLowerCase() as 'to-perp' | 'to-spot' | 'send' | undefined;
    if (direction !== 'to-perp' && direction !== 'to-spot' && direction !== 'send') {
      throw new Error('Usage: hl-spot transfer <to-perp|to-spot|send> --amount <qty> [--token USDC] [--to 0x...] [--live]');
    }
    const amount = getStringFlag(flags, 'amount');
    if (!amount) {
      throw new Error('Missing --amount <qty>. Example: hl-spot transfer to-perp --amount 25');
    }
    const token = getStringFlag(flags, 'token');
    const destination = getStringFlag(flags, 'to');
    const live = Boolean(flags.get('live'));

    const privateKey = process.env.HYPERLIQUID_PRIVATE_KEY;
    if (live && !privateKey) {
      throw new Error('Live transfers require HYPERLIQUID_PRIVATE_KEY in your environment. Omit --live for a dry run.');
    }

    const client = createRestClient({ testnet, privateKey: live ? privateKey : undefined });
    const result = await executeSpotTransfer(
      client,
      { direction, amount, token, destination, live },
      testnet,
    );

    if (jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    const { plan } = result;
    console.log(`Hyperliquid Spot Transfer [${plan.mode.toUpperCase()} | ${plan.network}]`);
    console.log(`Direction:  ${plan.direction}`);
    console.log(`Amount:     ${plan.amount} ${plan.token}`);
    if (plan.destination) {
      console.log(`Recipient:  ${plan.destination}`);
    }
    console.log(`SDK Call:   client.${plan.sdkMethod}(${JSON.stringify(plan.payload)})`);
    if (!live) {
      console.log('\nDry-run only. Pass --live with HYPERLIQUID_PRIVATE_KEY set to execute.');
    } else {
      console.log('\nExchange response:', JSON.stringify(result.response, null, 2));
    }
    return;
  }

  throw new Error(`Unknown command: "${command}". Run "hl-spot --help" to see available commands.`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
