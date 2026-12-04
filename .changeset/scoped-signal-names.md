---
"preact-devtools-overlay": patch
---

The Vite plugin's naming transform only rewrites calls to the imported `signal`, `computed`, `useSignal`, `useComputed`, hooks and `addHookName`. A parameter or local variable with the same name (`function run(signal) { signal(42) }`) is left alone, where it used to get an extra `{ name }` argument that changed what the call did.
