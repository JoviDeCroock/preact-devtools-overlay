import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	ErrorCode,
	MAX_CONCURRENT,
	MAX_LINE,
	MAX_QUEUED,
	MAX_TOOL_TEXT,
	SUPPORTED_PROTOCOL_VERSIONS,
	TOOLS,
	createMcpServer,
	parseArgs,
	serveStdio,
	toTarget,
	type ToolBridge,
} from "../src/mcp";
import { BridgeError, createBridgeClient, findServerInfo } from "../src/bridge/client";
import { STATE_DIR_ENV, serverInfoPath } from "../src/bridge/info";

// Never touch the real ~/.cache.
process.env[STATE_DIR_ENV] = fs.mkdtempSync(path.join(os.tmpdir(), "pdo-state-"));

function fakeBridge(results: Record<string, unknown> = {}) {
	const calls: Array<{ method: string; args: unknown[]; tab?: string }> = [];
	const bridge: ToolBridge = {
		async call(method, args = [], tab) {
			calls.push({ method, args, ...(tab ? { tab } : {}) });
			const r = results[method];
			if (r instanceof Error) throw r;
			return { result: typeof r === "function" ? r(...args) : r, tab: { id: "1", url: "http://localhost:5173/", title: "App" } };
		},
		async tabs() {
			return (results.tabs as any) ?? [];
		},
	};
	return { bridge, calls };
}

const rpc = (id: number | string, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, params });

