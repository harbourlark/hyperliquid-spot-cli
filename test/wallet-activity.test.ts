import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { FrontendOpenOrder, GetUserFillsByTimeRequest, SpotMeta, UserFill } from '@siebly/hyperliquid-api';
import {
  fetchWalletSpotFills,
  fetchWalletSpotOrders,
  parseActivityTime,
  type WalletFillsClient,
} from '../src/wallet-activity.js';

const address = '0x0000000000000000000000000000000000000001';
const token = (name: string, index: number): SpotMeta['tokens'][number] => ({
  name, index, szDecimals: 2, weiDecimals: 8, tokenId: String(index),
  isCanonical: false, evmContract: null, fullName: null, deployerTradingFeeShare: '0',
});
const meta: SpotMeta = {
  tokens: [token('USDC', 0), token('PURR', 1), token('HYPE', 150), token('USDH', 360)],
  universe: [
    { tokens: [1, 0], name: 'PURR/USDC', index: 0, isCanonical: true },
    { tokens: [150, 0], name: '@107', index: 107, isCanonical: false },
    { tokens: [150, 360], name: '@232', index: 232, isCanonical: false },
  ],
};
function fill(tid: number, time: number, extra: Partial<UserFill> = {}): UserFill {
  return {
    coin: '@107', px: '10', sz: '2', side: 'B', time, startPosition: '0', dir: 'Buy',
    closedPnl: '0', hash: '0x0', oid: tid, crossed: false, fee: '0', tid, feeToken: 'USDC',
    ...extra,
  };
}
function client(data: UserFill[], requests: GetUserFillsByTimeRequest[] = []): WalletFillsClient {
  return {
    async getSpotMetadata() { return meta; },
    async getUserFillsByTime(req) {
      requests.push({ ...req });
      return data.filter((f) => f.time >= req.startTime && f.time <= (req.endTime ?? Infinity)).slice(0, 2000);
    },
  };
}
function order(oid: number, extra: Partial<FrontendOpenOrder> = {}): FrontendOpenOrder {
  return {
    coin: '@107', isPositionTpsl: false, isTrigger: false, limitPx: '10', oid,
    orderType: 'Limit', origSz: '3', reduceOnly: false, side: 'B', sz: '2',
    timestamp: 1000 + oid, triggerCondition: 'N/A', triggerPx: '0', ...extra,
  };
}

