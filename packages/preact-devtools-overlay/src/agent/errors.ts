/**
 * Errors and warnings for the agent API: render/effect errors (Preact's
 * `catchError` hook), errors thrown by event handlers and other uncaught
 * errors, unhandled rejections, `console.error`/`console.warn` (preact/debug
 * reports there) and Vite errors (failed transforms, HMR). Plus HMR updates,
 * so the render log can show where an edit landed.
 */
import type { RingBuffer } from "./ring-buffer.js";
import { createSourceMapper } from "./source-map.js";

export type ErrorKind =
	| "render"
	| "effect"
	| "event-handler"
	| "uncaught"
	| "unhandled-rejection"
	| "console.error"
	| "console.warn"
	| "vite";

export interface ErrorEntry {
	kind: ErrorKind;
	time: number;
	message: string;
	/** Trimmed stack, URLs made relative to the dev server. */
	stack?: string;
	/** First stack frame (or Vite location) in the app's own code: "src/app.tsx:12:5". */
	source?: string;
	/** Component the error belongs to (render/effect errors). */
	name?: string;
	component?: WeakRef<object> | null;
	/** Owner path, outermost first: "App > Search". */
	path?: string;
	/** For errors thrown by an event handler: the event type and the element it was bound to. */
	event?: string;
	element?: WeakRef<Element> | null;
	/** Vite error frame (code excerpt). */
	frame?: string;
	/** Times this error repeated (collapsed), absent means 1. */
	count?: number;
	firstTime?: number;
}

export interface HmrEvent {
	time: number;
	kind: "update" | "full-reload";
	files: string[];
}

/** What a page-side `import.meta.hot` offers. */
export interface HotLike {
	on(event: string, cb: (data: any) => void): void;
}

const MAX_MESSAGE = 500;
const STACK_FRAMES = 6;
const hasWeakRef = typeof WeakRef !== "undefined";

export function weak<T extends object>(value: T | null | undefined): WeakRef<T> | null {
	return value && hasWeakRef ? new WeakRef(value) : null;
}

function clip(text: string, max = MAX_MESSAGE): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** `http://localhost:5173/src/app.tsx?t=123:4:5` → `src/app.tsx:4:5`. */
export function relativeUrl(text: string, origin = typeof location !== "undefined" ? location.origin : ""): string {
	let out = text;
	if (origin) out = out.split(`${origin}/`).join("");
	// Vite's cache-busting and import queries.
	return out.replace(/\?(?:t|v|import|direct)=?[\w.&=-]*(?=:\d)/g, "");
}

function isLibraryFrame(frame: string): boolean {
	return /node_modules|\/\.vite\/|@vite\/|preact-devtools-overlay|<anonymous>|native code/.test(frame);
}

/** Our own frames (the agent API dispatching events, the bridge). */
const OWN_FRAME = /\/preact-devtools-overlay\/dist\/|\/@preact-devtools-overlay\//;

/** Stack frames (without the message line), trimmed and relative, without our own frames. */
export function cleanStack(stack: unknown): string[] {
	if (typeof stack !== "string") return [];
	return relativeUrl(stack)
		.split("\n")
		.map(line => line.trim())
		.filter(line => /^at |@|:\d+:\d+\)?$/.test(line) && !/^\w*Error\b/.test(line) && !OWN_FRAME.test(line))
		.slice(0, 30);
}

function firstAppFrame(frames: string[]): string | undefined {
	for (const frame of frames) {
		if (isLibraryFrame(frame)) continue;
		const m = /\(?([^\s()]+:\d+:\d+)\)?$/.exec(frame);
		if (m) return m[1].replace(/^.*@/, "");
	}
	return undefined;
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) return `${error.name}: ${error.message}`;
	if (error && typeof error === "object" && "message" in error) return String((error as any).message);
	try {
		return typeof error === "string" ? error : JSON.stringify(error) ?? String(error);
	} catch {
		return String(error);
	}
}

