/**
 * Plays the user for agents that can't drive a browser: clicks, typing,
 * key presses, selects and checkboxes, dispatched as DOM events the way a
 * browser would (so Preact's handlers run as they do for a person).
 */

export type Interaction =
	| { action: "click"; target: string }
	| { action: "type"; target: string; text: string; replace?: boolean }
	| { action: "press"; target?: string; key: string }
	| { action: "select"; target: string; value: string }
	| { action: "check"; target: string; checked?: boolean };

/** `text=Save` matches the innermost visible element whose text is (or starts with) "Save"; anything else is a CSS selector. */
export function findElement(target: string): Element {
	return findAll(target)[0]!;
}

/** Every element `target` matches, in document order (the first is the one `interact` uses). Throws when none does. */
export function findAll(target: string): Element[] {
	if (typeof target !== "string" || !target.trim()) {
		throw new Error(
			`target must be a non-empty string: a CSS selector ("[data-testid=save]"), "text=Save" or "label=Email". Got ${target === undefined ? "nothing" : JSON.stringify(target)}. Check the JSON quoting of the arguments.`,
		);
	}
	const byLabel = /^label=(.+)$/s.exec(target.trim());
	if (byLabel) {
		const wanted = byLabel[1].trim().replace(/^["']|["']$/g, "").toLowerCase();
		for (const label of Array.from(document.querySelectorAll("label"))) {
			const text = (label.innerText ?? label.textContent ?? "").trim().replace(/\s+/g, " ").toLowerCase();
			if ((text === wanted || text.startsWith(wanted)) && label.control) return [label.control];
		}
		for (const el of Array.from(document.querySelectorAll("[aria-label], [placeholder]"))) {
			const text = (el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "").toLowerCase();
			if (text === wanted) return [el];
		}
		throw new Error(`No form field labelled ${JSON.stringify(byLabel[1].trim())}`);
	}
	const text = /^text=(.+)$/s.exec(target.trim());
	if (text) {
		const wanted = text[1].trim().replace(/^["']|["']$/g, "").toLowerCase();
		const exact: Element[] = [];
		const prefix: Element[] = [];
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
		for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
			if (node.closest("preact-devtools-overlay, script, style, template")) continue;
			const label = ((node as HTMLElement).innerText ?? node.textContent ?? "").trim().replace(/\s+/g, " ").toLowerCase();
			const aria = node.getAttribute("aria-label")?.toLowerCase();
			const value =
				node instanceof HTMLInputElement && /^(button|submit|reset)$/.test(node.type) ? node.value.toLowerCase() : null;
			if (label === wanted || aria === wanted || value === wanted) exact.push(node);
			else if (label.startsWith(wanted) || aria?.startsWith(wanted)) prefix.push(node);
		}
		const candidates = exact.length ? exact : prefix;
		// The innermost matches: the elements themselves, not the wrappers around them.
		const innermost = candidates.filter(el => !candidates.some(other => other !== el && el.contains(other)));
		if (!innermost.length) throw new Error(`No element with text ${JSON.stringify(text[1].trim())}`);
		return innermost;
	}
	let els: Element[];
	try {
		els = Array.from(document.querySelectorAll(target)).filter(el => !el.closest("preact-devtools-overlay"));
	} catch {
		throw new Error(
			`${JSON.stringify(target)} is not a valid CSS selector. Quote attribute values with double quotes ([aria-label="Delete note 1"]), or match by text with text=… or label=….`,
		);
	}
	if (!els.length) throw new Error(`No element matches ${JSON.stringify(target)}`);
	return els;
}

const ROW = 'li, tr, article, [role="row"], [role="listitem"], [role="option"]';

function oneLine(el: Element, max: number): string {
	const text = ((el as HTMLElement).innerText ?? el.textContent ?? "").trim().replace(/\s+/g, " ");
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * When `target` matches more than one element: which one `interact` used
 * (its list row, if any) and a selector for only that one.
 */
function whichOne(target: string, el: Element): string {
	let all: Element[];
	try {
		all = findAll(target);
	} catch {
		return "";
	}
	if (all.length < 2) return "";
	const row = el.parentElement?.closest(ROW);
	const where = row ? ` in the row ${JSON.stringify(oneLine(row, 40))}` : "";
	return ` (the first of ${all.length} matches for ${JSON.stringify(target)}${where}; only this one: ${selectorFor(el)})`;
}

/** What an element shows: its text, or a form control's value or checked state. */
function stateOf(el: Element): string {
	if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) return el.checked ? "checked" : "unchecked";
	if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
		return `value=${JSON.stringify(el.value)}`;
	}
	const text = oneLine(el, 80);
	return text ? JSON.stringify(text) : "(empty)";
}

/**
 * Reads what the page shows after an interaction, one line per target:
 * how many elements match, and the text (or value, checked state) of each,
 * with the list row it's in when there are several.
 */
export function readTargets(targets: string[]): string[] {
	return targets.map(target => {
		let els: Element[];
		try {
			els = findAll(target);
		} catch (err) {
			return `${target}: ${err instanceof Error ? err.message.replace(/\.$/, "") : String(err)} (0 matches)`;
		}
		if (els.length === 1) return `${target}: ${stateOf(els[0]!)}`;
		const shown = els.slice(0, 8).map((el, i) => {
			const row = el.parentElement?.closest(ROW);
			const rowText = row ? oneLine(row, 30) : "";
			const state = stateOf(el);
			return `${i + 1}. ${state}${rowText && JSON.stringify(rowText) !== state ? ` (row ${JSON.stringify(rowText)})` : ""}`;
		});
		return `${target}: ${els.length} matches: ${shown.join(", ")}${els.length > 8 ? ", …" : ""}`;
	});
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
	const proto = Object.getPrototypeOf(el);
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) setter.call(el, value);
	else el.value = value;
}

function key(el: Element, type: "keydown" | "keyup" | "keypress", k: string) {
	el.dispatchEvent(new KeyboardEvent(type, { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, bubbles: true, cancelable: true }));
}

const nextTask = () => new Promise(r => setTimeout(r, 0));

/** Runs one interaction; returns a description of what was done. */
export async function performInteraction(i: Interaction): Promise<string> {
	if (!i || typeof i !== "object" || typeof (i as any).action !== "string") {
		throw new Error('interaction must be { action: "click" | "type" | "press" | "select" | "check", target, ... }');
	}
	const describe = (el: Element) => {
		let out = `<${el.localName}`;
		for (const attr of ["id", "data-testid", "name", "type"]) {
			const v = el.getAttribute(attr);
			if (v) out += ` ${attr}="${v}"`;
		}
		const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
		return `${out}>${text && text.length < 40 ? ` ("${text}")` : ""}`;
	};
	switch (i.action) {
		case "click": {
			const el = findElement(i.target) as HTMLElement;
			el.scrollIntoView?.({ block: "nearest" });
			const opts = { bubbles: true, cancelable: true, composed: true };
			const Pointer = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
			el.dispatchEvent(new Pointer("pointerdown", opts));
			el.dispatchEvent(new MouseEvent("mousedown", opts));
			if (typeof el.focus === "function") el.focus();
			el.dispatchEvent(new Pointer("pointerup", opts));
			el.dispatchEvent(new MouseEvent("mouseup", opts));
			el.click();
			return `Clicked ${describe(el)}${whichOne(i.target, el)}`;
		}
		case "type": {
			const el = findElement(i.target) as HTMLInputElement | HTMLTextAreaElement;
			if (!("value" in el)) throw new Error(`${describe(el)} is not a text field`);
			if (typeof i.text !== "string") throw new Error("type needs text");
			el.focus();
			let value = i.replace === false ? el.value : "";
			if (i.replace !== false && el.value !== "") {
				setNativeValue(el, "");
				el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
			}
			// One input event per character, each in its own task (so each
			// renders), like a person typing.
			for (const ch of i.text) {
				key(el, "keydown", ch);
				value += ch;
				setNativeValue(el, value);
				el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
				key(el, "keyup", ch);
				await nextTask();
			}
			el.dispatchEvent(new Event("change", { bubbles: true }));
			return `Typed ${JSON.stringify(i.text)} into ${describe(el)}${whichOne(i.target, el)}`;
		}
		case "press": {
			const el = i.target ? findElement(i.target) : (document.activeElement ?? document.body);
			key(el, "keydown", i.key);
			if (i.key === "Enter" && el instanceof HTMLInputElement && el.form) {
				el.form.requestSubmit();
			}
			key(el, "keyup", i.key);
			return `Pressed ${i.key} on ${describe(el)}`;
		}
		case "select": {
			const el = findElement(i.target) as HTMLSelectElement;
			if (!(el instanceof HTMLSelectElement)) throw new Error(`${describe(el)} is not a <select>`);
			setNativeValue(el, i.value);
			el.dispatchEvent(new Event("input", { bubbles: true }));
			el.dispatchEvent(new Event("change", { bubbles: true }));
			return `Selected ${JSON.stringify(i.value)} in ${describe(el)}${whichOne(i.target, el)}`;
		}
		case "check": {
			const el = findElement(i.target) as HTMLInputElement;
			if (!(el instanceof HTMLInputElement)) throw new Error(`${describe(el)} is not a checkbox or radio`);
			const want = i.checked ?? true;
			if (el.checked !== want) el.click();
			return `${want ? "Checked" : "Unchecked"} ${describe(el)}${whichOne(i.target, el)}`;
		}
		default:
			throw new Error(`Unknown action ${JSON.stringify((i as any).action)}`);
	}
}

const INTERACTIVE =
	'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="tab"], [role="menuitem"], [role="switch"], [contenteditable=""], [contenteditable="true"], h1, h2, h3';

function cssString(value: string): string {
	return JSON.stringify(value);
}

/** A selector `interact` can use, preferring stable attributes, then unique text. */
/** Innermost elements whose text, aria-label or button value is exactly `text`. */
function countExactText(text: string): number {
	const wanted = text.toLowerCase();
	const matches: Element[] = [];
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
	for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
		if (node.closest("preact-devtools-overlay, script, style, template")) continue;
		const label = ((node as HTMLElement).innerText ?? node.textContent ?? "").trim().replace(/\s+/g, " ").toLowerCase();
		if (label === wanted || node.getAttribute("aria-label")?.toLowerCase() === wanted) matches.push(node);
	}
	return matches.filter(el => !matches.some(other => other !== el && el.contains(other))).length;
}

