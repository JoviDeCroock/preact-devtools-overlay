/**
 * `preact-devtools-overlay/playwright`: a Playwright fixture around the agent
 * API (`window.__PREACT_DEVTOOLS_OVERLAY__.api`) of the page under test.
 *
 *   import { test, expect } from "preact-devtools-overlay/playwright";
 *
 *   test("saving renders the list once", async ({ page, preact }) => {
 *     await page.goto("/");
 *     const since = await preact.mark();
 *     await page.getByRole("button", { name: "Save" }).click();
 *     await preact.expectRenderCount("TodoList", { since, max: 1 });
 *     await preact.expectNoProblems({ since });
 *   });
 *
 * Failures carry the API's text output (the problems, or the renders that
 * blew the budget), so whoever reads the test report sees the diagnosis.
 *
 * `@playwright/test` is an optional peer dependency: only this entry point
 * imports it.
 */
import { test as base, expect } from "@playwright/test";

export { expect };

export type ProblemKind =
	| "error"
	| "render-loop"
	| "frequent-renders"
	| "unstable-deps"
	| "index-keys"
	| "duplicate-keys"
	| "hydration"
	| "runtime-conflict"
	| "remount"
	| "leak"
	| "slow-render";

export type ProblemSeverity = "error" | "warning" | "info";

/** One row of `api.getProblems()`. */
export interface PreactProblem {
	kind: ProblemKind;
	severity: ProblemSeverity;
	title: string;
	detail?: string;
	target?: { id: number | null; name: string };
	/** How often it happened. */
	count: number;
	seq: number;
}

/** One row of `api.getErrors()`. */
export interface PreactError {
	seq: number;
	kind: string;
	message: string;
	component?: string;
	[key: string]: unknown;
}

/** One row of `api.getRenders()`. */
export interface PreactRender {
	seq: number;
	commit: number;
	id: number | null;
	name: string;
	reason: string;
	/** Identical renders collapsed into this row, when more than one. */
	repeat?: number;
	mutations?: { text: number; attributes: number; children: number };
	[key: string]: unknown;
}

/**
 * A component in the page: a devtools id, a component name (`"TodoItem"`,
 * starting with an uppercase letter) or a CSS selector.
 */
export type PreactTarget = number | string;

export interface ExpectNoProblemsOptions {
	/** Only problems recorded at or after this cursor (from `mark()`). */
	since?: number;
	/** Problem kinds that don't count. */
	ignore?: ProblemKind[];
	/** The least severe problem that counts. Default: `"warning"`. */
	severity?: ProblemSeverity;
}

export interface PreactFixture {
	/** Waits until the page exposes the agent API. Default timeout: 5s. */
	waitForApi(options?: { timeout?: number }): Promise<void>;
	/** A cursor for `since`: only what happens after this call. */
	mark(): Promise<number>;
	renders(options?: { since?: number; target?: PreactTarget }): Promise<PreactRender[]>;
	problems(options?: { since?: number }): Promise<PreactProblem[]>;
	errors(options?: { since?: number; last?: number }): Promise<PreactError[]>;
	/**
	 * Fails when the page reports problems (errors, render loops, unstable
	 * keys, remounts, leaks, …) at `severity` or above. The message is the
	 * text output of `getProblems()`.
	 */
	expectNoProblems(options?: ExpectNoProblemsOptions): Promise<void>;
	/**
	 * A render budget: fails when `target` rendered more than `max` times
	 * since `since` (identical renders collapsed by the API still count).
	 * Returns the number of renders.
	 */
	expectRenderCount(target: PreactTarget, options: { since?: number; max: number }): Promise<number>;
}

export interface PreactFixtures {
	preact: PreactFixture;
}

export interface PreactOptions {
	/**
	 * Checks the page's problems after each passing test.
	 * `"error"` fails the test on problems of severity `error`; `"warn"`
	 * only reports them (stderr and a `preact-problems` attachment).
	 * Default: `"off"`.
	 */
	preactProblems: "error" | "warn" | "off";
}

