// Use these helpers for every module-scope memo of async work. They cache the in-flight promise,
// and drop a rejection so the next caller tries again. Do not memoize work that reaches KV, D1, R2,
// or a request-scoped `fetch`: the promise belongs to its request and can hang after it ends.

/** Memoizes a single value. `build` runs at most once per isolate, plus once more per failure. */
export function lazyValue<T>(build: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;

  return () => {
    // The `.catch` callback always runs a microtask after this assignment, so it can never null out
    // an entry that has not been stored yet.
    pending ??= build().catch((error: unknown) => {
      pending = null;

      throw error;
    });

    return pending;
  };
}

/** The same contract, one entry per key — for values that vary by locale, tenant, or similar. */
export function lazyValueByKey<K, T>(build: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const pending = new Map<K, Promise<T>>();

  return (key: K) => {
    const existing = pending.get(key);
    if (existing) {
      return existing;
    }

    const promise = build(key).catch((error: unknown) => {
      pending.delete(key);

      throw error;
    });
    pending.set(key, promise);

    return promise;
  };
}
