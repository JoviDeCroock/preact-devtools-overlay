---
"preact-devtools-overlay": minor
---

With Vite DevTools enabled (`devtools: true` in the Vite config), the panel shows up as a "Preact" entry in its dock instead of a floating launcher; `viteDevTools: false` keeps the launcher. `mountOverlay({ embedded: true, parent })` and the `embedded` attribute make the panel fill its parent element.
