# hyperliquid-spot-cli

TypeScript CLI and library for Hyperliquid spot tokens, market cap, live tickers, HIP-1 and HIP-2 deploy auctions, L2 order books, wallet spot balances, WebSocket streams, and guarded spot orders. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

![Hyperliquid Spot CLI live terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-spot-cli/main/assets/demo.gif)

All market data, token supply, auction, order book, wallet balance, and WebSocket commands run without API keys or private keys on both mainnet and testnet. Order placement and spot transfers default to dry-run mode and require an explicit `--live` flag plus `HYPERLIQUID_PRIVATE_KEY`.

## What you can do with `hl-spot`

- **Spot markets and tickers (`markets`)**: rank all Hyperliquid spot pairs by 24h notional volume, circulating market cap, 24h price change, or mid price, with quote filtering (`--quote USDC`), search (`--search HYPE`), and volume thresholds (`--min-vol 100000`).
- **Token analytics (`token`)**: inspect any HIP-1 or HIP-2 spot token by symbol, index, or `tokenId` for circulating supply, total supply, max supply, market cap, FDV, HyperEVM contract link, deploy metadata, and active spot pairs.
- **HIP-1 and spot pair auctions (`auction`)**: check live Dutch auction gas prices, start and end times, and remaining window duration for both token deployments and spot pair deployments.
- **Spot order book and trades (`book`)**: view L2 bid and ask depth, cumulative USD liquidity, spread in basis points, and recent spot fills for any pair (`HYPE/USDC`, `PURR/USDC`, `@107`).
- **Wallet spot balances (`balances`)**: read any 0x address's spot holdings with live USD valuation, available vs in-order quantities, and portfolio share.
- **Live WebSocket feed (`watch`)**: stream real-time L2 top-of-book updates and spot trades over `WebsocketClient`, with clean NDJSON output via `--json`.
- **Guarded spot orders and transfers (`order`, `transfer`)**: preview exact `@siebly/hyperliquid-api` payloads, size rounding (`szDecimals`), notional value, and estimated spot fees in dry-run mode before passing `--live`.

## Quick start

Requires Node.js 20 or later.

```bash
git clone https://github.com/harbourlark/hyperliquid-spot-cli.git
cd hyperliquid-spot-cli
npm install
npm run build
```

Run any read-only command immediately:

```bash
# Top Hyperliquid spot markets by 24h volume
node dist/cli.js markets --limit 10

# Top active spot markets by market cap (minimum $100K 24h volume)
node dist/cli.js markets --sort mcap --min-vol 100000 --limit 10

# Inspect a spot token's supply, market cap, FDV, and pairs
node dist/cli.js token HYPE

# Live HIP-1 token deploy and spot pair deploy Dutch auctions
node dist/cli.js auction

# L2 order book and recent trades for HYPE/USDC
node dist/cli.js book HYPE/USDC --depth 8 --trades 5

# Zero-API-key wallet spot token balances valued in USD
node dist/cli.js balances 0xfefefefefefefefefefefefefefefefefefefefe

# Stream live L2 book and trade prints over WebSocket
node dist/cli.js watch HYPE/USDC --duration 10

# Add --testnet to target Hyperliquid testnet, or --json for machine-readable output
node dist/cli.js markets --testnet --limit 5
node dist/cli.js token HYPE --json
```

## Guarded spot orders and transfers

Order and transfer commands run in **dry-run mode by default**. They fetch live spot pair metadata and top-of-book pricing, normalise sizes to the token's `szDecimals`, and print the exact SDK call without reading a private key.

```bash
# Dry-run a spot limit buy order on HYPE/USDC
node dist/cli.js order buy HYPE/USDC --size 2.5 --price 60

# Dry-run a spot market sell order
node dist/cli.js order sell HYPE/USDC --size 1 --type market --max-slippage 0.01

# Dry-run a USDC transfer between spot and perpetual accounts
node dist/cli.js transfer to-perp --amount 100
node dist/cli.js transfer to-spot --amount 100

# Dry-run a spot token transfer to another address
node dist/cli.js transfer send --token USDC --amount 25 --to 0x0000000000000000000000000000000000000001
```

To submit a live order or transfer, export `HYPERLIQUID_PRIVATE_KEY` (an API wallet key for orders, or main wallet key for transfers) and pass `--live`:

```bash
export HYPERLIQUID_PRIVATE_KEY="0x..."
node dist/cli.js order buy HYPE/USDC --size 1 --price 55 --testnet --live
```

## Example output

```text
$ node dist/cli.js markets --limit 5
Hyperliquid Spot Markets (mainnet) | sorted by volume | showing 5

Pair       Coin       Price   24h %  24h Vol  Market Cap       FDV
---------  -----  ---------  ------  -------  ----------  --------
UBTC/USDC  @142   46,363.50  -2.07%  $30.40M    $973.63B  $973.63B
HYPE/USDC  @107     65.8555  -0.29%  $18.06M     $19.79B   $65.76B
UETH/USDC  @151    1,531.50  -2.05%  $11.32M    $153.15B  $153.15B
UENA/USDC  @206    0.126285  -0.56%   $4.43M      $1.89B    $1.89B
USOL/USDC  @156      59.849  -0.79%   $4.26M     $29.92B   $29.92B
```

```text
$ node dist/cli.js token HYPE
Hyperliquid Spot Token: HYPE (Hyperliquid) [mainnet]
Token ID:     0x0d01dc56dcaaca66ad901c959b4011ec (index 150, canonical: no)
Price:        $65.8655 (24h: -0.27%)
Market Cap:   $19.79B  |  FDV: $65.87B
Supply:       300.49M circ / 998.54M total / 1.00B max
Deploy:       2024-11-29T06:45:52.532  |  Deployer: -  |  Seed USDC: $0.00
Emissions:    408.96M future emissions
```

## Library usage in TypeScript

Every CLI command is backed by typed functions exported from `src/index.ts`:

```ts
import {
  createRestClient,
  fetchSpotMarkets,
  fetchTokenReport,
  fetchSpotAuctions,
  fetchSpotBook,
  fetchWalletSpotBalances,
  planSpotOrder,
} from 'hyperliquid-spot-cli';

const client = createRestClient({ testnet: false });

const topMarkets = await fetchSpotMarkets(client, { sort: 'volume', limit: 10 });
const hype = await fetchTokenReport(client, 'HYPE');
const auctions = await fetchSpotAuctions(client);
const book = await fetchSpotBook(client, 'HYPE/USDC', { depth: 5, trades: 5 });
const plan = await planSpotOrder(client, {
  side: 'buy',
  pair: 'HYPE/USDC',
  size: '2.5',
  price: '60',
});
```

## Frequently raised questions

**How are spot pairs matched to their live prices and volumes?**
Hyperliquid returns `spotMetaAndAssetCtxs` where the asset context array can contain more entries than `meta.universe`. This library joins each universe entry to its context strictly by wire coin name (`ctx.coin === u.name`, such as `@107` for `HYPE/USDC` or `PURR/USDC`) rather than by array index.

**Do I need a private key or API key to inspect spot tokens and balances?**
No. `markets`, `token`, `auction`, `book`, `balances`, `watch`, and dry-run `order` / `transfer` calls use public Hyperliquid endpoints through `@siebly/hyperliquid-api`.

**Can I use this with Hyperliquid testnet?**
Yes. Pass `--testnet` to any CLI command, or pass `{ testnet: true }` to `createRestClient` and `watchSpotPair`.

## SDK documentation and resources

- [Hyperliquid TypeScript SDK Documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly SDKs](https://siebly.com)

## Licence

MIT
