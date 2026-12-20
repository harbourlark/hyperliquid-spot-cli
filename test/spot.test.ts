import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SpotMetaAndAssetContexts } from '@siebly/hyperliquid-api';
import {
  buildAuctionWindow,
  buildSpotMarketRows,
  computeChange24hPct,
  filterAndSortMarkets,
  matchSpotPair,
  matchSpotToken,
  planSpotTransfer,
  roundToDecimals,
  valueSpotBalances,
} from '../src/spot.js';
import { formatDuration, formatPercent, formatPrice, formatUsd, shortenAddress } from '../src/format.js';

const MOCK_SPOT_DATA: SpotMetaAndAssetContexts = [
  {
    tokens: [
      {
        name: 'USDC',
        szDecimals: 8,
        weiDecimals: 8,
        index: 0,
        tokenId: '0x6d1e7cde53ba9467b783cb7c530ce054',
        isCanonical: true,
        evmContract: null,
        fullName: null,
        deployerTradingFeeShare: '0.0',
      },
      {
        name: 'PURR',
        szDecimals: 0,
        weiDecimals: 5,
        index: 1,
        tokenId: '0xc1fb593aeffbeb02f85e0308e9956a90',
        isCanonical: true,
        evmContract: null,
        fullName: 'Purr',
        deployerTradingFeeShare: '0.0',
      },
      {
        name: 'HYPE',
        szDecimals: 2,
        weiDecimals: 8,
        index: 150,
        tokenId: '0x0d01dc56dcaaca66ad901c959b4011ec',
        isCanonical: false,
        evmContract: null,
        fullName: 'Hyperliquid',
        deployerTradingFeeShare: '0.0',
      },
    ],
    universe: [
      { tokens: [1, 0], name: 'PURR/USDC', index: 0, isCanonical: true },
      { tokens: [150, 0], name: '@107', index: 107, isCanonical: false },
    ],
  },
  [
    // Intentionally out-of-order and with an unrelated coin to verify coin-name matching
    {
      coin: '@999',
      prevDayPx: '1.0',
      dayNtlVlm: '10.0',
      markPx: '1.0',
      midPx: '1.0',
      circulatingSupply: '100',
      totalSupply: '100',
      dayBaseVlm: '10',
    },
    {
      coin: '@107',
      prevDayPx: '60.0',
      dayNtlVlm: '250000000',
      markPx: '66.0',
      midPx: '66.0',
      circulatingSupply: '300000000',
      totalSupply: '1000000000',
      dayBaseVlm: '3787878',
    },
    {
      coin: 'PURR/USDC',
      prevDayPx: '0.20',
      dayNtlVlm: '5000000',
      markPx: '0.22',
      midPx: '0.22',
      circulatingSupply: '600000000',
      totalSupply: '1000000000',
      dayBaseVlm: '22727272',
    },
  ],
];

describe('spot market matching and analytics', () => {
  it('joins universe entries with contexts strictly by wire coin name', () => {
    const rows = buildSpotMarketRows(MOCK_SPOT_DATA);
    assert.equal(rows.length, 2);

    const hype = rows.find((r) => r.base === 'HYPE');
    assert.ok(hype);
    assert.equal(hype.pair, 'HYPE/USDC');
    assert.equal(hype.coin, '@107');
    assert.equal(hype.markPx, 66);
    assert.equal(hype.dayNtlVlm, 250_000_000);
    assert.equal(hype.marketCapUsd, 300_000_000 * 66);
    assert.equal(hype.fdvUsd, 1_000_000_000 * 66);
    assert.equal(Number(hype.change24hPct?.toFixed(2)), 10);
  });

  it('sorts and filters spot markets accurately', () => {
    const rows = buildSpotMarketRows(MOCK_SPOT_DATA);
    const byVol = filterAndSortMarkets(rows, { sort: 'volume' });
    assert.equal(byVol[0].base, 'HYPE');

    const bySearch = filterAndSortMarkets(rows, { search: 'purr' });
    assert.equal(bySearch.length, 1);
    assert.equal(bySearch[0].pair, 'PURR/USDC');
  });

  it('resolves spot tokens and pairs by symbol, coin, and tokenId', () => {
    const [meta] = MOCK_SPOT_DATA;
    assert.equal(matchSpotToken(meta, 'hype')?.index, 150);
    assert.equal(matchSpotToken(meta, '0x0d01dc56dcaaca66ad901c959b4011ec')?.name, 'HYPE');
    assert.equal(matchSpotToken(meta, '1')?.name, 'PURR');

    const rows = buildSpotMarketRows(MOCK_SPOT_DATA);
    assert.equal(matchSpotPair(rows, 'HYPE')?.coin, '@107');
    assert.equal(matchSpotPair(rows, '@107')?.pair, 'HYPE/USDC');
    assert.equal(matchSpotPair(rows, 'PURR/USDC')?.base, 'PURR');
  });

  it('values wallet spot balances in USD with portfolio shares', () => {
    const rows = buildSpotMarketRows(MOCK_SPOT_DATA);
    const { totalValueUsd, balances } = valueSpotBalances(
      [
        { coin: 'USDC', token: 0, total: '1000', hold: '100', entryNtl: '1000' },
        { coin: 'HYPE', token: 150, total: '10', hold: '2', entryNtl: '600' },
        { coin: 'DUST', token: 99, total: '0', hold: '0', entryNtl: '0' },
      ],
      rows,
    );
    assert.equal(balances.length, 2);
    assert.equal(totalValueUsd, 1660);
    assert.equal(balances[0].token, 'USDC');
    assert.equal(balances[0].available, 900);
    assert.equal(balances[1].token, 'HYPE');
    assert.equal(balances[1].valueUsd, 660);
  });

  it('computes auction window status and remaining seconds', () => {
    const active = buildAuctionWindow(
      'token-deploy',
      { startTimeSeconds: 1_000, durationSeconds: 3_600, startGas: '500.0', currentGas: '250.0', endGas: null },
      2_000 * 1000,
    );
    assert.equal(active.status, 'active');
    assert.equal(active.remainingSeconds, 2_600);

    const upcoming = buildAuctionWindow(
      'pair-deploy',
      { startTimeSeconds: 5_000, durationSeconds: 3_600, startGas: '500.0' },
      2_000 * 1000,
    );
    assert.equal(upcoming.status, 'upcoming');
    assert.equal(upcoming.remainingSeconds, 3_000);
  });

  it('plans guarded dry-run spot transfers and validates addresses', () => {
    const perpPlan = planSpotTransfer({ direction: 'to-perp', amount: '50' });
    assert.equal(perpPlan.mode, 'dry-run');
    assert.equal(perpPlan.sdkMethod, 'transferUsdBetweenSpotAndPerp');
    assert.deepEqual(perpPlan.payload, { amount: '50', toPerp: true });

    assert.throws(() => planSpotTransfer({ direction: 'send', amount: '10', destination: 'bad' }), /valid 0x40-hex/);
  });

  it('formats numbers, prices, durations, and rounds sizes safely', () => {
    assert.equal(computeChange24hPct(110, 100), 10);
    assert.equal(computeChange24hPct(10, 0), null);
    assert.equal(roundToDecimals(1.239, 2), '1.23');
    assert.equal(formatUsd(1_500_000), '$1.50M');
    assert.equal(formatPrice(65.77), '65.77');
    assert.equal(formatPercent(4.25), '+4.25%');
    assert.equal(formatDuration(3665), '1h 1m');
    assert.equal(shortenAddress('0x010461c14e146ac35fe42271bdc1134ee31c703a'), '0x010461...1c703a');
  });
});
