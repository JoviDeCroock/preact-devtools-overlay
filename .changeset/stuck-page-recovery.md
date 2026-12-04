---
"preact-devtools-overlay": patch
---

When a tab doesn't answer, the dev server now says when it last checked in (tabs send a heartbeat every 2s), whether its main thread looks blocked, the last HMR update it applied and any edit it hasn't applied yet, and recommends one reload. `reload` falls back to Vite's own full-reload when the page can't answer. `after_edit` waits 10s by default instead of 30s, names a render loop that is still running when no update lands, and says when the dev server saw an edit the page didn't take. `list_tabs` shows tabs that went quiet or missed an edit.
