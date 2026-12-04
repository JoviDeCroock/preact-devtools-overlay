---
"preact-devtools-overlay": patch
---

`signals: "auto"` no longer turns on the Signals panel for apps that don't use signals when npm or Yarn hoists this package's own `@preact/signals-core` dependency.
