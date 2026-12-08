/**
 * Cache in-memory ringan sisi klien (stale-while-revalidate + deduplikasi)
 * untuk menghindari fetch ulang berulang saat berpindah tab, bulan, atau membuka dropdown Master Data.
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const store = new Map<string, CacheEntry<unknown>>();
const MAX_CACHE_ENTRIES = 200;

export function getClientCache<T>(key: string): T | undefined {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return undefined;
  }
  return entry.data as T;
}

export function setClientCache<T>(key: string, data: T, ttlMs = 30_000): void {
  if (store.size >= MAX_CACHE_ENTRIES && !store.has(key)) {
    const oldestKey = store.keys().next().value;
    if (oldestKey !== undefined) {
      store.delete(oldestKey);
    }
  }
  store.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateClientCachePrefix(prefix: string): void {
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}

export function notifyBriefsUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("briefs:updated"));
  }
}
