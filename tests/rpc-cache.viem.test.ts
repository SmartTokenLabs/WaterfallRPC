/**
 * Viem: createWaterfallTransport uses the same catalog cache — first run fetches, second uses storage.
 */
import { defineChain } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRpcStorage, RankingFeed } from '../src/waterfallRpc';
import { createWaterfallTransport } from '../src/waterfallViem';
import { catalogFetchCalls, installCatalogFetchMock, MOCK_CHAIN_ID } from './rpc-cache.fixtures';

vi.mock('../src/rpcProbe', () => ({
    probeWorkingHttpsRpcUrls: vi.fn(async (urls: string[]) => [...urls]),
}));

const mockChain = defineChain({
    id: MOCK_CHAIN_ID,
    name: 'Mock Chain',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: ['https://example.invalid/rpc'] } },
});

describe('catalog cache (viem / createWaterfallTransport)', () => {
    let fetchMock: ReturnType<typeof installCatalogFetchMock>;

    beforeEach(() => {
        fetchMock = installCatalogFetchMock();
    });

    afterEach(() => {
        fetchMock.mockRestore();
    });

    it('first createWaterfallTransport loads catalog via fetch and persists to storage', async () => {
        const storage = new MemoryRpcStorage();
        expect(storage.exists()).toBe(false);

        await createWaterfallTransport(mockChain, { storage });

        expect(fetchMock).toHaveBeenCalled();
        expect(storage.exists()).toBe(true);
        expect(storage.read()?.entries[MOCK_CHAIN_ID]?.rpcs?.[0]?.url).toBe('https://example.invalid/rpc');
    });

    it('second createWaterfallTransport with the same storage does not re-fetch the catalog', async () => {
        const storage = new MemoryRpcStorage();

        await createWaterfallTransport(mockChain, { storage });
        expect(catalogFetchCalls(fetchMock).length).toBeGreaterThan(0);
        fetchMock.mockClear();

        await createWaterfallTransport(mockChain, { storage });

        expect(catalogFetchCalls(fetchMock)).toHaveLength(0);
    });
});

const ethereumChain = defineChain({
    id: 1,
    name: 'Ethereum',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: ['https://placeholder.invalid'] } },
});

const polygonChain = defineChain({
    id: 137,
    name: 'Polygon',
    nativeCurrency: { name: 'MATIC', symbol: 'MATIC', decimals: 18 },
    rpcUrls: { default: { http: ['https://placeholder.invalid'] } },
});

describe('createWaterfallTransport: ranking feed defaults to full', () => {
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
                    return new Response(
                        JSON.stringify({
                            chains: [{ chainId: 1, rpcs: [{ url: 'https://main.example/eth' }] }],
                        }),
                        { status: 200 }
                    );
                }
                if (url.includes('rpc-rankings')) {
                    return new Response(
                        JSON.stringify([
                            { chainId: 1, rpcs: [{ url: 'https://full.example/eth' }] },
                            { chainId: 137, rpcs: [{ url: 'https://full.example/polygon' }] },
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

    it('fetches rpc-rankings by default even when chain.id is a former OPK chain', async () => {
        const storage = new MemoryRpcStorage();
        await createWaterfallTransport(ethereumChain, { storage });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(true);
        expect(storage.read()?.rankingFeed).toBe('full');
        expect(storage.read()?.entries[137]?.rpcs?.[0]?.url).toBe('https://full.example/polygon');
    });

    it('ethereum then polygon works with shared storage', async () => {
        const storage = new MemoryRpcStorage();
        await createWaterfallTransport(ethereumChain, { storage });
        fetchMock.mockClear();

        await createWaterfallTransport(polygonChain, { storage });

        expect(catalogFetchCalls(fetchMock)).toHaveLength(0);
    });

    it('main-chains is opt-in only', async () => {
        const storage = new MemoryRpcStorage();
        await createWaterfallTransport(ethereumChain, {
            storage,
            rankingFeed: RankingFeed.MAIN_CHAINS,
        });

        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('rpc-rankings'))).toBe(false);
        expect(storage.read()?.rankingFeed).toBe('mainChains');
    });
});
