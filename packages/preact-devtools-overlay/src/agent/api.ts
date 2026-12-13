/**
 * `window.__PREACT_DEVTOOLS_OVERLAY__.api`: the devtools as data, for AI
 * coding agents (and anyone scripting the page via Playwright, CDP or the
 * console). See AGENTS.md for recipes.
 */
import type { ComponentTree, TreeNode } from "./tree.js";
import { mutationText, type Change, type RenderLogEntry, type RootIssue, type EffectEvent } from "./render-types.js";
import { isLibraryFrame, relativePaths, type ConsoleEntry, type ErrorEntry, type HmrEvent, type HmrResult, type NetworkEntry } from "./errors.js";
import { countLists, listChanges, performInteraction, readTargets, snapshotDom, type Interaction } from "./interact.js";
import type { RingBuffer } from "./ring-buffer.js";
import type { SignalsStore, SignalUpdate } from "./signals.js";
import type { Remount } from "./tree.js";
import {
	createsOnRerender,
	isComputed,
	isDisposed,
	subscriberCount,
	type OwnerRecord,
	type RegistryEntry,
	type SignalRegistry,
} from "./registry.js";
import { consumedContexts, hookList } from "./contexts.js";
import {
	describeChange,
	fitToBudget,
	fromSerialized,
	preview,
	signalName,
	toAgentValue,
} from "./values.js";

/** What a renderer from `__PREACT_DEVTOOLS__.renderers` offers us. */
interface RendererLike {
	getVNodeById(id: number): any;
	findVNodeIdForDom(node: HTMLElement | Text): number;
	inspect(id: number): any;
	update(id: number, type: string, path: Array<string | number>, value: unknown): void;
	updateHook?(id: number, index: number, value: unknown): void;
	updateSignal?(id: number, index: number, value: unknown): void;
}

/** A component: its devtools id, a DOM element inside it, a component name or a CSS selector. */
export type Target = number | Element | string | { id: number };
export type Format = "json" | "text";
/** `getRenders()` also takes "summary": one line per component. */
export type RenderFormat = Format | "summary";

export type ProblemKind =
	| "error"
	| "render-loop"
	| "frequent-renders"
	| "unstable-deps"
	| "index-keys"
	| "duplicate-keys"
	| "runtime-conflict"
	| "hydration"
	| "remount"
	| "leak"
	| "slow-render";

/** preact/debug's console.error for duplicate keys. */
const DUPLICATE_KEY_WARNING = /has two or more children with the same key attribute/;

export interface DuplicateKeyEntry {
	time: number;
	parent: string;
	owner: { name: string; ref: WeakRef<object> | null; path: string } | null;
	keys: Array<{ key: string; count: number; children: string[] }>;
}

export interface Problem {
	kind: ProblemKind;
	severity: "error" | "warning" | "info";
	title: string;
	detail?: string;
	target?: { id: number | null; name: string };
	/** How often it happened. */
	count: number;
	/** Cursor of the latest occurrence. */
	seq: number;
	/** Where to look next. */
	next?: string;
	/** Last seen before the latest HMR update: the edit may have fixed it. */
	stale?: boolean;
}

export interface AgentApiDeps {
	tree: ComponentTree;
	renders: RingBuffer<RenderLogEntry>;
	signals: SignalsStore;
	/** All signals/computeds/effects, when `trackSignals()` ran. */
	registry?: SignalRegistry;
	remounts?: RingBuffer<Remount & { time: number; path: string; afterHmr?: boolean }>;
	requests?: RingBuffer<NetworkEntry>;
	consoleLog?: RingBuffer<ConsoleEntry>;
	requestSource?(entry: NetworkEntry): string | undefined;
	/** Unmounted components, for "what did this remove" summaries. */
	unmounts?: RingBuffer<{ name: string; time: number }>;
	getRenderers(): Iterable<RendererLike>;
	/** Current value of the shared sequence counter, for `mark()`. */
	currentSeq(): number;
	version: string;
	/** `true` when the tree is fed asynchronously (extension's hook reused). */
	asyncTree: boolean;
	/** Hook names by component and hook index, recorded by the render log. */
	hookNames?: WeakMap<object, Map<number, string>>;
	errors?: RingBuffer<ErrorEntry>;
	/** Children of one parent that started sharing a key, per commit. */
	duplicateKeys?: RingBuffer<DuplicateKeyEntry>;
	issues?: RingBuffer<RootIssue>;
	effects?: RingBuffer<EffectEvent>;
	hmr?: RingBuffer<HmrEvent>;
	/** Resolves after the next HMR update or Vite error, `null` on timeout. */
	waitForUpdate?(timeout: number, after?: number): Promise<HmrResult | null>;
	/** The latest HMR update. */
	lastUpdate?(): { seq: number; value: HmrEvent } | null;
}

const HELP = `preact-devtools-overlay agent API (window.__PREACT_DEVTOOLS_OVERLAY__.api)

Start here
  getProblems({ since?, component?, format? })
                                          ranked problems: errors, render loops, effects re-running
                                          on unstable dependencies, index/duplicate keys, remounts, leaks,
                                          slow renders. Each says what to look at next, when that adds something.
                                          component: that component's problems, renders, remounts and leaks
  getErrors({ since?, last?, libraryFrames?, format? })
                                          render/effect/event handler errors, uncaught errors and
                                          rejections, console.error/warn, Vite errors, with the
                                          component, owner path, source location and app frames
  afterEdit({ timeout? })                 waits for the next HMR update (after you save a file),
                                          then reports errors, renders and problems since
  getDom({ selector?, limit? })           headings and interactive elements with text, state, a selector
                                          for interact and the component that rendered them
  getNetwork({ since?, last?, format? })  fetch() requests: status, content type, the calling line
  getConsole({ since?, last?, level?, format? })  console output (log/info/debug/warn/error)
  interact(action | actions[], { read? })  plays the user, then reports what it caused. Actions:
                                          { action: "click", target }, { action: "type", target, text },
                                          { action: "press", key, target? }, { action: "select",
                                          target, value }, { action: "check", target, checked? };
                                          target: CSS selector, "text=Save" or "label=Email".
                                          read: targets whose text/value it reports afterwards

Targets: a devtools id (number), a DOM element inside the component, a component
name ("TodoItem", must start with an uppercase letter) or a CSS selector
("[data-testid=save]"). Ids change on every page load.
Most queries accept { format: "text" } for a compact, token-friendly answer.

Components
  getTree({ root?, depth?, format? })     component tree (what the Components tab shows)
  find(query, { limit? })                 [{ id, name, key, path }] matching a name or selector
  inspect(target, { maxBytes?, hooks?, format? })  props, state, hooks, contexts (with provider), signals,
                                          source location
  update(target, kind, path, value)       kind: "props" | "state" | "context" (path: "a.b"),
                                          "hook" | "signal" (path: index from inspect())

Renders
  getRootIssues({ since?, last? })         initial DOM mismatches and shared Preact roots
  getEffects({ since?, last?, target?, format? })  effect setup and cleanup in execution order
  getRenders({ since?, last?, target?, format? })  every component render, with the reason and
                                          changed values (props, state, hooks, signals), the effects
                                          it scheduled, changed deps, DOM mutations and what set the state.
                                          Identical renders collapse into one line (×N).
                                          format: "summary" gives one line per component
  whyDidRender(target, { last?, format? })  the last renders of one component
  getRemounts({ since?, last?, format? })  components unmounted and mounted again in one commit
                                          (unstable keys, component types created during render)
  mark()                                  cursor for { since } in getRenders/getErrors/getProblems/...
  startRecording() / stopRecording({ format? })  renders + signal updates in between

Signals (needs @preact/signals-debug, which the Vite plugin adds)
  getSignals({ name?, limit?, format? })  every signal/computed: value, subscribers, readers,
                                          the component that created it
  getSignalUpdates({ since?, last?, name?, format? })
  getSignalGraph()                        { nodes, links } dependency graph
  getLeaks({ format? })                   effects still running after their component unmounted,
                                          signals/effects created on every re-render

Notes
  inspect() re-runs the component's hooks to read them (like the Components tab). Call it
  per component, not in a loop over the whole tree.
  Renders are recorded from page load (last 500), signal updates too (last 2000), errors
  (last 200). Render lines show "— HMR update: file —" where an edit was applied.`;

const MAX_RENDERS_DEFAULT = 50;
/** @preact/signals' components for `{signal}` text bindings. */
const TEXT_COMPONENTS = new Set(["_st", "ReactiveTextNode"]);
/**
 * @preact/signals' own signal per signal-bound DOM prop
 * (`<input value={query}>`, its `createPropUpdater`): unnamed, and its value
 * is the bound signal itself.
 */
function isPropBinding(s: any): boolean {
	if (isComputed(s) || signalName(s)) return false;
	try {
		return s.peek()?.brand === Symbol.for("preact-signals");
	} catch {
		return false;
	}
}
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function withoutDevProps(props: Record<string, unknown> | null | undefined) {
	if (!props || typeof props !== "object") return null;
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(props)) {
		if (key === "__source" || key === "__self") continue;
		const desc = Object.getOwnPropertyDescriptor(props, key);
		if (desc) Object.defineProperty(out, key, { ...desc, enumerable: true });
	}
	return Object.keys(out).length ? out : null;
}

/** Context minus Preact's internal `__cC<n>` entries. */
function withoutInternalContext(context: Record<string, unknown> | null | undefined) {
	if (!context || typeof context !== "object") return null;
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(context)) {
		if (/^__cC\d+$/.test(key)) continue;
		const desc = Object.getOwnPropertyDescriptor(context, key);
		if (desc) Object.defineProperty(out, key, { ...desc, enumerable: true });
	}
	return Object.keys(out).length ? out : null;
}

function nameQuery(query: string): boolean {
	return /^[A-Z][\w$.]*$/.test(query);
}

