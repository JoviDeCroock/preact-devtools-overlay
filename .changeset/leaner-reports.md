---
"preact-devtools-overlay": patch
---

Leaner reports. Error stacks show the app's own frames and leave out library frames (Preact, node_modules), which `get_errors` shows with `libraryFrames`. `interact` and `after_edit` list each error once, under Errors, instead of again under Problems. `get_problems` only suggests a next call when it adds something: none when the stack is already printed, when a render loop's cause is stated, or for unstable dependencies, index keys and remounts; leaks carry their fix in the problem instead of pointing to `get_leaks`.
