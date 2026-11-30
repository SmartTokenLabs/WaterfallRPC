/**
 * Ethers: WaterfallRpc.createProvider uses catalog cache — first run fetches, second uses storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRpcStorage, RankingFeed, UniversalRpc, WaterfallRpc } from '../src/waterfallRpc';
import {
    catalogFetchCalls,
    CHAINLIST_PAYLOAD,
    installCatalogFetchMock,
    MOCK_CHAIN_ID,
} from './rpc-cache.fixtures';

vi.mock('../src/rpcProbe', () => ({
    probeWorkingHttpsRpcUrls: vi.fn(async (urls: string[]) => [...urls]),
}));

describe('catalog cache (ethers / WaterfallRpc)', () => {
    let fetchMock: ReturnType<typeof installCatalogFetchMock>;

    beforeEach(() => {
        fetchMock = installCatalogFetchMock();
    });

    afterEach(() => {
        fetchMock.mockRestore();
    });

    it('first createProvider loads catalog via fetch and persists to storage', async () => {
        const storage = new MemoryRpcStorage();
        expect(storage.exists()).toBe(false);

        await WaterfallRpc.createProvider(MOCK_CHAIN_ID, () => undefined, { storage });

        expect(fetchMock).toHaveBeenCalled();
        expect(storage.exists()).toBe(true);
        expect(storage.read()?.entries[MOCK_CHAIN_ID]?.rpcs?.[0]?.url).toBe('https://example.invalid/rpc');
    });

    it('second createProvider with the same storage does not re-fetch the catalog', async () => {
        const storage = new MemoryRpcStorage();

        await WaterfallRpc.createProvider(MOCK_CHAIN_ID, () => undefined, { storage });
        expect(catalogFetchCalls(fetchMock).length).toBeGreaterThan(0);
        fetchMock.mockClear();

        await WaterfallRpc.createProvider(MOCK_CHAIN_ID, () => undefined, { storage });

        expect(catalogFetchCalls(fetchMock)).toHaveLength(0);
    });
});

describe('catalog from rankings only (no chainlist merge)', () => {
    let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, 'fetch'>>;

    beforeEach(() => {
        fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
            async (input: RequestInfo | URL) => {
                const url =
                    typeof input === 'string'
                        ? input
                        : input instanceof URL
                          ? input.href
                          : (input as Request).url;

                if (url.includes('opk-rankings')) {
                    return new Response(JSON.stringify({ chains: [] }), { status: 200 });
                }
                if (url.includes('rpc-rankings')) {
                    return new Response(
                        JSON.stringify([
                            { chainId: MOCK_CHAIN_ID, rpcs: [{ url: 'https://ranked.example/rpc' }] },
                        ]),
                        { status: 200 }
                    );
                }
                if (url.includes('chainlist.org')) {
                    return new Response(JSON.stringify(CHAINLIST_PAYLOAD), { status: 200 });
                }
                return new Response('not found', { status: 404 });
            }
        );
    });

    afterEach(() => {
        fetchMock.mockRestore();
    });

    it('does not fetch chainlist when rpc-rankings includes the chain', async () => {
        const storage = new MemoryRpcStorage();
        await WaterfallRpc.createProvider(MOCK_CHAIN_ID, () => undefined, { storage });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('chainlist.org'))).toBe(false);
        expect(storage.read()?.entries[MOCK_CHAIN_ID]?.rpcs?.[0]?.url).toBe('https://ranked.example/rpc');
    });
});

describe('ranking feed selection', () => {
    let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, 'fetch'>>;

    beforeEach(() => {
        fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
            async (input: RequestInfo | URL) => {
                const url =
                    typeof input === 'string'
                        ? input
                        : input instanceof URL
                          ? input.href
                          : (input as Request).url;

                if (url.includes('opk-rankings') || url.includes('main-chains')) {
                    return new Response(
                        JSON.stringify({
                            chains: [
                                { chainId: 1, rpcs: [{ url: 'https://main.example/eth' }] },
                                { chainId: 8453, rpcs: [{ url: 'https://main.example/base' }] },
                            ],
                        }),
                        { status: 200 }
                    );
                }
                if (url.includes('rpc-rankings')) {
                    return new Response(
                        JSON.stringify([
                            { chainId: 1, rpcs: [{ url: 'https://full.example/eth' }] },
                            { chainId: 137, rpcs: [{ url: 'https://full.example/polygon' }] },
                            { chainId: 8453, rpcs: [{ url: 'https://full.example/base' }] },
                        ]),
                        { status: 200 }
                    );
                }
                if (url.includes('chainlist.org')) {
                    return new Response(JSON.stringify([]), { status: 200 });
                }
                return new Response('not found', { status: 404 });
            }
        );
    });

    afterEach(() => {
        fetchMock.mockRestore();
    });

    it('defaults to the full rankings feed (fetches rpc-rankings even for Ethereum)', async () => {
        const storage = new MemoryRpcStorage();
        await WaterfallRpc.createProvider(1, () => undefined, { storage });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(true);
        expect(storage.read()?.rankingFeed).toBe('full');
        // Main-chain calibrated URLs preferred when both feeds are loaded.
        expect(storage.read()?.entries[1]?.rpcs?.[0]?.url).toBe('https://main.example/eth');
        expect(storage.read()?.entries[137]?.rpcs?.[0]?.url).toBe('https://full.example/polygon');
    });

    it('createProvider(1) then createProvider(137) works with the shared full catalog', async () => {
        const storage = new MemoryRpcStorage();

        await WaterfallRpc.createProvider(1, () => undefined, { storage });
        fetchMock.mockClear();

        await WaterfallRpc.createProvider(137, () => undefined, { storage });

        expect(catalogFetchCalls(fetchMock)).toHaveLength(0);
        expect(storage.read()?.entries[137]?.rpcs?.[0]?.url).toBe('https://full.example/polygon');
    });

    it('main-chains feed is opt-in only via RankingFeed.MAIN_CHAINS', async () => {
        const storage = new MemoryRpcStorage();
        await WaterfallRpc.createProvider(1, () => undefined, {
            storage,
            rankingFeed: RankingFeed.MAIN_CHAINS,
        });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(false);
        expect(storage.read()?.rankingFeed).toBe('mainChains');
        expect(storage.read()?.entries[1]?.rpcs?.[0]?.url).toBe('https://main.example/eth');
        expect(storage.read()?.entries[137]).toBeUndefined();
    });

    it('deprecated rankingFeed: RankingFeed.OPK / "opk" still selects main-chains when explicit', async () => {
        const storageOpkConst = new MemoryRpcStorage();
        await WaterfallRpc.createProvider(1, () => undefined, {
            storage: storageOpkConst,
            rankingFeed: RankingFeed.OPK,
        });
        expect(storageOpkConst.read()?.rankingFeed).toBe('mainChains');
        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(false);

        fetchMock.mockClear();
        const storageOpkString = new MemoryRpcStorage();
        await WaterfallRpc.createProvider(1, () => undefined, {
            storage: storageOpkString,
            rankingFeed: 'opk',
        });
        expect(storageOpkString.read()?.rankingFeed).toBe('mainChains');
        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(false);
    });

    it('falls back to full rankings when a main-chains catalog misses the chain', async () => {
        const storage = new MemoryRpcStorage();
        await WaterfallRpc.createProvider(1, () => undefined, {
            storage,
            rankingFeed: RankingFeed.MAIN_CHAINS,
        });
        expect(storage.read()?.entries[137]).toBeUndefined();
        fetchMock.mockClear();

        await WaterfallRpc.createProvider(137, () => undefined, {
            storage,
            rankingFeed: RankingFeed.MAIN_CHAINS,
        });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(true);
        expect(storage.read()?.rankingFeed).toBe('full');
        expect(storage.read()?.entries[137]?.rpcs?.[0]?.url).toBe('https://full.example/polygon');
    });

    it('does not let a main-chains-seeded .rpcdata cache poison later full-default lookups', async () => {
        const storage = new MemoryRpcStorage();
        // Simulate a poisoned cache from the old OPK-only behavior.
        storage.write({
            date: new Date().toISOString(),
            rankingFeed: 'mainChains',
            entries: {
                1: {
                    name: 'Chain 1',
                    chainId: 1,
                    chainSlug: '',
                    checked: true,
                    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
                    rpcs: [{ url: 'https://poisoned.example/eth' }],
                },
            },
        });

        await WaterfallRpc.createProvider(137, () => undefined, { storage });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(true);
        expect(storage.read()?.rankingFeed).toBe('full');
        expect(storage.read()?.entries[137]?.rpcs?.[0]?.url).toBe('https://full.example/polygon');
    });

    it('catalogChainIdHint no longer selects the cut-down feed', async () => {
        const storage = new MemoryRpcStorage();
        const rpc = await UniversalRpc.getInstance({
            storage,
            catalogChainIdHint: 1,
        });

        expect(rpc.getRankingFeed()).toBe('full');
        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(true);
        expect(storage.read()?.rankingFeed).toBe('full');
    });
});
