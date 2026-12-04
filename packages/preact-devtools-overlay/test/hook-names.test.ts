import { parseAst } from "vite";
import { describe, expect, it } from "vitest";
import { depNames, nameDeps } from "../src/agent/deps";
import { transformHookNames } from "../src/hook-names";
import { preactDevtoolsOverlay } from "../src/vite";

const run = (code: string) => transformHookNames(code, parseAst)?.code ?? null;
const IMPORT = `import { addHookName as __pdoHookName } from "preact/devtools";\n`;

describe("transformHookNames()", () => {
	it("names useState, useReducer, useRef and useMemo after their variable", () => {
		const code = [
			`import { useState, useReducer, useRef, useMemo, useEffect } from "preact/hooks";`,
			`export function App() {`,
			`  const [count, setCount] = useState(0);`,
			`  const [{ items }, dispatch] = useReducer(r, null);`,
			`  const input = useRef(null);`,
			`  let total;`,
			`  total = useMemo(() => count * 2, [count]);`,
			`  useEffect(() => {}, []);`,
			`  useState(1);`,
			`}`,
		].join("\n");
		expect(run(code)).toBe(
			IMPORT +
				[
					`import { useState, useReducer, useRef, useMemo, useEffect } from "preact/hooks";`,
					`export function App() {`,
					`  const [count, setCount] = __pdoHookName(useState(0), "count");`,
					`  const [{ items }, dispatch] = __pdoHookName(useReducer(r, null), "items");`,
					`  const input = __pdoHookName(useRef(null), "input");`,
					`  let total;`,
					`  total = __pdoHookName(useMemo(() => count * 2, [count]), "total");`,
					`  useEffect(() => {}, []);`,
					`  __pdoHookName(useState(1), "");`,
					`}`,
				].join("\n"),
		);
	});

	it("accepts preact/compat and react imports", () => {
		expect(run(`import { useState } from "preact/compat";\nconst [a] = useState();`)).toContain(
			`__pdoHookName(useState(), "a")`,
		);
		expect(run(`import { useRef } from "react";\nconst b = useRef();`)).toContain(
			`__pdoHookName(useRef(), "b")`,
		);
	});

	it("leaves other files alone", () => {
		// Not imported from a hooks module.
		expect(run(`import { useState } from "./my-hooks";\nconst [a] = useState();`)).toBeNull();
		// Renamed on import.
		expect(run(`import { useState as s } from "preact/hooks";\nconst [a] = s();`)).toBeNull();
		// No hooks at all, or a syntax error.
		expect(run(`const a = 1;`)).toBeNull();
		expect(run(`import { useState } from "preact/hooks"; const [a] = useState(`)).toBeNull();
	});

	it("skips calls @preact/preset-vite already named", () => {
		const code = `import { addHookName } from "preact/devtools";\nimport { useState } from "preact/hooks";\nconst [a] = addHookName(useState(0), "a");`;
		expect(run(code)).toBeNull();
	});

	it("picks a helper name the module doesn't use", () => {
		const out = run(
			`import { useState } from "preact/hooks";\nconst __pdoHookName = 1;\nfunction f(__pdoHookName1) { const [a] = useState(); }`,
		)!;
		expect(out).toContain(`import { addHookName as __pdoHookName2 } from "preact/devtools";`);
		expect(out).toContain(`__pdoHookName2(useState(), "a")`);
		expect(() => parseAst(out)).not.toThrow();
	});

	it("leaves calls wrapped by an aliased addHookName alone", () => {
		expect(
			run(`import { addHookName as label } from "preact/devtools";\nimport { useState } from "preact/hooks";\nconst [a] = label(useState(0), "count");`),
		).toBeNull();
	});

	it("sees escaped identifiers when picking the helper name", () => {
		const out = run(`import { useState } from "preact/hooks";\nconst __pdoHookNam\\u0065 = 1;\nconst [a] = useState();`)!;
		expect(out).toContain(`import { addHookName as __pdoHookName1 }`);
		expect(() => parseAst(out)).not.toThrow();
	});

	it("keeps a hashbang first", () => {
		const out = run(`#!/usr/bin/env node\nimport { useState } from "preact/hooks";\nconst [a] = useState();`)!;
		expect(out.startsWith(`#!/usr/bin/env node\n${IMPORT}`)).toBe(true);
		expect(run(`#!/usr/bin/env node\n"use client";\nimport { useRef } from "preact/hooks";\nconst a = useRef();`)!).toMatch(
			/^#!\/usr\/bin\/env node\n"use client";\nimport \{ addHookName/,
		);
	});

	it("keeps directives first", () => {
		const out = run(`"use client";\nimport { useState } from "preact/hooks";\nconst [a] = useState();`)!;
		expect(out.startsWith(`"use client";\n${IMPORT}`)).toBe(true);
	});

	it("returns a source map", () => {
		const result = transformHookNames(
			`import { useState } from "preact/hooks";\nconst [a] = useState();`,
			parseAst,
		)!;
		expect(result.map.mappings).not.toBe("");
	});
});

