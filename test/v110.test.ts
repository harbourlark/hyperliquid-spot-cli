import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpotMetaAndAssetContexts } from '@siebly/hyperliquid-api';
import { buildSpotMarketRows, matchSpotPair } from '../src/spot.js';
import {
  computeLiquidityMetrics,
  fetchOrderBooks,
  passesLiquidityFilters,
  simulateSlippage,
  type OrderBookInput,
} from '../src/liquidity.js';
import {
  buildSlippageReport,
  filterScanCandidates,
  needsBook,
  scanSpotMarkets,
  sortScanRows,
  type SpotScanRow,
} from '../src/scan.js';
import {
  parseExportFormat,
  resolveExportFormat,
  serialiseExport,
  toCsv,
  writeExportFile,
} from '../src/export.js';

function token(name: string, index: number) {
  return {
    name,
    szDecimals: 2,
    weiDecimals: 8,
    index,
    tokenId: '0x' + String(index).padStart(32, '0'),
    isCanonical: false,
    evmContract: null,
    fullName: null,
    deployerTradingFeeShare: '0.0',
  };
}

function ctx(coin: string, px: number, prev: number, vol: number) {
  return {
    coin,
    prevDayPx: String(prev),
    dayNtlVlm: String(vol),
    markPx: String(px),
    midPx: String(px),
    circulatingSupply: '1000000',
    totalSupply: '2000000',
    dayBaseVlm: '1000',
  };
}

const DATA = [
  {
    tokens: [token('USDC', 0), token('PURR', 1), token('HYPE', 150), token('UBTC', 197), token('USDH', 360)],
    universe: [
      { tokens: [1, 0], name: 'PURR/USDC', index: 0, isCanonical: true },
      { tokens: [150, 0], name: '@107', index: 107, isCanonical: false },
      { tokens: [197, 0], name: '@142', index: 142, isCanonical: false },
      { tokens: [150, 360], name: '@232', index: 232, isCanonical: false },
    ],
  },
  [
    ctx('PURR/USDC', 0.07, 0.08, 500_000),
    ctx('@142', 45_000, 44_000, 20_000_000),
    ctx('@107', 65, 66, 25_000_000),
    ctx('@232', 65, 65, 50_000),
  ],
] as unknown as SpotMetaAndAssetContexts;

const HYPE_BOOK: OrderBookInput = {
  coin: '@107',
  time: 1_766_390_000_000,
  levels: [
    [
      { px: '99.95', sz: '10' },
      { px: '99.90', sz: '20' },
      { px: '99.00', sz: '100' },
    ],
    [
      { px: '100.05', sz: '5' },
      { px: '100.10', sz: '10' },
      { px: '101.00', sz: '100' },
    ],
  ],
};

describe('v1.1.0 spot pair resolution', () => {
  it('maps display pairs to their wire coin names', () => {
    const rows = buildSpotMarketRows(DATA);
    assert.equal(matchSpotPair(rows, 'HYPE/USDC')?.coin, '@107');
    assert.equal(matchSpotPair(rows, '@107')?.pair, 'HYPE/USDC');
    assert.equal(matchSpotPair(rows, 'hype')?.coin, '@107');
    assert.equal(matchSpotPair(rows, 'HYPE/USDH')?.coin, '@232');
    assert.equal(matchSpotPair(rows, 'PURR/USDC')?.coin, 'PURR/USDC');
    assert.equal(matchSpotPair(rows, 'NOPE/USDC'), null);
  });

  it('builds slippage reports that keep the wire coin and pair', () => {
    const rows = buildSpotMarketRows(DATA);
    const market = matchSpotPair(rows, 'HYPE/USDC')!;
    const report = buildSlippageReport(market, HYPE_BOOK, { side: 'buy', sizeQuote: 1000 });
    assert.equal(report.pair, 'HYPE/USDC');
    assert.equal(report.coin, '@107');
    assert.equal(report.quote, 'USDC');
    assert.equal(report.sizeMode, 'quote');
    assert.equal(report.bookTimeIso, new Date(1_766_390_000_000).toISOString());
    assert.ok(report.fullyFilled);
  });
});

