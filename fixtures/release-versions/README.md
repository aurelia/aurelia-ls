# Version review fixture

This is a separate, opt-in qualification input, not a change to the installed editor/MCP release workspace.
From the repository root with Node 24 and npm:

```sh
node scripts/release-versions.mjs
```

Add `--offline` to require a populated npm cache. The command keeps a new OS temporary directory
and prints its path. Run host tests on your own copy. See `installed.json` for the actual app roots,
workspace-relative package instances, dependency edges, npm origins and integrity values.

- `mixed/apps/alpha` (RC.1) and `mixed/apps/beta` (RC.2) share an npm workspace and exactly the same sources.
  Hoisted and nested packages must not be interchanged. Pinning the entire framework closure avoids
  splitting the kernel within either app. The conventional companion has a private in-file attribute.
- `rc0` is a separate published control. `skew` requests RC.2 with an RC.1 router and its own nested
  runtime. The unrelated `missing` root has RC.2 requests but no installation.
- In `shadow`, direct resolution from the app finds the RC.2 compiler and conventions packages.
  The RC.1 runtime and Vite plugin load their nested RC.1 copies instead. This mixed installation
  should still render like RC.1, unlike the split runtime in `skew`.
- The bare `reports` link collides with an id on path `archive`. Change only that id to `records` in
  one app, then restore it. Check the same template location, its sibling app, and the unrelated root.
  For a same-file typo, change only `review_name.bind="message"` to `review_name.bind="messgae"`.

Optional `--master <stage.json>`, `--redesign <stage.json>` and `--corrected <stage.json>` take **trusted, locally built** npm
tarballs, not checkouts. Each input is `{rev, packages: { [name]: {file, version, sha256, esmSha256} }}`:
the full git revision, absolute tarball paths and SHA-256 of each tarball and its production
`dist/esm/index.mjs`. Build and pack all 14 entries in `versionPackages` in a disposable archive of
the selected framework tree, including router and route-recognizer. Use the framework lockfile and
rollup builds, not the distribution of a different working tree. Master is pinned at `af62886741`;
the router redesign proposal is pinned separately at `1f1641b78b` (redesign) and
`a46dfd2565` (corrected). All three still declare RC.2.
Hashes are fixture checks, **not** release detection or a reason to activate an editing profile.

## Independent browser checks

Add `--browser` with a Playwright Chromium installation available. This builds only the fixture sources
in the new temporary installations with the official Vite plugin. No LS build, alias, test renderer or
AOT compilation supplies the expected result. The driver serves the actual output in memory to fresh
Chromium pages with all network requests intercepted. `browser.json` records the source and JS entry
digests, module paths, observations and a final `verified` flag. Keep it with `installed.json`.

| Input | What the check distinguishes |
|---|---|
| Routed pair | Let target names, projected object locals vs outer scope, real two-way input and later mutation, private attribute attachment, generated link vs clicked destination and written address. |
| Edit and revert | RC.2 typo while the RC.1 sibling stays intact, route id change with unchanged HTML, export repair on master. Restored source, bundle and behavior must match the initial capture. |
| Convention controls | Plain, static, instance and incidental `$au` text. The explicit peer host stays rendered when its transform is excluded or conventions are disabled. |
| Direct templates | RC.0 compose capture vs consumption, reserved repeat locals, adjacent `of`, bare constructors, linked branches, optional ancestor guard depth, native text instructions **and** visible content, same-array refresh. |
| Router controls | Derived id and factory call counts before/after navigation; #2595 collision behavior is **not** master behavior. The full #2595 archive also contains master compiler changes; the editor's router-only comparison does not imply them. |
| Disabled href | In hash mode, compare the two #2595 pins with `useHref: false`. Check the literal attribute, an object binding, the unaffected `load` control and the browser's document requests, not just the page finally shown. |

These are specific input/output checks, not support promises. A mismatched router/runtime installation
is a negative startup control, not a way to exercise a coherent older release. For profile selection
and comparisons see [framework versions](../../docs/framework-versions.md).
