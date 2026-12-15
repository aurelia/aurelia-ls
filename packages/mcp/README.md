# Aurelia MCP

`@aurelia-ls/mcp` is a local stdio MCP server for Aurelia projects. It exposes
semantic-runtime workspace and app analysis, curated Aurelia Patterns, and a
bundled Aurelia documentation snapshot to MCP clients.

The server makes no project-file writes. Ordinary workspace calls reconcile
source and configuration changes; source edits are applied by the MCP client or
coding agent.

## Release Status

| Surface | Version | Status |
|---|---:|---|
| [GitHub tarball](https://github.com/aurelia/aurelia-ls/releases/tag/mcp-v0.3.4) | 0.3.4 | Latest published release |
| [Protocol reference](./docs/reference-v0.3.0.md) | 0.3.0 | Current protocol |

The [0.3.4 release notes](./release-notes/mcp-v0.3.4.md) cover the current reliability improvements.
The [0.3.0 notes](./release-notes/mcp-v0.3.0.md) describe the client migration
from 0.2.0.

## Install The Published Release

Use Node `>=22.13 <25` and TypeScript `>=5.9 <7` for the MCP server.
If the app declares `typescript@7`, normal project-local npm installation
reports a peer conflict (`ERESOLVE`). Other package managers can install
with a warning instead. If the server then resolves TypeScript 7, it cannot
start: the published 0.3.4 server can fail with a `TypeError` before the
handshake. Use the [separate tools setup](#if-the-app-uses-typescript-7)
instead of overriding that check.

For an app with a supported TypeScript version, install the tarball as a
dev dependency in the Aurelia app:

```powershell
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Configure the MCP client to launch the app-local package:

```powershell
node --max-old-space-size=8192 ./node_modules/@aurelia-ls/mcp/au-mcp.js
```

In an npm workspace the executable may be under the monorepo root's
`node_modules`. From the app directory, print its installed path and use that
path in the client's Node arguments. On tool calls, pass the absolute
`workspaceRoot` you want to analyze.

```sh
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Provider-specific configuration is available for
[Codex, Claude Code, Claude Desktop, Cursor, and VS Code](./docs/providers/README.md).

For a quick trial:

```powershell
npx -y https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Direct URL `npx` runs in a temporary package-manager context. To check a
project-local install, call `aurelia_app_query` with
`queryKind=typescript-diagnostic-summary`. Expect `relation=same-package`
when the server and app share a supported TypeScript install. This compares
packages, not the command that actually builds the app.

### If the app uses TypeScript 7

Keep the app's compiler. In an empty directory **outside** the app and its
workspace, install the server with a TypeScript 6 checker:

```sh
npm init -y
npm i -D typescript@6.0.3 https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

In the provider config, replace the path to `au-mcp.js` with the printed
absolute path. Keep passing the **app's** absolute `workspaceRoot` on calls.
With a regular TypeScript 7 install in the app, expect `analyzer=6.0.3`,
`workspace=7.x` and `relation=different-version`. This is intentional.
**The server is not using a TypeScript 7 checker.**

For example, the [checker rehearsal](../../scripts/release-hosts/checker.mjs)
uses a conditional type that takes the first character of a string. With
an emoji first, both 7.0.2 and 7.1.1-rc select a different member from the
6.0.3 checker. A template can then report a missing member even though the app
typechecks. Replacing the emoji with an ASCII character removes the
disagreement in this example.

Verify a version-sensitive finding with the app's actual build before
editing. In a [side-by-side alias setup](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/),
`typescript` can name a TypeScript 6 wrapper while `tsc` runs TypeScript 7.
The wrapper's version can even differ from the API it loads. The published
0.3.4 server can report the wrapper version as the analyzer version.
Neither `same-package` nor a successful rename proves checker agreement.
The TypeScript provider selected by your editor is another independent choice.

## Tool Surface

The server registers 19 tools:

| Area | Tools |
|---|---|
| Workspace and configuration | `aurelia_workspace_overview`, `aurelia_project_configurations` |
| Managed analysis state | `aurelia_analysis_cache_overview`, `aurelia_clear_analysis_cache` |
| App discovery and summaries | `aurelia_app_query_catalog`, `aurelia_app_overview`, `aurelia_router_overview`, `aurelia_open_seam_overview`, `aurelia_diagnostic_overview` |
| App queries | `aurelia_app_query`, `aurelia_app_query_batch`, `aurelia_app_diagnostics` |
| Template queries | `aurelia_template_cursor_info`, `aurelia_template_completions`, `aurelia_template_diagnostics` |
| Patterns and bundled docs | `aurelia_pattern_menu`, `aurelia_pattern_example`, `aurelia_docs_search`, `aurelia_docs_fetch` |

The server also publishes orientation, app-query catalog, Patterns menu, and
docs-index resources, plus prompts for workspace orientation, feature
inspection, and feature authoring.

## Calling Essentials

- Use an absolute `workspaceRoot` for MCP calls. Pass host-known
  `projectRootHints` and hard `excludedWorkspaceRoots` when discovery needs the
  same boundaries as an editor or another consumer.
- Workspace responses include the normalized `workspaceDescriptor` used for
  analysis. Preserve its hints and exclusions on related calls.
- `aurelia_app_query_catalog` is workspace-independent and defines each query
  kind's analysis depth, inputs, paging, batching, and continuations.
- Semantic answers keep `result`, `selection`, and `coverage` independent.
  Exceptional states include unsupported/invalid/failed results,
  absent/ambiguous/rerouted selections, and open/truncated coverage.
- Paged answers return opaque cursors. Follow `nextCursor` when a row or byte
  limit stops the current page. In the development build, explicitly requesting
  a page of app-query results keeps the issuing app available for the next
  request by default. Don't request disposal between pages.
- In the **unreleased** build, [review framework versions](./docs/reference-v0.3.0.md#review-framework-versions-development-preview)
  with `aurelia_project_configurations`, `view: "framework"` and the selected
  `projectKey`. Inspect installed packages and active policy first. Add
  `compareTo` for a source-level comparison without changing diagnostics.
- For a [router migration inventory](./docs/reference-v0.3.0.md#review-router-migration-development-preview)
  use the same tool and project with `view: "router-migration"` and
  `compareTo: "redesign-2595-a46dfd2565"`. This development preview compares template
  links, imperative calls and guard returns with a pinned proposal, not GA.
- In the development preview, compare Vite `build` and `serve` settings with
  [two project configuration views](./docs/reference-v0.3.0.md#inspect-vite-build-and-development-settings-development-preview).
  They report saved AOT/JIT options and conflicts, not what actually ran.
- Managed sessions reconcile source and configuration changes on ordinary
  calls. Cache tools accept an optional nested `workspace` selector; omitting it
  addresses all retained sessions. TypeScript dependency-cache policy is
  process-wide. The cache-clear tool reclaims in-memory analyzer and session
  retention.

See the [0.3.0 protocol reference](./docs/reference-v0.3.0.md) for the exact
transport contract and the 18 new app-query kinds.

### Report a setup problem

Record the server or installed package version, the launch method, and the Node version and platform
that ran the server. If the server failed before the handshake, include the provider's launch error
after removing private details.

1. Call `aurelia_workspace_overview` with the same absolute `workspaceRoot` and `projectPage: {"size":5}`.
   Record the error reason or the intended project's relative location. You can use a neutral label such as
   “workspace root” or “project 2 of 3.” Follow the next page if needed.
2. If an `aurelia.project.json` is involved, pass the selected `projectKey` to
   `aurelia_project_configurations`. Use `view: "configurations"` for the application state and accepted
   version and `view: "diagnostics"` for the diagnostic kind. After a repair, save and repeat those calls
   on the same connection.
3. For checker issues, call `aurelia_app_query` with the same workspace and project, a workspace-relative
   TypeScript `sourceFilePath`, `queryKind: "typescript-diagnostic-summary"`, and `page: {"size":0}`.
   Include the analyzer version, workspace TypeScript version if available, and `versionRelation`.
   Record the compiler version from the app's build separately, and the active editor provider if relevant.

Share the reviewed summary. Raw replies and provider logs can contain absolute paths, project names, or
authored text. Aurelia does not upload this support information.

## Patterns, Docs, And Agent Guidance

Use `aurelia_pattern_menu` to select a curated authoring starting point and
`aurelia_pattern_example` to fetch it by stable `patternId`. Adapt the returned
source, then run relevant `support.followUp` semantic-runtime checks.

Use `aurelia_docs_search` and `aurelia_docs_fetch` for framework context from
the docs snapshot bundled with the package. These tools require no runtime web
requests. Persistent project-rule text lives in
[Aurelia AI Authoring Guidance](./docs/ai-authoring.md).

## Develop From Source

Requires Node >=22.13 <25 and a clone with the `aurelia/` submodule initialized:

```powershell
pnpm install
pnpm bootstrap:aurelia
pnpm --filter @aurelia-ls/semantic-runtime build
pnpm --filter @aurelia-ls/mcp build
pnpm --filter @aurelia-ls/mcp test
```

Run the built server or invoke focused tools without restarting an MCP client:

```powershell
pnpm --filter @aurelia-ls/mcp exec au-mcp
pnpm --filter @aurelia-ls/mcp dev:invoke -- workspace-overview --workspaceRoot C:\absolute\path\to\app
pnpm --filter @aurelia-ls/mcp dev:invoke -- app-query-catalog --group template
```

Release packaging and verification are documented in [RELEASE.md](./RELEASE.md).

### Direct CLI for local comparisons

The development CLI calls the same strict operations as stdio, without an
MCP client or daemon. It reads saved files. From the repository root:

```sh
node packages/mcp/out/query.js list
node packages/mcp/out/query.js app-query --help --json
node packages/mcp/out/query.js workspace-overview --workspaceRoot . --projectPageSize 5
node packages/mcp/out/query.js docs-search --query "route parameters" --json
```

Use the short commands or exact public tool names. Text is the default;
`--json` returns the MCP structured content. Pass a JSON arguments object
with `--input` or read one from stdin with `--input -`. For one retained
session, `--jsonl` processes a line at a time: each input is
`{"name":"aurelia_pattern_menu","arguments":{"query":"form"}}`, for example.
Each nonblank line produces one JSON result or error; an invalid call does
not discard later lines. Use the same session for opaque app cursors.
The existing `dev:invoke` command still defaults to JSON.

For private testing only, set `AURELIA_MCP_RELEASE_DIR` to a new scratch
directory and run `node packages/mcp/esbuild.mjs --with-cli` after building.
Run `node <installed-package>/au-query.js` alongside `au-mcp.js`. The usual
packaging command and the public package do not add another npm executable.

The [opt-in task interface](./docs/task-comparison.md) uses a separate
server and the CLI's `--tasks` mode. It is an experiment, not a replacement
for the expert protocol above.
