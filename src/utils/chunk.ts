/**
 * Splits `items` into slices of at most `size`, in order. For the SQLite limit of 100 bound
 * parameters per statement, and for the Worker subrequest limit.
 */
export function chunk<T>({ items, size }: { items: readonly T[]; size: number }): T[][] {
  const chunks: T[][] = [];

  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }

  return chunks;
}
