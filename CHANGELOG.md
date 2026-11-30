# Changelog

All notable changes to this project will be documented in this file.

## [0.10.0] - 2026-11-30

### Changed

- **Default rankings feed is now always the full/general `rpc-rankings` catalog.** Standard users should use this default; callers no longer select the smaller list based on chain id.
- Renamed the former OPK feed to **main chains**, documented as an **optimisation mode**: a smaller cut-down chain list for space efficiency (smaller download / `.rpcdata`), intended for users who know exactly which chains they need.
  - `RankingFeed.MAIN_CHAINS` / `'mainChains'`
  - `WATERFALL_DEFAULT_RANKING_FEEDS.mainChains` (URL still points at `opk-rankings.json`)
- Persisted `.rpcdata` catalogs now record `rankingFeed: 'full' | 'mainChains'` so a cut-down seed cannot silently poison later lookups for other chains.

### Added

- `RankingFeed` (`FULL`, `MAIN_CHAINS`, deprecated `OPK`) and `WaterfallRpcOptions.rankingFeed` for explicit feed selection (default `RankingFeed.FULL`).
- Automatic **fallback to the full rankings** when a requested chain is outside the main-chains list (or the catalog is incomplete), instead of throwing `No RPC configuration found for chainId …`.

### Deprecated

- `RankingFeed.OPK` and `rankingFeed: 'opk'` — still work as an explicit opt-in to the main-chains optimisation; prefer `RankingFeed.MAIN_CHAINS`.
- `WATERFALL_DEFAULT_RANKING_FEEDS.opk` — same URL as `mainChains`; prefer overriding `mainChains`.
- `catalogChainIdHint` — **ignored** for feed selection (no longer switches to the cut-down list). Kept for type compatibility only.

### Fixed

- Creating a provider for Ethereum/Base (former OPK chain ids) no longer seeds `.rpcdata` with only the cut-down list, which previously caused later lookups (e.g. Polygon `137`) to fail with `No RPC configuration found for chainId 137`.

## [0.9.8] - 2026-05-07

### Added

- `UniversalRpc.scheduleCatalogRefreshIfStale()` — checks whether the persisted RPC catalog is past its refresh interval and, if so, starts a deduplicated background download without blocking the caller.
- Unit tests for catalog caching with **ethers** (`WaterfallRpc.createProvider`) and **viem** (`createWaterfallTransport`), with shared fixtures under `tests/rpc-cache.fixtures.ts`.

### Changed

- Optimisation: When a cache file already exists, `UniversalRpc.getInstance()` loads it immediately and returns; stale catalogs refresh in the **background** instead of awaiting a full network merge at startup. If there is no cache yet, behavior is unchanged (still awaits the initial download).
- `needUpdate()` reads from in-memory `cachedData` when available before hitting storage.
- After a **successful** JSON-RPC response, **ethers** `WaterfallRpc` and the **viem** waterfall transport call `scheduleCatalogRefreshIfStale()` so periodic catalog updates are considered without slowing reads.

### Fixed

- Waterfall failover no longer stops on every `CALL_EXCEPTION` (ethers) or JSON-RPC **execution reverted** (viem code `3`) when the error has **no** concrete revert payload (`data` missing or not hex-encoded revert bytes). Those responses are treated as flaky endpoints and the next RPC is tried; **real** on-chain reverts (non-empty `data` including at least a 4-byte selector) still abort failover immediately.
