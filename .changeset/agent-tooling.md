---
"preact-devtools-overlay": minor
---

Agent tooling: `preact-devtools-overlay/playwright` extends Playwright's `test` with a `preact` fixture (`mark()`, `renders()`, `problems()`, `errors()`, `expectNoProblems()`, `expectRenderCount()` render budgets, and an opt-in `preactProblems` check after each test) whose failures carry the agent API's text diagnosis. `npx preact-devtools-overlay init` registers the MCP server for Claude Code (`.mcp.json`), Cursor and VS Code, points `AGENTS.md`/`CLAUDE.md` at it, and checks the Vite config, without overwriting anything.
