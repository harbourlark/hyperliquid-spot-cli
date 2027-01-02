# hyperliquid-spot-cli

TypeScript CLI and library for Hyperliquid spot tokens, market cap, live tickers, spot liquidity scans, slippage estimates, HIP-1 and HIP-2 deploy auctions, L2 order books, wallet spot balances, WebSocket streams, and guarded spot orders. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

![Hyperliquid Spot CLI live terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-spot-cli/main/assets/demo.gif)

All market data, token supply, auction, order book, wallet balance, and WebSocket commands run without API keys or private keys on both mainnet and testnet. Order placement and spot transfers default to dry-run mode and require an explicit `--live` flag plus `HYPERLIQUID_PRIVATE_KEY`.

## What you can do with `hl-spot`

- **Spot markets and tickers (`markets`)**: rank all Hyperliquid spot pairs by 24h notional volume, circulating market cap, 24h price change, or mid price, with quote filtering (`--quote USDC`), search (`--search HYPE`), and volume thresholds (`--min-vol 100000`).
- **Spot liquidity scan (`scan`)**: rank and filter Hyperliquid spot pairs by 24h notional volume, 24h price change (gainers and losers), and live L2 order book liquidity, with spread in basis points, depth within a band around the mid price (`--depth-bps`), and bid/ask imbalance via `--book`, `--max-spread-bps`, and `--min-depth-usd`.
- **Slippage estimates (`slippage`)**: walk the live spot L2 book for a buy or sell size in quote notional (`--size-usd`) or base quantity (`--size`) to see the VWAP, mid price, slippage in basis points, worst fill price, L2 levels consumed, and whether the visible depth covers the order.
- **Structured exports (`--out`, `--format`)**: save `markets`, `scan`, and `slippage` results as CSV, JSON, or JSONL files for spreadsheets, notebooks, and trading pipelines.
- **Token analytics (`token`)**: inspect any HIP-1 or HIP-2 spot token by symbol, index, or `tokenId` for circulating supply, total supply, max supply, market cap, FDV, HyperEVM contract link, deploy metadata, and active spot pairs.
- **HIP-1 and spot pair auctions (`auction`)**: check live Dutch auction gas prices, start and end times, and remaining window duration for both token deployments and spot pair deployments.
- **Spot order book and trades (`book`)**: view L2 bid and ask depth, cumulative USD liquidity, spread in basis points, and recent spot fills for any pair (`HYPE/USDC`, `PURR/USDC`, `@107`).
- **Historical spot candles (`candles`):** download, resample and export OHLCV data, calculate SMA and RSI, find gaps, and maintain an incremental local archive.
- **Wallet spot balances (`balances`)**: read any 0x address's spot holdings with live USD valuation, available vs in-order quantities, and portfolio share.
- **Wallet spot activity (`fills`, `orders`)**: read paginated public spot trade history and open spot orders, with per-pair summaries, filters and CSV, JSON or JSONL exports.
- **Live WebSocket feed (`watch`)**: stream real-time L2 top-of-book updates and spot trades over `WebsocketClient`, with clean NDJSON output via `--json`.
- **Guarded spot orders and transfers (`order`, `transfer`)**: preview exact `@siebly/hyperliquid-api` payloads, size rounding (`szDecimals`), notional value, and estimated spot fees in dry-run mode before passing `--live`.

## Quick start

Requires Node.js 20 or later.

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-spot-cli --help

# Or install globally, which adds the hl-spot command
npm install -g hyperliquid-spot-cli
hl-spot --help
```

Or from a clone of this repository:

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

## Spot liquidity scan

`scan` ranks Hyperliquid spot pairs and, with `--book`, adds live L2 order book liquidity from `RestClient.getOrderBook()`. Spot pairs are requested by their wire coin name from `spotMeta` (for example `@107` for `HYPE/USDC`), so every pair resolves to the correct book. Passing `--max-spread-bps`, `--min-depth-usd`, `--sort spread`, or `--sort depth` turns on book enrichment automatically. Books are fetched for the top candidates by 24h volume, up to `--book-limit` pairs (default 60).

```bash
# Top spot pairs with live spread, depth within 50 bps of mid, and imbalance
node dist/cli.js scan --book --limit 8

