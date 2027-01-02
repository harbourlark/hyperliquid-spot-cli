import type { RestClient, SpotBalance, SpotMetaAndAssetContexts } from '@siebly/hyperliquid-api';

export type SpotPortfolioClient = Pick<RestClient, 'getSpotBalances' | 'getSpotAssetContexts' | 'getSubAccounts'>;

export interface SpotPortfolioWalletData {
  address: string;
  name: string | null;
  master: string | null;
  balances: SpotBalance[];
}

export interface SpotPrice {
  tokenIndex: number;
  priceUsd: number;
  path: string[];
}

export interface SpotPortfolioSnapshot {
  kind: 'hl-spot-portfolio';
  version: 1;
  network: 'mainnet' | 'testnet';
  capturedAt: string;
  wallets: SpotPortfolioWalletData[];
  prices: SpotPrice[];
}

export interface SpotPortfolioHolding {
  token: string;
  tokenIndex: number;
  total: number;
  hold: number;
  available: number;
  priceUsd: number | null;
  pricePath: string[];
  valueUsd: number | null;
  availableValueUsd: number | null;
  heldValueUsd: number | null;
  sharePct: number | null;
  wallets: Array<{ address: string; total: number; hold: number; available: number }>;
}

export interface SpotPortfolioReport {
  network: 'mainnet' | 'testnet';
  capturedAt: string;
  totalValueUsd: number;
  availableValueUsd: number;
  heldValueUsd: number;
  unpricedTokens: string[];
  holdings: SpotPortfolioHolding[];
  wallets: Array<{
    address: string;
    name: string | null;
    master: string | null;
    totalValueUsd: number;
    unpricedTokens: string[];
  }>;
}

export interface SpotPortfolioChange {
  token: string;
  tokenIndex: number;
  previousTotal: number;
  currentTotal: number;
  quantityChange: number;
  previousPriceUsd: number | null;
  currentPriceUsd: number | null;
  previousValueUsd: number | null;
  currentValueUsd: number | null;
  quantityEffectUsd: number | null;
  priceEffectUsd: number | null;
  valuationAvailabilityEffectUsd: number;
  totalChangeUsd: number;
}

export interface SpotPortfolioComparison {
  previousCapturedAt: string;
  currentCapturedAt: string;
  previousValueUsd: number;
  currentValueUsd: number;
  totalChangeUsd: number;
  quantityEffectUsd: number;
  priceEffectUsd: number;
  valuationAvailabilityEffectUsd: number;
  changes: SpotPortfolioChange[];
}

export function normaliseSpotAddress(address: string): string {
  const value = address.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(value)) {
    throw new Error('Invalid EVM address: "' + address + '". Expected a 42-character 0x hex address.');
  }
  return value.toLowerCase();
}

function positive(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function decimal(value: string): number {
  const n = Number(value);
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Invalid spot balance value: ' + String(value));
  }
  return n;
}

/** Values USDC at 1 USD and converts through the shortest available chain of spot pairs. */
export function buildSpotPortfolioPrices(data: SpotMetaAndAssetContexts): SpotPrice[] {
  const [meta, contexts] = data;
  const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
  const anchor = tokens.get(0);
  if (!anchor || anchor.name !== 'USDC') throw new Error('Spot metadata does not contain USDC at token index 0.');
  const ctx = new Map(contexts.filter(Boolean).map((c) => [c.coin, c]));
  const edges = new Map<number, Array<{ to: number; rate: number; volume: number; label: string; fromQuote: boolean }>>();
  const add = (from: number, to: number, rate: number, volume: number, label: string, fromQuote: boolean): void => {
    const list = edges.get(from) ?? [];
    list.push({ to, rate, volume, label, fromQuote });
    edges.set(from, list);
  };

  // Start from a priced token and discover neighbouring tokens through either side of a pair.
  for (const pair of meta.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    const c = ctx.get(pair.name);
    if (!base || !quote || !c) continue;
    const price = positive(c.midPx) ?? positive(c.markPx);
    if (price === null) continue;
    const volume = positive(c.dayNtlVlm) ?? 0;
    const label = base.name + '/' + quote.name;
    add(quote.index, base.index, price, volume, label, true);
    add(base.index, quote.index, 1 / price, volume, label, false);
  }

  const prices = new Map<number, SpotPrice>();
  prices.set(0, { tokenIndex: 0, priceUsd: 1, path: [] });
  let frontier = [0];
  while (frontier.length > 0) {
    const candidates = new Map<number, { price: SpotPrice; turnover: number }>();
    for (const from of frontier) {
      const current = prices.get(from)!;
      for (const edge of edges.get(from) ?? []) {
        if (prices.has(edge.to)) continue;
        const value = current.priceUsd * edge.rate;
        if (!Number.isFinite(value) || value <= 0) continue;
        const turnover = edge.fromQuote ? edge.volume * current.priceUsd : edge.volume * value;
        const previous = candidates.get(edge.to);
        if (!previous || turnover > previous.turnover) {
          candidates.set(edge.to, {
            price: { tokenIndex: edge.to, priceUsd: value, path: [...current.path, edge.label] },
            turnover,
          });
        }
      }
    }
    frontier = [];
    for (const [index, candidate] of candidates) {
      prices.set(index, candidate.price);
      frontier.push(index);
    }
  }
  return [...prices.values()].sort((a, b) => a.tokenIndex - b.tokenIndex);
}

