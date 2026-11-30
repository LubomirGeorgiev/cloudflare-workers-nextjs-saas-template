import {
  API_SCOPE_NAMES,
  apiScopeAction,
  apiScopeResource,
  compareByCatalogOrder,
  isApiScope,
  scopesForAudience,
} from "./scopes";

interface ApiScopeSummary {
  scopeCount: number;
  /** Every scope the credential's audience may hold is granted. */
  isFullAccess: boolean;
  /** No scope grants anything beyond a `read` action. */
  isReadOnly: boolean;
  /** Resource prefixes (`teams` of `teams:read`), in catalog order; unknown ones follow. */
  resources: string[];
}

const READ_ACTION = "read";

/**
 * Summarize a scope list: catalog coverage, read-only or not, and the resources it touches.
 * Sort in catalog order so the same grant reads the same on every credential.
 */
export function summarizeApiScopes({
  scopes,
  teamId,
}: {
  scopes: string[];
  teamId?: string | null;
}): ApiScopeSummary {
  const catalog = scopesForAudience({ scopes: API_SCOPE_NAMES, teamId: teamId ?? null });

  // A catalog scope that the audience cannot hold grants nothing, so leave it out of the summary.
  // Keep scopes that are not in the catalog.
  const granted = new Set(
    scopes.filter((scope) => !isApiScope(scope) || catalog.includes(scope)),
  );
  const usable = [...granted];
  const orderedResources = usable.toSorted(compareByCatalogOrder).map(apiScopeResource);

  return {
    scopeCount: granted.size,
    isFullAccess: catalog.length > 0 && catalog.every((scope) => granted.has(scope)),
    isReadOnly: usable.length > 0 && usable.every((scope) => apiScopeAction(scope) === READ_ACTION),
    resources: [...new Set(orderedResources)],
  };
}
