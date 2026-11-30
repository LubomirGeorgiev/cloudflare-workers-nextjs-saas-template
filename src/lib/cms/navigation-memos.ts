import "server-only";

import { cache } from "react";

import { DATA_CACHE_MEMORY_TTL_MS } from "@/constants/data-cache";
import { memoForMs } from "@/utils/memo-for-ms";

interface NavigationMemo<A extends unknown[], T> {
  read: (...args: A) => Promise<T>;
}

// Every navigation memo, so one CMS invalidation drops them all without importing the readers:
// each reader imports the repository, so a direct import back would close a cycle.
const registeredClears = new Set<() => void>();

/**
 * A navigation read kept in isolate memory for `DATA_CACHE_MEMORY_TTL_MS`, and cleared as a group
 * by the CMS invalidation. Set `dedupePerRequest` when one render reads it more than once (Vinext
 * has no in-request dedupe). React `cache` keys by identity, so use it only with primitive arguments.
 */
export function createNavigationMemo<A extends unknown[], T>({
  build,
  keyOf,
  maxEntries,
  dedupePerRequest = false,
}: {
  build: (...args: A) => Promise<T>;
  keyOf?: (...args: A) => string;
  maxEntries: number;
  dedupePerRequest?: boolean;
}): NavigationMemo<A, T> {
  const memo = memoForMs({
    build,
    keyOf,
    ttlMs: DATA_CACHE_MEMORY_TTL_MS,
    maxEntries,
  });

  registeredClears.add(memo.clear);

  return {
    read: dedupePerRequest ? cache(memo.read) : memo.read,
  };
}

/**
 * Drops every navigation memo. Only this isolate's copies; the others age out within the TTL.
 * Under `dedupePerRequest` the React `cache` wrapper keeps a promise the request already read, so
 * the clear reaches the next request rather than a read already in flight.
 */
export function clearNavigationMemos(): void {
  for (const clear of registeredClears) {
    clear();
  }
}
