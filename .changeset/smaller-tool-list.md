---
"preact-devtools-overlay": minor
---

The MCP tool list is 58% smaller (about 25.7KB → 10.9KB), since agents load it with every session. Descriptions say what each tool returns and when to use it; shared parameters (`tab`, `since`, `format`, targets) are explained once in the server instructions, and long enumerations moved to AGENTS.md. `why_did_render`, `get_remounts` and `get_leaks` are folded into `get_problems`: pass `component` for that component's problems, last renders and why, remounts and leaks. The agent API keeps `whyDidRender()`, `getRemounts()` and `getLeaks()`. The instructions now say each problem is self-contained, and to follow `next:` only when it names something still needed.
