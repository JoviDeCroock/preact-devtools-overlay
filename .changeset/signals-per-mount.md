---
"preact-devtools-overlay": patch
---

A remount problem now says which signals the remounted component, or a component inside it, created on each mount ("ClickCounter: 6 mounts created 6 signals (clicks) on their first render"). That state starts over with every mount, and the remounts hide a `signal()` created in render, which only shows on re-renders. The counts are kept when the signals are garbage collected.
