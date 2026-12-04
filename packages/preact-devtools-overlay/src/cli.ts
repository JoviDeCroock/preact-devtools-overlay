/**
 * `npx preact-devtools-overlay init`: sets a Vite + Preact project up for
 * coding agents.
 *
 *   - registers the `preact-devtools-overlay-mcp` MCP server for Claude Code
 *     (`.mcp.json`), and for Cursor (`.cursor/mcp.json`) and VS Code
 *     (`.vscode/mcp.json`) when the project uses them;
 *   - adds a short section to AGENTS.md / CLAUDE.md that points agents at the
 *     MCP tools and the package's AGENTS.md;
 *   - checks that vite.config.* uses `preactDevtoolsOverlay()` and prints the
 *     snippet if not (it never rewrites the Vite config).
 *
 * Merges into existing files without touching other entries, and running it
 * again changes nothing. No runtime dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";

export const SERVER_NAME = "preact-devtools";
export const MCP_BIN = "preact-devtools-overlay-mcp";
/** Marks the section `init` adds to AGENTS.md / CLAUDE.md. */
export const DOCS_MARKER = "<!-- preact-devtools-overlay -->";

export const DOCS_SECTION = `${DOCS_MARKER}
## Preact devtools

This app runs [preact-devtools-overlay](https://github.com/JoviDeCroock/preact-devtools-overlay) on the Vite dev server. To debug rendering, state, effects or signals, use the \`${SERVER_NAME}\` MCP tools before guessing from the code. Start with \`get_problems\`: it lists errors, render loops, unstable keys and dependencies, remounts, leaks and slow renders. Then use \`get_renders\`, \`why_did_render\` and \`inspect\` on the components it names. The app must be open in a browser tab served by the dev server. In Playwright or the browser console, the same API is on \`window.__PREACT_DEVTOOLS_OVERLAY__.api\`.

Full guide: \`node_modules/preact-devtools-overlay/AGENTS.md\`.
`;

export const VITE_SNIPPET = `import preact from "@preact/preset-vite";
import { preactDevtoolsOverlay } from "preact-devtools-overlay/vite";

export default defineConfig({
	plugins: [preact({ devToolsEnabled: false }), preactDevtoolsOverlay()],
});`;

const VITE_CONFIGS = ["ts", "mts", "cts", "js", "mjs", "cjs"].map(ext => `vite.config.${ext}`);

export interface McpTarget {
	/** Relative to the project root. */
	file: string;
	client: string;
	/** Top-level key that holds the servers. */
	key: "mcpServers" | "servers";
	entry: Record<string, unknown>;
}

export const MCP_TARGETS = {
	claude: {
		file: ".mcp.json",
		client: "Claude Code",
		key: "mcpServers",
		entry: { command: "npx", args: [MCP_BIN] },
	},
	cursor: {
		file: ".cursor/mcp.json",
		client: "Cursor",
		key: "mcpServers",
		entry: { command: "npx", args: [MCP_BIN] },
	},
	vscode: {
		file: ".vscode/mcp.json",
		client: "VS Code",
		key: "servers",
		entry: { type: "stdio", command: "npx", args: [MCP_BIN] },
	},
} satisfies Record<string, McpTarget>;

export interface InitOptions {
	/** The project directory (with package.json). */
	cwd: string;
	/** Also write `.cursor/mcp.json` when `.cursor/` doesn't exist. */
	cursor?: boolean;
	/** Also write `.vscode/mcp.json` when `.vscode/` doesn't exist. */
	vscode?: boolean;
}

export interface FileChange {
	/** Relative to the project root, with `/`. */
	file: string;
	action: "create" | "update";
	content: string;
	reason: string;
}

export interface PlanLine {
	file: string;
	status: "create" | "update" | "ok" | "skip";
	reason: string;
}

export interface InitPlan {
	root: string;
	changes: FileChange[];
	/** Every file looked at, for the summary. */
	lines: PlanLine[];
	/** Things to do by hand. */
	todo: string[];
}

