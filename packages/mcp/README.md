# Aurelia MCP

An account picker shows the new account, but the invoice still goes to the
old one. Your agent can find `selected.bind` in a search. To tell whether
that binding can write a change **back** to the invoice, it also needs to
know which component the template uses and what binding mode applies there.

The Aurelia MCP server answers questions like that from the saved files in
your project. It runs locally over stdio. It doesn't write to your project
or run your app. Your coding agent may have other tools that do both.

[Install the release](#install-the-published-release) · [Connect a client](docs/providers/README.md) · [Try the CLI from source](#develop-from-source)

## Install the published release

Use Node.js `>=22.13 <25`. The [0.3.4 release](https://github.com/aurelia/aurelia-ls/releases/tag/mcp-v0.3.4)
uses the TypeScript compiler API, versions `>=5.9 <7`. If your app uses
TypeScript 7, [install the tools separately](#if-the-app-uses-typescript-7).

Otherwise, run these commands in the app directory. The first installs the
server from GitHub Releases. The second prints the script path you'll
give your client, even if npm installed it at the root of a monorepo.

```sh
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Set the client's command to `node` and pass the printed path as one
argument. For example, a client starting in the app directory with a local
install can run:

```sh
node --max-old-space-size=8192 ./node_modules/@aurelia-ls/mcp/au-mcp.js
```

See the configuration for [Codex](docs/providers/codex.md),
[Claude Code](docs/providers/claude-code.md), [Claude Desktop](docs/providers/claude-desktop.md),
[Cursor](docs/providers/cursor.md) or [VS Code](docs/providers/vscode.md).

### Ask about a binding

For the [sample catalog](../../docs/getting-started.md), ask your agent:

> Use `aurelia_app_query` to check `display-label.bind` on the product card
> in `src/my-app.html`. Does a change inside the card update the item's name?
> Show me which component you found and the binding mode at that use.

These are the arguments for that call. Replace the root with the absolute
path to your copy. Line and character start at zero.

```json
{
  "workspaceRoot": "/absolute/path/to/hello-world",
  "queryKind": "template-cursor-info",
  "cursor": { "filePath": "src/my-app.html", "line": 31, "character": 11 }
}
```

Look for `custom-element product-card` and `effective=toView`. The card
receives the name, but the binding doesn't write back to the item.
If you see `custom-attribute display-hint`, you found the **other**
`display-label`. For a different app, put the cursor inside the attribute
name in your own template.

In a workspace with several apps, use `aurelia_workspace_overview` to find
the right `projectKey`. Include it on the next call. Paths still start at
`workspaceRoot`, not the subfolder containing the selected app.

For a quick trial without adding a dependency, the client can also start
the server with:

```sh
npx -y https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

This runs from a temporary package installation. It can pick a different
TypeScript version from the one inside your project.

### If the app uses TypeScript 7

Keep your app's compiler. In an empty directory **outside** the workspace,
install the server with its own checker:

```sh
npm init -y
npm i -D typescript@6.0.3 https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Point the client at the printed script. Keep `workspaceRoot` pointed at
**your app**. The server analyzes it with TypeScript 6. The app can still
build with 7.

### Why the checker matters

In [one test](../../scripts/release-hosts/checker.mjs), a conditional type
takes the first character of a string. With an emoji at the start, TypeScript
6.0.3 and the native compilers 7.0.2 and 7.1.1-rc select different members.
A template can report a missing member even though the app typechecks.
An ASCII first character makes the disagreement disappear.

Check version-sensitive findings with the app's own build. In a
[side-by-side installation](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/),
`typescript` can be a wrapper for a TypeScript 6 API while `tsc` runs 7.
Even `same-package` doesn't tell you which command built the app. Server
0.3.4 can report the wrapper's version rather than the API's version.

## Develop from source

The current checkout (`0.4.0-dev.0`, unreleased) has eight task tools and
a CLI. You can try the same binding as above without a coding client. From
a [prepared checkout](../../docs/development.md#build-from-source), run:

```sh
pnpm --filter @aurelia-ls/mcp build
node packages/mcp/out/query.js explain --workspaceRoot fixtures/hello-world --filePath src/my-app.html --line 31 --character 11
```

Look for `display-label → labelText` and `Mode here: toView`. Change the
position to `--line 20 --character 21`. The binding mode is the same.
Which file declares the property now?

Use `node packages/mcp/out/query.js list` to see the other commands. The
[agent walkthrough](../../docs/agent-workflows.md) shows why a change to
one component can alter two screens without producing a single error.

To connect your MCP client, give `node` the absolute path to
`packages/mcp/out/server.js` instead. Restart the server after rebuilding.
If you prefer an installed copy, [pack a local archive](RELEASE.md) and
install the entire tarball instead of the hosted URL. For a TypeScript 7
app, make that substitution in the separate tools directory.

## Which interface do I have?

Inspect the tools your client actually offers. The server name is `au-mcp`
in both cases.

| If you see… | Start here |
| --- | --- |
| `aurelia_app_query` or `aurelia_workspace_overview` | [Query reference](docs/reference-v0.3.0.md). This is the default in 0.3.4. |
| `aurelia_map` or `aurelia_check` | [Tasks and CLI](docs/task-comparison.md). For a binding lookup, use the [CLI example](#develop-from-source) or, if your client allows it, `aurelia_explain` with `filePath`, `line` and `character`. |
| Neither | Check the script path and [client permissions](docs/providers/README.md#verify-the-checker). |

The local 0.4 build also supports the query names with `--expert` after
the script. If you have existing rules or a tool allowlist, see
[switching clients](docs/task-comparison.md#switching-clients). Only
`au-mcp` is an npm bin. A local 0.4 package includes `au-query.js` next to
`au-mcp.js`; 0.3.4 doesn't include the CLI.

## Check the setup before sharing a report

- **Can't start?** Check Node, the installed package and the TypeScript
  version the server loads. An incompatible peer can cause npm to stop
  with `ERESOLVE` or the published server to fail with a `TypeError`
  before connecting. Don't force the installation. Use [separate tools](#if-the-app-uses-typescript-7).
- **Unexpected results?** [Verify the checker](docs/providers/README.md#verify-the-checker)
  and project. A saved template can depend on an unsaved script. VS Code
  may be reading that draft. Save the changes you want to compare and
  repeat the call.
- **Still different?** Include the launch command, tool name, versions
  and what happened when you built the app. Review logs and replies first:
  they can contain file paths, project names and source code.

[Project instructions for agents](docs/ai-authoring.md) · [Project configuration](../../docs/project-configuration.md) · [Framework versions](../../docs/framework-versions.md) · [Router migration](../../docs/router-migration.md) · [0.3.4 release notes](release-notes/mcp-v0.3.4.md)
