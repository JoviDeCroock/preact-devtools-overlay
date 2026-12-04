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
	| "network"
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
	/** The app caught the error and logged it ("console.warn"): it may show an error state. */
	handled?: string;
	firstTime?: number;
	/** @internal With `count`: cursor of each repeat (the newest 1000), for `since` queries. */
	seqs?: number[];
}

export interface ConsoleEntry {
	time: number;
	level: "log" | "info" | "debug" | "warn" | "error";
	message: string;
	/** Consecutive identical messages, collapsed. Absent means 1. */
	count?: number;
}

export interface NetworkEntry {
	time: number;
	method: string;
	url: string;
	status?: number;
	contentType?: string | null;
	ms?: number;
	error?: string;
	/** Raw stack of the `fetch()` call, mapped when read. */
	stack?: string;
}

export interface HmrEvent {
	time: number;
	kind: "update" | "full-reload";
	files: string[];
	/** Cursor once the update was applied and the app re-rendered. */
	appliedSeq?: number;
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
	let out = relativePaths(text);
	if (origin) out = out.split(`${origin}/`).join("");
	// Vite's cache-busting and import queries.
	return out.replace(/\?(?:t|v|import|direct)=?[\w.&=-]*(?=:\d)/g, "");
}

export function isLibraryFrame(frame: string): boolean {
	// Vite's prebundled deps live in `<cacheDir>/deps/` (`node_modules/.vite` by default).
	return /node_modules|(^|[\s(/])\.[\w-]+\/deps(_[\w-]+)?\/|@vite\/|preact-devtools-overlay|<anonymous>|native code/.test(frame);
}

/** Our own frames (the agent API dispatching events, the bridge) and Vite's HMR client (it relays bridge calls). */
const OWN_FRAME = /\/preact-devtools-overlay\/dist\/|\/@preact-devtools-overlay\/|\/@vite\/client/;

/** The Vite root, so file paths in messages can be made relative. */
function projectRoot(): string | null {
	const root = (globalThis as any).__PREACT_DEVTOOLS_OVERLAY_CONFIG__?.root;
	return typeof root === "string" && root.length > 1 ? root.replace(/\/$/, "") : null;
}

/** Absolute paths inside the project (and Vite's `/@fs/` URLs to them) → relative. */
export function relativePaths(text: string, root = projectRoot()): string {
	if (!root) return text;
	return text.split(`/@fs${root}/`).join("").split(`${root}/`).join("");
}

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
	/** Records an error (deduplicated by identity and by consecutive message). Returns its cursor. */
	add(kind: ErrorKind, error: unknown, extra?: Partial<ErrorEntry>): number | null;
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
	requests?: RingBuffer<NetworkEntry>,
	consoleLog?: RingBuffer<ConsoleEntry>,
): ErrorLog & { requestSource(entry: NetworkEntry): string | undefined } {
	let lastConsole: { seq: number; key: string } | null = null;
	const logConsole = (level: ConsoleEntry["level"], text: string) => {
		if (!consoleLog || /^\[(preact-devtools-overlay|vite)\]/.test(text)) return;
		const key = `${level}|${text}`;
		let seq: number | null = null;
		if (lastConsole?.key === key) {
			seq = consoleLog.bump(lastConsole.seq, old => ({ ...old, time: performance.now(), count: (old.count ?? 1) + 1 }), 5);
		}
		if (seq === null) seq = consoleLog.push({ time: performance.now(), level, message: clip(relativePaths(text)) });
		lastConsole = { seq, key };
	};
	const seen = new WeakMap<object, number>();
	let last: { seq: number; key: string } | null = null;
	let currentEvent: { type: string; element: Element | null; time: number } | null = null;

	const add = (kind: ErrorKind, error: unknown, extra: Partial<ErrorEntry> = {}): number | null => {
		try {
			const time = performance.now();
			// The same error object surfaces several times (Preact rethrows
			// uncaught render errors, apps log what they catch): keep the first,
			// most specific report.
			if (error && typeof error === "object") {
				if (seen.has(error)) return null;
			}
			const message = clip(relativePaths(extra.message ?? errorMessage(error)));
			const ownStack = (extra as { rawStack?: string }).rawStack;
			delete (extra as { rawStack?: string }).rawStack;
			const rawStack =
				ownStack ?? (error instanceof Error && typeof error.stack === "string" ? error.stack : "");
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
				const prevSeq = last.seq;
				let merged: ErrorEntry | null = null;
				seq = buffer.bump(
					prevSeq,
					old =>
						(merged = {
							...entry,
							count: (old.count ?? 1) + 1,
							firstTime: old.firstTime ?? old.time,
							seqs: old.seqs ?? [prevSeq],
						}),
					10,
				);
				if (seq !== null && merged) {
					const seqs = (merged as ErrorEntry).seqs!;
					seqs.push(seq);
					if (seqs.length > 1000) seqs.shift();
				}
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
			return seq;
		} catch {
			// Never break the app because of the agent API.
			return null;
		}
	};

	return {
		add,
		requestSource(entry) {
			if (!entry.stack) return undefined;
			const frames = cleanStack(mapper ? mapper.rewrite(entry.stack) : entry.stack);
			return firstAppFrame(frames);
		},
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

			// Failed requests and unparsable responses. Chromium doesn't fire
			// "unhandledrejection" for `fetch(url).then(r => r.json())`, a
			// common way to lose data silently, so watch them at the source.
			const callers = new WeakMap<object, { method: string; url: string; stack: string }>();
			const origFetch = win.fetch;
			const isOwn = (url: string) => /\/(@vite|@id|@fs|__vite|@preact-devtools-overlay)|[?&](import|t)=/.test(url);
			const fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
				const promise = origFetch.call(this ?? win, input, init);
				try {
					const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
					const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
					if (!isOwn(url)) {
						const stack = new Error().stack ?? "";
						const where = { method, url: relativeUrl(url), stack };
						const started = performance.now();
						if (mapper) void mapper.resolve(stack);
						promise.then(
							res => {
								callers.set(res, where);
								requests?.push({
									time: started,
									method,
									url: where.url,
									status: res.status,
									contentType: res.headers?.get("content-type")?.split(";")[0] ?? null,
									ms: Math.round(performance.now() - started),
									stack,
								});
								if (!res.ok) {
									add("network", null, {
										message: `${method} ${where.url} → ${res.status} ${res.statusText}`.trim(),
										stack: undefined,
										rawStack: stack,
									} as Partial<ErrorEntry>);
								}
							},
							err => {
								requests?.push({
									time: started,
									method,
									url: where.url,
									error: errorMessage(err),
									ms: Math.round(performance.now() - started),
									stack,
								});
								add("network", null, {
									message: `${method} ${where.url} failed: ${errorMessage(err)}`,
									rawStack: stack,
								} as Partial<ErrorEntry>);
							},
						);
					}
				} catch {
					// ignore
				}
				return promise;
			};
			const proto = win.Response?.prototype;
			const origJson = proto?.json;
			const json = function (this: Response) {
				const promise = origJson!.call(this);
				const res = this;
				promise.catch(err => {
					const where = callers.get(res);
					const type = res.headers?.get("content-type") ?? "unknown type";
					add("network", err, {
						message: `${where ? `${where.method} ${where.url}` : relativeUrl(res.url)}: response.json() failed (${res.status}, ${type}): ${errorMessage(err)}`,
						...(where ? { rawStack: where.stack } : {}),
					} as Partial<ErrorEntry>);
				});
				return promise;
			};
			if (typeof origFetch === "function") win.fetch = fetch as typeof win.fetch;
			if (proto && typeof origJson === "function") proto.json = json;

			const console = win.console;
			const originals = {
				error: console.error,
				warn: console.warn,
				log: console.log,
				info: console.info,
				debug: console.debug,
			};
			const wrap = (level: keyof typeof originals) =>
				function (this: unknown, ...args: unknown[]) {
					try {
						const text = formatConsoleArgs(args);
						logConsole(level, text);
						const known = args.find(
							(a): a is object => !!a && typeof a === "object" && seen.has(a),
						);
						if (known) {
							// The app caught an error we recorded (a failed request,
							// a rejection) and logged it: it's handled.
							const stored = buffer.read({ since: seen.get(known)!, last: 1 })[0]?.value;
							if (stored && (stored.kind === "network" || stored.kind === "unhandled-rejection")) {
								stored.handled = `console.${level}`;
							}
						}
						if ((level === "error" || level === "warn") && !known && !IGNORED_CONSOLE.test(text)) {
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
			const log = wrap("log");
			const info = wrap("info");
			const debug = wrap("debug");
			console.error = error;
			console.warn = warn;
			if (consoleLog) {
				console.log = log;
				console.info = info;
				console.debug = debug;
			}
			return () => {
				win.removeEventListener("error", onError);
				win.removeEventListener("unhandledrejection", onRejection);
				if (win.fetch === (fetch as unknown)) win.fetch = origFetch;
				if (proto && proto.json === json) proto.json = origJson!;
				if (console.error === error) console.error = originals.error;
				if (console.warn === warn) console.warn = originals.warn;
				if (console.log === log) console.log = originals.log;
				if (console.info === info) console.info = originals.info;
				if (console.debug === debug) console.debug = originals.debug;
			};
		},
	};
}

/**
 * Records Vite's HMR events: updates (markers in the render log), full
 * reloads and errors (failed transforms). Resolves `waitForUpdate()`
 * callers after each update or error.
 */
/** An HMR result handed to `afterEdit()`. `seq` is the cursor its report starts at. */
export interface HmrResult {
	kind: "update" | "error" | "reload";
	files: string[];
	seq: number;
	/** How many updates it covers (several saves before one `afterEdit()`). */
	count?: number;
	/** ms between the update and the call that picked it up, when it landed before the call. */
	agoMs?: number;
}

/** Updates that landed before `afterEdit()` was called still count when this recent. */
const RECENT_UPDATE_MS = 60_000;
const RELOAD_KEY = "preact-devtools-overlay:full-reload";

export function createHmrLog(
	hmr: RingBuffer<HmrEvent>,
	errors: ErrorLog,
	opts: { currentSeq?: () => number; storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null } = {},
) {
	type Done = HmrResult & { at: number };
	const waiters = new Set<() => void>();
	/** Finished updates, oldest first (the last 20). */
	const done: Done[] = [];
	/** The update between vite:beforeUpdate and vite:afterUpdate. */
	let pending: { event: HmrEvent; seq: number } | null = null;
	/** The newest update an `afterEdit()` already reported. */
	let reported = 0;
	const finish = (result: HmrResult) => {
		done.push({ ...result, at: performance.now() });
		if (done.length > 20) done.shift();
		for (const w of [...waiters]) w();
	};
	const files = (payload: any): string[] =>
		Array.isArray(payload?.updates)
			? [...new Set<string>(payload.updates.map((u: any) => String(u.path ?? u.acceptedPath ?? "")))].filter(Boolean)
			: [];

	// A full reload (an edit HMR couldn't apply) restarts the page: the page
	// that loads afterwards reports it, so `afterEdit()` there picks it up.
	try {
		const raw = opts.storage?.getItem(RELOAD_KEY);
		if (raw) {
			opts.storage!.removeItem(RELOAD_KEY);
			const saved = JSON.parse(raw);
			if (typeof saved?.at === "number" && Date.now() - saved.at < RECENT_UPDATE_MS) {
				const reloadFiles = Array.isArray(saved.files) ? saved.files.map(String) : [];
				const seq = hmr.push({ time: performance.now(), kind: "full-reload", files: reloadFiles });
				finish({ kind: "reload", files: reloadFiles, seq });
			}
		}
	} catch {
		// No sessionStorage (sandboxed iframe, privacy mode).
	}

	/** The updates since `after` that are recent enough, merged into one result. */
	const take = (after: number): HmrResult | null => {
		const now = performance.now();
		const fresh = done.filter(d => d.seq > after && now - d.at < RECENT_UPDATE_MS);
		if (!fresh.length) return null;
		const last = fresh[fresh.length - 1];
		reported = Math.max(reported, ...fresh.map(d => d.seq));
		return {
			kind: last.kind === "error" ? "error" : fresh.some(d => d.kind === "reload") ? "reload" : last.kind,
			files: [...new Set(fresh.flatMap(d => d.files))],
			seq: fresh[0].seq,
			...(fresh.length > 1 ? { count: fresh.length } : {}),
		};
	};

	return {
		connect(hot: HotLike) {
			hot.on("vite:beforeUpdate", payload => {
				const event: HmrEvent = { time: performance.now(), kind: "update", files: files(payload) };
				pending = { event, seq: hmr.push(event) };
			});
			hot.on("vite:afterUpdate", payload => {
				const current = pending;
				pending = null;
				const event = current?.event ?? { time: performance.now(), kind: "update" as const, files: files(payload) };
				const seq = current?.seq ?? hmr.push(event);
				// Let the re-render commit (and its effects run) first.
				setTimeout(() => {
					event.appliedSeq = opts.currentSeq?.() ?? hmr.lastSeq;
					finish({ kind: "update", files: files(payload), seq });
				}, 50);
			});
			hot.on("vite:beforeFullReload", payload => {
				const reloadFiles = payload?.path && payload.path !== "*" ? [relativePaths(String(payload.path))] : [];
				hmr.push({ time: performance.now(), kind: "full-reload", files: reloadFiles });
				try {
					opts.storage?.setItem(RELOAD_KEY, JSON.stringify({ at: Date.now(), files: reloadFiles }));
				} catch {
					// Storage full or unavailable.
				}
			});
			hot.on("vite:error", payload => {
				pending = null;
				const err = payload?.err ?? {};
				const loc = err.loc;
				const seq = errors.add("vite", null, {
					message: clip(`${err.plugin ? `[${err.plugin}] ` : ""}${err.message ?? "Vite error"}`),
					...(loc?.file || err.id
						? { source: relativeUrl(`${loc?.file ?? err.id}${loc?.line ? `:${loc.line}:${loc.column ?? 0}` : ""}`) }
						: {}),
					...(err.frame ? { frame: clip(String(err.frame), 1000) } : {}),
				});
				finish({ kind: "error", files: err.id ? [relativePaths(String(err.id))] : [], seq: seq ?? hmr.lastSeq });
			});
		},
		/** The latest HMR event (0 if none), to tell stale problems from current ones. */
		lastUpdate: () => hmr.read({ last: 1 })[0] ?? null,
		/**
		 * Resolves with the updates that landed since the last `afterEdit()`
		 * (or since cursor `after`) in the last minute, so an edit saved just
		 * before the call still counts. Without one, waits for the next update
		 * (or Vite error); `null` after `timeout` ms.
		 */
		waitForUpdate(timeout: number, after?: number) {
			const from = after ?? reported;
			const ready = () => (pending ? null : take(from));
			const now = ready();
			if (now) {
				const at = done.find(d => d.seq === now.seq)?.at;
				return Promise.resolve<HmrResult | null>({ ...now, ...(at !== undefined ? { agoMs: Math.round(performance.now() - at) } : {}) });
			}
			return new Promise<HmrResult | null>(resolve => {
				const timer = setTimeout(() => {
					waiters.delete(check);
					resolve(null);
				}, timeout);
				const check = () => {
					const result = ready();
					if (!result) return;
					clearTimeout(timer);
					waiters.delete(check);
					resolve(result);
				};
				waiters.add(check);
			});
		},
	};
}
