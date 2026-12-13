# Preact devtools for coding agents

With `preact-devtools-overlay` installed, every page served by the Vite dev
server exposes the devtools as data on
`window.__PREACT_DEVTOOLS_OVERLAY__.api`. Use it from Playwright
(`page.evaluate`), CDP (`Runtime.evaluate`), a browser MCP server's
"evaluate" tool, or the console. You don't need to open the overlay UI.

```js
__PREACT_DEVTOOLS_OVERLAY__.api.help(); // the full method list
```

Things to know before you start:

- **Targets.** Methods that take a component accept a devtools id (a number),
  a DOM element inside the component, a component name (`"TodoItem"`, which
  must start with an uppercase letter) or a CSS selector
  (`"[data-testid=save]"`). Ids change on every page load, so don't hard-code
  them.
- **Text output.** Most queries take `{ format: "text" }`. It returns one
  line per item and costs far fewer tokens than JSON.
- **History.** Renders (last 500) and signal updates (last 2000) are recorded
  from page load. Use `mark()` to get a cursor, then pass `{ since }` to read
  only what happened after it.
- **Values.** Values are capped in depth, breadth and string length.
  Functions, DOM nodes and vnodes become short strings, and signals become
  `{ $signal, value }`. Getters show up as `"[Getter]"` and are not run.
  Reading values never subscribes to a signal. `inspect()` output is also
  cut to `maxBytes` (default 20,000). To read hooks, `inspect()` re-runs them
  the way the Components tab does when you select a component. That includes
  serializing their values in full, so call it per component, not in a loop
  over the whole tree. Pass `{ hooks: false }` to skip the hooks.
- **Missing API.** If `api` is `undefined`, the agent API is disabled
  (`agentApi: false`, or a production build). If `api.status().renderers` is
  `0`, Preact hasn't attached: `preact/debug` was not loaded, or loaded too
  late.

## Start here

Debugging a bug report? This loop covers most of it:

1. **`getProblems({ format: "text" })`**: what's wrong, most severe first.
   Errors (render, effect, event handler, uncaught, rejected promises,
   `console.error`, failed `fetch`, Vite errors), render loops (an effect
   setting state every render; components that only render often, e.g. an
   animation, are listed as frequent renders at info), effects that re-run because a dependency is a new object or function
   every render, lists keyed by index, duplicate keys (with the `interact`
   step that made them), remounts, leaked effects and slow renders. Each
   problem says where to look, and what to call next when that adds
   something.

   ```txt
   2 problems, most severe first:
   [error] Render loop: Results #12 rendered 240× (commits 3–243 in 1.2s)
     The state is set by its own useEffect[1], which re-runs every render because options is a new object each render (same value).
   [warning] Row is keyed by its index and keeps its local state when the list changes (1 item affected)
     Row #31 (key 0): label: "apple" → "cherry"
   ```

2. **`getErrors({ format: "text" })`** for the full error list: the
   component, its owner path, the source line (source-mapped, relative to
   the project), and a stack without library frames.
3. **`getDom({ format: "text" })`, then `interact()`** to reproduce what the
   user did. `getDom` lists headings and interactive elements with their
   text, state, the component that rendered them and a target for
   `interact`:

   ```txt
   input type=text value="hi" placeholder="New note" → [data-testid="draft"]  (Toolbar #8)
   button "×" aria-label="Delete note 1" → [aria-label="Delete note 1"]  (NoteItem #14)
   … 2 more like the line above
   ```

   ```js
   await api.interact([
   	{ action: "type", target: "label=Email", text: "a@b.c" },
   	{ action: "click", target: "text=Save" },
   ]);
   // Typed "a@b.c" into <input …>, clicked <button …>, then a report of the
   // renders, errors and problems that caused
   ```

   Targets are CSS selectors, `text=Save` (the innermost element with that
   text) or `label=Email` (the control with that label). `interact` fires
   real DOM events (pointer, mouse, keyboard, input), one task per typed
   character, so each keystroke renders on its own as it does for a user.
   When a target matches several elements it uses the first, and says so
   with a selector for only that one. Pass `{ read: ["[data-testid=count]"] }`
   to get what those targets show afterwards (text, value, checked, number
   of matches, list row) in the same answer: that checks the outcome
   without a `getDom` call.

   To test a suspected id collision in a list, delete an item before adding
   one (delete, add, delete again): adding first only re-renders the list,
   while an id computed from the length (`items.length + 1`) repeats after a
   delete. `getProblems` reports duplicate keys on the commit that made them.