describe('v1.1.0 L2 liquidity metrics', () => {
  it('computes spread, band depth, and imbalance', () => {
    const m = computeLiquidityMetrics(HYPE_BOOK, 50);
    assert.equal(m.bestBidPx, 99.95);
    assert.equal(m.bestAskPx, 100.05);
    assert.equal(m.bookMidPx, 100);
    assert.equal(m.spreadBps, 10);
    // 50 bps band: bids >= 99.5, asks <= 100.5
    assert.equal(m.bidDepthUsd, Math.round((99.95 * 10 + 99.9 * 20) * 100) / 100);
    assert.equal(m.askDepthUsd, Math.round((100.05 * 5 + 100.1 * 10) * 100) / 100);
    assert.ok(m.imbalance !== null && m.imbalance > 0);
    assert.equal(m.bandTruncated, false);
    assert.equal(Math.round(m.topBidDepthUsd), 1000);
  });

  it('flags bands that extend past the deepest visible level', () => {
    const m = computeLiquidityMetrics(HYPE_BOOK, 500);
    assert.equal(m.bandTruncated, true);
    assert.equal(m.depthUsd, Math.round((99.95 * 10 + 99.9 * 20 + 99 * 100 + 100.05 * 5 + 100.1 * 10 + 101 * 100) * 100) / 100);
  });

  it('handles one-sided and missing books', () => {
    const oneSided = computeLiquidityMetrics({ levels: [[{ px: '1', sz: '2' }], []] });
    assert.equal(oneSided.spreadBps, null);
    assert.equal(oneSided.depthUsd, 0);
    assert.equal(oneSided.topBidDepthUsd, 2);
    const missing = computeLiquidityMetrics(null);
    assert.equal(missing.bestBidPx, null);
    assert.equal(missing.imbalance, null);
    assert.throws(() => computeLiquidityMetrics(HYPE_BOOK, 0));
  });

  it('applies spread and depth filters', () => {
    const m = computeLiquidityMetrics(HYPE_BOOK, 50);
    assert.equal(passesLiquidityFilters(m, {}), true);
    assert.equal(passesLiquidityFilters(m, { maxSpreadBps: 10 }), true);
    assert.equal(passesLiquidityFilters(m, { maxSpreadBps: 5 }), false);
    assert.equal(passesLiquidityFilters(m, { minDepthUsd: 1000 }), true);
    assert.equal(passesLiquidityFilters(m, { minDepthUsd: 10_000 }), false);
    assert.equal(passesLiquidityFilters(computeLiquidityMetrics(null), { maxSpreadBps: 100 }), false);
    assert.throws(() => passesLiquidityFilters(m, { maxSpreadBps: -1 }));
  });

  it('fetches books with bounded concurrency and records errors', async () => {
    let active = 0;
    let peak = 0;
    const seen: string[] = [];
    const client = {
      async getOrderBook({ coin }: { coin: string }) {
        active += 1;
        peak = Math.max(peak, active);
        seen.push(coin);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        if (coin === '@142') throw new Error('boom');
        return { ...HYPE_BOOK, coin };
      },
    };
    const { books, errors } = await fetchOrderBooks(client, ['@107', '@142', 'PURR/USDC', '@232'], 2);
    assert.equal(peak <= 2, true);
    assert.deepEqual(seen.sort(), ['@107', '@142', '@232', 'PURR/USDC']);
    assert.equal(books.get('@107')?.coin, '@107');
    assert.equal(books.get('@142'), null);
    assert.equal(errors.get('@142'), 'boom');
  });
});

