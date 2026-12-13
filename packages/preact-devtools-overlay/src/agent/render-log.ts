/**
 * "Why did this render?" for every component render, with values.
 *
 * The devtools adapter only computes render reasons while the Profiler
 * records (with "Capture render reasons"), and then only as key names. Here
 * we install our own, lightweight `options` hooks next to the adapter's and
 * keep a snapshot of each component's props, state, stateful hook values and
 * the signals it read during its last render. When it renders again, the
 * difference is the reason.
 */
import { compareInitialText, observeRenders } from "./dom.js";
import type { RootIssue } from "./render-types.js";
import type { Options } from "preact";
import type { PreactBindings } from "../../vendor/preact-devtools/src/adapter/shared/bindings";
import type { RendererConfig } from "../../vendor/preact-devtools/src/adapter/shared/renderer";
import { signalName, toAgentValue, type ValueLimits } from "./values.js";
import type { Change, EffectRun, RenderCause, RenderLogEntry, RenderReason } from "./render-types.js";
import type { RenderContext } from "./registry.js";
import { consumedContexts } from "./contexts.js";
import { depNames } from "./deps.js";

export type { Change, EffectRun, RenderCause, RenderLogEntry, RenderReason };

interface Snapshot {
	props: Record<string, unknown>;
	state: Record<string, unknown> | null;
	hooks: Map<number, unknown>;
	signals: Map<object, { version: number; value: unknown }>;
	contexts: Map<object, { name: string; value: unknown }>;
	/** Number of siblings (the parent's children), for index key checks. */
	siblings: number;
}

export interface RenderObserver {
	/** Updated while a component renders; read by the signal registry. */
	rendering?: RenderContext;
	onRerender?(component: object): void;
	onUnmount?(component: object, name: string): void;
	/** Filled with hook names (by component, then hook index). */
	hookNames?: WeakMap<object, Map<number, string>>;
	/** A component threw while rendering, or in an effect/lifecycle method. */
	onError?(
		error: unknown,
		info: { phase: "render" | "effect"; name: string | null; component: object | null; path: string },
	): void;
	/** Preact is about to call an event handler (`options.event`). */
	onEvent?(event: Event): void;
	/** Children of one parent started sharing a key (once per new set of duplicates). */
	onDuplicateKeys?(info: DuplicateKeys): void;
	onEffect?(info: RunningEffect, phase: "setup" | "cleanup"): void;
	onRoot?(parent: object, vnode: unknown): void;
	onMismatch?(issue: RootIssue): void;
	preact11?: boolean;
}

export interface DuplicateKeys {
	/** `<ul>` or a component name. */
	parent: string;
	/** The component that rendered the parent, and its owner path. */
	owner: { name: string; component: object | null; path: string } | null;
	keys: Array<{ key: string; count: number; children: string[] }>;
}

const CHANGE_LIMITS: ValueLimits = { depth: 2, breadth: 10, string: 120 };

function change(key: string, prev: unknown, next: unknown): Change {
	return {
		key,
		prev: toAgentValue(prev, CHANGE_LIMITS),
		next: toAgentValue(next, CHANGE_LIMITS),
	};
}

function shallowChanges(
	prev: Record<string, unknown> | null,
	next: Record<string, unknown> | null,
): Change[] {
	const a = prev ?? {};
	const b = next ?? {};
	const out: Change[] = [];
	for (const key in a) {
		if (key === "__source" || key === "__self") continue;
		if (!(key in b) || !Object.is(a[key], b[key])) out.push(change(key, a[key], b[key]));
	}
	for (const key in b) {
		if (key === "__source" || key === "__self") continue;
		if (!(key in a)) out.push(change(key, undefined, b[key]));
	}
	return out;
}

/** Signals (and computeds) the component's signals updater currently tracks. */
function trackedSignals(component: any): Map<object, { version: number; value: unknown }> {
	const out = new Map<object, { version: number; value: unknown }>();
	// `_updater` / `_sources` / `_source` / `_nextSource` / `_version`, as
	// mangled by @preact/signals (see its mangle.json).
	const updater = component.__$u;
	let node = updater?.s;
	const seen = new Set();
	while (node != null && !seen.has(node)) {
		seen.add(node);
		const signal = node.S;
		if (signal && typeof signal.peek === "function") {
			let value: unknown;
			try {
				value = signal.peek();
			} catch (err) {
				value = err;
			}
			out.set(signal, { version: signal.i, value });
		}
		node = node.n;
	}
	return out;
}