# Tight, deep spot markets: spread at or below 5 bps and at least $50K depth within 50 bps
node dist/cli.js scan --min-vol 100000 --book --max-spread-bps 5 --min-depth-usd 50000 --sort spread --limit 8

# Top 24h gainers among spot pairs with at least $250K of 24h volume
node dist/cli.js scan --sort change --min-vol 250000 --limit 5

# Top 24h losers, and pairs whose 24h change is between -10% and -2%
node dist/cli.js scan --sort losers --min-vol 100000 --limit 10
node dist/cli.js scan --max-change -2 --min-change=-10 --min-vol 100000

# Deepest books across the top 120 pairs by volume, using a 25 bps depth band
node dist/cli.js scan --sort depth --book-limit 120 --depth-bps 25 --limit 10
```

Depth is the bid plus ask notional within `--depth-bps` of the book mid price. Imbalance is the bid share minus the ask share of that depth, from -1 (all asks) to +1 (all bids). A `*` after the depth marks pairs where the 20 visible L2 levels end inside the band, so the depth shown may be understated.

```text
$ node dist/cli.js scan --book --limit 8
Hyperliquid Spot Scan (mainnet) | sorted by volume | matched 60 | showing 8 | L2 books checked: 60 | depth band: 50 bps

Pair       Coin       Price   24h %  24h Vol  Spread bps  Depth 50bps  Imbalance
---------  -----  ---------  ------  -------  ----------  -----------  ---------
HYPE/USDC  @107     65.6905  -1.16%  $28.20M        1.98    $169.52K*      -0.79
UBTC/USDC  @142   45,396.50  +0.44%  $25.27M        0.66    $929.61K*      -0.11
UETH/USDC  @151    1,467.95  -1.74%  $13.15M        2.04    $853.13K*      +0.19
USOL/USDC  @156     57.3665  -1.07%   $4.17M        2.44    $233.12K*      +0.10
HXMR/USDC  @1193    366.525  +0.43%   $4.14M        8.73     $97.41K*      +0.40
UZEC/USDC  @272      611.69  -5.51%   $2.42M        0.33    $195.55K*      +0.50
XMR2/USDC  @1189      366.8  +0.31%   $2.28M       52.89      $29.44K      +0.71
KNTQ/USDC  @334    0.201105  -2.43%   $1.29M        7.46      $27.36K      +0.08

* The visible 20 L2 levels end inside the depth band, so depth may be understated.

Imbalance ranges from -1 (all asks) to +1 (all bids) within the depth band.
```

```text
$ node dist/cli.js scan --min-vol 100000 --book --max-spread-bps 5 --min-depth-usd 50000 --sort spread --limit 8
Hyperliquid Spot Scan (mainnet) | sorted by spread | matched 7 | showing 7 | L2 books checked: 18 | depth band: 50 bps

Pair        Coin      Price   24h %   24h Vol  Spread bps  Depth 50bps  Imbalance
----------  ----  ---------  ------  --------  ----------  -----------  ---------
UBTC/USDC   @142  45,393.50  +0.43%   $25.27M        0.22    $927.11K*      -0.16
HYPE/USDC   @107    65.6855  -1.17%   $28.21M        0.46    $142.83K*      -0.63
UETH/USDC   @151   1,468.45  -1.71%   $13.15M        0.68    $888.68K*      +0.03
USDT0/USDC  @166    0.99919  -0.00%  $910.79K        1.00    $468.65K*      +0.09
UPUMP/USDC  @188   0.002611  -4.98%  $262.73K        1.91     $87.52K*      +0.05
USOL/USDC   @156    57.3735  -1.06%    $4.17M        3.31    $198.92K*      +0.03
UZEC/USDC   @272     611.61  -5.54%    $2.42M        4.74    $228.80K*      +0.39

