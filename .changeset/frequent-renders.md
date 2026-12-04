---
"preact-devtools-overlay": patch
---

`getProblems()` only reports a render loop (an error) when the render log ties the renders to an effect setting state. Components that just render often, like an animation, a timer or a subscription driven from outside, are now reported as "Frequent renders" at `info`, so `expectNoProblems()` and agents no longer treat them as bugs. The Playwright fixture's `ProblemKind` gains `"frequent-renders"`.
