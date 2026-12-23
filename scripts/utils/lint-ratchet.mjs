/** `{ [file]: { [rule]: count } }`, the shape of the baseline file. */
export function countByFileAndRule(findings) {
  const counts = {};

  for (const { file, rule } of findings) {
    counts[file] ??= {};
    counts[file][rule] = (counts[file][rule] ?? 0) + 1;
  }

  return counts;
}

/** The findings of each file and rule that has more than the baseline permits. */
export function findRegressions({ findings, counts, baseline }) {
  return findings.filter(({ file, rule }) => counts[file][rule] > (baseline[file]?.[rule] ?? 0));
}

/** The baseline entries that permit more than the code still has, so new findings could take the gap. */
export function findStaleEntries({ counts, baseline }) {
  return Object.entries(baseline).flatMap(([file, rules]) =>
    Object.entries(rules)
      .map(([rule, permitted]) => ({ file, rule, permitted, count: counts[file]?.[rule] ?? 0 }))
      .filter(({ permitted, count }) => count < permitted),
  );
}
