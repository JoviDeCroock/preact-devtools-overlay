/**
 * Maps stack positions in modules served by the Vite dev server back to the
 * source file: Vite serves transformed code (JSX compiled, HMR preamble
 * added) with an inline source map, and `error.stack` points into the
 * transformed code. Without this, agents get sent to the wrong line.
 */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Decodes one source-map `mappings` line into segments of [genCol, srcIndex, srcLine, srcCol]. */
export function decodeMappings(mappings: string): Array<Array<[number, number, number, number]>> {
	const lines: Array<Array<[number, number, number, number]>> = [];
	let src = 0;
	let srcLine = 0;
	let srcCol = 0;
	for (const line of mappings.split(";")) {
		const out: Array<[number, number, number, number]> = [];
		let genCol = 0;
		for (const segment of line.split(",")) {
			if (!segment) continue;
			const values: number[] = [];
			let value = 0;
			let shift = 0;
			for (const ch of segment) {
				const digit = B64_INDEX.get(ch);
				if (digit === undefined) break;
				value += (digit & 31) << shift;
				if (digit & 32) {
					shift += 5;
				} else {
					values.push(value & 1 ? -(value >>> 1) : value >>> 1);
					value = 0;
					shift = 0;
				}
			}
			genCol += values[0] ?? 0;
			if (values.length >= 4) {
				src += values[1];
				srcLine += values[2];
				srcCol += values[3];
				out.push([genCol, src, srcLine, srcCol]);
			}
		}
		lines.push(out);
	}
	return lines;
}

interface LoadedMap {
	lines: Array<Array<[number, number, number, number]>>;
	sources: string[];
}

const LOCATION = /(https?:\/\/[^\s()]+?):(\d+):(\d+)/g;

function mappable(url: URL): boolean {
	return (
		typeof location !== "undefined" &&
		url.origin === location.origin &&
		!/\/node_modules\/|\/@vite\/|\/@id\/|\/@react-refresh|\/@prefresh/.test(url.pathname)
	);
}

export function createSourceMapper(fetchText: (url: string) => Promise<string> = url => fetch(url).then(r => r.text())) {
	const maps = new Map<string, Promise<LoadedMap | null>>();
	/** Raw "url:line:col" → "src/file.tsx:line:col". */
	const resolved = new Map<string, string>();

	const load = (href: string) => {
		let p = maps.get(href);
		if (!p) {
			p = fetchText(href)
				.then(text => {
					const m = /\/\/# sourceMappingURL=data:application\/json;(?:charset=[\w-]+;)?base64,([A-Za-z0-9+/=]+)\s*$/.exec(text);
					if (!m) return null;
					const json = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
					if (typeof json?.mappings !== "string") return null;
					return { lines: decodeMappings(json.mappings), sources: Array.isArray(json.sources) ? json.sources : [] };
				})
				.catch(() => null);
			maps.set(href, p);
		}
		return p;
	};

	const lookup = (map: LoadedMap, line: number, col: number): { line: number; col: number; source: number } | null => {
		const segments = map.lines[line - 1];
		if (!segments?.length) return null;
		let best: [number, number, number, number] | null = null;
		for (const s of segments) {
			if (s[0] <= col - 1) best = s;
			else break;
		}
		best ??= segments[0];
		return { source: best[1], line: best[2] + 1, col: best[3] + 1 };
	};

	return {
		/** Rewrites the locations it already resolved; returns the others' raw text unchanged. */
		rewrite(text: string): string {
			return text.replace(LOCATION, raw => resolved.get(raw) ?? raw);
		},
		/** Resolves every mappable location in `text`. True when something new was resolved. */
		async resolve(text: string): Promise<boolean> {
			let changed = false;
			const jobs: Array<Promise<void>> = [];
			for (const m of text.matchAll(LOCATION)) {
				const raw = m[0];
				if (resolved.has(raw)) continue;
				let url: URL;
				try {
					url = new URL(m[1]);
				} catch {
					continue;
				}
				if (!mappable(url)) continue;
				// Vite's `?t=` / `?v=` queries change the module, not its source path.
				const href = url.href;
				const path = url.pathname.replace(/^\//, "");
				jobs.push(
					load(href).then(map => {
						if (!map) return;
						const pos = lookup(map, Number(m[2]), Number(m[3]));
						if (!pos) return;
						// One source per module in Vite's transforms: the module's own file.
						const file =
							map.sources.length > 1 && map.sources[pos.source] && !map.sources[pos.source].startsWith("/")
								? new URL(map.sources[pos.source], url).pathname.replace(/^\//, "")
								: path;
						resolved.set(raw, `${url.origin}/${file}:${pos.line}:${pos.col}`);
						changed = true;
					}),
				);
			}
			await Promise.all(jobs);
			return changed;
		},
	};
}
