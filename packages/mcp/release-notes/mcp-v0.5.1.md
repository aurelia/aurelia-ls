# Aurelia MCP 0.5.1

MCP 0.5.0 and its CLI could mark a rename as complete even when it
missed a caller in another app. **If you saved a plan from 0.5.0,
ask for a new one in 0.5.1.** If you also use the Aurelia 2 extension
for VS Code, update it to **0.7.3**. Each tool checks renames
independently.

## Why a rename can stop

Two apps share a `<shipping-queue>` component. In 0.5.0, renaming its
`shipments` bindable could update the component and one caller but
miss this line in the other app:

```html
<shipping-queue shipments.bind="activeShipments"></shipping-queue>
```

Rechecking the plan didn’t catch it. With the edits applied, the array
went to the host element instead of the component. The queue was empty.

With both apps in the workspace, `aurelia_rename` now refuses this plan
with `shared-template-targets`. It doesn’t generate a combined plan.
If you’ve already applied the edits, search each app’s templates for
the old attribute name.

**One app, two kinds of row.** Only reviewed shipments have a `tracking`
field, but outgoing shipments use the same template. A rename starting
at the TypeScript declaration could report no Aurelia references in
0.5.0. Now it points to `tracking` in `${item.tracking}` as a possible
use. A TypeScript-only rename would leave that column blank.

[Compare the two refusals](../docs/task-comparison.md#why-did-rename-stop-with-no-candidates)
to see why a rename can stop even when there are no candidates to list.

## Install the server and CLI

Stop the old server. Use Node.js `>=22.13 <25` and a stable TypeScript API
`>=5.9 <7`. Install in your app directory.

**App on TypeScript 7?** Keep your compiler. Use an empty directory outside
the workspace instead. Run `npm init -y` and
`npm install --save-dev typescript@6.0.3` there first.

Put the 0.5.1 archive in the installation directory, then run:

```sh
npm install --save-dev ./aurelia-ls-mcp-0.5.1.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

**MCP client:** set the command to `node` and pass the printed path as
one argument. Restart the server and refresh the client’s tools. See
the [client guides](../docs/providers/README.md#choose-a-path-you-trust)
for settings, but use the archive above for 0.5.1.

Call `aurelia_map` with `view: "projects"` and the absolute path to the
app or monorepo as `workspaceRoot`. For a shared component, check that
both apps are listed. Choose the project by directory and use its
`projectKey` on [subsequent calls](../docs/task-comparison.md#calls).

**Terminal:** run these commands from the app or monorepo root. If
you installed elsewhere, substitute the absolute path to `au-query.js`
beside the server script.

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js list
node ./node_modules/@aurelia-ls/mcp/au-query.js map --view projects
```
