import { defineConfig, devices } from "@playwright/test";

// E2E_PORT: run next to another checkout's tests.
const PORT = Number(process.env.E2E_PORT) || 5297;
// The playground inside Vite DevTools (PDO_VITE_DEVTOOLS=1).
const DEVTOOLS_PORT = PORT + 1;
const DEVTOOLS_SPEC = "vite-devtools.spec.ts";

export default defineConfig({
	testDir: "e2e",
	fullyParallel: true,
	retries: process.env.CI ? 2 : 0,
	use: { baseURL: `http://localhost:${PORT}` },
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: DEVTOOLS_SPEC },
		{ name: "firefox", use: { ...devices["Desktop Firefox"] }, testIgnore: DEVTOOLS_SPEC },
		{
			name: "vite-devtools",
			use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${DEVTOOLS_PORT}` },
			testMatch: DEVTOOLS_SPEC,
		},
	],
	webServer: [
		{
			command: `vite --port ${PORT} --strictPort`,
			port: PORT,
			reuseExistingServer: !process.env.CI,
		},
		{
			// Vite 8.4+ refuses a second dev server for the same project
			// without --bypass-lock.
			command: `vite --port ${DEVTOOLS_PORT} --strictPort --bypass-lock`,
			port: DEVTOOLS_PORT,
			env: { PDO_VITE_DEVTOOLS: "1" },
			reuseExistingServer: !process.env.CI,
		},
	],
});
