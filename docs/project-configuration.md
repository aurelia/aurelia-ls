# Aurelia project configuration

The Aurelia extension for VS Code and the MCP server share one optional
file, `aurelia.project.json`. Put it at the **root of the project** to
[exclude a directory](#authored-source-exclusions),
[change the severity of a finding](#finding-presentation) or
[work against a specific framework snapshot](#framework-profile).

## Authored-source exclusions

In a shop app, `src/price.ts` imports the `Product` type from
`generated/api.ts`. You can keep using that type without treating
everything the generator writes as source code you maintain.
Save this as **`shop/aurelia.project.json`**:

```jsonc
{
  "version": 1,
  "authoredSources": {
    "excludedRoots": ["generated"]
  }
}
```

Aurelia's [list of project files](#check-what-took-effect) still includes
`src/price.ts`, but no longer includes `generated/api.ts`. TypeScript can
still follow the import. The exclusion doesn't change the build or
prevent a tool from reading the file.

If you open a monorepo in VS Code, the paths still start at the project.
For `apps/shop/generated`, put the same file in `apps/shop` and keep
`"generated"`. A separately discovered shop project doesn't inherit
exclusions from the repository root.

### How to write a path

Name the directory, **without a trailing slash**. You can list it before
the generator has run.

| Entry | Result |
| --- | --- |
| `"generated"` | Excludes the directory and its descendants. No need to list `"generated/client"` too. |
| `"generated/client"` | Excludes just that subtree. `"generated\\client"` also works in JSON. |
| `"generated/"`, `"./generated"`, `"generated//client"` | Invalid. Don't leave a segment empty or use `.` or `..`. |
| `"generated/**"`, `"!generated/client"` | Invalid. These are paths, not glob patterns. |
| `"generated/api.ts"` | Invalid if the file exists. You can't exclude individual files. |

Use nonempty, project-relative strings. Absolute paths, drive names, URIs,
control characters and leading or trailing whitespace aren't allowed.

### Do I need to exclude build output?

The tools already skip TypeScript's `outDir` and `declarationDir` during
discovery. They also recognize Vite's `build.outDir` when the selected
config exports an object with a literal path, directly or through
`defineConfig`. If you supply the path on the command line, calculate it
in a config function or use another build tool, list the output directory
here if it shows up as source.

A TypeScript `files` list can bring an individual source file in a declared
output directory back into the project. It can't undo an explicit exclusion
in `aurelia.project.json`.

## Finding presentation

When you call `.register(...plugins)`, the tools may not be able to tell
which plugins the app registers. By default, VS Code shows an information
message at the spread when that happens. To make it a warning in the shop,
keep the exclusion and add `findings`:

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

Use `"information"`, `"warning"`, `"error"` or `"off"`. Turning the message
off can also remove its entry from **Review Analysis Limitations** in
**Aurelia Resources**. Changing the severity doesn't resolve the list of
plugins or affect how the app registers them.

`aurelia.analysis.dynamic-registration-spread` is the only rule you can
configure here today. Other Problems, including TypeScript errors, don't
take their severity from this file.

## Framework profile

**To see what would change on upgrade, leave the file alone.**
[Compare framework versions](framework-versions.md) instead. With no
override, the tools use the packages resolved from each importer, not
the ranges in `package.json`. Missing or incompatible packages can
leave individual rules unresolved.

[Check the selected JavaScript entry](framework-versions.md#when-the-compiler-matches-more-than-one-release)
before choosing a profile. Several matches can mean several builds
contain the same file, not that several copies are installed.
The release targets `2.0.0-rc.0`, `2.0.0-rc.1` and `2.0.0-rc.2`
belong in a comparison, never in `frameworkProfile`.

What if the app already runs a newer build? At revision `af62886741`,
for example, the `aurelia` package still reports `2.0.0-rc.2`. If the
shop uses that exact revision and [everyone can read version 2](#sharing-a-configuration-and-rolling-back),
select its rules like this:

```diff
 {
-  "version": 1,
+  "version": 2,
+  "frameworkProfile": "master-af62886741",
   "authoredSources": {
     "excludedRoots": ["generated"]
   },
```

The profile changes how the tools analyze the app while you work. It doesn't
install packages, register plugins, choose a Vite build or enable AOT.

| `frameworkProfile` | Rules to use |
| --- | --- |
| `"installed"` | The resolved packages. Same as omitting the field. |
| `"candidate-5e3888dfe6"` | The [unreleased 2.0 candidate](freeze-upgrades.md#if-you-have-the-preview-build). Verify the build first. Its packages still say RC.2. |
| `"freeze-5ca34bb1f0"` | The [earlier 2.0 preview](freeze-upgrades.md#if-you-tried-the-earlier-preview). Same compiler as the candidate, different runtime and router. |
| `"master-af62886741"` | The development changes modeled at [af62886741](https://github.com/aurelia/aurelia/commit/af62886741e5f4fbf6a7ca386565c163cd03e374). |
| `"redesign-2595"` | The original router snapshot at [1f1641b78b](https://github.com/aurelia/aurelia/commit/1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423). |
| `"redesign-2595-a46dfd2565"` | The router snapshot at [a46dfd2565](https://github.com/aurelia/aurelia/commit/a46dfd25650105672933a1769d71f0c33fce3a5c), which leaves `href` values alone when `useHref` is false. |

These names stay pinned. Neither a moving branch name like `"master"` nor a
release number like `"2.0.0-rc.2"` is a valid profile.

Setting either `redesign-2595` profile in the file uses installed packages
for everything else. [Comparing against a router snapshot](router-migration.md)
leaves the current profile in effect for non-router rules. The 2.0 candidate
and earlier preview are full framework profiles, not router-only overrides.

## Sharing a configuration and rolling back

**Check each tool, not just the file version.** Support for both preview
profiles starts with extension 0.7.0 and MCP 0.5.0. Updating one
doesn't update the other. If VS Code shows the candidate but your
agent still reports **Installed packages**, save the file, check which
server the agent started and [confirm the effective settings](#check-what-took-effect).

The 0.6.0 extension and MCP 0.4.0 accept version 2 but recognize neither
`candidate-5e3888dfe6` nor `freeze-5ca34bb1f0`. They report an error and
use `installed` while keeping valid exclusions and findings. The CLI
can exit successfully with a `partial` configuration. To return to those
tools, remove the unsupported profile; the file can stay at version 2.

**Version 1 is enough for exclusions and findings.** You can upgrade the
tools without changing your project file. Keep version 1 while anyone
still uses extension 0.5.5 or MCP 0.3.4. They reject the **whole file**
if it says version 2, even if you didn't set a profile. In the shop,
`generated/api.ts` would reappear in the source list and the registration
warning would revert to information.

Before returning to a version 1-only tool, remove `frameworkProfile` and change
`version` to `1` **in the same save**. Keep the team's other settings.
Two easy mistakes:

- Change only the number. Version 1 rejects the file if the profile field
  is still there, even when its value is `"installed"`.
- Replace the file with `{ "version": 1 }`. The tools accept it, but you've
  also removed your exclusions and severity settings.

[Check which files the project includes](#check-what-took-effect), not
just whether the error went away.

## Fields and defaults

The file accepts JSON with comments and trailing commas (JSONC). Use
double quotes for property names and strings. The smallest valid file is
`{ "version": 1 }`.

| Field | If omitted | What you can set |
| --- | --- | --- |
| `version` | Required | The number `1` or `2`, once. This is the file format, not your Aurelia version. |
| `authoredSources.excludedRoots` | `[]` | Directory paths relative to this project. The entire `authoredSources` object is optional. |
| `findings` | Each rule's default | An object mapping a rule ID to a severity or `"off"`. |
| `frameworkProfile` | `"installed"` | A profile name. Only version 2 allows this field. |
| `$schema` | No schema URL | Optional string. Doesn't select the file format. VS Code provides completions for this filename without it. |

## What happens if a setting is wrong?

In the shop example, writing `"generated/"` instead of `"generated"` loses
the exclusion but keeps the warning. Misspell `authoredSources` instead
and you lose both.

| State | What took effect |
| --- | --- |
| `absent` | No file at this root. The tools use installed packages, default severities and no extra exclusions. |
| `applied` | The tools accepted every setting in the file. |
| `partial` | Check the messages. Settings outside the faulty section or entry can still apply. |
| `rejected` | None of the file's settings apply. The defaults are the same as for an absent file. |

Fallback settings let you keep inspecting the project. If the file
was rejected or an exclusion couldn't be applied, a generated file
can turn up in **Find References** precisely because its exclusion
failed.
The extension and MCP can refuse a rename in that situation.
The editor can also withhold template Quick Fixes. Correct the
configuration and ask again. An invalid severity alone doesn't block
those edits.

- **Whole file:** unreadable or malformed JSONC, a non-object root, an
  unknown or repeated top-level field, an invalid `$schema` or a missing
  or unsupported version. A tool can recognize the version number and
  still reject the file.
- **Section:** `authoredSources` and `findings` must be objects.
  Inside `authoredSources`, an unknown or repeated field or a non-array
  `excludedRoots` invalidates that section.
- **Entry:** a bad path doesn't invalidate the other paths. A malformed
  or repeated rule ID or an invalid severity invalidates that rule.
  In version 2, an invalid profile produces an error and falls back
  to installed packages without undoing valid exclusions or findings.

Tools warn about unfamiliar but well-formed rule IDs and ignore them.
IDs have at least two dot-separated parts. Each starts with a lowercase
letter and uses lowercase letters or digits, with optional single hyphens
between groups.

## Check what took effect

Save the configuration before comparing a result in VS Code with MCP.
The editor can see unsaved changes; MCP reads files on disk.

**In VS Code**, open `aurelia.project.json` and check Problems for errors
in the file. Open each script and run
**Aurelia: Check Active File**. In the shop,
the command checks `src/price.ts` but reports **No Aurelia project owns
this file** for `generated/api.ts`. That's the expected result for an
excluded file.

With [MCP 0.5.1 installed](../packages/mcp/README.md#install-the-published-release),
run the CLI from the shop directory. If you installed the tools elsewhere,
substitute the absolute path to `au-query.js` in that installation.

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js check --filePath aurelia.project.json
node ./node_modules/@aurelia-ls/mcp/au-query.js map --view files
```

The first command checks the configuration, **not the templates**.
The second lists project files. Look for `src/price.ts` and check that
`generated/api.ts` is absent, following any further pages. If the
workspace contains several projects, select the right `--projectKey`.
Run `check` without `--filePath` to check the project itself.

In an [MCP client](../packages/mcp/docs/task-comparison.md),
use `aurelia_check` and `aurelia_map` with the app's absolute
`workspaceRoot`. If a project check or framework report returns a
`configurationCall`, follow it to the configuration issue.

For the exact settings in use, inspect the structured result of
`aurelia_project_configurations` in MCP 0.5.1's `--expert` mode.
Look for `applicationState`, `appliedExcludedSourceRootDirs` and
`effectiveFindingPolicies`. Use `view: "diagnostics"` for messages and
locations. The default inventory lists existing files only.

## Which settings belong in VS Code?

If a choice is just for your editor, use [VS Code settings](../packages/vscode/README.md#settings)
rather than adding keys to the project file.

| To… | Use |
| --- | --- |
| Turn off the extension for a workspace folder and its subtree | `aurelia.activationMode` set to `"off"`. A separately launched MCP server still has its own workspace settings. |
| Show the binding mode of an implicit `.bind` | `aurelia.inlayHints.bindingMode` |
| Suppress embedded CSS and JavaScript diagnostics in Aurelia templates | `aurelia.templateDiagnostics.suppressNative`. This also hides genuine errors. See [Diagnostics](../packages/vscode/README.md#diagnostics). |
| Compare router behavior on hover | `aurelia.routerComparison`. Choose a [router target](router-migration.md#which-router-am-i-comparing) without changing the app's active profile. |
