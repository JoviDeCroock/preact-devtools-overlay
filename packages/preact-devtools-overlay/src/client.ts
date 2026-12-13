/**
 * Page-side hook. Must be evaluated before Preact's `preact/devtools` (or
 * `preact/debug`) module, because that module looks for
 * `window.__PREACT_DEVTOOLS__` once, at import time.
 *
 *   import "preact-devtools-overlay/client"; // first import of your app
 *   import "preact/debug";
 *
 * This is the in-page equivalent of the browser extension's `installHook`
 * content script, using the exact same adapter code.
 */
import { createHook } from "../vendor/preact-devtools/src/adapter/hook";
import { createPortForHook } from "../vendor/preact-devtools/src/adapter/adapter/port";
import {
	PROFILE_RELOAD,
	STATS_RELOAD,
} from "../vendor/preact-devtools/src/constants";
import { bindingsV10 } from "../vendor/preact-devtools/src/adapter/10/bindings";
import { bindingsV11 } from "../vendor/preact-devtools/src/adapter/11/bindings";
import { createStyleElement } from "./styles-registry.js";
import {
	isPageHookMessage,
	MAX_SESSION_EVENTS,
	type OverlayClientState,
} from "./shared.js";
import { ComponentTree, type Remount } from "./agent/tree.js";
import { SignalRegistry, createRenderContext } from "./agent/registry.js";
import { describeChange, toAgentValue } from "./agent/values.js";
import { RingBuffer } from "./agent/ring-buffer.js";
import { trackRoots } from "./agent/dom.js";
import type { EffectEvent, RootIssue } from "./agent/render-types.js";
import { instrumentRenders, type RenderLogEntry } from "./agent/render-log.js";
import { SignalsStore, watchSignalsDebug, type SignalUpdate } from "./agent/signals.js";
import { createAgentApi, type DuplicateKeyEntry } from "./agent/api.js";
import { createRenderSink } from "./agent/render-buffer.js";
import {
	createErrorLog,
	createHmrLog,
	weak,
	type ErrorEntry,
	type HmrEvent,
	type HotLike,
	type NetworkEntry,
	type ConsoleEntry,
} from "./agent/errors.js";

declare const __PDO_VERSION__: string;

/** Renders kept for the agent API. */
export type { AgentApi, Target, Format } from "./agent/api.js";
export type { RenderReason } from "./agent/render-types.js";
// Also brings the `window.__PREACT_DEVTOOLS_OVERLAY__` global into scope.
export type { OverlayClientState, OverlayClientConfig } from "./shared.js";

export const MAX_RENDER_LOG = 500;
/** Remounts kept for the agent API. */
export const MAX_REMOUNTS = 200;
/** Errors and warnings kept for the agent API. */
export const MAX_ERRORS = 200;
/** HMR updates kept for the agent API. */
export const MAX_HMR_EVENTS = 100;
/** fetch() requests kept for the agent API. */
export const MAX_REQUESTS = 200;
/** Console messages kept for the agent API. */
export const MAX_CONSOLE = 500;

let hmrLog: ReturnType<typeof createHmrLog> | null = null;
const pendingHot: HotLike[] = [];

/**
 * Records Vite's HMR updates and errors for the agent API (`getErrors()`,
 * markers in `getRenders()`, `waitForUpdate()`). The Vite plugin calls it
 * with `import.meta.hot`.
 */
export function watchHmr(hot: HotLike) {
	if (hmrLog) hmrLog.connect(hot);
	else pendingHot.push(hot);
}