export function selectorFor(el: Element): string {
	const testid = el.getAttribute("data-testid");
	// A test id repeated on every list row would only ever reach the first.
	if (testid && document.querySelectorAll(`[data-testid=${cssString(testid)}]`).length === 1) {
		return `[data-testid=${cssString(testid)}]`;
	}
	if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return `#${el.id}`;
	const aria = el.getAttribute("aria-label");
	if (aria && document.querySelectorAll(`[aria-label=${cssString(aria)}]`).length === 1) return `[aria-label=${cssString(aria)}]`;
	const name = el.getAttribute("name");
	if (name && document.querySelectorAll(`${el.localName}[name=${cssString(name)}]`).length === 1) {
		return `${el.localName}[name=${cssString(name)}]`;
	}
	const text = ((el as HTMLElement).innerText ?? el.textContent ?? "").trim().replace(/\s+/g, " ");
	// text= only when no other element has that exact text ("Add" on every
	// card would only ever click the first).
	if (text && text.length <= 40) {
		try {
			if (findElement(`text=${text}`) === el && countExactText(text) === 1) return `text=${text}`;
		} catch {
			// no match
		}
	}
	const label = (el as HTMLInputElement).labels?.[0];
	const labelText = label ? (label.innerText ?? label.textContent ?? "").trim().replace(/\s+/g, " ") : "";
	if (labelText && labelText.length <= 40) {
		try {
			if (findElement(`label=${labelText}`) === el) return `label=${labelText}`;
		} catch {
			// not unique
		}
	}
	// Structural path from the closest element with an id or test id.
	const parts: string[] = [];
	for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
		const testidHere = node.getAttribute("data-testid");
		const anchor =
			(testidHere && document.querySelectorAll(`[data-testid=${cssString(testidHere)}]`).length === 1 ? testidHere : null) ??
			(node.id && /^[A-Za-z][\w-]*$/.test(node.id) ? node.id : null);
		if (anchor && node !== el) {
			parts.unshift(anchor === testidHere ? `[data-testid=${cssString(anchor)}]` : `#${anchor}`);
			break;
		}
		const parent: Element | null = node.parentElement;
		const same = parent ? Array.from(parent.children).filter(c => c.localName === node!.localName) : [];
		parts.unshift(same.length > 1 ? `${node.localName}:nth-of-type(${same.indexOf(node) + 1})` : node.localName);
	}
	return parts.join(" > ");
}

