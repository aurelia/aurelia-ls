# Aurelia MCP

Use `@aurelia-ls/mcp` to find the source behind an Aurelia feature,
explain a binding, review an upgrade or check the effects of a saved edit.
It runs locally over stdio. The analyzer makes **no project-file writes**.
It does not run your app. The editor can see unsaved changes that the
server cannot.

## Which interface do I have?

| Build | Unflagged `au-mcp` | How to start |
| --- | --- | --- |
| Source build · `0.4.0-dev.0` (unreleased) | [Eight tasks](docs/task-comparison.md) and a matching CLI | [Build locally](#develop-from-source) |
| [Published 0.3.4](https://github.com/aurelia/aurelia-ls/releases/tag/mcp-v0.3.4) | [19 query tools](docs/reference-v0.3.0.md), no separate CLI | [Install the published release](#install-the-published-release) |

**Upgrading an existing client?** The server name and executable are still
`au-mcp`. The default tool names have changed. Check the connected client's
tool list before copying examples or setting permissions:

- `aurelia_map` means you're using the new interface. Start there with
  `{"workspaceRoot":"/absolute/path/to/your/app"}`, or supply a
  workspace-relative `filePath` to find its owner. For multi-root setups,
  check [workspace boundaries](docs/task-comparison.md#workspace-boundaries)
  rather than assuming the MCP server inherited VS Code folder settings.
- `aurelia_workspace_overview` means you're using the specialist interface.
  For an existing integration that needs those calls, start the **new** server
  with `--expert` after the script name. No flag is needed on 0.3.4.
  This selects a separate menu, not a byte-for-byte reproduction of 0.3.4.

See [switching clients](docs/task-comparison.md#switching-clients) for
renamed operations and the differences in selectors. Restart the client,
refresh cached tool lists and review prompts and allowlists. Don't infer
the available tools from the server name or an old client transcript.

## Develop From Source

Use Node `>=22.13 <25` and the [repo build prerequisites](../../docs/getting-started.md#building-from-source).
From the checkout root with the `aurelia/` submodule initialized:

```sh
pnpm install
pnpm bootstrap:aurelia
pnpm --filter @aurelia-ls/mcp build
node packages/mcp/out/query.js list
```

For MCP, configure your client to run `node` with the absolute path to
`packages/mcp/out/server.js`. For a terminal-only check, try the included
example from the same checkout:

```sh
node packages/mcp/out/query.js map --workspaceRoot packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces --filePath src/product-card.html
```

For a real app, point `--workspaceRoot` at the app's workspace. Select the
right project before interpreting a check. `check --view summary` reports
which templates were represented as well as which findings were returned.
The result is not proof of an error-free app. To see the exact output fields,
use `--json` on the same command.

To try the same tools from another project, install the archive path
printed by [the local build](RELEASE.md) instead of the hosted URL:
`npm i -D /absolute/path/to/your-build.tgz`. Use a project with a
supported checker or the [separate tools setup](#if-the-app-uses-typescript-7).

A locally built tarball includes `au-mcp.js` and
`au-query.js` beside their shared code and docs. Install the package as a
unit. Only `au-mcp` is an npm bin. Start the CLI with
`node ./node_modules/@aurelia-ls/mcp/au-query.js list` in a project-local
installation. If your client starts elsewhere, use absolute paths.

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

For a quick trial of **0.3.4**:

```powershell
npx -y https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Direct URL `npx` runs in a temporary package-manager context. To check a
project-local install of 0.3.4, call `aurelia_app_query` with
`queryKind=typescript-diagnostic-summary`. Expect `relation=same-package`
when the server and app share a supported TypeScript install. This compares
packages, not the command that actually builds the app.

### If the app uses TypeScript 7

Keep the app's compiler. In an empty directory **outside** the app and its
workspace, install the server with a TypeScript 6 checker. The example
uses the published release. For the new task tools, replace the URL with
your local archive path:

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

## Check the setup before sharing a report

1. Record the entry point, launch mode, Node and package versions. If the
   handshake fails, inspect stderr. The new server and CLI check the actual
   TypeScript API they load (stable `>=5.9 <7`), even if your package manager
   only warned about an incompatible peer. The app can use a different
   compiler with the [separate tools setup](#if-the-app-uses-typescript-7).
   If only a tool is missing, verify discovery and the client's allowed tools
   before changing the project.
2. On the new default, run `aurelia_map` with `view: "projects"`. Confirm
   the intended root, then run `aurelia_check` for that project. Inspect
   `templateScope`, the reported TypeScript versions and any coverage limits.
   Use `aurelia_framework` to check active package and rule selections.
   For Vite, compare `view: "build"` and `view: "serve"` separately.
3. On 0.3.4 or in expert mode, use `aurelia_workspace_overview` with
   `projectPage: {"size":5}`, then `aurelia_app_query` with the returned
   project key and `queryKind: "typescript-diagnostic-summary"`. For project
   configuration issues, see [the configuration inventory](../../docs/project-configuration.md).
4. State what happened after saving and repeating the call on the same
   connection. Include the app's actual build result, separately from
   analyzer findings. Review all shared output first: client logs and
   raw replies can include file paths, project names and authored code.

## Further reading

- [Tasks, CLI examples and expert-mode migration](docs/task-comparison.md)
- [Agent workflows](../../docs/agent-workflows.md) and [copyable agent guidance](docs/ai-authoring.md)
- [Review framework versions](../../docs/framework-versions.md) and [router migration](../../docs/router-migration.md)
- [Published release notes](release-notes/mcp-v0.3.4.md) and [expert reference](docs/reference-v0.3.0.md)
- [Package and verify a local build](RELEASE.md)
