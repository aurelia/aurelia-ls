# Aurelia Project Configuration

`aurelia.project.json` is the optional, durable project-semantics file shared by Aurelia tooling. Put it at the exact
root of the project it describes. In a workspace with nested projects, each project root may have its own file.

**Version 1** sets authored-source boundaries and finding presentation.
**Version 2** adds an optional framework profile. Both versions use the
installed packages by default.

## Sharing a configuration and rolling back

Use version 1 if anyone working on the project still uses the 0.5.5 VS Code
extension or MCP 0.3.4. Neither reads version 2: they reject the **whole
file**, including otherwise valid exclusions and finding settings. A new
client's `--expert` option changes its tool menu, not how it reads this file.

For example, if version 1 excludes `generated/`, changing the version to 2
can bring `generated/` back into an older reader's analysis, even with
`"frameworkProfile": "installed"`. The two readers can then report different
projects or diagnostics from the same saved files.

You can upgrade either host without changing the file. Only opt in to
version 2 when you need an active profile and every reader supports it.
Before rolling back a reader, remove `frameworkProfile` and set `version`
back to `1` **in the same save**, retaining `authoredSources` and `findings`.
Check that a previously excluded file stays outside the project. Removing the
whole configuration is not equivalent.

## Minimal and complete examples

The smallest configuration is:

```jsonc
{
  "version": 1
}
```

Use version 1 for exclusions and finding settings shared by old and new
readers. You don't need a profile field for the installed behavior:

```jsonc
{
  // Comments and trailing commas are allowed.
  "version": 1,
  "authoredSources": {
    "excludedRoots": [
      "generated",
      "coverage",
    ],
  },
  "findings": {
    "aurelia.analysis.dynamic-registration-spread": "warning",
  },
}
```

