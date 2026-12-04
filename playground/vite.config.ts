import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { preactDevtoolsOverlay } from "preact-devtools-overlay/vite";

export default defineConfig({
	// PDO_VITE_DEVTOOLS=1 runs the playground inside Vite DevTools, where the
	// panel is a dock entry (e2e/vite-devtools.spec.ts). Client auth is off
	// so the tests don't need the one-time code; it only listens on localhost.
	devtools: process.env.PDO_VITE_DEVTOOLS === "1" ? { clientAuth: false } : undefined,
	plugins: [
		// preset-vite would otherwise inject `preact/debug` itself.
		preact({ devToolsEnabled: false }),
		// PDO_AGENT_API=0 turns the agent API off (see bench/agent-api.mjs).
		preactDevtoolsOverlay({ agentApi: process.env.PDO_AGENT_API !== "0" }),
	],
});
