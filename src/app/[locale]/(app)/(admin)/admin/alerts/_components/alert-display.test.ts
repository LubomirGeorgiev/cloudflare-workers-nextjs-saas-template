import { describe, expect, it } from "vitest";

import { formatAlertDetails } from "./alert-display";

describe("formatAlertDetails", () => {
  it("returns null when there are no details", () => {
    expect(formatAlertDetails(null)).toBeNull();
    expect(formatAlertDetails({})).toBeNull();
  });

  it("joins numbers and codes in one line", () => {
    expect(formatAlertDetails({ attempts: 2, code: "card_declined" })).toBe(
      "attempts: 2 · code: card_declined",
    );
  });

  it("shows the first entries and counts the rest", () => {
    const details = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [`key${index}`, index]),
    );
    const line = formatAlertDetails(details);
    const shownCount = (line?.match(/key\d+:/g) ?? []).length;

    expect(line).toMatch(new RegExp(`\\+${7 - shownCount} more$`));
    expect(shownCount).toBeGreaterThan(0);
    expect(shownCount).toBeLessThan(7);
  });
});
