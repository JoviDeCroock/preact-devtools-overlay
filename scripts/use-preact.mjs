#!/usr/bin/env node
// Switches the Preact version that the tests run against, after `pnpm build`.
//
//   node scripts/use-preact.mjs 10   # or 11, or an exact version
//
// It changes `preact` in the playground (the app the e2e tests drive) and in
// the package's devDependencies (the unit tests render with it), then
// reinstalls. Run it after building: the package bundles its own copy of
// Preact into the devtools UI from the pinned devDependency, and that copy
// should stay what we ship. CI uses this for its Preact 10/11 matrix; locally,
// `git checkout -- package.json '**/package.json' pnpm-lock.yaml` undoes it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const RANGES = { 10: "^10.29.8", 11: "^11.2.0" };

const arg = process.argv[2];
if (!arg) {
	console.error("usage: node scripts/use-preact.mjs <10|11|version>");
	process.exit(1);
}
const range = RANGES[arg] ?? arg;
const root = path.resolve(import.meta.dirname, "..");

for (const [file, field] of [
	["playground/package.json", "dependencies"],
	["packages/preact-devtools-overlay/package.json", "devDependencies"],
]) {
	const full = path.join(root, file);
	const pkg = JSON.parse(fs.readFileSync(full, "utf8"));
	if (!pkg[field]?.preact) throw new Error(`${file} has no ${field}.preact`);
	pkg[field].preact = range;
	fs.writeFileSync(full, `${JSON.stringify(pkg, null, "\t")}\n`);
	console.log(`${file}: preact ${range}`);
}

execFileSync("pnpm", ["install", "--no-frozen-lockfile"], { cwd: root, stdio: "inherit" });
const installed = (dir) =>
	JSON.parse(fs.readFileSync(path.join(root, dir, "node_modules/preact/package.json"), "utf8")).version;
console.log(
	`preact ${installed("playground")} (playground), ${installed("packages/preact-devtools-overlay")} (package tests)`,
);
