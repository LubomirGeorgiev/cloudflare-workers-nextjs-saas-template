// One tokenizer for both docs search indexes, so a query matches the same words in each. FTS5
// normalizes with `unicode61 remove_diacritics 2` on its own, so it gets tokens that are only split
// and lowercased. The in-memory index has no tokenizer, so it folds its text and queries here.

/** Extra terms buy nothing and cost an FTS5 clause each. */
const MAX_SEARCH_TOKENS = 6;

// Unicode letters, digits, and marks, not `[a-z0-9]`: ASCII splits `documentación` and drops
// non-Latin text. `toLowerCase` makes combining marks (`İ` → `i` + U+0307), so `\p{M}` keeps the
// word whole.
const TOKEN_PATTERN = /[\p{L}\p{N}\p{M}]+/gu;

/** Combining marks, which NFD splits an accented letter into. */
const COMBINING_MARKS = /\p{M}+/gu;

function splitTokens(text: string): string[] {
  return text.toLowerCase().match(TOKEN_PATTERN) ?? [];
}

/**
 * Tokens for the FTS5 `MATCH` clause: split and lowercased, but not folded. `unicode61` folds the
 * index and the query with one table, and a pre-folded query can miss rows (SQLite does not fold
 * Greek tonos). A combining mark in a token is safe for the same reason.
 */
export function tokenizeSearchQuery(query: string): string[] {
  return splitTokens(query).slice(0, MAX_SEARCH_TOKENS);
}

/**
 * Text of the in-memory docs-route index, folded like `unicode61 remove_diacritics 2`, so
 * `documentacion` finds `Documentación`. This also folds Greek tonos, which SQLite does not. This
 * index may match more than FTS5, but not less, or a result would be missing on one side.
 */
export function tokenizeIndexText(text: string): string[] {
  return splitTokens(text.normalize("NFD").replace(COMBINING_MARKS, ""));
}

/** A query for that same index, folded identically and capped like the FTS5 one. */
export function tokenizeIndexQuery(query: string): string[] {
  return tokenizeIndexText(query).slice(0, MAX_SEARCH_TOKENS);
}

/** Mirrors the `token*` prefix matching of the FTS5 query. */
export function hasPrefixMatch({
  tokens,
  queryToken,
}: {
  tokens: readonly string[];
  queryToken: string;
}): boolean {
  return tokens.some((token) => token.startsWith(queryToken));
}
