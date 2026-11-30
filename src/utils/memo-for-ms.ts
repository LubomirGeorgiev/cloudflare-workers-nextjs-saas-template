// A per-isolate memo with an expiry, for the hottest `"use cache: remote"` reads. The TTL limits
// staleness. Only an in-flight promise is shared: a promise that another request's I/O resolves can
// hang after that request ends. A rejection is dropped, so the next caller tries again.

interface MemoEntry<T> {
  expiresAt: number;
  // Swapped for a resolved-value reader once the build settles; see the rule above.
  read: () => Promise<T>;
}

interface MemoForMs<A extends unknown[], T> {
  read: (...args: A) => Promise<T>;
  /** Drops this isolate's copies. Call it where the underlying data is invalidated. */
  clear: () => void;
}

/**
 * Memoizes `build` per key for `ttlMs`, with at most `maxEntries` keys. The default key joins the
 * arguments, so they must be primitives. Otherwise pass `keyOf` with the values the read keys on.
 */
export function memoForMs<A extends unknown[], T>({
  build,
  keyOf = (...args: A) => args.join("|"),
  ttlMs,
  maxEntries,
}: {
  build: (...args: A) => Promise<T>;
  keyOf?: (...args: A) => string;
  ttlMs: number;
  maxEntries: number;
}): MemoForMs<A, T> {
  const entries = new Map<string, MemoEntry<T>>();

  function read(...args: A): Promise<T> {
    const key = keyOf(...args);
    const existing = entries.get(key);

    if (existing && existing.expiresAt > Date.now()) {
      return existing.read();
    }

    // Drop a stale entry before the bound check, so a refresh re-adds it as the newest key.
    entries.delete(key);

    const pending = build(...args);
    const entry: MemoEntry<T> = { expiresAt: Date.now() + ttlMs, read: () => pending };

    void pending.then(
      (value) => {
        entry.read = () => Promise.resolve(value);
      },
      () => {
        if (entries.get(key) === entry) {
          entries.delete(key);
        }
      },
    );

    if (entries.size >= maxEntries) {
      // The Map keeps insertion order, so the first key is the one built longest ago.
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) {
        entries.delete(oldest);
      }
    }

    entries.set(key, entry);

    return pending;
  }

  return {
    read,
    clear: () => entries.clear(),
  };
}