describe("preactDevtoolsOverlay() hook names", () => {
	const transform = (options = {}) => {
		const plugin = preactDevtoolsOverlay(options).find(p => p.name === "preact-devtools-overlay:hook-names") as any;
		const ctx = { parse: parseAst };
		return (code: string, id: string) => plugin.transform.call(ctx, code, id)?.code ?? null;
	};
	const code = `import { useState } from "preact/hooks";\nconst [a] = useState();`;

	it("runs after prefresh, in a plugin of its own", () => {
		const plugins = preactDevtoolsOverlay();
		expect(plugins.map(p => [p.name, p.enforce])).toEqual([
			["preact-devtools-overlay", undefined],
			["preact-devtools-overlay:hook-names", "post"],
		]);
		// Hook-level "post" would run after import analysis.
		expect(typeof plugins[1].transform).toBe("function");
		expect((preactDevtoolsOverlay({ apply: "build" })[1] as any).apply({}, { command: "serve" })).toBe(false);
	});

	it("names hooks in the app's own modules", () => {
		const t = transform();
		expect(t(code, "/app/src/main.tsx")).toContain(`__pdoHookName(useState(), "a")`);
		expect(t(code, "/app/src/main.tsx?v=123")).toContain(`__pdoHookName`);
		expect(t(code, "/app/node_modules/lib/index.js")).toBeNull();
		expect(t(code, "\0virtual:thing.js")).toBeNull();
		expect(t(code, "/app/src/style.css")).toBeNull();
	});

	it("can be turned off", () => {
		expect(transform({ hookNames: false })(code, "/app/src/main.tsx")).toBeNull();
		expect(preactDevtoolsOverlay({ hookNames: false, signalNames: false }).map(p => p.name)).toEqual([
			"preact-devtools-overlay",
		]);
	});

	it("pre-bundles preact/devtools for the injected import", () => {
		const plugin = preactDevtoolsOverlay({ signals: false })[0] as any;
		const config = plugin.config({ root: "/nowhere" }, { command: "serve", mode: "development" });
		expect(config.optimizeDeps.include).toContain("preact/devtools");
	});
});

