// UniversalRPC loads RPC URLs from calibrated rankings (twice daily) when available:
// - full (default): https://pub-947f58bf7fb442f7a0d0686fcf757d76.r2.dev/rpc-rankings.json (all chains)
// - mainChains (optimisation mode, formerly OPK):
//   https://pub-947f58bf7fb442f7a0d0686fcf757d76.r2.dev/opk-rankings.json
// Standard users should keep the full feed. Main chains is an opt-in space optimisation
// (smaller download / .rpcdata) for callers who know which chains they need
// (`rankingFeed: RankingFeed.MAIN_CHAINS` or deprecated `'opk'`). Chains outside that list
// (or a legacy main-chains-only .rpcdata cache) fall back to the full rankings automatically.
// If rankings yield no chains, falls back to https://chainlist.org/rpcs.json.
// WaterfallRpc provides a working provider for a given chainId.
//
// Default cache: Node writes `.rpcdata` under cwd. For a browser wallet, pass
// `{ useWebCache: true }` or `{ storage: new LocalStorageRpcStorage() }`. Use the package
// `browser` field so `fs` is not pulled into client bundles. Rankings + chainlist need CORS.

import { ethers, isCallException, PerformActionRequest } from 'ethers';
import {
    BlockedRpcStore,
    LocalStorageRpcBlacklistStorage,
    MemoryRpcBlacklistStorage,
    type RpcBlacklistStorage,
} from './rpcBlacklist';
import { LocalStorageRpcStorage, MemoryRpcStorage, type RpcDataStorage } from './rpcCacheStorage';
import type { ProgressEvent, RPCConfig, RPCData, RpcCatalogRankingFeed } from './rpcDataTypes';
import { probeWorkingHttpsRpcUrls } from './rpcProbe';

/** Which rankings catalog seeds the RPC cache. Default is always {@link RankingFeed.FULL}. */
export const RankingFeed = {
    /** Full/general rpc-rankings (all chains). What standard users should use. */
    FULL: 'full',
    /**
     * Optimisation mode: smaller cut-down chain list for space efficiency
     * (smaller download / `.rpcdata`). Opt-in only; for callers who know which chains they need.
     * Chains outside the list fall back to the full rankings.
     */
    MAIN_CHAINS: 'mainChains',
    /**
     * @deprecated Use {@link RankingFeed.MAIN_CHAINS}. Kept so existing callers that pass `'opk'` keep working.
     */
    OPK: 'opk',
} as const;

export type RankingFeedId = (typeof RankingFeed)[keyof typeof RankingFeed];

export const WATERFALL_DEFAULT_RANKING_FEEDS = {
    /** Optimisation-mode cut-down rankings (remote file still named `opk-rankings.json`). */
    mainChains: 'https://pub-947f58bf7fb442f7a0d0686fcf757d76.r2.dev/opk-rankings.json',
    /**
     * @deprecated Use `mainChains`. Same URL; kept for callers that override `rankingFeeds.opk`.
     */
    opk: 'https://pub-947f58bf7fb442f7a0d0686fcf757d76.r2.dev/opk-rankings.json',
    rpc: 'https://pub-947f58bf7fb442f7a0d0686fcf757d76.r2.dev/rpc-rankings.json',
    chainlist: 'https://chainlist.org/rpcs.json',
} as const;

/** Chains present in the curated main-chains rankings (prefer that list when both feeds are loaded). */
const MAIN_CHAIN_IDS = new Set([1, 8453, 84532, 421613, 42161, 11155111]);

