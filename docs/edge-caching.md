# Edge caching: what a purge cannot do

A public page has these cached copies:

1. KV data cache: `"use cache: remote"` functions with `setCacheScope` tags.
2. Isolate memory: tag answers and navigation memos, for up to 60 s.
3. Edge HTML: `src/lib/edge/edge-html-cache.ts` stores the full page for visitors with no session. Only this file calls the Cache API.
4. Workers Caching: response headers alone control it, so a code search does not show it.

Know these limits before you design a change that visitors must see:

- KV needs about 60 s to reach all data centers, and an isolate keeps a tag answer for 60 s more. A render just after a purge can read the old value and store it again. This is why each CMS write sends a delayed second purge.
- The Cache API delete reaches one data center. The zone purge reaches the others, but only with an API token, and Cloudflare limits it to 5 per minute on the Free plan.
- So a purge gives "soon", with the TTL as the limit. It does not give "on the next load, everywhere".
- A purge writes a marker, so a render that overlaps it does not store its page. The marker covers only the data center that runs the purge.
- No purge reaches a browser. Do not raise a browser `max-age` on content that can change.

Rules:

- Store a response only when it depends on the URL alone.
- Give a merged read the tags of all its parts, and give all variants of one URL the same `Cache-Tag`.
- `cache.purge` reaches only the entrypoint that calls it. Do not add a named `WorkerEntrypoint`.
- A purge failure must not fail the committed write.
