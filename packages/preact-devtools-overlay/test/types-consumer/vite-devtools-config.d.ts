// Stands in for `@vitejs/devtools/config`, which Vite's own types import
// (`devtools` option) when it's installed, as it is in this workspace for the
// playground. Its declarations pull in devframe's, which don't pass a strict
// check without `skipLibCheck`. This check is about our declarations.
export type DevToolsConfig = Record<string, unknown>;
export type ResolvedDevToolsConfig = Record<string, unknown>;
