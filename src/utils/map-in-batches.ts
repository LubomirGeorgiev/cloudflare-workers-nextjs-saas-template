import { chunk } from "@/utils/chunk";

/**
 * Runs `fn` over every item, at most `batchSize` at a time, and returns the results in order. Use it
 * instead of `Promise.all` on an unbounded list, to stay inside the Worker subrequest limit.
 */
export async function mapInBatches<T, R>({
  items,
  batchSize,
  fn,
}: {
  items: readonly T[];
  batchSize: number;
  fn: (item: T, index: number) => Promise<R>;
}): Promise<R[]> {
  const results: R[] = [];
  let index = 0;

  for (const batch of chunk({ items, size: batchSize })) {
    results.push(...await Promise.all(batch.map((item, offset) => fn(item, index + offset))));
    index += batch.length;
  }

  return results;
}
