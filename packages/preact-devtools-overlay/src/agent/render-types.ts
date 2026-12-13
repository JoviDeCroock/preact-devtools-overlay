/**
 * Render log types, kept apart from `render-log.ts` so the published type
 * declarations don't reach into vendored code.
 */

export type RenderReason =
	| "mount"
	| "signal"
	| "hooks"
	| "state"
	| "props"
	| "context"
	| "parent"
	| "force";

export interface Change {
	key: string;
	prev: unknown;
	next: unknown;
}

export interface RenderLogEntry {
	/** Increases by one per Preact commit (across all roots). */
	commit: number;
	/** `performance.now()` when the component rendered. */
	time: number;
	name: string;
	/** Main reason; see `reasons` for all of them. */
	reason: RenderReason;
	/** Synchronous records during this re-render, including its subtree. */
	mutations?: DomMutations;
	reasons: RenderReason[];
	props?: Change[];
	state?: Change[];
	/** Changed `useState`/`useReducer` values, keyed by the hook's name (see the Vite plugin's `hookNames`), else `useState[<hook index>]`. */
	hooks?: Change[];
	/** Signals read during the previous render whose value changed since. */
	signals?: Change[];
	/** Consumed contexts (`useContext`, `contextType`) whose value changed, keyed by display name. */
	context?: Change[];
	/** Effects this render scheduled (re-renders only), with the dependencies that changed. */
	effects?: EffectRun[];
	/** What set the state that caused this render, when known (e.g. an effect calling a state setter). */
	cause?: RenderCause;
	/** The component's `key`, when it looks like an index key (equals its position among its siblings) and it kept local state while its props changed. */
	indexKey?: string | number;
	/** Render time of the component itself plus its subtree. */
	durationMs: number;
	/** Identical renders collapsed into this entry (a render loop, typically). Absent means 1. */
	repeat?: number;
	/** With `repeat`: commit and time of the first of the collapsed renders. */
	firstCommit?: number;
	firstTime?: number;
	/** With `repeat`: the collapsed renders had the same changes but different values. */
	valuesVary?: boolean;
	/** @internal With `repeat`: [seq, commit, time] of each collapsed render (the newest 1000), for `since` queries. */
	occurrences?: number[];
	/** @internal Used to resolve the devtools id at query time. */
	component: WeakRef<object> | null;
}

export interface EffectRun {
	/** `useEffect` or `useLayoutEffect`. */
	hook: "useEffect" | "useLayoutEffect";
	/** Hook index in the component (as in `inspect()`). */
	index: number;
	/** Dependencies that changed, keyed by their source text (with the Vite plugin) else `dep[i]`. `"none"`: no dependency array, runs after every render. */
	deps: Change[] | "none";
	/** Start of the effect function's source, to find it in the code. */
	source?: string;
}

export interface RenderCause {
	/** E.g. "useEffect[1]". */
	effect: string;
	/** The component whose effect set the state. */
	name: string;
	component: WeakRef<object> | null;
	/** The effect belongs to the component that re-rendered. */
	self: boolean;
}

export interface DomMutations {
	text: number;
	attributes: number;
	children: number;
}

export interface RootIssue {
	kind: "hydration" | "runtime-conflict";
	source: "node" | "initial-text" | "hydrated-text" | "renderer";
	title: string;
	detail: string;
}

export interface EffectEvent {
	name: string;
	hook: string;
	phase: "setup" | "cleanup";
	time: number;
	component: WeakRef<object> | null;
}

export function mutationText(m: DomMutations): string {
	return m.text + m.attributes + m.children === 0
		? "no observed DOM mutations"
		: `DOM mutations (${m.text} text, ${m.attributes} attribute, ${m.children} child list)`;
}
