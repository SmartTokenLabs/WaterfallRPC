export interface RPCConfig {
    name: string;
    chainId: number;
    chainSlug: string;
    checked: boolean;
    nativeCurrency: {
        name: string;
        symbol: string;
        decimals: number;
    };
    rpcs: {
        url: string;
    }[];
}

/** Feed that seeded the persisted RPC catalog. */
export type RpcCatalogRankingFeed = 'full' | 'mainChains';

export interface RPCData {
    entries: { [key: number]: RPCConfig };
    date: string;
    /**
     * Which rankings feed seeded this catalog (`full`, or main-chains optimisation mode).
     * Used so a main-chains-only `.rpcdata` cache does not poison lookups for other chains.
     * Absent on legacy caches (treated as unknown / possibly incomplete).
     */
    rankingFeed?: RpcCatalogRankingFeed;
}

export interface ProgressEvent {
    current: number;
    total: number;
    url: string;
    status: 'checking' | 'success' | 'failed';
}