describe('v1.1.0 slippage simulation', () => {
  it('fills a buy across several ask levels and reports VWAP and slippage', () => {
    // 5 * 100.05 = 500.25, then 10 * 100.10 = 1001, total 1501.25 for 15 base
    const r = simulateSlippage(HYPE_BOOK, { side: 'buy', sizeBase: 15 });
    assert.equal(r.fullyFilled, true);
    assert.equal(r.levelsConsumed, 2);
    assert.equal(r.levelsAvailable, 3);
    assert.ok(Math.abs(r.filledQuote - 1501.25) < 1e-9);
    assert.ok(Math.abs(r.vwap! - 1501.25 / 15) < 1e-9);
    assert.equal(r.worstPx, 100.1);
    const expected = ((1501.25 / 15 - 100) / 100) * 10_000;
    assert.ok(Math.abs(r.slippageBps! - expected) < 1e-3);
    assert.ok(r.impactBps! > 0 && r.impactBps! < r.slippageBps!);
  });

  it('fills a quote-notional sell by walking bids', () => {
    const r = simulateSlippage(HYPE_BOOK, { side: 'sell', sizeQuote: 1999 });
    // 10 * 99.95 = 999.5, remaining 999.5 at 99.90
    assert.equal(r.fullyFilled, true);
    assert.equal(r.levelsConsumed, 2);
    assert.ok(Math.abs(r.filledQuote - 1999) < 1e-6);
    assert.ok(Math.abs(r.filledBase - (10 + 999.5 / 99.9)) < 1e-9);
    assert.ok(r.slippageBps! > 0);
    assert.equal(r.fills[1].levelShare < 1, true);
  });

  it('reports when visible depth does not cover the order', () => {
    const r = simulateSlippage(HYPE_BOOK, { side: 'buy', sizeBase: 1000 });
    assert.equal(r.fullyFilled, false);
    assert.equal(r.levelsConsumed, 3);
    assert.equal(r.filledBase, 115);
    assert.equal(r.unfilledBase, 885);
    assert.equal(r.visibleDepthBase, 115);

    const q = simulateSlippage(HYPE_BOOK, { side: 'sell', sizeQuote: 1_000_000 });
    assert.equal(q.fullyFilled, false);
    assert.ok(q.unfilledQuote > 0);
  });

  it('handles empty books and invalid sizes', () => {
    const r = simulateSlippage(null, { side: 'buy', sizeQuote: 100 });
    assert.equal(r.vwap, null);
    assert.equal(r.fullyFilled, false);
    assert.equal(r.unfilledQuote, 100);
    assert.throws(() => simulateSlippage(HYPE_BOOK, { side: 'buy' }));
    assert.throws(() => simulateSlippage(HYPE_BOOK, { side: 'buy', sizeQuote: 1, sizeBase: 1 }));
    assert.throws(() => simulateSlippage(HYPE_BOOK, { side: 'sell', sizeBase: 0 }));
  });
});

