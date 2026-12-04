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
	if (typeof target !== "string" || !target.trim()) throw new Error("target must be a CSS selector or text=…");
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
		// The innermost match: the element itself, not the wrappers around it.
		const best = candidates.find(el => !candidates.some(other => other !== el && el.contains(other)));
		if (!best) throw new Error(`No element with text ${JSON.stringify(text[1].trim())}`);
		return best;
	}
	let el: Element | null;
	try {
		el = document.querySelector(target);
	} catch {
		throw new Error(`${JSON.stringify(target)} is not a valid CSS selector (use text=… to match by text)`);
	}
	if (!el) throw new Error(`No element matches ${JSON.stringify(target)}`);
	return el;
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

/** Runs one interaction; returns a description of what was done. */
export function performInteraction(i: Interaction): string {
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
			const opts = { bubbles: true, cancelable: true, composed: true, view: window };
			el.dispatchEvent(new PointerEvent("pointerdown", opts));
			el.dispatchEvent(new MouseEvent("mousedown", opts));
			if (typeof el.focus === "function") el.focus();
			el.dispatchEvent(new PointerEvent("pointerup", opts));
			el.dispatchEvent(new MouseEvent("mouseup", opts));
			el.click();
			return `Clicked ${describe(el)}`;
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
			// One input event per character, like a person typing.
			for (const ch of i.text) {
				key(el, "keydown", ch);
				value += ch;
				setNativeValue(el, value);
				el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
				key(el, "keyup", ch);
			}
			el.dispatchEvent(new Event("change", { bubbles: true }));
			return `Typed ${JSON.stringify(i.text)} into ${describe(el)}`;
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
			return `Selected ${JSON.stringify(i.value)} in ${describe(el)}`;
		}
		case "check": {
			const el = findElement(i.target) as HTMLInputElement;
			if (!(el instanceof HTMLInputElement)) throw new Error(`${describe(el)} is not a checkbox or radio`);
			const want = i.checked ?? true;
			if (el.checked !== want) el.click();
			return `${want ? "Checked" : "Unchecked"} ${describe(el)}`;
		}
		default:
			throw new Error(`Unknown action ${JSON.stringify((i as any).action)}`);
	}
}