To add a [framework profile](#framework-profile) later, change the version
and add the profile in the same edit. Keep your existing exclusions and
finding settings. Replacing the whole file with a minimal example removes
those settings even when the new file is valid.

The file uses JSONC: standard JSON values plus comments and trailing commas. JavaScript and TypeScript syntax such as
unquoted property names, hexadecimal numbers, single-quoted strings, or expressions is not accepted.

## Fields and defaults

| Field | Required | Default | Meaning |
| --- | --- | --- | --- |
| `version` | Yes | None | The persisted format version. Supply the number `1` or `2` exactly once. |
| `frameworkProfile` | No (version 2 only) | `"installed"` | Selects the active Aurelia interpretation for analysis in this project. |
| `authoredSources` | No | No native exclusions | Controls which descendant directories count as authored project source. |
| `authoredSources.excludedRoots` | No | `[]` | Project-relative descendant directory roots excluded from authored-source membership. |
| `findings` | No | Every known rule uses its deterministic default | Maps stable semantic finding rule IDs to presentation dispositions. |
| `$schema` | No | Omitted | Optional string metadata. It does not select the format version or change runtime semantics. |

Unknown or duplicate root fields are errors. The `authoredSources` object also rejects unknown or duplicate fields.
Finding keys use namespaced rule IDs; their handling is described below.

The VS Code extension recognizes the exact filename and provides bundled editing
assistance without a `$schema` field. There is no stable public schema URL to
add today.

## Framework profile

For ordinary projects, omit `frameworkProfile`. Tooling uses the installed
package versions resolved from the relevant importers, not requested dependency
ranges. A linked checkout can still advertise the last published version. If
you are developing against the specific master revision below, opt in explicitly:

```jsonc
{
  "version": 2,
  "frameworkProfile": "master-af62886741"
}
```

| Value | Active interpretation |
| --- | --- |
| `installed` | Use the resolved packages. Missing, unsupported or incompatible versions can leave specific rules unknown. |
| `master-af62886741` | Use the modeled development changes at Aurelia revision `af62886741e5f4fbf6a7ca386565c163cd03e374`, even when packages still advertise RC.2. This does not track a moving branch. |
| `redesign-2595` | Original router snapshot at `1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423`. This name does not follow the pull request. |
| `redesign-2595-a46dfd2565` | Router snapshot at `a46dfd25650105672933a1769d71f0c33fce3a5c`, including the fix that leaves `href` values alone when `useHref` is false. |

This setting changes live analysis. To inspect an alternative without changing
that analysis, [compare framework versions in VS Code or MCP](framework-versions.md).
The editor sees unsaved changes; MCP reads saved files.

Comparing to either router snapshot keeps the active profile for non-router rules.
Selecting one in the file uses installed packages for those rules. A profile is
not evidence that a package is installed, a plugin ran, or a resource is registered.
It does not install dependencies, select a build target, or enable AOT features.

Version 1 rejects the whole file if `frameworkProfile` is present, as it
does for other unknown root fields. In version 2 an unrecognized value (including a version number or
an unpinned `"master"`) reports an error and falls back to `installed` while
retaining valid sibling settings. To return to installed behavior, remove the
field or set it to `"installed"`. For an older reader, remove it and
restore version 1 together.

## Authored-source exclusions

Automatic discovery skips TypeScript `outDir` and `declarationDir` directories from the project's effective
configurations. It also skips Vite's `build.outDir` when the selected config declares a literal path in an exported
object or a `defineConfig` call. TypeScript `files` entries can explicitly name individual authored files inside a
build output directory. Imported dependencies remain readable across this discovery boundary.

For a build destination supplied by a command-line override, a dynamic configuration function or another build tool,
declare its folder in `authoredSources.excludedRoots` to keep emitted bundles out of editor analysis.

Each `excludedRoots` entry names one directory boundary relative to the project root. An accepted entry:

- is a non-empty string without leading or trailing whitespace;
- is relative, not absolute, URI/scheme-qualified, or drive-qualified;
- names a strict descendant of the project root;
- uses ordinary path segments, without empty, `.` or `..` segments;
- is a directory root, not a glob or negated pattern;
- contains no control characters; and
- does not name an existing file.

Both `/` and `\` separators are accepted and normalized for the host. The
directory may name future generated output, so it can be configured before a
generator runs. Equivalent or nested redundant boundaries are normalized into
the effective exclusion set.

Exclusions change authored-source membership. Normal module resolution may
still read excluded files as dependency evidence. Bundling, generated output,
and TypeScript module resolution stay with their existing owners.

## Finding presentation

The `findings` object controls how admitted semantic findings are projected to consumers. Presentation policy leaves the
underlying analysis evidence, source admission, and resource-analysis coverage unchanged.

The current known rule is:

| Rule ID | Default | Meaning |
| --- | --- | --- |
| `aurelia.analysis.dynamic-registration-spread` | `information` | Analysis reached a registration spread whose contents could not be proved statically. |

Every known rule accepts `off`, `information`, `warning`, or `error`:

- `off` suppresses eligible projected findings; it does not promise a visible review row;
- `information`, `warning`, and `error` select its consumer-facing presentation level.

A well-formed namespaced rule ID has at least two lowercase dot-separated segments. Each segment starts with a letter
and then contains lowercase letters or digits, optionally separated by single hyphens. A well-formed ID unknown to the
installed tooling is reported as a warning and ignored. A malformed rule ID, an invalid disposition, or a duplicate
rule declaration is an error for that entry. Valid known sibling rules remain effective.

## Application and failure states

Tooling retains the normalized result and exact diagnostics even when part of a file cannot be applied:

| State | Meaning | Effective result |
| --- | --- | --- |
| `absent` | No exact-root file exists. | Installed framework profile, no native source exclusions, and default finding policy. |
| `applied` | The file has a unique supported version and no configuration diagnostics. | Every authored value is accepted. |
| `partial` | The root and version are accepted, but a section or entry has diagnostics. | Valid sibling sections survive. Structurally invalid sections fall back as a unit; supported list or map entries can be retained independently. |
| `rejected` | The file is unreadable, invalid JSONC, not an object, or has a root/version contract error. | Installed framework profile, no native source exclusions, and default finding policy. |

Failures remain local to a section where possible. A valid `authoredSources`
section still applies when `findings` is invalid, and a valid known finding rule
still applies when `authoredSources` is malformed. An invalid section container
rejects that section. For `authoredSources`, unknown or duplicate fields and a
non-array `excludedRoots` value also reject the section. Valid entries in a
structurally valid list or map survive invalid siblings. Unknown or duplicate
root fields reject the file's semantic contents.

The accepted version is the authored `1` or `2` whenever the version field is unique and supported,
even if an unrelated root error rejects the file. Otherwise it is unknown.

In the [new default MCP](../packages/mcp/docs/task-comparison.md), pass
the exact path of `aurelia.project.json` as `filePath` to `aurelia_check`.
This checks the configuration, **not** the app's templates. Follow
`configurationCall` when a project check or current framework report
flags configuration diagnostics. Save and check the file again after a
repair. Recheck the project separately.

For the configuration inventory itself, start the source server with
`--expert` and call `aurelia_project_configurations`. Its default view
lists existing files only. It reports the accepted version, effective
framework profile, application state, applied exclusions and diagnostic
count. Each effective finding policy says whether it
came from the project or a default. Use `view=diagnostics` for exact messages
and source spans. A project without a configuration still uses defaults
internally, but has no inventory row.

## Project semantics and VS Code settings

Keep durable, cross-consumer project meaning in `aurelia.project.json`. Keep editor lifecycle and presentation choices
in VS Code settings:

| Surface | Owns |
| --- | --- |
| `aurelia.project.json` | Framework profile, authored-source membership, and semantic finding presentation shared by semantic-runtime, the language server, and MCP. |
| `aurelia.activationMode` | Whether the VS Code extension automatically admits, forcibly enables, or excludes a workspace folder. |
| `aurelia.inlayHints.bindingMode` | VS Code presentation for binding-mode inlay hints. |
| `aurelia.templateDiagnostics.suppressNative` | Disable embedded CSS and JavaScript diagnostics in proved Aurelia templates. The default validates interpolation-aware regions. |

Extension activation, snippets, UI preferences, and logging stay in VS Code
settings. Shared `frameworkProfile`, `authoredSources` and `findings` policy stays in
`aurelia.project.json`.

With the default setting, an owned template uses Aurelia HTML mode when an
enabled embedded validator encounters a compiler-owned interpolation. The
extension validates CSS and JavaScript against the original document ranges.
Enabling suppression applies Aurelia HTML mode to every proved template and
disables those embedded findings. In both cases Aurelia continues to diagnose
supported malformed template markup. Unowned HTML keeps its native language mode;
language-specific icons, snippets, formatting and editor settings follow the
active language.

The VS Code extension associates the exact filename with a separate, bundled
editor-assistance schema. VS Code's JSONC service can report syntax and
duplicate-key problems. Project meaning comes from semantic-runtime's canonical
schema and parser, which own format acceptance, semantic diagnostics,
filesystem checks, and the effective configuration applied across consumers.

## Current boundary and future versions

New known finding rule IDs may extend both versions through the namespaced `findings` map;
older tooling warns about and ignores well-formed unknown IDs. Because both versions
reject unknown root fields, new root structure or section grammar requires a
new format version.

Future AOT or convention settings belong here only when IDE, MCP, and build
consumers can share one contract and lifecycle. Incompatible changes require an
explicit new version and migration boundary.
