// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { trackRoots } from "../src/agent/dom";
import { nameDeps } from "../src/agent/deps";

/** Like agent-api.test.ts: client first, then Preact (once per file). */
async function load() {
	const client = await import("../src/client");
	await import("preact/debug");
	const signalsDebug = await import("@preact/signals-debug");
	client.configureSignalsDebug(signalsDebug.setDebugOptions as any, { consoleLogging: false });
	const preact = await import("preact");
	const hooks = await import("preact/hooks");
	const signals = await import("@preact/signals");
	expect(client.trackSignals(signals.Signal, signals.effect, signals.computed)).toBe(true);
	const api = window.__PREACT_DEVTOOLS_OVERLAY__!.api!;
	return { client, preact, hooks, signals, api };
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe("agent diagnostics", () => {
	let container: HTMLElement;
	let env: Awaited<ReturnType<typeof load>>;

	beforeAll(async () => {
		env = await load();
	});
	beforeEach(() => {
		container = document.createElement("div");
		document.body.append(container);
	});
	afterEach(() => {
		env.preact.render(null, container);
		container.remove();
	});

	it("records actual layout and passive callbacks through replacement and unmount", async () => {
		const { preact, hooks, api } = env;
		const calls: string[] = [];
		function Watched({ n }: { n: number }) {
			function observe(label: string) {
				calls.push(label + " setup");
				return () => { calls.push(label + " cleanup"); };
			}
			hooks.useLayoutEffect(() => observe("useLayoutEffect[0]"), [n]);
			hooks.useEffect(() => observe("useEffect[1]"), [n]);
			return null;
		}
		const since = api.mark();
		const log = () => (api.getEffects({ since, target: "Watched" }) as any[]).map(r => r.hook + " " + r.phase);
		preact.render(preact.h(Watched, { n: 1 }), container);
		expect(log()).toEqual(["useLayoutEffect[0] setup"]);
		await vi.waitFor(() => expect(calls).toHaveLength(2));
		preact.render(preact.h(Watched, { n: 1 }), container);
		expect(log()).toEqual(calls);
		preact.render(preact.h(Watched, { n: 2 }), container);
		await vi.waitFor(() => expect(calls).toHaveLength(6));
		preact.render(null, container);
		// Preact 11 defers passive unmount cleanup until after paint.
		await vi.waitFor(() => expect(calls).toHaveLength(8));
		expect(log()).toEqual(calls);
		expect(api.getEffects({ since, target: "Other" })).toEqual([]);
		expect(api.getEffects({ since, last: 1, format: "text" })).toContain("cleanup");
		expect(api.getEffects({ since: api.mark() })).toEqual([]);
	});

	it("measures synchronous DOM records, including child changes, with separate quiet renders", () => {
		const { preact, api } = env;
		const { h, render } = preact;
		function Label({ n }: { n: number }) {
			return h("span", { title: String(n) }, String(n));
		}
		function Frame({ n }: { n: number }) {
			return h("div", null, h(Label, { n }), h(Label, { n: 0 }), n ? h("i", null) : null);
		}
		render(h(Frame, { n: 0 }), container);
		const since = api.mark();
		render(h(Frame, { n: 1 }), container);
		render(h(Frame, { n: 1 }), container);
		const rows = api.getRenders({ since, target: "Frame" }) as any[];
		expect(rows.map(r => r.mutations)).toEqual([
			{ text: 1, attributes: 1, children: 1 },
			{ text: 0, attributes: 0, children: 0 },
		]);
		const children = api.getRenders({ since, target: "Label" }) as any[];
		expect(children[0].mutations).toEqual({ text: 1, attributes: 1, children: 0 });
		expect(children[1].mutations).toEqual({ text: 0, attributes: 0, children: 0 });
		expect(api.getRenders({ since, format: "summary" })).toContain("1 with no observed DOM mutations");
	});

	it.each([2, 257])("ignores one server text node split into %i matching VNodes", count => {
		const { preact, api } = env;
		const text = "x".repeat(count);
		container.innerHTML = "<p>" + text + "</p>";
		expect(container.firstChild!.childNodes).toHaveLength(1);
		const since = api.mark();
		preact.hydrate(preact.h("p", null, ...Array(count).fill("x")), container);
		expect(container.firstChild!.childNodes).toHaveLength(count);
		expect(container.textContent).toBe(text);
		expect(api.getRootIssues({ since })).toEqual([]);
	});

	it("reports changed text within the shared prefix even when hydration splits the server node", () => {
		const { preact, api } = env;
		container.innerHTML = "<p>" + "x".repeat(257) + "</p>";
		const since = api.mark();
		preact.hydrate(preact.h("p", null, "y", ...Array(256).fill("x")), container);
		expect(api.getRootIssues({ since })).toMatchObject([{ kind: "hydration", detail: expect.stringContaining('rendered "y') }]);
	});

	it("shows the initial text difference and ignores matching markup", () => {
		const { preact, api } = env;
		const since = api.mark();
		container.innerHTML = "<p>server</p>";
		preact.hydrate(preact.h("p", null, "client"), container);
		expect(api.getProblems({ since })).toContainEqual(expect.objectContaining({
			kind: "hydration", detail: 'Existing "server" → rendered "client"',
		}));
		const other = document.createElement("div");
		other.innerHTML = "<p>same</p>";
		const later = api.mark();
		preact.hydrate(preact.h("p", null, "same"), other);
		expect(api.getRootIssues({ since: later })).toEqual([]);
		preact.render(null, other);
	});

	it("retains preact/debug and shows a single structured mismatch with the owner", () => {
		const { preact, api } = env;
		const since = api.mark();
		const error = vi.spyOn(console, "error");
		try {
			function Greeting() { return preact.h("p", null, "client"); }
			container.innerHTML = "<strong>server</strong>";
			preact.hydrate(preact.h(Greeting, null), container);
			expect(error).toHaveBeenCalledOnce();
			const reports = api.getProblems({ since }) as any[];
			expect(reports.filter(r => r.severity !== "info")).toEqual([expect.objectContaining({
				kind: "hydration", title: expect.stringContaining("Greeting"), detail: "Expected <p>, found strong",
			})]);
		} finally {
			error.mockRestore();
		}
	});

	it("only warns for different copies sharing a live root, even at the same version", () => {
		const report = vi.fn();
		const check = trackRoots(report);
		const a = {}, b = {}, other = {};
		check(container, {}, a, "10");
		check(other, {}, b, "11");
		check(container, {}, a, "10");
		check(container, null, a, "10");
		check(container, {}, b, "11");
		expect(report).not.toHaveBeenCalled();
		check(container, {}, a, "11");
		expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "runtime-conflict" }));
	});

	it("collapses a render loop and explains it: effect, unstable dependency, state it sets", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		let runs = 0;
		function Results() {
			const [list, setList] = hooks.useState<string[]>([]);
			const options = { caseSensitive: false };
			hooks.useEffect(
				() => {
					// A loop that stops by itself, so the test ends.
					if (runs++ < 25) setList(["a"]);
				},
				nameDeps([options], ["options"]),
			);
			return h("ul", null, list.map(x => h("li", { key: x }, x)));
		}
		const mark = api.mark();
		preact.render(h(Results, null), container);
		await vi.waitFor(() => expect(runs).toBeGreaterThan(25), { timeout: 5000 });
		await wait(50);

		const rows = api.getRenders({ since: mark, target: "Results" }) as any[];
		// Mount, the first real change, then one collapsed entry for the loop.
		expect(rows.length).toBeLessThanOrEqual(3);
		const loop = rows[rows.length - 1];
		expect(loop.repeat).toBeGreaterThanOrEqual(20);
		expect(loop.cause).toMatchObject({ effect: "useEffect[1]", name: "Results", self: true });
		expect(loop.effects[0].deps[0].key).toBe("options");

		const text = api.getRenders({ since: mark, target: "Results", format: "text" }) as string;
		expect(text).toMatch(/×\d+ \(commits \d+–\d+ in [\d.]+m?s, (identical|values vary)\) ← set by its own useEffect\[1\]/);
		expect(text).toContain("scheduled useEffect[1] (deps changed: options: new object, same value)");

		const problems = api.getProblems({ since: mark, format: "text" }) as string;
		expect(problems).toMatch(/\[error\] Render loop: Results #\d+ rendered \d+×/);
		expect(problems).toContain(
			"The state is set by its own useEffect[1], which re-runs every render because options is a new object each render (same value).",
		);
		// The cause is stated: no why_did_render to send the agent to.
		expect(problems).not.toContain("next:");

		// Counts after a cursor exclude the repeats before it.
		const later = api.mark();
		expect(api.getRenders({ since: later, target: "Results" })).toEqual([]);
		expect(api.getProblems({ since: later })).toEqual([]);
	});

	it("reports effects that re-run on a new function every render", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		let rerender!: () => void;
		function Search({ onChange }: { onChange: () => void }) {
			hooks.useEffect(() => {}, nameDeps([onChange], ["onChange"]));
			return null;
		}
		function Parent() {
			const [, set] = hooks.useState(0);
			rerender = () => set(n => n + 1);
			return h(Search, { onChange: () => {} });
		}
		const mark = api.mark();
		preact.render(h(Parent, null), container);
		for (let i = 0; i < 3; i++) {
			rerender();
			await wait(10);
		}
		const problems = api.getProblems({ since: mark }) as any[];
		const p = problems.find(x => x.kind === "unstable-deps");
		expect(p.title).toMatch(/useEffect\[0\] in Search #\d+ re-ran 3× because onChange is a new function on every render/);
	});

	it("flags index keys on a list that keeps stale local state", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		let toggle!: () => void;
		function Row({ label }: { label: string }) {
			const [selected] = hooks.useState(false);
			return h("li", null, selected ? "✓" : "", label);
		}
		function List() {
			const [items, setItems] = hooks.useState(["apple", "banana", "cherry"]);
			toggle = () => setItems(["cherry"]);
			return h("ul", null, items.map((x, i) => h(Row, { key: i, label: x })));
		}
		const mark = api.mark();
		preact.render(h(List, null), container);
		toggle();
		await wait(20);
		const row = (api.getRenders({ since: mark, target: "Row" }) as any[]).find(r => r.indexKey !== undefined);
		expect(row.indexKey).toBe(0);
		const problems = api.getProblems({ since: mark, format: "text" }) as string;
		expect(problems).toContain("Row is keyed by its index and keeps its local state when the list changes (1 item affected)");
		expect(problems).toMatch(/Row #\d+ \(key 0\): label: "apple" → "cherry"/);
	});

	it("records render errors with the component and its owner path", async () => {
		const { preact, api } = env;
		const { h } = preact;
		// No error boundary: preact/debug rethrows caught errors asynchronously.
		function Boundary({ children }: { children?: any }) {
			return children;
		}
		function Badge({ user }: { user: { name: string } | null }) {
			return h("span", null, user!.name);
		}
		const mark = api.mark();
		expect(() => preact.render(h(Boundary, null, h(Badge, { user: null })), container)).toThrow(TypeError);
		const errors = (api.getErrors({ since: mark }) as any[]).filter(e => e.kind === "render");
		expect(errors[0]).toMatchObject({
			kind: "render",
			component: { name: "Badge", path: "Boundary > Badge" },
		});
		expect(errors[0].message).toMatch(/^TypeError: /);
		const text = api.getErrors({ since: mark, format: "text" }) as string;
		expect(text).toMatch(/\[\d+\] Render error in Badge \(Boundary > Badge\): TypeError/);
		const problems = (api.getProblems({ since: mark }) as any[]).filter(p => p.severity === "error");
		expect(problems[0]).toMatchObject({ kind: "error", target: { name: "Badge" } });
	});

	it("attributes errors thrown by event handlers to the element and component", async () => {
		const { preact, api } = env;
		const { h } = preact;
		function Add() {
			return h(
				"button",
				{
					"data-testid": "add",
					onClick: () => {
						throw new Error("no price");
					},
				},
				"Add",
			);
		}
		preact.render(h(Add, null), container);
		const mark = api.mark();
		// jsdom reports listener errors on window, like browsers do.
		const onError = (e: ErrorEvent) => e.preventDefault();
		window.addEventListener("error", onError);
		try {
			const report = (await api.interact({ action: "click", target: "text=Add" }, { format: "text" })) as string;
			expect(report).toMatch(/^Clicked <button data-testid="add">/);
			expect(report).toMatch(/Event handler error in "click" handler on <button data-testid="add"> in Add #\d+.*: Error: no price/);
			// Listed once, with its stack, under Errors; not again under Problems.
			expect(report.split("no price")).toHaveLength(2);
			expect(report).toContain("Problems since:\nNo other problems (the error is listed above).");
		} finally {
			window.removeEventListener("error", onError);
		}
		// Library frames (Preact, jsdom) only on request.
		const short = api.getErrors({ since: mark, format: "text" }) as string;
		const full = api.getErrors({ since: mark, format: "text", libraryFrames: true }) as string;
		expect(short).toMatch(/\(\d+ library frames? left out: get_errors with libraryFrames\)/);
		expect(short).not.toContain("node_modules");
		expect(full).toContain("node_modules");
		const problem = (api.getProblems({ since: mark }) as any[]).find(p => p.kind === "error");
		expect(problem).not.toHaveProperty("next");
		expect(problem.detail).not.toContain("node_modules");
		const errors = api.getErrors({ since: mark }) as any[];
		expect(errors[0]).toMatchObject({ kind: "event-handler", event: "click", component: { name: "Add" } });
	});

	it("records console.error and console.warn, but not its own output", () => {
		const { api } = env;
		const mark = api.mark();
		const spy = vi.spyOn(console, "error");
		try {
			console.error("Something %s happened", "bad", { code: 1 });
			console.error("[preact-devtools-overlay] internal");
			console.error("Something %s happened", "bad", { code: 1 });
		} finally {
			spy.mockRestore();
		}
		const errors = api.getErrors({ since: mark }) as any[];
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatchObject({ kind: "console.error", message: 'Something bad happened {"code":1}', count: 2 });
	});

	it("types into inputs one character at a time", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		const seen: string[] = [];
		function Field() {
			const [value, setValue] = hooks.useState("");
			return h("input", {
				"data-testid": "q",
				value,
				onInput: (e: any) => {
					seen.push(e.currentTarget.value);
					setValue(e.currentTarget.value);
				},
			});
		}
		preact.render(h(Field, null), container);
		const report = (await api.interact([{ action: "type", target: "[data-testid=q]", text: "abc" }], { format: "text" })) as string;
		expect(seen).toEqual(["a", "ab", "abc"]);
		expect(report).toContain('Typed "abc" into <input data-testid="q">');
		expect(report).toMatch(/Field #\d+: 3 renders \(hooks 3[;)]/);
		await expect(api.interact({ action: "click", target: "#nope" })).rejects.toThrow('No element matches "#nope"');
		await expect(
			api.interact([{ action: "type", target: "[data-testid=q]", text: "x" }, { action: "click", target: "#nope" }]),
		).rejects.toThrow(/^Step 2 failed: No element matches "#nope" \(after: Typed "x" into/);
	});

	it("flags a signal created in render on the first render, and not ones kept in hooks or fields", async () => {
		const { preact, hooks, signals, api } = env;
		const { h } = preact;
		const shared = signals.signal("x", { name: "shared" });
		function ClickCounter() {
			const clicks = signals.signal(0, { name: "clicks" });
			return h("button", { onClick: () => clicks.value++ }, clicks);
		}
		function Fine() {
			const count = signals.useSignal(0);
			const double = signals.useComputed(() => count.value * 2);
			const store = hooks.useMemo(() => ({ items: { list: signals.signal([], { name: "storeList" }) } }), []);
			const ref = hooks.useRef(signals.signal(1, { name: "inRef" }));
			void store;
			void ref;
			return h("div", null, h("input", { value: shared }), double, h("p", { title: count }, count));
		}
		class Klass extends preact.Component {
			total = signals.signal(0, { name: "total" });
			render() {
				return h("p", null, this.total);
			}
		}
		const mark = api.mark();
		preact.render(h("div", null, h(ClickCounter, null), h(Fine, null), h(Klass, null)), container);
		await wait(20);
		const leaks = (api.getLeaks() as any[]).filter(l => l.problem === "created-in-render");
		expect(leaks.map(l => `${l.owner.name}: ${l.names.join(",")}`)).toEqual(["ClickCounter: clicks"]);
		const problem = (api.getProblems({ since: mark }) as any[]).find(p => p.kind === "leak");
		expect(problem.title).toBe("ClickCounter: 1 signal created in render and kept nowhere (a new one every render or mount)");
		expect(problem.detail).toContain("Create it once: useSignal() or useComputed()");
		preact.render(null, container);
	});

	it("shows one component's problems, renders, remounts and leaks; collapses list rows; reads lists", async () => {
		const { preact, hooks, signals, api } = env;
		const { h } = preact;
		const tick = signals.signal(0);
		function Row({ n }: { n: number }) {
			const [on] = hooks.useState(false);
			return h("li", null, `${n}${on ? "!" : ""}`);
		}
		function Board() {
			const [rows, setRows] = hooks.useState([1, 2, 3, 4, 5, 6, 7, 8]);
			void tick.value;
			const options = { dense: true };
			hooks.useEffect(() => {}, [options]);
			return h(
				"div",
				null,
				h("button", { onClick: () => setRows(rows.slice(1)) }, "Drop"),
				h("ul", { class: "rows" }, rows.map(n => h(Row, { key: n, n }))),
			);
		}
		const mark = api.mark();
		preact.render(h(Board, null), container);
		const report = (await api.interact({ action: "click", target: "text=Drop" }, { format: "text" })) as string;
		expect(report).toContain("\nLists: ul.rows: 8 → 7 items");
		// The whole page, after what the action caused (other tests may have left problems behind).
		expect(report).toMatch(/\nWhole page: (no other current problems\.|\d+ other current problems?, from before:\n- \[)/);
		expect(report.slice(report.indexOf("Whole page:"))).not.toMatch(/\n {4}at /);
		tick.value++;
		await wait(20);

		const focus = api.getProblems({ component: "Board", since: mark, format: "text" }) as string;
		expect(focus).toMatch(/useEffect\[1\] in Board #\d+ re-ran \d+× because dep\[0\] is a new object/);
		expect(focus).toMatch(/\nLast renders of Board, and why:\n/);
		expect(focus).not.toContain("Row #");
		const quiet = api.getProblems({ component: "Row", since: mark, format: "text" }) as string;
		expect(quiet).toMatch(/^No problems involve Row\.\n\nLast renders of Row, and why:/);
		expect(() => api.getProblems({ component: "Nope" })).toThrow('No component found for "Nope"');
		const json = api.getProblems({ component: "Board" }) as any;
		expect(Object.keys(json)).toEqual(["problems", "renders", "remounts", "leaks"]);

		const tree = api.getTree({ root: "Board", format: "text" }) as string;
		expect(tree).toMatch(/Row #\d+ \[key="2"\]\n\s+Row #\d+ \[key="3"\]\n\s+… 5 more Row rows \(#\d+ key="4" … #\d+ key="8"\): get_tree root=#id for one/);

		const inspected = api.inspect("Board", { format: "text" }) as string;
		expect(inspected).toMatch(/^Board #\d+ \(function\)/);
		expect(inspected).toMatch(/\nhooks:\n  \[0\] useState: \[2,3,4,5,6,7,8\]/);
		preact.render(null, container);
	});

	it("says which signals a remounting subtree creates on every mount", async () => {
		const { preact, signals, api } = env;
		const { h } = preact;
		const tick = signals.signal(0);
		function ClickCounter() {
			// The bug a remount hides: a new signal on every render.
			const clicks = signals.signal(0, { name: "clicks" });
			return h("button", { onClick: () => clicks.value++ }, clicks);
		}
		function Dashboard() {
			const seconds = tick.value;
			// A component type created during render: replaced on every render.
			const Panel = ({ children }: { children: any }) => h("section", null, children);
			return h("main", null, h("p", null, seconds), h(Panel, null, h(ClickCounter, null)));
		}
		preact.render(h(Dashboard, null), container);
		for (let i = 1; i <= 4; i++) {
			tick.value = i;
			await wait(20);
		}
		const remount = (api.getProblems() as any[]).find(p => p.kind === "remount" && /^Panel /.test(p.title));
		expect(remount).toBeDefined();
		expect(remount.detail).toMatch(
			/ClickCounter: [5-9] mounts created [5-9] signals \(clicks\) on their first render: that state starts over with each mount\. It would also hide a signal\(\) created in render/,
		);
		expect(remount).not.toHaveProperty("next");
		preact.render(null, container);
	});

	it("reports duplicate keys once, on the commit and interact step that made them", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		function Notes() {
			const [notes, setNotes] = hooks.useState([
				{ id: 1, text: "a" },
				{ id: 2, text: "b" },
				{ id: 3, text: "c" },
			]);
			const [draft, setDraft] = hooks.useState("");
			return h(
				"div",
				null,
				h("input", { "data-testid": "draft", value: draft, onInput: (e: any) => setDraft(e.currentTarget.value) }),
				// The bug: an id from the length repeats after a delete.
				h("button", { onClick: () => setNotes([...notes, { id: notes.length + 1, text: draft }]) }, "Add note"),
				h(
					"ul",
					null,
					notes.map(n =>
						h(
							"li",
							{ key: n.id },
							n.text,
							h("button", { "aria-label": `Delete ${n.text}`, onClick: () => setNotes(notes.filter(x => x !== n)) }, "×"),
						),
					),
				),
			);
		}
		const mark = api.mark();
		preact.render(h(Notes, null), container);
		// Adding first renders four distinct ids: nothing to report.
		await api.interact([{ action: "click", target: "text=Add note" }]);
		expect((api.getProblems({ since: mark }) as any[]).filter(p => p.kind === "duplicate-keys")).toEqual([]);
		await api.interact([
			{ action: "click", target: "[aria-label=\"Delete a\"]" },
			{ action: "click", target: "text=Add note" },
		]);
		// Re-renders that keep the duplicates don't report them again.
		await api.interact([{ action: "type", target: "[data-testid=draft]", text: "xy" }]);
		const problems = api.getProblems({ since: mark }) as any[];
		const dup = problems.filter(p => p.kind === "duplicate-keys");
		expect(dup).toHaveLength(1);
		expect(dup[0]).toMatchObject({
			severity: "error",
			title: expect.stringMatching(/^Duplicate key "4" \(2 children\) among <ul> in Notes #\d+$/),
			count: 1,
		});
		expect(dup[0].detail).toMatch(/^They appeared after step 2 of 2 of interact \(Clicked <button> \("Add note"\)\)\. <li> share it: Preact matches list children by key/);
		expect(dup[0].detail).toContain("items.length + 1");
		// preact/debug's console.error for the same thing isn't listed again.
		expect(problems.filter(p => p.kind === "error" && /same key/.test(p.title))).toEqual([]);
		expect(dup[0]).not.toHaveProperty("next");
	});

	it("reads what the page shows afterwards, and says which of several matches it used", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		const items = ["Espresso", "Sencha", "Gift card"];
		function Shop() {
			const [cart, setCart] = hooks.useState<string[]>([]);
			return h(
				"div",
				null,
				h("p", { "data-testid": "count" }, `Cart (${cart.length})`),
				h(
					"ul",
					null,
					items.map(name =>
						h(
							"li",
							{ key: name },
							h("span", null, name),
							h("input", { "data-testid": "qty", defaultValue: "1" }),
							h("button", { class: "add", onClick: () => setCart([...cart, name]) }, "Add"),
						),
					),
				),
				h("label", null, h("input", { type: "checkbox", checked: cart.length > 1 }), "Free shipping"),
			);
		}
		preact.render(h(Shop, null), container);
		const report = (await api.interact(
			[{ action: "click", target: "button.add" }, { action: "click", target: "li:nth-of-type(3) > button" }],
			{ format: "text", read: ["[data-testid=count]", "[data-testid=qty]", "label=Free shipping", "text=Total"] },
		)) as string;
		expect(report).toContain(
			'Clicked <button> ("Add") (the first of 3 matches for "button.add" in the row "EspressoAdd"; only this one: ',
		);
		const afterwards = report.slice(report.indexOf("Afterwards:"), report.indexOf("\n\nErrors"));
		expect(afterwards).toBe(
			[
				"Afterwards:",
				'- [data-testid=count]: "Cart (2)"',
				'- [data-testid=qty]: 3 matches: 1. value="1" (row "EspressoAdd"), 2. value="1" (row "SenchaAdd"), 3. value="1" (row "Gift cardAdd")',
				"- label=Free shipping: checked",
				'- text=Total: No element with text "Total" (0 matches)',
			].join("\n"),
		);
		// A test id repeated on every row isn't a selector for one of them.
		const unique = /only this one: ([^)]+)\)/.exec(report)![1];
		expect(unique).not.toContain("data-testid");
		expect(document.querySelectorAll(unique)).toHaveLength(1);
		await expect(api.interact({ action: "click", target: "text=Add" }, { read: "nope" as any })).rejects.toThrow(/read must be a list/);
	});

	it("marks HMR updates in the render log and waits for them in afterEdit", async () => {
		const { client, api } = env;
		const handlers = new Map<string, (data: any) => void>();
		client.watchHmr({ on: (event, cb) => void handlers.set(event, cb) });
		const payload = { type: "update", updates: [{ type: "js-update", path: "/src/app.tsx", acceptedPath: "/src/app.tsx" }] };
		const pending = api.afterEdit({ timeout: 2000, settle: 20, format: "text" }) as Promise<string>;
		handlers.get("vite:beforeUpdate")!(payload);
		handlers.get("vite:afterUpdate")!(payload);
		const text = await pending;
		expect(text).toMatch(/^HMR update applied \(\/src\/app\.tsx\)\./);
		expect(text).toContain("Problems since:");

		// An error that arrives before afterEdit is called still counts.
		handlers.get("vite:error")!({ err: { message: "Unexpected token", plugin: "vite:oxc", id: "/app/src/app.tsx", loc: { file: "/app/src/app.tsx", line: 3, column: 7 }, frame: "> 3 | <div" } });
		const errors = api.getErrors({ last: 1 }) as any[];
		expect(errors[0]).toMatchObject({ kind: "vite", message: "[vite:oxc] Unexpected token", source: "/app/src/app.tsx:3:7", frame: "> 3 | <div" });
		expect(await api.afterEdit({ timeout: 10, settle: 5, format: "text" })).toMatch(/^Vite error after the edit/);

		const { preact } = env;
		const mark = api.mark() - 5;
		preact.render(preact.h("p", null), container);
		expect(api.getRenders({ since: 1, format: "text" })).toMatch(/— \[\d+\] HMR update: \/src\/app\.tsx —/);
		void mark;
	});

	it("times out afterEdit when no update comes", async () => {
		const text = (await env.api.afterEdit({ timeout: 10, settle: 5, format: "text" })) as string;
		expect(text).toMatch(/^No HMR update within 10ms, and none since the last afterEdit/);
		expect(text).toContain("Was the file saved");
	});

	it("names a render loop that is still running when no update comes", async () => {
		const { preact, hooks, api } = env;
		const { h } = preact;
		let stop = false;
		function Spinner() {
			const [n, setN] = hooks.useState(0);
			hooks.useEffect(() => {
				if (!stop) setN(n + 1);
			});
			return h("p", null, n);
		}
		preact.render(h(Spinner, null), container);
		await wait(300);
		const text = (await api.afterEdit({ timeout: 10, settle: 5, format: "text" })) as string;
		stop = true;
		await wait(20);
		expect(text).toMatch(/A render loop is still running: Spinner #\d+ rendered \d+× in [\d.]+m?s \(\d+\/s\), still rendering\. It can hold up the update: call reload once/);
		expect(text).not.toContain("Was the file saved");
	});

	it("lists interactive elements with selectors and owners", () => {
		const { preact, api } = env;
		const { h } = preact;
		function Toolbar() {
			return h(
				"div",
				null,
				h("h2", null, "Notes"),
				h("input", { "data-testid": "draft", value: "hi", placeholder: "New note" }),
				...[1, 2, 3].map(n => h("button", { key: n, "aria-label": `Delete note ${n}` }, "×")),
			);
		}
		preact.render(h(Toolbar, null), container);
		const text = api.getDom() as string;
		expect(text).toContain('h2 "Notes" → text=Notes');
		expect(text).toMatch(/input type=text value="hi" placeholder="New note" → \[data-testid="draft"\]  \(Toolbar #\d+\)/);
		expect(text).toMatch(/button "×" aria-label="Delete note 1" → \[aria-label="Delete note 1"\]/);
		expect(text).toContain("… 2 more like the line above");
	});

	it("keeps console output", () => {
		const { api } = env;
		const mark = api.mark();
		const spy = vi.spyOn(console, "log");
		try {
			console.log("[stats] updated");
			console.log("[stats] updated");
		} finally {
			spy.mockRestore();
		}
		expect(api.getConsole({ since: mark, format: "text" })).toMatch(/^\[\d+\] log: \[stats\] updated ×2$/);
	});

	it("waits for passive cleanup before reporting an undisposed signal effect", async () => {
		const { preact, hooks, signals, api } = env;
		const tick = signals.signal(0);
		let cleaned = false;
		let dispose: (() => void) | undefined;
		function Subscription() {
			hooks.useEffect(() => {
				dispose = signals.effect(() => void tick.value);
				return () => { cleaned = true; };
			}, []);
			return null;
		}
		preact.render(preact.h(Subscription, null), container);
		await vi.waitFor(() => expect(dispose).toBeTypeOf("function"));
		preact.render(null, container);
		const leaked = () => (api.getLeaks() as any[]).some(l => l.owner.name === "Subscription");
		expect(leaked()).toBe(cleaned);
		await vi.waitFor(() => expect(cleaned).toBe(true));
		expect(leaked()).toBe(true);
		dispose!();
		expect(leaked()).toBe(false);
	});

	it("finds effect() created in useEffect and never disposed", async () => {
		const { preact, hooks, signals, api } = env;
		const { h } = preact;
		const tick = signals.signal(0);
		function Stats() {
			hooks.useEffect(() => {
				signals.effect(() => void tick.value);
			}, []);
			return null;
		}
		preact.render(h(Stats, null), container);
		await wait(50);
		preact.render(null, container);
		const leaks = api.getLeaks({ format: "text" }) as string;
		expect(leaks).toContain("Stats: 1 effect still running after it unmounted, created in its useEffect/useLayoutEffect.");
		// The fix is in the problem itself: no get_leaks round trip.
		const problem = (api.getProblems() as any[]).find(p => p.kind === "leak" && p.target.name === "Stats");
		expect(problem.detail).toContain("Return the dispose function from that effect");
		expect(problem).not.toHaveProperty("next");
	});

	it("doesn't leave signal subscriptions behind when inspecting hooks", async () => {
		const { preact, hooks, signals, api } = env;
		const { h } = preact;
		const count = signals.signal(0);
		function Reader() {
			// Hooks: inspect() re-runs the component to read them.
			const [label] = hooks.useState("n");
			return h("p", null, `${label}=${count.value}`);
		}
		preact.render(h(Reader, null), container);
		const mark = api.mark();
		const before = (api.getSignals({}) as any[]).find(s => s.value === 0 && s.readBy?.some((r: any) => r.name === "Reader"));
		api.inspect("Reader");
		count.value++;
		await wait(20);
		expect(api.getErrors({ since: mark })).toEqual([]);
		const after = (api.getSignals({}) as any[]).find(s => s.readBy?.some((r: any) => r.name === "Reader") && s.value === 1);
		expect(after.subscribers).toBe(before.subscribers);
	});

	it("reports frequent renders driven from outside as info, not as a render loop", async () => {
		const { preact, signals, api } = env;
		const { h } = preact;
		// A display component: it shows a frame number and schedules nothing.
		function Meter({ frame }: { frame: number }) {
			return h("output", null, frame);
		}
		const tick = signals.signal(0);
		function Clock() {
			return h("time", null, tick.value);
		}
		const mark = api.mark();
		for (let frame = 0; frame < 15; frame++) {
			preact.render(h("div", null, h(Meter, { frame }), h(Clock, null)), container);
			tick.value = frame;
			await wait(16);
		}
		await wait(50);

		const problems = api.getProblems({ since: mark }) as any[];
		expect(problems.filter(p => p.kind === "render-loop")).toEqual([]);
		const frequent = problems.filter(p => p.kind === "frequent-renders");
		expect(frequent.map(p => p.target.name).sort()).toEqual(["Clock", "Meter"]);
		for (const p of frequent) {
			expect(p.severity).toBe("info");
			// No cause known: why_did_render can still find what triggers it.
			expect(p.next).toMatch(/^get_problems component=#\d+ for what triggers its renders$/);
		}

		const text = api.getProblems({ since: mark, format: "text" }) as string;
		expect(text).not.toContain("Render loop");
		expect(text).toMatch(/\[info\] Frequent renders: Meter #\d+ rendered \d+× in [\d.]+m?s \(\d+\/s\)/);
		expect(text).toContain("Nothing in the render log ties them to an effect");
	});

	it("reports a render loop that stopped when the edit was applied as fixed", async () => {
		const { client, preact, hooks, api } = env;
		const { h } = preact;
		const handlers = new Map<string, (data: any) => void>();
		client.watchHmr({ on: (event, cb) => void handlers.set(event, cb) });
		let fixed = false;
		let runs = 0;
		function Spinner() {
			const [, setN] = hooks.useState({});
			const options = {};
			hooks.useEffect(() => {
				runs++;
				if (!fixed) setN({});
			}, [options]);
			return null;
		}
		preact.render(h(Spinner, null), container);
		await vi.waitFor(() => expect(runs).toBeGreaterThan(12), { timeout: 5000 });
		const payload = { updates: [{ type: "js-update", path: "/src/spinner.tsx" }] };
		// The old code keeps looping while the updated module loads.
		handlers.get("vite:beforeUpdate")!(payload);
		const at = runs;
		await vi.waitFor(() => expect(runs).toBeGreaterThan(at + 12), { timeout: 5000 });
		fixed = true;
		await wait(50);
		handlers.get("vite:afterUpdate")!(payload);
		await wait(1100);
		const text = (await api.afterEdit({ timeout: 10, settle: 5, format: "text" })) as string;
		expect(text).toMatch(/^HMR update applied \(\/src\/spinner\.tsx\)/);
		const current = text.slice(text.indexOf("Problems since:")).split("Possibly fixed")[0];
		expect(current).not.toContain("Render loop");
		expect(text).toMatch(/Possibly fixed: not seen since the latest code change[\s\S]*- was: Render loop: Spinner/);
		// The renders before and after the update didn't merge into one line.
		expect(api.getRenders({ target: "Spinner", format: "text" })).toMatch(/×\d+[^\n]*\n— \[\d+\] HMR update: \/src\/spinner\.tsx —\n[^\n]*×\d+/);
	});

	it("collapses a leak repeated by every mount into one row", async () => {
		const { preact, hooks, signals, api } = env;
		const { h } = preact;
		const tick = signals.signal(0);
		let started = 0;
		function Ticker() {
			hooks.useEffect(() => {
				started++;
				signals.effect(() => void tick.value);
			}, []);
			return null;
		}
		for (let i = 1; i <= 3; i++) {
			preact.render(h(Ticker, null), container);
			await vi.waitFor(() => expect(started).toBe(i));
			preact.render(null, container);
		}
		const leaks = api.getLeaks({ format: "text" }) as string;
		expect(leaks).toContain("Ticker (3 unmounted instances): 3 effects still running after it unmounted");
		expect(leaks.split("\n").filter(l => l.startsWith("Ticker"))).toHaveLength(1);
	});

	it("names what changed in the render summary", () => {
		const { preact, api } = env;
		const { h } = preact;
		function Item(_: { onDelete: () => void; label: string }) {
			return null;
		}
		function List() {
			return h("div", null, h(Item, { onDelete: () => {}, label: "a" }));
		}
		preact.render(h(List, null), container);
		const mark = api.mark();
		preact.render(h(List, null), container);
		preact.render(h(List, null), container);
		const summary = api.getRenders({ since: mark, format: "summary" }) as string;
		expect(summary).toMatch(/Item #\d+: 2 renders \(props 2; changed: onDelete: new function each time, same value\)/);
	});

	it("lists leaks created before the latest edit as possibly fixed", async () => {
		const { client, preact, hooks, signals, api } = env;
		const { h } = preact;
		const handlers = new Map<string, (data: any) => void>();
		client.watchHmr({ on: (event, cb) => void handlers.set(event, cb) });
		const tick = signals.signal(0);
		let started = 0;
		function Logger() {
			hooks.useEffect(() => {
				started++;
				signals.effect(() => void tick.value);
			}, []);
			return null;
		}
		preact.render(h(Logger, null), container);
		await vi.waitFor(() => expect(started).toBe(1));
		preact.render(null, container);
		expect(api.getProblems({ format: "text" })).toMatch(/\d+\. \[warning\] Logger: 1 effect still running/);
		const payload = { updates: [{ type: "js-update", path: "/src/logger.tsx" }] };
		handlers.get("vite:beforeUpdate")!(payload);
		handlers.get("vite:afterUpdate")!(payload);
		await wait(80);
		const text = api.getProblems({ format: "text" }) as string;
		expect(text).toMatch(/Possibly fixed[\s\S]*- was: Logger: 1 effect still running/);
		expect(text.split("Possibly fixed")[0]).not.toContain("Logger");
	});
});