export class InitError extends Error {
	override name = "InitError";
}

type MergeResult =
	| { status: "create" | "update"; content: string }
	| { status: "ok"; reason: string }
	| { status: "error"; reason: string };

function detectIndent(text: string): string {
	const m = /^([ \t]+)\S/m.exec(text);
	return m ? m[1] : "  ";
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Adds our server to an MCP config file's text (`null`: the file doesn't
 * exist). Leaves every other entry, and an existing entry of ours, alone.
 */
export function mergeMcpConfig(existing: string | null, target: Pick<McpTarget, "key" | "entry">): MergeResult {
	if (existing === null || existing.trim() === "") {
		const config = { [target.key]: { [SERVER_NAME]: target.entry } };
		return { status: existing === null ? "create" : "update", content: `${JSON.stringify(config, null, 2)}\n` };
	}
	let config: unknown;
	try {
		config = JSON.parse(existing);
	} catch {
		return { status: "error", reason: "not plain JSON (comments?), so it's left alone" };
	}
	if (!isObject(config)) return { status: "error", reason: "not a JSON object, so it's left alone" };
	const servers = config[target.key] ?? {};
	if (!isObject(servers)) return { status: "error", reason: `"${target.key}" is not an object, so it's left alone` };
	if (SERVER_NAME in servers) return { status: "ok", reason: `"${SERVER_NAME}" is already configured` };
	const other = Object.entries(servers).find(
		([, s]) => isObject(s) && (JSON.stringify(s.args ?? "").includes(MCP_BIN) || String(s.command ?? "").includes(MCP_BIN)),
	);
	if (other) return { status: "ok", reason: `already configured as "${other[0]}"` };
	const next = { ...config, [target.key]: { ...servers, [SERVER_NAME]: target.entry } };
	const eol = existing.endsWith("\n") ? "\n" : "";
	return { status: "update", content: `${JSON.stringify(next, null, detectIndent(existing))}${eol}` };
}

/** Appends the pointer section to an AGENTS.md / CLAUDE.md text (`null`: new file). */
export function appendDocsSection(existing: string | null): string | null {
	if (existing === null) return `# Agent notes\n\n${DOCS_SECTION}`;
	if (existing.includes(DOCS_MARKER)) return null;
	const sep = existing === "" ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
	return `${existing}${sep}${DOCS_SECTION}`;
}

function read(file: string): string | null {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
}

const isDir = (p: string) => {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
};

function packageManager(root: string): string {
	for (let dir = root; ; dir = path.dirname(dir)) {
		if (fs.existsSync(path.join(dir, "pnpm-lock.yaml"))) return "pnpm add -D";
		if (fs.existsSync(path.join(dir, "yarn.lock"))) return "yarn add -D";
		if (fs.existsSync(path.join(dir, "bun.lock")) || fs.existsSync(path.join(dir, "bun.lockb"))) return "bun add -d";
		if (fs.existsSync(path.join(dir, "package-lock.json"))) return "npm install -D";
		if (path.dirname(dir) === dir) return "npm install -D";
	}
}

