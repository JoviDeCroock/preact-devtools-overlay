---
"preact-devtools-overlay": minor
---

Signals are named after the variable they're assigned to (`const query = signal("")` shows as `query` instead of `(anonymous signal)`), hook dependency arrays carry their source names for the render log, and the signal @preact/signals creates for each signal-bound DOM prop no longer shows up in `getSignals()`. Opt out of signal naming with `signalNames: false`.
