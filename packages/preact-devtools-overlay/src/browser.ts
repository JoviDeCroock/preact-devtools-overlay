/**
 * `open_page` for the MCP server: opens the app in a headless Chromium so
 * agents without a browser still get a tab to talk to. Uses the project's own
 * Playwright (`playwright`, `playwright-core` or `@playwright/test`), so this
 * package keeps no runtime dependencies.
 *
 * Node only.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findServerInfo } from "./bridge/info.js";
import type { TabInfo } from "./bridge/protocol.js";

interface BrowserLike {
	newPage(): Promise<{ goto(url: string, options?: unknown): Promise<unknown>; url(): string }>;
	close(): Promise<void>;
}

const CANDIDATES = ["playwright", "playwright-core", "@playwright/test"];

async function loadChromium(root: string): Promise<{ launch(options: { headless: boolean }): Promise<BrowserLike> } | null> {
	const require = createRequire(path.join(root, "package.json"));
	for (const name of CANDIDATES) {
		let resolved: string;
		try {
			resolved = require.resolve(name);
		} catch {
			continue;
		}
		const mod: any = await import(pathToFileURL(resolved).href);
		const chromium = mod.chromium ?? mod.default?.chromium;
		if (chromium) return chromium;
	}
	return null;
}

export function createPageOpener(options: {
	root?: string;
	url?: string;
	bridge: { tabs(): Promise<TabInfo[]> };
}) {
	const root = path.resolve(options.root ?? process.cwd());
	let browser: BrowserLike | null = null;
	let headed: boolean | null = null;

	return {
		async open(opts: { url?: string; headed?: boolean } = {}): Promise<string> {
			const base = options.url ?? findServerInfo(root)?.info.url ?? null;
			let url = opts.url;
			if (!url || url.startsWith("/")) {
				if (!base) {
					throw new Error("No running Vite dev server found for this project. Start it first (or pass a full url).");
				}
				url = new URL(url ?? "/", base).href;
			}
			const chromium = await loadChromium(root);
			if (!chromium) {
				throw new Error(
					`open_page needs Playwright in the project (looked for ${CANDIDATES.join(", ")} from ${root}). Install it (npm i -D playwright && npx playwright install chromium), or open ${url} in a browser yourself.`,
				);
			}
			const wantHeaded = !!opts.headed;
			if (browser && headed !== wantHeaded) {
				await browser.close().catch(() => {});
				browser = null;
			}
			if (!browser) {
				try {
					browser = await chromium.launch({ headless: !wantHeaded });
				} catch (err) {
					throw new Error(
						`Could not launch Chromium: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}. Run npx playwright install chromium.`,
					);
				}
				headed = wantHeaded;
			}
			const before = new Set((await options.bridge.tabs().catch(() => [] as TabInfo[])).map(t => t.id));
			const page = await browser.newPage();
			await page.goto(url, { waitUntil: "load" });
			// Wait for the page to connect to the bridge.
			const end = Date.now() + 15_000;
			while (Date.now() < end) {
				const tabs = await options.bridge.tabs().catch(() => [] as TabInfo[]);
				const tab = tabs.find(t => !before.has(t.id));
				if (tab) {
					return `Opened ${url} in ${wantHeaded ? "a" : "a headless"} Chromium: tab ${tab.id}. It stays open until the MCP server exits. Next: get_problems, or interact to reproduce a bug.`;
				}
				await new Promise(r => setTimeout(r, 250));
			}
			return `Opened ${url}, but the page didn't connect to the dev server within 15s. Is it served by this Vite dev server with the preactDevtoolsOverlay() plugin and agentBridge on?`;
		},
		async close() {
			const b = browser;
			browser = null;
			await b?.close().catch(() => {});
		},
	};
}