function install() {
	if (window.__PREACT_DEVTOOLS_OVERLAY__) return;

	const config = window.__PREACT_DEVTOOLS_OVERLAY_CONFIG__ ?? {};
	const agentApi = config.agentApi !== false;

	// One counter for every buffer, so a single `mark()` cursor works for all.
	let seq = 0;
	const nextSeq = () => ++seq;

	const state: OverlayClientState = {
		version: __PDO_VERSION__,
		reusedExistingHook: !!window.__PREACT_DEVTOOLS__,
		attachEvents: [],
		reloadSession: null,
		signals: new SignalsStore(nextSeq),
	};
	window.__PREACT_DEVTOOLS_OVERLAY__ = state;
	watchSignalsDebug(window, api => state.signals!.attach(api));

	// Must be read before the hook consumes (and removes) these flags when
	// the first renderer attaches. When we reuse a hook we didn't install
	// (the browser extension's), the flags belong to that devtools instance.
	if (!state.reusedExistingHook) {
		try {
			if (localStorage.getItem(PROFILE_RELOAD) !== null) {
				state.reloadSession = { kind: "profile", events: [], truncated: false };
			} else if (localStorage.getItem(STATS_RELOAD) !== null) {
				state.reloadSession = { kind: "stats", events: [], truncated: false };
			}
		} catch {
			// Storage disabled: the hook can't read the flags either.
		}
	}

	// Agent API: a page-side copy of the component tree, fed by the same
	// messages the Components panel receives.
	const tree = new ComponentTree();
	const remounts = new RingBuffer<Remount & { time: number; path: string; afterHmr?: boolean }>(MAX_REMOUNTS, nextSeq);
	let treeBroken = false;
	const onHookEvent = (type: string, data: unknown) => {
		if (type !== "operation_v2" || treeBroken || !Array.isArray(data)) return;
		try {
			const applied = tree.apply(data);
			for (const r of applied.remounts) {
				const time = performance.now();
				const lastHmr = hmrLog?.lastUpdate()?.value;
				remounts.push({
					...r,
					time,
					path: tree.path(r.id).join(" > "),
					...(lastHmr && time - lastHmr.time < 2000 ? { afterHmr: true } : {}),
				});
			}
		} catch (err) {
			// A message we can't decode means the tree is out of sync for good.
			treeBroken = true;
			tree.clear();
			console.warn("[preact-devtools-overlay] agent API: lost track of the component tree.", err);
		}
	};

	window.addEventListener("message", e => {
		if (!isPageHookMessage(e, window)) return;
		const { type, data } = e.data;
		// With a hook we didn't install, messages are the only way to see commits.
		if (agentApi && state.reusedExistingHook) onHookEvent(type, data);
		// `attach` carries the renderer's feature flags (profiling, hooks,
		// render reasons) and is sent only once per renderer, so a panel that
		// mounts later would otherwise never see it.
		if (type === "attach") state.attachEvents.push({ type, data });

		const session = state.reloadSession;
		if (session) {
			if (session.events.length < MAX_SESSION_EVENTS) {
				session.events.push({ type, data });
			} else {
				session.truncated = true;
			}
		}
	});

	if (!state.reusedExistingHook) {
		const port = createPortForHook(window);
		if (agentApi) {
			// See every hook event synchronously, inside the commit that caused
			// it, so the agent API is up to date as soon as a render finished.
			const send = port.send;
			port.send = ((type: string, data: unknown) => {
				onHookEvent(type, data);
				return send(type as any, data as any);
			}) as typeof port.send;
		}
		window.__PREACT_DEVTOOLS__ = createHook(port);
	}

	if (agentApi) {
		const hook = window.__PREACT_DEVTOOLS__;
		const renders = new RingBuffer<RenderLogEntry>(MAX_RENDER_LOG, nextSeq);
		const hmr = new RingBuffer<HmrEvent>(MAX_HMR_EVENTS, nextSeq);
		// Repeats don't collapse across an HMR update: the old code's renders
		// and the new code's stay apart.
		let domEvents = 0;
		const pushRender = createRenderSink(
			renders,
			() => hmr.lastSeq,
			() => domEvents,
		);
		const errorBuffer = new RingBuffer<ErrorEntry>(MAX_ERRORS, nextSeq);
		const requests = new RingBuffer<NetworkEntry>(MAX_REQUESTS, nextSeq);
		const consoleLog = new RingBuffer<ConsoleEntry>(MAX_CONSOLE, nextSeq);
		const errors = createErrorLog(errorBuffer, undefined, requests, consoleLog);
		errors.install(window);
		const unmounts = new RingBuffer<{ name: string; time: number }>(MAX_RENDER_LOG, nextSeq);
		const effects = new RingBuffer<EffectEvent>(MAX_RENDER_LOG, nextSeq);
		const issues = new RingBuffer<RootIssue>(MAX_ERRORS, nextSeq);
		const checkRoot = trackRoots(issue => issues.push(issue));
		const duplicateKeys = new RingBuffer<DuplicateKeyEntry>(MAX_ERRORS, nextSeq);
		let storage: Storage | null = null;
		try {
			storage = window.sessionStorage;
		} catch {
			// Blocked (sandboxed iframe).
		}
		hmrLog = createHmrLog(hmr, errors, { currentSeq: () => seq, storage });
		for (const hot of pendingHot.splice(0)) hmrLog.connect(hot);
		const waitForUpdate = hmrLog.waitForUpdate;
		let commit = 0;
		const rendering = createRenderContext();
		const registry = new SignalRegistry(rendering);
		const hookNames = new WeakMap<object, Map<number, string>>();
		state.registry = registry;
		const attachPreact = hook?.attachPreact;
		if (typeof attachPreact === "function") {
			try {
				hook.attachPreact = (version: string, options: any, rendererConfig: any) => {
					const id = attachPreact.call(hook, version, options, rendererConfig);
					if (id !== -1 && options && rendererConfig) {
						try {
							instrumentRenders(
								options,
								rendererConfig,
								/^11\./.test(String(version)) ? bindingsV11 : bindingsV10,
								entries => entries.forEach(pushRender),
								() => ++commit,
								{
									rendering,
									hookNames,
									preact11: /^11[.]/.test(version),
									onRoot: (parent, vnode) => checkRoot(parent, vnode, options, version),
									onMismatch: issue => issues.push(issue),
									onEffect: (info, phase) => effects.push({
										name: info.name, hook: info.label, phase,
										time: performance.now(), component: weak(info.component),
									}),
									onRerender: c => registry.rerendered(c),
									onUnmount: (c, name) => {
										registry.unmounted(c);
										if (!/^(_st|ReactiveTextNode)$/.test(name)) unmounts.push({ name, time: performance.now() });
									},
									onError: (error, info) =>
										errors.add(info.phase, error, {
											...(info.name ? { name: info.name } : {}),
											component: weak(info.component),
											...(info.path ? { path: info.path } : {}),
										}),
									onDuplicateKeys: info =>
										duplicateKeys.push({
											time: performance.now(),
											parent: info.parent,
											owner: info.owner
												? { name: info.owner.name, ref: weak(info.owner.component), path: info.owner.path }
												: null,
											keys: info.keys,
										}),
									onEvent: e => {
										domEvents++;
										errors.eventStarted(e);
									},
								},
							);
						} catch (err) {
							console.warn("[preact-devtools-overlay] agent API: could not record renders.", err);
						}
					}
					return id;
				};
			} catch {
				// A frozen hook (not ours): the render log stays empty.
			}
		}

		state.api = createAgentApi({
			tree,
			renders,
			signals: state.signals!,
			registry,
			remounts,
			getRenderers: () => (hook?.renderers instanceof Map ? hook.renderers.values() : []),
			currentSeq: () => seq,
			version: __PDO_VERSION__,
			asyncTree: state.reusedExistingHook,
			hookNames,
			errors: errorBuffer,
			duplicateKeys,
			effects,
			issues,
			hmr,
			unmounts,
			requests,
			requestSource: errors.requestSource,
			consoleLog,
			waitForUpdate,
			lastUpdate: hmrLog.lastUpdate,
		});
	}

	// Styles for the element highlighter / render-update canvas, which are
	// rendered into the page itself (outside of the overlay's shadow root).
	const style = createStyleElement(document, "preact");
	(document.head || document.documentElement).appendChild(style);
}

