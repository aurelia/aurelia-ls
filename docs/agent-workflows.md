# Giving a coding agent Aurelia project evidence

Start with the decision the agent has to make. A name match can tell it
where to look, but not which component owns a binding, which package a
registration loaded, or whether the same edit works under two route mounts.
Use the analyzer for those questions. For a change to an isolated TypeScript
helper, ordinary search and tests may be enough.

The [development build](getting-started.md#building-from-source) has two
ways to try the same eight read-only operations:

- **MCP**: start `node packages/mcp/out/task-server.js` from the LS checkout
  as a local stdio server. Use an absolute script path if the client starts
  elsewhere. Pass the app's absolute `workspaceRoot` on project requests.
- **CLI**: run `node packages/mcp/out/query.js --tasks --help` from the LS
  checkout. From an application directory, use the absolute path to
  `query.js`. The workspace then defaults to that directory. Use `--json`
  for structured results or `--tasks --jsonl` for repeated requests in one
  process.

These are opt-in experiments. They aren't present in the published 0.3.4
tarball. The existing MCP entry point and its detailed queries remain the
default. See [launch instructions and selectors](../packages/mcp/docs/task-comparison.md).
The tools read **saved** sources. They don't execute the app, apply a patch,
or verify a completed browser interaction.

## What to ask for

| Decision | Task | Check before acting |
| --- | --- | --- |
| Where should I start? | `map` | Select the app, then inspect applied routes, template owners, registration and actual element uses. |
| What does this template expression refer to? | `explain` | Owner, binding scope and target. Use a position on the actual token. |
| What would a rename change? | `rename` | References vs edits, preserved public names, other instances and any unproved locations. |
| Is there a problem in this app or file? | `check` | Scope, template representation and total findings. A file check does not check all consumers. |
| Which release rules apply? | `framework` | Installed instance, active interpretation and comparison are [separate choices](framework-versions.md). |
| What changes on upgrade? | `migration` | Start with a supported target. Inspect changed rule sites and gaps separately. For a router-only proposal also check [all placements](router-migration.md) and generated URLs. |
| Is there a documented API or example? | `find-guidance`, then `read-guidance` | Use the returned selector. Check the source revision and whether the example applies to this app. |

These are the short CLI names. MCP uses `aurelia_` and underscores, for
example `aurelia_migration`. Read the project's selection and narrow
it if ambiguous. After saving, restart without stale site IDs or cursors.
Keep a check for something that should **not** change.

## Example: find a regression among existing errors

If you don't know which app owns a screen, try `map --view projects`,
then `map --projectKey <key> --query dispatch`. Follow the paths back
to the source. Two uses of the same tag can select different declarations.
A path is relative to the workspace root, even after selecting a project.

Before editing, ask for a project check with `view: "baseline"` on the task
server or [retained CLI](../packages/mcp/docs/task-comparison.md#compare-saved-checks).
Save the change, then follow the returned `compareCall` in the same session.
Two new reports at one binding can describe one problem. Conversely, when a
report disappears the app may simply no longer load that template. Check
the active registration and exercise the intended behavior. To see the
background errors at any point, use `check --view summary`.

## Example: an internal rename

From the LS checkout after building, try a read-only rename preview on
the [ProductCard fixture](../packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/src/product-card.ts):

```sh
node packages/mcp/out/query.js --tasks rename --workspaceRoot packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces --filePath src/product-card.ts --line 9 --character 45 --newName headlineText
```

The position is zero-based. The field and a template read need changing.
The consumer's `display-label.bind` is a reference through an explicit
public alias, **not** a third edit. In a real app, inspect all pages, let
the agent make the edits with its normal file tools, then check the
binding and the unchanged caller.

## A short project instruction to try

If the integration is enabled, tell the agent it exists. For example:

> For Aurelia binding, rename, version and navigation questions, use the
> local Aurelia analyzer to check the affected sources. Keep public aliases
> and other placements working. After saving, recheck and say what still
> needs runtime verification.

Name the configured MCP server **or** give the local CLI command. This is
an example for projects that opt in, not a requirement to call a tool on
every turn. For the comparison method, see the [agent study](../scripts/agent-study/README.md).