export function createAgentApi(deps: AgentApiDeps) {
	const { tree, renders, signals } = deps;
	let recording: number | null = null;

	const renderers = () => Array.from(deps.getRenderers());

	function rendererFor(id: number): RendererLike | null {
		for (const r of renderers()) {
			try {
				if (r.getVNodeById(id) != null) return r;
			} catch {
				// ignore
			}
		}
		return null;
	}

	function idForElement(el: Element): number {
		const list = renderers();
		// The adapter only maps DOM nodes it has seen, so walk up to the
		// closest one any renderer knows. Closest first: with an app mounted
		// inside another app's DOM, the inner one owns the element.
		for (let node: Element | null = el; node; node = node.parentElement) {
			for (const r of list) {
				try {
					const id = r.findVNodeIdForDom(node as HTMLElement);
					if (id !== -1 && tree.get(id)) return id;
				} catch {
					// ignore
				}
			}
		}
		return -1;
	}

	function findIds(query: Target, limit = 20): number[] {
		if (typeof query === "number") return tree.get(query) ? [query] : [];
		// Before the `{ id }` check: elements have an `id` property too.
		if (typeof Element !== "undefined" && query instanceof Element) {
			const id = idForElement(query);
			return id === -1 ? [] : [id];
		}
		if (query && typeof query === "object" && typeof query.id === "number") {
			return findIds(query.id, limit);
		}
		if (typeof query !== "string" || !query) return [];

		if (nameQuery(query)) {
			const out: number[] = [];
			for (const node of tree.nodes.values()) {
				if (node.name === query || node.hocs?.includes(query)) {
					out.push(node.id);
					if (out.length >= limit) break;
				}
			}
			return out;
		}

		let elements: Element[];
		try {
			elements = Array.from(document.querySelectorAll(query));
		} catch {
			throw new Error(
				`"${query}" is neither a component name (must start with an uppercase letter) nor a valid CSS selector`,
			);
		}
		const out = new Set<number>();
		for (const el of elements) {
			const id = idForElement(el);
			if (id !== -1) out.add(id);
			if (out.size >= limit) break;
		}
		return [...out];
	}

	function resolve(target: Target): number {
		const [id] = findIds(target, 1);
		if (id === undefined) {
			throw new Error(
				`No component found for ${typeof target === "string" ? JSON.stringify(target) : String(target)}`,
			);
		}
		return id;
	}

	/**
	 * The adapter's string table drops numeric keys (`key={todo.id}`), so the
	 * decoded tree only has string keys. Read the rest from the vnode.
	 */
	function keyOf(node: TreeNode): string {
		if (node.key) return node.key;
		try {
			const key = rendererFor(node.id)?.getVNodeById(node.id)?.key;
			return key == null ? "" : String(key);
		} catch {
			return "";
		}
	}

	function summary(node: TreeNode) {
		const key = keyOf(node);
		return {
			id: node.id,
			name: node.name,
			kind: node.kind,
			...(key ? { key } : {}),
			path: tree.path(node.id).join(" > "),
		};
	}

	// Component instance -> devtools id, rebuilt when the tree changed.
	let instanceIds: { version: number; map: WeakMap<object, number> } | null = null;
	function idForInstance(component: object | undefined): number | null {
		if (!component) return null;
		if (!instanceIds || instanceIds.version !== tree.version) {
			const map = new WeakMap<object, number>();
			for (const r of renderers()) {
				for (const id of tree.nodes.keys()) {
					try {
						const vnode = r.getVNodeById(id);
						const c = vnode && (vnode.__c ?? vnode._component);
						if (c) map.set(c, id);
					} catch {
						// ignore
					}
				}
			}
			instanceIds = { version: tree.version, map };
		}
		return instanceIds.map.get(component) ?? null;
	}

	function renderToJson(seq: number, e: RenderLogEntry, since?: number) {
		const id = idForInstance(e.component?.deref());
		// A collapsed entry counts renders from before `since` too: keep only
		// the ones after it.
		let repeat = e.repeat;
		let firstCommit = e.firstCommit;
		let firstTime = e.firstTime;
		const occ = e.occurrences;
		if (repeat && occ && since !== undefined && occ[0] < since) {
			let i = 0;
			while (i < occ.length && occ[i] < since) i += 3;
			repeat = (occ.length - i) / 3;
			firstCommit = occ[i + 1];
			firstTime = occ[i + 2];
			if (repeat <= 1) repeat = undefined;
		}
		return {
			seq,
			commit: e.commit,
			time: Math.round(e.time * 10) / 10,
			id,
			name: e.name,
			reason: e.reason,
			...(e.reasons.length > 1 ? { reasons: e.reasons } : {}),
			...(e.signals ? { signals: e.signals } : {}),
			...(e.hooks ? { hooks: e.hooks } : {}),
			...(e.state ? { state: e.state } : {}),
			...(e.props ? { props: e.props } : {}),
			...(e.context ? { context: e.context } : {}),
			...(e.mutations ? { mutations: { ...e.mutations } } : {}),
			...(e.effects ? { effects: e.effects } : {}),
			...(e.cause
				? {
						cause: {
							effect: e.cause.effect,
							name: e.cause.name,
							id: idForInstance(e.cause.component?.deref()),
							self: e.cause.self,
						},
					}
				: {}),
			...(e.indexKey !== undefined ? { indexKey: e.indexKey } : {}),
			durationMs: e.durationMs,
			...(repeat
				? {
						repeat,
						firstCommit,
						firstTime: Math.round(firstTime ?? e.time),
						...(e.valuesVary ? { valuesVary: true } : {}),
					}
				: {}),
		};
	}

	function effectText(run: NonNullable<RenderLogEntry["effects"]>[number]): string {
		const label = `${run.hook}[${run.index}]`;
		if (run.deps === "none") return `${label} (no dependency array: runs after every render)`;
		const deps = run.deps.flatMap(c => describeChange(c.key, c.prev, c.next, 2)).join(", ");
		return `${label}${deps ? ` (deps changed: ${deps})` : ""}`;
	}

	function seconds(ms: number): string {
		return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
	}

	function renderToText(r: ReturnType<typeof renderToJson>): string {
		const changes = [...(r.signals ?? []), ...(r.hooks ?? []), ...(r.state ?? []), ...(r.props ?? []), ...(r.context ?? [])]
			.flatMap(c => describeChange(c.key, c.prev, c.next))
			.join(", ");
		const reason = r.reason === "force" ? "force (forceUpdate?)" : r.reason;
		const id = r.id === null ? "" : ` #${r.id}`;
		let line = `[${r.seq}] commit ${r.commit}: ${r.name}${id} ${reason}${changes ? ` (${changes})` : ""} ${r.durationMs}ms`;
		if (r.repeat) {
			line += ` ×${r.repeat} (commits ${r.firstCommit}–${r.commit} in ${seconds(r.time - (r.firstTime ?? r.time))}${r.valuesVary ? ", values vary" : ", identical"})`;
		}
		if (r.cause) {
			line += r.cause.self
				? ` ← set by its own ${r.cause.effect}`
				: ` ← set by ${r.cause.effect} of ${r.cause.name}${r.cause.id !== null ? ` #${r.cause.id}` : ""}`;
		}
		if (r.effects?.length) line += `, scheduled ${r.effects.map(effectText).join(", ")}`;
		if (r.mutations) line += ", " + mutationText(r.mutations);
		if (r.indexKey !== undefined) {
			line += `; index key ${JSON.stringify(r.indexKey)}: kept its state while its props changed`;
		}
		return line;
	}

	function hmrText(seq: number, e: HmrEvent): string {
		return e.kind === "full-reload"
			? `— [${seq}] full reload${e.files.length ? `: ${e.files.join(", ")}` : ""} —`
			: `— [${seq}] HMR update: ${e.files.join(", ") || "(unknown file)"} —`;
	}

	/** One line per component name: renders by reason, instances, time. */
	function rendersSummary(rows: Array<ReturnType<typeof renderToJson>>, since?: number): string {
		type Group = {
			name: string;
			ids: Set<number>;
			quiet: number;
			count: number;
			reasons: Map<string, number>;
			maxMs: number;
			totalMs: number;
			causes: Set<string>;
			/** What changed, by key: how often, and whether it was a new object/function with the same value. */
			changed: Map<string, { n: number; kind: string | null }>;
		};
		const groups = new Map<string, Group>();
		for (const r of rows) {
			// memo()'s wrapper renders whenever its parent does; the component
			// inside shows whether memo() helped.
			if (/^Memo\(/.test(r.name)) continue;
			let g = groups.get(r.name);
			if (!g) {
				g = { name: r.name, ids: new Set(), quiet: 0, count: 0, reasons: new Map(), maxMs: 0, totalMs: 0, causes: new Set(), changed: new Map() };
				groups.set(r.name, g);
			}
			const n = r.repeat ?? 1;
			if (r.id !== null) g.ids.add(r.id);
			g.count += n;
			const m = r.mutations;
			if (m && !m.attributes && !m.text && !m.children) g.quiet += n;
			for (const reason of r.reasons ?? [r.reason]) g.reasons.set(reason, (g.reasons.get(reason) ?? 0) + n);
			g.maxMs = Math.max(g.maxMs, r.durationMs);
			g.totalMs += r.durationMs * n;
			if (r.cause) g.causes.add(r.cause.self ? `its own ${r.cause.effect}` : `${r.cause.effect} of ${r.cause.name}`);
			for (const c of [...(r.props ?? []), ...(r.context ?? []), ...(r.hooks ?? []), ...(r.state ?? []), ...(r.signals ?? [])]) {
				const kind = newKind(c);
				const prev = g.changed.get(c.key);
				if (prev) {
					prev.n += n;
					if (prev.kind !== kind) prev.kind = null;
				} else {
					g.changed.set(c.key, { n, kind });
				}
			}
		}
		const total = [...groups.values()].reduce((n, g) => n + g.count, 0);
		const ms = (x: number) => `${Math.round(x * 10) / 10}ms`;
		const lines = [...groups.values()]
			.sort((a, b) => b.count - a.count)
			.map(g => {
				const top = [...g.changed]
					.sort((a, b) => b[1].n - a[1].n)
					.slice(0, 3)
					.map(([key, c]) => (c.kind ? `${key}: new ${c.kind} each time, same value` : key));
				const more = g.changed.size > 3 ? `, +${g.changed.size - 3} more` : "";
				const reasons =
					[...g.reasons].map(([k, v]) => `${k} ${v}`).join(", ") + (top.length ? `; changed: ${top.join(", ")}${more}` : "");
				const causes = g.causes.size ? `; state set by ${[...g.causes].join(", ")}` : "";
				const who =
					g.ids.size === 0
						? g.name
						: g.ids.size <= 3
							? `${g.name} ${[...g.ids].map(id => `#${id}`).join(", ")}`
							: `${g.name} (${g.ids.size} instances)`;
				const time = g.count > 1 ? `max ${ms(g.maxMs)}, total ${ms(g.totalMs)}` : ms(g.maxMs);
				return `${who}: ${g.count} render${g.count === 1 ? "" : "s"} (${reasons})${causes}, ${time}` +
					(g.quiet ? ", " + g.quiet + " with no observed DOM mutations" : "");
			});
		const out = [`${total} render${total === 1 ? "" : "s"} of ${groups.size} component${groups.size === 1 ? "" : "s"}:`, ...lines];
		// What went away: a list losing items, a subtree replaced.
		if (since !== undefined && deps.unmounts) {
			const gone = new Map<string, number>();
			for (const { value } of deps.unmounts.read({ since })) gone.set(value.name, (gone.get(value.name) ?? 0) + 1);
			if (gone.size) {
				out.push(`Unmounted: ${[...gone].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ")}`);
			}
		}
		return out.join("\n");
	}

	function forTarget<T extends { name: string; id: number | null }>(rows: T[], target?: Target) {
		if (target === undefined) return rows;
		// A name also matches components that have since unmounted.
		if (typeof target === "string" && nameQuery(target)) return rows.filter(r => r.name === target);
		const ids = new Set(findIds(target, 1000));
		return rows.filter(r => r.id !== null && ids.has(r.id));
	}

	function getEffects(opts: { since?: number; last?: number; target?: Target; format?: Format } = {}) {
		const last = opts.last ?? (opts.since === undefined ? 50 : undefined);
		const events = deps.effects?.read({ since: opts.since, last: opts.target === undefined ? last : undefined }) ?? [];
		let rows = forTarget(events.map(({ seq, value }) => ({
			seq,
			time: value.time,
			name: value.name,
			hook: value.hook,
			phase: value.phase,
			id: idForInstance(value.component?.deref()),
		})), opts.target);
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "text") {
			return rows.map(r => "[" + r.seq + "] " + r.name + " " + r.hook + " " + r.phase).join("\n") || "(no effects recorded)";
		}
		return rows;
	}

	function getRootIssues(opts: { since?: number; last?: number } = {}) {
		return (deps.issues?.read(opts) ?? []).map(({ seq, value }) => ({ seq, ...value }));
	}

	function getRenders(
		opts: { since?: number; last?: number; target?: Target; format?: RenderFormat } = {},
	) {
		const last = opts.last ?? (opts.since === undefined ? MAX_RENDERS_DEFAULT : undefined);
		const entries = renders.read({ since: opts.since }).map(({ seq, value }) => renderToJson(seq, value, opts.since));
		let rows = forTarget(entries, opts.target);
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "summary") {
			return rows.length ? rendersSummary(rows, opts.since) : "(no renders recorded)";
		}
		if (opts.format === "text") {
			if (!rows.length) return "(no renders recorded)";
			// HMR markers between the renders shown.
			const from = opts.since ?? rows[0].seq;
			const markers = (deps.hmr?.read({ since: from }) ?? []).map(({ seq, value }) => ({
				seq,
				text: hmrText(seq, value),
			}));
			const lines = rows.map(r => ({ seq: r.seq, text: renderToText(r) }));
			return [...lines, ...markers]
				.sort((a, b) => a.seq - b.seq)
				.map(l => l.text)
				.join("\n");
		}
		return rows;
	}

	function describeElement(el: Element | undefined | null): string | null {
		if (!el) return null;
		let out = `<${el.localName}`;
		for (const attr of ["id", "data-testid", "name", "type", "aria-label"]) {
			const v = el.getAttribute(attr);
			if (v) out += ` ${attr}="${v.length > 30 ? `${v.slice(0, 30)}…` : v}"`;
		}
		const cls = el.getAttribute("class");
		if (cls && !el.id) out += ` class="${cls.length > 30 ? `${cls.slice(0, 30)}…` : cls}"`;
		return `${out}>`;
	}

	function errorToJson(seq: number, e: ErrorEntry, since?: number) {
		// A collapsed entry counts repeats from before `since` too.
		let count = e.count;
		if (count && e.seqs && since !== undefined && e.seqs[0] < since) {
			count = e.seqs.filter(s => s >= since).length;
			if (count <= 1) count = undefined;
		}
		let id = idForInstance(e.component?.deref());
		let name = e.name ?? null;
		const element = e.element?.deref();
		if (element && element.isConnected) {
			const elId = idForElement(element);
			if (elId !== -1) {
				id = elId;
				name = tree.get(elId)?.name ?? name;
			}
		}
		const path = id !== null && tree.get(id) ? tree.path(id).join(" > ") : (e.path ?? null);
		return {
			seq,
			time: Math.round(e.time),
			kind: e.kind,
			message: e.message,
			...(name ? { component: { id, name, path } } : {}),
			...(e.event ? { event: e.event, element: describeElement(element) } : {}),
			...(e.source ? { source: e.source } : {}),
			...(e.stack ? { stack: e.stack } : {}),
			...(e.frame ? { frame: e.frame } : {}),
			...(count ? { count, firstTime: Math.round(e.firstTime ?? e.time) } : {}),
			...(e.handled ? { handled: e.handled } : {}),
		};
	}

	const ERROR_LABEL: Record<ErrorEntry["kind"], string> = {
		render: "Render error",
		effect: "Effect/lifecycle error",
		"event-handler": "Event handler error",
		uncaught: "Uncaught error",
		"unhandled-rejection": "Unhandled promise rejection",
		"console.error": "console.error",
		"console.warn": "console.warn",
		network: "Network error",
		vite: "Vite error",
	};

	/** Stack frames below the source line: the app's own (up to 3), and how many library frames were left out. */
	function stackFrames(r: { stack?: string; source?: string }, libraryFrames = false): string[] {
		if (!r.stack) return [];
		const frames = r.stack.split("\n").filter(f => !r.source || !f.includes(r.source));
		if (libraryFrames) return frames;
		const app = frames.filter(f => !isLibraryFrame(f)).slice(0, 3);
		const hidden = frames.filter(f => isLibraryFrame(f)).length;
		return hidden ? [...app, `(${hidden} library frame${hidden === 1 ? "" : "s"} left out: get_errors with libraryFrames)`] : app;
	}

	function errorText(r: ReturnType<typeof errorToJson>, libraryFrames = false): string {
		let where = "";
		if (r.event) where += ` in "${r.event}" handler${r.element ? ` on ${r.element}` : ""}`;
		if (r.component) {
			where += ` in ${r.component.name}${r.component.id !== null ? ` #${r.component.id}` : ""}`;
			if (r.component.path && r.component.path !== r.component.name) where += ` (${r.component.path})`;
		}
		const count = r.count ? ` ×${r.count}` : "";
		const handled = r.handled ? ` (caught by the app, which logged it with ${r.handled}: check that it shows an error state)` : "";
		const lines = [`[${r.seq}] ${ERROR_LABEL[r.kind]}${where}${count}: ${r.message}${handled}`];
		if (r.source) lines.push(`    at ${r.source}`);
		if (r.frame) lines.push(...r.frame.split("\n").slice(0, 8).map(l => `    | ${l}`));
		lines.push(...stackFrames(r, libraryFrames).map(f => `    ${f}`));
		return lines.join("\n");
	}

	function getErrors(opts: { since?: number; last?: number; format?: Format; libraryFrames?: boolean } = {}) {
		const last = opts.last ?? (opts.since === undefined ? 50 : undefined);
		let rows = (deps.errors?.read({ since: opts.since }) ?? []).map(({ seq, value }) => errorToJson(seq, value, opts.since));
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "text") {
			if (!deps.errors) return "(error capture is off)";
			return rows.length ? rows.map(r => errorText(r, opts.libraryFrames)).join("\n") : "(no errors or warnings recorded)";
		}
		return rows;
	}

	/** Keys from Math.random(), Date.now(), crypto.randomUUID() and the like. */
	function isGeneratedKey(key: unknown): boolean {
		if (typeof key !== "string" || key.length < 8) return false;
		return /^0\.\d{6,}$/.test(key) || /^1\d{12}$/.test(key) || /^[0-9a-f-]{16,}$/i.test(key) || /^(?=.*\d)(?=.*[a-z])[a-z0-9]{10,}$/i.test(key);
	}

	/** Same content before and after: "object", "array" or "function" when it is a new one each time. */
	function newKind(c: Change): "object" | "array" | "function" | null {
		if (typeof c.prev === "string" && c.prev === c.next && c.prev.startsWith("[Function")) return "function";
		if (c.prev === null || typeof c.prev !== "object") return null;
		try {
			if (JSON.stringify(c.prev) !== JSON.stringify(c.next)) return null;
		} catch {
			return null;
		}
		return Array.isArray(c.prev) ? "array" : "object";
	}

	function sameValue(c: Change): boolean {
		return newKind(c) !== null;
	}

	/** "options is a new object", "a, b are new objects/arrays/functions" */
	function newThings(changes: Change[]): string {
		const same = changes.filter(sameValue);
		if (same.length === 1) return `${same[0].key} is a new ${newKind(same[0])}`;
		const kinds = [...new Set(same.map(c => `${newKind(c)}s`))].join("/");
		return `${same.map(c => c.key).join(", ")} are new ${kinds}`;
	}

	function unstableDeps(r: ReturnType<typeof renderToJson>): Array<{ effect: string; deps: Change[] }> {
		const out: Array<{ effect: string; deps: Change[] }> = [];
		for (const run of r.effects ?? []) {
			const label = `${run.hook}[${run.index}]`;
			if (run.deps === "none") continue;
			const same = run.deps.filter(sameValue);
			if (same.length) out.push({ effect: label, deps: same });
		}
		return out;
	}

	/**
	 * `component`: only problems about that component, followed by its last
	 * renders and why, its remounts and its leaks.
	 * `omitErrors`: leave errors out of the text, for reports that list them already.
	 */
	function getProblems(
		opts: { since?: number; format?: Format; component?: Target; omitErrors?: boolean; only?: (p: Problem) => boolean } = {},
	): Problem[] | string | Record<string, unknown> {
		if (opts.component !== undefined) return problemsFor(opts.component, opts);
		const problems: Problem[] = [];
		const since = opts.since;
		const now = performance.now();
		const target = (id: number | null, name: string) => ({ id, name });

		const issues = getRootIssues({ since });
		for (const issue of issues) {
			const { source, ...problem } = issue;
			problems.push({ ...problem, count: 1, severity: source === "initial-text" ? "info" : "warning" });
		}

		// Errors, grouped by kind and message.
		const errorGroups = new Map<string, { row: ReturnType<typeof errorToJson>; count: number }>();
		for (const row of getErrors({ since, last: 1000 }) as Array<ReturnType<typeof errorToJson>>) {
			// preact/debug warns about duplicate keys on every render that has
			// them: reported once below, with the step that made them.
			if (deps.duplicateKeys && row.kind === "console.error" && DUPLICATE_KEY_WARNING.test(row.message)) continue;
			if (row.kind === "console.error" && row.message.includes("as available DOM-node(s)") &&
				issues.some(issue => issue.source === "node")) continue;
			const key = `${row.kind}|${row.message}|${row.component?.name ?? ""}`;
			const g = errorGroups.get(key);
			if (g) {
				g.count += row.count ?? 1;
				g.row = row;
			} else {
				errorGroups.set(key, { row, count: row.count ?? 1 });
			}
		}
		for (const { row, count } of errorGroups.values()) {
			const severity =
				row.kind === "console.warn" || row.handled
					? "info"
					: row.kind === "console.error" || row.kind === "network"
						? "warning"
						: "error";
			problems.push({
				kind: "error",
				severity,
				title: errorText({ ...row, count: count > 1 ? count : undefined, stack: undefined, frame: undefined }).replace(/^\[\d+\] /, ""),
				...(row.stack || row.frame
					? { detail: [row.frame, ...stackFrames(row)].filter(Boolean).join("\n") }
					: {}),
				...(row.component ? { target: target(row.component.id, row.component.name) } : {}),
				count,
				seq: row.seq,
			});
		}

		const rows = (renders.read({ since }) ?? []).map(({ seq, value }) => renderToJson(seq, value, since));

		// Many quick renders, collapsed into one entry. A render loop only when
		// the render log traces them to an effect (the component's own, or
		// another's) setting state: frequency alone is also what an animation,
		// a timer or a subscription driven from outside looks like.
		const looping = new Set<string>();
		const ongoingLoops = new Set<number>();
		for (const r of rows) {
			if (!r.repeat || r.repeat < 10) continue;
			const span = r.time - (r.firstTime ?? r.time);
			const rate = span > 0 ? (r.repeat / span) * 1000 : Infinity;
			if (rate < 10) continue;
			const who = `${r.name}${r.id !== null ? ` #${r.id}` : ""}`;
			const loop = !!r.cause;
			if (loop) looping.add(r.id !== null ? `#${r.id}` : r.name);
			const ongoing = now - r.time < 1000;
			if (ongoing) ongoingLoops.add(r.seq);
			const parts: string[] = [];
			const changes = [...(r.hooks ?? []), ...(r.state ?? []), ...(r.props ?? []), ...(r.signals ?? []), ...(r.context ?? [])]
				.flatMap(c => describeChange(c.key, c.prev, c.next, 2));
			if (changes.length) parts.push(`Each render: ${r.reason} changed (${changes.join(", ")}).`);
			if (r.cause) {
				const run = r.cause.self ? r.effects?.find(e => `${e.hook}[${e.index}]` === r.cause!.effect) : undefined;
				const by = r.cause.self ? `its own ${r.cause.effect}` : `${r.cause.effect} of ${r.cause.name}`;
				let why = "";
				if (run) {
					if (run.deps === "none") why = ", which has no dependency array so it runs after every render";
					else {
						const same = run.deps.filter(sameValue);
						const all = run.deps.map(c => c.key);
						why = same.length
							? `, which re-runs every render because ${newThings(same)} each render (same value)`
							: all.length
								? `, which re-runs because ${all.join(", ")} changed`
								: "";
					}
				}
				parts.push(`The state is set by ${by}${why}. Setting it renders ${r.name} again, which runs the effect again.`);
				if (run?.source) parts.push(`Effect: ${run.source}`);
			} else {
				parts.push(
					"Nothing in the render log ties them to an effect setting state, so this may be an animation, a timer or a subscription. If it shouldn't update this often, see what triggers it.",
				);
			}
			const stats = `rendered ${r.repeat}× in ${seconds(span)} (${Number.isFinite(rate) ? `${Math.round(rate)}/s` : "same frame"})${ongoing ? ", still rendering" : ""}`;
			problems.push({
				kind: loop ? "render-loop" : "frequent-renders",
				severity: loop ? "error" : "info",
				title: `${loop ? "Render loop" : "Frequent renders"}: ${who} ${stats}`,
				...(parts.length ? { detail: parts.join(" ") } : {}),
				target: target(r.id, r.name),
				count: r.repeat,
				seq: r.seq,
				// With a cause, the detail already says what why_did_render would.
				...(loop ? {} : { next: `get_problems component=${r.id !== null ? `#${r.id}` : r.name} for what triggers its renders` }),
			});
		}

		// Effects that re-run because a dependency is a new object each render.
		const unstable = new Map<string, { r: ReturnType<typeof renderToJson>; effect: string; deps: Change[]; count: number }>();
		for (const r of rows) {
			if (looping.has(r.id !== null ? `#${r.id}` : r.name)) continue;
			for (const u of unstableDeps(r)) {
				const key = `${r.name}|${u.effect}`;
				const g = unstable.get(key);
				if (g) (g.count += r.repeat ?? 1), (g.r = r);
				else unstable.set(key, { r, ...u, count: r.repeat ?? 1 });
			}
		}
		for (const { r, effect, deps: changed, count } of unstable.values()) {
			const run = r.effects?.find(e => `${e.hook}[${e.index}]` === effect);
			const it = changed.length === 1 ? "it" : "them";
			problems.push({
				kind: "unstable-deps",
				severity: "warning",
				title: `${effect} in ${r.name}${r.id !== null ? ` #${r.id}` : ""} re-ran ${count}× because ${newThings(changed)} on every render (same value)`,
				detail: `Memoize ${it} (useMemo/useCallback), move ${it} out of the component, or depend on primitive fields instead.${run?.source ? ` Effect: ${run.source}` : ""}`,
				target: target(r.id, r.name),
				count,
				seq: r.seq,
			});
		}

		// Index keys on a list whose length changed.
		const indexKeys = new Map<string, { r: ReturnType<typeof renderToJson>; count: number; byKey: Map<string, ReturnType<typeof renderToJson>> }>();
		for (const r of rows) {
			if (r.indexKey === undefined) continue;
			const g = indexKeys.get(r.name);
			if (g) (g.count++, g.byKey.set(String(r.indexKey), r), (g.r = r));
			else indexKeys.set(r.name, { r, count: 1, byKey: new Map([[String(r.indexKey), r]]) });
		}
		for (const { r, count, byKey } of indexKeys.values()) {
			const instances = [...byKey.values()]
				.sort((a, b) => Number(a.indexKey) - Number(b.indexKey))
				.slice(0, 4)
				.map(x => {
					const props = (x.props ?? []).flatMap(c => describeChange(c.key, c.prev, c.next, 2)).join(", ");
					return `${x.name}${x.id !== null ? ` #${x.id}` : ""} (key ${JSON.stringify(x.indexKey)}): ${props}`;
				});
			problems.push({
				kind: "index-keys",
				severity: "warning",
				title: `${r.name} is keyed by its index and keeps its local state when the list changes (${byKey.size} item${byKey.size === 1 ? "" : "s"} affected)`,
				detail: `After the list changed length, these kept their state while their props changed:\n${instances.join("\n")}\nState follows the position, not the item: key the list by a stable id.`,
				target: target(r.id, r.name),
				count,
				seq: r.seq,
			});
		}

		// Children that started sharing a key, grouped by parent and keys.
		const dupGroups = new Map<string, { seq: number; value: DuplicateKeyEntry; count: number }>();
		for (const { seq, value } of deps.duplicateKeys?.read({ since }) ?? []) {
			const group = `${value.owner?.name ?? ""}|${value.parent}|${value.keys.map(k => `${k.key}×${k.count}`).join("|")}`;
			const g = dupGroups.get(group);
			if (g) (g.count++, (g.seq = seq), (g.value = value));
			else dupGroups.set(group, { seq, value, count: 1 });
		}
		for (const { seq, value, count } of dupGroups.values()) {
			const ownerId = value.owner ? idForInstance(value.owner.ref?.deref()) : null;
			const owner = value.owner ? `${value.owner.name}${ownerId !== null ? ` #${ownerId}` : ""}` : null;
			const where =
				owner && value.parent === value.owner!.name ? `the children of ${owner}` : `${value.parent}${owner ? ` in ${owner}` : ""}`;
			const keys = value.keys.map(k => `${JSON.stringify(k.key)} (${k.count} children)`).join(", ");
			const children = [...new Set(value.keys.flatMap(k => k.children))].join(", ");
			const step = stepFor(seq);
			problems.push({
				kind: "duplicate-keys",
				severity: "error",
				title: `Duplicate key${value.keys.length > 1 ? "s" : ""} ${keys} among ${where}`,
				detail: [
					step ? `They appeared after ${step}.` : "",
					`${children || "The children"} share ${value.keys.length > 1 ? "these keys" : "it"}: Preact matches list children by key, so it can update, move or remove the wrong one.`,
					"Key by a stable unique id: one computed from the list length (items.length + 1) repeats after a delete.",
					value.owner?.path && value.owner.path !== value.owner.name ? `(${value.owner.path})` : "",
				]
					.filter(Boolean)
					.join(" "),
				...(value.owner ? { target: target(ownerId, value.owner.name) } : {}),
				count,
				seq,
			});
		}

		// Remounts.
		const remountGroups = new Map<string, { row: any; count: number }>();
		for (const row of getRemounts({ since, last: 1000 }) as any[]) {
			// Editing a file remounts what it defines; a new key in a keyed list
			// is a different item, not a remount. Keys that look generated
			// (Math.random(), Date.now(), ids made during render) are a bug.
			if (row.afterHmr) continue;
			if (row.prevKey !== row.key && !(isGeneratedKey(row.key) && isGeneratedKey(row.prevKey))) continue;
			const g = remountGroups.get(row.name);
			if (g) (g.count++, (g.row = row));
			else remountGroups.set(row.name, { row, count: 1 });
		}
		for (const { row, count } of remountGroups.values()) {
			const why =
				row.prevKey !== row.key
					? `its key changed (${JSON.stringify(row.prevKey)} → ${JSON.stringify(row.key)})`
					: "its key stayed the same: is the component type (or a parent's) created during render?";
			const created = signalsPerMount(row.path);
			problems.push({
				kind: "remount",
				severity: "warning",
				title: `${row.name} was unmounted and mounted again ${count}× (state lost each time)`,
				detail: `${row.path}: ${why}${created ? ` ${created}` : ""}`,
				target: target(row.id, row.name),
				count,
				seq: row.seq,
			});
		}

		// Leaks (current state, not tied to a cursor). Leaked effects keep
		// running after an edit fixes the code, until the page reloads: ones all
		// created before the latest code change may be fixed.
		if (deps.registry?.installed) {
			const change = deps.lastUpdate?.() ?? null;
			for (const leak of getLeaks() as any[]) {
				const old = change && leak.lastCreated < change.value.time;
				problems.push({
					...(old ? { stale: true } : {}),
					kind: "leak",
					severity: "warning",
					title:
						leak.problem === "outlived-component"
							? `${leak.owner.name}${leak.instances ? ` (${leak.instances} unmounted instances)` : ""}: ${leak.count} ${leak.kind}${leak.count === 1 ? "" : "s"} still running after it unmounted${leak.inEffect ? " (created in its useEffect, never disposed)" : ""}`
							: leak.problem === "created-in-render"
								? `${leak.owner.name}: ${leak.count} ${leak.kind}${leak.count === 1 ? "" : "s"} created in render and kept nowhere (a new one every render or mount)`
								: `${leak.owner.name}: ${leak.count} ${leak.kind}${leak.count === 1 ? "" : "s"} created on re-renders`,
					detail: [
						leak.names.length ? `Names: ${leak.names.join(", ")}.` : "",
						leakFix(leak),
						old ? "All created before the latest code change; leaked effects keep running until the page reloads." : "",
					]
						.filter(Boolean)
						.join(" "),
					target: target(leak.owner.id, leak.owner.name),
					count: leak.count,
					seq: 0,
				});
			}
		}

		// Slow renders (top 3): the innermost component that explains the time,
		// with what rendered below it in the same commit.
		const slowAll = rows.filter(r => r.durationMs >= 16 && !looping.has(r.id !== null ? `#${r.id}` : r.name));
		const inside = (outer: (typeof rows)[number], inner: (typeof rows)[number]) =>
			outer !== inner &&
			outer.commit === inner.commit &&
			inner.time >= outer.time - 0.1 &&
			inner.time + inner.durationMs <= outer.time + outer.durationMs + 0.2;
		const slow = slowAll
			// Skip ancestors whose time is mostly one slow descendant's.
			.filter(r => !slowAll.some(d => inside(r, d) && d.durationMs >= r.durationMs * 0.8))
			.sort((a, b) => b.durationMs - a.durationMs)
			.slice(0, 3);
		for (const r of slow) {
			const children = new Map<
				string,
				{ n: number; ms: number; reasons: Map<string, number>; changed: Map<string, string | null>; wasted: number }
			>();
			for (const c of rows) {
				// memo()'s wrapper isn't a second component's worth of work.
				if (!inside(r, c) || /^Memo\(/.test(c.name)) continue;
				const g = children.get(c.name) ?? { n: 0, ms: 0, reasons: new Map(), changed: new Map(), wasted: 0 };
				const n = c.repeat ?? 1;
				g.n += n;
				g.ms += c.durationMs;
				g.reasons.set(c.reason, (g.reasons.get(c.reason) ?? 0) + 1);
				const changes = [...(c.props ?? []), ...(c.context ?? [])];
				for (const ch of changes) {
					const kind = newKind(ch);
					g.changed.set(ch.key, g.changed.has(ch.key) && g.changed.get(ch.key) !== kind ? null : kind);
				}
				// Equal values, new references: memo() + stable props would skip it.
				if (c.reason === "parent" || ((c.reason === "props" || c.reason === "context") && changes.length && changes.every(sameValue))) {
					g.wasted += n;
				}
				children.set(c.name, g);
			}
			const top = [...children].sort((a, b) => b[1].ms - a[1].ms).slice(0, 4);
			const below = top.map(([name, g]) => {
				const reasons = [...g.reasons].map(([k, v]) => `${k} ${v}`).join(", ");
				const changed = [...g.changed]
					.slice(0, 3)
					.map(([key, kind]) => (kind ? `${key}: new ${kind}, same value` : key))
					.join(", ");
				return `${name} ×${g.n} (${reasons}${changed ? `; changed: ${changed}` : ""}; ${Math.round(g.ms * 10) / 10}ms incl. children)`;
			});
			const wasteful = top.filter(([, g]) => g.n >= 10 && g.wasted >= g.n * 0.8).map(([name]) => name);
			const advice = wasteful.length
				? ` ${wasteful.join(", ")} re-rendered with equal values (new object/function references, or only the parent re-rendering): memo() skips those renders once the props and context values passed down keep their identity (useCallback, useMemo, or hoist constants).`
				: "";
			problems.push({
				kind: "slow-render",
				severity: "info",
				title: `Slow render: ${r.name}${r.id !== null ? ` #${r.id}` : ""} took ${r.durationMs}ms (${r.reason}, commit ${r.commit}), including its children`,
				...(below.length ? { detail: `Rendered below it in that commit: ${below.join(", ")}.${advice}` } : {}),
				target: target(r.id, r.name),
				count: r.repeat ?? 1,
				seq: r.seq,
				next: `get_renders since=${r.seq} format=summary`,
			});
		}

		if (opts.only) {
			const kept = problems.filter(opts.only);
			problems.length = 0;
			problems.push(...kept);
		}

		// Problems last seen before the latest edit may be fixed. A render loop
		// (or effect re-running) that stopped once the new code was applied is
		// the old code's, even after a cursor: the old code keeps rendering
		// until the updated module runs.
		const latest = deps.lastUpdate?.() ?? null;
		const lastUpdate = since === undefined ? latest : null;
		for (const p of problems) {
			if (p.seq <= 0) continue;
			if (lastUpdate && p.seq < lastUpdate.seq) p.stale = true;
			const applied = latest?.value.appliedSeq;
			if (
				(p.kind === "render-loop" || p.kind === "frequent-renders" || p.kind === "unstable-deps") &&
				applied !== undefined &&
				p.seq <= applied &&
				!ongoingLoops.has(p.seq)
			) {
				p.stale = true;
			}
		}
		const rank = { error: 0, warning: 1, info: 2 } as const;
		problems.sort(
			(a, b) => Number(!!a.stale) - Number(!!b.stale) || rank[a.severity] - rank[b.severity] || b.seq - a.seq,
		);

		if (opts.format === "text") {
			const errorCount = problems.filter(p => p.kind === "error").length;
			if (opts.omitErrors && errorCount) {
				const rest = problems.filter(p => p.kind !== "error");
				problems.length = 0;
				problems.push(...rest);
				if (!rest.length) return `No other problems (the error${errorCount === 1 ? " is" : "s are"} listed above).`;
			}
			if (!problems.length) {
				const n = rows.reduce((sum, r) => sum + (r.repeat ?? 1), 0);
				return `No problems found (${n} renders${since !== undefined ? ` since ${since}` : ""}, no errors).`;
			}
			const item = (p: Problem, i: number) => {
				const lines = [`${i + 1}. [${p.severity}] ${p.title}`];
				if (p.detail) lines.push(...p.detail.split("\n").map(l => `   ${l}`));
				if (p.next) lines.push(`   next: ${p.next}`);
				return lines.join("\n");
			};
			const current = problems.filter(p => !p.stale);
			const stale = problems.filter(p => p.stale);
			const out = [
				current.length
					? `${current.length} problem${current.length === 1 ? "" : "s"}, most severe first:\n${current.map(item).join("\n")}`
					: "No current problems.",
			];
			if (stale.length) {
				// History, one line each: not to be read as failing now.
				const change = `${latest!.value.kind === "full-reload" ? "full reload" : "HMR update"} [${latest!.seq}]${latest!.value.files.length ? `: ${latest!.value.files.join(", ")}` : ""}`;
				out.push(
					`\nPossibly fixed: not seen since the latest code change (${change}). Re-check with since=${latest!.seq}, or reload:\n${stale.map(p => `- was: ${p.title}`).join("\n")}`,
				);
			}
			return out.join("\n");
		}
		return problems;
	}

	async function afterEdit(opts: { timeout?: number; settle?: number; since?: number; format?: Format } = {}) {
		const timeout = Math.min(Math.max(opts.timeout ?? 5_000, 0), 120_000);
		const settleMs = opts.settle ?? 300;
		const called = deps.currentSeq() + 1;
		if (!deps.waitForUpdate) throw new Error("afterEdit() needs the Vite plugin (HMR events)");
		const update = await deps.waitForUpdate(timeout, opts.since);
		await settle(settleMs);
		if (!update) {
			const previous = deps.lastUpdate?.();
			// A loop still rendering can hold up the update: say so first.
			const loop = (getProblems() as Problem[]).find(p => p.kind === "render-loop" && !p.stale && / still rendering$/.test(p.title));
			const head = [
				`No HMR update within ${seconds(timeout)}, and none since the last afterEdit, so the page still runs the code it had.`,
				previous ? `The last code change was [${previous.seq}] ${previous.value.kind === "full-reload" ? "full reload" : "HMR update"}: ${previous.value.files.join(", ") || "?"}, ${seconds(performance.now() - previous.value.time)} ago.` : "",
				loop
					? `${loop.title.replace(/^Render loop: /, "A render loop is still running: ")}. It can hold up the update: call reload once, then check the fix.`
					: "Was the file saved, and is it imported by this page? If the page is stuck (a long task), call reload.",
			]
				.filter(Boolean)
				.join(" ");
			return report(called, head, opts.format, { update: null }, "the call");
		}
		const files = update.files.join(", ") || "(unknown file)";
		const several = update.count ? `${update.count} updates: ` : "";
		const head =
			update.kind === "error"
				? `Vite error after the edit${update.files.length ? ` (${update.files.join(", ")})` : ""}.`
				: update.kind === "reload"
					? `The page did a full reload after the edit${update.files.length ? ` (${files})` : " (Vite didn't say which file: an edit outside the module graph's HMR boundaries, or dependencies it re-optimized)"}, so its state was reset.`
					: `HMR update applied (${several}${files}).`;
		// From the update on: renders before it were the old code's.
		return report(update.seq, head, opts.format, { update }, `the update [${update.seq}]`);
	}

	/** Waits until no new renders happened for `ms` (at most 3s). */
	async function settle(ms: number) {
		const started = performance.now();
		let lastSeq = renders.lastSeq;
		while (performance.now() - started < 3000) {
			await new Promise(r => setTimeout(r, ms));
			if (renders.lastSeq === lastSeq) break;
			lastSeq = renders.lastSeq;
		}
	}

	/** What happened since a cursor: errors, renders (summary), problems. */
	function report(
		since: number,
		head: string,
		format: Format | undefined,
		extra: Record<string, unknown> = {},
		from = `cursor ${since}`,
	) {
		// The whole page, not only since the cursor: what is still wrong from
		// before, so no get_problems call is needed for that.
		const recent = getProblems({ since }) as Problem[];
		const shown = new Set(recent.map(p => p.title));
		const current = (getProblems() as Problem[]).filter(p => !p.stale);
		const others = current.filter(p => !shown.has(p.title));
		if (format !== "text") {
			return {
				...extra,
				since,
				errors: getErrors({ since }) as unknown[],
				problems: recent,
				renders: getRenders({ since, format: "summary" }) as string,
				otherCurrentProblems: others,
			};
		}
		const verdict = !current.length
			? "Whole page: no current problems."
			: !others.length
				? "Whole page: no other current problems."
				: `Whole page: ${others.length} other current problem${others.length === 1 ? "" : "s"}, from before:\n${others
						.slice(0, 5)
						.map(p => `- [${p.severity}] ${p.title.split("\n")[0]}`)
						.join("\n")}${others.length > 5 ? `\n- … ${others.length - 5} more (get_problems)` : ""}`;
		// Each error once, with its stack: the problems below leave them out.
		const rows = (getErrors({ since }) as Array<ReturnType<typeof errorToJson>>).filter(
			r => !(deps.duplicateKeys && r.kind === "console.error" && DUPLICATE_KEY_WARNING.test(r.message)),
		);
		const errors = !deps.errors
			? "(error capture is off)"
			: rows.length
				? rows.map(r => errorText(r)).join("\n")
				: "(no errors or warnings recorded)";
		const problems = getProblems({ since, format: "text", omitErrors: true }) as string;
		return [
			head,
			`\nErrors since ${from}${from.startsWith("cursor") ? "" : ` (cursor ${since})`}:\n${errors}`,
			`\nRenders since:\n${getRenders({ since, format: "summary" })}`,
			`\nProblems since:\n${problems}`,
			`\n${verdict}`,
		].join("\n");
	}

	function getNetwork(opts: { since?: number; last?: number; format?: Format } = {}) {
		const last = opts.last ?? (opts.since === undefined ? 50 : undefined);
		let rows = (deps.requests?.read({ since: opts.since }) ?? []).map(({ seq, value }) => {
			const source = deps.requestSource?.(value);
			return {
				seq,
				time: Math.round(value.time),
				method: value.method,
				url: value.url,
				...(value.status !== undefined ? { status: value.status } : {}),
				...(value.contentType ? { contentType: value.contentType } : {}),
				...(value.error ? { error: value.error } : {}),
				ms: value.ms,
				...(source ? { source } : {}),
			};
		});
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "text") {
			if (!deps.requests) return "(request capture is off)";
			if (!rows.length) return "(no fetch() requests recorded)";
			return rows
				.map(r => {
					const result = r.error ? `failed: ${r.error}` : `${r.status}${r.contentType ? ` ${r.contentType}` : ""}`;
					return `[${r.seq}] ${r.method} ${r.url} → ${result} ${r.ms}ms${r.source ? ` (from ${r.source})` : ""}`;
				})
				.join("\n");
		}
		return rows;
	}

	function getConsole(opts: { since?: number; last?: number; level?: ConsoleEntry["level"]; format?: Format } = {}) {
		const last = opts.last ?? (opts.since === undefined ? 100 : undefined);
		let rows = (deps.consoleLog?.read({ since: opts.since }) ?? []).map(({ seq, value }) => ({
			seq,
			time: Math.round(value.time),
			level: value.level,
			message: value.message,
			...(value.count ? { count: value.count } : {}),
		}));
		if (opts.level) rows = rows.filter(r => r.level === opts.level);
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "text") {
			if (!deps.consoleLog) return "(console capture is off)";
			if (!rows.length) return "(no console output recorded)";
			return rows.map(r => `[${r.seq}] ${r.level}: ${r.message}${r.count ? ` ×${r.count}` : ""}`).join("\n");
		}
		return rows;
	}

	function getDom(opts: { selector?: string; limit?: number } = {}) {
		return snapshotDom({
			selector: opts.selector,
			limit: opts.limit,
			owner: el => {
				const id = idForElement(el);
				const node = id !== -1 ? tree.get(id) : null;
				return node ? `${node.name} #${id}` : null;
			},
		});
	}

	/**
	 * Clicks, types, presses a key, selects or checks, like a user would,
	 * then reports what that caused. Accepts one interaction or a list.
	 */
	/** Recent interact() calls: the cursor each step started at, to tell which step caused something. */
	const calls: Array<{ steps: Array<{ from: number; text: string }>; end: number }> = [];

	/** Problems about one component, then its renders, remounts and leaks. */
	function problemsFor(component: Target, opts: { since?: number; format?: Format }) {
		const byName = typeof component === "string" && nameQuery(component);
		const ids = byName ? [] : findIds(component, 1000);
		const names = new Set(byName ? [component as string] : ids.map(id => tree.get(id)?.name).filter((n): n is string => !!n));
		// A name: in the tree, or rendered before (it may have unmounted since).
		const known = !byName || findIds(component, 1).length > 0 || (getRenders({ target: component, last: 1 }) as unknown[]).length > 0;
		if (!names.size || !known) {
			throw new Error(`No component found for ${typeof component === "string" ? JSON.stringify(component) : String(component)}`);
		}
		const label = [...names].join(", ");
		const about = (name: string | undefined) => !!name && names.has(name);
		const only = (p: Problem) => about(p.target?.name);
		const target = byName ? component : ids[0]!;
		const leaks = (getLeaks() as any[]).filter(l => about(l.owner.name));
		const remounts = (getRemounts({ since: opts.since, last: 1000 }) as any[]).filter(r => about(r.name)).slice(-10);
		if (opts.format !== "text") {
			return {
				problems: getProblems({ since: opts.since, only }),
				renders: getRenders({ target, since: opts.since, last: 5 }),
				remounts,
				leaks,
			};
		}
		let problems = getProblems({ since: opts.since, format: "text", only }) as string;
		if (/^No (problems found|current problems)/.test(problems)) problems = `No problems involve ${label}.`;
		const out = [problems, `\nLast renders of ${label}, and why:\n${getRenders({ target, since: opts.since, last: 5, format: "text" })}`];
		if (remounts.length) {
			out.push(
				`\nRemounts of ${label}:\n${remounts
					.map(r => `[${r.seq}] ${r.path}: ${r.prevKey !== r.key ? `key ${JSON.stringify(r.prevKey)} → ${JSON.stringify(r.key)}` : "same key"}${r.afterHmr ? " (after an HMR update)" : ""}`)
					.join("\n")}`,
			);
		}
		if (leaks.length) {
			out.push(
				`\nLeaks of ${label}:\n${leaks
					.map(l => `${l.count} ${l.kind}${l.count === 1 ? "" : "s"}${l.names.length ? ` (${l.names.join(", ")})` : ""}: ${l.problem === "outlived-component" ? "still running after it unmounted" : "created on re-renders"}. ${leakFix(l)}`)
					.join("\n")}`,
			);
		}
		return out.join("\n");
	}

	/** "step 2 of 3 of interact (Clicked …)" for something recorded at `seq` during an interact() call. */
	function stepFor(seq: number): string | null {
		let call: (typeof calls)[number] | undefined;
		for (const c of calls) if (c.steps.length && c.steps[0]!.from <= seq && seq <= c.end) call = c;
		if (!call) return null;
		let i = 0;
		while (i + 1 < call.steps.length && call.steps[i + 1]!.from <= seq) i++;
		const text = call.steps[i]!.text;
		return `${call.steps.length > 1 ? `step ${i + 1} of ${call.steps.length} of ` : ""}interact (${text.length > 80 ? `${text.slice(0, 80)}…` : text})`;
	}

	async function interact(
		interactions: Interaction | Interaction[],
		opts: { settle?: number; format?: Format; read?: string[] } = {},
	) {
		const list = Array.isArray(interactions) ? interactions : [interactions];
		if (opts.read !== undefined && (!Array.isArray(opts.read) || opts.read.some(r => typeof r !== "string"))) {
			throw new Error('read must be a list of targets, e.g. ["[data-testid=cart-count]", "text=Total"]');
		}
		const since = deps.currentSeq() + 1;
		const done: string[] = [];
		const lists = countLists();
		const call = { steps: [] as Array<{ from: number; text: string }>, end: Infinity };
		calls.push(call);
		if (calls.length > 20) calls.shift();
		for (const [n, i] of list.entries()) {
			const from = deps.currentSeq() + 1;
			try {
				done.push(await performInteraction(i));
				call.steps.push({ from, text: done.at(-1)! });
			} catch (err) {
				// Say how far it got: the earlier steps did run.
				if (n === 0 || !(err instanceof Error)) throw err;
				throw new Error(`Step ${n + 1} failed: ${err.message} (after: ${done.join(". ")})`);
			}
			// Let each step render before the next (debounced renders, effects).
			await new Promise(r => setTimeout(r, 30));
		}
		await settle(opts.settle ?? 200);
		call.end = deps.currentSeq();
		const read = opts.read?.length ? readTargets(opts.read) : null;
		const changed = listChanges(lists);
		const head = [
			`${done.join(". ")}.`,
			changed.length ? `\nLists: ${changed.join("; ")}` : "",
			read ? `\nAfterwards:\n${read.map(l => `- ${l}`).join("\n")}` : "",
		]
			.filter(Boolean)
			.join("\n");
		return report(since, head, opts.format, { done, ...(read ? { read } : {}), ...(changed.length ? { lists: changed } : {}) });
	}

	function signalUpdateToJson(seq: number, u: SignalUpdate) {
		return {
			seq,
			time: u.timestamp,
			id: u.signalId,
			name: u.signalName,
			type: u.signalType,
			...(u.type === "update"
				? { prev: toAgentValue(u.prevValue), next: toAgentValue(u.newValue) }
				: {}),
			...(u.subscribedTo ? { triggeredBy: signals.known.get(u.subscribedTo)?.name ?? u.subscribedTo } : {}),
			...(u.recomputed ? { recomputed: true, outputChanged: !!u.outputChanged } : {}),
			depth: u.depth,
		};
	}

	/** signals-debug ids of @preact/signals' own signals behind `{signal}` text bindings. */
	function textBindingIds(): Set<string> {
		const out = new Set<string>();
		if (!deps.registry?.installed) return out;
		for (const { entry, obj } of deps.registry.live()) {
			if (entry.owner && TEXT_COMPONENTS.has(entry.owner.name)) {
				const id = debugId(obj);
				if (id) out.add(id);
			}
		}
		return out;
	}

	function getSignalUpdates(
		opts: { since?: number; last?: number; name?: string; format?: Format } = {},
	) {
		if (typeof window !== "undefined") signals.sync(window);
		const last = opts.last ?? (opts.since === undefined ? 100 : undefined);
		const hidden = textBindingIds();
		let rows = signals.updates
			.read({ since: opts.since })
			.filter(({ value }) => !hidden.has(value.update.signalId))
			.map(({ seq, value }) => signalUpdateToJson(seq, value.update));
		if (opts.name) rows = rows.filter(r => r.name === opts.name);
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "text") {
			if (!signals.api) return "(@preact/signals-debug is not loaded)";
			return rows.length
				? rows
						.map(r =>
							"next" in r
								? `[${r.seq}] ${r.type} ${describeChange(r.name, r.prev, r.next).join(", ")}`
								: `[${r.seq}] ${r.type} ${r.name} ran`,
						)
						.join("\n")
				: "(no signal updates recorded)";
		}
		return rows;
	}

	/** Signals each mounted component read during its last render. */
	function componentReaders(): Map<object, Array<{ id: number; name: string }>> {
		const out = new Map<object, Array<{ id: number; name: string }>>();
		for (const node of tree.nodes.values()) {
			const r = rendererFor(node.id);
			const vnode = r?.getVNodeById(node.id);
			const c = vnode && (vnode.__c ?? vnode._component);
			let src = c?.__$u?.s;
			const seen = new Set();
			while (src != null && !seen.has(src)) {
				seen.add(src);
				if (src.S) {
					const list = out.get(src.S) ?? [];
					list.push({ id: node.id, name: node.name });
					out.set(src.S, list);
				}
				src = src.n;
			}
		}
		return out;
	}

	/** signals-debug's id for a signal object, if it assigned one. */
	function debugId(signal: any): string | null {
		// `_debugId`, mangled (see @preact/signals' mangle.json).
		const id = signal?.a;
		return typeof id === "string" && id.startsWith("signal_") ? id : null;
	}

	/** Current value without running app code: a computed's cached value. */
	function currentValue(s: any): unknown {
		if (isComputed(s)) {
			// `_value`; `peek()` would recompute an unobserved computed.
			return toAgentValue(s.v);
		}
		try {
			return toAgentValue(s.peek());
		} catch {
			return "[Unreadable]";
		}
	}

	function owner(entry: RegistryEntry | null) {
		if (!entry?.owner) return undefined;
		const id = idForInstance(entry.owner.ref.deref());
		return { id, name: entry.owner.name };
	}

	function getSignals(opts: { name?: string; limit?: number; format?: Format } = {}) {
		if (typeof window !== "undefined") signals.sync(window);
		type Row = {
			id: string | null;
			name: string;
			type: string;
			value?: unknown;
			updates: number;
			subscribers?: number;
			readBy?: Array<{ id: number; name: string }>;
			createdBy?: { id: number | null; name: string };
			dependsOn?: string[];
			disposed?: true;
		};
		const rows = new Map<object | string, Row>();
		const byDebugId = new Map<string, object | string>();
		// signals-debug ids of @preact/signals' internal text-binding signals.
		const hidden = new Set<string>();
		// Values are serialized after `limit` is applied: a big app has
		// thousands of signals.
		const sources = new Map<Row, unknown>();
		const rawValues = new Map<Row, unknown>();
		const live = (s: any, entry: Parameters<typeof owner>[0]): Row => {
			const computed = isComputed(s);
			const row: Row = {
				id: debugId(s),
				name: signalName(s) ?? (computed ? "(anonymous computed)" : "(anonymous signal)"),
				type: computed ? "computed" : "signal",
				value: undefined,
				updates: 0,
				subscribers: subscriberCount(s),
			};
			const by = owner(entry);
			if (by) row.createdBy = by;
			if (row.id) byDebugId.set(row.id, s);
			sources.set(row, s);
			return row;
		};

		// 1. Everything created since page load (needs trackSignals()).
		if (deps.registry?.installed) {
			for (const { entry, obj } of deps.registry.live()) {
				if (entry.kind !== "signal") continue;
				// @preact/signals' own signals behind `{signal}` text bindings and signal props.
				if ((entry.owner && TEXT_COMPONENTS.has(entry.owner.name)) || isPropBinding(obj)) {
					const id = debugId(obj);
					if (id) hidden.add(id);
					continue;
				}
				rows.set(obj, live(obj, entry));
			}
		}
		// 2. Signals mounted components read.
		for (const [signal, readers] of componentReaders()) {
			const row = rows.get(signal) ?? live(signal, null);
			row.readBy = readers;
			rows.set(signal, row);
		}
		// 3. What signals-debug reported: update counts, dependencies, and
		// signals we haven't seen otherwise.
		for (const k of signals.known.values()) {
			if (k.type === "effect" || k.type === "component" || hidden.has(k.id)) continue;
			const key = byDebugId.get(k.id);
			const row = key !== undefined ? rows.get(key) : undefined;
			if (row) {
				row.updates = k.updates;
				if (k.dependencies.length) row.dependsOn = k.dependencies;
				if (k.disposed && !row.subscribers) row.disposed = true;
				continue;
			}
			rows.set(k.id, {
				id: k.id,
				name: k.name,
				type: k.type,
				...(k.hasValue ? { value: undefined } : {}),
				updates: k.updates,
				...(k.dependencies.length ? { dependsOn: k.dependencies } : {}),
				...(k.disposed ? { disposed: true as const } : {}),
			});
			if (k.hasValue) rawValues.set(rows.get(k.id)!, k.value);
		}

		let list = [...rows.values()];
		if (opts.name) list = list.filter(r => r.name === opts.name);
		const limit = opts.limit ?? 200;
		const more = Math.max(0, list.length - limit);
		if (more) list = list.slice(0, limit);
		for (const row of list) {
			if (sources.has(row)) row.value = currentValue(sources.get(row));
			else if (rawValues.has(row)) row.value = toAgentValue(rawValues.get(row));
		}
		if (opts.format === "text") {
			if (!list.length) return signals.api || deps.registry?.installed ? "(no signals seen yet)" : "(@preact/signals-debug is not loaded)";
			return (
				list
					.map(r => {
						const readers = r.readBy ? `, read by ${r.readBy.map(x => `${x.name} #${x.id}`).join(", ")}` : "";
						const created = r.createdBy ? `, created by ${r.createdBy.name}${r.createdBy.id !== null ? ` #${r.createdBy.id}` : ""}` : "";
						const subs = r.subscribers !== undefined ? `, ${r.subscribers} subscribers` : "";
						const value = "value" in r ? ` = ${preview(r.value, 60)}` : "";
						return `${r.name}${value} (${r.type}, ${r.updates} updates${subs}${readers}${created})${r.disposed ? " [disposed]" : ""}`;
					})
					// Identical lines (e.g. one signal per remount) once, with a count.
					.reduce<Array<{ line: string; n: number }>>((out, line) => {
						const prev = out[out.length - 1];
						if (prev && prev.line === line) prev.n++;
						else out.push({ line, n: 1 });
						return out;
					}, [])
					.map(({ line, n }) => (n > 1 ? `${line} ×${n} (identical)` : line))
					.join("\n") + (more ? `\n… ${more} more (pass { limit })` : "")
			);
		}
		return list;
	}

	function leakFix(l: { problem: string; inEffect?: boolean }): string {
		return l.problem === "outlived-component"
			? l.inEffect
				? "Return the dispose function from that effect (useEffect(() => effect(...), [])), or use useSignalEffect()."
				: "Dispose it in a cleanup, or use useSignalEffect()."
			: l.problem === "created-in-render"
				? "Create it once: useSignal() or useComputed() (or useMemo). If something else keeps it (a closure, a store), ignore this."
				: "Create it once: useSignal(), useComputed(), useSignalEffect() or useMemo().";
	}

	function getLeaks(opts: { format?: Format } = {}) {
		type Leak = {
			problem: "outlived-component" | "created-on-rerender" | "created-in-render";
			/** `id` is null once the component has unmounted. */
			owner: { id: number | null; name: string };
			kind: "effect" | "signal" | "computed";
			count: number;
			names: string[];
			/** created-on-rerender: re-renders that created something / all re-renders. */
			rerenders?: { creating: number; total: number };
			/** Created by the component's effects (useEffect & co), not while it rendered. */
			inEffect?: boolean;
			/** Unmounted instances of the component in this row (one row for them all). */
			instances?: number;
			/** performance.now() when the newest of them was created. */
			lastCreated: number;
		};
		const groups = new Map<string, Leak>();
		const instancesOf = new Map<Leak, Set<number>>();
		// What each owner's hooks hold (`useMemo`, `useRef`, `useState`): a
		// signal kept there was memoized, even if the memo was recomputed.
		const heldCache = new Map<OwnerRecord, Set<unknown>>();
		const held = (own: OwnerRecord) => {
			let set = heldCache.get(own);
			if (set) return set;
			set = new Set();
			for (const state of hookList(own.ref.deref()) ?? []) {
				const value = state?._value !== undefined ? state._value : state?.__;
				const values = Array.isArray(value)
					? value
					: value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
						? Object.values(value)
						: [value];
				for (const v of values) set.add(v);
			}
			heldCache.set(own, set);
			return set;
		};
		// Everything an owner keeps: its hooks' values and its own fields,
		// a few levels deep (a store object in a useMemo, `this.count`).
		const keptCache = new Map<OwnerRecord, Set<unknown>>();
		const kept = (own: OwnerRecord) => {
			let set = keptCache.get(own);
			if (set) return set;
			set = new Set();
			const c = own.ref.deref() as Record<string, unknown> | undefined;
			const queue: Array<[unknown, number]> = [];
			for (const state of hookList(c) ?? []) queue.push([state?._value !== undefined ? state._value : state?.__, 0]);
			if (c) {
				for (const key of Object.keys(c)) {
					// Preact's own fields (mangled), props and context aren't the component's to keep.
					if (key.startsWith("_") || key === "props" || key === "context") continue;
					queue.push([c[key], 0]);
				}
			}
			let visits = 0;
			while (queue.length && visits++ < 2000) {
				const [value, depth] = queue.shift()!;
				if (!value || typeof value !== "object" || set.has(value)) continue;
				set.add(value);
				// A signal: kept, and not walked into (its subscribers aren't ours).
				if (typeof (value as any).peek === "function" || depth >= 4 || (value as any).nodeType) continue;
				const children =
					value instanceof Map ? [...value.values()] : value instanceof Set ? [...value] : Array.isArray(value) ? value : Object.values(value);
				for (const child of children.slice(0, 200)) queue.push([child, depth + 1]);
			}
			keptCache.set(own, set);
			return set;
		};
		// Per owner and kind: a memoized computed doesn't excuse a leaking effect.
		const memoized = new Set<string>();
		const kindOf = (entry: RegistryEntry, obj: unknown) =>
			entry.kind === "effect" ? "effect" : isComputed(obj) ? "computed" : "signal";
		if (deps.registry?.installed) {
			deps.registry.prune();
			for (const { entry, obj } of deps.registry.live()) {
				if (entry.createdOnRerender && entry.owner && held(entry.owner).has(obj)) {
					memoized.add(`${entry.owner.seq}:${kindOf(entry, obj)}`);
				}
			}
			for (const { entry, obj } of deps.registry.live()) {
				const own = entry.owner;
				if (!own || TEXT_COMPONENTS.has(own.name)) continue;
				const kind = kindOf(entry, obj);
				const disposed = isDisposed(obj);
				let problem: Leak["problem"] | null = null;
				if (kind === "effect" && own.unmounted && !disposed && !entry.cleanup?.pending) problem = "outlived-component";
				else if (
					kind !== "effect" &&
					!entry.createdOnRerender &&
					!entry.inEffect &&
					!own.unmounted &&
					!createsOnRerender(own) &&
					!kept(own).has(obj)
				) {
					// Created on the first render and kept nowhere on the component:
					// the next render (or mount) makes another. Remounts hide it
					// from the re-render test.
					problem = "created-in-render";
				}
				else if (
					entry.createdOnRerender &&
					!disposed &&
					!own.unmounted &&
					!memoized.has(`${own.seq}:${kind}`) &&
					createsOnRerender(own)
				) {
					problem = "created-on-rerender";
				}
				if (!problem) continue;
				// One group per mounted instance; unmounted instances of a
				// component share one (toggling it 20 times is one problem).
				// Created in render: one row per component, however many rows of a list.
				const key =
					own.unmounted || problem === "created-in-render"
						? `${problem}:${kind}:byname:${own.name}`
						: `${problem}:${kind}:${own.seq}`;
				let leak = groups.get(key);
				if (!leak) {
					leak = {
						problem,
						owner: { id: idForInstance(own.ref.deref()), name: own.name },
						kind,
						count: 0,
						names: [],
						lastCreated: 0,
						...(problem === "created-on-rerender"
							? { rerenders: { creating: own.rerendersWithCreation, total: own.rerenders } }
							: {}),
					};
					groups.set(key, leak);
				}
				leak.count++;
				leak.lastCreated = Math.max(leak.lastCreated, Math.round(entry.created));
				if (entry.inEffect) leak.inEffect = true;
				if (own.unmounted) {
					let set = instancesOf.get(leak);
					if (!set) instancesOf.set(leak, (set = new Set()));
					set.add(own.seq);
					if (set.size > 1) leak.instances = set.size;
				}
				const name = signalName(obj);
				if (name && leak.names.length < 5 && !leak.names.includes(name)) leak.names.push(name);
			}
		}
		const list = [...groups.values()];
		if (opts.format === "text") {
			if (!deps.registry?.installed) return "(signal tracking is off: call trackSignals(), the Vite plugin does this)";
			if (!list.length) return "(no leaks found)";
			return list
				.map(l => {
					const what = `${l.count} ${l.kind}${l.count === 1 ? "" : "s"}${l.names.length ? ` (${l.names.join(", ")})` : ""}`;
					const who = `${l.owner.name}${l.owner.id !== null ? ` #${l.owner.id}` : ""}${l.instances ? ` (${l.instances} unmounted instances)` : ""}`;
					return l.problem === "outlived-component"
						? `${who}: ${what} still running after it unmounted${l.inEffect ? ", created in its useEffect/useLayoutEffect" : ""}. ${leakFix(l)}`
						: l.problem === "created-in-render"
							? `${who}: ${what} created while it rendered and kept in no hook or field, so each render or mount makes a new one. ${leakFix(l)}`
							: `${who}: ${what} alive, created during ${l.rerenders!.creating} of its ${l.rerenders!.total} re-renders. ${leakFix(l)}`;
				})
				.join("\n");
		}
		return list;
	}

	/**
	 * Signals a component created on first renders, across its instances:
	 * with remounts, state that starts over on every mount. Evidence only:
	 * useSignal() in a remounting component does the same as signal() in
	 * render.
	 */
	function signalsPerMount(path: string): string | null {
		const found: string[] = [];
		for (const [name, m] of deps.registry?.mountCreations ?? []) {
			if (m.instances < 2 || TEXT_COMPONENTS.has(name)) continue;
			// The remounted component, or one inside it.
			const at = [...m.paths].find(p => p === path || p.startsWith(`${path} > `));
			if (!at) continue;
			const names = new Set<string>();
			for (const { entry, obj } of deps.registry!.live()) {
				if (entry.kind !== "signal" || entry.owner?.name !== name || entry.createdOnRerender) continue;
				const n = signalName(obj);
				if (n) names.add(n);
				if (names.size >= 5) break;
			}
			const who = at === path ? "Its" : `${at.slice(path.length + 3)}:`;
			found.push(
				`${who} ${m.instances} mounts created ${m.created} signal${m.created === 1 ? "" : "s"}${names.size ? ` (${[...names].join(", ")})` : ""} on their first render`,
			);
			if (found.length >= 3) break;
		}
		if (!found.length) return null;
		return `${found.join("; ")}: that state starts over with each mount. It would also hide a signal() created in render (instead of useSignal()), which only shows on re-renders: check again once this stops remounting.`;
	}

	function getRemounts(opts: { since?: number; last?: number; format?: Format } = {}) {
		const last = opts.last ?? (opts.since === undefined ? 50 : undefined);
		let rows = (deps.remounts?.read({ since: opts.since }) ?? []).map(({ seq, value }) => ({
			seq,
			time: Math.round(value.time),
			id: tree.get(value.id) ? value.id : null,
			name: value.name,
			path: value.path,
			prevKey: value.prevKey,
			key: value.key,
			...(value.afterHmr ? { afterHmr: true } : {}),
		}));
		if (last !== undefined && rows.length > last) rows = rows.slice(rows.length - last);
		if (opts.format === "text") {
			if (!rows.length) return "(no remounts recorded)";
			return rows
				.map(r => {
					const why =
						r.prevKey !== r.key
							? `key ${JSON.stringify(r.prevKey)} → ${JSON.stringify(r.key)}`
							: r.key
								? `same key ${JSON.stringify(r.key)}: is the component type created during render?`
								: "no key: is the component type created during render, or the list unkeyed?";
					return `[${r.seq}] ${r.path} remounted (${why})${r.afterHmr ? " — right after an HMR update, likely the edit itself" : ""}`;
				})
				.join("\n");
		}
		return rows;
	}

	function contextsOf(vnode: any) {
		const c = vnode?.__c ?? vnode?._component;
		if (!c) return null;
		const out = [...consumedContexts(c, hookList(c)).values()].map(x => {
			const providerId = x.provider ? idForInstance(x.provider) : null;
			return {
				name: x.name,
				value: toAgentValue(x.value),
				provider: x.provider
					? { id: providerId, path: providerId !== null ? tree.path(providerId).join(" > ") : null }
					: null,
			};
		});
		return out.length ? out : null;
	}

	function getSignalGraph() {
		const nodes = new Map<string, { id: string; name: string; type: string }>();
		const links = new Map<string, { source: string; target: string }>();
		const link = (source: string, target: string) => {
			links.set(`${source}->${target}`, { source, target });
		};
		for (const k of signals.known.values()) {
			nodes.set(k.id, { id: k.id, name: k.name, type: k.type });
			for (const dep of k.dependencies) link(dep, k.id);
		}
		for (const [signal, readers] of componentReaders()) {
			const id = debugId(signal);
			if (!id) continue;
			if (!nodes.has(id)) {
				nodes.set(id, {
					id,
					name: signalName(signal) ?? "(anonymous)",
					type: typeof (signal as any).x === "function" ? "computed" : "signal",
				});
			}
			for (const reader of readers) {
				const cid = `component:${reader.id}`;
				nodes.set(cid, { id: cid, name: reader.name, type: "component" });
				link(id, cid);
			}
		}
		return { nodes: [...nodes.values()], links: [...links.values()] };
	}

	function treeToJson(id: number, depth: number): unknown {
		const node = tree.get(id);
		if (!node) return null;
		const key = keyOf(node);
		return {
			id: node.id,
			name: node.name,
			kind: node.kind,
			...(key ? { key } : {}),
			...(node.hocs ? { hocs: node.hocs } : {}),
			children:
				depth <= 0
					? node.children.length
						? `${node.children.length} more`
						: []
					: node.children.map(c => treeToJson(c, depth - 1)),
		};
	}

	function treeToText(id: number, depth: number, indent: string, out: string[]) {
		const node = tree.get(id);
		if (!node) return;
		const key = keyOf(node);
		const extra = [
			node.kind === "class" ? "class" : node.kind !== "function" ? node.kind : "",
			key ? `key=${JSON.stringify(key)}` : "",
			node.hocs?.length ? `hocs=${node.hocs.join(",")}` : "",
		]
			.filter(Boolean)
			.join(" ");
		out.push(`${indent}${node.name} #${node.id}${extra ? ` [${extra}]` : ""}`);
		if (depth <= 0) {
			if (node.children.length) out.push(`${indent}  … ${node.children.length} children`);
			return;
		}
		// Keyed list rows of one component: the first few, then a count.
		const children = node.children;
		for (let i = 0; i < children.length; ) {
			const first = tree.get(children[i]!);
			let end = i + 1;
			if (first && keyOf(first)) {
				while (end < children.length) {
					const next = tree.get(children[end]!);
					if (!next || next.name !== first.name || !keyOf(next)) break;
					end++;
				}
			}
			if (end - i < 6) {
				for (; i < end; i++) treeToText(children[i]!, depth - 1, `${indent}  `, out);
				continue;
			}
			for (let j = i; j < i + 2; j++) treeToText(children[j]!, depth - 1, `${indent}  `, out);
			const rest = children.slice(i + 2, end);
			const last = tree.get(rest[rest.length - 1]!)!;
			out.push(
				`${indent}  … ${rest.length} more ${first!.name} rows (#${rest[0]} key=${JSON.stringify(keyOf(tree.get(rest[0]!)!))} … #${last.id} key=${JSON.stringify(keyOf(last))}): get_tree root=#id for one`,
			);
			i = end;
		}
	}

	function hooksToJson(data: any[] | null, component: object | null): unknown[] | null {
		const names = component ? deps.hookNames?.get(component) : undefined;
		if (!Array.isArray(data)) return null;
		const byId = new Map<string, any>(data.map(d => [d.id, d]));
		const build = (id: string): unknown => {
			const d = byId.get(id);
			if (!d) return null;
			const native = d.meta && typeof d.meta === "object" && "index" in d.meta;
			if (native) {
				// The adapter appends `addHookName` names ("useState count"), but
				// hands them out by position, so a hook without one shifts the
				// rest. The render log knows which hook index each belongs to.
				const space = typeof d.name === "string" ? d.name.indexOf(" ") : -1;
				const name = names?.get(d.meta.index);
				return {
					hook: space > 0 ? d.name.slice(0, space) : d.name,
					...(name ? { name } : {}),
					index: d.meta.index,
					value: d.value === "__preact_empty__" ? undefined : fromSerialized(d.value),
					...(d.editable ? { editable: true } : {}),
				};
			}
			return {
				hook: d.name,
				...(d.value !== "__preact_empty__" && d.value != null ? { debugValue: fromSerialized(d.value) } : {}),
				children: (d.children as string[])
					.filter(c => byId.get(c)?.meta != null)
					.map(build),
			};
		};
		const root = byId.get("root");
		return root ? (root.children as string[]).map(build) : null;
	}

	function liveSignals(vnode: any) {
		const c = vnode && (vnode.__c ?? vnode._component);
		const out: unknown[] = [];
		let node = c?.__$u?.s;
		const seen = new Set();
		let index = 0;
		while (node != null && !seen.has(node)) {
			seen.add(node);
			const s = node.S;
			let value: unknown;
			try {
				value = toAgentValue(s?.peek());
			} catch {
				value = "[Unreadable]";
			}
			out.push({
				index: index++,
				...(debugId(s) ? { id: debugId(s) } : {}),
				name: signalName(s) ?? null,
				type: typeof s?.x === "function" ? "computed" : "signal",
				value,
			});
			node = node.n;
		}
		return out.length ? out : null;
	}

	/** One line of JSON, cut at `max` characters. */
	function brief(value: unknown, max = 200): string {
		let text: string;
		try {
			text = JSON.stringify(value) ?? String(value);
		} catch {
			text = String(value);
		}
		return text.length > max ? `${text.slice(0, max)}…` : text;
	}

	function inspectText(out: Record<string, any>): string {
		// Absolute in JSON (the editor link needs it), relative to the project here.
		const head = `${out.name} #${out.id} (${out.kind}${out.key ? `, key ${JSON.stringify(out.key)}` : ""})${out.source ? ` at ${relativePaths(out.source)}` : ""}`;
		const lines = [head, `path: ${out.path}`];
		if (out.props && Object.keys(out.props).length) lines.push(`props: ${brief(out.props, 400)}`);
		if (out.state) lines.push(`state: ${brief(out.state, 400)}`);
		const hook = (h: any, depth: number): void => {
			const pad = "  ".repeat(depth);
			if (h?.children) {
				lines.push(`${pad}${h.hook}${h.debugValue !== undefined ? ` ${brief(h.debugValue)}` : ""}`);
				for (const child of h.children) hook(child, depth + 1);
				return;
			}
			if (h) lines.push(`${pad}[${h.index}] ${h.hook}${h.name ? ` ${h.name}` : ""}: ${brief(h.value)}`);
		};
		if (Array.isArray(out.hooks) && out.hooks.length) {
			lines.push("hooks:");
			for (const h of out.hooks) hook(h, 1);
		} else if (typeof out.hooks === "string") {
			lines.push(`hooks: ${out.hooks}`);
		}
		if (out.signals) {
			lines.push("signals read:");
			for (const sig of out.signals) lines.push(`  [${sig.index}] ${sig.type} ${sig.name ?? "(anonymous)"}: ${brief(sig.value)}`);
		}
		if (out.contexts) {
			lines.push("contexts:");
			for (const ctx of out.contexts) {
				lines.push(`  ${ctx.name}: ${brief(ctx.value)} (${ctx.provider ? `from ${ctx.provider.path ?? `#${ctx.provider.id}`}` : "default value"})`);
			}
		}
		if (out.context && Object.keys(out.context).length) lines.push(`legacy context: ${brief(out.context)}`);
		if ("suspended" in out) lines.push(`suspended: ${out.suspended}`);
		return lines.join("\n");
	}

	function inspect(target: Target, opts: { maxBytes?: number; hooks?: boolean; format?: Format } = {}) {
		const id = resolve(target);
		const r = rendererFor(id);
		const vnode = r?.getVNodeById(id);
		const node = tree.get(id);
		if (!r || !vnode || !node) return null;
		const c = vnode.__c ?? vnode._component;

		// Hooks can only be read by re-running them, which the adapter does
		// (exactly like selecting the component in the Components tab).
		// `{ hooks: false }` skips that, for callers that poll.
		let data: any = null;
		let hooks: unknown = null;
		if (opts.hooks !== false) {
			try {
				data = r.inspect(id);
				hooks = hooksToJson(data?.hooks ?? null, c ?? null);
			} catch (err) {
				hooks = `[Unreadable: ${err instanceof Error ? err.message : String(err)}]`;
			}
		}

		const state =
			node.kind === "class" && c?.state && typeof c.state === "object" && Object.keys(c.state).length
				? c.state
				: null;
		const key = keyOf(node);
		const src = vnode.__source;
		const out: Record<string, unknown> = {
			id,
			name: node.name,
			kind: node.kind,
			...(key ? { key } : {}),
			path: tree.path(id).join(" > "),
			...(src?.fileName
				? { source: `${src.fileName}:${src.lineNumber ?? 0}:${src.columnNumber ?? 0}` }
				: {}),
			props: toAgentValue(withoutDevProps(vnode.props)) ?? null,
			state: toAgentValue(state) ?? null,
			hooks,
			signals: liveSignals(vnode),
			contexts: contextsOf(vnode),
			context: toAgentValue(withoutInternalContext(c?.context)) ?? null,
			...(data?.canSuspend ? { suspended: data.suspended } : {}),
		};
		const fitted = fitToBudget(out, opts.maxBytes ?? 20_000);
		return opts.format === "text" ? inspectText(fitted as Record<string, any>) : fitted;
	}

	function update(target: Target, kind: string, path: string | number | Array<string | number>, value: unknown) {
		const id = resolve(target);
		const r = rendererFor(id);
		if (!r) throw new Error(`Component #${id} is gone`);
		switch (kind) {
			case "props":
			case "state":
			case "context": {
				const parts = Array.isArray(path)
					? path
					: String(path)
							.split(".")
							.filter(Boolean)
							.map(p => (/^\d+$/.test(p) ? Number(p) : p));
				// The adapter follows inherited properties when setting values.
				const bad = parts.find(p => FORBIDDEN_KEYS.has(String(p)));
				if (bad !== undefined) throw new Error(`Refusing to update "${String(bad)}"`);
				if (parts.length === 0) throw new Error("update() needs a path, e.g. \"label\" or \"todo.done\"");
				r.update(id, kind, parts, value);
				return true;
			}
			case "hook":
				if (!r.updateHook) throw new Error("This Preact version doesn't support editing hooks");
				r.updateHook(id, Number(path), value);
				return true;
			case "signal":
				if (!r.updateSignal) throw new Error("This Preact version doesn't support editing signals");
				r.updateSignal(id, Number(path), value);
				return true;
			default:
				throw new Error(`Unknown kind "${kind}", use props, state, context, hook or signal`);
		}
	}

	return {
		version: deps.version,
		help: () => HELP,

		getTree(opts: { root?: Target; depth?: number; format?: Format } = {}) {
			const depth = opts.depth ?? 50;
			const roots = opts.root !== undefined ? [resolve(opts.root)] : tree.topLevel();
			if (opts.format === "text") {
				const out: string[] = [];
				for (const id of roots) treeToText(id, depth, "", out);
				return out.length ? out.join("\n") : "(no Preact roots rendered yet)";
			}
			return roots.map(id => treeToJson(id, depth));
		},

		find(query: Target, opts: { limit?: number } = {}) {
			return findIds(query, opts.limit ?? 20)
				.map(id => tree.get(id))
				.filter((n): n is TreeNode => !!n)
				.map(summary);
		},

		inspect,
		update,
		getRenders,
		getEffects,
		getRootIssues,
		getErrors,
		getProblems,
		afterEdit,
		interact,
		getDom,
		getNetwork,
		getConsole,

		/** Reloads the page (over the bridge: needs allowUpdate). */
		reload() {
			setTimeout(() => location.reload(), 50);
			return "Reloading.";
		},

		whyDidRender(target: Target, opts: { last?: number; format?: RenderFormat } = {}) {
			return getRenders({ target, last: opts.last ?? 5, format: opts.format });
		},

		mark: () => deps.currentSeq() + 1,

		startRecording() {
			recording = deps.currentSeq() + 1;
			return recording;
		},

		stopRecording(opts: { format?: Format } = {}) {
			const since = recording ?? deps.currentSeq() + 1;
			recording = null;
			if (opts.format === "text") {
				return `Renders:\n${getRenders({ since, format: "text" })}\n\nSignal updates:\n${getSignalUpdates({ since, format: "text" })}`;
			}
			return {
				renders: getRenders({ since }),
				signalUpdates: getSignalUpdates({ since }),
			};
		},

		getSignals,
		getSignalUpdates,
		getSignalGraph,
		getLeaks,
		getRemounts,

		/** Diagnostics: what is (not) connected. */
		status() {
			return {
				version: deps.version,
				renderers: renderers().length,
				components: tree.nodes.size,
				roots: tree.roots.length,
				signalsDebug: !!signals.api,
				asyncTree: deps.asyncTree,
				renders: { buffered: renders.size, dropped: renders.dropped },
				signalUpdates: { buffered: signals.updates.size, dropped: signals.updates.dropped },
				signalTracking: !!deps.registry?.installed,
				errors: { buffered: deps.errors?.size ?? 0, dropped: deps.errors?.dropped ?? 0 },
				hmr: !!deps.waitForUpdate,
			};
		},
	};
}

export type AgentApi = ReturnType<typeof createAgentApi>;
