# anti-slop

- Source: <https://github.com/dmmulroy/anti-slop>, commit `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b`, `skills/install-anti-slop/assets/anti-slop`
- This copy holds only the enabled rules and their helpers. No rule source is changed.
- To update, compare the new upstream files with that commit. Apply only the changes to files in this directory.

These rules stay off. The count is the number of findings on the first run.

| Rule | Findings | Reason |
| --- | --- | --- |
| `require-readable-spacing` | 2,747 | It changes blank lines in about 580 files, which makes a merge into a fork harder |
| `require-safety-comment-for-type-assertion` | 751 | The project comments only non-trivial logic |
| `no-module-mocking` | 409 | The unit tests use `vi.mock` |
| `no-runtime-typeof`, `no-unsafe-dictionary-type`, `no-unknown-parameters`, `no-known-value-widening` | 509 | Most findings narrow dynamic data |
| `no-conditional-empty-object-spread` | 44 | The payloads omit those keys on purpose |
| `no-unknown-returns` | 29 | Most findings are correct callback types |
| `no-array-filter-map` | 18 | The arrays are small, and the rewrite reads worse |
| `no-shape-in-symbol-names` | 4 | It finds no bugs |
