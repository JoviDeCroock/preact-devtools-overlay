import { expect, test, type Page } from "@playwright/test";

// The playground served with `devtools` (Vite DevTools) on: the panel is a
// "Preact" entry in Vite DevTools' dock instead of a floating launcher.
// Locators pierce the dock's and the panel's open shadow roots.

/**
 * Clicks the dock's "Preact" button. The dock is collapsed (`inert`) until
 * the pointer is over it, and its buttons are out of the accessibility tree
 * until then, so this finds the button by its label and moves the mouse there.
 */
async function openDockEntry(page: Page) {
	const button = page.locator('button[aria-label="Preact"]');
	const box = await button.boundingBox();
	if (!box) throw new Error("Vite DevTools dock has no Preact entry");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await button.click();
}

test.beforeEach(async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", err => errors.push(err.message));
	(page as any).__errors = errors;
	await page.goto("/");
	await expect(page.getByTestId("counter")).toBeVisible();
});

test.afterEach(async ({ page }) => {
	expect((page as any).__errors).toEqual([]);
});

test("shows the panel as a Vite DevTools dock entry", async ({ page }) => {
	await expect(page.locator('button[aria-label="Preact"]')).toBeAttached();
	// No floating launcher next to Vite DevTools' own.
	await expect(page.getByRole("button", { name: "Toggle Preact Devtools" })).toHaveCount(0);

	await openDockEntry(page);
	const panel = page.locator("preact-devtools-overlay[embedded]");
	await expect(panel).toBeVisible();
	const tree = panel.locator('[data-testid="tree-item"]');
	await expect(tree.filter({ hasText: /^App$/ })).toHaveCount(1);
	await tree.filter({ hasText: /^Counter$/ }).click();
	await expect(panel.getByText("useState")).toBeVisible();

	await panel.getByRole("tab", { name: "Insights" }).click();
	await expect(panel.getByText("Selected component")).toBeVisible();
	await panel.getByRole("tab", { name: "Signals" }).click();
	await expect(panel.getByText("Connected")).toBeVisible();
});

test("?devtools=off keeps the panel out of the dock", async ({ page }) => {
	await page.goto("/?devtools=off");
	await expect(page.getByTestId("counter")).toBeVisible();
	await expect(page.locator('button[aria-label="Preact"]')).toBeAttached();
	await openDockEntry(page);
	// Give the dock time to run the entry's script, which bails out.
	await page.waitForTimeout(500);
	await expect(page.locator("preact-devtools-overlay")).toHaveCount(0);
});