4. **Fix the code, save, then `afterEdit()`.** It reports the errors,
   renders and problems since the HMR update. An update that landed before
   the call counts (every update since the previous `afterEdit()`, within a
   minute); without one it waits for the next. Problems from before the
   update, such as a render loop that stopped once the new code ran, are
   listed separately as possibly fixed. A Vite compile error and a full
   reload (state reset) are reported as such.

   If no update lands, or the page doesn't answer, don't inspect the old
   page further: the answer says when the page last checked in (it does
   every 2s unless its main thread is blocked, by a render loop for
   example) and which edits the dev server saw that the page hasn't
   applied. Reload once (the MCP `reload` tool sends Vite's own full-reload
   when the page is too busy to answer), then check again. A reload also
   stops effects and subscriptions the old code leaked.

`getNetwork()` lists `fetch()` requests (status, content type, the line that
made it; a JSON parse error on an HTML response points here).
`getConsole({ level })` lists console output. `getRenders({ format: "summary" })`
gives one line per component. Re-render rows include synchronous DOM mutation
records for the component and its children when observation is available.
Zero records can still mean property writes, listener changes or later work.

Use `getEffects({ since, last, target })` or MCP `get_renders` with
`format: "effects"` to check actual setup and cleanup order, including unmount.
The effects on a render row are those scheduled during the render.

`getRootIssues({ since })` and `getProblems()` report different Preact copies
using one live root and show hydration tag differences. Text checks compare
the first 4,096 characters across up to 256 text nodes, skipping scripts,
styles and textareas. Preact 10 exposes no hydration flag at the root, so
initial text changes there are informational and can include a first render
over existing markup.

## Recipes

### Dump the component tree

```js
await page.evaluate(() => __PREACT_DEVTOOLS_OVERLAY__.api.getTree({ format: "text" }));
// App #1938
//   Counter #1939
//   Stopwatch #1941 [class]
//   TodoItem #1942 [key="1"]
```

Use `{ root: "TodoList", depth: 2 }` to show only part of the tree.

### Inspect the component under a selector

```js
await page.evaluate(() =>
	__PREACT_DEVTOOLS_OVERLAY__.api.inspect("[data-testid=stopwatch]"),
);
// { id, name: "Stopwatch", kind: "class", path: "App > Stopwatch",
//   source: "/src/main.tsx:37:1", props: { label: "Class stopwatch" },
//   state: { running: false, seconds: 0 }, hooks: null, signals: null,
//   contexts: null, context: null }
```

`hooks` lists `useState`/`useReducer`/`useSignal`/… values in call order:
`{ hook: "useState", name: "count", index: 0, value: 1 }`. Custom hooks are
listed with their children. `name` is the variable the hook is assigned to,
added by the Vite plugin (`hookNames`); without it, hooks only have an index.
`inspect()` matches names to hooks by index. The Components tab's Hooks panel
matches them by position, so a hook called inside a library can shift the
names shown there. `signals` lists every signal the
component read during its last render, with its current value. `contexts`
lists the contexts it consumes (`useContext`, `contextType`) with their value
and the provider that supplies it:
`{ name: "Theme", value: "dark", provider: { id, path: "App > ThemeProvider > Theme.Provider" } }`.
A `provider` of `null` means no provider is mounted above it, so it gets the
default value.

### What re-rendered after an interaction, and why?