* The visible 20 L2 levels end inside the depth band, so depth may be understated.

Imbalance ranges from -1 (all asks) to +1 (all bids) within the depth band.
```

```text
$ node dist/cli.js scan --sort change --min-vol 250000 --limit 5
Hyperliquid Spot Scan (mainnet) | sorted by change | matched 16 | showing 5

Pair       Coin       Price    24h %   24h Vol  Market Cap       FDV
---------  -----  ---------  -------  --------  ----------  --------
TBC/USDC   @1059      2.783  +18.14%  $270.58K    $395.19M  $395.19M
SEDA/USDC  @256    0.011176   +0.83%  $475.53K      $2.06B    $2.06B
UBTC/USDC  @142   45,391.50   +0.43%   $25.27M    $953.22B  $953.22B
HXMR/USDC  @1193     366.49   +0.42%    $4.14M      $7.33B    $7.33B
XMR2/USDC  @1189      366.8   +0.31%    $2.28M      $7.34B    $7.34B
```

## Spot slippage estimates

`slippage` simulates a market buy (walking asks) or market sell (walking bids) against the live L2 book and reports the volume weighted average price, slippage against the mid price, impact against the best price on the same side, the estimated slippage cost, the number of visible L2 levels consumed, and whether the visible depth covers the full order. It is read-only and never places orders.

```bash
# Buy 25,000 USDC of HYPE and show each L2 level consumed
node dist/cli.js slippage buy HYPE/USDC --size-usd 25000 --levels

# Sell 200,000 PURR, using the wire coin name or the pair name
node dist/cli.js slippage sell PURR/USDC --size 200000
node dist/cli.js slippage sell @107 --size 500
```

```text
$ node dist/cli.js slippage buy HYPE/USDC --size-usd 25000 --levels
Hyperliquid Spot Slippage Estimate: BUY 25.00K USDC of HYPE/USDC (@107) [mainnet]
Book snapshot: 2026-12-22 10:13:34 UTC

Metric                                                Value
--------------------------  -------------------------------
Best bid / best ask                          65.67 / 65.684
Mid price                                            65.677
VWAP                                                 65.684
Worst fill price                                     65.684
Slippage vs mid                                    1.07 bps
Impact vs best ask                                 0.00 bps
Slippage cost vs mid                            2.6643 USDC
Filled                      380.610194 HYPE for 25.00K USDC
L2 levels consumed                          1 of 20 visible
Visible ask depth                 2.39K HYPE (157.12K USDC)
Visible depth covers order                              yes

Levels consumed:
#   Price        Size  Notional USDC  Level used
-  ------  ----------  -------------  ----------
1  65.684  380.610194         25.00K       65.1%
```

```text
$ node dist/cli.js slippage sell PURR/USDC --size 200000
Hyperliquid Spot Slippage Estimate: SELL 200.00K PURR of PURR/USDC (PURR/USDC) [mainnet]
Book snapshot: 2026-12-22 10:13:36 UTC

Metric                                           Value
--------------------------  --------------------------
Best bid / best ask                0.070986 / 0.071046
Mid price                                     0.071016
VWAP                                           0.07062
Worst fill price                              0.070481
Slippage vs mid                              55.69 bps
Impact vs best bid                           51.49 bps
Slippage cost vs mid                      10.4715 USDC
Filled                      26.48K PURR for 1.87K USDC
L2 levels consumed                    20 of 20 visible
Visible bid depth             26.48K PURR (1.87K USDC)
Visible depth covers order                          no
Unfilled                                  173.52K PURR
```

## Combined spot portfolio across wallets

`portfolio` combines public spot balances from several wallets into one report. Add `--subaccounts` to include the subaccounts of each address. Wallets are grouped by address, so a wallet listed twice or supplied alongside its master account is counted once. You can supply up to 50 addresses, or up to 1,000 accounts including discovered subaccounts.

```bash
hl-spot portfolio 0x1111111111111111111111111111111111111111 0x2222222222222222222222222222222222222222 --subaccounts --save snapshots/before.json

