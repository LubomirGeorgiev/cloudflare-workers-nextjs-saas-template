// SQLite LIKE has no default escape character. A query that uses these patterns must add
// `ESCAPE` with this character.
export const LIKE_ESCAPE_CHARACTER = "\\";

// D1 refuses a longer LIKE pattern with "LIKE or GLOB pattern too complex", so the query fails.
export const D1_LIKE_PATTERN_MAX_BYTES = 50;

const UTF8 = new TextEncoder();

/** Escapes `%`, `_`, and the escape character, so a LIKE pattern matches the text literally. */
export function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `${LIKE_ESCAPE_CHARACTER}${character}`);
}

/**
 * A LIKE pattern that matches a value that holds the text anywhere. A text too long for
 * `D1_LIKE_PATTERN_MAX_BYTES` keeps its longest start that fits, so it can match more values.
 */
export function containsLikePattern(text: string): string {
  // Cut whole characters before the escape, so a cut cannot split an escape or a UTF-8 sequence.
  const characters = Array.from(text);

  for (let end = characters.length; end > 0; end -= 1) {
    const pattern = `%${escapeLikePattern(characters.slice(0, end).join(""))}%`;

    if (UTF8.encode(pattern).length <= D1_LIKE_PATTERN_MAX_BYTES) {
      return pattern;
    }
  }

  return "%%";
}
