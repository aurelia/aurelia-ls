# Getting Started

Already using Aurelia tooling? See [upgrading one host at a time](#upgrading-one-host-at-a-time) before changing the project file.

## Using the VS Code Extension

Install the Aurelia 2 extension from the Marketplace:

```text
ext install AureliaEffect.aurelia-2
```

Open a filesystem-backed Aurelia 2 project. In the default `auto` activation
mode, dependency manifests, an exact `aurelia.project.json`, or an already-open
Aurelia entry source provide candidate evidence. Semantic-runtime confirms the
project shape before the extension retains the language-server session.

Use these quick checks after activation:

- Hover a custom-element tag to see its resource identity and Aurelia kind.
- Ctrl+click a supported tag, attribute, member, or route token to navigate to
  source.
- Type `<` inside a template to request element completions.
- Open **Aurelia Resources** in Explorer to browse the admitted workspace roots'
  resource inventory.
- Run **Aurelia: Go to Resource...** to search admitted resource rows.

If discovery fails, use **Open Aurelia Output** from the view or affected
project row. The client channel is **Aurelia LS (Client)**; each active root has
an **Aurelia Language Server (`<workspace-folder-name>`)** channel.

Set `aurelia.activationMode` per workspace folder for unusual layouts:

- `auto` uses candidate evidence followed by semantic project confirmation;
- `on` explicitly keeps tooling active;
- `off` excludes the folder and its complete subtree from analysis by this
  VS Code extension. It does not configure separately launched MCP servers,
  CLI processes or agents.

Version 0.5.5 of the extension supports VS Code 1.91+ and filesystem-backed local workspaces.
Virtual workspaces are unsupported; remote development is outside the
release-tested host envelope.

### Optional project configuration

Add `aurelia.project.json` at an exact project root when the project needs a
durable authored-source exclusion or semantic finding presentation shared by
the editor and MCP:

```jsonc
{
  "version": 1,
  "authoredSources": {
    "excludedRoots": ["generated"]
  },
  "findings": {
    "aurelia.analysis.dynamic-registration-spread": "warning"
  }
}
```

The file is optional. See [Project Configuration](./project-configuration.md)
for both supported formats.

### Trying a cross-file rename in a source build

Open an app with a bindable such as
`@bindable({ attribute: 'display-label' }) labelText`. Place the cursor on
`labelText` in the class and run **Aurelia: Preview Rename**. Enter a new
member name. The class and template read should change, but a consumer's
`display-label.bind` is a public name, not another spelling to replace.

Select a replacement to compare the file. Close the active diff tab to return,
then choose **Apply All Changes** and **Apply Rename**, or cancel. If you
changed a dependency during review, the command can refuse the old plan.
Start a fresh preview rather than applying the old edits by hand.
For immediate editing, use F2. See [Rename](../packages/vscode/README.md#rename)
for the distinction from VS Code's built-in Refactor Preview.

If you switch to another file and close the preview in the background,
the picker stays closed so you can keep typing. Starting another Aurelia
project review also cancels the previous one. If the language service
restarts while F2 is open, dismiss the old input and start a fresh rename
once the project is active again.

### Reviewing a framework upgrade in a source build

Leave your configuration alone for a comparison. Open an application template
and run **Aurelia: Review Framework Version**. In MCP, inspect the active
rules with `aurelia_framework`, then use `aurelia_migration` with an
explicit target. If you are actually developing
against an unpublished framework revision, you can instead select a pinned
interpretation for ordinary editing. See [Framework versions](./framework-versions.md)
for an example, the difference between those operations and how to switch back.

### Embedded CSS and JavaScript diagnostics

A proved template with Aurelia interpolation in an enabled embedded CSS or
JavaScript region uses **Aurelia HTML** mode. You can write expressions such
as `style="width: ${progress}%"` while keeping Problems for malformed CSS and
JavaScript at their authored locations. Removing the last such interpolation
returns the template to normal HTML mode. Unowned HTML uses VS Code's normal
validators.

To turn off embedded CSS and JavaScript Problems throughout a workspace
folder's owned templates, set `aurelia.templateDiagnostics.suppressNative`
to `true`. This also suppresses genuine embedded findings. **Aurelia HTML**
participates in HTML editing features, but language-scoped settings, snippets
and formatter selection can differ. The per-language validation settings and
the full policy are described in the [extension's diagnostic reference](../packages/vscode/README.md#diagnostics).

## Using the MCP Release

`@aurelia-ls/mcp` is a local MCP server for source-grounded Aurelia analysis,
curated Patterns, and bundled Aurelia docs. The MCP server makes no project-file
writes; cache management changes only in-memory analysis state.

If you [build from source](#building-from-source), use the
[agent workflows](./agent-workflows.md) and [task reference](../packages/mcp/docs/task-comparison.md).
From this checkout, `node packages/mcp/out/query.js list` shows the default
menu. Pass `--expert` before `list` for the older query interface.

The following commands install **MCP 0.3.4**, the latest hosted release.
It has the [older interface](../packages/mcp/docs/reference-v0.3.0.md)
and no separate CLI.

For TypeScript 7 apps, use [separate tools with a TypeScript 6 checker](../packages/mcp/README.md#if-the-app-uses-typescript-7).
For TypeScript `>=5.9 <7`, install the hosted release inside the Aurelia app:

```bash
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Configure the MCP client to launch the app-local package:

```bash
node --max-old-space-size=8192 ./node_modules/@aurelia-ls/mcp/au-mcp.js
```

Provider-specific examples are in the
[MCP provider setup guides](../packages/mcp/docs/providers/README.md).

After restarting the client with the hosted release, call `aurelia_app_query` with
`queryKind=typescript-diagnostic-summary`. Project-local installation should
report `relation=same-package`. A separate TypeScript 6 checker alongside
TypeScript 7 reports `different-version` by design. Verify version-sensitive
findings with the compiler that actually builds your app.

## Upgrading one host at a time

The VS Code extension and MCP server are separate installations. Updating one does not update
the other, and neither upgrades the Aurelia packages in your app.

**Keep using `"version": 1` in `aurelia.project.json` while anyone uses
the 0.5.5 extension or MCP 0.3.4.** Those versions reject the entire version 2
file. A generated directory you excluded can reappear in analysis. You don't
need a new file format to compare framework versions. See
[sharing a configuration and rolling back](project-configuration.md#sharing-a-configuration-and-rolling-back).

| If you updated… | What to check |
|---|---|
| Only VS Code | Open a template or script in the workspace. In the source build, use **Aurelia: Check Active File** to check its current project and analysis scope. MCP 0.3.4 still uses the [query interface](../packages/mcp/docs/reference-v0.3.0.md). |
| Only MCP | Inspect the connected tool list. If it shows `aurelia_map`, use the new [task interface](../packages/mcp/docs/task-comparison.md). To retain the query menu on the new server, put `--expert` **after the script path**. An older extension won't gain new commands. |
| Both | Reconnect the MCP client and review saved instructions and tool permissions for the chosen menu. Check the same file and project in both hosts. Remember the editor can see unsaved changes; MCP reads disk. |

If you roll back MCP, restore its previous package, lockfile, launch command
and matching client rules together. Restart the server. An already-running
process can still be serving the old menu. See
[switching clients](../packages/mcp/docs/task-comparison.md#switching-clients).

## Building From Source

Requirements:

- Node >=22.13 <25
- pnpm 11.5.2
- Git submodules

```bash
git clone --recurse-submodules https://github.com/aurelia/aurelia-ls.git
cd aurelia-ls
pnpm install
pnpm bootstrap:aurelia
pnpm build
```

Workspace overrides link Aurelia framework packages from the `aurelia/`
submodule. `pnpm bootstrap:aurelia` installs that linked workspace's dependency
closure without running lifecycle scripts.

## Running Tests

See [Choosing a test](testing.md) for what each suite can establish and how
to exercise a workspace that changes while a file is open.

Run the fast product check after changing diagnostics or either product adapter.

```bash
pnpm test:product:fast
```

This compiles the product TypeScript incrementally, starts the language server
and MCP server over stdio, and exercises the VS Code support-report service with
a simulated host. It checks diagnostic reuse and invalidation after an unsaved
edit, distinguishes cancellation from server failure, and verifies the redacted
first-failure and recovery evidence. MCP checks cover resource lookup and the
exact range of a missing template member. Release qualification also exercises
the installed artifacts and native editor.

Run the root build and workspace Vitest suite:

```bash
pnpm test
```

The current IDE release gates are separated by responsibility:

```bash
# Semantic-runtime, conformance, and cross-surface assurance
pnpm test:ide:assurance

# Language-server and VS Code suites
pnpm test:language-server
pnpm test:vscode

# Support and packaging contracts
pnpm test:ide:support
```

`pnpm test:ide` builds the IDE packages and runs the language-server and VS Code
suites. `test:ide:assurance` covers semantic-runtime, conformance, and lanes.

Real Extension Host acceptance is available through:

```bash
pnpm test:vscode:extension-host:release
```

The command runs current stable and VS Code 1.91 sequentially for local use.
CI runs the two lanes in parallel. The release workflow additionally installs
the single packaged VSIX into isolated current/minimum hosts and publishes that
same artifact after both lanes pass.

To check the actual F2 input, picker, diff and confirmation dialogs on a
local build, see the [installed workbench journeys](../scripts/editor-workbench/README.md).
For a worked example with an upgrade target, a shared link and a change to
one router call, see [reviewing a router migration](router-migration.md).

For a bundled server stack location, download the private
`<vsix-name>-server-source-map` artifact from that release's packaging run
(retained for 90 days). Use the manifest and map from that same artifact.
For a local candidate use its own `.manifest.json` and
`packages/vscode/dist/server/main.cjs.map`. Maps are not in the VSIX.

From the checkout root, pass the report's `serverBundleSha256` and one-based
line and column. The command checks the bundle hash against the receipt and
the map bytes against `toolsAndInputs.serverSourceMap` before looking up the
frame. An older receipt without a map fingerprint can still identify the
bundle but cannot verify that pairing. Do not substitute a newer build's map.

```sh
node packages/vscode/scripts/vsix-artifact.mjs resolve-frame "$manifest" "$map" "$serverBundleSha256" 803 12345
```

## Developing the Extension Locally

1. Open the repository in VS Code.
2. Press F5 or choose **Run → Start Debugging**.
3. Select **Run Extension (with Hello World workspace)**.

The pre-launch task builds and bundles the extension, then opens
`fixtures/hello-world` in a new Extension Development Host. Change the launch
arguments in `.vscode/launch.json` to use another project.

## Next Steps

- Read the [VS Code extension reference](../packages/vscode/README.md).
- Read the [MCP package and protocol reference](../packages/mcp/README.md).
- Review [Project Configuration V1](./project-configuration.md) before adding
  `aurelia.project.json`.
- Read the [Architecture](./architecture.md) overview for contributor-facing
  ownership and data flow.
