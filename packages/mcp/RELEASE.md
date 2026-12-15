Requires Node >=22.13 <25.

# GitHub Tarball Release

MCP releases are distributed as GitHub Release tarballs until npm
publishing is available. The tarball contains bundled `au-mcp.js`, a generated
`package.json`, and an offline Aurelia docs corpus snapshot under `docs/`; the
workspace package stays private and keeps its workspace dependencies on
semantic-runtime and patterns.

## Build The Tarball

```powershell
pnpm --filter @aurelia-ls/mcp release:pack
```

The command builds the patterns, semantic-runtime, and MCP projects, bundles
`packages/mcp/out/server.js`, leaves public dependencies external, copies
`aurelia/docs/user-docs` into
`packages/mcp/.release/package/docs/aurelia-user-docs`, writes
`docs/aurelia-user-docs.manifest.json`, and creates a tarball under
`packages/mcp/.release`.

Set `AURELIA_DOCS_USER_DOCS_ROOT` to package a different checked-out docs root,
or `AURELIA_DOCS_SOURCE_REVISION` to override the revision recorded in the
manifest. Packaging fails if the docs root is missing.

Run the packaged install smoke before uploading the artifact:

```powershell
pnpm --filter @aurelia-ls/mcp contract:release
pnpm --filter @aurelia-ls/mcp release:pack
pnpm --filter @aurelia-ls/mcp probe:release-tarball
pnpm --filter @aurelia-ls/mcp probe:project-local-install
```

The release contract checks release documentation, adversarial MCP transport
behavior, continuation pass-through, and every curated pattern example through
semantic-runtime app diagnostics.

The main CI workflow runs the same MCP release contract, packages the tarball,
probes the packaged tarball, probes the project-local install path, and uploads
the generated `.tgz` as the `aurelia-ls-mcp-release` workflow artifact. CI does
not create the GitHub Release; the tag and release upload remain an explicit
maintainer step.

The release probe installs the tarball into a temporary project, verifies the
bundled docs manifest, lists the pattern/docs tools and resources, fetches a
pattern example with `support.followUp` semantic-runtime hints, and calls
`aurelia_docs_search` plus `aurelia_docs_fetch` against the installed package.
It also checks the current guarded catalog size of 49 patterns and catalog
sentinels such as `template.dom-ref`, `resource.custom-attribute`,
`router.active-navigation`, `service.fetch-interceptor`,
`router.relative-context-navigation`, `component.dynamic-composition`,
`service.fetch-cache-policy`, `collection.pagination`,
`collection.server-query`, `collection.virtual-repeat`,
`collection.batch-selection`, `form.file-upload`, `form.validation-submit`,
`form.server-validation-errors`, `router.auth-session-guard`,
`localization.i18n-locale-service`, `dialog.confirm-edit`,
`resource.template-controller`, and `template.portal-overlay`
through natural menu searches and example fetches.

The same tools-directory server reads a separate app before and after its dependencies are
installed. The probe checks the missing-module diagnostic and TypeScript package relation
on both sides of the install, along with an independently verifiable template error.

The project-local install probe installs the tarball with npm in a disposable workspace containing
a Vite convention app, an explicit app with an inline template, and a local resource package. It
compares the archive's integrity with the installed lockfile and confirms both apps use the same
TypeScript package as the analyzer. Through stdio it checks sibling and library resolution,
project-scoped retention, paging, and rejected cursors. In each app it saves a typo at the
template's member token, checks the exact finding in the same process and a fresh process,
checks the unaffected app, and restores the original source.

The retention check first issues an unpaged one-off query. It then requests
an explicit page, follows its cursor and checks that disposing the selected
app leaves its retained neighbor intact. A page request is not a one-off
control, even if the answer fits on a single page.

For a comparison with an installed extension, use the
[release host rehearsal](../../scripts/release-hosts/README.md). Keep
TypeScript 7 coexistence results separate from the supported checker cases.

The default checker is TypeScript 5.9.3. Set `AURELIA_MCP_PROJECT_LOCAL_TYPESCRIPT_VERSION` to
select another supported checker, such as `6.0.3`. To save a JSON receipt for specific release
bytes, run the script from the repository root and pass the tarball and receipt paths.

```powershell
node packages/mcp/scripts/probe-project-local-install.mjs <tarball.tgz> <receipt.json>
```

