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
- The bare `reports` link collides with an id on path `archive`. Change only that id to `records` in
  one app, then restore it. Check the same template location, its sibling app, and the unrelated root.
  For a same-file typo, change only `review_name.bind="message"` to `review_name.bind="messgae"`.

Optional `--master <stage.json>` and `--redesign <stage.json>` take **trusted, locally built** npm
tarballs, not checkouts. Each input is `{rev, packages: { [name]: {file, version, sha256, esmSha256} }}`:
the full git revision, absolute tarball paths and SHA-256 of each tarball and its production
`dist/esm/index.mjs`. Build and pack all 14 entries in `versionPackages` in a disposable archive of
the selected framework tree, including router and route-recognizer. Use the framework lockfile and
rollup builds, not the distribution of a different working tree. Master is pinned at `af62886741`;
the router redesign proposal is separately pinned at `1f1641b78b`. Both still declare RC.2.
Hashes are fixture checks, **not** release detection or a reason to activate an editing profile.
