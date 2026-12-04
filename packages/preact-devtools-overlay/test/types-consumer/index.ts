// Self-reference through package.json "exports".
import {
	mountOverlay,
	defineOverlayElement,
	PreactDevtoolsOverlay,
	type OverlayTab,
} from "preact-devtools-overlay";
import "preact-devtools-overlay/auto";
import { configureSignalsDebug, type AgentApi } from "preact-devtools-overlay/client";
import { preactDevtoolsOverlay } from "preact-devtools-overlay/vite";
import { createMcpServer, runMcpServer } from "preact-devtools-overlay/mcp";
import { test as pwTest, expect as pwExpect, type PreactProblem } from "preact-devtools-overlay/playwright";

const el: PreactDevtoolsOverlay = mountOverlay({ open: true, tab: "signals" });
const tab: OverlayTab = el.tab;
el.tab = "insights";
el.toggle();
defineOverlayElement("my-devtools");
configureSignalsDebug(() => {}, { consoleLogging: false });
preactDevtoolsOverlay({ apply: "serve", overlay: { position: "top-left" } });
preactDevtoolsOverlay({ agentBridge: { allowRemote: false, allowUpdate: true, timeout: 5000 } });
// @ts-expect-error - unknown bridge option
preactDevtoolsOverlay({ agentBridge: { allowEverything: true } });
const mcp = createMcpServer({
	bridge: {
		call: async () => ({ result: null, tab: { id: "1", url: "/", title: "" } }),
		tabs: async () => [],
	},
});
const pending: Promise<unknown> = mcp.handle({ jsonrpc: "2.0", id: 1, method: "ping" });
const run: (argv?: string[]) => Promise<void> = runMcpServer;

// The agent API is typed on `window`.
const api: AgentApi | undefined = window.__PREACT_DEVTOOLS_OVERLAY__?.api;
const reason: "mount" | "signal" | "hooks" | "state" | "props" | "parent" | "force" | undefined = (
	api?.whyDidRender("App") as Array<{ reason: any }> | undefined
)?.[0]?.reason;
api?.getTree({ format: "text" });
// @ts-expect-error - unknown option value
api?.getTree({ format: "yaml" });

// The Playwright fixture.
pwTest.use({ preactProblems: "error" });
// @ts-expect-error - unknown mode
pwTest.use({ preactProblems: "fail" });
pwTest("fixture", async ({ page, preact }) => {
	await page.goto("/");
	const since: number = await preact.mark();
	const problems: PreactProblem[] = await preact.problems({ since });
	pwExpect(problems.map(p => p.severity satisfies "error" | "warning" | "info")).toEqual([]);
	await preact.expectNoProblems({ since, ignore: ["remount"], severity: "error" });
	// @ts-expect-error - unknown problem kind
	await preact.expectNoProblems({ ignore: ["typo"] });
	const count: number = await preact.expectRenderCount("TodoList", { since, max: 2 });
	return void count;
});

// @ts-expect-error - types must not silently degrade to `any`.
el.definitelyNotAMethod();
// @ts-expect-error - invalid tab
mountOverlay({ tab: "nope" });

export { tab, reason, pending, run };