describe('wallet spot fills', () => {
  it('maps spot pairs, excludes perpetuals and outcomes, and summarises each quote separately', async () => {
    const data = [
      fill(1, 100),
      fill(2, 101, { px: '13', sz: '1', crossed: true }),
      fill(3, 102, { side: 'A', px: '20', sz: '1' }),
      fill(4, 103, { coin: '@232', px: '12' }),
      fill(5, 104, { coin: 'HYPE' }),
      fill(6, 105, { coin: 'xyz:HYPE' }),
      fill(7, 106, { coin: '#10' }),
      fill(8, 107, { coin: 'PURR/USDC' }),
    ];
    const r = await fetchWalletSpotFills(client(data), address, { from: 100, to: 200 });
    assert.equal(r.complete, true);
    assert.equal(r.scannedFills, 8);
    assert.equal(r.matched, 5);
    assert.deepEqual(r.fills.map((f) => f.tradeId), [8, 4, 3, 2, 1]);
    const s = r.summary.find((x) => x.coin === '@107')!;
    assert.equal(s.pair, 'HYPE/USDC');
    assert.equal(s.boughtSize, 3);
    assert.equal(s.averageBuyPrice, 11);
    assert.equal(s.averageSellPrice, 20);
    assert.equal(s.netSize, 2);
    assert.equal(s.netQuoteCashFlow, -13);
    assert.equal(s.makerFills, 2);
    assert.equal(s.takerFills, 1);
    assert.equal(r.summary.find((x) => x.coin === '@232')!.quote, 'USDH');

    const filtered = await fetchWalletSpotFills(client(data), address, {
      from: 100, to: 200, pair: 'hype', side: 'sell', minNotional: 15,
    }, true);
    assert.deepEqual(filtered.fills.map((f) => f.tradeId), [3]);
    assert.equal(filtered.network, 'testnet');
    const both = await fetchWalletSpotFills(client(data), address, { from: 100, to: 200, pair: '@232,PURR/USDC' });
    assert.deepEqual(both.fills.map((f) => f.coin), ['PURR/USDC', '@232']);
  });

  it('paginates at inclusive timestamps without dropping or duplicating fills', async () => {
    const data = Array.from({ length: 2000 }, (_, i) => fill(i + 1, i < 1998 ? 100 + i : 3000));
    data.push(fill(2001, 3000, { coin: 'HYPE' }), fill(2002, 3000), fill(2003, 4000, { coin: 'PURR/USDC' }));
    const requests: GetUserFillsByTimeRequest[] = [];
    const r = await fetchWalletSpotFills(client(data, requests), address, { from: 100, to: 4000 });
    assert.equal(r.complete, true);
    assert.equal(r.matched, 2002);
    assert.equal(r.scannedFills, 2003);
    assert.deepEqual(requests.map((q) => q.startTime), [100, 3000]);
    const limited = await fetchWalletSpotFills(client(data), address, { from: 100, to: 4000, maxPages: 1 });
    assert.equal(limited.complete, false);
    assert.equal(limited.incompleteReason, 'page-limit');
  });

  it('reports stalled pagination when a full page shares one timestamp', async () => {
    const data = Array.from({ length: 2001 }, (_, i) => fill(i + 1, 100));
    const r = await fetchWalletSpotFills(client(data), address, { from: 100, to: 200 });
    assert.equal(r.matched, 2000);
    assert.equal(r.incompleteReason, 'pagination-stalled');
  });

  it('parses UTC dates and rejects invalid dates, addresses, ranges and pairs', async () => {
    assert.equal(parseActivityTime('2026-12-01', 'from'), Date.UTC(2026, 11, 1));
    assert.equal(parseActivityTime('2026-12-01T01:00:00+01:00', 'from'), Date.UTC(2026, 11, 1));
    assert.equal(parseActivityTime('1767225600000', 'from'), 1767225600000);
    assert.throws(() => parseActivityTime('2026-02-30', 'from'), /Invalid --from/);
    assert.throws(() => parseActivityTime('2026-12-01T01:00:00', 'from'), /Invalid --from/);
    await assert.rejects(fetchWalletSpotFills(client([]), 'bad'), /Invalid EVM address/);
    await assert.rejects(fetchWalletSpotFills(client([]), address, { from: 2, to: 1 }), /Invalid time range/);
    await assert.rejects(fetchWalletSpotFills(client([]), address, { pair: 'NOPE' }), /Spot pair not found/);
    await assert.rejects(fetchWalletSpotFills(client([]), address, { maxPages: 11 }), /max-pages/);
  });
});

describe('wallet open spot orders', () => {
  it('collects spot orders and attached children and summarises remaining size', async () => {
    const child = order(3, { side: 'A', isTrigger: true, orderType: 'Stop Limit', triggerPx: '8', triggerCondition: 'Price below 8' });
    const list = [
      order(1, { children: [child], cloid: '0xabc', tif: 'Gtc' }),
      order(2, { limitPx: '11' }),
      child,
      order(4, { coin: 'HYPE' }),
      order(5, { coin: 'PURR/USDC', side: 'A', limitPx: '1' }),
    ];
    const c = {
      async getSpotMetadata() { return meta; },
      async getFrontendOpenOrders() { return list; },
    };
    const r = await fetchWalletSpotOrders(c, address);
    assert.equal(r.matched, 4);
    assert.equal(r.orders.find((o) => o.orderId === 3)!.parentOrderId, 1);
    const s = r.summary.find((x) => x.coin === '@107')!;
    assert.equal(s.buySize, 4);
    assert.equal(s.buyNotional, 42);
    assert.equal(s.bestBuyPrice, 11);
    assert.equal(s.bestSellPrice, null);
    const filtered = await fetchWalletSpotOrders(c, address, { pair: 'HYPE/USDC', side: 'sell', minNotional: 10 });
    assert.deepEqual(filtered.orders.map((o) => o.orderId), [3]);
    assert.equal(filtered.orders[0].triggerPrice, 8);
  });
});

describe('wallet activity CLI validation', () => {
  it('rejects invalid options before requesting data', () => {
    const cases = [
      ['fills'],
      ['fills', address, '--side', 'hold'],
      ['fills', address, '--hours', '2', '--from', '2026-12-01'],
      ['orders', address, '--hours', '2'],
      ['orders', address, '--format', 'csv'],
      ['fills', address, '--limit', '1.5'],
      ['fills', address, '--out'],
    ];
    for (const args of cases) {
      const p = spawnSync(process.execPath, ['dist/src/cli.js', ...args], { encoding: 'utf8', timeout: 10000 });
      assert.equal(p.status, 1, args.join(' '));
      assert.match(p.stderr, /^Error:/);
    }
  });
});