/** Works out what `init` would change, without writing anything. */
export function planInit(options: InitOptions): InitPlan {
	const root = path.resolve(options.cwd);
	const pkgText = read(path.join(root, "package.json"));
	if (pkgText === null) {
		throw new InitError(`No package.json in ${root}. Run this in your app's directory (in a monorepo, the package that runs Vite).`);
	}
	let pkg: Record<string, unknown>;
	try {
		pkg = JSON.parse(pkgText);
	} catch {
		throw new InitError(`Couldn't parse ${path.join(root, "package.json")}.`);
	}
	const deps: Record<string, unknown> = {};
	for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
		if (isObject(pkg[field])) Object.assign(deps, pkg[field]);
	}
	const missing = ["vite", "preact"].filter(d => !(d in deps));
	if (missing.length) {
		throw new InitError(
			`${path.join(root, "package.json")} doesn't depend on ${missing.join(" or ")}. preact-devtools-overlay needs a Vite + Preact app; run this in that package's directory.`,
		);
	}

	const plan: InitPlan = { root, changes: [], lines: [], todo: [] };
	const add = (file: string, action: "create" | "update", content: string, reason: string) => {
		plan.changes.push({ file, action, content, reason });
		plan.lines.push({ file, status: action, reason });
	};

	if (!("preact-devtools-overlay" in deps)) {
		plan.todo.push(`Install the package: ${packageManager(root)} preact-devtools-overlay`);
	}

	// MCP servers.
	const targets: McpTarget[] = [MCP_TARGETS.claude];
	if (options.cursor || isDir(path.join(root, ".cursor"))) targets.push(MCP_TARGETS.cursor);
	if (options.vscode || isDir(path.join(root, ".vscode"))) targets.push(MCP_TARGETS.vscode);
	for (const target of targets) {
		const result = mergeMcpConfig(read(path.join(root, target.file)), target);
		const label = `${target.client} MCP server "${SERVER_NAME}"`;
		if ("content" in result) {
			add(target.file, result.status, result.content, label);
		} else if (result.status === "ok") {
			plan.lines.push({ file: target.file, status: "ok", reason: result.reason });
		} else {
			plan.lines.push({ file: target.file, status: "skip", reason: result.reason });
			const snippet = JSON.stringify({ [target.key]: { [SERVER_NAME]: target.entry } }, null, 2);
			plan.todo.push(`Add the ${label} to ${target.file}:\n${indent(snippet)}`);
		}
	}

	// Agent instructions.
	const agents = read(path.join(root, "AGENTS.md"));
	const claude = read(path.join(root, "CLAUDE.md"));
	const docs: Array<[string, string | null]> = [];
	if (agents !== null || claude === null) docs.push(["AGENTS.md", agents]);
	if (claude !== null) {
		if (agents !== null && /@\.?\/?AGENTS\.md\b/.test(claude)) {
			plan.lines.push({ file: "CLAUDE.md", status: "skip", reason: "imports AGENTS.md" });
		} else {
			docs.push(["CLAUDE.md", claude]);
		}
	}
	for (const [file, text] of docs) {
		const next = appendDocsSection(text);
		if (next === null) plan.lines.push({ file, status: "ok", reason: "already points to the Preact devtools" });
		else add(file, text === null ? "create" : "update", next, "pointer to the Preact devtools MCP tools");
	}

	// Vite config: only checked.
	const viteConfig = VITE_CONFIGS.find(f => fs.existsSync(path.join(root, f)));
	if (!viteConfig) {
		plan.todo.push(`No vite.config.* in ${root}. Add the plugin to your Vite config:\n${indent(VITE_SNIPPET)}`);
	} else if (read(path.join(root, viteConfig))!.includes("preactDevtoolsOverlay")) {
		plan.lines.push({ file: viteConfig, status: "ok", reason: "uses preactDevtoolsOverlay()" });
	} else {
		plan.lines.push({ file: viteConfig, status: "skip", reason: "doesn't use preactDevtoolsOverlay() (not edited)" });
		plan.todo.push(`Add the plugin to ${viteConfig}:\n${indent(VITE_SNIPPET)}`);
	}
	return plan;
}

const indent = (text: string) => text.replace(/^(?=.)/gm, "    ");

/** Writes the plan's changes. */
export function applyPlan(plan: InitPlan): void {
	for (const change of plan.changes) {
		const file = path.join(plan.root, change.file);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, change.content);
	}
}

export function formatPlan(plan: InitPlan): string {
	const width = Math.max(0, ...plan.lines.map(l => l.file.length));
	const lines = plan.lines.map(l => `  ${l.status.padEnd(6)}  ${l.file.padEnd(width)}  ${l.reason}`);
	let out = `preact-devtools-overlay init: ${plan.root}\n\n${lines.join("\n")}\n`;
	if (plan.todo.length) out += `\nTo do by hand:\n\n${plan.todo.map(t => `  - ${t.replace(/^ {4}/gm, "      ")}`).join("\n\n")}\n`;
	return out;
}