# One address per line; lines starting with # are ignored
hl-spot portfolio --wallets-file wallets.txt --view wallets --out wallets.csv

# Read a saved snapshot offline
hl-spot portfolio --input snapshots/before.json --token HYPE,USDC --json

# Fetch current balances and compare with the saved snapshot
hl-spot portfolio 0x1111111111111111111111111111111111111111 0x2222222222222222222222222222222222222222 --subaccounts --compare snapshots/before.json --save snapshots/after.json

# Compare two saved snapshots offline
hl-spot portfolio --input snapshots/after.json --compare snapshots/before.json --out changes.csv
```

USDC is valued at 1 USD. Other tokens use the midpoint of a spot pair, falling back to its mark price when there is no midpoint. The command follows the shortest chain of pairs to USDC in either direction and chooses the pair with the highest traded value when several routes have the same length. A token without a route to USDC remains in the report with a null value and is excluded from the USD totals.

Tokens are matched by their Hyperliquid token index, including when two tokens share a name. Negative balances reported for portfolio margin accounts are retained. Available quantity is calculated separately for each wallet as the balance minus the held amount, with a minimum of zero. Each snapshot fetches one market-data response; wallet requests still happen at slightly different times, and discovered subaccount balances come from the subaccounts response.

`--token` accepts comma-separated names or token indices. `--limit` affects only the table; `--json` output and CSV and JSONL exports contain all matching rows, and CSV and JSONL use the selected `--view`. Saved snapshots always contain the complete portfolio, regardless of the token filter. `--save` refuses to overwrite an existing file.

Comparisons require the same network and the same set of wallets. When both snapshots have a price, the quantity effect uses the later price and the price effect applies the price difference to the earlier quantity. If a token gains or loses its price while held, that change is reported separately. A transfer between two included wallets cancels out in the combined quantity. These changes describe differences between snapshots and do not classify trades or transfers.

From TypeScript, use `fetchSpotPortfolioSnapshot()`, `buildSpotPortfolioReport()` and `compareSpotPortfolios()`. They call [Siebly's Hyperliquid SDK](https://docs.siebly.com/hyperliquid/) through `getSpotBalances()`, `getSpotAssetContexts()` and `getSubAccounts()`. No API key is required for these public reads.

## Wallet spot trade history and open orders

`fills` and `orders` read any public Hyperliquid wallet address without a private key. They resolve internal spot identifiers such as `@107` to readable pairs such as `HYPE/USDC` and exclude perpetual, HIP-3 and outcome markets.

```bash
# Spot fills from the last 24 hours, newest first
node dist/cli.js fills 0xfefefefefefefefefefefefefefefefefefefefe

# Per-pair bought and sold quantities, average prices and net quote cash flow
node dist/cli.js fills 0xfefefefefefefefefefefefefefefefefefefefe --hours 168 --view summary

# Export all matching HYPE spot fills in a UTC date range
node dist/cli.js fills 0xfefefefefefefefefefefefefefefefefefefefe --pair HYPE --from 2026-12-01 --to 2026-12-02 --out hype-fills.csv

# Open spot sell orders, including attached child orders
node dist/cli.js orders 0xfefefefefefefefefefefefefefefefefefefefe --side sell

