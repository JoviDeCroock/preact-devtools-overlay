# preact-devtools-overlay

## 0.3.0

### Minor Changes

- [#46](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/46) [`c3bd7db`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/c3bd7dbc3cc5aced2e6fa6a266e9ce9e701907ca) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Show observed DOM mutations, effect setup and cleanup, hydration differences and conflicting Preact roots in Insights and the agent API.

## 0.2.0

### Minor Changes

- [`2a34d3a`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/2a34d3abf60112801d720dbe55e2e5916aec0ab8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The MCP tool list is 58% smaller (about 25.7KB → 10.9KB), since agents load it with every session. Descriptions say what each tool returns and when to use it; shared parameters (`tab`, `since`, `format`, targets) are explained once in the server instructions, and long enumerations moved to AGENTS.md. `why_did_render`, `get_remounts` and `get_leaks` are folded into `get_problems`: pass `component` for that component's problems, last renders and why, remounts and leaks. The agent API keeps `whyDidRender()`, `getRemounts()` and `getLeaks()`. The instructions now say each problem is self-contained, and to follow `next:` only when it names something still needed.

### Patch Changes

- [`2a34d3a`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/2a34d3abf60112801d720dbe55e2e5916aec0ab8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `after_edit` waits 5s for an HMR update by default (the agent API's `afterEdit()` too), and 1.5s when the dev server saw no file change since the previous `after_edit`, saying so: save the edit first.

- [`c166a69`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/c166a6942454636a25126addbc542abc536d4c07) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `get_problems` reports duplicate keys among a parent's children as an error, once, on the commit that made them: the parent, the keys and how many children share each, the owner component and the `interact` step that caused it. preact/debug's console warning for the same thing (logged on every render) is no longer listed next to it. AGENTS.md describes the delete-before-add order that exposes ids computed from a list's length.

- [#42](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/42) [`1200baa`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/1200baa42ea9deb8e8accf1e7769456375706dbd) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `getProblems()` only reports a render loop (an error) when the render log ties the renders to an effect setting state. Components that just render often, like an animation, a timer or a subscription driven from outside, are now reported as "Frequent renders" at `info`, so `expectNoProblems()` and agents no longer treat them as bugs. The Playwright fixture's `ProblemKind` gains `"frequent-renders"`.

- [`2a34d3a`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/2a34d3abf60112801d720dbe55e2e5916aec0ab8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `inspect` has a text format (the MCP tool's default) that gives the source path relative to the project. `get_tree` text collapses long keyed lists of one component to the first rows and a count.

- [`dc1eb7a`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/dc1eb7a09c781362542879a8725e0fa6be344eeb) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `interact` takes `read`: targets whose text, value or checked state (and number of matches, with their list rows) it reports after the steps, so checking an outcome doesn't need a `get_dom` call. When a target matches several elements, it says which one it used and gives a selector for only that one. A failing step says which steps ran before it. Generated selectors no longer use a `data-testid` that repeats on every row.

- [`00c4b2f`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/00c4b2fdb8cb85a68426c4589c6794e7658c0a49) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Leaner reports. Error stacks show the app's own frames and leave out library frames (Preact, node_modules), which `get_errors` shows with `libraryFrames`. `interact` and `after_edit` list each error once, under Errors, instead of again under Problems. `get_problems` only suggests a next call when it adds something: none when the stack is already printed, when a render loop's cause is stated, or for unstable dependencies, index keys and remounts; leaks carry their fix in the problem instead of pointing to `get_leaks`.

- [#42](https://github.com/JoviDeCroock/preact-devtools-overlay/pull/42) [`1200baa`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/1200baa42ea9deb8e8accf1e7769456375706dbd) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The Vite plugin's naming transform only rewrites calls to the imported `signal`, `computed`, `useSignal`, `useComputed`, hooks and `addHookName`. A parameter or local variable with the same name (`function run(signal) { signal(42) }`) is left alone, where it used to get an extra `{ name }` argument that changed what the call did.

- [`2a34d3a`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/2a34d3abf60112801d720dbe55e2e5916aec0ab8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `get_problems` and `getLeaks()` flag a signal or computed created while a component rendered and kept in none of its hooks or fields, from the first render on: each render or mount makes a new one, so its value starts over. Remounts no longer hide it. Signals held by `useSignal`, `useComputed`, `useMemo`, `useRef`, a store object or a class field, and @preact/signals' own prop bindings, are not flagged.

- [`8f302f8`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/8f302f867eb29f84146a9e9eb2f3ee3220d6337c) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A remount problem now says which signals the remounted component, or a component inside it, created on each mount ("ClickCounter: 6 mounts created 6 signals (clicks) on their first render"). That state starts over with every mount, and the remounts hide a `signal()` created in render, which only shows on re-renders. The counts are kept when the signals are garbage collected.

- [`786678f`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/786678f304a2bec525a5b5c40c80abffbfdc9aab) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - When a tab doesn't answer, the dev server now says when it last checked in (tabs send a heartbeat every 2s), whether its main thread looks blocked, the last HMR update it applied and any edit it hasn't applied yet, and recommends one reload. `reload` falls back to Vite's own full-reload when the page can't answer. `after_edit` waits 10s by default instead of 30s, names a render loop that is still running when no update lands, and says when the dev server saw an edit the page didn't take. `list_tabs` shows tabs that went quiet or missed an edit.

- [`2a34d3a`](https://github.com/JoviDeCroock/preact-devtools-overlay/commit/2a34d3abf60112801d720dbe55e2e5916aec0ab8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `interact` and `after_edit` end with a whole-page line ("Whole page: no other current problems.", or the current problems from before the action), so no `get_problems` call is needed after them. `interact` also says which lists grew or shrank ("ul.notes: 3 → 2 items").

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
