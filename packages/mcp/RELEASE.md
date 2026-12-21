# Package and verify Aurelia MCP

The repository builds GitHub Release tarballs. The workspace package
stays private. To use the server or CLI, [install the published release](README.md#install-the-published-release).

## Build a local candidate

From a [prepared checkout](README.md#develop-from-source), run:

```powershell
pnpm --filter @aurelia-ls/mcp test
pnpm --filter @aurelia-ls/mcp typecheck:test
pnpm --filter @aurelia-ls/mcp probe:stdio
pnpm --filter @aurelia-ls/mcp contract:release
pnpm --filter @aurelia-ls/mcp release:pack
```

Record the exact `tarballPath` and `tarballSha256` printed by the pack step. The default
destination is `packages/mcp/.release`. A successful source build alone
doesn't establish that either executable in that archive works.

- `au-mcp.js` remains the only npm bin (`au-mcp`). `au-query.js` is a
  separate Node entry point. Both launchers use shared bundled code.
  Install and test the **whole archive**, not a copy of one entry file.
- [The docs pin](docs-source.json) selects the offline guides, independently
  of the compiler checkout. The archive records the revision and hashes in
  `docs/aurelia-user-docs.manifest.json`, with no local paths.
- The manifest timestamp defaults to the LS commit time. CI sets the
  equivalent `SOURCE_DATE_EPOCH` (Unix seconds). Always compare actual
  archive hashes, even for builds from the same commit.
- `AURELIA_MCP_RELEASE_DIR` selects another staging directory.
  `AURELIA_MCP_RELEASE_VERSION` overrides the packaged version for rehearsals.
  Neither changes the published install links.

## Choose the offline guides

The packer reads Git blobs at the pinned Aurelia commit, **not** files
from the working tree. Uncommitted edits and checkout line endings won't
change the package. By default the objects come from the `aurelia` submodule.
If that checkout lacks the commit, supply an absolute
`AURELIA_DOCS_USER_DOCS_ROOT` pointing to `docs/user-docs` in a separate
Aurelia checkout that has it. Do not move the compiler submodule.
`AURELIA_DOCS_SOURCE_REVISION`, if set, must agree with the pin.

To inspect a candidate, run this from the LS root after building. In
this example, `$revision` is the full commit ID selected for review.

```powershell
node packages/mcp/scripts/release-docs.mjs $revision
```

Compare its inventory and aggregate SHA-256 with the intended change.
Update `sourceRevision` and `sha256` in the pin and choose a short
`sample.contains` from the changed prose or code in a public, readable
section. It must fit in the requested 4,000-character excerpt. Keep that
page and section anchor in the pin. The archive probe checks the installed
files and reads this section through both the installed server and CLI.

For a local comparison before changing the tracked pin, pass the same
`--docs-pin <absolute-json-file>` to `node packages/mcp/esbuild.mjs` and
`node packages/mcp/scripts/probe-release-tarball.mjs` after building.
Use separate staging directories. A local override is not the release
input: commit the reviewed pin and ensure its Git objects are available
in the release job.

## Verify the archived bytes

Pass that exact path. Use an absolute path because pnpm runs the scripts
in the package directory. If no path is supplied, the probes look for
the configured release version in the configured release directory.
They never pick the newest file. Compare both reported hashes against
the pack result, even if the filename and version have not changed.

```powershell
$archive = (Resolve-Path 'packages/mcp/.release/aurelia-ls-mcp-0.4.0.tgz').Path
pnpm --filter @aurelia-ls/mcp probe:release-tarball $archive
pnpm --filter @aurelia-ls/mcp probe:project-local-install $archive
```

For the project-local probe, the optional second argument records a receipt.
The checker defaults to TypeScript 5.9.3; set
`AURELIA_MCP_PROJECT_LOCAL_TYPESCRIPT_VERSION` for another supported
version, e.g. 6.0.3. Keep TypeScript 7 [separate-checker tests](README.md#if-the-app-uses-typescript-7)
distinct from that path. The [release host rehearsal](../../scripts/release-hosts/README.md)
can compare the same saved changes across an installed extension and MCP.
Do not infer analyzer compatibility from an editor's checker or vice versa.

Check these boundaries:

1. **Discovery**: unflagged stdio and CLI expose the
   [task reference](docs/task-comparison.md) menu. With `--expert`, the
   same entries expose the [specialist menu](docs/reference-v0.3.0.md).
   No default call should silently negotiate a different interface.
2. **Saved applications**: check project selection, workspace-relative
   source locations and template representation. Change a binding, recheck
   in the same process, compare a fresh process, verify the sibling app and
   restore. Confirm that a baseline reflects the original save, not the
   previous page. Verify the app's compiler separately.
3. **Transport**: inspect structured content as well as text. Exercise
   rejected inputs, paging and follow-ups on the issuing connection.
   Cache and low-level continuation controls belong to expert mode.
4. **Bundled guidance**: verify docs search and retrieval and the curated
   [Pattern sentinels](scripts/pattern-sentinels.mjs). The [Pattern contract](scripts/contract-pattern-semantic-diagnostics.mjs)
   checks examples delivered by the default server. Confirm every supplied
   HTML template was represented, not just that no diagnostics were returned.
   Its missing-member control must fail as intended. This is not a browser
   test of every example. Keep the [agent guidance](docs/ai-authoring.md)
   aligned with the actual tools.

The [CI workflow](../../.github/workflows/ci.yml) passes the packer's archive
path and SHA-256 to both probes. After both pass, it uploads only that
file as the `aurelia-ls-mcp-release` workflow artifact. That is not a
GitHub Release. Check the overall job outcome too: a separate source
or documentation check can still fail.

## When preparing a release

- Choose the release version separately from these development builds.
  Set the version in `package.json`. Both source launchers read that
  identity; the packer uses the same value or the explicit rehearsal
  override. Update the package README and this guide's local tarball
  example. Leave the hosted version and active install URLs unchanged.
  Move the draft from `release-notes/unreleased.md` to
  `release-notes/mcp-v<VERSION>.md`. Update the links in the root changelog.
  Replace source-only setup with the actual archive name and an example
  using the installed `au-query.js`. Check the first call, client settings
  and links to the matching reference and provider guides. Leave previous
  release notes intact.
- Rebuild from the intended commit. Run the package checks above and
  record the bytes that passed. Keep the tag, archive name,
  `package.json` version and MCP handshake consistent.
- For an approved release, tag the verified commit `mcp-v<VERSION>`.
  Attach `aurelia-ls-mcp-<VERSION>.tgz` with its matching release notes
  to that GitHub Release. For the release body, replace repository-relative
  links with absolute links to the matching tag. Open the links: a guide
  at the tag may still direct readers to the previous download.
  There is no npm publish step.
- Verify the **hosted** asset against the local archive. In a clean app
  with a supported TypeScript peer, install from the new URL and run
  `node ./node_modules/@aurelia-ls/mcp/au-query.js list`. Check
  `tools/list` through a real MCP client and try a project lookup. Also
  test the single-bin `npx` path. A temporary package-manager context
  can resolve a different checker from the project-local install.
- Promote the published version in
  [the docs contract](scripts/contract-release-docs.mjs),
  [root README](../../README.md), [Getting Started](../../docs/getting-started.md),
  the [package README](README.md) and [provider guides](docs/providers/README.md).
  Update the interface descriptions and examples too, not just the URLs.
  Check that the first tool after installation is available on the
  unflagged server, not just in `--expert` mode.
  Review the agent workflow, authoring instructions, task reference
  and current release summary together.
  Re-run `pnpm --filter @aurelia-ls/mcp contract:release-docs`.
  Preserve the instructions for users still on the previous release.