/**
 * The page as an agent needs it to act: headings and interactive elements,
 * one line each, with their text, state and a selector for `interact`.
 * Repeated rows (a long list of delete buttons) are collapsed.
 */
export function snapshotDom(
	options: { selector?: string; limit?: number; owner?: (el: Element) => string | null } = {},
): string {
	const limit = options.limit ?? 60;
	const root = options.selector ? findElement(options.selector) : document.body;
	const elements = [root, ...Array.from(root.querySelectorAll(INTERACTIVE))].filter(
		el => el.matches(INTERACTIVE) && !el.closest("preact-devtools-overlay") && !(el as HTMLElement).hidden,
	);
	const lines: string[] = [];
	let shape = "";
	let repeats = 0;
	let shown = 0;
	// The first few collapsed rows, so they can be targeted too.
	let collapsed: string[] = [];
	const flush = () => {
		if (repeats > 0) {
			const more = repeats > collapsed.length ? ", …" : "";
			lines.push(`  … ${repeats} more like the line above: ${collapsed.join(", ")}${more}`);
		}
		repeats = 0;
		collapsed = [];
	};
	for (const el of elements) {
		const tag = el.localName;
		const text = ((el as HTMLElement).innerText ?? el.textContent ?? "").trim().replace(/\s+/g, " ");
		const bits: string[] = [];
		if (el instanceof HTMLInputElement) {
			bits.push(`type=${el.type}`);
			if (el.type === "checkbox" || el.type === "radio") bits.push(el.checked ? "checked" : "unchecked");
			else bits.push(`value=${cssString(el.value)}`);
			if (el.placeholder) bits.push(`placeholder=${cssString(el.placeholder)}`);
		} else if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
			bits.push(`value=${cssString(el.value)}`);
		}
		const aria = el.getAttribute("aria-label");
		if (aria && aria !== text) bits.push(`aria-label=${cssString(aria)}`);
		if (el.getAttribute("aria-pressed")) bits.push(`aria-pressed=${el.getAttribute("aria-pressed")}`);
		if ((el as HTMLButtonElement).disabled) bits.push("disabled");
		const owner = options.owner?.(el);
		// Same tag, attributes shape and owner: one of many list rows.
		const rowShape = `${tag}|${owner?.replace(/ #\d+$/, "")}|${bits.filter(b => !b.startsWith("aria-label") && !b.startsWith("value")).join(",")}|${text.length > 0}`;
		if (rowShape === shape && /^(button|a|li|input)$/.test(tag)) {
			repeats++;
			if (collapsed.length < 3) {
				const what = text ? cssString(text.length > 30 ? `${text.slice(0, 30)}…` : text) : tag;
				collapsed.push(`${what} → ${selectorFor(el)}`);
			}
			continue;
		}
		flush();
		shape = rowShape;
		if (shown >= limit) {
			lines.push(`… more elements (pass a selector to scope)`);
			break;
		}
		const label = /^h[1-3]$/.test(tag) ? `${tag} ${cssString(text.slice(0, 60))}` : `${tag}${text ? ` ${cssString(text.length > 50 ? `${text.slice(0, 50)}…` : text)}` : ""}`;
		lines.push(`${label}${bits.length ? ` ${bits.join(" ")}` : ""} → ${selectorFor(el)}${owner ? `  (${owner})` : ""}`);
		shown++;
	}
	flush();
	return lines.length ? lines.join("\n") : "(no headings or interactive elements)";
}

