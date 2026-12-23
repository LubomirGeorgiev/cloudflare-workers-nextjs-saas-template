import "server-only";

import { tracing } from "cloudflare:workers";

// The prefix keeps app spans apart from the runtime's own. Name one `app.<area>.<operation>`.
type AppSpanName = `app.${string}`;

// Put the result in `app.<area>.outcome`. Attribute values stay low-cardinality and never hold user
// data, URLs, or error text; the runtime already records URLs.

// Workers ends a span when the returned promise settles, but it records no exception on its own.
// `isExpected` marks a throw that is an answer (a refusal, a limit, a redirect), not a fault.
export function withSpan<T>({
  name,
  run,
  isExpected,
}: {
  name: AppSpanName;
  run: (span: Span) => Promise<T>;
  isExpected?: (error: unknown) => boolean;
}): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    try {
      return await run(span);
    } catch (error) {
      if (!isExpected?.(error)) {
        recordSpanException({ span, error });
      }
      throw error;
    }
  });
}

// The full error text goes to the trace store. When it can hold personal data (a KV error names its
// key), record only the error name, as `background-kv-write.ts` does.
export function recordSpanException({ span, error }: { span: Span; error: unknown }): void {
  span.recordException(
    error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : String(error),
  );
}
