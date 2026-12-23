import { describe, expect, test } from "vitest";

import { countByFileAndRule, findRegressions, findStaleEntries } from "./lint-ratchet.mjs";

const finding = { file: "src/a.ts", rule: "max", line: 1, message: "Too long" };

describe("lint ratchet", () => {
  test.each([
    { label: "the same count", findings: [finding], permitted: 1, regressions: 0, stale: 0 },
    { label: "a new finding", findings: [finding, finding], permitted: 1, regressions: 2, stale: 0 },
    { label: "a fixed finding", findings: [finding], permitted: 2, regressions: 0, stale: 1 },
    { label: "a clean file", findings: [], permitted: 1, regressions: 0, stale: 1 },
  ])("$label", ({ findings, permitted, regressions, stale }) => {
    const counts = countByFileAndRule(findings);
    const baseline = { [finding.file]: { [finding.rule]: permitted } };

    expect(findRegressions({ findings, counts, baseline })).toHaveLength(regressions);
    expect(findStaleEntries({ counts, baseline })).toHaveLength(stale);
  });

  test("a file without a baseline permits nothing", () => {
    const findings = [finding];

    expect(findRegressions({ findings, counts: countByFileAndRule(findings), baseline: {} })).toEqual(findings);
  });
});