/** The parts of a Playwright `Page` the fixture uses. */
export interface PreactPage {
	evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
	waitForFunction(fn: () => unknown, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
	url(): string;
}

const SEVERITY_RANK: Record<ProblemSeverity, number> = { info: 0, warning: 1, error: 2 };
const API_TIMEOUT = 5_000;
const NO_API =
	"window.__PREACT_DEVTOOLS_OVERLAY__.api is not available on this page. Is the page served by the Vite dev server with preactDevtoolsOverlay() (and agentApi not turned off), and did it finish loading? Call preact.waitForApi() after page.goto().";

type CallResult = { ok: true; value: unknown } | { ok: false; missing: string; version?: string };

/** Calls `api[method](...args)` in the page; runs in the browser. */
function callInPage([method, args]: [string, unknown[]]): CallResult {
	const state = (window as any).__PREACT_DEVTOOLS_OVERLAY__;
	const api = state?.api;
	if (!api) return { ok: false, missing: "api" };
	if (typeof api[method] !== "function") return { ok: false, missing: method, version: state.version };
	return { ok: true, value: api[method](...args) };
}

/** `true` once the page exposes the agent API; runs in the browser. */
function hasApi(): boolean {
	return !!(window as any).__PREACT_DEVTOOLS_OVERLAY__?.api;
}

export class PreactApiError extends Error {
	override name = "PreactApiError";
}

/** Formats problems as one line each, for when the page has no text output to offer. */
function problemsToText(problems: PreactProblem[]): string {
	return problems
		.map(p => {
			const target = p.target ? ` ${p.target.name}${p.target.id === null ? "" : ` #${p.target.id}`}` : "";
			const count = p.count > 1 ? ` (×${p.count})` : "";
			return `[${p.severity}] ${p.kind}${target}: ${p.title}${count}${p.detail ? `\n  ${p.detail}` : ""}`;
		})
		.join("\n");
}

/** Number of renders a row stands for. */
const renderCount = (rows: PreactRender[]) =>
	rows.reduce((n, r) => n + (typeof r.repeat === "number" && r.repeat > 0 ? r.repeat : 1), 0);

/** The fixture for one page. Exported for custom fixtures (`test.extend`, `mergeTests`). */
export function createPreactFixture(page: PreactPage): PreactFixture {
	async function call<T>(method: string, ...args: unknown[]): Promise<T> {
		let result = await page.evaluate(callInPage, [method, args] as [string, unknown[]]);
		if (!result.ok && result.missing === "api") {
			// Right after `page.goto()` the client may still be loading.
			await waitForApi().catch(() => {});
			result = await page.evaluate(callInPage, [method, args] as [string, unknown[]]);
		}
		if (result.ok) return result.value as T;
		if (result.missing === "api") throw new PreactApiError(NO_API);
		throw new PreactApiError(
			`api.${result.missing}() is not available: the page runs preact-devtools-overlay ${result.version ?? "(unknown version)"}, which predates it. Update preact-devtools-overlay (and restart the dev server).`,
		);
	}

	async function waitForApi(options: { timeout?: number } = {}): Promise<void> {
		try {
			await page.waitForFunction(hasApi, undefined, { timeout: options.timeout ?? API_TIMEOUT });
		} catch (e) {
			throw new PreactApiError(`${NO_API} (waited on ${page.url()})`, { cause: e });
		}
	}

	return {
		waitForApi,
		mark: () => call<number>("mark"),
		renders: (options = {}) => call<PreactRender[]>("getRenders", options),
		problems: (options = {}) => call<PreactProblem[]>("getProblems", options),
		errors: (options = {}) => call<PreactError[]>("getErrors", options),

		async expectNoProblems(options = {}) {
			const { since, ignore = [], severity = "warning" } = options;
			const min = SEVERITY_RANK[severity];
			const problems = await call<PreactProblem[]>("getProblems", { since });
			const failing = problems.filter(p => !ignore.includes(p.kind) && (SEVERITY_RANK[p.severity] ?? 0) >= min);
			if (!failing.length) return;
			const text = await call<unknown>("getProblems", { since, format: "text" });
			const filters = [
				`severity ${severity} or above`,
				...(ignore.length ? [`ignoring ${ignore.join(", ")}`] : []),
				...(since !== undefined ? [`since ${since}`] : []),
			].join(", ");
			// Only the page's own text when it doesn't list problems we ignored.
			const body = failing.length === problems.length && typeof text === "string" ? text : problemsToText(failing);
			throw new PreactApiError(
				`Preact devtools found ${failing.length} problem${failing.length === 1 ? "" : "s"} (${filters}):\n\n${body}`,
			);
		},

		async expectRenderCount(target, options) {
			const { since, max } = options;
			const rows = await call<PreactRender[]>("getRenders", { since, target });
			const count = renderCount(rows);
			if (count > max) {
				const text = await call<unknown>("getRenders", { since, target, format: "text" });
				const what = typeof target === "number" ? `#${target}` : target;
				throw new PreactApiError(
					`${what} rendered ${count} time${count === 1 ? "" : "s"}${since !== undefined ? ` since ${since}` : ""}, over the budget of ${max}:\n\n${typeof text === "string" ? text : JSON.stringify(rows, null, 2)}`,
				);
			}
			return count;
		},
	};
}

interface CheckInfo {
	status?: string;
	expectedStatus?: string;
	attach(name: string, options: { body: string; contentType: string }): Promise<void>;
}

/**
 * The `preactProblems` check after a test. Exported for tests.
 * @internal
 */
export async function checkProblems(page: PreactPage, mode: PreactOptions["preactProblems"], info: CheckInfo): Promise<void> {
	if (mode === "off" || info.status === "skipped" || info.expectedStatus === "skipped") return;
	// The test never opened the app (or navigated away from it).
	if (!(await page.evaluate(hasApi, undefined).catch(() => false))) return;
	// A test that already failed keeps its own error; the problems are only attached.
	const passed = info.status === undefined || info.status === "passed";
	const preact = createPreactFixture(page);
	const problems = await preact.problems().catch(e => {
		if (passed) throw e;
		return [];
	});
	if (!problems.length) return;
	const text = await page.evaluate(callInPage, ["getProblems", [{ format: "text" }]] as [string, unknown[]]);
	const body = text.ok && typeof text.value === "string" ? text.value : problemsToText(problems);
	await info.attach("preact-problems", { body, contentType: "text/plain" });
	if (!passed) return;
	if (mode === "error") {
		await preact.expectNoProblems({ severity: "error" });
	} else {
		console.warn(`Preact devtools found ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n${body}`);
	}
}

export const test = base.extend<PreactFixtures & PreactOptions & { _preactProblemsCheck: void }>({
	preactProblems: ["off", { option: true }],
	preact: async ({ page }, use) => {
		await use(createPreactFixture(page));
	},
	_preactProblemsCheck: [
		async ({ page, preactProblems }, use, testInfo) => {
			await use();
			await checkProblems(page, preactProblems, testInfo);
		},
		{ auto: true },
	],
});