export type { ProgressEvent, RPCConfig, RPCData, RpcCatalogRankingFeed } from './rpcDataTypes';
export type WaterfallRpcOptions = {
    /**
     * When set, used as the RPC catalog cache. Overrides `useWebCache`.
     * For example `new LocalStorageRpcStorage()` or a custom IndexedDB adapter.
     */
    storage?: RpcDataStorage;
    /**
     * When set, used for the ISP/router blocked-RPC list (`.rpcblacklist` / localStorage).
     * Overrides the blacklist half of `useWebCache`.
     */
    blacklistStorage?: RpcBlacklistStorage;
    /**
     * Shared blocked-RPC store (tests / advanced). When set, skips creating a new store.
     */
    blockedRpcStore?: BlockedRpcStore;
    /**
     * Browser / extension: use `localStorage` (with in-memory fallback if unavailable).
     * Omit on Node backends so the default remains the `.rpcdata` file.
     */
    useWebCache?: boolean;
    /**
     * Override URLs for calibrated rankings + chainlist merge. Defaults match
     * {@link WATERFALL_DEFAULT_RANKING_FEEDS}. Prefer `mainChains` over deprecated `opk`.
     */
    rankingFeeds?: Partial<typeof WATERFALL_DEFAULT_RANKING_FEEDS>;
    /**
     * Which rankings feed seeds the catalog. Defaults to {@link RankingFeed.FULL}
     * (recommended for standard users).
     * Pass {@link RankingFeed.MAIN_CHAINS} (or deprecated {@link RankingFeed.OPK} / `'opk'`)
     * for the space-efficiency optimisation (smaller cut-down list / `.rpcdata`).
     * Chains outside that list fall back to the full rankings.
     */
    rankingFeed?: RankingFeedId;
    /**
     * @deprecated No longer selects the cut-down rankings feed. Ignored for feed selection.
     * Kept for type compatibility with older callers.
     */
    catalogChainIdHint?: number;
};
export {
    isBrowserLike,
    LocalStorageRpcStorage,
    MemoryRpcStorage,
    type RpcDataStorage,
} from './rpcCacheStorage';
export {
    BlockedRpcStore,
    LocalStorageRpcBlacklistStorage,
    MemoryRpcBlacklistStorage,
    extractBaseDomain,
    extractHostname,
    looksLikeRouterBlock,
    type RpcBlacklistData,
    type RpcBlacklistStorage,
} from './rpcBlacklist';

function resolveRpcStorage(options?: WaterfallRpcOptions): RpcDataStorage {
    if (options?.storage) {
        return options.storage;
    }
    if (options?.useWebCache) {
        try {
            return new LocalStorageRpcStorage();
        } catch {
            return new MemoryRpcStorage();
        }
    }
    // Default: Node — `.rpcdata` under cwd (not loaded in browser bundles that substitute the stub).
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- runtime-only `require` for Node; avoids bundling `fs` in browsers
    const { FilesystemRpcStorage } = require('./rpcCacheStorageNode') as typeof import('./rpcCacheStorageNode');
    return new FilesystemRpcStorage();
}

function resolveBlacklistStorage(options?: WaterfallRpcOptions): RpcBlacklistStorage {
    if (options?.blacklistStorage) {
        return options.blacklistStorage;
    }
    if (options?.useWebCache) {
        try {
            return new LocalStorageRpcBlacklistStorage();
        } catch {
            return new MemoryRpcBlacklistStorage();
        }
    }
    // Custom catalog storage (tests / embedded): keep blacklist in-memory unless overridden.
    if (options?.storage) {
        return new MemoryRpcBlacklistStorage();
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- runtime-only `require` for Node; avoids bundling `fs` in browsers
    const { FilesystemRpcBlacklistStorage } = require('./rpcCacheStorageNode') as typeof import('./rpcCacheStorageNode');
    return new FilesystemRpcBlacklistStorage();
}

/** Resolve or create the ISP/router blocked-RPC store for these options. */
export function resolveBlockedRpcStore(options?: WaterfallRpcOptions): BlockedRpcStore {
    if (options?.blockedRpcStore) {
        return options.blockedRpcStore;
    }
    const store = new BlockedRpcStore({ storage: resolveBlacklistStorage(options) });
    store.warmExternalIp();
    return store;
}

/** Normalize feed id: `'opk'` (deprecated) → main-chains mode; default is full. */
export function resolveRankingFeed(rankingFeed?: RankingFeedId): RpcCatalogRankingFeed {
    if (rankingFeed === RankingFeed.MAIN_CHAINS || rankingFeed === RankingFeed.OPK) {
        return 'mainChains';
    }
    return 'full';
}

function resolveMainChainsFeedUrl(feeds: typeof WATERFALL_DEFAULT_RANKING_FEEDS): string {
    // Prefer explicit mainChains override; fall back to deprecated `opk` override / default.
    if (feeds.mainChains && feeds.mainChains !== WATERFALL_DEFAULT_RANKING_FEEDS.mainChains) {
        return feeds.mainChains;
    }
    if (feeds.opk && feeds.opk !== WATERFALL_DEFAULT_RANKING_FEEDS.opk) {
        return feeds.opk;
    }
    return feeds.mainChains ?? feeds.opk;
}

type ProgressCallback = (event: ProgressEvent) => void;

/** True when ethers has a concrete revert payload (vs flaky nodes that surface `CALL_EXCEPTION` with no `data`). */
function callExceptionHasRevertData(error: unknown): boolean {
    if (!isCallException(error)) {
        return false;
    }
    const data = (error as { data?: string | null }).data;
    return typeof data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data);
}