/** `console.*` arguments as one line, `%s`/`%o` placeholders filled in. */
export function formatConsoleArgs(args: unknown[]): string {
	const parts: string[] = [];
	let rest = args;
	if (typeof args[0] === "string" && /%[sdifoOc]/.test(args[0])) {
		let i = 1;
		const first = args[0].replace(/%([sdifoOc])/g, (_, f) => {
			if (i >= args.length) return "";
			const v = args[i++];
			return f === "c" ? "" : stringify(v);
		});
		parts.push(first);
		rest = args.slice(i);
	} else if (args.length) {
		parts.push(stringify(args[0]));
		rest = args.slice(1);
	}
	for (const a of rest) parts.push(stringify(a));
	return parts.join(" ");
}

function stringify(value: unknown): string {
	if (typeof value === "string") return value;
	if (value instanceof Error) return errorMessage(value);
	if (typeof Element !== "undefined" && value instanceof Element) return `<${value.localName}>`;
	try {
		return clip(JSON.stringify(value) ?? String(value), 200);
	} catch {
		return String(value);
	}
}

/** Our own and the signals logger's console output. */
const IGNORED_CONSOLE = /^\[(preact-devtools-overlay|signals|vite)\]/;

export interface ErrorLog {
	/** Records an error (deduplicated by identity and by consecutive message). */
	add(kind: ErrorKind, error: unknown, extra?: Partial<ErrorEntry>): void;
	/** An event handler is about to run (Preact's `options.event`). */
	eventStarted(event: Event): void;
	/** Listens for uncaught errors, rejections and console output. Returns an uninstaller. */
	install(win: Window & typeof globalThis): () => void;
	/** Errors since `seq`, for `after_edit`-style waits. */
	readonly size: number;
}

export function createErrorLog(
	buffer: RingBuffer<ErrorEntry>,
	mapper: ReturnType<typeof createSourceMapper> | null = typeof fetch === "function" ? createSourceMapper() : null,
): ErrorLog {
	const seen = new WeakMap<object, number>();
	let last: { seq: number; key: string } | null = null;
	let currentEvent: { type: string; element: Element | null; time: number } | null = null;

	const add = (kind: ErrorKind, error: unknown, extra: Partial<ErrorEntry> = {}) => {
		try {
			const time = performance.now();
			// The same error object surfaces several times (Preact rethrows
			// uncaught render errors, apps log what they catch): keep the first,
			// most specific report.
			if (error && typeof error === "object") {
				if (seen.has(error)) return;
			}
			const message = clip(extra.message ?? errorMessage(error));
			const rawStack = error instanceof Error && typeof error.stack === "string" ? error.stack : "";
			const rawSource = extra.source ?? "";
			// Positions in Vite-served modules point into the transformed code:
			// rewrite the ones already mapped now, the rest once their maps load.
			const locate = (entry: ErrorEntry) => {
				const frames = cleanStack(mapper ? mapper.rewrite(rawStack) : rawStack);
				if (frames.length && !extra.stack) entry.stack = frames.slice(0, STACK_FRAMES).join("\n");
				const source = rawSource ? relativeUrl(mapper ? mapper.rewrite(rawSource) : rawSource) : firstAppFrame(frames);
				if (source) entry.source = source;
			};
			const entry: ErrorEntry = { kind, time, message, ...extra };
			entry.message = message;
			locate(entry);
			const key = `${kind}|${message}|${entry.name ?? ""}`;
			let seq: number | null = null;
			if (last && last.key === key) {
				seq = buffer.bump(
					last.seq,
					old => ({
						...entry,
						count: (old.count ?? 1) + 1,
						firstTime: old.firstTime ?? old.time,
					}),
					10,
				);
			}
			if (seq === null) seq = buffer.push(entry);
			last = { seq, key };
			if (error && typeof error === "object") seen.set(error, seq);
			if (mapper && (rawStack || rawSource)) {
				const stored = buffer.read({ since: seq, last: 1 })[0]?.value;
				void mapper.resolve(`${rawStack}\n${rawSource}`).then(changed => {
					if (changed && stored) locate(stored);
				});
			}
		} catch {
			// Never break the app because of the agent API.
		}
	};

	return {
		add,
		get size() {
			return buffer.size;
		},
		eventStarted(event) {
			const element = event.currentTarget instanceof Element ? event.currentTarget : null;
			currentEvent = { type: event.type, element, time: performance.now() };
			// The handler runs synchronously after this; an error it throws is
			// reported (window "error") before microtasks run.
			queueMicrotask(() => {
				currentEvent = null;
			});
		},
		install(win) {
			const onError = (e: ErrorEvent) => {
				const error = e.error ?? e.message;
				const extra: Partial<ErrorEntry> = {};
				if (e.filename) extra.source = `${e.filename}:${e.lineno}:${e.colno}`;
				let kind: ErrorKind = "uncaught";
				if (currentEvent) {
					kind = "event-handler";
					extra.event = currentEvent.type;
					extra.element = weak(currentEvent.element);
				}
				add(kind, error, extra);
			};
			const onRejection = (e: PromiseRejectionEvent) => add("unhandled-rejection", e.reason);
			win.addEventListener("error", onError);
			win.addEventListener("unhandledrejection", onRejection);

			const console = win.console;
			const originals = { error: console.error, warn: console.warn };
			const wrap = (level: "error" | "warn") =>
				function (this: unknown, ...args: unknown[]) {
					try {
						const known = args.find(
							(a): a is object => !!a && typeof a === "object" && seen.has(a),
						);
						const text = formatConsoleArgs(args);
						if (!known && !IGNORED_CONSOLE.test(text)) {
							const error = args.find(a => a instanceof Error);
							add(level === "error" ? "console.error" : "console.warn", error ?? null, {
								message: clip(text),
							});
						}
					} catch {
						// ignore
					}
					return originals[level].apply(this, args);
				};
			const error = wrap("error");
			const warn = wrap("warn");
			console.error = error;
			console.warn = warn;
			return () => {
				win.removeEventListener("error", onError);
				win.removeEventListener("unhandledrejection", onRejection);
				if (console.error === error) console.error = originals.error;
				if (console.warn === warn) console.warn = originals.warn;
			};
		},
	};
}

