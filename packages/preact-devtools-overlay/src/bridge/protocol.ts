/**
 * Shared by the three parts of the agent bridge:
 *
 *   MCP server / curl ──HTTP──► Vite dev server ──HMR websocket──► page
 *   (src/mcp.ts)                (src/bridge/server.ts)             (src/bridge/page.ts)
 *
 * Browser-safe: no Node imports.
 */

/** `POST { method, args?, tab? }` → `{ ok, result, tab }`. */
export const API_PATH = "/__preact-devtools-overlay/api";
/** `GET` → `{ tabs }`. */
export const TABS_PATH = "/__preact-devtools-overlay/tabs";

/** Custom HMR events (`import.meta.hot.send` / `server.ws.on`). */
export const EVENTS = {
	/** page → server: a tab connected, or reconnected. Payload: `TabState`. */
	hello: "preact-devtools-overlay:hello",
	/** page → server: url, title, visibility or focus changed. Payload: `TabState`. */
	state: "preact-devtools-overlay:state",
	/** server → page. Payload: `BridgeRequest`. */
	request: "preact-devtools-overlay:request",
	/** page → server. Payload: `BridgeResponse`. */
	response: "preact-devtools-overlay:response",
} as const;

/**
 * Agent API methods that can be called through the bridge. Everything here
 * only reads, except `update` (needs `agentBridge: { allowUpdate: true }`)
 * and the recording cursor of `startRecording` / `stopRecording`.
 */
export const BRIDGE_METHODS = [
	"help",
	"status",
	"getTree",
	"find",
	"inspect",
	"getRenders",
	"getEffects",
	"whyDidRender",
	"mark",
	"startRecording",
	"stopRecording",
	"getSignals",
	"getSignalUpdates",
	"getSignalGraph",
	"getLeaks",
	"getRemounts",
	"getErrors",
	"getProblems",
	"afterEdit",
	"getDom",
	"getNetwork",
	"getConsole",
	"update",
	"interact",
	"reload",
] as const;
export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

/** Methods that change the app's state. */
export const MUTATING_METHODS: ReadonlySet<string> = new Set(["update", "interact", "reload"]);

export function isBridgeMethod(method: unknown): method is BridgeMethod {
	return typeof method === "string" && (BRIDGE_METHODS as readonly string[]).includes(method);
}

/** What a page reports about itself. */
export interface TabState {
	url: string;
	title: string;
	/** `document.visibilityState === "visible"` */
	visible: boolean;
	/** `document.hasFocus()` */
	focused: boolean;
	/** `false` inside an iframe. */
	top: boolean;
	/** HMR updates the page applied since it loaded, and the files of the last one. */
	hmr?: { count: number; files: string[] };
}

/** A connected tab, as listed by `GET /__preact-devtools-overlay/tabs`. */
export interface TabInfo extends TabState {
	id: string;
	/** ms since epoch (server clock) the tab was last seen focused or visible. */
	lastActive: number;
	connectedAt: number;
	/** ms since epoch (server clock) of the tab's last message. Tabs check in every 2s while their main thread runs. */
	lastSeen: number;
	/** When (server clock) the tab applied its last HMR update, and the files. */
	lastUpdate?: { at: number; files: string[] };
	/**
	 * The last source file the dev server saw change after the tab's last
	 * update (or after it connected). The tab may not run that edit yet.
	 */
	unapplied?: { file: string; at: number };
	/** Source files the dev server saw change since it started (all tabs). */
	changes?: number;
	/** The tab requests go to when no `tab` is given. */
	default: boolean;
}

/** How often a tab checks in, in ms. */
export const HEARTBEAT_MS = 2000;

export interface BridgeRequest {
	id: number;
	method: BridgeMethod;
	args: unknown[];
}

export type BridgeResponse =
	| { id: number; ok: true; result: unknown; state: TabState }
	| { id: number; ok: false; error: string; code?: BridgeErrorCode; state?: TabState };

export type BridgeErrorCode =
	| "no-api"
	| "not-allowed"
	| "unknown-method"
	| "not-serializable"
	| "error";

/**
 * What the dev server writes to `server.json` (see `info.ts` for where), for
 * the MCP server to find it.
 */
export interface ServerInfo {
	/** Origin of the dev server, e.g. `http://localhost:5173`. `null` in middleware mode. */
	url: string | null;
	/** Send as `Authorization: Bearer <token>`. */
	token: string;
	pid: number;
	/** Vite root. */
	root: string;
	version: string;
}

export function seconds(ms: number): string {
	return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 100) / 10}s`;
}

export function ago(ms: number): string {
	const s = Math.max(0, ms) / 1000;
	if (s < 1) return "just now";
	if (s < 90) return `${Math.round(s)}s ago`;
	if (s < 5400) return `${Math.round(s / 60)}min ago`;
	return `${Math.round(s / 3600)}h ago`;
}

/**
 * Why a tab may not have answered, from what the server knows: when it last
 * checked in, which edit it last applied, and edits it hasn't.
 */
export function tabHealth(tab: TabInfo, now: number = Date.now()): { blocked: boolean; text: string } {
	const silent = now - tab.lastSeen;
	// Hidden tabs' timers are throttled (once a minute in Chrome).
	const blocked = tab.visible && silent > HEARTBEAT_MS * 2.5;
	const parts = [
		blocked
			? `It was last heard from ${ago(silent)} (it checks in every ${HEARTBEAT_MS / 1000}s), so its main thread looks blocked: a render loop, a long task or a debugger pause.`
			: !tab.visible && silent > HEARTBEAT_MS * 2.5
				? `It is hidden and was last heard from ${ago(silent)}: browsers throttle background tabs. Bring it to the front, or open the page in a visible tab.`
				: `It still checks in (last ${ago(silent)}), so it is busy, not frozen.`,
	];
	parts.push(
		tab.lastUpdate
			? `Its last HMR update was ${tab.lastUpdate.files.join(", ") || "(unknown file)"}, ${ago(now - tab.lastUpdate.at)}.`
			: `It has applied no HMR update since it loaded ${ago(now - tab.connectedAt)}.`,
	);
	if (tab.unapplied) {
		parts.push(
			`The dev server saw ${tab.unapplied.file} change ${ago(now - tab.unapplied.at)}, after that: if this page imports it, it doesn't run that edit yet.`,
		);
	}
	return { blocked, text: parts.join(" ") };
}