/** Loads the RPC catalog for a chain, probes endpoints when needed, and returns working HTTPS URLs in ranked order. */
export async function loadWorkingRpcUrlsForChain(
    rpcManager: UniversalRpc,
    chainId: number,
    onProgress?: ProgressCallback
): Promise<string[]> {
    const rpcConfig = await rpcManager.ensureChainConfig(chainId);
    let urls = rpcConfig.rpcs.map((r) => r.url);
    if (!rpcConfig.checked) {
        urls = await probeWorkingHttpsRpcUrls(urls, onProgress);
        if (urls.length < rpcConfig.rpcs.length) {
            await rpcManager.updateWorkingProviders(chainId, urls);
        }
    }
    return urls;
}

function defaultProgressDisplay(event: ProgressEvent): void {
    const percentage = (event.current / event.total) * 100;
    const barLength = 20;
    const filledLength = Math.round((event.current / event.total) * barLength);
    const bar = '█'.repeat(filledLength) + '░'.repeat(barLength - filledLength);
    const line = `${bar} ${percentage.toFixed(1)}% | ${event.current}/${event.total} | ${event.url} | ${event.status}`;

    const stdout = typeof process !== 'undefined' ? process.stdout : undefined;
    if (stdout && typeof stdout.write === 'function') {
        stdout.write('\r\x1b[K');
        stdout.write(line);
        if (event.current === event.total) {
            stdout.write('\r\x1b[K\x1b[1A\x1b[K');
        }
        return;
    }

    if (event.current === event.total || event.status === 'failed') {
        console.debug('[WaterfallRpc]', line.trimEnd());
    }
}

export class UniversalRpc {
    private readonly storage: RpcDataStorage;
    private readonly rankingFeeds: typeof WATERFALL_DEFAULT_RANKING_FEEDS;
    /** Requested feed mode (mainChains may still expand to full on a chain miss). */
    private catalogFeed: RpcCatalogRankingFeed;
    private readonly updateInterval: number = 7 * 24 * 60 * 60 * 1000; // update every week
    private cachedData: RPCData | null = null;
    private catalogDownloadInFlight: Promise<void> | null = null;

    private constructor(
        storage: RpcDataStorage,
        rankingFeeds: typeof WATERFALL_DEFAULT_RANKING_FEEDS,
        catalogFeed: RpcCatalogRankingFeed
    ) {
        this.storage = storage;
        this.rankingFeeds = rankingFeeds;
        this.catalogFeed = catalogFeed;
    }

    public static async getInstance(options?: WaterfallRpcOptions): Promise<UniversalRpc> {
        const feeds = { ...WATERFALL_DEFAULT_RANKING_FEEDS, ...options?.rankingFeeds };
        const catalogFeed = resolveRankingFeed(options?.rankingFeed);
        const instance = new UniversalRpc(resolveRpcStorage(options), feeds, catalogFeed);
        await instance.init();
        return instance;
    }

    /** Feed mode currently used for catalog downloads (`full` after a main-chains miss fallback). */
    public getRankingFeed(): RpcCatalogRankingFeed {
        return this.catalogFeed;
    }

    private persist(data: RPCData): void {
        this.storage.write(data);
        this.cachedData = data;
    }

    private dedupeHttpsRpcs(rpcs: Array<{ url?: string }>): { url: string }[] {
        const seen = new Set<string>();
        const out: { url: string }[] = [];
        for (const r of rpcs) {
            const u = r.url;
            if (typeof u === 'string' && u.startsWith('https://') && !seen.has(u)) {
                seen.add(u);
                out.push({ url: u });
            }
        }
        return out;
    }

