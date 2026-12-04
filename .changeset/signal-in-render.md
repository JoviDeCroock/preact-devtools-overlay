---
"preact-devtools-overlay": patch
---

`get_problems` and `getLeaks()` flag a signal or computed created while a component rendered and kept in none of its hooks or fields, from the first render on: each render or mount makes a new one, so its value starts over. Remounts no longer hide it. Signals held by `useSignal`, `useComputed`, `useMemo`, `useRef`, a store object or a class field, and @preact/signals' own prop bindings, are not flagged.