describe("MCP server", () => {
	it("negotiates the protocol version", async () => {
		const { handle } = createMcpServer({ bridge: fakeBridge().bridge, version: "1.2.3" });
		for (const v of SUPPORTED_PROTOCOL_VERSIONS) {
			const res: any = await handle(rpc(1, "initialize", { protocolVersion: v, capabilities: {}, clientInfo: { name: "t", version: "0" } }));
			expect(res.result.protocolVersion).toBe(v);
		}
		const res: any = await handle(rpc(2, "initialize", { protocolVersion: "1999-01-01" }));
		expect(res).toMatchObject({
			jsonrpc: "2.0",
			id: 2,
			result: {
				protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: "preact-devtools-overlay", version: "1.2.3" },
				instructions: expect.stringContaining("mark"),
			},
		});
		expect(SUPPORTED_PROTOCOL_VERSIONS[0]).toBe("2025-11-25");
	});

	it("answers ping, ignores notifications and rejects unknown methods", async () => {
		const { handle } = createMcpServer({ bridge: fakeBridge().bridge });
		expect(await handle(rpc("a", "ping"))).toEqual({ jsonrpc: "2.0", id: "a", result: {} });
		expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
		expect(await handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })).toBeNull();
		// Dual-era clients probe with server/discover and fall back to initialize on this error.
		expect(await handle(rpc(3, "server/discover"))).toMatchObject({ id: 3, error: { code: ErrorCode.MethodNotFound } });
		expect(await handle(rpc(4, "resources/list"))).toMatchObject({ error: { code: ErrorCode.MethodNotFound } });
	});

	it("rejects invalid messages", async () => {
		const { handle } = createMcpServer({ bridge: fakeBridge().bridge });
		expect(await handle({ id: 1, method: "ping" })).toMatchObject({ id: 1, error: { code: ErrorCode.InvalidRequest } });
		expect(await handle({ jsonrpc: "2.0", id: 2 })).toMatchObject({ id: 2, error: { code: ErrorCode.InvalidRequest } });
		expect(await handle({ jsonrpc: "2.0", id: { x: 1 }, method: "ping" })).toMatchObject({ id: null, error: { code: ErrorCode.InvalidRequest } });
		expect(await handle("hello")).toMatchObject({ id: null, error: { code: ErrorCode.InvalidRequest } });
		expect(await handle([])).toMatchObject({ error: { code: ErrorCode.InvalidRequest } });
		// Responses (to requests we never send) are ignored.
		expect(await handle({ jsonrpc: "2.0", id: 5, result: {} })).toBeNull();
	});

	it("handles batches", async () => {
		const { handle } = createMcpServer({ bridge: fakeBridge().bridge });
		expect(await handle([rpc(1, "ping"), { jsonrpc: "2.0", method: "notifications/initialized" }, rpc(2, "ping")])).toEqual([
			{ jsonrpc: "2.0", id: 1, result: {} },
			{ jsonrpc: "2.0", id: 2, result: {} },
		]);
	});

	it("lists tools with schemas and annotations", async () => {
		const { handle } = createMcpServer({ bridge: fakeBridge().bridge });
		const res: any = await handle(rpc(1, "tools/list"));
		const names = res.result.tools.map((t: any) => t.name);
		expect(names).toEqual([
			"get_problems",
			"get_errors",
			"after_edit",
			"interact",
			"get_dom",
			"get_network",
			"get_console",
			"reload",
			"open_page",
			"list_tabs",
			"get_tree",
			"find",
			"inspect",
			"get_renders",
			"mark",
			"get_signals",
			"get_signal_updates",
			"get_signal_graph",
			"status",
			"update",
		]);
		// The list is sent with every session: keep it small.
		expect(JSON.stringify(res.result).length).toBeLessThan(11_500);
		for (const tool of res.result.tools) {
			expect(tool.description.length).toBeGreaterThan(20);
			expect(tool.inputSchema.type).toBe("object");
			expect(tool.annotations.readOnlyHint).toBe(!["update", "interact", "reload", "open_page"].includes(tool.name));
			if (tool.name !== "list_tabs" && tool.name !== "open_page") expect(tool.inputSchema.properties.tab).toBeDefined();
		}
	});

	it("maps tool calls to agent API calls, in text format by default", async () => {
		const { bridge, calls } = fakeBridge({ getTree: "App #1\n  Counter #2", inspect: { id: 2, name: "Counter" }, mark: 42 });
		const { handle } = createMcpServer({ bridge });

		const tree: any = await handle(rpc(1, "tools/call", { name: "get_tree", arguments: { depth: 2 } }));
		expect(tree.result).toEqual({ content: [{ type: "text", text: "App #1\n  Counter #2" }] });

		const inspect: any = await handle(rpc(2, "tools/call", { name: "inspect", arguments: { target: "#2", tab: "/settings" } }));
		expect(JSON.parse(inspect.result.content[0].text)).toEqual({ id: 2, name: "Counter" });

		await handle(rpc(3, "tools/call", { name: "get_renders", arguments: { since: "42", target: "TodoItem", format: "json" } }));
		await handle(rpc(10, "tools/call", { name: "get_renders", arguments: { since: 42, format: "effects" } }));
		await handle(rpc(4, "tools/call", { name: "get_problems", arguments: { component: "#7", since: 3 } }));
		const mark: any = await handle(rpc(5, "tools/call", { name: "mark" }));
		expect(mark.result.content[0].text).toBe("since: 42");
		await handle(rpc(8, "tools/call", { name: "inspect", arguments: { target: "Counter", hooks: false, format: "json" } }));
		await handle(rpc(9, "tools/call", { name: "get_signals", arguments: { limit: 5 } }));

		expect(calls).toEqual([
			{ method: "getTree", args: [{ depth: 2, format: "text" }] },
			{ method: "inspect", args: [2, { format: "text" }], tab: "/settings" },
			{ method: "getRenders", args: [{ since: 42, target: "TodoItem", format: "json" }] },
			{ method: "getEffects", args: [{ since: 42, format: "text" }] },
			{ method: "getProblems", args: [{ since: 3, component: 7, format: "text" }] },
			{ method: "mark", args: [] },
			{ method: "inspect", args: ["Counter", { hooks: false, format: "json" }] },
			{ method: "getSignals", args: [{ limit: 5, format: "text" }] },
		]);
	});

	it("returns tool errors as isError results so the model can recover", async () => {
		const { bridge, calls } = fakeBridge({ getTree: new BridgeError("No browser tab is connected to the dev server.", 503) });
		const { handle } = createMcpServer({ bridge });
		expect(await handle(rpc(1, "tools/call", { name: "get_tree", arguments: {} }))).toEqual({
			jsonrpc: "2.0",
			id: 1,
			result: { content: [{ type: "text", text: "No browser tab is connected to the dev server." }], isError: true },
		});
		const bad: any = await handle(rpc(2, "tools/call", { name: "get_renders", arguments: { since: "soon" } }));
		expect(bad.result).toMatchObject({ isError: true, content: [{ text: "since must be an integer" }] });
		const format: any = await handle(rpc(3, "tools/call", { name: "get_tree", arguments: { format: "yaml" } }));
		expect(format.result.isError).toBe(true);
		expect(calls).toHaveLength(1);
		// Unknown tools are protocol errors.
		expect(await handle(rpc(4, "tools/call", { name: "rm_rf" }))).toMatchObject({ error: { code: ErrorCode.InvalidParams } });
	});

	it("lists tabs and cuts very long answers", async () => {
		const { bridge } = fakeBridge({
			getTree: "x".repeat(MAX_TOOL_TEXT + 10),
			tabs: [
				{ id: "2", url: "http://localhost:5173/b", title: "B", visible: true, focused: true, top: true, default: true, lastActive: 0, connectedAt: 0 },
				{ id: "1", url: "http://localhost:5173/a", title: "", visible: false, focused: false, top: true, default: false, lastActive: 0, connectedAt: 0 },
			],
		});
		const { handle } = createMcpServer({ bridge });
		const tabs: any = await handle(rpc(1, "tools/call", { name: "list_tabs" }));
		expect(tabs.result.content[0].text).toBe(
			'2  http://localhost:5173/b  "B"  (visible, focused, default)\n1  http://localhost:5173/a  (hidden)',
		);
		const tree: any = await handle(rpc(2, "tools/call", { name: "get_tree" }));
		expect(tree.result.content[0].text).toMatch(/^x+\n… \(10 more characters cut/);
	});

	it("speaks newline-delimited JSON over stdio", async () => {
		const server = createMcpServer({ bridge: fakeBridge({ getTree: "App #1" }).bridge });
		const stdin = new EventEmitter();
		const out: string[] = [];
		const done = serveStdio(server, { stdin: stdin as any, stdout: { write: (s: string) => out.push(s) } });
		stdin.emit("data", Buffer.from(JSON.stringify(rpc(1, "ping")) + "\n{oops\n"));
		stdin.emit("data", JSON.stringify(rpc(2, "tools/call", { name: "get_tree" })).slice(0, 10));
		stdin.emit("data", JSON.stringify(rpc(2, "tools/call", { name: "get_tree" })).slice(10) + "\r\n");
		stdin.emit("end");
		await done;
		const messages = out.map(line => {
			expect(line.endsWith("\n")).toBe(true);
			expect(line.slice(0, -1)).not.toContain("\n");
			return JSON.parse(line);
		});
		expect(messages).toEqual(
			expect.arrayContaining([
				{ jsonrpc: "2.0", id: 1, result: {} },
				{ jsonrpc: "2.0", id: null, error: { code: ErrorCode.ParseError, message: "Parse error" } },
				{ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "App #1" }] } },
			]),
		);
		expect(messages).toHaveLength(3);
	});

	it("bounds what it buffers and runs at once over stdio", async () => {
		let running = 0;
		let most = 0;
		const release: Array<() => void> = [];
		const bridge = fakeBridge().bridge;
		bridge.call = async () => {
			running++;
			most = Math.max(most, running);
			await new Promise<void>(r => release.push(r));
			running--;
			return { result: "ok", tab: { id: "1", url: "/", title: "" } };
		};
		const server = createMcpServer({ bridge });
		const stdin = new EventEmitter();
		const out: any[] = [];
		const done = serveStdio(server, { stdin: stdin as any, stdout: { write: (s: string) => out.push(JSON.parse(s)) } });
		// A line that never ends is dropped, not buffered forever.
		stdin.emit("data", "x".repeat(MAX_LINE + 1));
		stdin.emit("data", "still the same line\n");
		const n = MAX_CONCURRENT + MAX_QUEUED + 2;
		stdin.emit("data", Array.from({ length: n }, (_, i) => JSON.stringify(rpc(i, "tools/call", { name: "get_tree" }))).join("\n") + "\n");
		await new Promise(r => setTimeout(r, 0));
		expect(most).toBe(MAX_CONCURRENT);
		expect(out.filter(m => m.error?.code === ErrorCode.InvalidRequest)).toHaveLength(1);
		expect(out.filter(m => m.error?.message?.startsWith("Too many requests"))).toHaveLength(2);
		stdin.emit("end");
		while (release.length || running) {
			release.splice(0).forEach(r => r());
			await new Promise(r => setTimeout(r, 0));
		}
		await done;
		expect(out.filter(m => m.result)).toHaveLength(MAX_CONCURRENT + MAX_QUEUED);
	});

	it("runs batch members under the same limits, and rejects lines just over the limit", async () => {
		let running = 0;
		let most = 0;
		const bridge = fakeBridge().bridge;
		bridge.call = async () => {
			running++;
			most = Math.max(most, running);
			await new Promise(r => setTimeout(r, 1));
			running--;
			return { result: "ok", tab: { id: "1", url: "/", title: "" } };
		};
		const stdin = new EventEmitter();
		const out: any[] = [];
		const done = serveStdio(createMcpServer({ bridge }), {
			stdin: stdin as any,
			stdout: { write: (s: string) => out.push(JSON.parse(s)) },
		});
		const batch = Array.from({ length: 50 }, (_, i) => rpc(i, "tools/call", { name: "get_tree" }));
		stdin.emit("data", JSON.stringify([...batch, [rpc(99, "ping")]]) + "\n");
		// Complete, but longer than allowed.
		const big = JSON.stringify(rpc(100, "ping", { pad: "x".repeat(MAX_LINE) }));
		for (let i = 0; i < big.length; i += 65536) stdin.emit("data", big.slice(i, i + 65536));
		stdin.emit("data", "\n");
		stdin.emit("end");
		await done;
		expect(most).toBeLessThanOrEqual(MAX_CONCURRENT);
		const batchReply = out.find(Array.isArray)!;
		expect(batchReply.filter((r: any) => r.result)).toHaveLength(50);
		expect(batchReply.filter((r: any) => r.error?.code === ErrorCode.InvalidRequest)).toHaveLength(1);
		expect(out.some(m => m.id === 100)).toBe(false);
		expect(out.filter(m => !Array.isArray(m) && m.error?.code === ErrorCode.InvalidRequest)).toHaveLength(1);
	});
});