    /** main-chains / opk-rankings.json: `{ generatedAt, chains: [{ chainId, rpcs }] }` */
    private parseMainChainsRankingsPayload(data: unknown): Map<number, { url: string }[]> {
        const map = new Map<number, { url: string }[]>();
        if (!data || typeof data !== 'object' || !('chains' in data)) return map;
        const chains = (data as { chains: unknown }).chains;
        if (!Array.isArray(chains)) return map;
        for (const row of chains) {
            if (!row || typeof row !== 'object' || typeof (row as { chainId: unknown }).chainId !== 'number')
                continue;
            const rpcList = (row as { rpcs?: unknown }).rpcs;
            if (!Array.isArray(rpcList)) continue;
            map.set((row as { chainId: number }).chainId, this.dedupeHttpsRpcs(rpcList));
        }
        return map;
    }

    /** rpc-rankings.json: `[{ chainId, rpcs }]` or same `{ chains }` wrapper as main-chains */
    private parseRpcRankingsPayload(data: unknown): Map<number, { url: string }[]> {
        if (data && typeof data === 'object' && 'chains' in data) {
            return this.parseMainChainsRankingsPayload(data);
        }
        const map = new Map<number, { url: string }[]>();
        if (!Array.isArray(data)) return map;
        for (const row of data) {
            if (!row || typeof row !== 'object' || typeof (row as { chainId: unknown }).chainId !== 'number')
                continue;
            const rpcList = (row as { rpcs?: unknown }).rpcs;
            if (!Array.isArray(rpcList)) continue;
            map.set((row as { chainId: number }).chainId, this.dedupeHttpsRpcs(rpcList));
        }
        return map;
    }

    private async fetchMainChainsRankingsMap(): Promise<Map<number, { url: string }[]>> {
        try {
            const response = await fetch(resolveMainChainsFeedUrl(this.rankingFeeds));
            if (!response.ok) return new Map();
            return this.parseMainChainsRankingsPayload(await response.json());
        } catch {
            return new Map();
        }
    }

    private async fetchRpcRankingsMap(): Promise<Map<number, { url: string }[]>> {
        try {
            const response = await fetch(this.rankingFeeds.rpc);
            if (!response.ok) return new Map();
            return this.parseRpcRankingsPayload(await response.json());
        } catch {
            return new Map();
        }
    }

    private rankedRpcsForChain(
        chainId: number,
        mainChainsMap: Map<number, { url: string }[]>,
        fullMap: Map<number, { url: string }[]>
    ): { url: string }[] | null {
        if (MAIN_CHAIN_IDS.has(chainId)) {
            const main = mainChainsMap.get(chainId);
            if (main && main.length > 0) return main;
            const fromFull = fullMap.get(chainId);
            if (fromFull && fromFull.length > 0) return fromFull;
            return null;
        }
        const fromFull = fullMap.get(chainId);
        if (fromFull && fromFull.length > 0) return fromFull;
        return null;
    }

    /**
     * RPC list for a chain from ranking feeds: calibrated order when applicable, else raw main/full
     * (mirrors former chainlist merge + addRankingsOnly).
     */
    private rpcsFromRankingsMaps(
        chainId: number,
        mainChainsMap: Map<number, { url: string }[]>,
        fullMap: Map<number, { url: string }[]>
    ): { url: string }[] | null {
        const ranked = this.rankedRpcsForChain(chainId, mainChainsMap, fullMap);
        if (ranked && ranked.length > 0) return ranked;
        const main = mainChainsMap.get(chainId);
        if (main && main.length > 0) return main;
        const fromFull = fullMap.get(chainId);
        if (fromFull && fromFull.length > 0) return fromFull;
        return null;
    }

    private minimalConfig(chainId: number, rpcs: { url: string }[]): RPCConfig {
        return {
            name: `Chain ${chainId}`,
            chainId,
            chainSlug: '',
            checked: false,
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcs,
        };
    }

