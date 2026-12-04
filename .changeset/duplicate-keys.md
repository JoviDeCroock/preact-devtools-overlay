---
"preact-devtools-overlay": patch
---

`get_problems` reports duplicate keys among a parent's children as an error, once, on the commit that made them: the parent, the keys and how many children share each, the owner component and the `interact` step that caused it. preact/debug's console warning for the same thing (logged on every render) is no longer listed next to it. AGENTS.md describes the delete-before-add order that exposes ids computed from a list's length.