describe("transformHookNames() signals", () => {
	const run = (code: string) => transformHookNames(code, parseAst, { signals: true })?.code ?? null;

	it("passes the variable name as the signal's name option", () => {
		const code = [
			`import { signal, computed, useSignal, useComputed } from "@preact/signals";`,
			`const query = signal("");`,
			`const total = computed(() => query.value.length);`,
			`export function App() {`,
			`  const x = useSignal(0);`,
			`  const empty = useSignal();`,
			`  const doubled = useComputed(() => x.value * 2);`,
			`}`,
		].join("\n");
		expect(run(code)).toBe(
			[
				`import { signal, computed, useSignal, useComputed } from "@preact/signals";`,
				`const query = signal("", { name: "query" });`,
				`const total = computed(() => query.value.length, { name: "total" });`,
				`export function App() {`,
				`  const x = useSignal(0, { name: "x" });`,
				`  const empty = useSignal(undefined, { name: "empty" });`,
				`  const doubled = useComputed(() => x.value * 2, { name: "doubled" });`,
				`}`,
			].join("\n"),
		);
	});

	it("accepts @preact/signals-core and aliased imports", () => {
		expect(run(`import { signal as s } from "@preact/signals-core";\nconst count = s(0);`)).toContain(
			`const count = s(0, { name: "count" });`,
		);
		expect(run(`import { computed as c } from "@preact/signals";\nlet sum;\nsum = c(() => 1);`)).toContain(
			`sum = c(() => 1, { name: "sum" });`,
		);
	});

	it("names object properties, member assignments and class fields", () => {
		const out = run(
			[
				`import { signal } from "@preact/signals";`,
				`const store = { todos: signal([]), "filter": signal("all") };`,
				`this.count = signal(0);`,
				`class Model { selected = signal(null); }`,
			].join("\n"),
		)!;
		expect(out).toContain(`todos: signal([], { name: "todos" })`);
		expect(out).toContain(`"filter": signal("all", { name: "filter" })`);
		expect(out).toContain(`this.count = signal(0, { name: "count" });`);
		expect(out).toContain(`selected = signal(null, { name: "selected" });`);
		expect(() => parseAst(out)).not.toThrow();
	});

	it("leaves calls with options, without a name, or from elsewhere alone", () => {
		// Options already passed.
		expect(run(`import { signal } from "@preact/signals";\nconst a = signal(0, { watched() {} });`)).toBeNull();
		expect(run(`import { signal } from "@preact/signals";\nconst a = signal(...args);`)).toBeNull();
		// Not assigned to a plain name.
		expect(
			run(
				`import { signal } from "@preact/signals";\nlist.push(signal(0));\nconst [a] = [signal(1)];\nconst { b } = signal(2);\nobj[k] = signal(3);\nx += signal(4);`,
			),
		).toBeNull();
		// Not from @preact/signals.
		expect(run(`import { signal } from "./signal";\nconst a = signal(0);`)).toBeNull();
		expect(run(`import type { signal } from "@preact/signals";\nconst a = signal(0);`)).toBeNull();
		// Not a signal.
		expect(run(`import { effect } from "@preact/signals";\nconst dispose = effect(() => {});`)).toBeNull();
	});

	it("is off unless asked for", () => {
		expect(transformHookNames(`import { signal } from "@preact/signals";\nconst a = signal(0);`, parseAst)).toBeNull();
	});

	it("composes with hook names at the same offset", () => {
		const out = transformHookNames(
			`import { useRef } from "preact/hooks";\nimport { useSignal } from "@preact/signals";\nconst a = useSignal(useRef());`,
			parseAst,
			{ hooks: true, signals: true },
		)!.code;
		expect(out).toContain(`const a = useSignal(__pdoHookName(useRef(), ""), { name: "a" });`);
	});
});