describe("tool helpers", () => {
	it("turns ids into numbers and keeps names and selectors", () => {
		expect(toTarget("#12")).toBe(12);
		expect(toTarget("12")).toBe(12);
		expect(toTarget(7)).toBe(7);
		expect(toTarget("TodoItem")).toBe("TodoItem");
		expect(toTarget("li:nth-child(2)")).toBe("li:nth-child(2)");
		expect(() => toTarget("")).toThrow();
	});

	it("parses CLI flags and environment", () => {
		expect(parseArgs(["--root", "app", "--url=http://localhost:1", "--timeout", "500"], { PREACT_DEVTOOLS_OVERLAY_TOKEN: "t" })).toEqual({
			root: "app",
			url: "http://localhost:1",
			token: "t",
			timeout: 500,
		});
		expect(() => parseArgs(["--nope"])).toThrow("Unknown option");
		expect(() => parseArgs(["--root"])).toThrow("needs a value");
	});

	it("has one tool per bridge method it uses", () => {
		expect(new Set(TOOLS.map(t => t.name)).size).toBe(TOOLS.length);
	});
});

describe("bridge client", () => {
	const dirs: string[] = [];
	const tmp = () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdo-mcp-"));
		dirs.push(dir);
		return dir;
	};
	const files: string[] = [];
	const writeInfo = (root: string, info: object) => {
		const file = serverInfoPath(root);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify({ pid: process.pid, root, ...info }));
		files.push(file);
		return file;
	};
	afterEach(() => {
		vi.unstubAllGlobals();
		for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
		for (const f of files.splice(0)) fs.rmSync(f, { force: true });
	});

	it("finds the dev server of the root, a parent, or a subdirectory", () => {
		const repo = tmp();
		const app = path.join(repo, "apps", "web");
		fs.mkdirSync(path.join(app, "src"), { recursive: true });
		expect(findServerInfo(repo)).toBeNull();

		const file = writeInfo(app, { url: "http://localhost:1", token: "a" });
		// Not in the project, where Vite would serve it.
		expect(path.relative(repo, file).startsWith("..")).toBe(true);
		// From the repository root (grandchild) and from inside the app (parent).
		expect(findServerInfo(repo)?.info.token).toBe("a");
		expect(findServerInfo(path.join(app, "src"))?.info.token).toBe("a");
		// Not from an unrelated directory.
		expect(findServerInfo(tmp())).toBeNull();
		// Nor once that dev server is gone.
		writeInfo(app, { url: "http://localhost:1", token: "a", pid: 2 ** 22 + 12345 });
		expect(findServerInfo(app)).toBeNull();
	});

	it("sends the token and surfaces the bridge's errors", async () => {
		const root = tmp();
		writeInfo(root, { url: "http://localhost:1234/", token: "secret" });
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			new Response(JSON.stringify({ ok: false, error: "No browser tab is connected." }), { status: 503 }),
		);
		vi.stubGlobal("fetch", fetchMock);
		const client = createBridgeClient({ root });
		await expect(client.call("getTree", [{ format: "text" }], "/a")).rejects.toThrow("No browser tab is connected.");
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe("http://localhost:1234/__preact-devtools-overlay/api");
		expect(init.headers).toMatchObject({ authorization: "Bearer secret" });
		expect(JSON.parse(String(init.body))).toEqual({ method: "getTree", args: [{ format: "text" }], tab: "/a" });
	});

	it("explains a missing or stopped dev server", async () => {
		const root = tmp();
		await expect(createBridgeClient({ root }).tabs()).rejects.toThrow(/No running Vite dev server/);

		writeInfo(root, { url: "http://127.0.0.1:9", token: "x" });
		vi.stubGlobal("fetch", async () => {
			throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
		});
		await expect(createBridgeClient({ root }).tabs()).rejects.toThrow(/Could not reach the dev server at http:\/\/127.0.0.1:9 \(ECONNREFUSED\).*no longer running/);
	});
});