    public async downloadRpcs(forceFeed?: RpcCatalogRankingFeed): Promise<void> {
        const feed = forceFeed ?? this.catalogFeed;
        const fetchFull = feed === 'full';

        const [mainChainsMap, fullMap] = fetchFull
            ? await Promise.all([this.fetchMainChainsRankingsMap(), this.fetchRpcRankingsMap()])
            : [await this.fetchMainChainsRankingsMap(), new Map<number, { url: string }[]>()];

        const storedData: RPCData = {
            entries: {},
            date: new Date().toISOString(),
            rankingFeed: feed,
        };

        const chainIds = new Set<number>();
        for (const id of mainChainsMap.keys()) chainIds.add(id);
        for (const id of fullMap.keys()) chainIds.add(id);

        for (const chainId of chainIds) {
            const rpcs = this.rpcsFromRankingsMaps(chainId, mainChainsMap, fullMap);
            if (rpcs && rpcs.length > 0) {
                storedData.entries[chainId] = this.minimalConfig(chainId, rpcs);
            }
        }

        if (Object.keys(storedData.entries).length === 0) {
            let chainlistPayload: unknown = null;
            try {
                const response = await fetch(this.rankingFeeds.chainlist);
                if (response.ok) chainlistPayload = await response.json();
            } catch {
                chainlistPayload = null;
            }

            if (Array.isArray(chainlistPayload)) {
                for (const rpc of chainlistPayload) {
                    if (!rpc || typeof rpc.chainId !== 'number' || !Array.isArray(rpc.rpc)) continue;
                    const chainId = rpc.chainId;
                    const httpsRpcs = (rpc.rpc as { url?: string }[])
                        .filter((r) => r.url?.startsWith('https://'))
                        .map((r) => ({ url: r.url as string }));
                    storedData.entries[chainId] = {
                        name: rpc.name,
                        chainId,
                        chainSlug: rpc.chainSlug,
                        nativeCurrency: rpc.nativeCurrency,
                        checked: false,
                        rpcs: httpsRpcs,
                    };
                }
                // Chainlist covers all networks; treat as a full catalog.
                storedData.rankingFeed = 'full';
            }
        }

        if (Object.keys(storedData.entries).length === 0) {
            const err = new Error('Could not load RPC data from rankings or chainlist');
            console.error(err.message);
            throw err;
        }

        if (forceFeed) {
            this.catalogFeed = forceFeed;
        }

        try {
            this.persist(storedData);
        } catch (error) {
            console.error('Error writing RPC cache:', error);
            throw error;
        }
    }

    private loadRpcs(): RPCData {
        if (this.cachedData !== null) {
            return this.cachedData;
        }
        try {
            const data = this.storage.read();
            if (!data) {
                throw new Error('RPC cache empty');
            }
            this.cachedData = data;
            return data;
        } catch (error) {
            console.error('Error loading RPCs:', error);
            throw error;
        }
    }

    public needUpdate(updateInterval: number): boolean {
        if (!this.storage.exists()) {
            return true;
        }
        const raw = this.cachedData ?? this.storage.read();
        if (!raw?.date) {
            return true;
        }
        return Date.now() - new Date(raw.date).getTime() > updateInterval;
    }

    /**
     * When the on-disk catalog is older than the interval, start a background download.
     * Safe to call often (e.g. after each successful RPC); deduped and non-blocking.
     */
    public scheduleCatalogRefreshIfStale(): void {
        if (!this.needUpdate(this.updateInterval)) {
            return;
        }
        if (this.catalogDownloadInFlight) {
            return;
        }
        this.catalogDownloadInFlight = this.downloadRpcs()
            .catch((err) => {
                console.error('WaterfallRpc: background RPC catalog refresh failed', err);
            })
            .finally(() => {
                this.catalogDownloadInFlight = null;
            });
    }

    private async init(): Promise<void> {
        if (this.storage.exists()) {
            this.loadRpcs();
            // A main-chains-only (or unmarked legacy) cache is incomplete for non-main chains.
            // When the caller wants the full catalog, refresh immediately so the seed is complete.
            const cachedFeed = this.cachedData?.rankingFeed;
            if (this.catalogFeed === 'full' && cachedFeed === 'mainChains') {
                await this.downloadRpcs('full');
                return;
            }
            this.scheduleCatalogRefreshIfStale();
        } else {
            await this.downloadRpcs();
        }
    }

