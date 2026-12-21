# Working on the language tools

To try the tools on an Aurelia app, [investigate a report that exports
the wrong day](getting-started.md). To work on the tools themselves,
build this repository. The development launcher opens a different sample,
a product catalog.

## Build from source

Use Node.js `>=22.13 <25`, pnpm 11.5.2 and Git with submodules.

```sh
git clone --recurse-submodules https://github.com/aurelia/aurelia-ls.git
cd aurelia-ls
pnpm install
pnpm bootstrap:aurelia
pnpm build
```

An existing clone missing the framework sources needs
`git submodule update --init --recursive` before installation. The workspace
links Aurelia packages from the `aurelia/` checkout. `bootstrap:aurelia` runs
`npm ci --ignore-scripts` there and then builds the framework. Repeat it
when the linked packages change.

`pnpm build` runs the [TypeScript project build](../tsconfig.json).
It doesn't install an extension or replace a running MCP server.

### Try an edit in VS Code

Open this repository in VS Code. In **Run and Debug**, select **Run
Extension (with Hello World workspace)** and press **F5**. The
[pre-launch task](../.vscode/tasks.json) builds the TypeScript projects
and bundles the extension. The second window opens
[the catalog](../fixtures/hello-world).

In `src/components/product-card.ts`, put the cursor on `labelText`. Press
**F1**, run **Aurelia: Preview Rename** and enter `headingText`. You should
see edits in the component class and its own template. The caller in
`src/my-app.html` keeps the public name `display-label`. Press Escape to
leave the sample unchanged.

For another application, change the folder argument in the
[launch configuration](../.vscode/launch.json). To produce the extension
bundle without starting VS Code, run `pnpm build:ide`.

### Ask the same question from a terminal

From this checkout, start `node packages/mcp/out/query.js --jsonl`.
Send this line to ask for the same edits on the saved catalog:

```json
{"name":"rename","arguments":{"workspaceRoot":"fixtures/hello-world","filePath":"src/components/product-card.ts","line":10,"character":46,"expectedText":"labelText","newName":"headingText"}}
```

Look for the two edits and the preserved alias. To [recheck the plan](../packages/mcp/docs/task-comparison.md#explain-and-rename-a-token),
send the returned `recheckCall` in the same process. For a coding agent,
[point the client at this build](../packages/mcp/README.md#develop-from-source)
and restart the server after you rebuild it.

## Where to make a change

Take the card rename. If both tools want to edit the caller, look at how
the analyzer connects a bindable to its public name. If the edits were right
but only the class looks restored after Undo, compare each open document
with its file on disk. A restored template can still be waiting for a save.
The [workbench checks](../scripts/editor-workbench/README.md) reproduce this
with `--only closed` (F2) and `--only preview-draft` (Preview Rename).

| Question | Where to look |
| --- | --- |
| What does the binding mean? | [Semantic runtime](../packages/semantic-runtime/README.md) builds the project model, resolves template expressions and computes edits. |
| Which files and versions did the editor use? | [Language server](../packages/language-server) keeps open documents in sync and translates answers into LSP messages. |
| What did VS Code show or apply? | [Extension](../packages/vscode) handles commands, previews, navigation and workspace edits. |
| What did an agent receive? | [MCP and CLI](../packages/mcp/README.md) select a project and answer from saved files. [Patterns](../packages/patterns/README.md) supplies examples and the bundled docs. |
| What reached the browser? | The private [compiler](../packages/aot/README.md), [Vite plugin](../packages/aot-vite/README.md) and [browser checks](../packages/aot-assurance/README.md) cover a separate build path. See the [private installation guide](../packages/aot-vite/PRIVATE-INSTALL.md). |

See [Architecture](architecture.md) for the boundaries between packages.
[Atlas](../packages/atlas/README.md) can trace a declaration or find the
earlier decision behind it.

## Running tests

Start with the [test that can distinguish the bug from the fix](testing.md).
After changing diagnostics, the editor integration or MCP, try
`pnpm test:product:fast`. It starts real servers over stdio but uses a
simulated editor for the support report. To check a picker, a diff or an F2
rename, use the [installed workbench journeys](../scripts/editor-workbench/README.md).

| Command | What it runs |
| --- | --- |
| `pnpm test` | Root build and the suites selected by [Vitest](../vitest.config.ts). |
| `pnpm test:ide:assurance` | Semantic runtime tests, conformance checks, selected contracts and [LSP scenarios](../packages/lane-harness/README.md). |
| `pnpm test:ide` | IDE build and both the language server and VS Code suites. Run either alone with `pnpm test:language-server` or `pnpm test:vscode`. |
| `pnpm test:ide:support` | A smaller set of support and packaging checks across platforms. |
| `pnpm test:vscode:extension-host:release` | Real Extension Host tests on current stable and VS Code 1.91, one after the other. |

A release also needs tests of the actual packages. See the [VS Code workflow](../.github/workflows/publish-vscode.yml),
[MCP packaging guide](../packages/mcp/RELEASE.md) and
[installed editor and MCP checks](../scripts/release-hosts/README.md).

For a Marketplace release, check that the `AureliaEffect` publisher trusts
`aurelia/aurelia-ls` and `publish-vscode.yml` through Trusted Publishing.
The workflow uses the VSIX that passed both installed-host tests. Dispatch
from the matching `vscode-v<version>` tag to publish. With **Publish**
off, the workflow still attests the package but doesn't test Marketplace
authorization.

## Locate a server error in source

A support report can identify a line in a minified language server. Use
the map from the build that produced that server. A map from your own
checkout can give you a convincing location in the wrong function.

For a release, download the private `<vsix-name>-server-source-map`
artifact from the packaging run (retained for 90 days). Use the manifest
and map in that artifact. For a local candidate, keep its `.manifest.json`
with `packages/vscode/dist/server/main.cjs.map` before another build replaces
the map. The VSIX doesn't include it.

From the repository root, supply those paths, the report's
`serverBundleSha256` and the **one-based** line and column from the frame:

```sh
node packages/vscode/scripts/vsix-artifact.mjs resolve-frame "$manifest" "$map" "$serverBundleSha256" 803 12345
```

The command checks the bundle hash and compares the map with
`toolsAndInputs.serverSourceMap` in the manifest. An older manifest without
a map fingerprint can identify the bundle but can't verify the pairing.
