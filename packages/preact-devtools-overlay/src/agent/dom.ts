import type { DomMutations, RootIssue } from "./render-types.js";

/** Only a shared, live container indicates a collision. Separate widgets can use different copies. */
export function trackRoots(report: (issue: RootIssue) => void) {
	const roots = new WeakMap<object, { options: object; version: string }>();
	return (parent: object, vnode: unknown, options: object, version: string) => {
		const previous = roots.get(parent);
		if (vnode == null) {
			if (previous?.options === options) roots.delete(parent);
			return;
		}
		roots.set(parent, { options, version });
		if (previous && previous.options !== options) {
			report({
				kind: "runtime-conflict",
				source: "renderer",
				title: "Two Preact copies rendered into the same container",
				detail: "Preact " + previous.version + " followed by " + version + ". Check aliases or unmount the previous root first.",
			});
		}
	};
}

// One observer per renderer. Drain it synchronously at render boundaries so
// parents include their children's work and siblings don't inherit it.
export function observeRenders() {
	let observer: MutationObserver | undefined;
	let starts = new WeakMap<object, DomMutations>();
	let counts = { text: 0, attributes: 0, children: 0 };
	function drain() {
		for (const r of observer!.takeRecords()) {
			if (r.type === "attributes") counts.attributes++;
			else if (r.type === "characterData") counts.text++;
			else counts.children++;
		}
	}
	function reset() {
		if (!observer) return;
		observer.disconnect();
		observer = undefined;
		starts = new WeakMap();
		counts = { text: 0, attributes: 0, children: 0 };
	}
	return {
		begin(c: object, parent: Node | undefined) {
			if (!parent?.nodeType || typeof MutationObserver === "undefined") return;
			try {
				if (!observer) {
					observer = new MutationObserver(reset);
					observer.observe(parent, { subtree: true, attributes: true, characterData: true, childList: true });
				}
				drain();
				starts.set(c, { ...counts });
			} catch {
				reset();
			}
		},
		end(c: object): DomMutations | undefined {
			const start = starts.get(c);
			if (!start) return;
			starts.delete(c);
			drain();
			return {
				text: counts.text - start.text,
				attributes: counts.attributes - start.attributes,
				children: counts.children - start.children,
			};
		},
		reset,
	};
}

// Adjacent text nodes can be split during hydration without changing the
// rendered text. Compare a bounded prefix, skipping script and style contents.
function initialText(parent: Element) {
	const walker = parent.ownerDocument.createTreeWalker(parent, 4);
	let text = "";
	for (let i = 0; i < 256 && text.length < 4096; i++) {
		const node = walker.nextNode();
		if (!node) return { text, truncated: false };
		if (!node.parentElement?.closest("script,style,textarea")) text += node.nodeValue?.slice(0, 4096 - text.length) ?? "";
	}
	return { text, truncated: walker.nextNode() !== null };
}

export function compareInitialText(parent: Element, hydrating: boolean): () => RootIssue | undefined {
	const { text: before, truncated: beforeCut } = initialText(parent);
	return () => {
		const { text: after, truncated: afterCut } = initialText(parent);
		// Splitting merged text can exhaust the node budget on only one
		// side. An unread suffix is not evidence that the text changed.
		if (before === after || (afterCut && before.startsWith(after)) || (beforeCut && after.startsWith(before))) return;
		let i = 0;
		while (before[i] === after[i]) i++;
		const snippet = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 30), i + 70));
		return {
			kind: "hydration",
			source: hydrating ? "hydrated-text" : "initial-text",
			title: hydrating ? "Hydration text mismatch" : "Initial DOM text changed",
			detail: "Existing " + snippet(before) + " → rendered " + snippet(after),
		};
	};
}
