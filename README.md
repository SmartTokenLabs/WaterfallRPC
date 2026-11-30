# Waterfall RPC

[![npm version](https://badge.fury.io/js/%40smarttokenlabs%2Fwaterfall-rpc.svg)](https://badge.fury.io/js/%40smarttokenlabs%2Fwaterfall-rpc)

A universal RPC provider with waterfall fallback mechanism for Ethereum networks. This library automatically fetches and manages RPC endpoints from [Chainlist](https://chainlist.org) (https://github.com/DefiLlama/chainlist), providing a reliable way to interact with various Ethereum networks.

## Features

- Compatibility with EthersJS and Viem
- Can be used for web based wallets
- Automatically fetches and caches calibrated RPC rankings (full catalog by default) with Chainlist fallback
- Implements a waterfall fallback mechanism for reliable RPC access
- Supports all Ethereum networks listed on Chainlist
- Automatic RPC endpoint health checking
- Weekly automatic updates of RPC endpoints
- Built-in progress display during RPC validation
- Customizable progress tracking

## Installation

```bash
npm install @smarttokenlabs/waterfall-rpc
```

## Usage

## EthersJS

### Basic Usage (with built-in progress display)

#### Display name of USDC

```typescript
import { WaterfallRpc } from "@smarttokenlabs/waterfall-rpc";
import { ethers } from "ethers";

const erc20Abi = [
    "function balanceOf(address owner) view returns (uint256 balance)",
    "function name() view returns (string)"
];

const usdcAddress = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const start = async () => {
    const provider = await WaterfallRpc.createProvider(1);
    const contract = new ethers.Contract(usdcAddress, erc20Abi, provider);

    const usdcName = await contract.name();
    console.log('USDC Name:', usdcName);
};

start();
```

#### Get blocknumber for Base Sepolia

```typescript
import { WaterfallRpc } from '@smarttokenlabs/waterfall-rpc';

// Create a provider for Base Sepolia (will show progress automatically)
const provider = await WaterfallRpc.createProvider(84532);

// Use the provider with ethers.js
const blockNumber = await provider.getBlockNumber();
console.log(`Current block number: ${blockNumber}`);
```

### Custom Progress Display

Note: Only shown when the library runs for the first time (per chain). This validates the RPCs given in chainlist.org as some have gone dark.

```typescript
import { WaterfallRpc, ProgressCallback } from '@smarttokenlabs/waterfall-rpc';

// Create a custom progress callback
const customProgress: ProgressCallback = (event) => {
    console.log(`Validating RPC ${event.current}/${event.total}: ${event.url}`);
    console.log(`Status: ${event.status}`);
};

// Create a provider with custom progress display
const provider = await WaterfallRpc.createProvider(84532, customProgress);
```

### Disable Progress Display

```typescript
import { WaterfallRpc } from '@smarttokenlabs/waterfall-rpc';

// Create a provider without progress display
const provider = await WaterfallRpc.createProvider(84532, () => {});
```

## Viem

```typescript
import { createWaterfallPublicClient } from '@smarttokenlabs/waterfall-rpc/viem';
import { mainnet } from 'viem/chains';
const client = await createWaterfallPublicClient(mainnet, {
  useWebCache: true, // in the browser, optional
});
const block = await client.getBlockNumber();
```

## Ranking feeds

**Standard users should keep the default:** the library seeds `.rpcdata` from the **full** calibrated rankings (`rpc-rankings.json`), covering the general multi-chain catalog.

### Main chains (optimisation mode)

`RankingFeed.MAIN_CHAINS` is an **opt-in optimisation** for callers who already know exactly which chains they need. It downloads a smaller cut-down chain list, which means a smaller download and a smaller `.rpcdata` cache. It is not selected automatically.

If you request a chain that is not in that cut-down list, the library **falls back to the full rankings** instead of failing.

```typescript
import { WaterfallRpc, RankingFeed } from '@smarttokenlabs/waterfall-rpc';

// Default (recommended): full rankings — use this unless you need the optimisation
const eth = await WaterfallRpc.createProvider(1);
const polygon = await WaterfallRpc.createProvider(137); // shared full catalog

// Opt-in optimisation: smaller main-chains list (space-efficient .rpcdata / download)
const mainOnly = await WaterfallRpc.createProvider(1, undefined, {
  rankingFeed: RankingFeed.MAIN_CHAINS,
});
// Chains outside that list still work: the library falls back to the full rankings.

// Deprecated alias — still works when passed explicitly:
const legacy = await WaterfallRpc.createProvider(1, undefined, {
  rankingFeed: RankingFeed.OPK, // same as MAIN_CHAINS
});
```

| Option | Meaning |
| --- | --- |
| `rankingFeed: RankingFeed.FULL` (default) | Full/general catalog — what standard users should use |
| `rankingFeed: RankingFeed.MAIN_CHAINS` | Optimisation mode: cut-down list for space efficiency; missing chains fall back to full |
| `rankingFeed: RankingFeed.OPK` / `'opk'` | **Deprecated** alias for `MAIN_CHAINS` |
| `catalogChainIdHint` | **Deprecated** — ignored for feed selection |

URL overrides use `rankingFeeds.mainChains` (prefer this over deprecated `rankingFeeds.opk`).

## API Documentation

### WaterfallRpc

The main class that provides a reliable RPC connection with fallback support.

#### Static Methods

- `createProvider(chainId: number, onProgress?: ProgressCallback, options?: WaterfallRpcOptions): Promise<WaterfallRpc>`
  - Creates a new provider instance for the specified chain ID
  - Automatically checks and filters working RPC endpoints
  - Shows a progress bar by default
  - Optional custom progress callback and options (`rankingFeed`, `storage`, …)

#### Types

```typescript
interface ProgressEvent {
    current: number;    // Current RPC being checked (1-based)
    total: number;      // Total number of RPCs to check
    url: string;        // URL of the RPC being checked
    status: 'checking' | 'success' | 'failed';  // Current status of the check
}

type ProgressCallback = (event: ProgressEvent) => void;

const RankingFeed = {
  FULL: 'full',
  MAIN_CHAINS: 'mainChains',
  OPK: 'opk', // deprecated
} as const;
```

#### Instance Methods

- All standard ethers.js provider methods are available
- The provider automatically handles RPC failures and retries with different endpoints

## License

MIT
