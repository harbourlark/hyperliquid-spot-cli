export type SpotMarketSort = 'volume' | 'mcap' | 'change' | 'price';

export interface SpotMarketRow {
  pair: string;
  coin: string;
  base: string;
  quote: string;
  tokenId: string;
  baseTokenIndex: number;
  quoteTokenIndex: number;
  szDecimals: number;
  isCanonical: boolean;
  markPx: number;
  midPx: number | null;
  prevDayPx: number;
  change24hPct: number | null;
  dayNtlVlm: number;
  dayBaseVlm: number;
  circulatingSupply: number;
  totalSupply: number;
  marketCapUsd: number;
  fdvUsd: number;
  evmAddress: string | null;
}

export interface SpotMarketsOptions {
  sort?: SpotMarketSort;
  limit?: number;
  search?: string;
  quote?: string;
  minVolume?: number;
}

export interface SpotTokenReport {
  name: string;
  fullName: string | null;
  tokenId: string;
  index: number;
  szDecimals: number;
  weiDecimals: number;
  isCanonical: boolean;
  evmAddress: string | null;
  markPx: number;
  midPx: number | null;
  prevDayPx: number;
  change24hPct: number | null;
  maxSupply: number;
  totalSupply: number;
  circulatingSupply: number;
  futureEmissions: number;
  marketCapUsd: number;
  fdvUsd: number;
  deployer: string | null;
  deployTime: string | null;
  deployGas: string | null;
  seededUsdc: number;
  nonCirculatingAccountCount: number;
  pairs: SpotMarketRow[];
}

export interface AuctionWindow {
  kind: 'token-deploy' | 'pair-deploy';
  status: 'active' | 'upcoming' | 'completed';
  startTimeIso: string;
  endTimeIso: string;
  durationSeconds: number;
  remainingSeconds: number;
  startGas: string;
  currentGas: string | null;
  endGas: string | null;
}

export interface SpotAuctionReport {
  network: 'mainnet' | 'testnet';
  checkedAtIso: string;
  tokenDeployAuction: AuctionWindow;
  pairDeployAuction: AuctionWindow;
}

export interface SpotBookLevel {
  price: number;
  size: number;
  orders: number;
  notionalUsd: number;
  cumulativeUsd: number;
}

export interface SpotTradeRow {
  timeIso: string;
  side: 'BUY' | 'SELL';
  price: number;
  size: number;
  notionalUsd: number;
  hash: string;
}

export interface SpotBookReport {
  pair: string;
  coin: string;
  bestBid: number | null;
  bestAsk: number | null;
  midPx: number | null;
  spreadUsd: number | null;
  spreadBps: number | null;
  bids: SpotBookLevel[];
  asks: SpotBookLevel[];
  recentTrades: SpotTradeRow[];
}

export interface WalletSpotBalanceRow {
  token: string;
  tokenIndex: number;
  total: number;
  hold: number;
  available: number;
  priceUsd: number;
  valueUsd: number;
  sharePct: number;
  entryNtlUsd: number;
}

export interface WalletSpotBalancesReport {
  address: string;
  network: 'mainnet' | 'testnet';
  totalValueUsd: number;
  tokenCount: number;
  balances: WalletSpotBalanceRow[];
}

export interface SpotOrderInput {
  side: 'buy' | 'sell';
  pair: string;
  size: string;
  type?: 'limit' | 'market';
  price?: string;
  timeInForce?: 'GTC' | 'IOC';
  postOnly?: boolean;
  maxSlippage?: number;
  live?: boolean;
}

export interface SpotOrderPlan {
  mode: 'dry-run' | 'live';
  network: 'mainnet' | 'testnet';
  pair: string;
  coin: string;
  side: 'buy' | 'sell';
  orderType: 'limit' | 'market';
  size: string;
  limitPrice: string | null;
  referencePrice: number;
  estimatedNotionalUsd: number;
  estimatedFeeUsd: number;
  timeInForce?: 'GTC' | 'IOC';
  postOnly?: boolean;
  maxSlippage?: number;
  sdkMethod: 'submitLimitOrder' | 'submitMarketOrder';
  payload: Record<string, unknown>;
}

export interface SpotTransferInput {
  direction: 'to-perp' | 'to-spot' | 'send';
  amount: string;
  token?: string;
  destination?: string;
  live?: boolean;
}

export interface SpotTransferPlan {
  mode: 'dry-run' | 'live';
  network: 'mainnet' | 'testnet';
  direction: 'to-perp' | 'to-spot' | 'send';
  amount: string;
  token: string;
  destination?: string;
  sdkMethod: 'transferUsdBetweenSpotAndPerp' | 'sendSpotAsset';
  payload: Record<string, unknown>;
}

export interface SpotWatchUpdate {
  kind: 'book' | 'trade';
  timeIso: string;
  pair: string;
  coin: string;
  bestBid?: number;
  bestAsk?: number;
  midPx?: number;
  spreadBps?: number;
  side?: 'BUY' | 'SELL';
  price?: number;
  size?: number;
  notionalUsd?: number;
}