export async function fetchSpotPortfolioSnapshot(
  client: SpotPortfolioClient,
  addresses: string[],
  options: { testnet?: boolean; includeSubaccounts?: boolean; now?: Date } = {},
): Promise<SpotPortfolioSnapshot> {
  if (addresses.length === 0) throw new Error('Provide at least one wallet address.');
  const unique = [...new Set(addresses.map(normaliseSpotAddress))];
  if (unique.length > 50) throw new Error('A portfolio supports at most 50 supplied wallet addresses.');

  const data = await client.getSpotAssetContexts();
  const prices = buildSpotPortfolioPrices(data);
  const wallets = new Map<string, SpotPortfolioWalletData>();

  for (const address of unique) {
    const result = await client.getSpotBalances({ user: address });
    if (!result || !Array.isArray(result.balances)) throw new Error('Missing spot balances for ' + address);
    wallets.set(address, { address, name: null, master: null, balances: result.balances });
  }

  if (options.includeSubaccounts) {
    for (const address of unique) {
      const subs = await client.getSubAccounts({ user: address });
      if (subs !== null && !Array.isArray(subs)) throw new Error('Invalid subaccount response for ' + address);
      for (const sub of subs ?? []) {
        const child = normaliseSpotAddress(sub.subAccountUser);
        const master = normaliseSpotAddress(sub.master);
        const existing = wallets.get(child);
        if (existing) {
          existing.name = sub.name;
          existing.master = master;
          continue;
        }
        if (!sub.spotState || !Array.isArray(sub.spotState.balances)) {
          throw new Error('Missing spot balances for subaccount ' + child);
        }
        wallets.set(child, { address: child, name: sub.name, master, balances: sub.spotState.balances });
        if (wallets.size > 1000) throw new Error('A portfolio supports at most 1000 wallets, including subaccounts.');
      }
    }
  }

  const snapshot: SpotPortfolioSnapshot = {
    kind: 'hl-spot-portfolio',
    version: 1,
    network: options.testnet ? 'testnet' : 'mainnet',
    capturedAt: (options.now ?? new Date()).toISOString(),
    wallets: [...wallets.values()].sort((a, b) => a.address.localeCompare(b.address)),
    prices,
  };
  return parseSpotPortfolioSnapshot(snapshot);
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSpotPortfolioSnapshot(value: unknown): SpotPortfolioSnapshot {
  const fail = (): never => { throw new Error('Invalid spot portfolio snapshot.'); };
  if (!object(value) || value.kind !== 'hl-spot-portfolio' || value.version !== 1) return fail();
  if (value.network !== 'mainnet' && value.network !== 'testnet') return fail();
  if (typeof value.capturedAt !== 'string' || !Number.isFinite(Date.parse(value.capturedAt))) return fail();
  if (!Array.isArray(value.wallets) || value.wallets.length === 0 || value.wallets.length > 1000 || !Array.isArray(value.prices)) return fail();

  const seen = new Set<string>();
  const wallets: SpotPortfolioWalletData[] = value.wallets.map((w: unknown) => {
    if (!object(w) || typeof w.address !== 'string' || !Array.isArray(w.balances)) return fail();
    const address = normaliseSpotAddress(w.address);
    if (seen.has(address)) throw new Error('Duplicate wallet in spot portfolio snapshot: ' + address);
    seen.add(address);
    if (w.name !== null && typeof w.name !== 'string') return fail();
    if (w.master !== null && typeof w.master !== 'string') return fail();
    const master = typeof w.master === 'string' ? normaliseSpotAddress(w.master) : null;
    const balances: SpotBalance[] = w.balances.map((b: unknown) => {
      if (!object(b) || typeof b.coin !== 'string' || !Number.isInteger(b.token) || (b.token as number) < 0) return fail();
      if (typeof b.total !== 'string' || typeof b.hold !== 'string' || typeof b.entryNtl !== 'string') return fail();
      decimal(b.total);
      decimal(b.hold);
      decimal(b.entryNtl);
      return { coin: b.coin, token: b.token as number, total: b.total, hold: b.hold, entryNtl: b.entryNtl };
    });
    return { address, name: w.name as string | null, master, balances };
  });

  const seenPrices = new Set<number>();
  const prices: SpotPrice[] = value.prices.map((p: unknown) => {
    if (!object(p) || !Number.isInteger(p.tokenIndex) || (p.tokenIndex as number) < 0) return fail();
    if (typeof p.priceUsd !== 'number' || !Number.isFinite(p.priceUsd) || p.priceUsd <= 0) return fail();
    if (!Array.isArray(p.path) || !p.path.every((x) => typeof x === 'string')) return fail();
    const tokenIndex = p.tokenIndex as number;
    if (seenPrices.has(tokenIndex)) throw new Error('Duplicate token price in spot portfolio snapshot.');
    seenPrices.add(tokenIndex);
    return { tokenIndex, priceUsd: p.priceUsd, path: [...p.path] as string[] };
  });

  return {
    kind: 'hl-spot-portfolio',
    version: 1,
    network: value.network,
    capturedAt: value.capturedAt,
    wallets,
    prices,
  };
}

export function buildSpotPortfolioReport(input: SpotPortfolioSnapshot, tokens: string[] = []): SpotPortfolioReport {
  const snapshot = parseSpotPortfolioSnapshot(input);
  const prices = new Map(snapshot.prices.map((p) => [p.tokenIndex, p]));
  const selected = new Set(tokens.map((t) => t.trim().toLowerCase()));
  const holdings = new Map<number, SpotPortfolioHolding>();
  const wallets: SpotPortfolioReport['wallets'] = [];

  for (const wallet of snapshot.wallets) {
    const summary: SpotPortfolioReport['wallets'][number] = {
      address: wallet.address, name: wallet.name, master: wallet.master, totalValueUsd: 0, unpricedTokens: [],
    };
    for (const b of wallet.balances) {
      if (selected.size && !selected.has(b.coin.toLowerCase()) && !selected.has(String(b.token))) continue;
      const total = decimal(b.total);
      const hold = decimal(b.hold);
      if (total === 0 && hold === 0) continue;
      const price = prices.get(b.token);
      const available = Math.max(0, total - hold);
      let h = holdings.get(b.token);
      if (!h) {
        h = {
          token: b.coin, tokenIndex: b.token, total: 0, hold: 0, available: 0,
          priceUsd: price?.priceUsd ?? null, pricePath: price ? [...price.path] : [],
          valueUsd: price ? 0 : null, availableValueUsd: price ? 0 : null, heldValueUsd: price ? 0 : null,
          sharePct: null, wallets: [],
        };
        holdings.set(b.token, h);
      }
      h.total += total;
      h.hold += hold;
      h.available += available;
      const existing = h.wallets.find((w) => w.address === wallet.address);
      if (existing) {
        existing.total += total;
        existing.hold += hold;
        existing.available += available;
      } else {
        h.wallets.push({ address: wallet.address, total, hold, available });
      }
      if (price) {
        h.valueUsd = (h.valueUsd ?? 0) + total * price.priceUsd;
        h.availableValueUsd = (h.availableValueUsd ?? 0) + available * price.priceUsd;
        h.heldValueUsd = (h.heldValueUsd ?? 0) + hold * price.priceUsd;
        summary.totalValueUsd += total * price.priceUsd;
      } else if (!summary.unpricedTokens.includes(b.coin)) {
        summary.unpricedTokens.push(b.coin);
      }
    }
    wallets.push(summary);
  }

  const rows = [...holdings.values()];
  const gross = rows.reduce((sum, h) => sum + Math.max(0, h.valueUsd ?? 0), 0);
  for (const h of rows) {
    if (gross > 0 && h.valueUsd !== null && h.valueUsd >= 0) h.sharePct = h.valueUsd / gross * 100;
  }
  rows.sort((a, b) => Math.abs(b.valueUsd ?? 0) - Math.abs(a.valueUsd ?? 0) || a.tokenIndex - b.tokenIndex);
  wallets.sort((a, b) => b.totalValueUsd - a.totalValueUsd || a.address.localeCompare(b.address));
  return {
    network: snapshot.network,
    capturedAt: snapshot.capturedAt,
    totalValueUsd: rows.reduce((s, h) => s + (h.valueUsd ?? 0), 0),
    availableValueUsd: rows.reduce((s, h) => s + (h.availableValueUsd ?? 0), 0),
    heldValueUsd: rows.reduce((s, h) => s + (h.heldValueUsd ?? 0), 0),
    unpricedTokens: rows.filter((h) => h.priceUsd === null).map((h) => h.token),
    holdings: rows,
    wallets,
  };
}

export function compareSpotPortfolios(
  previousInput: SpotPortfolioSnapshot,
  currentInput: SpotPortfolioSnapshot,
  tokens: string[] = [],
): SpotPortfolioComparison {
  const previous = parseSpotPortfolioSnapshot(previousInput);
  const current = parseSpotPortfolioSnapshot(currentInput);
  if (previous.network !== current.network) throw new Error('Cannot compare mainnet and testnet portfolio snapshots.');
  const a = previous.wallets.map((w) => w.address).sort().join(',');
  const b = current.wallets.map((w) => w.address).sort().join(',');
  if (a !== b) throw new Error('Cannot compare portfolio snapshots containing different wallets.');
  if (Date.parse(previous.capturedAt) > Date.parse(current.capturedAt)) {
    throw new Error('The comparison snapshot is newer than the current snapshot.');
  }
  const oldReport = buildSpotPortfolioReport(previous, tokens);
  const newReport = buildSpotPortfolioReport(current, tokens);
  const oldRows = new Map(oldReport.holdings.map((h) => [h.tokenIndex, h]));
  const newRows = new Map(newReport.holdings.map((h) => [h.tokenIndex, h]));
  const oldPrices = new Map(previous.prices.map((p) => [p.tokenIndex, p.priceUsd]));
  const newPrices = new Map(current.prices.map((p) => [p.tokenIndex, p.priceUsd]));
  const changes: SpotPortfolioChange[] = [];

  for (const index of new Set([...oldRows.keys(), ...newRows.keys()])) {
    const old = oldRows.get(index);
    const now = newRows.get(index);
    const q0 = old?.total ?? 0;
    const q1 = now?.total ?? 0;
    const p0 = oldPrices.get(index) ?? null;
    const p1 = newPrices.get(index) ?? null;
    const v0 = old ? old.valueUsd : 0;
    const v1 = now ? now.valueUsd : 0;
    let quantityEffectUsd: number | null = null;
    let priceEffectUsd: number | null = null;
    let valuationAvailabilityEffectUsd = 0;
    if (p0 !== null && p1 !== null) {
      quantityEffectUsd = (q1 - q0) * p1;
      priceEffectUsd = q0 * (p1 - p0);
    } else if (q0 === 0 && p1 !== null) {
      quantityEffectUsd = q1 * p1;
      priceEffectUsd = 0;
    } else if (q1 === 0 && p0 !== null) {
      quantityEffectUsd = -q0 * p0;
      priceEffectUsd = 0;
    }
    const totalChangeUsd = (v1 ?? 0) - (v0 ?? 0);
    if (quantityEffectUsd === null) valuationAvailabilityEffectUsd = totalChangeUsd;
    if (q0 === q1 && v0 === v1 && p0 === p1) continue;
    changes.push({
      token: now?.token ?? old!.token, tokenIndex: index,
      previousTotal: q0, currentTotal: q1, quantityChange: q1 - q0,
      previousPriceUsd: p0, currentPriceUsd: p1,
      previousValueUsd: v0, currentValueUsd: v1,
      quantityEffectUsd, priceEffectUsd, valuationAvailabilityEffectUsd, totalChangeUsd,
    });
  }
  changes.sort((x, y) => Math.abs(y.totalChangeUsd) - Math.abs(x.totalChangeUsd) || x.tokenIndex - y.tokenIndex);
  return {
    previousCapturedAt: previous.capturedAt,
    currentCapturedAt: current.capturedAt,
    previousValueUsd: oldReport.totalValueUsd,
    currentValueUsd: newReport.totalValueUsd,
    totalChangeUsd: newReport.totalValueUsd - oldReport.totalValueUsd,
    quantityEffectUsd: changes.reduce((s, c) => s + (c.quantityEffectUsd ?? 0), 0),
    priceEffectUsd: changes.reduce((s, c) => s + (c.priceEffectUsd ?? 0), 0),
    valuationAvailabilityEffectUsd: changes.reduce((s, c) => s + c.valuationAvailabilityEffectUsd, 0),
    changes,
  };
}
