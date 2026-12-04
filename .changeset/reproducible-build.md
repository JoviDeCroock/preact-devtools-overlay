---
"preact-devtools-overlay": patch
---

The browser bundles no longer contain the absolute path of the machine that built them, and building the same commit twice gives the same files (CSS module class names and their order no longer depend on the build location).
