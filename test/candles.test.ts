import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Candle, GetCandlesRequest } from '@siebly/hyperliquid-api';
import { fetchSpotCandles, type SpotCandleClient } from '../src/candles.js';

const HOUR = 3_600_000;
const START = Date.parse('2026-12-01T00:00:00Z');

function candle(i: number, close = 10 + i): Candle {
  return {
    t: START + i * HOUR,
    T: START + (i + 1) * HOUR - 1,
    s: '@107',
    i: '1h',
    o: String(close),
    h: String(close + 2),
    l: String(close - 2),
    c: String(close),
    v: '3',
    n: 2,
  };
}

function writeArchive(data: Candle[], path: string, from: number, to: number): void {
  writeFileSync(path, JSON.stringify({
    version: 1, network: 'mainnet', pair: 'HYPE/USDC', coin: '@107', base: 'HYPE', quote: 'USDC',
    interval: '1h', fetchedFrom: from, fetchedTo: to, updatedAt: new Date(to).toISOString(), candles: data,
  }));
}

test('spot candles extend and refresh archives, preserve older data and work offline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-spot-candles-'));
  const path = join(dir, 'archive.json');
  try {
    const stale = { ...candle(3, 13), c: '14' };
    writeArchive([candle(2), stale], path, START + 2 * HOUR, START + 3 * HOUR + 1000);
    const calls: GetCandlesRequest[] = [];
    const source = [candle(0), candle(1), candle(2), candle(3, 20), candle(4)];
    const client: SpotCandleClient = {
      getSpotAssetContexts: async () => { throw new Error('archive should not need metadata'); },
      getCandles: async (params) => {
        calls.push(params);
        return source.filter((c) => c.T >= params.startTime && c.t <= (params.endTime ?? Infinity));
      },
    };
    const report = await fetchSpotCandles(client, 'HYPE/USDC', {
      interval: '1h', from: START, to: START + 5 * HOUR - 1, archive: path, aggregate: '5h',
    });
    assert.equal(report.complete, true);
    assert.equal(report.sourceCount, 5);
    const archived = JSON.parse(readFileSync(path, 'utf8')) as { candles: Candle[] };
    assert.deepEqual(archived.candles.map((c) => c.t), source.map((c) => c.t));
    assert.equal(archived.candles[3].c, '20');
    assert.ok(calls.some((c) => c.startTime === START + 3 * HOUR));
    assert.ok(calls.every((c) => c.coin === '@107'));

    const callsBefore = calls.length;
    const cached = await fetchSpotCandles(client, '@107', {
      interval: '1h', from: START + HOUR, to: START + 3 * HOUR - 1, archive: path,
    });
    assert.equal(calls.length, callsBefore);
    assert.equal(cached.candles.length, 2);

    const offlineClient: SpotCandleClient = {
      getSpotAssetContexts: async () => { throw new Error('offline network call'); },
      getCandles: async () => { throw new Error('offline network call'); },
    };
    const offline = await fetchSpotCandles(offlineClient, 'HYPE', {
      from: START, to: START + 4 * HOUR - 1, archive: path, offline: true, aggregate: '4h', indicators: 2,
    });
    assert.equal(offline.candles.length, 1);
    const c = offline.candles[0];
    assert.deepEqual(
      [c.open, c.high, c.low, c.close, c.volume, c.trades, c.partial],
      [10, 22, 8, 20, 12, 8, false],
    );
    assert.equal(offline.requests, 0);

    const before = readFileSync(path, 'utf8');
    await assert.rejects(fetchSpotCandles(client, 'PURR/USDC', { archive: path }), /Candle archive belongs/);
    await assert.rejects(fetchSpotCandles(client, 'HYPE', { archive: path }, true), /Candle archive belongs/);
    assert.equal(readFileSync(path, 'utf8'), before);
    writeFileSync(path, 'not json');
    await assert.rejects(fetchSpotCandles(client, 'HYPE', { archive: path }), /Cannot read candle archive/);
    assert.equal(readFileSync(path, 'utf8'), 'not json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('spot candles report gaps, mark partial buckets and calculate indicators', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-spot-candles-'));
  const path = join(dir, 'archive.json');
  try {
    const data = [candle(0, 10), candle(1, 12), candle(3, 11), candle(4, 14)];
    writeArchive(data, path, START, START + 5 * HOUR - 1);
    const client: SpotCandleClient = {
      getSpotAssetContexts: async () => { throw new Error('unexpected metadata request'); },
      getCandles: async () => { throw new Error('unexpected candle request'); },
    };
    const report = await fetchSpotCandles(client, 'HYPE', { archive: path, offline: true, from: START, indicators: 2 });
    assert.equal(report.gaps.length, 1);
    assert.equal(report.gaps[0].missingIntervals, 1);
    assert.equal(report.candles[1].sma, 11);
    assert.equal(report.candles[3].rsi !== null, true);
    const grouped = await fetchSpotCandles(client, 'HYPE', { archive: path, offline: true, from: START, aggregate: '4h' });
    assert.deepEqual(grouped.candles.map((c) => c.partial), [true, true]);
    await assert.rejects(fetchSpotCandles(client, 'HYPE', { archive: path, offline: true, aggregate: '90m' }), /whole multiple/);
    await assert.rejects(fetchSpotCandles(client, 'HYPE', { offline: true }), /requires --archive/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