```js
const since = await page.evaluate(() => __PREACT_DEVTOOLS_OVERLAY__.api.mark());
await page.getByRole("checkbox").first().click();
await page.evaluate(
	since => __PREACT_DEVTOOLS_OVERLAY__.api.getRenders({ since, format: "text" }),
	since,
);
// [18] commit 4: App #1938 signal (todos[0].done: false → true) 0.5ms
// [19] commit 4: Stopwatch #1941 parent 0.1ms
// [20] commit 4: TodoItem #1942 props (todo.done: false → true) 0ms
// [21] commit 4: TodoItem #1943 parent 0ms
```

Lines also say which effects ran and why, and what set the state:

```txt
[40] commit 7: Results #12 hooks (data) 0.2ms ×240 (commits 7–246 in 1.2s, identical) ← set by its own useEffect[1]; ran useEffect[1] (deps changed: options: new object, same value)
```

Identical renders of one component collapse into one line with `×N`.
`— HMR update: src/app.tsx —` lines mark where an edit was applied.

The reasons are:

| Reason | Meaning |
| --- | --- |
| `mount` | First render. |
| `signal` | A signal the component read changed. |
| `hooks` | A `useState`/`useReducer` value changed. Keyed by the hook's variable name (`count: 0 → 1`), or `useState[<index>]` without the Vite plugin. |
| `state` | Class component `state` changed. |
| `props` | A prop changed value. |
| `context` | A consumed context's value changed. |
| `parent` | The parent re-rendered and passed new props with equal values. This is a candidate for `memo()`. |
| `force` | Nothing changed that we can see, e.g. `forceUpdate()`. |

`whyDidRender("TodoItem")` returns the last 5 renders of one component.
`startRecording()` and then `stopRecording({ format: "text" })` return the
renders and the signal updates in between.

### Components that remount

A component that unmounts and mounts again in the same commit loses its state
and DOM. That usually means an unstable or missing `key`, or a component type
that is created during render:

```js
await page.evaluate(() => __PREACT_DEVTOOLS_OVERLAY__.api.getRemounts({ format: "text" }));
// [22] App > RemountDemo > Inner remounted (no key: is the component type created during render, or the list unkeyed?)
// [40] App > TodoList > TodoItem remounted (key "0.31" → "0.77")
```

### Current value and readers of a signal

```js
await page.evaluate(() => __PREACT_DEVTOOLS_OVERLAY__.api.getSignals({ format: "text" }));
// todos = [{"id":1,"text":"Inspect a component","done":true},…] (signal, 1 updates, 4 subscribers, read by App #1938)
// remaining = 0 (computed, 1 updates, 1 subscribers)
// count = 0 (signal, 0 updates, 2 subscribers, created by SignalCounter #1940)
```

This lists every signal and computed created since page load, including ones
that were never read or never changed. Pass `{ limit }` to see more than 200,
or `{ name }` to see one. A computed's value is its cached value: listing
never makes a computed run.

`getSignalUpdates({ since, format: "text" })` shows what changed and in which
order. `getSignalGraph()` returns `{ nodes, links }`, including the
components that read each signal. The Vite plugin names signals after the
variable they're assigned to (`signalNames`); signals created without one
(e.g. `list.push(signal(0))`) show as `(anonymous signal)`, so give those a
name yourself (`signal(value, { name: "todos" })`). Signal data
needs `@preact/signals-debug`, which the Vite plugin adds when the project
uses signals.

### Leaked effects and signals created on every render

```js
await page.evaluate(() => __PREACT_DEVTOOLS_OVERLAY__.api.getLeaks({ format: "text" }));
// LeakyTicker: 1 effect (leakyEffect) still running after it unmounted. Dispose it in a cleanup, or use useSignalEffect().
// Chart #52: 12 computeds alive, created during 12 of its 12 re-renders. Create it once: useSignal(), useComputed(), useSignalEffect() or useMemo().
```

Effects created in a component's `useEffect`/`useLayoutEffect` callback
count as that component's ("created in its useEffect/useLayoutEffect").
Effects created anywhere else have no owner. A component is reported for creating on re-render only when it did so
on at least two re-renders and on more than half of them, so a `useMemo`
whose dependencies changed now and then doesn't count, and neither does one
the component keeps in a hook (`useMemo`, `useRef`, `useState`). Each
component instance is its own row.

### Edit state to test a hypothesis