describe("MCP diagnostics tools", () => {
	it("passes a longer timeout for after_edit and recovers from a full reload", async () => {
		const calls: any[] = [];
		let reloaded = false;
		const bridge = {
			async call(method: string, args: unknown[], tab?: string, options?: { timeout?: number }) {
				calls.push({ method, args, tab, options });
				if (method === "afterEdit" && !reloaded) {
					reloaded = true;
					throw new Error("Tab 1 (http://localhost/) closed before it answered.");
				}
				return {
					result: "The page did a full reload after the edit (/src/main.tsx), so its state was reset.",
					tab: { id: "2", url: "http://localhost/", title: "" },
				};
			},
			async tabs() {
				return [{ id: "2", url: "http://localhost/", title: "", visible: true, focused: true, top: true, default: true }];
			},
		};
		const { handle } = createMcpServer({ bridge: bridge as any });
		const res: any = await handle(rpc(1, "tools/call", { name: "after_edit", arguments: { timeout: 5000 } }));
		expect(calls[0]).toMatchObject({ method: "afterEdit", args: [{ timeout: 5000, format: "text" }], options: { timeout: 15000 } });
		// The reloaded page knows it reloaded: afterEdit there reports it.
		expect(calls[1]).toMatchObject({ method: "afterEdit", args: [{ timeout: 5000, format: "text" }] });
		expect(res.result.content[0].text).toMatch(/^The page did a full reload after the edit \(\/src\/main\.tsx\)/);
	}, 10_000);

	it("waits 5s by default and says when the dev server saw an edit the page didn't apply", async () => {
		const { bridge, calls } = fakeBridge({
			afterEdit: "No HMR update within 10.0s, and none since the last afterEdit, so the page still runs the code it had.\n\nErrors since the call:\n(none)",
			tabs: [{ id: "1", url: "http://localhost:5173/", unapplied: { file: "src/Cart.tsx", at: Date.now() - 3000 } }],
		});
		const { handle } = createMcpServer({ bridge });
		const res: any = await handle(rpc(1, "tools/call", { name: "after_edit", arguments: {} }));
		expect(calls[0].args).toEqual([{ timeout: 5000, format: "text" }]);
		const text: string = res.result.content[0].text;
		expect(text.split("\n")[0]).toMatch(/The dev server saw src\/Cart\.tsx change 3s ago, but this page applied no update since: call reload once/);
		expect(text).toContain("Errors since the call:");
	});

	it("waits briefly when no file changed since the last after_edit", async () => {
		const tabs = [{ id: "1", url: "http://localhost:5173/", default: true, changes: 4 }];
		const { bridge, calls } = fakeBridge({
			afterEdit: "No HMR update within 1.5s, and none since the last afterEdit, so the page still runs the code it had.\n\nErrors since the call:\n(none)",
			tabs,
		});
		const { handle } = createMcpServer({ bridge });
		await handle(rpc(1, "tools/call", { name: "after_edit", arguments: {} }));
		const res: any = await handle(rpc(2, "tools/call", { name: "after_edit", arguments: {} }));
		expect(calls.map(c => c.args[0])).toEqual([
			{ timeout: 5000, format: "text" },
			{ timeout: 1500, format: "text" },
		]);
		expect(res.result.content[0].text.split("\n")[0]).toMatch(/No file changed on disk since the last after_edit: save the edit first\.$/);
		// A save in between: the usual wait again.
		tabs[0].changes = 5;
		await handle(rpc(3, "tools/call", { name: "after_edit", arguments: {} }));
		expect(calls[2].args[0]).toEqual({ timeout: 5000, format: "text" });
	});

	it("reloads through Vite's full-reload when the page doesn't answer", async () => {
		let listed = 0;
		const calls: string[] = [];
		const bridge = {
			async call(method: string) {
				calls.push(method);
				if (method === "reload") {
					throw new Error("Tab 1 (http://localhost/) didn't answer reload within 5s. … Sent Vite's full-reload to the page instead: …");
				}
				return { result: "No problems found (3 renders, no errors).", tab: { id: "2", url: "http://localhost/", title: "" } };
			},
			async tabs() {
				const one = { id: "1", url: "http://localhost/", title: "", visible: true, focused: true, top: true, default: true };
				return listed++ === 0 ? [one] : [one, { ...one, id: "2" }];
			},
		};
		const { handle } = createMcpServer({ bridge: bridge as any });
		const res: any = await handle(rpc(1, "tools/call", { name: "reload", arguments: {} }));
		expect(res.result.content[0].text).toMatch(/^The page didn't answer, so the dev server sent Vite's full-reload\. Reloaded \(now tab 2\)\.\n\nNo problems found/);
		expect(calls).toEqual(["reload", "getProblems"]);
	}, 10_000);

	it("sends interact steps and get_renders' summary format through", async () => {
		const { bridge, calls } = fakeBridge({ interact: "Clicked <button>.", getRenders: "1 render" });
		const { handle } = createMcpServer({ bridge });
		const steps = [{ action: "click", target: "text=Save" }];
		await handle(rpc(1, "tools/call", { name: "interact", arguments: { steps } }));
		await handle(rpc(2, "tools/call", { name: "get_renders", arguments: { format: "summary" } }));
		expect(calls.map((c: any) => [c.method, c.args])).toEqual([
			["interact", [steps, { format: "text" }]],
			["getRenders", [{ format: "summary" }]],
		]);
	});
});
