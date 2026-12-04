---
"preact-devtools-overlay": patch
---

`after_edit` waits 5s for an HMR update by default (the agent API's `afterEdit()` too), and 1.5s when the dev server saw no file change since the previous `after_edit`, saying so: save the edit first.
