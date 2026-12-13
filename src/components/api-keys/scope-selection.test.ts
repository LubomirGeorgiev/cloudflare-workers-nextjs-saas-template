import { describe, expect, test } from "vitest";

import { isScopeLocked, selectAllScopes, toggleScopeSelection } from "@/components/api-keys/scope-selection";
import { mixesExclusiveScope } from "@/lib/api/scopes";

// Generic names: the rule must not depend on the names of a catalog that a fork can change.
const EXCLUSIVE = "machine";
const OTHERS = ["read", "write"] as const;
const OPTIONS = [...OTHERS, EXCLUSIVE];

describe("toggleScopeSelection", () => {
  test("adds and removes a normal scope", () => {
    expect(toggleScopeSelection({ selected: ["read"], scope: "write", exclusiveScope: EXCLUSIVE })).toEqual([
      "read",
      "write",
    ]);
    expect(toggleScopeSelection({ selected: ["read", "write"], scope: "read", exclusiveScope: EXCLUSIVE })).toEqual([
      "write",
    ]);
  });

  test("a tap on the exclusive scope clears the others", () => {
    expect(toggleScopeSelection({ selected: [...OTHERS], scope: EXCLUSIVE, exclusiveScope: EXCLUSIVE })).toEqual([
      EXCLUSIVE,
    ]);
  });

  // The picker disables a locked scope (`isScopeLocked`), so the toggle has no second copy of the rule.
  test("a tap on a normal scope adds it", () => {
    expect(toggleScopeSelection({ selected: [EXCLUSIVE], scope: "read", exclusiveScope: EXCLUSIVE })).toEqual([
      EXCLUSIVE,
      "read",
    ]);
  });

  test("with no exclusive scope, every scope combines", () => {
    expect(toggleScopeSelection({ selected: ["read"], scope: EXCLUSIVE })).toEqual(["read", EXCLUSIVE]);
  });
});

describe("selectAllScopes", () => {
  test("never picks the exclusive scope", () => {
    expect(selectAllScopes({ options: OPTIONS, exclusiveScope: EXCLUSIVE })).toEqual([...OTHERS]);
    expect(selectAllScopes({ options: OPTIONS })).toEqual(OPTIONS);
  });
});

describe("isScopeLocked", () => {
  test("locks only the other scopes, and only while the exclusive scope is selected", () => {
    expect(isScopeLocked({ selected: [EXCLUSIVE], scope: "read", exclusiveScope: EXCLUSIVE })).toBe(true);
    expect(isScopeLocked({ selected: [EXCLUSIVE], scope: EXCLUSIVE, exclusiveScope: EXCLUSIVE })).toBe(false);
    expect(isScopeLocked({ selected: ["read"], scope: "write", exclusiveScope: EXCLUSIVE })).toBe(false);
    expect(isScopeLocked({ selected: [EXCLUSIVE], scope: "read" })).toBe(false);
  });

  test("locks a scope exactly when its tap would make a mix that the server refuses", () => {
    const selections = [[], ["read"], [EXCLUSIVE], ["read", "write"]] as const;

    for (const selected of selections) {
      for (const scope of OTHERS) {
        const wouldMix = mixesExclusiveScope({
          scopes: toggleScopeSelection({ selected, scope, exclusiveScope: EXCLUSIVE }),
          exclusiveScope: EXCLUSIVE,
        });

        expect(isScopeLocked({ selected, scope, exclusiveScope: EXCLUSIVE })).toBe(wouldMix);
      }
    }
  });
});