# Summarise open spot orders per pair as JSON
node dist/cli.js orders 0xfefefefefefefefefefefefefefefefefefefefe --pair HYPE/USDC,PURR/USDC --view summary --json
```

A bare token passed to `--pair` selects every spot pair with that base token. Add `--side buy|sell` or `--min-notional <amount>` to filter either command. Time bounds are inclusive. Use `--max-pages` (1 to 10, default 5) to change how many pages of fills are retrieved; pagination overlaps the last timestamp and deduplicates fills.

All notionals are gross values in each pair's quote token. `netQuoteCashFlow` is the value sold minus the value bought over the retrieved fills. It does not include transfers or changes to balances outside that range.

`--limit` changes only the number of detail rows displayed. Exports write every matching row, and `--view summary` applies to both the display and the export. JSON exports preserve the report metadata, including whether the history is complete. CSV and JSONL export individual rows.

The `fills` command reads from the start of the requested range. If it reaches the page limit, the JSON report sets `complete` to `false` and the CLI prints a warning to stderr. Narrow the range to retrieve the rest. Hyperliquid only retains a wallet's 10,000 most recent fills, so even a completed request covers only retained history.

## Historical spot candles

Download public OHLCV candles for Hyperliquid spot markets without an API key. Use a readable pair such as `HYPE/USDC`; the CLI resolves it to the exchange's spot identifier (`@107`), so you get spot data rather than the perpetual market with the same name.

```bash
# Latest hourly candles
hl-spot candles HYPE/USDC --interval 1h --count 24

# Daily candles for a UTC date range, exported for charting
hl-spot candles PURR/USDC --interval 1d --from 2026-12-01 --to 2026-12-31 --closed-only --out purr-daily.csv

# Combine hourly candles into six-hour UTC buckets and add a 14-period SMA and RSI
hl-spot candles HYPE/USDC --interval 1h --count 240 --aggregate 6h --indicators 14 --out hype-6h.jsonl

# Keep a local archive and update it incrementally
hl-spot candles HYPE/USDC --interval 5m --count 500 --archive data/hype-5m.json

# Read the saved archive without a network connection
hl-spot candles HYPE/USDC --interval 5m --archive data/hype-5m.json --offline --view summary

# Inspect intervals with no returned candles
hl-spot candles HYPE/USDC --interval 1h --count 168 --view gaps
```

Both ends of a time range are inclusive. The report includes every returned candle that overlaps the range, so the first candle can start slightly before `--from`, and a date given as `--to` means midnight UTC at the start of that date. Timestamps must be `YYYY-MM-DD`, ISO timestamps with a timezone, or Unix milliseconds.

Hyperliquid retains a limited number of recent candles for each interval, usually the latest 5,000. The CLI pages backwards when the exchange has more data available. Saving to `--archive` preserves previously downloaded candles after the exchange removes them, if you synchronise the archive regularly enough. Later runs download only earlier uncovered data and refresh the newest candles, replacing candles that were previously open. Archives are written atomically and are tied to one spot pair, interval and network. The first candle included when extending an archive backwards may extend its stored coverage by one interval.

Resampling groups candles into UTC buckets; weekly buckets start on Monday. The target duration must be a larger whole multiple of a fixed source interval. Monthly candles are available with `--interval 1M` but cannot be resampled. A resampled candle is marked `partial` when it is still open, extends beyond the requested range, or lacks some source intervals. Missing intervals are reported as gaps between returned source candles and are never filled with invented prices. `--closed-only` excludes candles that are still open.

The summary includes a volume-weighted typical price, calculated from each candle's high, low and close, and the maximum drawdown between closing prices (starting from the first opening price). SMA and RSI are calculated only from the candles in the requested report; RSI uses Wilder's smoothing. `--limit` affects only the displayed detail rows, while `--out` exports every matching row.

## Structured exports

Add `--out <file>` to `markets`, `scan`, `candles`, `fills`, `orders`, or `slippage` to write results to a file. The format comes from `--format csv|json|jsonl`, otherwise from the file extension, otherwise JSON.

```bash
node dist/cli.js scan --book --limit 3 --out spot-liquidity.csv
node dist/cli.js markets --limit 50 --out spot-markets.jsonl
node dist/cli.js slippage buy HYPE/USDC --size-usd 10000 --out slippage.json
```

```text
$ node dist/cli.js scan --book --limit 3 --out spot-liquidity.csv
Hyperliquid Spot Scan (mainnet) | sorted by volume | matched 60 | showing 3 | L2 books checked: 60 | depth band: 50 bps

