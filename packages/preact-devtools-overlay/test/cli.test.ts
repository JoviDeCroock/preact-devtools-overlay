import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	DOCS_MARKER,
	MCP_TARGETS,
	appendDocsSection,
	mergeMcpConfig,
	planInit,
	runCli,
} from "../src/cli";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function project(files: Record<string, string | object> = {}): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdo-init-"));
	dirs.push(dir);
	const all: Record<string, string | object> = {
		"package.json": { devDependencies: { vite: "^8.0.0", "preact-devtools-overlay": "^1.0.0" }, dependencies: { preact: "^10.0.0" } },
		"vite.config.ts": "export default { plugins: [preactDevtoolsOverlay()] };\n",
		...files,
	};
	for (const [file, content] of Object.entries(all)) {
		fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
	}
	return dir;
}

const readJson = (dir: string, file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
const readText = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");

async function cli(argv: string[], cwd: string, confirm: ((q: string) => Promise<boolean>) | null = null) {
	let out = "";
	let err = "";
	const code = await runCli(argv, {
		cwd,
		stdout: { write: (t: string) => (out += t) },
		stderr: { write: (t: string) => (err += t) },
		confirm,
	});
	return { code, out, err };
}

describe("mergeMcpConfig", () => {
	const claude = MCP_TARGETS.claude;

	it("creates a config", () => {
		const r = mergeMcpConfig(null, claude);
		expect(r.status).toBe("create");
		expect(JSON.parse((r as any).content)).toEqual({
			mcpServers: { "preact-devtools": { command: "npx", args: ["preact-devtools-overlay-mcp"] } },
		});
	});

	it("keeps other servers, other keys and the indentation", () => {
		const existing = `{\n\t"mcpServers": {\n\t\t"other": { "command": "x" }\n\t},\n\t"extra": true\n}\n`;
		const r = mergeMcpConfig(existing, claude) as { status: string; content: string };
		expect(r.status).toBe("update");
		expect(JSON.parse(r.content)).toEqual({
			mcpServers: { other: { command: "x" }, "preact-devtools": { command: "npx", args: ["preact-devtools-overlay-mcp"] } },
			extra: true,
		});
		expect(r.content).toContain('\n\t"mcpServers"');
		expect(r.content.endsWith("}\n")).toBe(true);
	});

	it("uses VS Code's format", () => {
		const r = mergeMcpConfig(`{ "inputs": [] }`, MCP_TARGETS.vscode) as { content: string };
		expect(JSON.parse(r.content)).toEqual({
			inputs: [],
			servers: { "preact-devtools": { type: "stdio", command: "npx", args: ["preact-devtools-overlay-mcp"] } },
		});
	});

	it("never replaces an existing entry", () => {
		expect(mergeMcpConfig(`{"mcpServers":{"preact-devtools":{"command":"node","args":["mine.js"]}}}`, claude)).toEqual({
			status: "ok",
			reason: '"preact-devtools" is already configured',
		});
		expect(mergeMcpConfig(`{"mcpServers":{"preact":{"command":"npx","args":["-y","preact-devtools-overlay-mcp"]}}}`, claude)).toEqual({
			status: "ok",
			reason: 'already configured as "preact"',
		});
	});

	it("leaves files it can't parse alone", () => {
		expect(mergeMcpConfig(`{ // comment\n "servers": {} }`, MCP_TARGETS.vscode).status).toBe("error");
		expect(mergeMcpConfig(`[]`, claude).status).toBe("error");
		expect(mergeMcpConfig(`{"mcpServers": []}`, claude).status).toBe("error");
	});
});

describe("appendDocsSection", () => {
	it("appends once", () => {
		const once = appendDocsSection("# Notes\nhello\n")!;
		expect(once).toMatch(/^# Notes\nhello\n\n<!-- preact-devtools-overlay -->\n## Preact devtools\n/);
		expect(once).toContain("get_problems");
		expect(once).toContain("node_modules/preact-devtools-overlay/AGENTS.md");
		expect(appendDocsSection(once)).toBeNull();
	});
});

describe("planInit", () => {
	it("refuses a project without vite and preact", () => {
		const dir = project({ "package.json": { dependencies: { react: "*" } } });
		expect(() => planInit({ cwd: dir })).toThrow(/doesn't depend on vite or preact/);
		expect(() => planInit({ cwd: path.join(dir, "nope") })).toThrow(/No package\.json/);
	});

	it("only writes Cursor and VS Code configs when those folders exist", () => {
		const files = (cwd: string, extra = {}) => planInit({ cwd, ...extra }).changes.map(c => c.file);
		expect(files(project())).toEqual([".mcp.json", "AGENTS.md"]);
		expect(files(project({ ".cursor/rules.md": "", ".vscode/settings.json": "{}" }))).toEqual([
			".mcp.json",
			".cursor/mcp.json",
			".vscode/mcp.json",
			"AGENTS.md",
		]);
		expect(files(project(), { cursor: true })).toContain(".cursor/mcp.json");
	});

	it("writes to CLAUDE.md, unless it imports AGENTS.md", () => {
		expect(planInit({ cwd: project({ "CLAUDE.md": "# Claude\n" }) }).changes.map(c => c.file)).toEqual([".mcp.json", "CLAUDE.md"]);
		expect(
			planInit({ cwd: project({ "CLAUDE.md": "# Claude\n", "AGENTS.md": "# Agents\n" }) }).changes.map(c => c.file),
		).toEqual([".mcp.json", "AGENTS.md", "CLAUDE.md"]);
		const plan = planInit({ cwd: project({ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": "# Agents\n" }) });
		expect(plan.changes.map(c => c.file)).toEqual([".mcp.json", "AGENTS.md"]);
		expect(plan.lines).toContainEqual({ file: "CLAUDE.md", status: "skip", reason: "imports AGENTS.md" });
	});

	it("checks the Vite config and the install, without editing them", () => {
		const dir = project({
			"vite.config.ts": "export default {};\n",
			"package.json": { devDependencies: { vite: "*", preact: "*" } },
			"pnpm-lock.yaml": "",
		});
		const plan = planInit({ cwd: dir });
		expect(plan.changes.map(c => c.file)).not.toContain("vite.config.ts");
		expect(plan.todo[0]).toBe("Install the package: pnpm add -D preact-devtools-overlay");
		expect(plan.todo[1]).toMatch(/^Add the plugin to vite\.config\.ts:\n {4}import preact/);
		expect(plan.todo[1]).toContain("preactDevtoolsOverlay()");

		fs.rmSync(path.join(dir, "vite.config.ts"));
		expect(planInit({ cwd: dir }).todo[1]).toMatch(/^No vite\.config\.\* in /);
	});
});

describe("runCli", () => {
	it("--dry-run writes nothing", async () => {
		const dir = project();
		const r = await cli(["init", "--dry-run"], dir);
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/create +\.mcp\.json +Claude Code MCP server "preact-devtools"/);
		expect(r.out).toContain("Dry run: nothing written.");
		expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(false);
		expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);
	});

	it("--yes writes, and a second run changes nothing", async () => {
		const dir = project({
			".mcp.json": { mcpServers: { other: { command: "other" } } },
			".vscode/mcp.json": { servers: { other: { type: "stdio", command: "other" } } },
			"AGENTS.md": "# Agents\n\nBe nice.\n",
		});
		const first = await cli(["init", "--yes"], dir);
		expect(first.code).toBe(0);
		expect(readJson(dir, ".mcp.json").mcpServers).toEqual({
			other: { command: "other" },
			"preact-devtools": { command: "npx", args: ["preact-devtools-overlay-mcp"] },
		});
		expect(Object.keys(readJson(dir, ".vscode/mcp.json").servers)).toEqual(["other", "preact-devtools"]);
		expect(readText(dir, "AGENTS.md")).toMatch(/^# Agents\n\nBe nice\.\n\n<!-- preact-devtools-overlay -->/);
		expect(fs.existsSync(path.join(dir, "CLAUDE.md"))).toBe(false);

		const snapshot = [".mcp.json", ".vscode/mcp.json", "AGENTS.md"].map(f => readText(dir, f));
		const second = await cli(["init", "--yes"], dir);
		expect(second.code).toBe(0);
		expect(second.out).toContain("Nothing to write: already set up.");
		expect([".mcp.json", ".vscode/mcp.json", "AGENTS.md"].map(f => readText(dir, f))).toEqual(snapshot);
		expect(readText(dir, "AGENTS.md").split(DOCS_MARKER)).toHaveLength(2);
	});

	it("creates AGENTS.md when there's no agent file", async () => {
		const dir = project();
		expect((await cli(["init", "-y"], dir)).code).toBe(0);
		expect(readText(dir, "AGENTS.md")).toMatch(/^# Agent notes\n\n<!-- preact-devtools-overlay -->/);
	});

	it("asks before writing, and needs --yes without a terminal", async () => {
		const dir = project();
		const noTty = await cli(["init"], dir, null);
		expect(noTty.code).toBe(1);
		expect(noTty.err).toContain("run again with --yes");
		expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(false);

		const questions: string[] = [];
		const declined = await cli(["init"], dir, async q => (questions.push(q), false));
		expect(declined.code).toBe(1);
		expect(questions).toEqual(["\nWrite 2 files? (Y/n) "]);
		expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(false);

		expect((await cli(["init"], dir, async () => true)).code).toBe(0);
		expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(true);
	});

	it("skips an MCP config it can't parse and prints the snippet", async () => {
		const dir = project({ ".vscode/mcp.json": "{\n\t// mine\n\t\"servers\": {}\n}\n" });
		const r = await cli(["init", "--yes"], dir);
		expect(r.code).toBe(0);
		expect(readText(dir, ".vscode/mcp.json")).toBe("{\n\t// mine\n\t\"servers\": {}\n}\n");
		expect(r.out).toMatch(/skip {4}\.vscode\/mcp\.json/);
		expect(r.out).toContain('Add the VS Code MCP server "preact-devtools" to .vscode/mcp.json:');
	});

	it("handles --cwd, --help and bad arguments", async () => {
		const dir = project();
		expect((await cli(["init", "--dry-run", "--cwd", dir], os.tmpdir())).out).toContain(dir);
		expect((await cli(["--help"], dir)).out).toContain("Usage: npx preact-devtools-overlay init");
		expect((await cli([], dir)).code).toBe(1);
		expect((await cli(["init", "--nope"], dir)).err).toContain("Unknown argument: --nope");
		expect((await cli(["deploy"], dir)).err).toContain("Unknown command: deploy");
		const notApp = await cli(["init"], path.join(dir, "missing"));
		expect(notApp.code).toBe(1);
		expect(notApp.err).toContain("No package.json");
	});
});
