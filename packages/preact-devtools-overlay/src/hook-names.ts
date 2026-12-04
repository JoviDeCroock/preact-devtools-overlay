/**
 * Names things the way the source code does, at build time.
 *
 * Stateful hooks (`hooks`), after the variable they're assigned to:
 *
 *   const [count, setCount] = useState(0);
 *   // becomes
 *   const [count, setCount] = __pdoHookName(useState(0), "count");
 *
 * `addHookName` (from `preact/devtools`) passes the name to the devtools,
 * which show it in the Hooks panel, and to the render log, which reports
 * `count: 0 → 1` instead of `useState[0]: 0 → 1`.
 *
 * @preact/preset-vite does the same, but only with `devToolsEnabled`, which
 * people turn off next to this plugin (it loads `preact/debug` itself).
 * Applying both is harmless: an already wrapped call is skipped.
 *
 * Dependency arrays (`deps`), so the render log can say which one changed
 * (see `agent/deps.ts`):
 *
 *   useEffect(fn, [options, user.id]);
 *   // becomes
 *   useEffect(fn, __pdoDeps([options, user.id], ["options", "user.id"]));
 *
 * Signals (`signals`), through their own `name` option, which
 * `@preact/signals-debug` and the agent API read (`signal.name`):
 *
 *   const query = signal("");
 *   // becomes
 *   const query = signal("", { name: "query" });
 *
 * Node only.
 */
import MagicString from "magic-string";

const HOOK_SOURCES = new Set(["preact/hooks", "preact/compat", "react"]);
const HOOKS = new Set(["useState", "useReducer", "useRef", "useMemo"]);
const DEP_HOOKS = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback"]);
const SIGNAL_SOURCES = new Set(["@preact/signals", "@preact/signals-core"]);
const SIGNAL_FACTORIES = new Set(["signal", "computed", "useSignal", "useComputed"]);
const MAYBE_HOOKS = /\buse(?:State|Reducer|Ref|Memo|Effect|LayoutEffect|Callback)\b/;
const MAYBE_SIGNALS = /@preact\/signals/;
const HELPER = "__pdoHookName";
const OURS = /^__pdoHookName\d*$/;
const DEPS_HELPER = "__pdoDeps";
const MAX_DEP_NAME = 40;

/**
 * What `__pdoDeps` is imported from. The Vite plugin resolves it to
 * `dist/deps.js` (built from `src/agent/deps.ts`).
 */
export const DEPS_MODULE = "/@preact-devtools-overlay/deps.js";

export const HOOK_NAMES_FILE = /\.[cm]?[jt]sx?$/;

export interface NameOptions {
	/** Wrap `useState` / `useReducer` / `useRef` / `useMemo` in `addHookName`. */
	hooks?: boolean;
	/** Label the array-literal dependencies of `useEffect` & co. */
	deps?: boolean;
	/** Pass `{ name }` to `signal` / `computed` / `useSignal` / `useComputed`. */
	signals?: boolean;
}