/**
 * Records Vite's HMR events: updates (markers in the render log), full
 * reloads and errors (failed transforms). Resolves `waitForUpdate()`
 * callers after each update or error.
 */
export function createHmrLog(hmr: RingBuffer<HmrEvent>, errors: ErrorLog) {
	const waiters = new Set<(result: { kind: "update" | "error"; files: string[] }) => void>();
	const settle = (result: { kind: "update" | "error"; files: string[] }) => {
		for (const w of [...waiters]) w(result);
		waiters.clear();
	};
	const files = (payload: any): string[] =>
		Array.isArray(payload?.updates)
			? [...new Set<string>(payload.updates.map((u: any) => String(u.path ?? u.acceptedPath ?? "")))].filter(Boolean)
			: [];

	return {
		connect(hot: HotLike) {
			hot.on("vite:beforeUpdate", payload => {
				hmr.push({ time: performance.now(), kind: "update", files: files(payload) });
			});
			hot.on("vite:afterUpdate", payload => {
				// Let the re-render commit (and its effects run) first.
				setTimeout(() => settle({ kind: "update", files: files(payload) }), 50);
			});
			hot.on("vite:beforeFullReload", payload => {
				hmr.push({
					time: performance.now(),
					kind: "full-reload",
					files: payload?.path ? [String(payload.path)] : [],
				});
			});
			hot.on("vite:error", payload => {
				const err = payload?.err ?? {};
				const loc = err.loc;
				errors.add("vite", null, {
					message: clip(`${err.plugin ? `[${err.plugin}] ` : ""}${err.message ?? "Vite error"}`),
					...(loc?.file || err.id
						? { source: relativeUrl(`${loc?.file ?? err.id}${loc?.line ? `:${loc.line}:${loc.column ?? 0}` : ""}`) }
						: {}),
					...(err.frame ? { frame: clip(String(err.frame), 1000) } : {}),
				});
				settle({ kind: "error", files: err.id ? [String(err.id)] : [] });
			});
		},
		/** Resolves after the next HMR update (or Vite error), or `null` after `timeout` ms. */
		waitForUpdate(timeout: number) {
			return new Promise<{ kind: "update" | "error"; files: string[] } | null>(resolve => {
				const timer = setTimeout(() => {
					waiters.delete(done);
					resolve(null);
				}, timeout);
				const done = (result: { kind: "update" | "error"; files: string[] }) => {
					clearTimeout(timer);
					resolve(result);
				};
				waiters.add(done);
			});
		},
	};
}
