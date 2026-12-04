# preact-devtools-overlay

## 0.1.1

### Patch Changes

- [#40](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/40) [`2b2f181`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/2b2f181785cb1aae1fc44cc42c5ecfe7f1df75a9) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The browser bundles no longer contain the absolute path of the machine that built them, and building the same commit twice gives the same files (CSS module class names and their order no longer depend on the build location).

## 0.1.0

### Minor Changes

- [#2](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/2) [`efda6f2`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/efda6f21979687c5605c20435e36e49838ae5cd5) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Devtools data for coding agents and scripts on `window.__PREACT_DEVTOOLS_OVERLAY__.api` (on by default on the dev server, `agentApi` option): the component tree, `find()`, `inspect()` (props, state, hooks, signals, consumed contexts and their provider, source location) and `update()`. Every render is recorded from page load with why it happened and the values that changed (`getRenders()`, `whyDidRender()`, `mark()`, `startRecording()`), along with signals, their dependency graph and updates (`getSignals()`, `getSignalGraph()`, `getSignalUpdates()`). Most calls take `format: "text"` for compact output. See `AGENTS.md` in the package for recipes.
  
  Also adds `overlay: false` and `?devtools=off` to keep the UI out of agents' way, and `signalsConsoleLogging: "compact"` for one plain console line per signal update.

- [#39](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/39) [`b899792`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/b899792f1895d400763de9b73f95ede316c7f1f7) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Diagnostics for coding agents. `getProblems()` (MCP `get_problems`) ranks what's wrong: errors, render loops (with the effect and the unstable dependency that drive them), effects re-running on a new object or function every render, lists keyed by index, remounts, leaked effects and slow renders, each with what to call next. `getErrors()` collects render, effect and event handler errors, uncaught errors and rejections, failed `fetch()`es and unparsable responses, `console.error`/`warn` and Vite errors, with the component, owner path and a source-mapped location. The render log records which effects ran and why, and what set the state; identical renders collapse into one line (`×N`), and `format: "summary"` gives one line per component with what changed. `afterEdit()` (`after_edit`) reports the errors, renders and problems since the latest HMR update, Vite error or full reload, including one that landed before the call, and marks problems from before it as possibly fixed. `interact()` clicks, types, presses keys and selects like a user (targets: CSS, `text=…`, `label=…`) and reports what that caused; `getDom()`, `getNetwork()`, `getConsole()` and `reload()` round it off. The MCP server's `open_page` opens the app in a headless Chromium when the project has Playwright. `interact` and `reload` need `agentBridge: { allowUpdate: true }`.

- [#39](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/39) [`1b92031`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/1b92031361968c9bc5af0f9f9eaf0dd7e11c7fd8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Agent tooling: `preact-devtools-overlay/playwright` extends Playwright's `test` with a `preact` fixture (`mark()`, `renders()`, `problems()`, `errors()`, `expectNoProblems()`, `expectRenderCount()` render budgets, and an opt-in `preactProblems` check after each test) whose failures carry the agent API's text diagnosis. `npx preact-devtools-overlay init` registers the MCP server for Claude Code (`.mcp.json`), Cursor and VS Code, points `AGENTS.md`/`CLAUDE.md` at it, and checks the Vite config, without overwriting anything.

- [`efebbf4`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/efebbf49399c80f7b35365169e43bcca5f70a36f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Hooks are named after the variable they're assigned to: `const [count] = useState(0)` shows as `count` in the Hooks panel, in `inspect().hooks` (`{ hook: "useState", name: "count" }`) and in render reasons (`count: 0 → 1` instead of `useState[0]: 0 → 1`). The Vite plugin applies the same transform as @preact/preset-vite's `devToolsEnabled`, which is usually turned off next to this plugin. Opt out with `hookNames: false`.

- [#2](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/2) [`9041fa2`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/9041fa280f6fd599382318bd13e8ed3d0daffb07) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Initial release: Preact Devtools and the Preact Signals devtools in one in-page `<preact-devtools-overlay>` panel, with a Vite plugin that sets it up.

- [#2](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/2) [`efda6f2`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/efda6f21979687c5605c20435e36e49838ae5cd5) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - New Insights tab. For the selected component, it shows:
  
  - why it rendered, with values;
  - the signals it reads;
  - the provider of each context it consumes;
  - where it's rendered, with an "Open in editor" button.
  
  It also has a live render log and an inventory of all signals with the components that read them. Components that unmount and remount in the same commit (key problems) and signal effects that outlive their component (leaks) are flagged. The agent API exposes the same data through `getRemounts()`, `getLeaks()` and `getSignals()`.
  
  On the Vite dev server, the Components tab's "View source" now opens the file in your editor through Vite's `/__open-in-editor`.

- [#2](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/2) [`efda6f2`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/efda6f21979687c5605c20435e36e49838ae5cd5) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - MCP server for agents that can't drive a browser: `preact-devtools-overlay-mcp` (also `preact-devtools-overlay/mcp`) relays the agent API to a tab open in the Vite dev server (`agentBridge` option). Only callers on this machine can reach it, and they need a per-server token, which is kept in the user's cache directory where Vite can't serve it. Changing app state with `update` stays off unless you set `allowUpdate`.

- [#39](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/39) [`29e5bc5`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/29e5bc543b766375121d50979dabee73960ccd83) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Signals are named after the variable they're assigned to (`const query = signal("")` shows as `query` instead of `(anonymous signal)`), hook dependency arrays carry their source names for the render log, and the signal @preact/signals creates for each signal-bound DOM prop no longer shows up in `getSignals()`. Opt out of signal naming with `signalNames: false`.

- [#37](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/37) [`351aae4`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/351aae471a4d7b9acff10816b665a6df15798520) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - With Vite DevTools enabled (`devtools: true` in the Vite config), the panel shows up as a "Preact" entry in its dock instead of a floating launcher; `viteDevTools: false` keeps the launcher. `mountOverlay({ embedded: true, parent })` and the `embedded` attribute make the panel fill its parent element.

### Patch Changes

- [#33](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/33) [`f58ebad`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/f58ebadfe1d0411ba8967edebbb2af1c44dfac44) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `signals: "auto"` no longer turns on the Signals panel for apps that don't use signals when npm or Yarn hoists this package's own `@preact/signals-core` dependency.

- [#2](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/2) [`efda6f2`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/efda6f21979687c5605c20435e36e49838ae5cd5) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Built from upstream preact-devtools and @preact/signals now that preactjs/preact-devtools#527 and preactjs/signals#1005 are merged, with no local patches left.
