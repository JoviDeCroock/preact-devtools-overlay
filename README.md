# preact-devtools-overlay

[Preact Devtools](https://github.com/preactjs/preact-devtools) and the
[Preact Signals devtools](https://github.com/preactjs/signals/tree/main/packages/devtools-ui)
in a single in-page panel. No browser extension needed.

- **Components**: the full preact-devtools UI (element tree, props/state/hooks
  editing, element picker, highlight updates, profiler, statistics).
- **Signals**: the signals devtools UI (updates, performance insights,
  timeline, dependency graph).
- **Insights**: why the selected component rendered, the signals it reads,
  the provider of each context it consumes, and "Open in editor". Also
  shows DOM mutation counts, effect setup and cleanup, hydration differences,
  shared root warnings, remounts, effects that outlived their component, and
  every signal with its readers. It follows the Components tab's selection
  and links back to it.
- **Agent API**: the same information as data on
  `window.__PREACT_DEVTOOLS_OVERLAY__.api`, for AI coding agents and
  scripts, including why every component rendered, and an MCP server for
  agents that can't drive a browser. See [Agent API](#agent-api).

It ships as a `<preact-devtools-overlay>` web component plus a Vite plugin
that wires everything up.

## Usage with Vite

```sh
pnpm add -D preact-devtools-overlay
```

```ts
// vite.config.ts
import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { preactDevtoolsOverlay } from "preact-devtools-overlay/vite";

export default defineConfig({
	plugins: [
		// The overlay plugin imports `preact/debug` and names hooks itself.
		preact({ devToolsEnabled: false }),
		preactDevtoolsOverlay({
			// Lets your coding agent click, reload and edit state in the page.
			// Leave it out to keep agents read-only.
			agentBridge: { allowUpdate: true },
		}),
	],
});
```

That's it. Run `vite`, then click the Preact button in the bottom-right
corner or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>.

By default the plugin only runs on the dev server, so production builds are
untouched.

### Options

```ts
preactDevtoolsOverlay({
	// "serve" (default) | "build" | "always"
	apply: "serve",
	// Import `preact/debug` for you. Default: true
	preactDebug: true,
	// Name useState/useReducer/useRef/useMemo hooks after their variable
	// (`const [count] = useState(0)` → "count") in the Hooks panel and in
	// render reasons. What preset-vite's `devToolsEnabled` does. Also labels
	// useEffect/useLayoutEffect/useMemo/useCallback dependency arrays with
	// their source text (`[options, user.id]`). Default: true
	hookNames: true,
	// Name signals after their variable: `const query = signal("")` gets
	// `{ name: "query" }`. Covers signal/computed/useSignal/useComputed from
	// @preact/signals(-core) called without options, in the app's own files.
	// Shown in the Signals panel and the agent API. Default: true
	signalNames: true,
	// Enable the Signals panel via `@preact/signals-debug`.
	// "auto" (default) enables it when the app depends on `@preact/signals`
	// or `@preact/signals-core`.
	signals: "auto",
	// signals-debug logs every update to the console by default. Default: false
	// "compact": one plain line per update instead, e.g. for agents reading
	// captured console output.
	signalsConsoleLogging: false,
	// Expose window.__PREACT_DEVTOOLS_OVERLAY__.api and record renders.
	// Default: true on the dev server, false in builds.
	agentApi: true,
	// Let the MCP server reach the API through the dev server (see below).
	// Default: true when agentApi is on. Dev server only.
	agentBridge: { allowRemote: false, allowUpdate: false, timeout: 10_000 },
	// false to only install the hooks (the agent API keeps working),
	// or the initial UI state. `?devtools=off` in the URL also skips the UI.
	overlay: { open: false, tab: "components", position: "bottom-right" },
	// With Vite DevTools on, show the panel in its dock instead of the
	// floating launcher (see below). Default: true
	viteDevTools: true,
});
```

### Vite DevTools

With [Vite DevTools](https://github.com/vitejs/devtools) enabled (Vite 8.3+),
the panel shows up as a **Preact** entry in its dock instead of as a floating
launcher:

```sh
pnpm add -D @vitejs/devtools
```

```ts
// vite.config.ts
export default defineConfig({
	devtools: true,
	plugins: [preact({ devToolsEnabled: false }), preactDevtoolsOverlay()],
});
```

It's the same Components, Signals and Insights panel, and the agent API and
MCP server work the same. The entry is only shown in the dock inside your app,
not in the standalone DevTools window, because it inspects the live page. Pass
`viteDevTools: false` to keep the floating launcher. Vite DevTools is
experimental, and its plugin API can still change between versions.

## Agent API

Coding agents drive the browser through Playwright, CDP or an MCP server.
They can't do much with a virtualized tree or an SVG graph, so the client
also exposes the devtools as plain data:

```js
const api = window.__PREACT_DEVTOOLS_OVERLAY__.api;
api.getProblems({ format: "text" });      // what's wrong, most severe first: errors, render loops,
                                          // unstable effect deps, index/duplicate keys, remounts, leaks,
                                          // frequent renders, slow renders
api.getErrors({ format: "text" });        // render/effect/handler errors, rejections, failed fetches,
                                          // console.error, Vite errors, with component and source line
api.getDom({ format: "text" });           // headings and controls, with a target for interact()
await api.interact({ action: "click", target: "text=Save" }, { read: ["#status"] }); // plays the user, reports what it caused and what #status shows
await api.afterEdit();                    // after saving a file: errors, renders, problems since the HMR update
api.getTree({ format: "text" });          // indented component tree
api.inspect("[data-testid=save]");        // props, state, hooks, signals, source location
const since = api.mark();
// …click something…
api.getRenders({ since, format: "text" });
// [20] commit 4: TodoItem #1942 props (todo.done: false → true) 0ms
api.getSignals({ format: "text" });       // every signal: value, subscribers, readers, creator
api.getEffects({ since, target: "TodoItem" }); // setup and cleanup in execution order
api.getRootIssues({ since });             // initial DOM differences and runtime conflicts
api.getRemounts({ format: "text" });      // components remounted by unstable keys
api.getLeaks({ format: "text" });         // effects that outlive their component
api.update("Counter", "hook", 0, 41);     // edit state to test a hypothesis
```

Renders (with the reason: `mount`, `signal`, `hooks`, `state`, `props`,
`context`, `parent` or `force`, plus the values that changed) and signal
updates are recorded from page load, before any panel is opened. `api.help()` lists
every method. [`AGENTS.md`](./packages/preact-devtools-overlay/AGENTS.md)
(also shipped in the npm package) has copy-paste recipes; point your agent
at it.

For agent and CI runs, pass `overlay: false` (or open the page with
`?devtools=off`) to keep the launcher button out of screenshots and away from
clicks. Recording renders adds a little work to every component render: about
1.5µs, or 8% (3ms) when re-rendering 2,000 components in the playground
(`node playground/bench/agent-api.mjs`). Turn it off with `agentApi: false`. Without Vite, set
`window.__PREACT_DEVTOOLS_OVERLAY_CONFIG__ = { agentApi: false }` before the
client loads.

### MCP server, for agents without a browser

An agent that can't drive a browser can still read the devtools of a page
that someone has open. The package ships a stdio MCP server,
`preact-devtools-overlay-mcp`. It asks the Vite dev server, and the dev
server relays the call to the tab over its HMR websocket:

```txt
agent ─MCP─► preact-devtools-overlay-mcp ─HTTP─► vite dev server ─HMR websocket─► tab: api.getTree()
```

`npx preact-devtools-overlay init` registers it for you (see
[`init`](#setting-a-project-up-for-agents-init)). By hand, for Claude Code,
from the project directory:

```sh
claude mcp add preact-devtools -- npx preact-devtools-overlay-mcp
```

Or in `.mcp.json` (most other clients use the same shape):

```json
{
	"mcpServers": {
		"preact-devtools": {
			"command": "npx",
			"args": ["preact-devtools-overlay-mcp"]
		}
	}
}
```

Tools: `get_problems` (start here; with `component`, one component's
problems, last renders, remounts and leaks), `get_errors`, `after_edit`,
`interact`, `get_dom`, `get_network`, `get_console`, `reload`, `open_page`
(opens the app in a headless Chromium when the project has Playwright),
`list_tabs`, `get_tree`, `find`, `inspect`, `get_renders`, `mark`,
`get_signals`, `get_signal_updates`, `get_signal_graph`, `status` and
`update`. They return the compact text format by default. Their
descriptions are kept short, since agents load them with every session.

- **Finding the dev server.** On startup the dev server writes its URL, its
  root and a random token to a file in your user's cache directory
  (`~/.cache/preact-devtools-overlay/`, or `$XDG_CACHE_HOME`, or
  `%LOCALAPPDATA%` on Windows), readable only by you. It's not in the
  project, because Vite serves the project's files to anyone who can reach
  it. The MCP server picks the running dev server whose root is its working
  directory, a parent of it, or a subdirectory (for monorepos). Pass
  `--root apps/web` to point it somewhere else, or `--url` and `--token`.
  The file is read on every call, so restarting Vite is fine.
- **Which tab.** Every page served by the dev server registers itself with
  its URL, title, visibility and focus. Calls go to the most recently focused
  visible tab. Every tool takes a `tab` argument: an id from `list_tabs`, or
  part of the URL (`"/settings"`).
- **Security.** The endpoints (`POST /__preact-devtools-overlay/api` and
  `GET /__preact-devtools-overlay/tabs`) run code in your page, and the dev
  server is reachable from your network with `--host`. So they need the
  token, only accept connections from this machine, and refuse requests that
  carry an `Origin` header (that is, requests from web pages). Only pages
  served from this machine's dev server register as tabs: their `Origin` must
  be `localhost`, a loopback address, `server.host` or one of
  `server.allowedHosts`, so another site you visit can't pose as your app.
  Other processes running on your machine are trusted, as Vite trusts them.
  Set
  `agentBridge: { allowRemote: true }` to accept both from the network; the
  token is still required. `update()`, `interact()` and `reload()` change
  the page, so the bridge refuses them unless you set
  `agentBridge: { allowUpdate: true }`.
  `agentBridge: false` turns the endpoints off.
- **Limits.** The page must be open, and answer within 10 seconds
  (`agentBridge.timeout`); a tab paused in the debugger or frozen in the
  background times out. With `server.https`, Node has to trust the
  certificate (`NODE_EXTRA_CA_CERTS`). In Vite's middleware mode the dev
  server doesn't know its URL, so pass `--url`.

Without MCP, any HTTP client works:

```sh
TOKEN=$(node --input-type=module -e 'import { findServerInfo } from "preact-devtools-overlay/mcp"; console.log(findServerInfo(process.cwd()).info.token)')
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:5173/__preact-devtools-overlay/api \
	-d '{ "method": "getTree", "args": [{ "format": "text" }] }'
# { "ok": true, "result": "App #1938\n  Counter #1939\n…", "tab": { "id": "1", "url": "http://localhost:5173/", … } }
```

### Setting a project up for agents: `init`

```sh
npx preact-devtools-overlay init            # shows the changes, asks, writes
npx preact-devtools-overlay init --dry-run  # only shows them
npx preact-devtools-overlay init --yes      # no question (needed without a terminal)
```

Run it in the package that runs Vite (its `package.json` must depend on
`vite` and `preact`). It:

- adds the `preact-devtools` MCP server to `.mcp.json` (Claude Code), and to
  `.cursor/mcp.json` (Cursor) and `.vscode/mcp.json` (VS Code, which uses
  `servers` and `"type": "stdio"`) when `.cursor/` or `.vscode/` exist, or
  when you pass `--cursor` / `--vscode`. Other servers stay as they are, an
  existing `preact-devtools` entry is never replaced, and a file that isn't
  plain JSON (e.g. with comments) is left alone, with the snippet to add
  printed instead;
- appends a short section to `AGENTS.md` and/or `CLAUDE.md` (creating
  `AGENTS.md` if there's neither; `CLAUDE.md` is skipped when it imports
  `@AGENTS.md`) that tells agents to use the MCP tools, starting with
  `get_problems`, and points them to
  `node_modules/preact-devtools-overlay/AGENTS.md`. A
  `<!-- preact-devtools-overlay -->` marker keeps it from being added twice;
- checks that `vite.config.*` uses `preactDevtoolsOverlay()`, and if not,
  prints what to add. It never edits your Vite config.

Running it again changes nothing. Pass `--cwd <dir>` to run it on another
directory.

### Playwright fixture

`preact-devtools-overlay/playwright` extends Playwright's `test` with a
`preact` fixture for the page under test (`@playwright/test` is an optional
peer dependency):

```ts
import { test, expect } from "preact-devtools-overlay/playwright";

test("toggling a todo re-renders one item", async ({ page, preact }) => {
	await page.goto("/");
	await preact.waitForApi();
	const since = await preact.mark();
	await page.getByRole("checkbox").first().click();
	// A render budget: identical renders the API collapses still count.
	await preact.expectRenderCount("TodoItem", { since, max: 1 });
	// Errors, render loops, unstable keys, remounts, leaks, …
	await preact.expectNoProblems({ since, ignore: ["slow-render"] });
});
```

| Method | |
| --- | --- |
| `waitForApi({ timeout? })` | Waits for `window.__PREACT_DEVTOOLS_OVERLAY__.api` (5s by default). |
| `mark()` | A cursor for `since`. |
| `renders({ since?, target? })` | `api.getRenders()` rows. |
| `problems({ since? })` / `errors({ since?, last? })` | `api.getProblems()` / `api.getErrors()` rows. |
| `expectNoProblems({ since?, ignore?, severity? })` | Fails on problems at `severity` (`"warning"` by default) or above, except the `ignore`d kinds. |
| `expectRenderCount(target, { since?, max })` | Fails when `target` rendered more than `max` times. Returns the count. |

Targets are a component name, a CSS selector or a devtools id. Failures
carry the API's text output (the problems, or each render of the component
and why it happened), so the test report tells you, or your agent, what went
wrong. If the page's agent API is missing, or older than a method, the error
says so.

To check every test, opt in to the problems check:

```ts
test.use({ preactProblems: "error" }); // or "warn", default "off"
```

After each passing test, `"error"` fails it when the page reports problems
of severity `error`; `"warn"` only prints them. Either way they're attached
to the test as `preact-problems`. It checks the page as it is at the end of
the test. With your own fixtures, combine them with `mergeTests()`, or build
the fixture yourself with `createPreactFixture(page)`.

## Usage without Vite

Two things have to happen **before** your app code runs: the devtools hook
has to be installed before Preact loads, and `@preact/signals-debug` has to
patch signals before any are created. Install `@preact/signals-debug`
yourself (it must resolve to the same `@preact/signals-core` as your app):

```sh
pnpm add -D @preact/signals-debug
```

Put the setup in its own module:

```ts
// devtools.ts
// Must come first: installs window.__PREACT_DEVTOOLS__.
import { configureSignalsDebug, trackSignals } from "preact-devtools-overlay/client";
import "preact/debug";
// Only if you use signals:
import { setDebugOptions } from "@preact/signals-debug";
import { Signal, computed, effect } from "@preact/signals";
configureSignalsDebug(setDebugOptions, { consoleLogging: false });
trackSignals(Signal, effect, computed); // signal inventory and leak checks (agent API)
```

and import it first in your entry file:

```ts
// main.tsx
import "./devtools";
import "preact-devtools-overlay/auto"; // mounts the overlay UI
import { App } from "./app";
```

It has to be a separate module because `import` statements are hoisted: if
the `configureSignalsDebug()` and `trackSignals()` calls sat in the entry
file itself, they would only run after every imported module, including your
app, had already been evaluated. Signals created at module scope would then
be missing from the agent API's signal inventory.

`configureSignalsDebug` turns off signals-debug's default console logging
(every update is logged otherwise) and keeps the Signals panel's settings in
sync with that. If you only import `@preact/signals-debug`, logging stays on.

Or mount the overlay yourself:

```ts
import { mountOverlay } from "preact-devtools-overlay";

const overlay = mountOverlay({ open: true, tab: "signals" });
overlay.toggle();
```

Pass `embedded: true` (and a `parent`) to `mountOverlay()`, or set the
`embedded` attribute, to make the panel fill its parent element instead of
floating over the page, for example inside another devtools UI.

`<preact-devtools-overlay>` can also be used as plain HTML once
`defineOverlayElement()` has been called. It supports the `open`, `tab`
(`components` | `signals` | `insights`), `position` (`bottom-right` | `bottom-left` |
`top-right` | `top-left`) and `embedded` attributes and exposes `launcher` and `drawer` CSS
parts.

## How it works

```txt
 page                                                  overlay (shadow DOM)
┌───────────────────────────────┐   postMessage   ┌───────────────────────────────┐
│ preact/debug                  │ ──────────────► │ Components pane               │
│   └► __PREACT_DEVTOOLS__ hook │ ◄────────────── │  preact-devtools view + store │
│      (preact-devtools adapter)│                 │  (own shadow root)            │
│                               │                 │                               │
│ @preact/signals-debug         │  direct calls   │ Signals pane                  │
│   └► __PREACT_SIGNALS_DEVTOOLS__ ◄───────────── │  signals devtools-ui          │
│                               │                 │  (own shadow root)            │
└───────────────────────────────┘                 └───────────────────────────────┘
```

- `preact-devtools-overlay/client` is the in-page equivalent of the
  extension's content script: it installs `window.__PREACT_DEVTOOLS__` using
  the unmodified preact-devtools adapter. The Components pane talks to it
  over `window.postMessage`, using the same protocol the extension relays.
- The Signals pane uses the signals devtools' `DirectAdapter`, which talks to
  `@preact/signals-debug` in the same window.
- Both UIs are bundled with **their own private copy of Preact and
  `@preact/signals`**. Otherwise the devtools would inspect themselves:
  `preact/debug` hooks into the app's Preact `options`, and
  `@preact/signals-debug` patches the app's `Signal.prototype`.
  `@preact/signals-debug` itself is *not* bundled. It has to share the app's
  `@preact/signals-core` instance, so the Vite plugin pre-bundles it alongside
  the app's dependencies.
- Each UI lives in its own nested shadow root, so their global resets and
  theme variables can't clash with each other or with your page. `rem`
  units are compiled to `px`, because a shadow root can't isolate them from
  the page's root font size. The only
  thing added to the page's own `<head>` is the stylesheet for the element
  highlighter that preact-devtools draws over your app.
- Both panes are code-split and only load when first opened. The client
  subscribes to `@preact/signals-debug` right away, so the Signals pane
  still shows the updates from before it was opened.
- The agent API keeps its own copy of the component tree, decoded from the
  same messages the Components pane receives. It also adds `options` hooks
  next to the adapter's to record why each component rendered.
  `trackSignals()` adds a setter on the prototypes of signals-core's
  `Signal`, `Computed` and `Effect` for the first field their constructors
  assign. It runs once per instance, registers it (weakly) and turns into a
  plain property. That gives the full signal inventory and tells which
  component created which effect.

## Upstream code

The devtools UIs are vendored from upstream at pinned commits (see
[`upstream.json`](./upstream.json)) into
`packages/preact-devtools-overlay/vendor/`, with local patches in
`patches/<name>/*.patch`. [`UPSTREAM.md`](./UPSTREAM.md) explains what's
vendored, how to update it, and the steps to replace it with published
packages.

```sh
pnpm sync-upstream            # after bumping a ref in upstream.json
pnpm update-patches           # after editing files in vendor/
pnpm check-upstream           # (CI) verify vendor/ == upstream + patches
```

## Differences from the browser extensions

- **"Inspect DOM node"** and **"View source"** need privileged devtools APIs
  (`inspect()`). The overlay logs the DOM node or component function to the
  console instead, where the browser makes it clickable. On the Vite dev
  server, "View source" also opens the place the component is rendered (its
  JSX) in your editor, through Vite's `/__open-in-editor` (set
  `LAUNCH_EDITOR` to pick the editor).
- **Reload and profile / record stats** work, but the page reloads with the
  panel. The overlay reopens on its own and replays what the hook recorded
  in the meantime. Custom component filters aren't applied during that
  recording. If the app sends more than 20,000 messages before the overlay
  opens, the recording is discarded (with a console warning) rather than
  shown incomplete.
- If the Preact Devtools **browser extension** is installed, it defines
  `__PREACT_DEVTOOLS__` first. The overlay then reuses the extension's hook
  (it speaks the same protocol) instead of replacing it.
- The Signals panel relies on `@preact/signals-debug` and the app resolving
  to the **same** `@preact/signals-core`. If your app pins a version of
  signals-core that doesn't satisfy `@preact/signals-debug`'s peer range, you
  may end up with two copies and an empty Signals panel.

## Development

```sh
pnpm install
pnpm build          # build the package
pnpm dev            # watch-build the package + run the playground (/?rows=200 for a big tree)
pnpm test           # unit tests (vitest)
pnpm test:types     # strict consumer check of the published types
pnpm test:e2e       # Playwright tests against the playground (Chromium + Firefox, port 5297 or $E2E_PORT,
                    # and inside Vite DevTools on the next port)
pnpm use-preact 10  # after `pnpm build`: run the tests and playground on Preact 10 (or 11), as CI does
pnpm typecheck
pnpm changeset      # describe a user-facing change (see .changeset/README.md)
```

### Releasing

Releases go through [changesets](https://github.com/changesets/changesets):

1. Every PR that changes the package adds a changeset (`pnpm changeset`).
2. On `main`, the Release workflow keeps a "Version Packages" PR open that
   bumps the version and writes `CHANGELOG.md`.
3. Merging that PR runs the `publish` job in the `npm` environment. The
   environment only allows `main` and waits for a required reviewer to
   approve the deployment. The job then *stages* the new version on npm via
   trusted publishing (OIDC, no token), with provenance, and creates the git
   tag and GitHub release.
4. Approve the staged version with `npm stage approve <stage-id>` (the id is
   in the job log).

Trusted publishing setup, for reference (already done):

- On npmjs.com, the package's Settings → Trusted Publisher: GitHub Actions,
  repository `JoviDeCroock/preact-devtools-overlay`, workflow `release.yml`,
  environment `npm`, permission "npm stage publish". npm validates the
  configuration on the first publish through it.
- On GitHub, the `npm` environment (Settings → Environments): deployment
  branches limited to `main`, and a required reviewer.
- The `publish` job has `id-token: write` and uses npm 11.15 (`npm stage`
  needs it). The package's `repository.url` must match the GitHub repository
  for provenance.
- Once trusted publishing works, set the package's Publishing access on npm
  to "Require two-factor authentication and disallow tokens".

## License

MIT. Vendored code keeps its upstream MIT license, see
[NOTICE.md](./NOTICE.md) and
`packages/preact-devtools-overlay/vendor/*/LICENSE`.