The receipt includes the archive and installed executable hashes, resolved dependency versions,
diagnostic locations, query timings, and one final process-memory sample. The timings include the
tool call after connection. The sample describes this workload on the recorded host.

## Promote Published Documentation

Source documentation can target the next MCP protocol while install guidance
continues to identify the last hosted tarball. Before creating the 0.3.4 tag:

1. Set `publishedReleaseVersion` to `0.3.4` and `previousPublishedReleaseVersion`
   to `0.3.3` in `scripts/contract-release-docs.mjs`.
2. Promote the MCP release/status/install links in the root README,
   `docs/getting-started.md`, the package README, and every provider guide from
   0.3.3 to 0.3.4, and remove the package README's source-versus-published
   transition wording.
3. Run `pnpm --filter @aurelia-ls/mcp contract:release` again.

Do not create the tag while any current install surface still identifies
0.3.3 as the published release. Historical release notes and the current
protocol reference are excluded from that promotion.

## GitHub Release Flow

```powershell
git tag mcp-v0.3.4
git push origin mcp-v0.3.4
gh release create mcp-v0.3.4 packages/mcp/.release/aurelia-ls-mcp-0.3.4.tgz --title "Aurelia MCP 0.3.4" --notes-file packages/mcp/release-notes/mcp-v0.3.4.md
```

Do not add npm publish steps to this flow yet.

## Recommended Project-Local Install

For an app with TypeScript `>=5.9 <7`, install the tarball as a dev
dependency in the Aurelia app being analyzed. For TypeScript 7, use
[separate tools](README.md#if-the-app-uses-typescript-7) instead.

```powershell
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Then configure the MCP server from that project:

```json
{
  "mcpServers": {
    "aurelia": {
      "command": "node",
      "args": ["./node_modules/@aurelia-ls/mcp/au-mcp.js"]
    }
  }
}
```

If the MCP client does not launch servers with the project as its working
directory, use the absolute path to `node_modules/@aurelia-ls/mcp/au-mcp.js`
instead. This local install path is preferred because `au-mcp` statically
imports TypeScript, and Node resolves that import from the package install
context. Installing inside the app makes the analyzer TypeScript package line up
with the app's own TypeScript package when the peer dependency is satisfied.

Provider-specific config snippets live in
[docs/providers](./docs/providers/README.md).

Persistent AI authoring rules live in
[docs/ai-authoring.md](./docs/ai-authoring.md). Release verification should
confirm this file remains linked from README/release notes and continues to
teach the Patterns/docs/`support.followUp` workflow, semantic-runtime
diagnostics, DI-owned shared state, router transactions, app-builder exclusion,
and router-direct exclusion.

When asking an AI to set this up, the useful instruction is:

```text
Check the app's TypeScript version before installing Aurelia MCP. Use the project-local setup for a supported peer or the separate tools setup for TypeScript 7. Configure my client using packages/mcp/docs/providers. Call aurelia_app_query with queryKind=typescript-diagnostic-summary and report the analyzer and workspace versions separately from the app's build compiler.
```

Run the local-install smoke before treating this path as release-ready:

```powershell
pnpm --filter @aurelia-ls/mcp probe:project-local-install
```

## Quick Trial Install

Use the release asset URL directly in an MCP client config:

```json
{
  "mcpServers": {
    "aurelia": {
      "command": "npx",
      "args": ["-y", "https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz"]
    }
  }
}
```

Direct URL `npx` is convenient for smoke testing, but it installs the server in
a temporary package-manager context. TypeScript diagnostics may therefore
reflect that temporary install context unless the MCP-reported TypeScript
environment says `relation=same-package`. Use a project-local install for
supported peers. Check version-sensitive findings against the actual build
even when the versions match, particularly with aliases.

Do not recommend global installs for ordinary users. A global install
can be useful for maintainers, but it is easy to mistake global TypeScript
resolution for project-local `tsc` behavior.

Each release uses a new tag and asset URL. Update configs to the new URL
after each release so npx caches cannot serve a stale build.

## Post-Upload Smoke

After uploading the release asset, run a real hosted-URL smoke before sharing
the docs:

```powershell
npx -y https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

For a full check, point an MCP client at the same URL and run
`aurelia_workspace_overview` on a small Aurelia project.
