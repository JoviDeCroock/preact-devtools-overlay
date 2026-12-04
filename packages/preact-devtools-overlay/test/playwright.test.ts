import { afterEach, describe, expect, it, vi } from "vitest";
import {
	PreactApiError,
	checkProblems,
	createPreactFixture,
	type PreactPage,
	type PreactProblem,
} from "../src/playwright";

// A page whose `evaluate` runs the function here, against a fake `window`.
function fakePage(api: Record<string, unknown> | null, version = "1.2.3") {
	const win: any = api ? { __PREACT_DEVTOOLS_OVERLAY__: { version, api } } : {};
	const page: PreactPage = {
		async evaluate(fn: any, arg: any) {
			const prev = (globalThis as any).window;
			(globalThis as any).window = win;
			try {
				return fn(arg);
			} finally {
				(globalThis as any).window = prev;
			}
		},
		async waitForFunction(fn: any) {
			if (!(await page.evaluate(fn, undefined))) throw new Error("Timeout 10ms exceeded.");
		},
		url: () => "http://localhost:5173/",
	};
	return { page, win };
}

const problem = (p: Partial<PreactProblem>): PreactProblem => ({
	kind: "remount",
	severity: "warning",
	title: "Inner remounted",
	count: 1,
	seq: 1,
	...p,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("createPreactFixture", () => {
	it("calls the page's agent API", async () => {
		const getRenders = vi.fn(() => [{ seq: 3, commit: 1, id: 2, name: "Counter", reason: "hooks" }]);
		const { page } = fakePage({ mark: () => 7, getRenders, getProblems: () => [], getErrors: () => [] });
		const preact = createPreactFixture(page);
		expect(await preact.mark()).toBe(7);
		expect(await preact.renders({ since: 7, target: "Counter" })).toHaveLength(1);
		expect(getRenders).toHaveBeenCalledWith({ since: 7, target: "Counter" });
		expect(await preact.problems()).toEqual([]);
		expect(await preact.errors()).toEqual([]);
	});

	it("explains a page without the API", async () => {
		const preact = createPreactFixture(fakePage(null).page);
		await expect(preact.mark()).rejects.toThrow(/__PREACT_DEVTOOLS_OVERLAY__\.api is not available/);
		await expect(preact.waitForApi()).rejects.toBeInstanceOf(PreactApiError);
	});

	it("explains an API that predates a method", async () => {
		const preact = createPreactFixture(fakePage({ mark: () => 1 }, "0.3.0").page);
		await expect(preact.problems()).rejects.toThrow(
			"api.getProblems() is not available: the page runs preact-devtools-overlay 0.3.0",
		);
		await expect(preact.expectNoProblems()).rejects.toThrow(/getProblems/);
	});

	it("expectNoProblems fails with the text output", async () => {
		const problems = [problem({ severity: "error", kind: "error", title: "TypeError in Chart" })];
		const getProblems = vi.fn((opts: { format?: string }) =>
			opts.format === "text" ? "[error] Chart #4: TypeError in Chart" : problems,
		);
		const preact = createPreactFixture(fakePage({ getProblems }).page);
		const err = await preact.expectNoProblems({ since: 4 }).catch(e => e);
		expect(err).toBeInstanceOf(PreactApiError);
		expect(err.message).toBe(
			"Preact devtools found 1 problem (severity warning or above, since 4):\n\n[error] Chart #4: TypeError in Chart",
		);
		expect(getProblems).toHaveBeenCalledWith({ since: 4, format: "text" });
	});

	it("expectNoProblems honours ignore and severity", async () => {
		const problems = [
			problem({ kind: "remount", severity: "warning" }),
			problem({ kind: "slow-render", severity: "info", title: "Chart took 40ms" }),
			problem({ kind: "index-keys", severity: "warning", title: "TodoItem keyed by index", target: { id: 9, name: "TodoItem" }, count: 3 }),
		];
		const getProblems = (opts: { format?: string }) => (opts.format === "text" ? "page text" : problems);
		const preact = createPreactFixture(fakePage({ getProblems }).page);
		await preact.expectNoProblems({ severity: "error" });
		await preact.expectNoProblems({ ignore: ["remount", "index-keys"] });
		// Ignored problems are left out, so the message lists only the rest.
		await expect(preact.expectNoProblems({ ignore: ["remount"] })).rejects.toThrow(
			"Preact devtools found 1 problem (severity warning or above, ignoring remount):\n\n[warning] index-keys TodoItem #9: TodoItem keyed by index (×3)",
		);
		await expect(preact.expectNoProblems({ severity: "info" })).rejects.toThrow(/found 3 problems[^]*page text/);
	});

	it("expectRenderCount counts collapsed renders", async () => {
		const rows = [
			{ seq: 1, commit: 1, id: 2, name: "Counter", reason: "hooks" },
			{ seq: 2, commit: 2, id: 2, name: "Counter", reason: "hooks", repeat: 4 },
		];
		const getRenders = (opts: { format?: string }) =>
			opts.format === "text" ? "[1] commit 1: Counter #2 hooks\n[2] commit 2: Counter #2 hooks ×4" : rows;
		const preact = createPreactFixture(fakePage({ getRenders }).page);
		expect(await preact.expectRenderCount("Counter", { max: 5 })).toBe(5);
		await expect(preact.expectRenderCount("Counter", { since: 1, max: 2 })).rejects.toThrow(
			"Counter rendered 5 times since 1, over the budget of 2:\n\n[1] commit 1: Counter #2 hooks\n[2] commit 2: Counter #2 hooks ×4",
		);
	});
});

describe("checkProblems (preactProblems option)", () => {
	const info = (status = "passed") => ({ status, attach: vi.fn(async () => {}) });
	const withProblems = (problems: PreactProblem[]) =>
		fakePage({ getProblems: (o: { format?: string }) => (o.format === "text" ? "the problems" : problems) }).page;

	it("does nothing when off, or when the page has no API", async () => {
		const i = info();
		await checkProblems(withProblems([problem({ severity: "error" })]), "off", i);
		await checkProblems(fakePage(null).page, "error", i);
		expect(i.attach).not.toHaveBeenCalled();
	});

	it("fails a passing test on errors, and attaches the problems", async () => {
		const i = info();
		await expect(checkProblems(withProblems([problem({ severity: "error" })]), "error", i)).rejects.toThrow(
			/found 1 problem \(severity error or above\)/,
		);
		expect(i.attach).toHaveBeenCalledWith("preact-problems", { body: "the problems", contentType: "text/plain" });
	});

	it("only counts errors", async () => {
		const i = info();
		await checkProblems(withProblems([problem({ severity: "warning" })]), "error", i);
		expect(i.attach).toHaveBeenCalled();
	});

	it("leaves a failed test's own error alone", async () => {
		const i = info("failed");
		await checkProblems(withProblems([problem({ severity: "error" })]), "error", i);
		expect(i.attach).toHaveBeenCalled();
		// Even on a page that predates getProblems().
		await checkProblems(fakePage({ mark: () => 1 }).page, "error", info("failed"));
	});

	it("skips skipped tests", async () => {
		const i = { ...info("passed"), expectedStatus: "skipped" };
		await checkProblems(withProblems([problem({ severity: "error" })]), "error", i);
		await checkProblems(fakePage({ mark: () => 1 }).page, "error", info("skipped"));
		expect(i.attach).not.toHaveBeenCalled();
	});

	it("warn mode only reports", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await checkProblems(withProblems([problem({ severity: "error" })]), "warn", info());
		expect(warn).toHaveBeenCalledWith("Preact devtools found 1 problem:\nthe problems");
	});

	it("explains a page that predates getProblems", async () => {
		await expect(checkProblems(fakePage({ mark: () => 1 }).page, "error", info())).rejects.toThrow(
			/api\.getProblems\(\) is not available/,
		);
	});
});