describe('v1.1.0 scan filtering and sorting', () => {
  it('filters by volume, quote, search, and 24h change', () => {
    const rows = buildSpotMarketRows(DATA);
    assert.equal(rows.length, 4);
    assert.deepEqual(filterScanCandidates(rows, { minVolume: 1_000_000 }).map((r) => r.coin).sort(), ['@107', '@142']);
    assert.deepEqual(filterScanCandidates(rows, { quote: 'usdh' }).map((r) => r.pair), ['HYPE/USDH']);
    assert.equal(filterScanCandidates(rows, { search: 'hype' }).length, 2);
    assert.deepEqual(filterScanCandidates(rows, { minChange: 0 }).map((r) => r.coin).sort(), ['@142', '@232']);
    assert.deepEqual(filterScanCandidates(rows, { maxChange: -1 }).map((r) => r.coin).sort(), ['@107', 'PURR/USDC']);
  });

  it('sorts by volume, gainers, losers, spread, and depth', () => {
    const rows = buildSpotMarketRows(DATA) as SpotScanRow[];
    assert.equal(sortScanRows(rows, 'volume')[0].coin, '@107');
    assert.equal(sortScanRows(rows, 'change')[0].coin, '@142');
    assert.equal(sortScanRows(rows, 'losers')[0].coin, 'PURR/USDC');
    assert.equal(sortScanRows(rows, 'price')[0].coin, '@142');

    const enriched: SpotScanRow[] = rows.map((r, i) => ({
      ...r,
      liquidity: computeLiquidityMetrics(
        i % 2 === 0
          ? HYPE_BOOK
          : { levels: [[{ px: '99', sz: '1' }], [{ px: '101', sz: '1' }]] },
      ),
    }));
    const bySpread = sortScanRows(enriched, 'spread');
    assert.ok(bySpread[0].liquidity!.spreadBps! <= bySpread[bySpread.length - 1].liquidity!.spreadBps!);
    const byDepth = sortScanRows(enriched, 'depth');
    assert.ok(byDepth[0].liquidity!.depthUsd >= byDepth[byDepth.length - 1].liquidity!.depthUsd);
  });

  it('decides when L2 books are needed', () => {
    assert.equal(needsBook({}), false);
    assert.equal(needsBook({ book: true }), true);
    assert.equal(needsBook({ maxSpreadBps: 5 }), true);
    assert.equal(needsBook({ minDepthUsd: 1000 }), true);
    assert.equal(needsBook({ sort: 'depth' }), true);
    assert.equal(needsBook({ sort: 'change' }), false);
  });

  it('scans with a mocked client using wire coins for book requests', async () => {
    const requested: string[] = [];
    const client = {
      async getSpotAssetContexts() {
        return DATA;
      },
      async getOrderBook({ coin }: { coin: string }) {
        requested.push(coin);
        return HYPE_BOOK;
      },
    } as unknown as Parameters<typeof scanSpotMarkets>[0];

    const plain = await scanSpotMarkets(client, { limit: 2 });
    assert.equal(plain.bookEnriched, false);
    assert.equal(plain.rows.length, 2);
    assert.equal(requested.length, 0);

    const withBook = await scanSpotMarkets(client, { book: true, maxSpreadBps: 20, bookLimit: 3 });
    assert.equal(withBook.bookEnriched, true);
    assert.equal(withBook.candidatesChecked, 3);
    assert.deepEqual(requested.sort(), ['@107', '@142', 'PURR/USDC']);
    assert.equal(withBook.matched, 3);
    assert.ok(withBook.rows.every((r) => r.liquidity?.spreadBps === 10));

    await assert.rejects(() => scanSpotMarkets(client, { sort: 'bogus' as never }));
  });
});

describe('v1.1.0 structured exports', () => {
  const rows = [
    { pair: 'HYPE/USDC', coin: '@107', spreadBps: 0.15, note: 'a,b' },
    { pair: 'PURR/USDC', coin: 'PURR/USDC', spreadBps: null, note: 'say "hi"' },
  ];

  it('resolves formats from flags and extensions', () => {
    assert.equal(parseExportFormat(undefined), undefined);
    assert.equal(parseExportFormat('CSV'), 'csv');
    assert.equal(parseExportFormat('ndjson'), 'jsonl');
    assert.throws(() => parseExportFormat('xml'));
    assert.equal(resolveExportFormat('a.csv'), 'csv');
    assert.equal(resolveExportFormat('a.jsonl'), 'jsonl');
    assert.equal(resolveExportFormat('a.json'), 'json');
    assert.equal(resolveExportFormat('a.txt'), 'json');
    assert.equal(resolveExportFormat('a.csv', 'jsonl'), 'jsonl');
  });

  it('serialises CSV with escaping, JSONL, and JSON documents', () => {
    const csv = toCsv(rows, ['pair', 'coin', 'spreadBps', 'note']);
    assert.equal(
      csv,
      'pair,coin,spreadBps,note\nHYPE/USDC,@107,0.15,"a,b"\nPURR/USDC,PURR/USDC,,"say ""hi"""\n',
    );
    const jsonl = serialiseExport(rows, 'jsonl');
    assert.equal(jsonl.trim().split('\n').length, 2);
    assert.deepEqual(JSON.parse(jsonl.split('\n')[0]), rows[0]);
    const json = serialiseExport(rows, 'json', undefined, { count: 2, markets: rows });
    assert.equal(JSON.parse(json).count, 2);
  });

  it('writes export files and creates parent directories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hl-spot-export-'));
    const file = join(dir, 'nested', 'scan.csv');
    const written = writeExportFile(file, serialiseExport(rows, 'csv'));
    assert.equal(written, file);
    assert.ok(readFileSync(file, 'utf8').startsWith('pair,coin,spreadBps,note\n'));
  });
});
