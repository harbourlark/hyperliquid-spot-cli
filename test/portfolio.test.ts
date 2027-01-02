import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SpotBalance, SpotMetaAndAssetContexts, SpotToken, SubAccount } from '@siebly/hyperliquid-api';
import {
  buildSpotPortfolioPrices, buildSpotPortfolioReport, compareSpotPortfolios,
  fetchSpotPortfolioSnapshot, parseSpotPortfolioSnapshot, type SpotPortfolioClient,
} from '../src/portfolio.js';

const addr = (n: number): string => '0x' + n.toString(16).padStart(40, '0');
const names = ['USDC', 'HYPE', 'ALT', 'UNKNOWN', 'ISOLATED'];
const tokens: SpotToken[] = names.map((name, index) => ({
  name, index, tokenId: String(index), deployerTradingFeeShare: '0', evmContract: null,
  fullName: null, isCanonical: false, szDecimals: 2, weiDecimals: 8,
}));
const market: SpotMetaAndAssetContexts = [
  {
    tokens,
    universe: [
      { index: 0, name: '@0', tokens: [1, 0], isCanonical: false },
      { index: 1, name: '@1', tokens: [1, 2], isCanonical: false },
      { index: 2, name: '@2', tokens: [2, 0], isCanonical: false },
      { index: 3, name: '@3', tokens: [3, 4], isCanonical: false },
    ],
  },
  [
    { coin: '@0', price: '20' },
    { coin: '@1', price: '4' },
    { coin: '@2', price: '0' },
    { coin: '@3', price: '2' },
  ].map((c) => ({
    coin: c.coin, midPx: c.price, markPx: c.price, circulatingSupply: '0',
    dayBaseVlm: '0', dayNtlVlm: '100', prevDayPx: '0', totalSupply: '0',
  })),
];
const balance = (token: number, total: string, hold = '0'): SpotBalance => ({
  coin: names[token], token, total, hold, entryNtl: '0',
});

function client(): SpotPortfolioClient & { calls: string[] } {
  const calls: string[] = [];
  const balances = new Map<string, SpotBalance[]>([
    [addr(1), [balance(0, '100', '20'), balance(1, '5', '1')]],
    [addr(2), [balance(1, '-1'), balance(2, '10'), balance(3, '8')]],
    [addr(3), [balance(0, '30')]],
  ]);
  return {
    calls,
    getSpotAssetContexts: async () => { calls.push('markets'); return structuredClone(market); },
    getSpotBalances: async (p) => {
      const user = p?.user ?? '';
      calls.push(user);
      return { balances: structuredClone(balances.get(user) ?? []) };
    },
    getSubAccounts: async (p) => {
      calls.push('sub:' + p?.user);
      if (p?.user !== addr(1)) return null;
      return [addr(2), addr(3)].map((child, i) => ({
        master: addr(1), name: 'sub' + i, subAccountUser: child,
        spotState: { balances: structuredClone(balances.get(child) ?? []) },
      })) as SubAccount[];
    },
  };
}

const fetch = () => fetchSpotPortfolioSnapshot(client(), [addr(1), addr(2)], {
  includeSubaccounts: true, now: new Date('2027-01-01T00:00:00Z'),
});