describe("transformHookNames() scopes", () => {
	const all = { hooks: true, deps: true, signals: true };
	const run = (code: string) => transformHookNames(code, parseAst, all)?.code ?? null;
	const SIGNALS = `import { signal } from "@preact/signals";\n`;
	const HOOKS = `import { useState, useEffect } from "preact/hooks";\n`;

	it("leaves calls to a parameter that shadows the import alone", () => {
		// The second argument would reach the caller's callback.
		const code = `${SIGNALS}export function run(signal) {\n  const result = signal(42);\n  return result;\n}`;
		expect(run(code)).toBeNull();
	});

	it("leaves calls to every kind of shadowing binding alone", () => {
		const shadowed = [
			// Destructured and defaulted parameters, arrow functions.
			`const f = ({ signal }) => { const a = signal(1); };`,
			`const f = ([signal] = []) => { const a = signal(1); };`,
			`const f = (...signal) => { const a = signal(1); };`,
			// Block-scoped declarations.
			`{ const signal = make; const a = signal(1); }`,
			`if (x) { let signal = make; const a = signal(1); }`,
			`{ function signal() {} const a = signal(1); }`,
			`{ class signal {} const a = signal(1); }`,
			// var, hoisted to the function, declared after the call.
			`function f() { const a = signal(1); if (x) { var signal = make; } }`,
			// A named function expression's own name, and a class expression's.
			`const f = function signal() { const a = signal(1); };`,
			`const C = class signal { m() { const a = signal(1); } };`,
			// catch, for, for-of and switch bindings.
			`try {} catch (signal) { const a = signal(1); }`,
			`for (let signal = make; ; ) { const a = signal(1); }`,
			`for (const signal of list) { const a = signal(1); }`,
			`switch (x) { case 1: const signal = make; const a = signal(1); }`,
			// Shadowed in an enclosing scope, called from a closure.
			`function f(signal) { return () => { const a = signal(1); }; }`,
		];
		for (const body of shadowed) expect(run(SIGNALS + body), body).toBeNull();
	});

	it("still names calls outside the shadowing scope", () => {
		const out = run(`${SIGNALS}function f(signal) { const a = signal(1); }\nconst b = signal(2);\n{ const signal = make; }\nconst c = signal(3);`)!;
		expect(out).toContain(`const a = signal(1);`);
		expect(out).toContain(`const b = signal(2, { name: "b" });`);
		expect(out).toContain(`const c = signal(3, { name: "c" });`);
	});

	it("doesn't count a parameter's default value as shadowing", () => {
		const out = run(`${SIGNALS}function f(make = () => signal(0)) { const a = signal(1); }`)!;
		expect(out).toContain(`const a = signal(1, { name: "a" });`);
	});

	it("leaves shadowed hooks and dependency arrays alone too", () => {
		const code = `${HOOKS}function f(useState, useEffect) {\n  const [a] = useState(0);\n  useEffect(() => {}, [a]);\n}`;
		expect(run(code)).toBeNull();
	});
});

describe("transformHookNames() deps", () => {
	const DEPS_IMPORT = `import { nameDeps as __pdoDeps } from "/@preact-devtools-overlay/deps.js";\n`;
	const run = (code: string) => transformHookNames(code, parseAst, { deps: true })?.code ?? null;

	it("labels array-literal deps with their source text", () => {
		const code = [
			`import { useEffect, useLayoutEffect, useMemo, useCallback } from "preact/hooks";`,
			`export function App({ options, user }) {`,
			`  useEffect(() => {}, [options, user.id]);`,
			`  useLayoutEffect(() => {}, [ user?.name ]);`,
			`  const total = useMemo(() => 1, [options.items.length]);`,
			`  const onClick = useCallback(() => {}, []);`,
			`  useEffect(() => {});`,
			`}`,
		].join("\n");
		expect(run(code)).toBe(
			DEPS_IMPORT +
				[
					`import { useEffect, useLayoutEffect, useMemo, useCallback } from "preact/hooks";`,
					`export function App({ options, user }) {`,
					`  useEffect(() => {}, __pdoDeps([options, user.id], ["options","user.id"]));`,
					`  useLayoutEffect(() => {}, __pdoDeps([ user?.name ], ["user?.name"]));`,
					`  const total = useMemo(() => 1, __pdoDeps([options.items.length], ["options.items.length"]));`,
					`  const onClick = useCallback(() => {}, []);`,
					`  useEffect(() => {});`,
					`}`,
				].join("\n"),
		);
	});

	it("accepts preact/compat, react and aliased imports", () => {
		expect(run(`import { useEffect as ue } from "preact/compat";\nue(f, [a]);`)).toContain(`ue(f, __pdoDeps([a], ["a"]));`);
		expect(run(`import { useMemo } from "react";\nuseMemo(f, [a]);`)).toContain(`useMemo(f, __pdoDeps([a], ["a"]));`);
	});

	it("collapses whitespace and caps names at 40 characters", () => {
		const out = run(
			`import { useEffect } from "preact/hooks";\nuseEffect(f, [\n  a +\n    b,\n  someObject.withAVeryLongPropertyName.andAnotherOne.value,\n]);`,
		)!;
		expect(out).toContain(`["a + b","someObject.withAVeryLongPropertyName.an…"]`);
		expect(() => parseAst(out)).not.toThrow();
	});

	it("leaves non-literal, spread and already labelled deps alone", () => {
		expect(run(`import { useEffect } from "preact/hooks";\nuseEffect(f, deps);`)).toBeNull();
		expect(run(`import { useEffect } from "preact/hooks";\nuseEffect(f, [a, ...rest]);`)).toBeNull();
		expect(run(`import { useEffect } from "preact/hooks";\nuseEffect(f, [a, , b]);`)).toBeNull();
		expect(run(`import { useEffect } from "./hooks";\nuseEffect(f, [a]);`)).toBeNull();
		const once = run(`import { useEffect } from "preact/hooks";\nuseEffect(f, [a]);`)!;
		expect(run(once)).toBeNull();
	});

	it("composes with hook names", () => {
		const out = transformHookNames(
			`import { useMemo } from "preact/hooks";\nconst total = useMemo(() => a * 2, [a]);`,
			parseAst,
			{ hooks: true, deps: true },
		)!.code;
		expect(out).toBe(
			`import { addHookName as __pdoHookName } from "preact/devtools";\n` +
				DEPS_IMPORT +
				`import { useMemo } from "preact/hooks";\nconst total = __pdoHookName(useMemo(() => a * 2, __pdoDeps([a], ["a"])), "total");`,
		);
	});

	it("picks a helper name the module doesn't use", () => {
		const out = run(`import { useEffect } from "preact/hooks";\nconst __pdoDeps = 1;\nuseEffect(f, [a]);`)!;
		expect(out).toContain(`import { nameDeps as __pdoDeps1 }`);
		expect(out).toContain(`__pdoDeps1([a], ["a"])`);
	});
});