export const HELP = `Usage: npx preact-devtools-overlay init [options]

Sets a Vite + Preact project up for coding agents: registers the
${MCP_BIN} MCP server (.mcp.json, and .cursor/mcp.json /
.vscode/mcp.json when those folders exist), points AGENTS.md / CLAUDE.md
at it, and checks vite.config.* for preactDevtoolsOverlay().

Options:
  --dry-run      show what would change, write nothing
  -y, --yes      don't ask for confirmation
  --cwd <dir>    the project directory (default: the current directory)
  --cursor       also write .cursor/mcp.json when .cursor/ doesn't exist
  --vscode       also write .vscode/mcp.json when .vscode/ doesn't exist
  -h, --help     show this help
`;

export interface CliIo {
	cwd?: string;
	stdout?: { write(text: string): unknown };
	stderr?: { write(text: string): unknown };
	/** Asks a yes/no question; `null` when there's no terminal to ask on. */
	confirm?: ((question: string) => Promise<boolean>) | null;
}

async function ttyConfirm(question: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = (await rl.question(question)).trim().toLowerCase();
		return answer === "" || answer === "y" || answer === "yes";
	} finally {
		rl.close();
	}
}

/** Runs the CLI; resolves with the exit code. */
export async function runCli(argv: string[], io: CliIo = {}): Promise<number> {
	const stdout = io.stdout ?? process.stdout;
	const stderr = io.stderr ?? process.stderr;
	const confirm = io.confirm !== undefined ? io.confirm : process.stdin.isTTY && process.stdout.isTTY ? ttyConfirm : null;

	let command: string | undefined;
	const flags = { dryRun: false, yes: false, cursor: false, vscode: false, help: false };
	let cwd = io.cwd ?? process.cwd();
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--dry-run") flags.dryRun = true;
		else if (arg === "-y" || arg === "--yes") flags.yes = true;
		else if (arg === "--cursor") flags.cursor = true;
		else if (arg === "--vscode") flags.vscode = true;
		else if (arg === "-h" || arg === "--help") flags.help = true;
		else if (arg === "--cwd" || arg.startsWith("--cwd=")) {
			const value = arg === "--cwd" ? argv[++i] : arg.slice("--cwd=".length);
			if (!value) {
				stderr.write("--cwd needs a directory\n");
				return 1;
			}
			cwd = path.resolve(cwd, value);
		} else if (!arg.startsWith("-") && command === undefined) command = arg;
		else {
			stderr.write(`Unknown argument: ${arg}\n\n${HELP}`);
			return 1;
		}
	}
	if (flags.help || command === undefined) {
		(flags.help ? stdout : stderr).write(HELP);
		return flags.help ? 0 : 1;
	}
	if (command !== "init") {
		stderr.write(`Unknown command: ${command}\n\n${HELP}`);
		return 1;
	}

	let plan: InitPlan;
	try {
		plan = planInit({ cwd, cursor: flags.cursor, vscode: flags.vscode });
	} catch (e) {
		if (e instanceof InitError) {
			stderr.write(`${e.message}\n`);
			return 1;
		}
		throw e;
	}
	stdout.write(formatPlan(plan));
	if (!plan.changes.length) {
		stdout.write("\nNothing to write: already set up.\n");
		return 0;
	}
	if (flags.dryRun) {
		stdout.write("\nDry run: nothing written.\n");
		return 0;
	}
	if (!flags.yes) {
		if (!confirm) {
			stderr.write("\nNo terminal to confirm on: run again with --yes to write these files.\n");
			return 1;
		}
		if (!(await confirm(`\nWrite ${plan.changes.length} file${plan.changes.length === 1 ? "" : "s"}? (Y/n) `))) {
			stdout.write("Nothing written.\n");
			return 1;
		}
	}
	applyPlan(plan);
	stdout.write(
		`\nDone. Start the dev server, open the app, and ask your agent to call get_problems. (Restart your agent so it picks up the MCP server.)\n`,
	);
	return 0;
}
