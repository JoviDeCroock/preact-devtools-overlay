import { describe, expect, it, vi } from "vitest";
import { STATE_DIR_ENV, serverInfoPath } from "../src/bridge/info";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { preactDevtoolsOverlay, type PreactDevtoolsOverlayOptions } from "../src/vite";

const ENTRY_URL = "/@preact-devtools-overlay/entry.js";

const CONFIG_URL = "/@preact-devtools-overlay/config.js";

async function entryFor(
	options: PreactDevtoolsOverlayOptions = {},
	root = process.cwd(),
	command: "serve" | "build" = "serve",
) {
	const plugin = preactDevtoolsOverlay(options)[0] as any;
	const config = plugin.config({ root }, { command, mode: "development" });
	const ctx = {
		resolve: async (id: string) =>
			id === "@preact/signals-debug" ? { id: "/abs/signals-debug.mjs" } : null,
		warn() {},
	};
	const id = plugin.resolveId(ENTRY_URL);
	const code: string = await plugin.load.call(ctx, id);
	return { plugin, config, code };
}

describe("preactDevtoolsOverlay()", () => {
	it("only applies to the dev server by default", () => {
		const plugin = preactDevtoolsOverlay()[0] as any;
		expect(plugin.apply({}, { command: "serve" })).toBe(true);
		expect(plugin.apply({}, { command: "build" })).toBe(false);
		expect((preactDevtoolsOverlay({ apply: "build" })[0] as any).apply({}, { command: "build" })).toBe(true);
		expect((preactDevtoolsOverlay({ apply: "always" })[0] as any).apply).toBeUndefined();
	});

	it("prepends a single module script to <head>", () => {
		const plugin = preactDevtoolsOverlay()[0] as any;
		expect(plugin.transformIndexHtml.order).toBe("pre");
		expect(plugin.transformIndexHtml.handler()).toEqual([
			{ tag: "script", attrs: { type: "module", src: ENTRY_URL }, injectTo: "head-prepend" },
		]);
	});

	it("installs the hook before preact/debug and signals-debug", async () => {
		const { code } = await entryFor({ signals: true });
		const client = code.indexOf("client.js");
		const debug = code.indexOf(`"preact/debug"`);
		const signals = code.indexOf("/abs/signals-debug.mjs");
		expect(client).toBeGreaterThan(-1);
		expect(debug).toBeGreaterThan(client);
		expect(signals).toBeGreaterThan(debug);
		// Both the live options and signals-debug's devtools copy of them.
		expect(code).toContain("configureSignalsDebug(setDebugOptions, { consoleLogging: false })");
		expect(code).toMatch(/import\(".*index\.js"\)\.then\(m => m\.mountOverlay\(\{\}\)\)/);
	});

	it("can keep signals console logging on", async () => {
		const { code } = await entryFor({ signals: true, signalsConsoleLogging: true });
		expect(code).toContain("{ consoleLogging: true }");
	});

	it("respects opt-outs", async () => {
		const { code, config } = await entryFor({
			preactDebug: false,
			signals: false,
			overlay: false,
			hookNames: false,
		});
		expect(code).not.toContain("preact/debug");
		expect(code).not.toContain("signals-debug");
		expect(code).not.toContain("mountOverlay");
		expect(config.optimizeDeps.include).toEqual([]);
	});

	it("passes overlay options through", async () => {
		const { code } = await entryFor({
			signals: false,
			overlay: { open: true, tab: "signals" },
		});
		expect(code).toContain(`mountOverlay({"open":true,"tab":"signals"})`);
	});

	it("configures the agent API before the client loads", async () => {
		const { code, plugin } = await entryFor({ signals: false });
		expect(code.indexOf(CONFIG_URL)).toBeGreaterThan(-1);
		expect(code.indexOf(CONFIG_URL)).toBeLessThan(code.indexOf("client.js"));
		const config = await plugin.load(plugin.resolveId(CONFIG_URL));
		expect(config).toBe(`window.__PREACT_DEVTOOLS_OVERLAY_CONFIG__ = {"agentApi":true};\n`);
	});

	it("turns the agent API off in builds unless asked for", async () => {
		const configFor = async (options: PreactDevtoolsOverlayOptions, command: "serve" | "build") => {
			const { plugin } = await entryFor({ signals: false, ...options }, process.cwd(), command);
			return plugin.load(plugin.resolveId(CONFIG_URL));
		};
		expect(await configFor({ apply: "always" }, "build")).toContain(`"agentApi":false`);
		expect(await configFor({ apply: "always", agentApi: true }, "build")).toContain(`"agentApi":true`);
		expect(await configFor({ agentApi: false }, "serve")).toContain(`"agentApi":false`);
	});

	it("points the client at Vite's open-in-editor endpoint on the dev server", async () => {
		const configFor = async (command: "serve" | "build", base: string) => {
			const { plugin } = await entryFor({ signals: false, apply: "always" }, process.cwd(), command);
			plugin.configResolved({ command, base });
			return plugin.load(plugin.resolveId(CONFIG_URL));
		};
		expect(await configFor("serve", "/app/")).toContain(`"openInEditor":"/app/__open-in-editor"`);
		expect(await configFor("serve", "/")).toContain(`"openInEditor":"/__open-in-editor"`);
		expect(await configFor("serve", "./")).toContain(`"openInEditor":"/__open-in-editor"`);
		expect(await configFor("build", "/")).not.toContain("openInEditor");
	});

	describe("Vite DevTools", () => {
		const DOCK_URL = "/@preact-devtools-overlay/vite-devtools.js";
		const devtoolsPlugins = [{ name: "vite:devtools:injection" }];

		async function withDevTools(
			options: PreactDevtoolsOverlayOptions = {},
			{ base = "/", plugins = devtoolsPlugins }: { base?: string; plugins?: Array<{ name: string }> } = {},
		) {
			const all = preactDevtoolsOverlay({ signals: false, ...options });
			const plugin = all[0] as any;
			plugin.config({ root: process.cwd() }, { command: "serve", mode: "development" });
			plugin.configResolved({ command: "serve", base, plugins });
			const register = vi.fn();
			await plugin.devtools.setup({ docks: { register } });
			const code: string = await plugin.load.call({ resolve: async () => null, warn() {} }, plugin.resolveId(ENTRY_URL));
			return { plugin, register, code };
		}

		it("moves the panel into a dock entry instead of the floating launcher", async () => {
			const { plugin, register, code } = await withDevTools({ overlay: { tab: "insights" } });
			expect(code).not.toContain("mountOverlay");
			expect(register).toHaveBeenCalledTimes(1);
			expect(register.mock.calls[0][0]).toMatchObject({
				id: "preact-devtools-overlay",
				title: "Preact",
				type: "custom-render",
				when: "clientType == embedded",
				icon: expect.stringMatching(/^data:image\/svg\+xml,/),
				renderer: { importFrom: DOCK_URL, importName: "default", eager: true },
			});

			const dock: string = await plugin.load(plugin.resolveId(DOCK_URL));
			expect(dock).toContain("export default function setup(ctx)");
			expect(dock).toContain(`mountOverlay({ ...options, parent: panel, embedded: true })`);
			expect(dock).toContain(`const options = {"tab":"insights"};`);
			expect(dock).toContain("devtools=off");
		});

		it("serves the dock script under `base`", async () => {
			const { register } = await withDevTools({}, { base: "/app/" });
			expect(register.mock.calls[0][0].renderer.importFrom).toBe(`/app${DOCK_URL}`);
		});

		it("keeps the floating launcher with `viteDevTools: false` and registers nothing", async () => {
			const { register, code } = await withDevTools({ viteDevTools: false });
			expect(register).not.toHaveBeenCalled();
			expect(code).toContain("mountOverlay");
		});

		it("registers nothing with `overlay: false`", async () => {
			const { register, code } = await withDevTools({ overlay: false });
			expect(register).not.toHaveBeenCalled();
			expect(code).not.toContain("mountOverlay");
		});

		it("mounts the floating launcher when Vite DevTools isn't installed", async () => {
			const plugin = preactDevtoolsOverlay({ signals: false })[0] as any;
			plugin.config({ root: process.cwd() }, { command: "serve", mode: "development" });
			plugin.configResolved({ command: "serve", base: "/", plugins: [{ name: "vite:css" }] });
			const code: string = await plugin.load.call({ resolve: async () => null, warn() {} }, plugin.resolveId(ENTRY_URL));
			expect(code).toContain("mountOverlay");
		});
	});

	it("tracks signal construction with the app's signals package", async () => {
		const withSignals = path.resolve(import.meta.dirname, "../../../playground");
		const { code, config } = await entryFor({}, withSignals);
		expect(code).toContain(
			`import { Signal as __pdoSignal, effect as __pdoEffect, computed as __pdoComputed } from "@preact/signals";`,
		);
		expect(code.indexOf("trackSignals(")).toBeGreaterThan(code.indexOf("configureSignalsDebug("));
		expect(config.optimizeDeps.include).toContain("@preact/signals");
		const { code: off } = await entryFor({ agentApi: false }, withSignals);
		expect(off).not.toContain("trackSignals");
	});

	it("supports compact signals console logging", async () => {
		const { code } = await entryFor({ signals: true, signalsConsoleLogging: "compact" });
		expect(code).toContain(`{ consoleLogging: "compact" }`);
	});

	it("skips the overlay UI with ?devtools=off", async () => {
		const { code } = await entryFor({ signals: false });
		expect(code).toMatch(/if \(!\/\[\?&\]devtools=off\(&\|\$\)\/\.test\(location\.search\)\) import\(/);
	});

	it("connects the agent bridge on the dev server only", async () => {
		const { code } = await entryFor({ signals: false });
		expect(code).toMatch(/import \{ connectBridge \} from ".*bridge-client\.js";/);
		expect(code).toContain(`if (import.meta.hot) connectBridge(import.meta.hot, {"allowUpdate":false});`);

		const allowUpdate = await entryFor({ signals: false, agentBridge: { allowUpdate: true } });
		expect(allowUpdate.code).toContain(`{"allowUpdate":true}`);

		for (const [options, command] of [
			[{ agentBridge: false }, "serve"],
			[{ agentApi: false }, "serve"],
			[{ apply: "always", agentApi: true }, "build"],
		] as const) {
			const { code } = await entryFor({ signals: false, ...options }, process.cwd(), command);
			expect(code).not.toContain("connectBridge");
		}
	});

	it("only adds the bridge endpoint when the bridge is on", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pdo-plugin-"));
		vi.stubEnv(STATE_DIR_ENV, path.join(root, ".state"));
		try {
			const configure = (options: PreactDevtoolsOverlayOptions) => {
				const plugin = preactDevtoolsOverlay(options)[0] as any;
				plugin.config({ root }, { command: "serve", mode: "development" });
				const use = vi.fn();
				const on = vi.fn();
				plugin.configureServer({
					config: { root, logger: { warn() {} }, server: {} },
					middlewares: { use },
					ws: { on, off() {} },
					httpServer: null,
				});
				return { use, on };
			};
			for (const options of [{ agentBridge: false }, { agentApi: false }]) {
				const { use, on } = configure(options);
				expect(use).not.toHaveBeenCalled();
				expect(on).not.toHaveBeenCalled();
			}
			const { use, on } = configure({});
			expect(use).toHaveBeenCalledTimes(1);
			expect(on).toHaveBeenCalledWith("connection", expect.any(Function));
			// Middleware mode: no URL known, but the token is there.
			const info = JSON.parse(fs.readFileSync(serverInfoPath(root), "utf8"));
			expect(info).toMatchObject({ url: null, token: expect.any(String) });
		} finally {
			vi.unstubAllEnvs();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("auto-detects signals from the project root", async () => {
		const withSignals = path.resolve(import.meta.dirname, "../../../playground");
		const { code, config } = await entryFor({}, withSignals);
		expect(code).toContain("signals-debug");
		expect(config.optimizeDeps.include).toContain(
			"preact-devtools-overlay > @preact/signals-debug",
		);

		const { code: none } = await entryFor({}, "/");
		expect(none).not.toContain("signals-debug");
	});

	it("ignores a hoisted @preact/signals-core the app doesn't depend on", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pdo-hoisted-"));
		try {
			// npm/yarn layout: our own dependency's signals-core next to the app's deps.
			const core = path.join(root, "node_modules/@preact/signals-core");
			fs.mkdirSync(core, { recursive: true });
			fs.writeFileSync(path.join(core, "package.json"), '{"name":"@preact/signals-core"}');
			const writeApp = (deps: Record<string, string>) =>
				fs.writeFileSync(
					path.join(root, "package.json"),
					JSON.stringify({ name: "app", devDependencies: { "preact-devtools-overlay": "*", ...deps } }),
				);

			writeApp({});
			const { code: hoisted, config } = await entryFor({}, root);
			expect(hoisted).not.toContain("signals-debug");
			expect(config.optimizeDeps.include).not.toContain("@preact/signals-core");

			// The app uses signals-core directly, from a subdirectory (monorepo app).
			writeApp({ "@preact/signals-core": "^1.12.2" });
			const app = path.join(root, "apps/web");
			fs.mkdirSync(app, { recursive: true });
			const { code: direct } = await entryFor({}, app);
			expect(direct).toContain("signals-debug");
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
