/**
 * `preact-devtools-overlay/mcp`: a stdio MCP server that exposes the agent
 * API of a page open in the Vite dev server, for agents that can't drive a
 * browser. It talks to the dev server's agent bridge (`src/bridge/server.ts`),
 * which relays each call to the tab over the HMR websocket.
 *
 *   npx preact-devtools-overlay-mcp [--root <dir>] [--url <origin> --token <token>]
 *
 * JSON-RPC 2.0 over newline-delimited stdio, hand-rolled so the package has no
 * runtime dependencies. Implements the initialize handshake revisions up to
 * 2025-11-25.
 */
import { createBridgeClient, type BridgeClient, type BridgeClientOptions } from "./bridge/client.js";
import { ago, type BridgeMethod, type TabInfo } from "./bridge/protocol.js";
import { createPageOpener } from "./browser.js";

/** Where the dev server keeps its URL and token, for scripts that call the bridge directly. */
export { findServerInfo, serverInfoPath } from "./bridge/info.js";

declare const __PDO_VERSION__: string;
const VERSION = typeof __PDO_VERSION__ === "string" ? __PDO_VERSION__ : "0.0.0";

/** Newest first. Handshake-based revisions; 2026-07-28 and later dropped `initialize`. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** Longest text a tool returns, in characters. */
export const MAX_TOOL_TEXT = 100_000;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface JsonRpcMessage {
	jsonrpc?: unknown;
	id?: unknown;
	method?: unknown;
	params?: unknown;
	result?: unknown;
	error?: unknown;
}

export interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: string | number | null;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
}

export const ErrorCode = {
	ParseError: -32700,
	InvalidRequest: -32600,
	MethodNotFound: -32601,
	InvalidParams: -32602,
	InternalError: -32603,
} as const;

/** The part of the bridge client the tools need. */
export type ToolBridge = Pick<BridgeClient, "call" | "tabs">;

interface ToolDef {
	name: string;
	title: string;
	description: string;
	inputSchema: Record<string, unknown>;
	readOnly?: boolean;
	run(args: Record<string, unknown>, bridge: ToolBridge, context: ToolContext): Promise<string>;
}

/** What tools may need beyond the bridge. */
export interface ToolContext {
	/** Opens the app in a headless browser (needs Playwright in the project). */
	openPage?(options: { url?: string; headed?: boolean }): Promise<string>;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A full reload drops the tab mid-call: wait for it to come back. */
async function waitForTab(bridge: ToolBridge, ms: number): Promise<boolean> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		try {
			if ((await bridge.tabs()).length) return true;
		} catch {
			// The dev server may be restarting.
		}
		await sleep(250);
	}
	return false;
}

const INTERACTION = {
	type: "object",
	properties: {
		action: { type: "string", enum: ["click", "type", "press", "select", "check"] },
		target: {
			type: "string",
			description: 'CSS selector ("[data-testid=save]", "#email"), text=… to match visible text ("text=Save") or label=… for a form field by its label ("label=Show stats"). get_dom lists elements with a selector for each. Optional for press (defaults to the focused element).',
		},
		text: { type: "string", description: "type: the text, typed one character at a time (replaces the current value unless replace is false)." },
		replace: { type: "boolean" },
		key: { type: "string", description: 'press: a key name ("Enter", "Escape", "ArrowDown", "a").' },
		value: { type: "string", description: "select: the option value." },
		checked: { type: "boolean", description: "check: true (default) or false." },
	},
	required: ["action"],
	additionalProperties: false,
} as const;

const TAB = {
	type: "string",
	description:
		"Which tab to ask: a tab id from list_tabs, or part of its URL (e.g. \"/settings\"). Default: the most recently focused visible tab.",
} as const;
const TARGET_DESCRIPTION =
	'A component: its id ("#12" or "12", from get_tree/find; ids change on every page load), a component name ("TodoItem", must start with an uppercase letter) or a CSS selector ("[data-testid=save]").';
const FORMAT = {
	type: "string",
	enum: ["text", "json"],
	description: "\"text\" (default) is compact, one line per item. \"json\" returns structured data.",
} as const;
const SINCE = {
	type: "integer",
	description: "Only return entries recorded at or after this cursor (from the mark tool).",
} as const;

function schema(properties: Record<string, unknown>, required: string[] = []) {
	return {
		type: "object",
		properties: { ...properties, tab: TAB },
		...(required.length ? { required } : {}),
		additionalProperties: false,
	};
}

/** `"#12"` / `"12"` → 12, other strings stay names or selectors. */
export function toTarget(value: unknown): number | string {
	if (typeof value === "number") return value;
	if (typeof value !== "string" || !value.trim()) throw new Error("target must be a non-empty string");
	const m = /^#?(\d+)$/.exec(value.trim());
	return m ? Number(m[1]) : value;
}

function int(value: unknown, name: string): number | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	const n = typeof value === "string" ? Number(value) : value;
	if (typeof n !== "number" || !Number.isInteger(n)) throw new Error(`${name} must be an integer`);
	return n;
}