const LISTS = 'ul, ol, tbody, [role="list"], [role="listbox"], [role="grid"]';

/** Item counts of the page's lists, to tell what an interaction added or removed. */
export function countLists(): Map<Element, number> {
	const out = new Map<Element, number>();
	if (typeof document === "undefined") return out;
	for (const el of Array.from(document.querySelectorAll(LISTS))) {
		if (el.closest("preact-devtools-overlay")) continue;
		out.set(el, el.children.length);
	}
	return out;
}

/** "ul.notes: 3 → 2 items" for each list whose length changed (or that appeared or went away). */
export function listChanges(before: Map<Element, number>, after: Map<Element, number> = countLists()): string[] {
	const lines: string[] = [];
	// `ul.notes`, `ol#steps`, `tbody[data-testid="rows"]`: what the list is, not how to click it.
	const name = (el: Element) => {
		const testid = el.getAttribute("data-testid");
		if (testid) return `${el.localName}[data-testid=${JSON.stringify(testid)}]`;
		if (el.id) return `${el.localName}#${el.id}`;
		const aria = el.getAttribute("aria-label");
		if (aria) return `${el.localName}[aria-label=${JSON.stringify(aria)}]`;
		const cls = el.classList[0];
		return cls ? `${el.localName}.${cls}` : el.localName;
	};
	for (const [el, n] of after) {
		const was = before.get(el);
		if (was === undefined) {
			if (n > 0) lines.push(`${name(el)}: new, ${n} item${n === 1 ? "" : "s"}`);
		} else if (was !== n) {
			lines.push(`${name(el)}: ${was} → ${n} item${n === 1 ? "" : "s"}`);
		}
	}
	for (const [el, n] of before) {
		if (!after.has(el) && n > 0) lines.push(`${el.localName} with ${n} item${n === 1 ? "" : "s"}: removed`);
	}
	return lines.slice(0, 5);
}
