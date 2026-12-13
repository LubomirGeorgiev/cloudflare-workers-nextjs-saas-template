import { mixesExclusiveScope } from "@/lib/api/scopes";

// The browser half of a key rule: an exclusive scope must be the only scope of its key. The server
// refuses a mix on its own (`mixesIngestScope` in src/lib/api/admin-scopes.ts).

/** The selection after one tap on `scope`. A tap that adds the exclusive scope removes the others. */
export function toggleScopeSelection<Scope extends string>({
  selected,
  scope,
  exclusiveScope,
}: {
  selected: readonly Scope[];
  scope: Scope;
  exclusiveScope?: Scope;
}): Scope[] {
  if (selected.includes(scope)) {
    return selected.filter((value) => value !== scope);
  }

  if (scope === exclusiveScope) {
    return [scope];
  }

  return [...selected, scope];
}

/** The scopes that "Select all" picks. It never picks the exclusive scope. */
export function selectAllScopes<Scope extends string>({
  options,
  exclusiveScope,
}: {
  options: readonly Scope[];
  exclusiveScope?: Scope;
}): Scope[] {
  return options.filter((scope) => scope !== exclusiveScope);
}

/**
 * A scope is locked when it would join a mix: the exclusive scope is selected and this is another
 * scope. The exclusive scope itself stays open, because a tap on it clears the others.
 */
export function isScopeLocked<Scope extends string>({
  selected,
  scope,
  exclusiveScope,
}: {
  selected: readonly Scope[];
  scope: Scope;
  exclusiveScope?: Scope;
}): boolean {
  return exclusiveScope !== undefined
    && scope !== exclusiveScope
    && mixesExclusiveScope({ scopes: [...selected, scope], exclusiveScope });
}