```js
await page.evaluate(() => {
	const api = __PREACT_DEVTOOLS_OVERLAY__.api;
	api.update("Counter", "hook", 0, 41); // hook index from inspect().hooks
	api.update("Stopwatch", "state", "seconds", 10);
	api.update("TodoItem", "props", "todo.done", true); // until the parent re-renders
	api.update("App", "signal", 0, []); // sets the signal's .value; index from inspect().signals
});
```

## Without a browser: the MCP server

If you can't drive a browser, use the `preact-devtools-overlay-mcp` MCP
server. The page has to be open somewhere: ask the user to open it, or call
`open_page`, which opens it in a headless Chromium when the project has
Playwright. The Vite dev server relays each call to that tab.
`npx preact-devtools-overlay init` registers the server for Claude Code,
Cursor and VS Code.

```sh
claude mcp add preact-devtools -- npx preact-devtools-overlay-mcp
```

Or in `.mcp.json`:

```json
{ "mcpServers": { "preact-devtools": { "command": "npx", "args": ["preact-devtools-overlay-mcp"] } } }
```

The tools map to the methods above and return text by default:
`get_problems`, `get_errors`, `after_edit`, `interact`, `get_dom`,
`get_network`, `get_console`, `reload`, `open_page`, `list_tabs`,
`get_tree`, `find`, `inspect`, `get_renders`, `mark`, `get_signals`,
`get_signal_updates`, `get_signal_graph`, `status` and `update`. Targets
work the same, and `"#12"` is read as id 12. `whyDidRender`, `getRemounts`
and `getLeaks` have no tool of their own: `get_problems` with `component`
returns that component's problems, its last renders and why, its remounts
and its leaks.

- `after_edit` and `interact` end with the page's other current problems
  ("Whole page: …"), so a `get_problems` after them isn't needed.
  `interact` also says which lists grew or shrank ("ul.notes: 3 → 2 items").
- `after_edit` waits 5s for an update, 1.5s when no file changed on disk
  since the previous call.
- Render reasons: `mount`, `signal` (a signal it read changed), `hooks`
  (a `useState`/`useReducer` value), `state` (class state), `props`,
  `context`, `parent` (the parent re-rendered and passed equal props: a
  candidate for `memo()`), `force` (`forceUpdate()`).
- Errors cover render and effect errors, event handlers, uncaught errors,
  unhandled rejections, failed `fetch()`es, `console.error`/`warn` and Vite
  transform errors.

- It finds the running dev server whose Vite root is its working directory,
  a parent or a subdirectory (the dev server leaves its URL and token in
  `~/.cache/preact-devtools-overlay/`). Pass `--root <vite root>` if it
  can't.
- With several tabs open, calls go to the most recently focused visible tab.
  Pass `tab` (an id from `list_tabs`, or part of the URL) to pick one.
- To see what an interaction caused: `mark`, have the user (or an HMR
  update) do it, then `get_renders` with `since`.
- `update`, `interact` and `reload` change the page, so they're refused
  unless the project sets
  `preactDevtoolsOverlay({ agentBridge: { allowUpdate: true } })`.
- "No browser tab is connected": nobody has the app open, or the page isn't
  served by this dev server. A timeout says when the tab last checked in
  and which edits it hasn't applied: reload once.

Without MCP, POST `{ method, args, tab? }` to
`/__preact-devtools-overlay/api` with `Authorization: Bearer <token>` (from
`server.json`). `GET /__preact-devtools-overlay/tabs` lists the tabs.

## Keeping the overlay UI out of the way

For agent and CI runs, turn off the UI. The hooks and the API keep working:

```ts
preactDevtoolsOverlay({ overlay: process.env.CI ? false : true });
```

Or add `?devtools=off` to the page URL, which affects only that page load.

If you read the console rather than calling the API, use
`signalsConsoleLogging: "compact"` for one line per signal update:

```txt
[signals] signal todos[0].done: false → true
[signals] App re-rendered (todos)
```

Otherwise the launcher button sits in the bottom-right corner. It shows up in
screenshots and can sit on top of elements you want to click.