    public getRPC(chainId: number): RPCConfig | undefined {
        return this.loadRpcs().entries[chainId];
    }

    /**
     * Return RPC config for `chainId`, refetching the full rankings when the chain is missing
     * from a main-chains (or incomplete) catalog instead of throwing.
     */
    public async ensureChainConfig(chainId: number): Promise<RPCConfig> {
        const existing = this.getRPC(chainId);
        if (existing) {
            return existing;
        }

        // Expand cut-down / unmarked caches to the full rankings rather than failing the lookup.
        if (this.cachedData?.rankingFeed !== 'full') {
            await this.downloadRpcs('full');
        }

        const after = this.getRPC(chainId);
        if (!after) {
            throw new Error(`No RPC configuration found for chainId ${chainId}`);
        }
        return after;
    }

    public async updateWorkingProviders(chainId: number, providers: Array<string>): Promise<void> {
        const data = this.loadRpcs();
        const entry = data.entries[chainId];
        if (!entry) return;
        entry.rpcs = providers.map((url) => ({ url }));
        entry.checked = true;
        this.persist(data);
    }
}

export class WaterfallRpc extends ethers.JsonRpcProvider {
    private providers: Array<ethers.JsonRpcProvider>;
    private urls: string[] = [];
    private readonly catalog: UniversalRpc;
    private readonly blockedRpcs: BlockedRpcStore;

    private constructor(
        chainId: number,
        primaryUrl: string,
        catalog: UniversalRpc,
        blockedRpcs: BlockedRpcStore
    ) {
        super(primaryUrl, chainId, {
            batchMaxCount: 1,
            staticNetwork: true,
        });

        this.catalog = catalog;
        this.blockedRpcs = blockedRpcs;
        this.providers = [];
    }

    public static async createProvider(
        chainId: number,
        onProgress: ProgressCallback = defaultProgressDisplay,
        options?: WaterfallRpcOptions
    ): Promise<WaterfallRpc> {
        const blockedRpcs = resolveBlockedRpcStore(options);
        // Do not set catalogChainIdHint — feed selection is explicit via rankingFeed (default: full).
        const rpcManager = await UniversalRpc.getInstance(options);
        const urls = blockedRpcs.filterBlocked(
            await loadWorkingRpcUrlsForChain(rpcManager, chainId, onProgress)
        );

        const instance = new WaterfallRpc(chainId, urls[0], rpcManager, blockedRpcs);
        instance.urls = urls;
        instance.providers = urls.map(
            (url) =>
                new ethers.JsonRpcProvider(url, chainId, {
                    batchMaxCount: 1,
                    staticNetwork: true,
                })
        );
        return instance;
    }

    public static async resetProviders(
        timeout: number = 1000 * 60 * 60 * 24 * 7,
        options?: WaterfallRpcOptions
    ) {
        const rpcManager = await UniversalRpc.getInstance(options);
        if (rpcManager.needUpdate(timeout)) {
            await rpcManager.downloadRpcs();
        }
    }

    async _perform(req: PerformActionRequest): Promise<unknown> {
        const errors: unknown[] = [];

        //randomise the start index
        const startIndex = Math.floor(Math.random() * this.providers.length);

        for (let i = 0; i < this.providers.length; i++) {
            const index = (startIndex + i) % this.providers.length;
            const url = this.urls[index];
            if (url && this.blockedRpcs.isBlocked(url)) {
                continue;
            }
            const provider = this.providers[index];
            try {
                if (errors.length > 0) {
                    await new Promise((resolve) => setTimeout(resolve, 5000));
                }

                const result = await provider._perform(req);
                this.catalog.scheduleCatalogRefreshIfStale();
                return result;
            } catch (e: unknown) {
                if (isCallException(e) && callExceptionHasRevertData(e)) {
                    throw e;
                }
                if (url) {
                    this.blockedRpcs.recordFailureIfBlocked(url, e);
                }
                errors.push(e);
            }
        }

        throw errors[0] ?? new Error('No working RPC providers available (all blocked or failed)');
    }
}

// Example usage:
// const provider = await WaterfallRpc.createProvider(84532); // For Base Sepolia
