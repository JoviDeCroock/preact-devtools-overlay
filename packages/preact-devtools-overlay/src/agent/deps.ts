/**
 * Source names of hook dependency arrays.
 *
 * The Vite plugin rewrites `useEffect(fn, [options, user.id])` to
 * `useEffect(fn, __pdoDeps([options, user.id], ["options", "user.id"]))`
 * (see `hook-names.ts`), so the render log can say which dependency changed.
 * `nameDeps` is that helper: built to `dist/deps.js` and imported by the
 * app's modules, while `depNames` is bundled into the client. They only
 * share the registered symbol.
 */
const KEY = Symbol.for("preact-devtools-overlay.deps");

/** Attaches `names` to `deps` (non-enumerable) and returns `deps`. */
export function nameDeps<T>(deps: T, names: string[]): T {
	if (Array.isArray(deps) && Object.isExtensible(deps)) {
		Object.defineProperty(deps, KEY, { value: names, configurable: true });
	}
	return deps;
}

/** The source text of each dependency, when the Vite plugin named them. */
export function depNames(deps: unknown): string[] | undefined {
	if (!Array.isArray(deps)) return undefined;
	const names = (deps as unknown as Record<symbol, unknown>)[KEY];
	return Array.isArray(names) ? (names as string[]) : undefined;
}
