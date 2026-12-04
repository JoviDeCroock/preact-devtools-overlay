#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const root = process.cwd();
const config = JSON.parse(readFileSync(join(root, ".changeset/config.json"), "utf8"));
const ignored = new Set(config.ignore || []);
const access = config.access || "public";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageJsonPathsFromPnpmWorkspace() {
  const workspace = join(root, "pnpm-workspace.yaml");
  if (!existsSync(workspace)) return [];

  const patterns = [];
  for (const rawLine of readFileSync(workspace, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const pattern = line.slice(2).replace(/^['"]|['"]$/g, "");
    if (!pattern || pattern.startsWith("!")) continue;
    patterns.push(pattern);
  }

  const paths = [];
  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const dir = join(root, pattern.slice(0, -2));
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) paths.push(join(dir, entry.name, "package.json"));
      }
    } else if (pattern.endsWith("/**")) {
      // These workspaces are docs/examples and not published packages in this release flow.
      continue;
    } else {
      paths.push(join(root, pattern, "package.json"));
    }
  }

  return paths;
}

function packageJsonPaths() {
  const paths = new Set(packageJsonPathsFromPnpmWorkspace());
  paths.add(join(root, "package.json"));
  return [...paths].filter(existsSync);
}

function versionExists(name, version) {
  const result = spawnSync("npm", ["view", `${name}@${version}`, "version", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (result.status === 0) return true;
  const output = `${result.stdout}\n${result.stderr}`;
  if (output.includes("E404") || output.includes("No match found")) return false;

  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  throw new Error(`Could not check npm version for ${name}@${version}`);
}

function distTag(version) {
  const prerelease = version.match(/^[^-]+-([0-9A-Za-z-]+)/);
  return prerelease ? prerelease[1] : "latest";
}

function runGit(args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status || 1);
}

function hasLocalGitTag(tagName) {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tagName}`], {
    cwd: root,
    stdio: "ignore",
  });
  return result.status === 0;
}

function createGitTag(tagName) {
  if (hasLocalGitTag(tagName)) {
    console.log(`Git tag ${tagName} already exists locally.`);
  } else {
    runGit(["tag", tagName, "-m", tagName]);
  }

  console.log(`New tag: ${tagName}`);
}

// changesets/action v2 reads published packages from the NDJSON file in
// CHANGESETS_OUTPUT (no longer from stdout), then pushes each tag and creates
// the GitHub release.
function reportGitTag(packageName, tag) {
  const output = process.env.CHANGESETS_OUTPUT;
  if (!output) return;
  appendFileSync(output, `${JSON.stringify({ type: "git-tag", tag, packageName })}\n`);
}

// npm refuses `--provenance` for packages built from a private repository, so
// only request it once the repo is public. Trusted publishing (OIDC) works
// either way.
function repoIsPublic() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !existsSync(eventPath)) return false;
  return readJson(eventPath).repository?.private === false;
}
const provenance = repoIsPublic();
if (!provenance) {
  console.log("Repository is private (or unknown); publishing without provenance.");
}

// Create the output file even when nothing gets staged: changesets/action
// warns when a custom publish script leaves it missing.
if (process.env.CHANGESETS_OUTPUT) appendFileSync(process.env.CHANGESETS_OUTPUT, "");

const staged = [];
for (const packageJsonPath of packageJsonPaths()) {
  const pkg = readJson(packageJsonPath);
  if (!pkg.name || !pkg.version || pkg.private || ignored.has(pkg.name)) continue;
  if (versionExists(pkg.name, pkg.version)) {
    console.log(`Skipping ${pkg.name}@${pkg.version}; already published.`);
    continue;
  }

  const packageDir = dirname(packageJsonPath);
  const tag = distTag(pkg.version);
  const args = [
    "stage",
    "publish",
    packageDir,
    ...(provenance ? ["--provenance"] : []),
    "--access",
    pkg.publishConfig?.access || access,
    "--tag",
    tag,
    "--json",
  ];

  console.log(`Staging ${pkg.name}@${pkg.version} with dist-tag ${tag}...`);
  const result = spawnSync("pnpm", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status || 1);

  const stageId = result.stdout.match(/"stageId"\s*:\s*"([^"]+)"/)?.[1];
  const tagName = `${pkg.name}@${pkg.version}`;
  createGitTag(tagName);
  reportGitTag(pkg.name, tagName);

  staged.push({
    name: pkg.name,
    version: pkg.version,
    path: relative(root, packageDir) || ".",
    stageId,
  });
}

if (staged.length === 0) {
  console.log("No unpublished packages to stage.");
} else {
  console.log("Staged packages:");
  for (const pkg of staged) {
    console.log(`- ${pkg.name}@${pkg.version}${pkg.stageId ? ` (${pkg.stageId})` : ""}`);
  }
  console.log("Approve staged packages with `npm stage approve <stage-id>` after review.");
}