if (typeof window !== "undefined") {
	install();
}

/**
 * Applies options to `@preact/signals-debug`. Pass its `setDebugOptions`:
 *
 *   import { setDebugOptions } from "@preact/signals-debug";
 *   configureSignalsDebug(setDebugOptions, { consoleLogging: false });
 *
 * Calling `setDebugOptions` alone isn't enough: signals-debug keeps a second
 * copy of its config for devtools, which it reports to the Signals panel and
 * re-applies whenever settings change there. That copy is only updated
 * through a `CONFIGURE_DEBUG` message.
 */
export function configureSignalsDebug(
	setDebugOptions: (options: { consoleLogging?: boolean }) => void,
	options: { consoleLogging?: boolean | "compact" } = {},
) {
	const compact = options.consoleLogging === "compact";
	const config = { consoleLogging: options.consoleLogging === true };
	if (compact) logCompactly();
	// Synchronously, so it applies to signals created right after this call.
	setDebugOptions(config);
	if (typeof window !== "undefined") {
		if (window.__PREACT_DEVTOOLS_OVERLAY__) {
			window.__PREACT_DEVTOOLS_OVERLAY__.signalsDebugConfig = config;
		}
		window.postMessage(
			{ type: "CONFIGURE_DEBUG", payload: config },
			window.location.origin,
		);
	}
}

let compactLogging = false;

/**
 * One line per signal update instead of signals-debug's grouped, emoji
 * console output, which flattens badly in Playwright/CDP console capture.
 */
function logCompactly() {
	const store = typeof window !== "undefined" ? window.__PREACT_DEVTOOLS_OVERLAY__?.signals : null;
	if (compactLogging || !store) return;
	compactLogging = true;
	const via = (u: SignalUpdate) => {
		if (!u.subscribedTo) return "";
		return ` (${store.known.get(u.subscribedTo)?.name ?? u.subscribedTo})`;
	};
	store.onUpdates((updates: SignalUpdate[]) => {
		for (const u of updates) {
			if (u.type === "update") {
				const lines = describeChange(u.signalName, toAgentValue(u.prevValue), toAgentValue(u.newValue));
				console.log(`[signals] ${u.signalType} ${lines.join(", ")}`);
			} else if (u.type === "component") {
				console.log(`[signals] ${u.signalName} re-rendered${via(u)}`);
			} else {
				console.log(`[signals] effect ${u.signalName} ran${via(u)}`);
			}
		}
	});
}

/**
 * Tracks every signal, computed and effect from now on (the agent API's
 * `getSignals()` inventory and `getLeaks()`). Call it before your app creates
 * any signals, with the classes your app uses:
 *
 *   import { Signal, computed, effect } from "@preact/signals";
 *   trackSignals(Signal, effect, computed);
 *
 * The Vite plugin does this for you. Returns whether tracking is active.
 */
export function trackSignals(Signal: unknown, effect: unknown, computed?: unknown): boolean {
	const registry = typeof window !== "undefined" ? window.__PREACT_DEVTOOLS_OVERLAY__?.registry : null;
	if (!registry) return false;
	try {
		return registry.install(Signal, effect, computed);
	} catch {
		return false;
	}
}
