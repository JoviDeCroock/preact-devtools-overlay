import { expect, test } from "preact-devtools-overlay/playwright";
import type { Page } from "@playwright/test";

// The `preact-devtools-overlay/playwright` fixture, against the playground.

const hasMethod = (page: Page, method: string) =>
	page.evaluate(m => typeof (window as any).__PREACT_DEVTOOLS_OVERLAY__?.api?.[m] === "function", method);

test.beforeEach(async ({ page, preact }) => {
	await page.goto("/");
	await preact.waitForApi();
	await expect(page.getByTestId("counter")).toBeVisible();
});

test("render budget", async ({ page, preact }) => {
	const since = await preact.mark();
	await page.getByTestId("counter").click();
	await expect(page.getByTestId("counter")).toHaveText("Hook count: 1");

	expect(await preact.expectRenderCount("Counter", { since, max: 1 })).toBe(1);
	// Selectors work as targets too.
	expect(await preact.expectRenderCount("[data-testid=counter]", { since, max: 1 })).toBe(1);
	expect(await preact.renders({ since, target: "Counter" })).toMatchObject([{ name: "Counter", reason: "hooks" }]);
	// Nothing else re-rendered.
	expect(await preact.expectRenderCount("Stopwatch", { since, max: 0 })).toBe(0);
});

test("a blown render budget shows the renders", async ({ page, preact }) => {
	const since = await preact.mark();
	for (let i = 1; i <= 3; i++) {
		await page.getByTestId("counter").click();
		await expect(page.getByTestId("counter")).toHaveText(`Hook count: ${i}`);
	}
	const error = (await preact.expectRenderCount("Counter", { since, max: 2 }).catch(e => e)) as Error;
	expect(error).toBeInstanceOf(Error);
	expect(error.message).toMatch(new RegExp(`^Counter rendered 3 times since ${since}, over the budget of 2:\\n\\n`));
	expect(error.message).toMatch(/Counter #\d+ hooks \(count: 0 → 1\)/);
	expect(error.message).toMatch(/Counter #\d+ hooks \(count: 2 → 3\)/);
});

test("problems", async ({ page, preact }) => {
	if (!(await hasMethod(page, "getProblems"))) {
		// An agent API without getProblems(): the fixture says so.
		await expect(preact.problems()).rejects.toThrow(/api\.getProblems\(\) is not available/);
		await expect(preact.expectNoProblems()).rejects.toThrow(/api\.getProblems\(\) is not available/);
		return;
	}
	const since = await preact.mark();
	await preact.expectNoProblems({ since });

	// RemountDemo creates its child's component type during render.
	await page.getByTestId("remount").click();
	await expect.poll(async () => (await preact.problems({ since })).map(p => p.kind)).toContain("remount");
	const error = (await preact.expectNoProblems({ since, severity: "info" }).catch(e => e)) as Error;
	expect(error.message).toMatch(/^Preact devtools found \d+ problems? \(severity info or above, since \d+\):\n\n/);
	expect(error.message).toContain("Inner");
	await preact.expectNoProblems({ since, ignore: ["remount", "slow-render"] });
});

test("errors", async ({ page, preact }) => {
	if (!(await hasMethod(page, "getErrors"))) {
		await expect(preact.errors()).rejects.toThrow(/api\.getErrors\(\) is not available/);
		return;
	}
	expect(await preact.errors()).toEqual([]);
});

test("explains a page without the agent API", async ({ page, preact }) => {
	await page.goto("about:blank");
	await expect(preact.waitForApi({ timeout: 200 })).rejects.toThrow(/__PREACT_DEVTOOLS_OVERLAY__\.api is not available/);
});

test.describe("preactProblems: error", () => {
	test.use({ preactProblems: "error" });

	test("passes when the page has no problems", async ({ page, preact }) => {
		test.skip(!(await hasMethod(page, "getProblems")), "this agent API has no getProblems()");
		await page.getByTestId("counter").click();
		await expect(page.getByTestId("counter")).toHaveText("Hook count: 1");
		expect((await preact.problems()).filter(p => p.severity === "error")).toEqual([]);
	});
});
