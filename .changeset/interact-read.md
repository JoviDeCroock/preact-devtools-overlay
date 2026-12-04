---
"preact-devtools-overlay": patch
---

`interact` takes `read`: targets whose text, value or checked state (and number of matches, with their list rows) it reports after the steps, so checking an outcome doesn't need a `get_dom` call. When a target matches several elements, it says which one it used and gives a selector for only that one. A failing step says which steps ran before it. Generated selectors no longer use a `data-testid` that repeats on every row.