Pair       Coin      Price   24h %  24h Vol  Spread bps  Depth 50bps  Imbalance
---------  ----  ---------  ------  -------  ----------  -----------  ---------
HYPE/USDC  @107    65.6455  -1.22%  $28.21M        0.46    $174.08K*      -0.83
UBTC/USDC  @142  45,378.50  +0.40%  $25.27M        1.10    $968.35K*      -0.27
UETH/USDC  @151   1,467.80  -1.74%  $13.15M        2.73    $852.21K*      +0.12

* The visible 20 L2 levels end inside the depth band, so depth may be understated.

Imbalance ranges from -1 (all asks) to +1 (all bids) within the depth band.

Exported 3 row(s) to spot-liquidity.csv

$ cat spot-liquidity.csv
pair,coin,base,quote,price,markPx,midPx,change24hPct,dayNtlVlm,marketCapUsd,fdvUsd,bestBidPx,bestAskPx,spreadBps,depthBandBps,bidDepthUsd,askDepthUsd,depthUsd,imbalance,bandTruncated
HYPE/USDC,@107,HYPE,USDC,65.6455,65.652,65.6455,-1.2202,28207716.11527005,19724132429.759243,65549060007.76608,65.641,65.644,0.457,50,14415,159667.73,174082.73,-0.8344,true
UBTC/USDC,@142,UBTC,USDC,45378.5,45379,45378.5,0.3982,25273750.827809997,952948499843.7775,952948499843.7786,45376,45381,1.1018,50,353580.4,614771.65,968352.04,-0.2697,true
UETH/USDC,@151,UETH,USDC,1467.8,1467.9,1467.8,-1.7404,13149326.19485,146779999947.89236,146779999953.09375,1467.6,1468,2.7252,50,477734.22,374477.36,852211.58,0.1212,true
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
  scanSpotMarkets,
  estimateSpotSlippage,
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

// Spot pairs with tight spreads and deep books
const liquid = await scanSpotMarkets(client, {
  minVolume: 100000,
  book: true,
  maxSpreadBps: 5,
  minDepthUsd: 50000,
  sort: 'spread',
});

// Estimated slippage for a 25,000 USDC market buy of HYPE
const slip = await estimateSpotSlippage(client, { side: 'buy', pair: 'HYPE/USDC', sizeQuote: 25000 });
console.log(liquid.rows.length, slip.vwap, slip.slippageBps, slip.fullyFilled);
```

### Read wallet spot activity from TypeScript

```typescript
import { createRestClient, fetchWalletSpotFills, fetchWalletSpotOrders } from 'hyperliquid-spot-cli';

const client = createRestClient();
const address = '0xfefefefefefefefefefefefefefefefefefefefe';

const history = await fetchWalletSpotFills(client, address, { pair: 'HYPE/USDC' });
console.log(history.summary, history.complete);

const orders = await fetchWalletSpotOrders(client, address, { side: 'buy' });
console.log(orders.orders);
```

## Frequently raised questions

**How are spot pairs matched to their live prices and volumes?**
Hyperliquid returns `spotMetaAndAssetCtxs` where the asset context array can contain more entries than `meta.universe`. This library joins each universe entry to its context strictly by wire coin name (`ctx.coin === u.name`, such as `@107` for `HYPE/USDC` or `PURR/USDC`) rather than by array index.

**Do I need a private key or API key to inspect spot tokens and balances?**
No. `markets`, `scan`, `slippage`, `token`, `auction`, `book`, `balances`, `watch`, and dry-run `order` / `transfer` calls use public Hyperliquid endpoints through `@siebly/hyperliquid-api`.

**Can I use this with Hyperliquid testnet?**
Yes. Pass `--testnet` to any CLI command, or pass `{ testnet: true }` to `createRestClient` and `watchSpotPair`.

## SDK documentation and resources

- [Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly SDKs](https://siebly.com)

## Licence

MIT