describe("nameDeps() / depNames()", () => {
	it("attaches the names without changing the array", () => {
		const deps = [1, "x"];
		expect(nameDeps(deps, ["a", `"x"`])).toBe(deps);
		expect(depNames(deps)).toEqual(["a", `"x"`]);
		expect(Object.keys(deps)).toEqual(["0", "1"]);
		expect(JSON.stringify(deps)).toBe(`[1,"x"]`);
		// Through the global symbol registry, so it works across bundles.
		expect((deps as any)[Symbol.for("preact-devtools-overlay.deps")]).toEqual(["a", `"x"`]);
	});

	it("returns undefined for unlabelled or non-array deps", () => {
		expect(depNames([1])).toBeUndefined();
		expect(depNames(undefined)).toBeUndefined();
		expect(depNames("x")).toBeUndefined();
		const frozen = Object.freeze([1]);
		expect(nameDeps(frozen, ["a"])).toBe(frozen);
		expect(depNames(frozen)).toBeUndefined();
	});
});

describe("preactDevtoolsOverlay() signal and deps names", () => {
	const transform = (options = {}) => {
		const plugin = preactDevtoolsOverlay(options).find(p => p.name === "preact-devtools-overlay:hook-names") as any;
		const ctx = { parse: parseAst };
		return (code: string, id: string) => plugin.transform.call(ctx, code, id)?.code ?? null;
	};
	const signals = `import { signal } from "@preact/signals";\nconst query = signal("");`;
	const deps = `import { useEffect } from "preact/hooks";\nuseEffect(f, [a]);`;

	it("names signals and deps by default, in the app's own modules", () => {
		const t = transform();
		expect(t(signals, "/app/src/store.ts")).toContain(`signal("", { name: "query" })`);
		expect(t(signals, "/app/node_modules/lib/index.js")).toBeNull();
		expect(t(deps, "/app/src/main.tsx")).toContain(`__pdoDeps([a], ["a"])`);
	});

	it("turns signal names off with signalNames: false, deps with hookNames: false", () => {
		expect(transform({ signalNames: false })(signals, "/app/src/store.ts")).toBeNull();
		const t = transform({ hookNames: false });
		expect(t(deps, "/app/src/main.tsx")).toBeNull();
		expect(t(signals, "/app/src/store.ts")).toContain(`{ name: "query" }`);
	});

	it("resolves the deps helper to dist/deps.js", () => {
		const id = "/@preact-devtools-overlay/deps.js";
		expect((preactDevtoolsOverlay()[0] as any).resolveId(id)).toMatch(/[\\/]deps\.js$/);
		expect((preactDevtoolsOverlay({ hookNames: false })[0] as any).resolveId(id)).toBeUndefined();
	});
});