describe('combined spot portfolio', () => {
  it('prices through direct and inverse chains and leaves disconnected tokens unpriced', () => {
    const prices = new Map(buildSpotPortfolioPrices(market).map((p) => [p.tokenIndex, p]));
    assert.equal(prices.get(1)?.priceUsd, 20);
    assert.equal(prices.get(2)?.priceUsd, 5);
    assert.deepEqual(prices.get(2)?.path, ['HYPE/USDC', 'HYPE/ALT']);
    assert.equal(prices.has(3), false);
    assert.equal(prices.has(4), false);
  });

  it('combines wallets and subaccounts once, retaining held, negative and unpriced balances', async () => {
    const c = client();
    const snapshot = await fetchSpotPortfolioSnapshot(c, [addr(1), addr(1).toUpperCase().replace('0X', '0x'), addr(2)], {
      includeSubaccounts: true,
    });
    assert.equal(snapshot.wallets.length, 3);
    assert.equal(c.calls.filter((x) => x === 'markets').length, 1);
    const report = buildSpotPortfolioReport(snapshot);
    assert.equal(report.totalValueUsd, 260);
    const hype = report.holdings.find((h) => h.token === 'HYPE')!;
    assert.equal(hype.total, 4);
    assert.equal(hype.available, 4);
    assert.equal(hype.hold, 1);
    assert.deepEqual(report.unpricedTokens, ['UNKNOWN']);
    assert.equal(report.holdings.find((h) => h.token === 'UNKNOWN')?.valueUsd, null);
    assert.equal(buildSpotPortfolioReport(snapshot, ['hype', '3']).holdings.length, 2);
  });

  it('separates quantity and price changes and rejects incompatible snapshots', async () => {
    const before = await fetch();
    const after = structuredClone(before);
    after.capturedAt = '2027-01-02T00:00:00Z';
    after.prices.find((p) => p.tokenIndex === 1)!.priceUsd = 25;
    after.wallets.find((w) => w.address === addr(1))!.balances[1].total = '7';
    after.wallets.find((w) => w.address === addr(3))!.balances = [];
    after.prices.push({ tokenIndex: 3, priceUsd: 2, path: ['UNKNOWN/USDC'] });
    const diff = compareSpotPortfolios(before, after);
    const hype = diff.changes.find((c) => c.token === 'HYPE')!;
    assert.equal(hype.quantityEffectUsd, 50);
    assert.equal(hype.priceEffectUsd, 20);
    assert.equal(diff.valuationAvailabilityEffectUsd, 16);
    assert.equal(diff.totalChangeUsd, 56);
    assert.equal(diff.quantityEffectUsd + diff.priceEffectUsd + diff.valuationAvailabilityEffectUsd, diff.totalChangeUsd);

    assert.throws(() => compareSpotPortfolios(before, { ...after, network: 'testnet' }), /mainnet and testnet/);
    assert.throws(() => compareSpotPortfolios(before, { ...after, wallets: after.wallets.slice(1) }), /different wallets/);
    assert.throws(() => compareSpotPortfolios(after, before), /newer/);
    assert.throws(() => parseSpotPortfolioSnapshot({ ...before, wallets: [before.wallets[0], before.wallets[0]] }), /Duplicate wallet/);
    await assert.rejects(fetchSpotPortfolioSnapshot(client(), ['invalid']), /Invalid EVM address/);
  });

  it('fails without returning a partial portfolio when a wallet request fails', async () => {
    const c = client();
    c.getSpotBalances = async () => { throw new Error('request failed'); };
    await assert.rejects(fetchSpotPortfolioSnapshot(c, [addr(1)]), /request failed/);
  });

  it('reads saved snapshots offline, exports every row and protects input files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hl-spot-portfolio-'));
    try {
      const before = await fetch();
      const after = structuredClone(before);
      after.capturedAt = '2027-01-02T00:00:00Z';
      after.wallets[2].balances[0].total = '40';
      const a = join(dir, 'a.json');
      const b = join(dir, 'b.json');
      const csv = join(dir, 'rows.csv');
      writeFileSync(a, JSON.stringify(before));
      writeFileSync(b, JSON.stringify(after));
      const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
      const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'portfolio', ...args], { encoding: 'utf8' });
      const result = run('--input', b, '--out', csv, '--limit', '1', '--json');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).holdings.length, 4);
      assert.equal(readFileSync(csv, 'utf8').trim().split('\n').length, 5);
      const diff = run('--input', b, '--compare', a, '--json');
      assert.equal(diff.status, 0, diff.stderr);
      assert.equal(JSON.parse(diff.stdout).comparison.totalChangeUsd, 10);
      assert.notEqual(run('--input', b, '--out', b).status, 0);
      assert.notEqual(run('--input', b, '--save', a).status, 0);
      assert.deepEqual(JSON.parse(readFileSync(b, 'utf8')), after);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