function str(value: unknown, name: string): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new Error(`${name} must be a string`);
	return value;
}

function bool(value: unknown, name: string): boolean | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "boolean") throw new Error(`${name} must be a boolean`);
	return value;
}

function format(args: Record<string, unknown>): "text" | "json" {
	const f = args.format ?? "text";
	if (f !== "text" && f !== "json") throw new Error('format must be "text" or "json"');
	return f;
}

/** Drops `undefined` values so the page sees the API's defaults. */
function opts(o: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function render(result: unknown): string {
	if (typeof result === "string") return result;
	return JSON.stringify(result, null, 2) ?? "null";
}

function tabLine(t: TabInfo): string {
	const flags = [
		t.visible ? "visible" : "hidden",
		t.focused ? "focused" : "",
		t.top ? "" : "iframe",
		t.default ? "default" : "",
	].filter(Boolean);
	const now = Date.now();
	const notes = [
		// Tabs check in every 2s while their main thread runs.
		t.lastSeen && now - t.lastSeen > 5000 ? `last heard from ${ago(now - t.lastSeen)}` : "",
		t.unapplied ? `hasn't applied the edit to ${t.unapplied.file} (${ago(now - t.unapplied.at)})` : "",
	].filter(Boolean);
	return `${t.id}  ${t.url}${t.title ? `  "${t.title}"` : ""}  (${flags.join(", ")})${notes.length ? `  ${notes.join("; ")}` : ""}`;
}

async function callApi(
	bridge: ToolBridge,
	method: BridgeMethod,
	args: unknown[],
	tabArg: unknown,
): Promise<string> {
	const { result } = await bridge.call(method, args, str(tabArg, "tab"));
	return render(result);
}

export const TOOLS: ToolDef[] = [
	{
		name: "get_problems",
		title: "Problems (start here)",
		description:
			"Start here. Ranked list of what is wrong in the running app, most severe first: errors (render, effect, event handler, uncaught, unhandled rejections, console.error/warn, Vite transform errors), render loops (with the effect and dependency that cause them), frequent renders with no effect behind them (info: often an animation or a subscription), effects re-running because a dependency is a new object every render, lists keyed by index that keep stale state, duplicate keys (on the commit and interact step that made them), components remounting, signal/effect leaks and slow renders. Each problem names the component and what to call next. Pass `since` (from mark) to only see what happened after that point.",
		inputSchema: schema({ since: SINCE, format: FORMAT }),
		readOnly: true,
		run: (a, b) => callApi(b, "getProblems", [opts({ since: int(a.since, "since"), format: format(a) })], a.tab),
	},
	{
		name: "get_errors",
		title: "Errors and warnings",
		description:
			"Errors and warnings recorded since page load (last 200), oldest first: render errors and effect/lifecycle errors (with the component and its owner path), errors thrown by event handlers (with the event, element and component), uncaught errors, unhandled promise rejections, failed fetch() requests and unparsable JSON responses, console.error/console.warn (preact/debug warnings land here) and Vite errors (failed transforms, with the code frame). Each has the source location in the app's code (source-mapped) and the app's own stack frames; library frames (Preact, node_modules) are left out unless libraryFrames is true. Identical repeats are collapsed (×N).",
		inputSchema: schema({
			since: SINCE,
			last: { type: "integer", minimum: 1, description: "Only the last N. Default without since: 50." },
			libraryFrames: { type: "boolean", description: "Also show stack frames in libraries (node_modules, Vite's prebundled deps). Default false." },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(
				b,
				"getErrors",
				[opts({ since: int(a.since, "since"), last: int(a.last, "last"), libraryFrames: bool(a.libraryFrames, "libraryFrames"), format: format(a) })],
				a.tab,
			),
	},
	{
		name: "after_edit",
		title: "Check an edit",
		description:
			"Call after saving a source file to verify the edit: reports the errors, renders (one line per component) and problems from the HMR update on. Updates that already landed since the last after_edit count (so saving first, then calling, is fine; several saves are reported together); otherwise it waits up to `timeout` ms for one. Also reports a Vite compile error, and a full page reload (state was reset). If no update lands, or the page doesn't answer, it says what the dev server knows (when the page last checked in, which edits it hasn't applied): call reload once then, rather than inspecting the old page.",
		inputSchema: schema({
			timeout: { type: "integer", minimum: 1000, maximum: 120000, description: "How long to wait for an HMR update when none landed yet, in ms. Default 10000: updates usually land within a second." },
			since: { type: "integer", description: "Report the updates after this cursor (from mark) instead of those since the last after_edit." },
			format: FORMAT,
		}),
		readOnly: true,
		async run(a, b) {
			const timeout = int(a.timeout, "timeout") ?? 10_000;
			const since = int(a.since, "since");
			const tab = str(a.tab, "tab");
			const args = opts({ timeout, since, format: format(a) });
			try {
				const { result, tab: answered } = await b.call("afterEdit", [args], tab, { timeout: timeout + 10_000 });
				const text = render(result);
				// The page answered without an update: say whether the dev server
				// saw an edit this page didn't take.
				if (/^No HMR update/.test(text)) {
					const info = (await b.tabs().catch(() => [] as TabInfo[])).find(t => t.id === answered?.id);
					if (info?.unapplied) {
						const first = text.indexOf("\n");
						const note = ` The dev server saw ${info.unapplied.file} change ${ago(Date.now() - info.unapplied.at)}, but this page applied no update since: call reload once to run the current code, then check again.`;
						return first < 0 ? text + note : text.slice(0, first) + note + text.slice(first);
					}
				}
				return text;
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				if (!/closed before it answered/.test(message)) throw err;
				// The page reloaded (an edit HMR couldn't apply). The new page
				// knows it reloaded, so afterEdit there reports it right away.
				if (!(await waitForTab(b, 15_000))) {
					return "The page reloaded after the edit and hasn't come back within 15s. Check the dev server output, then call status.";
				}
				const { result } = await b.call("afterEdit", [opts({ timeout: 5000, format: format(a) })], tab, { timeout: 20_000 });
				return render(result);
			}
		},
	},
	{
		name: "interact",
		title: "Click, type, press keys",
		description:
			'Play the user in the connected tab: click, type into a field, press a key, pick a select option, toggle a checkbox. Several steps run in order. Afterwards it reports what that caused: errors, renders (one line per component) and problems. Pass `read` to also get what the page shows afterwards (text, input values, checked state, how many elements match), instead of a get_dom call. When a target matches several elements (an "Add" button on every card), it says which one it used and gives a selector for only that one. Example: steps [{ "action": "type", "target": "[data-testid=search]", "text": "boom" }, { "action": "click", "target": "text=Save" }], read ["[data-testid=cart-count]"]. Changes app state, so the dev server rejects it unless the Vite plugin is configured with agentBridge: { allowUpdate: true }.',
		inputSchema: schema(
			{
				steps: { type: "array", items: INTERACTION, minItems: 1, description: "Interactions, run in order." },
				read: {
					type: "array",
					items: { type: "string" },
					description:
						'Targets to read after the steps (CSS selector, text=… or label=…): the number of matches and each one\'s text, value or checked state, with its list row. E.g. ["[data-testid=cart-count]", ".todo input[type=checkbox]"].',
				},
				format: FORMAT,
			},
			["steps"],
		),
		readOnly: false,
		async run(a, b) {
			if (!Array.isArray(a.steps) || !a.steps.length) throw new Error("steps must be a non-empty array");
			if (a.read !== undefined && (!Array.isArray(a.read) || a.read.some(r => typeof r !== "string"))) {
				throw new Error("read must be an array of strings");
			}
			const { result } = await b.call("interact", [a.steps, opts({ format: format(a), read: a.read })], str(a.tab, "tab"), {
				timeout: 30_000,
			});
			return render(result);
		},
	},
	{
		name: "get_dom",
		title: "Page elements",
		description:
			"What's on the page, for interact: headings and interactive elements (buttons, links, inputs, selects), one line each with their text, value/state, a selector to use with interact, and the component that rendered them. Repeated list rows are collapsed. Pass `selector` to look inside one part of the page.",
		inputSchema: schema({
			selector: { type: "string", description: 'Only inside this element (CSS selector or text=…).' },
			limit: { type: "integer", minimum: 1, description: "Max lines. Default 60." },
		}),
		readOnly: true,
		run: (a, b) => callApi(b, "getDom", [opts({ selector: str(a.selector, "selector"), limit: int(a.limit, "limit") })], a.tab),
	},
	{
		name: "get_network",
		title: "Network requests",
		description:
			"fetch() requests since page load (last 200): method, URL, status, content type, duration and the line in the app that made the request. Failed requests and unparsable responses also show up in get_errors.",
		inputSchema: schema({
			since: SINCE,
			last: { type: "integer", minimum: 1, description: "Only the last N. Default without since: 50." },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(b, "getNetwork", [opts({ since: int(a.since, "since"), last: int(a.last, "last"), format: format(a) })], a.tab),
	},
	{
		name: "get_console",
		title: "Console output",
		description:
			"Console output since page load (last 500): console.log/info/debug/warn/error, one line each, consecutive repeats collapsed (×N). Errors and warnings are also in get_errors, with stacks.",
		inputSchema: schema({
			since: SINCE,
			last: { type: "integer", minimum: 1, description: "Only the last N. Default without since: 100." },
			level: { type: "string", enum: ["log", "info", "debug", "warn", "error"] },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(
				b,
				"getConsole",
				[opts({ since: int(a.since, "since"), last: int(a.last, "last"), level: str(a.level, "level"), format: format(a) })],
				a.tab,
			),
	},
	{
		name: "reload",
		title: "Reload the page",
		description:
			"Reloads the tab (fresh state, e.g. after an edit HMR couldn't apply cleanly, or to drop effects and subscriptions the old code leaked) and waits for it to come back, then returns its problems. If the page is too busy to answer (a render loop), the dev server sends Vite's own full-reload instead. Needs agentBridge: { allowUpdate: true }.",
		inputSchema: schema({}),
		readOnly: false,
		async run(a, b) {
			const tabArg = str(a.tab, "tab");
			const before = new Set((await b.tabs().catch(() => [] as TabInfo[])).map(t => t.id));
			let url: string | undefined;
			let note = "";
			try {
				({
					tab: { url },
				} = await b.call("reload", [], tabArg, { timeout: 5000 }));
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				if (!/Sent Vite's full-reload/.test(message)) throw err;
				note = `The page didn't answer, so the dev server sent Vite's full-reload. `;
			}
			const end = Date.now() + 15_000;
			await sleep(300);
			while (Date.now() < end) {
				const tabs = await b.tabs().catch(() => [] as TabInfo[]);
				const fresh = tabs.filter(t => !before.has(t.id));
				const back = fresh.find(t => t.url === url) ?? fresh[0];
				if (back) {
					await sleep(1000);
					const { result } = await b.call("getProblems", [{ format: "text" }], back.id);
					return `${note}Reloaded (now tab ${back.id}).\n\n${render(result)}`;
				}
				await sleep(250);
			}
			return note
				? `${note}No new tab connected within 15s: the page's main thread is probably still blocked. Refresh it in the browser (or close it and call open_page), then call get_problems.`
				: "The page didn't come back within 15s after the reload. Check the dev server output, then call status.";
		},
	},
	{
		name: "open_page",
		title: "Open the app in a browser",
		description:
			"Opens the app in a headless Chromium (Playwright, from the project's node_modules) so the other tools have a tab to talk to, when no browser tab is connected. The page stays open until the MCP server exits. Default URL: the dev server's.",
		inputSchema: {
			type: "object",
			properties: {
				url: { type: "string", description: "Page to open. Default: the dev server URL. A path (\"/settings\") is resolved against it." },
				headed: { type: "boolean", description: "Show the browser window. Default false." },
			},
			additionalProperties: false,
		},
		readOnly: false,
		async run(a, _b, context) {
			if (!context.openPage) throw new Error("open_page is not available in this server.");
			return context.openPage(opts({ url: str(a.url, "url"), headed: bool(a.headed, "headed") }) as { url?: string; headed?: boolean });
		},
	},
	{
		name: "list_tabs",
		title: "List connected tabs",
		description:
			"List the browser tabs connected to the Vite dev server that can answer the other tools: id, URL, title, visibility and focus. The tab marked \"default\" answers when a tool is called without `tab`. Use this when several tabs are open, or when a tool says no tab is connected.",
		inputSchema: { type: "object", properties: {}, additionalProperties: false },
		readOnly: true,
		async run(_args, bridge) {
			const tabs = await bridge.tabs();
			if (!tabs.length) return "No tabs connected. Open the app in a browser (served by the Vite dev server).";
			return tabs.map(tabLine).join("\n");
		},
	},
	{
		name: "get_tree",
		title: "Component tree",
		description:
			'The Preact component tree of the page, like the Components tab of Preact Devtools. Text format is one component per line, indented by depth: `Name #id [class key="1"]`. Use `root` and `depth` to show only part of a large tree.',
		inputSchema: schema({
			root: { type: "string", description: `Only show the subtree under this component. ${TARGET_DESCRIPTION}` },
			depth: { type: "integer", minimum: 0, description: "How many levels to show below the roots. Default: 50." },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(
				b,
				"getTree",
				[opts({ root: a.root === undefined ? undefined : toTarget(a.root), depth: int(a.depth, "depth"), format: format(a) })],
				a.tab,
			),
	},
	{
		name: "find",
		title: "Find components",
		description:
			"Find components by name (\"TodoItem\") or by a CSS selector for DOM elements they rendered (\"[data-testid=save]\", \"main .card\"). Returns id, name, kind, key and owner path for each match.",
		inputSchema: schema(
			{
				query: { type: "string", description: "A component name (must start with an uppercase letter) or a CSS selector." },
				limit: { type: "integer", minimum: 1, description: "Maximum number of matches. Default: 20." },
			},
			["query"],
		),
		readOnly: true,
		run: (a, b) => callApi(b, "find", [toTarget(a.query), opts({ limit: int(a.limit, "limit") })], a.tab),
	},
	{
		name: "inspect",
		title: "Inspect a component",
		description:
			"Props, class state, hooks (useState/useReducer/useSignal/... values in call order, custom hooks with their children), signals the component read in its last render, the contexts it consumes with their value and the provider that supplies each (`provider: { id, path }`, or null for the default value), and the source location (file:line:column) of one component. Like selecting it in the Components tab, this re-runs its hooks to read them: inspect one component at a time, not every node of the tree, or pass hooks: false.",
		inputSchema: schema(
			{
				target: { type: "string", description: TARGET_DESCRIPTION },
				maxBytes: { type: "integer", minimum: 1000, description: "Cut the answer to about this many bytes. Default: 20000." },
				hooks: { type: "boolean", description: "Set to false to skip reading hooks (no re-run). Default: true." },
			},
			["target"],
		),
		readOnly: true,
		run: (a, b) =>
			callApi(
				b,
				"inspect",
				[toTarget(a.target), opts({ maxBytes: int(a.maxBytes, "maxBytes"), hooks: bool(a.hooks, "hooks") })],
				a.tab,
			),
	},
	{
		name: "why_did_render",
		title: "Why did a component render",
		description:
			"The last renders of one component with the reason and the values that changed. Reasons: mount, signal (a signal it read changed), hooks (useState/useReducer value changed), state (class state changed), props (a prop changed value), context (a consumed context's value changed), parent (parent re-rendered and passed equal props, a candidate for memo()), force (e.g. forceUpdate()).",
		inputSchema: schema(
			{
				target: { type: "string", description: TARGET_DESCRIPTION },
				last: { type: "integer", minimum: 1, description: "How many renders. Default: 5." },
				format: FORMAT,
			},
			["target"],
		),
		readOnly: true,
		run: (a, b) =>
			callApi(b, "whyDidRender", [toTarget(a.target), opts({ last: int(a.last, "last"), format: format(a) })], a.tab),
	},
	{
		name: "get_renders",
		title: "Render log",
		description:
			"Every component render recorded since page load (last 500), oldest first, with the commit, the reason (mount, signal, hooks, state, props, context, parent, force) and the changed values, the effects the render ran (with the dependencies that changed) and which effect set the state that caused it. Identical renders are collapsed into one line with ×N. HMR updates show as \"— HMR update: file —\" lines. Example line: `[20] commit 4: TodoItem #1942 props (todo.done: false → true) 0ms`. To see what one interaction caused: call mark, have the interaction happen, then call this with `since`. Without `since`, returns the last 50. format \"summary\": one line per component (render counts by reason).",
		inputSchema: schema({
			since: SINCE,
			last: { type: "integer", minimum: 1, description: "Only the last N renders." },
			target: { type: "string", description: `Only renders of this component. ${TARGET_DESCRIPTION}` },
			format: { ...FORMAT, enum: ["text", "json", "summary"], description: `${FORMAT.description} "summary" is one line per component.` },
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(
				b,
				"getRenders",
				[
					opts({
						since: int(a.since, "since"),
						last: int(a.last, "last"),
						target: a.target === undefined ? undefined : toTarget(a.target),
						format: a.format === "summary" ? "summary" : format(a),
					}),
				],
				a.tab,
			),
	},
	{
		name: "mark",
		title: "Mark a point in time",
		description:
			"Returns a cursor. Pass it as `since` to get_renders or get_signal_updates to only see what happened after this call, e.g. after the user clicked something or after an HMR update.",
		inputSchema: schema({}),
		readOnly: true,
		async run(a, b) {
			const { result } = await b.call("mark", [], str(a.tab, "tab"));
			return `since: ${render(result)}`;
		},
	},
	{
		name: "get_signals",
		title: "Signals",
		description:
			"Every Preact signal and computed the page created since load, including ones never read: current value, number of updates, number of subscribers, which components read them and which component created them. A computed's value is its cached value (listing never runs it). Name signals (`signal(v, { name: \"todos\" })`) to find them easily.",
		inputSchema: schema({
			name: { type: "string", description: "Only the signal(s) with this name." },
			limit: { type: "integer", minimum: 1, description: "Maximum number of signals. Default: 200." },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(b, "getSignals", [opts({ name: str(a.name, "name"), limit: int(a.limit, "limit"), format: format(a) })], a.tab),
	},
	{
		name: "get_signal_updates",
		title: "Signal updates",
		description:
			"Signal and computed value changes recorded since page load (last 2000), oldest first, with previous and new values and what triggered recomputations. Without `since`, returns the last 100.",
		inputSchema: schema({
			since: SINCE,
			last: { type: "integer", minimum: 1, description: "Only the last N updates." },
			name: { type: "string", description: "Only updates of the signal with this name." },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(
				b,
				"getSignalUpdates",
				[opts({ since: int(a.since, "since"), last: int(a.last, "last"), name: str(a.name, "name"), format: format(a) })],
				a.tab,
			),
	},
	{
		name: "get_signal_graph",
		title: "Signal dependency graph",
		description:
			"The signal dependency graph as JSON `{ nodes, links }`: signals, computeds, effects and the components that read them, with links from each dependency to its dependents.",
		inputSchema: schema({}),
		readOnly: true,
		run: (a, b) => callApi(b, "getSignalGraph", [], a.tab),
	},
	{
		name: "get_leaks",
		title: "Leaked effects and signals",
		description:
			"Effects still running after the component that created them unmounted (dispose them in a cleanup, or use useSignalEffect()), and components that create signals, computeds or effects on most re-renders without keeping them in a hook (use useSignal(), useComputed(), useSignalEffect() or useMemo()). Only knows about what components create while they render. One row per component instance.",
		inputSchema: schema({ format: FORMAT }),
		readOnly: true,
		run: (a, b) => callApi(b, "getLeaks", [opts({ format: format(a) })], a.tab),
	},
	{
		name: "get_remounts",
		title: "Remounted components",
		description:
			"Components that unmounted and mounted again in the same commit, losing their state and DOM: an unstable or missing `key` (e.g. `key={Math.random()}` or an index key in a reordered list), or a component type created during render. Each row has the owner path and the old and new key. Without `since`, returns the last 50.",
		inputSchema: schema({
			since: SINCE,
			last: { type: "integer", minimum: 1, description: "Only the last N remounts." },
			format: FORMAT,
		}),
		readOnly: true,
		run: (a, b) =>
			callApi(b, "getRemounts", [opts({ since: int(a.since, "since"), last: int(a.last, "last"), format: format(a) })], a.tab),
	},
	{
		name: "status",
		title: "Devtools status",
		description:
			"Diagnostics for the tab: whether Preact attached (renderers > 0), number of components and roots, whether @preact/signals-debug is loaded, and buffer sizes. Use it when other tools return empty results.",
		inputSchema: schema({}),
		readOnly: true,
		async run(a, b) {
			const { result, tab } = await b.call("status", [], str(a.tab, "tab"));
			return `tab ${tab.id}: ${tab.url}\n${render(result)}`;
		},
	},
	{
		name: "update",
		title: "Edit component state",
		description:
			'Change a value in a live component to test a hypothesis: kind "props" | "state" | "context" with a dot path ("todo.done"), or "hook" | "signal" with the index from inspect(). Changes app state, so the dev server rejects it unless the Vite plugin is configured with agentBridge: { allowUpdate: true }.',
		inputSchema: schema(
			{
				target: { type: "string", description: TARGET_DESCRIPTION },
				kind: { type: "string", enum: ["props", "state", "context", "hook", "signal"] },
				path: { type: "string", description: 'Dot path for props/state/context ("todo.done"), index for hook/signal ("0").' },
				value: { description: "The new value (any JSON value)." },
			},
			["target", "kind", "path", "value"],
		),
		readOnly: false,
		async run(a, b) {
			const kind = str(a.kind, "kind")!;
			const path = kind === "hook" || kind === "signal" ? int(a.path, "path") : str(a.path, "path");
			await b.call("update", [toTarget(a.target), kind, path, a.value], str(a.tab, "tab"));
			return "Updated.";
		},
	},
];

const INSTRUCTIONS = `Reads the live Preact app in a browser tab open on the Vite dev server (preact-devtools-overlay): problems, errors, the component tree, render reasons, effects and signals. Start with get_problems: it ranks what is wrong and says what to call next. The page must be open in a browser; if a tool says no tab is connected, call open_page (headless) or ask the user to open it. To reproduce a bug: get_dom to see the elements and their selectors, then interact (click/type), which reports what the interaction caused. To verify a fix: save the file, then after_edit. Component ids change on every page load: get them from get_tree or find, or use component names and CSS selectors. To see what something re-rendered and why: mark, let it happen, then get_renders with since.`;

function truncate(text: string): string {
	if (text.length <= MAX_TOOL_TEXT) return text;
	return `${text.slice(0, MAX_TOOL_TEXT)}\n… (${text.length - MAX_TOOL_TEXT} more characters cut. Narrow the query, e.g. get_tree with root and depth.)`;
}

function isId(id: unknown): id is string | number {
	return typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

export interface McpServerOptions {
	bridge: ToolBridge;
	/** Opens the app in a headless browser, for `open_page`. */
	openPage?: ToolContext["openPage"];
	version?: string;
	/** Called with diagnostics. Defaults to nothing (stdout is the protocol channel). */
	log?(message: string): void;
}

/**
 * The protocol, without a transport: `handle()` takes one parsed JSON-RPC
 * message and returns the response to write, or `null` for notifications.
 */
export function createMcpServer(options: McpServerOptions) {
	const { bridge } = options;
	const version = options.version ?? VERSION;
	const tools = new Map(TOOLS.map(t => [t.name, t]));

	const ok = (id: string | number | null, result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });
	const fail = (id: string | number | null, code: number, message: string, data?: unknown): JsonRpcResponse => ({
		jsonrpc: "2.0",
		id,
		error: { code, message, ...(data !== undefined ? { data } : {}) },
	});

	async function callTool(params: Record<string, unknown>) {
		const tool = typeof params.name === "string" ? tools.get(params.name) : undefined;
		if (!tool) return null;
		const args = params.arguments ?? {};
		try {
			if (typeof args !== "object" || Array.isArray(args) || args === null) {
				throw new Error("arguments must be an object");
			}
			const text = await tool.run(args as Record<string, unknown>, bridge, { openPage: options.openPage });
			return { content: [{ type: "text", text: truncate(text) }] };
		} catch (err) {
			// Tool errors go back to the model, which can correct the call.
			return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
		}
	}

	async function handle(message: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
		if (Array.isArray(message)) {
			// JSON-RPC batches (only allowed by 2025-03-26, harmless to accept).
			if (!message.length) return fail(null, ErrorCode.InvalidRequest, "Empty batch");
			const out = (await Promise.all(message.map(m => handleOne(m)))).filter((r): r is JsonRpcResponse => r !== null);
			return out.length ? out : null;
		}
		return handleOne(message);
	}

	async function handleOne(message: unknown): Promise<JsonRpcResponse | null> {
		if (!message || typeof message !== "object" || Array.isArray(message)) {
			return fail(null, ErrorCode.InvalidRequest, "Invalid request");
		}
		const msg = message as JsonRpcMessage;
		const hasId = "id" in msg && msg.id !== undefined;
		const id = hasId && isId(msg.id) ? msg.id : null;
		if (msg.jsonrpc !== "2.0") return hasId ? fail(id, ErrorCode.InvalidRequest, 'jsonrpc must be "2.0"') : null;
		if (typeof msg.method !== "string") {
			// A response to a request we never send, or garbage.
			return hasId && !("result" in msg || "error" in msg) ? fail(id, ErrorCode.InvalidRequest, "Missing method") : null;
		}
		if (!hasId) return null; // Notifications: initialized, cancelled, … nothing to do.
		if (!isId(msg.id)) return fail(null, ErrorCode.InvalidRequest, "id must be a string or a number");

		const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
		try {
			switch (msg.method) {
				case "initialize": {
					const requested = params.protocolVersion;
					const protocolVersion =
						typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
							? requested
							: SUPPORTED_PROTOCOL_VERSIONS[0];
					return ok(id, {
						protocolVersion,
						capabilities: { tools: { listChanged: false } },
						serverInfo: { name: "preact-devtools-overlay", title: "Preact Devtools", version },
						instructions: INSTRUCTIONS,
					});
				}
				case "ping":
					return ok(id, {});
				case "tools/list":
					return ok(id, {
						tools: TOOLS.map(t => ({
							name: t.name,
							title: t.title,
							description: t.description,
							inputSchema: t.inputSchema,
							annotations: {
								title: t.title,
								readOnlyHint: !!t.readOnly,
								...(t.readOnly ? {} : { destructiveHint: false, idempotentHint: true }),
								openWorldHint: false,
							},
						})),
					});
				case "tools/call": {
					const result = await callTool(params);
					if (!result) return fail(id, ErrorCode.InvalidParams, `Unknown tool: ${String(params.name)}`);
					return ok(id, result);
				}
				default:
					return fail(id, ErrorCode.MethodNotFound, `Method not found: ${msg.method}`);
			}
		} catch (err) {
			options.log?.(`internal error in ${msg.method}: ${err instanceof Error ? err.stack : String(err)}`);
			return fail(id, ErrorCode.InternalError, err instanceof Error ? err.message : String(err));
		}
	}

	return { handle };
}

export interface StdioStreams {
	stdin: { on(event: "data", cb: (chunk: string | Uint8Array) => void): unknown; on(event: "end", cb: () => void): unknown };
	stdout: { write(data: string): unknown };
}

/** Longest accepted message line, in characters (UTF-16 code units). */
export const MAX_LINE = 4 * 1024 * 1024;
/** Requests handled at once; more wait in a queue of `MAX_QUEUED`. */
export const MAX_CONCURRENT = 8;
export const MAX_QUEUED = 256;

/** Reads newline-delimited JSON-RPC from `stdin` and writes responses to `stdout`. */
export function serveStdio(server: ReturnType<typeof createMcpServer>, io: StdioStreams): Promise<void> {
	const decoder = new TextDecoder();
	let buffer = "";
	/** Dropping the rest of a line that was too long. */
	let skipping = false;
	/** One entry per message, batch members included. */
	const queue: Array<{ msg: Json; done(res: unknown): void }> = [];
	let running = 0;
	const outstanding = new Set<Promise<void>>();
	const write = (msg: unknown) => {
		io.stdout.write(JSON.stringify(msg) + "\n");
	};
	const failure = (id: unknown, code: number, message: string) => ({
		jsonrpc: "2.0",
		id: (typeof id === "string" || typeof id === "number" ? id : null) as string | number | null,
		error: { code, message },
	});

	const pump = () => {
		while (running < MAX_CONCURRENT && queue.length) {
			const job = queue.shift()!;
			running++;
			server
				.handle(job.msg)
				.then(
					res => job.done(res),
					err => job.done(failure((job.msg as JsonRpcMessage)?.id, ErrorCode.InternalError, String(err))),
				)
				.finally(() => {
					running--;
					pump();
				});
		}
	};
	const run = (msg: Json) =>
		new Promise<unknown>(resolve => {
			queue.push({ msg, done: resolve });
			pump();
		});
	const track = (p: Promise<void>) => {
		outstanding.add(p);
		void p.finally(() => outstanding.delete(p));
	};

	const onLine = (line: string) => {
		if (!line.trim()) return;
		if (line.length > MAX_LINE) {
			write(failure(null, ErrorCode.InvalidRequest, `Message longer than ${MAX_LINE} characters.`));
			return;
		}
		let parsed: Json;
		try {
			parsed = JSON.parse(line);
		} catch {
			write(failure(null, ErrorCode.ParseError, "Parse error"));
			return;
		}
		// Batch members count, and run, one by one like single messages.
		const batch = Array.isArray(parsed) && parsed.length > 0 ? (parsed as Json[]) : null;
		// Free running slots take messages straight away.
		const room = MAX_QUEUED - queue.length + Math.max(0, MAX_CONCURRENT - running);
		if ((batch ? batch.length : 1) > room) {
			write(failure(batch ? null : (parsed as JsonRpcMessage)?.id, ErrorCode.InternalError, "Too many requests at once. Wait for answers first."));
			return;
		}
		// Requests are answered as they finish, not in order.
		if (batch) {
			track(
				Promise.all(
					batch.map(m =>
						// A batch inside a batch is invalid, not another batch.
						Array.isArray(m) ? Promise.resolve(failure(null, ErrorCode.InvalidRequest, "Invalid request")) : run(m),
					),
				).then(results => {
					const out = results.filter(r => r != null);
					if (out.length) write(out);
				}),
			);
		} else {
			track(
				run(parsed).then(res => {
					if (res) write(res);
				}),
			);
		}
	};

	return new Promise(resolve => {
		io.stdin.on("data", chunk => {
			buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
			let nl: number;
			while ((nl = buffer.indexOf("\n")) !== -1) {
				const line = buffer.slice(0, nl).replace(/\r$/, "");
				buffer = buffer.slice(nl + 1);
				if (skipping) skipping = false;
				else onLine(line);
			}
			if (buffer.length > MAX_LINE) {
				buffer = "";
				if (!skipping) write(failure(null, ErrorCode.InvalidRequest, `Message longer than ${MAX_LINE} characters.`));
				skipping = true;
			}
		});
		io.stdin.on("end", () => {
			if (!skipping) onLine(buffer);
			buffer = "";
			const settle = (): Promise<void> =>
				outstanding.size ? Promise.allSettled([...outstanding]).then(settle) : Promise.resolve();
			void settle().then(() => resolve());
		});
	});
}

const USAGE = `Usage: preact-devtools-overlay-mcp [options]

MCP server (stdio) for the Preact devtools of a page open in the Vite dev server.

Options:
  --root <dir>     The Vite root to connect to: a dev server whose root is
                   this directory, a parent, or a subdirectory of it
                   (default: the current directory)
  --url <origin>   Dev server origin, e.g. http://localhost:5173 (default: from server.json)
  --token <token>  Bridge token (default: from server.json)
  --timeout <ms>   Request timeout (default: 15000)

Environment: PREACT_DEVTOOLS_OVERLAY_ROOT, PREACT_DEVTOOLS_OVERLAY_URL,
PREACT_DEVTOOLS_OVERLAY_TOKEN.`;

export function parseArgs(argv: string[], env: Record<string, string | undefined> = {}): BridgeClientOptions & { help?: boolean } {
	const out: BridgeClientOptions & { help?: boolean } = {
		root: env.PREACT_DEVTOOLS_OVERLAY_ROOT || undefined,
		url: env.PREACT_DEVTOOLS_OVERLAY_URL || undefined,
		token: env.PREACT_DEVTOOLS_OVERLAY_TOKEN || undefined,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
		const value = () => {
			const v = inline ?? argv[++i];
			if (v === undefined) throw new Error(`${flag} needs a value`);
			return v;
		};
		switch (flag) {
			case "--root":
				out.root = value();
				break;
			case "--url":
				out.url = value();
				break;
			case "--token":
				out.token = value();
				break;
			case "--timeout":
				out.timeout = Number(value());
				if (!Number.isFinite(out.timeout) || out.timeout <= 0) throw new Error("--timeout must be a positive number");
				break;
			case "-h":
			case "--help":
				out.help = true;
				break;
			default:
				throw new Error(`Unknown option ${arg}`);
		}
	}
	return out;
}

/** Entry point of the `preact-devtools-overlay-mcp` bin. */
export async function runMcpServer(argv: string[] = process.argv.slice(2)): Promise<void> {
	let options: ReturnType<typeof parseArgs>;
	try {
		options = parseArgs(argv, process.env);
	} catch (err) {
		process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}\n`);
		process.exitCode = 2;
		return;
	}
	if (options.help) {
		process.stdout.write(`${USAGE}\n`);
		return;
	}
	const bridge = createBridgeClient(options);
	const browser = createPageOpener({ root: options.root, url: options.url, bridge });
	const server = createMcpServer({
		bridge,
		openPage: browser.open,
		log: message => process.stderr.write(`[preact-devtools-overlay-mcp] ${message}\n`),
	});
	try {
		await serveStdio(server, { stdin: process.stdin, stdout: process.stdout });
	} finally {
		await browser.close();
	}
}