interface Node {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

/** The first name a pattern binds: `[count, setCount]` → `count`. */
function firstName(node: any): string | null {
	if (!node) return null;
	switch (node.type) {
		case "Identifier":
			return node.name;
		case "ArrayPattern":
			for (const el of node.elements) {
				const name = firstName(el);
				if (name) return name;
			}
			return null;
		case "ObjectPattern":
			for (const prop of node.properties) {
				const name = firstName(prop.type === "RestElement" ? prop.argument : prop.value);
				if (name) return name;
			}
			return null;
		case "AssignmentPattern":
			return firstName(node.left);
		case "RestElement":
			return firstName(node.argument);
		default:
			return null;
	}
}

function bindingName(parent: any): string | null {
	if (parent?.type === "VariableDeclarator") return firstName(parent.id);
	if (parent?.type === "AssignmentExpression") return firstName(parent.left);
	return null;
}

/** A non-computed key: `count` in `{ count: … }`, `this.count = …`, `count = …` (class field). */
function keyName(key: any, computed: unknown): string | null {
	if (computed || !key) return null;
	if (key.type === "Identifier") return key.name;
	if (key.type === "Literal" && typeof key.value === "string") return key.value;
	return null;
}

/** What a signal created by `node` is stored in, if it's a plain name. */
function signalTarget(parent: any, node: Node): string | null {
	switch (parent?.type) {
		case "VariableDeclarator":
			return parent.init === node && parent.id?.type === "Identifier" ? parent.id.name : null;
		case "AssignmentExpression":
			if (parent.right !== node || parent.operator !== "=") return null;
			if (parent.left?.type === "Identifier") return parent.left.name;
			if (parent.left?.type === "MemberExpression") return keyName(parent.left.property, parent.left.computed);
			return null;
		case "Property":
			return parent.value === node && parent.kind === "init" ? keyName(parent.key, parent.computed) : null;
		case "PropertyDefinition":
			return parent.value === node ? keyName(parent.key, parent.computed) : null;
		default:
			return null;
	}
}

/** `options`, `user.id`; whitespace collapsed, at most 40 characters. */
function depName(source: string): string {
	const text = source.trim().replace(/\s+/g, " ");
	return text.length > MAX_DEP_NAME ? `${text.slice(0, MAX_DEP_NAME - 1)}…` : text;
}

/**
 * The local names of what we rename, by import:
 * - `hooks`: `useState` & co. imported by their own name from a hooks module,
 * - `depHooks`: `useEffect` & co. from a hooks module, under any name,
 * - `factories`: `signal` & co. from `@preact/signals(-core)`, under any name,
 * - `namers`: `addHookName` (already wrapped calls are left alone).
 */
function imports(program: any) {
	const hooks = new Set<string>();
	const depHooks = new Set<string>();
	const factories = new Set<string>();
	const namers = new Set<string>(["addHookName"]);
	for (const node of program.body) {
		if (node.type !== "ImportDeclaration" || node.importKind === "type") continue;
		const source = node.source.value;
		for (const spec of node.specifiers) {
			if (spec.type !== "ImportSpecifier" || spec.importKind === "type") continue;
			const imported = spec.imported.name ?? spec.imported.value;
			const local = spec.local.name;
			if (HOOK_SOURCES.has(source)) {
				if (HOOKS.has(imported) && local === imported) hooks.add(imported);
				if (DEP_HOOKS.has(imported)) depHooks.add(local);
			}
			if (SIGNAL_SOURCES.has(source) && SIGNAL_FACTORIES.has(imported)) factories.add(local);
			if (source === "preact/devtools" && imported === "addHookName") namers.add(local);
		}
	}
	return { hooks, depHooks, factories, namers };
}

/** Every name a binding pattern declares: `{ a, b: [c] = [], ...d }` → a, c, d. */
function patternNames(node: any, out: Set<string>): void {
	if (!node) return;
	switch (node.type) {
		case "Identifier":
			out.add(node.name);
			break;
		case "ArrayPattern":
			for (const el of node.elements) patternNames(el, out);
			break;
		case "ObjectPattern":
			for (const prop of node.properties) patternNames(prop.type === "RestElement" ? prop.argument : prop.value, out);
			break;
		case "AssignmentPattern":
			patternNames(node.left, out);
			break;
		case "RestElement":
			patternNames(node.argument, out);
			break;
	}
}

const isFunction = (node: any) =>
	node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";

/** `var` declarations in a function body, which belong to the function: not inside nested functions. */
function varNames(node: any, out: Set<string>): void {
	if (!node || typeof node.type !== "string" || isFunction(node)) return;
	if (node.type === "VariableDeclaration" && node.kind === "var") {
		for (const d of node.declarations) patternNames(d.id, out);
	}
	for (const key in node) {
		if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
		const value = node[key];
		if (Array.isArray(value)) for (const child of value) varNames(child, out);
		else if (value && typeof value.type === "string") varNames(value, out);
	}
}

/** let, const, class and (in module code, block-scoped) function declarations in a statement list. */
function lexicalNames(statements: any[], out: Set<string>): void {
	for (const s of statements) {
		if (s.type === "VariableDeclaration" && s.kind !== "var") for (const d of s.declarations) patternNames(d.id, out);
		else if ((s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") && s.id) out.add(s.id.name);
	}
}

/**
 * The names a scope-creating node declares for its own scope, or null when
 * it creates none. The module scope isn't one: a top-level declaration
 * can't share a name with an import.
 */
function scopeNames(node: any): Set<string> | null {
	const names = new Set<string>();
	switch (node.type) {
		case "FunctionDeclaration":
		case "FunctionExpression":
		case "ArrowFunctionExpression":
			for (const param of node.params) patternNames(param.type === "TSParameterProperty" ? param.parameter : param, names);
			// A function declaration's name belongs to the enclosing scope.
			if (node.type === "FunctionExpression" && node.id) names.add(node.id.name);
			varNames(node.body, names);
			return names;
		case "ClassExpression":
			if (node.id) names.add(node.id.name);
			return names;
		case "BlockStatement":
		case "StaticBlock":
			lexicalNames(node.body, names);
			return names;
		case "SwitchStatement":
			for (const c of node.cases) lexicalNames(c.consequent, names);
			return names;
		case "ForStatement":
		case "ForInStatement":
		case "ForOfStatement": {
			const head = node.type === "ForStatement" ? node.init : node.left;
			if (head?.type === "VariableDeclaration" && head.kind !== "var") lexicalNames([head], names);
			return names;
		}
		case "CatchClause":
			patternNames(node.param, names);
			return names;
		default:
			return null;
	}
}

/** Walks the tree; `shadowed(name)` says whether an enclosing scope redeclares a module-level name. */
function walk(program: any, visit: (node: Node, parent: any, shadowed: (name: string) => boolean) => void): void {
	const scopes: Set<string>[] = [];
	const shadowed = (name: string) => scopes.some(s => s.has(name));
	const go = (node: any, parent: any) => {
		visit(node, parent, shadowed);
		const own = scopeNames(node);
		if (own) scopes.push(own);
		for (const key in node) {
			if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
			const value = node[key];
			if (Array.isArray(value)) {
				for (const child of value) {
					if (child && typeof child.type === "string") go(child, node);
				}
			} else if (value && typeof value.type === "string") {
				go(value, node);
			}
		}
		if (own) scopes.pop();
	};
	go(program, null);
}

/**
 * Names hooks, dependency arrays and signals in `code` (see the top of this
 * file); `options` picks which, and defaults to hooks only. `parse` returns
 * an ESTree program with `start`/`end` offsets (Vite's `this.parse`).
 * Returns null when there's nothing to name.
 */
export function transformHookNames(
	code: string,
	parse: (code: string) => unknown,
	options: NameOptions = { hooks: true },
): { code: string; map: ReturnType<MagicString["generateMap"]> } | null {
	const maybeHooks = (options.hooks || options.deps) && MAYBE_HOOKS.test(code);
	const maybeSignals = options.signals && MAYBE_SIGNALS.test(code);
	if (!maybeHooks && !maybeSignals) return null;
	let program: any;
	try {
		program = parse(code);
	} catch {
		return null;
	}
	if (!program || !Array.isArray(program.body)) return null;
	const { hooks, depHooks, factories, namers } = imports(program);
	if (!options.hooks) hooks.clear();
	if (!options.deps) depHooks.clear();
	if (!options.signals) factories.clear();
	if (hooks.size === 0 && depHooks.size === 0 && factories.size === 0) return null;

	const identifiers = new Set<string>();
	const calls: Array<{ start: number; end: number; name: string }> = [];
	const deps: Array<{ start: number; end: number; names: string[] }> = [];
	const signals: Array<{ at: number; text: string }> = [];
	walk(program, (node, parent, shadowed) => {
		if (node.type === "Identifier" || node.type === "JSXIdentifier") identifiers.add(node.name as string);
		if (node.type !== "CallExpression") return;
		const callee = node.callee as any;
		// Only calls to the imported binding: a parameter or local of the same
		// name is something else, and an extra argument would reach it.
		if (callee?.type !== "Identifier" || shadowed(callee.name)) return;
		const args = node.arguments as any[];

		if (hooks.has(callee.name)) {
			// Already wrapped (@preact/preset-vite's transform, or by hand).
			const wrapper = parent?.type === "CallExpression" && parent.callee?.type === "Identifier" ? parent.callee.name : null;
			if (!wrapper || !(namers.has(wrapper) || OURS.test(wrapper))) {
				// Unassigned calls get "": the devtools adapter hands names out by
				// position, so every call must pass one for the others to line up.
				calls.push({ start: node.start, end: node.end, name: bindingName(parent) ?? "" });
			}
		}

		if (depHooks.has(callee.name)) {
			// Only literal arrays; an already labelled one is a call.
			const list = args[1];
			if (
				list?.type === "ArrayExpression" &&
				list.elements.length > 0 &&
				list.elements.every((el: any) => el && el.type !== "SpreadElement")
			) {
				deps.push({
					start: list.start,
					end: list.end,
					names: list.elements.map((el: any) => depName(code.slice(el.start, el.end))),
				});
			}
		}

		if (factories.has(callee.name)) {
			// Options already passed (named or not), or not knowable.
			if (args.length > 1 || args.some(a => a.type === "SpreadElement")) return;
			const name = signalTarget(parent, node);
			if (!name) return;
			const option = `{ name: ${JSON.stringify(name)} }`;
			signals.push(
				args.length === 1
					? { at: args[0].end, text: `, ${option}` }
					: // Before the closing parenthesis.
						{ at: node.end - 1, text: `undefined, ${option}` },
			);
		}
	});
	if (calls.length === 0 && deps.length === 0 && signals.length === 0) return null;

	// Not a name the module already uses: as an identifier (escapes are
	// decoded by the parser) or anywhere in its text.
	const unused = (base: string) => {
		let name = base;
		for (let i = 1; identifiers.has(name) || code.includes(name); i++) name = `${base}${i}`;
		return name;
	};

	const s = new MagicString(code);
	const helperImports: string[] = [];
	if (calls.length) {
		const helper = unused(HELPER);
		for (const call of calls) {
			s.appendLeft(call.start, `${helper}(`);
			s.prependRight(call.end, `, ${JSON.stringify(call.name)})`);
		}
		helperImports.push(`import { addHookName as ${helper} } from "preact/devtools";\n`);
	}
	if (deps.length) {
		const helper = unused(DEPS_HELPER);
		for (const list of deps) {
			s.appendLeft(list.start, `${helper}(`);
			s.prependRight(list.end, `, ${JSON.stringify(list.names)})`);
		}
		helperImports.push(`import { nameDeps as ${helper} } from ${JSON.stringify(DEPS_MODULE)};\n`);
	}
	// After a `, "name")` that closes a wrapped hook call at the same offset:
	// `useSignal(__pdoHookName(useRef(), ""), { name: "x" })`.
	for (const signal of signals) s.appendRight(signal.at, signal.text);

	if (helperImports.length) {
		// After a hashbang and directives ("use client"), which must stay first.
		let at = code.startsWith("#!") ? code.indexOf("\n") + 1 || code.length : 0;
		for (const node of program.body) {
			if (node.type === "ExpressionStatement" && typeof node.directive === "string") at = node.end;
			else break;
		}
		const helperImport = helperImports.join("");
		if (at === 0) s.prepend(helperImport);
		else if (code[at - 1] === "\n") s.appendLeft(at, helperImport);
		else s.appendLeft(at, `\n${helperImport}`);
	}
	return { code: s.toString(), map: s.generateMap({ hires: "boundary" }) };
}