function isSignalTextComponent(type: any): boolean {
	return type.displayName === "_st" || type.displayName === "ReactiveTextNode";
}

export interface RenderInstrumentation {
	teardown(): void;
}

/**
 * Hooks into `options` of one Preact copy. Must be called after the
 * devtools adapter installed its own hooks (`hook.attachPreact`).
 */
const WRAPPED = Symbol("preact-devtools-overlay:effect");

/** The effect running right now, while it may set state. */
interface RunningEffect {
	label: string;
	name: string;
	component: object;
}


/** Start of a function's source, whitespace collapsed. */
function sourceOf(fn: unknown, max = 80): string | undefined {
	if (typeof fn !== "function") return undefined;
	try {
		const src = Function.prototype.toString.call(fn).replace(/\s+/g, " ").trim();
		return src.length > max ? `${src.slice(0, max)}…` : src;
	} catch {
		return undefined;
	}
}

/** Preact's hooks state of a component (`__hooks`, mangled `__H`). */
function hooksOf(c: any): any {
	return c.__hooks ?? c.__H;
}

export function instrumentRenders(
	options: Options,
	config: RendererConfig,
	bindings: PreactBindings<any>,
	onCommit: (entries: RenderLogEntry[]) => void,
	nextCommit: () => number,
	observer: RenderObserver = {},
): RenderInstrumentation {
	const rendering = observer.rendering;
	const o = options as any;
	// Mangled names only: Preact's builds only read those. Never set the
	// unmangled ones (`_hook`): the devtools adapter prefers them when it
	// re-wraps, and a stale one would cut @preact/signals out of the chain.
	const prevRoot = o.__;
	const prevDiff = o.__b;
	const prevRender = o.__r;
	const prevDiffed = options.diffed;
	const prevCommit = o.__c;
	const prevUnmount = options.unmount;
	const prevCatchError = o.__e;
	const prevHook = o.__h;
	const prevHookName = o.__a;
	const prevEvent = (options as any).event;

	const snapshots = new WeakMap<object, Snapshot>();
	// Effect dependencies (hook state `_args`, mangled `__H`) as of the last
	// commit, by component then hook index. Read before the render replaces
	// them.
	const effectArgs = new WeakMap<object, unknown[]>();
	// Which effect set state on which component, until that component renders.
	const causes = new WeakMap<object, RunningEffect>();
	let runningEffect: RunningEffect | null = null;
	let restoreSetState: (() => void) | null = null;
	// Weak: a render that throws never reaches `diffed`, and its component
	// may never be unmounted either.
	const renderStart = new WeakMap<object, number>();
	let pending: RenderLogEntry[] = [];
	const hasWeakRef = typeof WeakRef !== "undefined";

	// Hook names, from `addHookName(useState(0), "count")` (injected by the
	// Vite plugin or @preact/preset-vite). preact/hooks calls `options._hook`
	// (`__h`) for each hook, then `addHookName` calls `options._addHookName`
	// (`__a`) with the name: it belongs to the hook called last.
	const hookNames = observer.hookNames ?? new WeakMap<object, Map<number, string>>();
	let lastHookOwner: object | null = null;
	let lastHookIndex = -1;
	// The devtools adapter wraps both on the first render and must stay the
	// outermost `__h` (it trims a fixed number of stack frames). If it already
	// did (`__a` is set), leave hook names out rather than wrap it.
	const trackHookNames = typeof prevHookName !== "function";
	let active = true;
	const dom = observeRenders();
	let compare: ReturnType<typeof compareInitialText> | undefined;
	let previousMismatch: typeof o.__m;
	let installedMismatch = false;
	const mismatch = (vnode: any, nodes: (Node | null)[]) => {
		if (active) {
			compare = undefined;
			try {
				const available = nodes?.filter(Boolean).slice(0, 8).map(n => n!.nodeName.toLowerCase());
				const path = ownerPath(vnode);
				observer.onMismatch?.({
					kind: "hydration",
					source: "node",
					title: "Hydration node mismatch" + (path ? " in " + path : ""),
					detail: "Expected <" + (vnode.type ?? "#text") + ">, found " + (available?.join(", ") || "no matching nodes"),
				});
			} catch {
				// Diagnostics must never interrupt hydration.
			}
		}
		return previousMismatch?.(vnode, nodes);
	};

	function notifyEffect(info: RunningEffect, phase: "setup" | "cleanup") {
		if (!active) return;
		try {
			observer.onEffect?.(info, phase);
		} catch {
			// Still run the original callback.
		}
	}

	/**
	 * Wraps an effect callback (hook state `_value`, mangled `__`): nothing it
	 * creates is attributed to the component rendering meanwhile, and state it
	 * sets is attributed to it.
	 */
	const wrapEffect = (state: any, info: RunningEffect | null) => {
		const fn = state?.__;
		if (typeof fn !== "function" || fn[WRAPPED]) return;
		const wrapped = function (this: unknown, ...args: unknown[]) {
			if (rendering) rendering.suspended++;
			const outer = runningEffect;
			const outerOwner = rendering?.effectOwner ?? null;
			runningEffect = active ? info : null;
			const cleanup = { pending: false };
			if (rendering && info && active) rendering.effectOwner = { component: info.component, name: info.name, cleanup };
			try {
				if (info) notifyEffect(info, "setup");
				const result = fn.apply(this, args);
				if (!active || !info || !observer.onEffect || typeof result !== "function") return result;
				// Passive cleanup can run after unmount. Wait for it before
				// calling any signal effects created here leaks.
				cleanup.pending = true;
				return function (this: unknown, ...cleanupArgs: unknown[]) {
					notifyEffect(info, "cleanup");
					try {
						return result.apply(this, cleanupArgs);
					} finally {
						cleanup.pending = false;
					}
				};
			} finally {
				runningEffect = outer;
				if (rendering) {
					rendering.suspended--;
					rendering.effectOwner = outerOwner;
				}
			}
		};
		(wrapped as any)[WRAPPED] = fn;
		Object.defineProperty(wrapped, "name", { value: fn.name });
		state.__ = wrapped;
	};

	/**
	 * Notes which effect set state: hook setters call `component.setState()`,
	 * which function components inherit from `Component.prototype`.
	 */
	const watchSetState = (c: any) => {
		if (restoreSetState) return;
		let proto = Object.getPrototypeOf(c);
		while (proto && !Object.prototype.hasOwnProperty.call(proto, "setState")) {
			proto = Object.getPrototypeOf(proto);
		}
		const original = proto?.setState;
		if (typeof original !== "function") return;
		const setState = function (this: object, ...args: unknown[]) {
			if (runningEffect) causes.set(this, runningEffect);
			return original.apply(this, args);
		};
		proto.setState = setState;
		restoreSetState = () => {
			if (proto.setState === setState) proto.setState = original;
		};
	};

	const hook = (c: any, index: number, type: number) => {
		if (active) {
			lastHookOwner = c;
			lastHookIndex = index;
		}
		if (prevHook) prevHook(c, index, type);
	};

	const hookName = (name: unknown) => {
		if (active && lastHookOwner) {
			let names = hookNames.get(lastHookOwner);
			if (!names) hookNames.set(lastHookOwner, (names = new Map()));
			// "" marks a call the transform wrapped only to keep the adapter's
			// positional names aligned.
			if (name === "" || name == null) names.delete(lastHookIndex);
			else names.set(lastHookIndex, String(name));
			lastHookOwner = null;
		}
		if (typeof prevHookName === "function") prevHookName(name);
	};

	const notRendering = () => {
		lastHookOwner = null;
		if (rendering) {
			rendering.component = null;
			rendering.name = null;
			rendering.path = null;
		}
	};

	const root = (vnode: any, parent: any) => {
		// A new `render()` call. Anything still pending belongs to a render
		// that threw before it committed.
		pending = [];
		notRendering();
		dom.reset();
		compare = undefined;
		if (active && parent?.nodeType) {
			try {
				observer.onRoot?.(parent, vnode);
				// preact/debug can install its mismatch handler after attachPreact.
				if (observer.onMismatch && !installedMismatch) {
					previousMismatch = o.__m;
					o.__m = mismatch;
					installedMismatch = true;
				}
				const hydrating = !!(vnode?.__u & 32);
				if (vnode != null && !parent.__k && parent.firstChild && (!observer.preact11 || hydrating)) {
					compare = compareInitialText(parent, hydrating);
				}
			} catch {
				// Ignore custom containers without standard DOM traversal.
			}
		}
		if (prevRoot) prevRoot(vnode, parent);
	};

	const diff = (vnode: any) => {
		// Before a class component's constructor runs: anything it creates
		// must not be attributed to whatever rendered last.
		notRendering();
		if (prevDiff) prevDiff(vnode);
	};

	const render = (vnode: any, parent: any) => {
		lastHookOwner = null;
		const type = vnode.type;
		if (typeof type === "function" && type !== config.Fragment) {
			const c = bindings.getComponent(vnode);
			if (c) {
				// Named again as its hooks run (an edit may have moved them).
				if (trackHookNames) hookNames.get(c)?.clear();
				const list = hooksOf(c)?.__;
				if (Array.isArray(list) && list.length) {
					effectArgs.set(
						c,
						list.map((state: any) => state?.__H),
					);
				}
				if (active && snapshots.has(c)) dom.begin(c, c.__P);
				renderStart.set(c, performance.now());
				if (rendering) {
					const firstRender = !snapshots.has(c);
					rendering.render++;
					rendering.firstRender = firstRender;
					if (!firstRender) {
						try {
							observer.onRerender?.(c);
						} catch {
							// ignore
						}
					}
					let name: string | null = null;
					try {
						name = bindings.getDisplayName(vnode, config);
					} catch {
						// ignore
					}
					// preact/hooks runs the effects still pending from the last
					// render in its render hook, before or after this one. What
					// they create isn't the render's doing.
					const pendingEffects = hooksOf(c)?.__h;
					if (Array.isArray(pendingEffects)) {
						for (const state of pendingEffects) wrapEffect(state, null);
					}
					rendering.component = c;
					rendering.name = name;
					// Only computed when something asks (a signal created on a first render).
					rendering.path = () => ownerPath(vnode);
					if (prevRender) prevRender(vnode, parent);
					return;
				}
			}
		}
		if (prevRender) prevRender(vnode, parent);
	};

	// Per parent (DOM node or component): the duplicate keys last reported,
	// so a list that keeps them is reported once, on the commit that made them.
	const reportedKeys = new WeakMap<object, string>();
	const checkKeys = (vnode: any) => {
		const children = bindings.getActualChildren(vnode);
		if (!children || children.length < 2) return;
		let counts: Map<string, { count: number; children: Set<string> }> | null = null;
		// Runs for every element: allocate only for keyed children.
		let seen: Set<unknown> | null = null;
		for (const child of children) {
			if (child == null || child.key == null) continue;
			seen ??= new Set();
			if (!seen.has(child.key)) {
				seen.add(child.key);
				continue;
			}
			counts ??= new Map();
			const key = String(child.key);
			const g = counts.get(key) ?? { count: 1, children: new Set<string>() };
			g.count++;
			counts.set(key, g);
		}
		const isComponent = typeof vnode.type === "function" && vnode.type !== config.Fragment;
		let ownerVNode: any = null;
		for (let v = isComponent ? vnode : bindings.getVNodeParent(vnode); v != null; v = bindings.getVNodeParent(v)) {
			if (typeof v.type === "function" && v.type !== config.Fragment) {
				ownerVNode = v;
				break;
			}
		}
		// A fragment's first DOM node changes with its children: use its component.
		const id = (
			isComponent
				? bindings.getComponent(vnode)
				: vnode.type === config.Fragment
					? ownerVNode && bindings.getComponent(ownerVNode)
					: bindings.getDom(vnode)
		) as object | null;
		if (!id) return;
		if (!counts) {
			reportedKeys.delete(id);
			return;
		}
		const signature = [...counts].map(([k, g]) => `${k}×${g.count}`).join("|");
		if (reportedKeys.get(id) === signature) return;
		reportedKeys.set(id, signature);
		for (const child of children) {
			if (child == null || child.key == null) continue;
			const g = counts.get(String(child.key));
			if (g) g.children.add(typeof child.type === "function" ? bindings.getDisplayName(child, config) : `<${child.type}>`);
		}
		const owner: DuplicateKeys["owner"] = ownerVNode
			? { name: bindings.getDisplayName(ownerVNode, config), component: bindings.getComponent(ownerVNode), path: ownerPath(ownerVNode) }
			: null;
		observer.onDuplicateKeys!({
			parent: isComponent ? bindings.getDisplayName(vnode, config) : vnode.type === config.Fragment ? "a fragment" : `<${vnode.type}>`,
			owner,
			keys: [...counts].map(([key, g]) => ({ key, count: g.count, children: [...g.children] })),
		});
	};

	const diffed = (vnode: any) => {
		// The component's own render function has returned long ago (its
		// children render in between); nothing is rendering now.
		notRendering();
		if (prevDiffed) prevDiffed(vnode);
		if (active && observer.onDuplicateKeys) {
			try {
				checkKeys(vnode);
			} catch {
				// Never break the app because of the agent API.
			}
		}

		const type = vnode.type;
		if (typeof type !== "function" || type === config.Fragment) return;
		const c = bindings.getComponent(vnode);
		if (!c) return;
		const start = renderStart.get(c);
		// Not rendered in this pass (e.g. `shouldComponentUpdate` / memo bail-out).
		if (start === undefined) return;
		renderStart.delete(c);
		if (isSignalTextComponent(type)) return;

		try {
			record(vnode, c, start);
		} catch {
			// Never break the app because of the agent API.
		}
	};

	const siblingCount = (vnode: any): number => {
		try {
			const parent = bindings.getVNodeParent(vnode);
			const children = parent ? bindings.getActualChildren(parent) : null;
			if (!children) return 0;
			let n = 0;
			for (const child of children) if (child != null) n++;
			return n;
		} catch {
			return 0;
		}
	};

	const isIndexKey = (vnode: any): boolean => {
		const key = vnode.key;
		if (key == null || !/^\d+$/.test(String(key))) return false;
		let index: number = typeof vnode.__i === "number" ? vnode.__i : -1;
		if (index < 0) {
			try {
				const parent = bindings.getVNodeParent(vnode);
				index = parent ? bindings.getActualChildren(parent).indexOf(vnode) : -1;
			} catch {
				// ignore
			}
		}
		return index >= 0 && String(index) === String(key);
	};

	/**
	 * Effects this render scheduled: preact/hooks queues `useEffect`s in the
	 * hooks' `_pendingEffects` (`__h`) and `useLayoutEffect`s in the
	 * component's `_renderCallbacks` (`__h`). Wraps their callbacks to see what
	 * state they set; describes them only for re-renders.
	 */
	const scheduledEffects = (c: any, name: string, rerender: boolean): EffectRun[] => {
		const out: EffectRun[] = [];
		const hooks = hooksOf(c);
		const list = hooks?.__;
		const before = effectArgs.get(c);
		effectArgs.delete(c);
		if (!Array.isArray(list)) return out;
		const passive: unknown[] = Array.isArray(hooks.__h) ? hooks.__h : [];
		const layout: unknown[] = Array.isArray(c.__h) ? c.__h : [];
		if (!passive.length && !layout.length) return out;
		for (let index = 0; index < list.length; index++) {
			const state = list[index];
			if (!state || typeof state !== "object") continue;
			const hook = passive.includes(state)
				? "useEffect"
				: layout.includes(state)
					? "useLayoutEffect"
					: null;
			if (!hook) continue;
			const label = `${hook}[${index}]`;
			wrapEffect(state, { label, name, component: c });
			if (!rerender) continue;
			// Moved from `_pendingArgs` (`u`) to `_args` (`__H`) in `diffed`,
			// before or after this hook.
			const args = state.u ?? state.__H;
			const prevArgs = before?.[index];
			let deps: EffectRun["deps"];
			if (!Array.isArray(args)) {
				deps = "none";
			} else {
				const names = depNames(args);
				deps = [];
				const prevList = Array.isArray(prevArgs) ? prevArgs : [];
				for (let j = 0; j < Math.max(args.length, prevList.length); j++) {
					if (!Object.is(prevList[j], args[j])) {
						deps.push(change(names?.[j] ?? `dep[${j}]`, prevList[j], args[j]));
					}
				}
			}
			const run: EffectRun = { hook, index, deps };
			const source = sourceOf(state.__?.[WRAPPED] ?? state.__);
			if (source) run.source = source;
			out.push(run);
		}
		return out;
	};

	const record = (vnode: any, c: any, start: number) => {
		const hooks = new Map<number, unknown>();
		const list = bindings.getStatefulHooks(vnode);
		if (list) {
			for (let i = 0; i < list.length; i++) {
				if (list[i] && bindings.isUseReducerOrState(list[i])) {
					hooks.set(i, bindings.getStatefulHookValue(list[i]));
				}
			}
		}
		const state =
			c.state && typeof c.state === "object" && Object.keys(c.state).length > 0
				? { ...c.state }
				: null;
		const next: Snapshot = {
			props: vnode.props ?? {},
			state,
			hooks,
			signals: trackedSignals(c),
			contexts: consumedContexts(c, list),
			siblings: siblingCount(vnode),
		};
		const prev = snapshots.get(c);
		snapshots.set(c, next);
		const name = bindings.getDisplayName(vnode, config);
		watchSetState(c);
		const effects = scheduledEffects(c, name, !!prev);

		const entry: RenderLogEntry = {
			commit: 0,
			time: start,
			name,
			reason: "mount",
			reasons: [],
			durationMs: Math.round((performance.now() - start) * 1000) / 1000,
			component: hasWeakRef ? new WeakRef(c) : null,
		};

		const mutations = dom.end(c);
		if (mutations) entry.mutations = mutations;

		const cause = causes.get(c);
		if (cause) {
			causes.delete(c);
			entry.cause = {
				effect: cause.label,
				name: cause.name,
				component: hasWeakRef ? new WeakRef(cause.component) : null,
				self: cause.component === c,
			};
		}

		if (!prev) {
			entry.reasons.push("mount");
			pending.push(entry);
			return;
		}
		if (effects.length) entry.effects = effects;

		const signals: Change[] = [];
		for (const [signal, before] of prev.signals) {
			const now = (signal as any).i;
			if (now !== before.version) {
				let value: unknown;
				try {
					value = (signal as any).peek();
				} catch (err) {
					value = err;
				}
				signals.push(change(signalName(signal) ?? "(anonymous signal)", before.value, value));
			}
		}
		const hookChanges: Change[] = [];
		const names = hookNames.get(c);
		for (const [index, value] of next.hooks) {
			if (prev.hooks.has(index) && !Object.is(prev.hooks.get(index), value)) {
				const key = names?.get(index) ?? `useState[${index}]`;
				hookChanges.push(change(key, prev.hooks.get(index), value));
			}
		}
		const stateChanges = prev.state || next.state ? shallowChanges(prev.state, next.state) : [];
		const propChanges = prev.props !== next.props ? shallowChanges(prev.props, next.props) : [];
		const contextChanges: Change[] = [];
		for (const [ctx, now] of next.contexts) {
			const before = prev.contexts.get(ctx);
			if (before && !Object.is(before.value, now.value)) {
				contextChanges.push(change(now.name, before.value, now.value));
			}
		}

		if (signals.length) (entry.signals = signals), entry.reasons.push("signal");
		if (hookChanges.length) (entry.hooks = hookChanges), entry.reasons.push("hooks");
		if (stateChanges.length) (entry.state = stateChanges), entry.reasons.push("state");
		if (propChanges.length) (entry.props = propChanges), entry.reasons.push("props");
		if (contextChanges.length) (entry.context = contextChanges), entry.reasons.push("context");
		// An index key: state stays with the position, not the item. Worth
		// reporting once the list changed length and props moved around.
		if (
			propChanges.length &&
			(hooks.size > 0 || state) &&
			next.siblings !== prev.siblings &&
			isIndexKey(vnode)
		) {
			entry.indexKey = vnode.key;
		}
		if (entry.reasons.length === 0) {
			// Same values: either the parent re-rendered and passed equal props,
			// or the component was force-updated (forceUpdate, or a context we
			// couldn't see, e.g. one consumed by a custom hook's own component).
			entry.reasons.push(prev.props !== next.props ? "parent" : "force");
		}
		entry.reason = entry.reasons[0];
		pending.push(entry);
	};

	const commit = (vnode: any, queue: any) => {
		dom.reset();
		if (active && compare) {
			try {
				const issue = compare();
				if (issue) observer.onMismatch?.(issue);
			} catch {
				// The root may already be detached.
			}
			compare = undefined;
		}
		notRendering();
		// Flush before calling on: the previous hooks run layout effects and
		// callbacks, which can render (and commit) again.
		if (pending.length > 0) {
			// `diffed` fires children-first; report parents first.
			const entries = pending.sort((a, b) => a.time - b.time);
			pending = [];
			const n = nextCommit();
			for (const entry of entries) entry.commit = n;
			try {
				onCommit(entries);
			} catch {
				// ignore
			}
		}
		if (prevCommit) prevCommit(vnode, queue);
	};

	const ownerPath = (vnode: any): string => {
		const names: string[] = [];
		try {
			for (let v = vnode; v != null && names.length < 30; v = bindings.getVNodeParent(v)) {
				if (typeof v.type === "function" && v.type !== config.Fragment) {
					names.push(bindings.getDisplayName(v, config));
				}
			}
		} catch {
			// ignore
		}
		return names.reverse().join(" > ");
	};

	const catchError = (error: any, vnode: any, oldVNode: any, errorInfo: any) => {
		dom.reset();
		compare = undefined;
		if (active && observer.onError && vnode) {
			try {
				// Preact calls this with the component's vnode for render and
				// effect errors. A render that threw never reached `diffed`.
				let c: any = null;
				for (let v = vnode; v != null; v = bindings.getVNodeParent(v)) {
					if (typeof v.type === "function" && (c = bindings.getComponent(v))) break;
				}
				const phase = c && renderStart.has(c) ? "render" : "effect";
				let name: string | null = null;
				try {
					if (c) name = bindings.getDisplayName(c.__v ?? c._vnode ?? vnode, config);
				} catch {
					// ignore
				}
				observer.onError(error, { phase, name, component: c, path: ownerPath(c?.__v ?? vnode) });
			} catch {
				// ignore
			}
		}
		// A render threw: it never reaches `diffed`.
		notRendering();
		return prevCatchError(error, vnode, oldVNode, errorInfo);
	};

	const event = (e: any) => {
		if (active && observer.onEvent && e) {
			try {
				observer.onEvent(e);
			} catch {
				// ignore
			}
		}
		return prevEvent ? prevEvent(e) : e;
	};

	const unmount = (vnode: any) => {
		if (typeof vnode.type === "function") {
			const c = bindings.getComponent(vnode);
			if (c) {
				snapshots.delete(c);
				renderStart.delete(c);
				try {
					observer.onUnmount?.(c, bindings.getDisplayName(vnode, config));
				} catch {
					// ignore
				}
			}
		}
		if (prevUnmount) prevUnmount(vnode);
	};

	o.__ = root;
	if (rendering) o.__b = diff;
	o.__r = render;
	options.diffed = diffed;
	o.__c = commit;
	options.unmount = unmount;
	// Preact always has one (it rethrows when no boundary catches).
	if (typeof prevCatchError === "function") o.__e = catchError;
	if (observer.onEvent) (options as any).event = event;
	if (trackHookNames) {
		o.__h = hook;
		o.__a = hookName;
	}

	return {
		teardown() {
			dom.reset();
			compare = undefined;
			if (o.__m === mismatch) o.__m = previousMismatch;
			if (o.__ === root) o.__ = prevRoot;
			if (o.__b === diff) o.__b = prevDiff;
			if (o.__r === render) o.__r = prevRender;
			if (options.diffed === diffed) options.diffed = prevDiffed;
			if (o.__c === commit) o.__c = prevCommit;
			if (options.unmount === unmount) options.unmount = prevUnmount;
			if (o.__e === catchError) o.__e = prevCatchError;
			if ((options as any).event === event) (options as any).event = prevEvent;
			// Usually wrapped by now (the adapter, @preact/signals): only
			// switched off then.
			if (o.__h === hook) o.__h = prevHook;
			if (o.__a === hookName) o.__a = prevHookName;
			restoreSetState?.();
			restoreSetState = null;
			runningEffect = null;
			active = false;
			lastHookOwner = null;
		},
	};
}
