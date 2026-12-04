# Upstream code

The overlay renders the real devtools UIs, so it builds on code from two
upstream repositories. Neither ships everything we need as a library yet, so
both are vendored at pinned commits into
`packages/preact-devtools-overlay/vendor/` and bundled into the browser
builds (with their own copy of Preact, never the app's).

| Upstream | Pinned in | Vendored into | What we use | Local patches |
| --- | --- | --- | --- | --- |
| [preactjs/preact-devtools](https://github.com/preactjs/preact-devtools) | [`upstream.json`](./upstream.json) | `vendor/preact-devtools` | The adapter (hook, port, Preact 10 and 11 bindings, renderer, stats, protocol, hook inspection, constants) and the view (`Devtools`, store, profiler commits, icon sprite) | [`0001-local.patch`](./patches/preact-devtools/0001-local.patch): hook inspection drops the signal subscriptions it makes |
| [preactjs/signals](https://github.com/preactjs/signals) | [`upstream.json`](./upstream.json) | `vendor/signals-devtools` | `packages/devtools-ui` and `packages/devtools-adapter` | none |

## Updating the vendored code

```sh
# Pull a new upstream commit: bump the ref in upstream.json, then
pnpm sync-upstream            # re-vendor and re-apply patches (fails loudly if one doesn't apply)

# Change a patch: edit the files in vendor/ directly, then
pnpm update-patches           # rewrite patches/<name>/*.patch from vendor/ vs. pristine upstream

pnpm check-upstream           # (CI) verify vendor/ == upstream + patches
```

Patches live in `patches/<name>/*.patch` and are applied in lexical order.
`vendor/` is committed with them applied, and each vendored directory has a
generated `UPSTREAM.md` with its ref and patches.

## Removing the vendoring

The goal is to depend on published packages instead. The Signals half only
needs a release; the Preact Devtools half needs a library build upstream.

### 1. Signals devtools: switch to the npm packages

`@preact/signals-devtools-ui` and `@preact/signals-devtools-adapter` are on
npm. Our pin is newer than 0.5.0 only by the fix that applies the stored theme
on the panel's first render (preactjs/signals#1005), which ships in
`@preact/signals-devtools-ui@0.5.1` (preactjs/signals#999, Version Packages).

1. Wait for `@preact/signals-devtools-ui@0.5.1` to be published.
2. Add `@preact/signals-devtools-ui` and `@preact/signals-devtools-adapter` to
   `packages/preact-devtools-overlay` as `devDependencies`, pinned exactly.
   They're bundled like `preact` is, so they don't become runtime
   dependencies.
3. In `src/panes/signals.ts`, import from the packages, and the styles from
   `@preact/signals-devtools-ui/styles`.
4. In `build.mjs`, drop the `@preact/signals-devtools-adapter` alias; in
   `tsconfig.json`, drop its `paths` entry.
5. In `build/css-plugin.mjs`, scope CSS from
   `node_modules/@preact/signals-devtools-ui/` as `"signals"` instead of
   `vendor/signals-devtools/`.
6. Delete `vendor/signals-devtools` and the `signals` entry in
   `upstream.json`, then check the Signals tab in the playground and e2e
   (`e2e/overlay.spec.ts` covers it).

### 2. Preact Devtools: publish a library upstream

preactjs/preact-devtools is the browser extension and publishes no library
(the `preact-devtools` name on npm is a 2019 placeholder). Our pin is its
`main`, and shadow-root embedding is upstream already
(preactjs/preact-devtools#527).

1. Upstream `patches/preact-devtools/0001-local.patch` (the hook inspection
   fix, covered by `test/agent-diagnostics.test.ts`, "doesn't leave signal
   subscriptions behind when inspecting hooks") and bump the pin.
2. Add a library build to preact-devtools:
   - Entry points for what we import: the adapter (`adapter/hook`,
     `adapter/adapter/port`, `adapter/10/bindings`, `adapter/11/bindings`,
     `adapter/shared/{bindings,renderer,stats,hooks}`,
     `adapter/protocol/{events,string-table}`, `constants`) and the view
     (`view/components/Devtools`, `view/store`, `view/store/types`,
     `view/components/profiler/data/commits`, the sprite). For example
     `@preact/devtools-adapter` and `@preact/devtools-ui`, or one package with
     subpath exports. They're extension internals: publish them as "pin
     exactly", not as a semver-stable API.
   - CSS: the view uses CSS modules. Emit the CSS as files or text, and never
     inject it into `document.head`: the overlay adopts it into its shadow
     root.
   - Compile `__DEBUG__` out and inline the sprite (`?raw`). Keep `preact`,
     `preact/hooks` and `@preact/signals` as imports, so the overlay bundles
     its own copy.
   - Pick the npm name (reuse the `preact-devtools` placeholder from
     marvinhagemeister, or publish under `@preact/`) and add a release step
     to that repo.
3. Switch the overlay over: the imports from `vendor/preact-devtools/…` in
   `src/`, the CSS scope in `build/css-plugin.mjs`, and the `global.d.ts`
   include in `tsconfig.json` and `tsconfig.build.json`.

### 3. Clean up

Once neither upstream is vendored:

- Delete `vendor/`, `patches/`, `upstream.json`, `scripts/sync-upstream.mjs`,
  this file, and the `sync-upstream`, `check-upstream` and `update-patches`
  scripts (plus the `check-upstream` step in CI).
- Remove `vendor/*/LICENSE` from the package's `files`. The browser bundles
  still contain MIT code from both upstreams, so keep their notices in
  `NOTICE.md` (or generate a third-party licenses file into `dist/`).
- Update the README's "Upstream code" section and `CONTRIBUTING.md`, and add
  a changeset.
