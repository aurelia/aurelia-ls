# Aurelia MCP and CLI · Unreleased

## Does checking a box call the setter?

Call `aurelia_explain` on `checked.bind` or the property it binds to in
the saved template. The optional `formWrite` answer distinguishes changing
membership in an existing array from assigning a new value. The difference
matters if the setter marks the form dirty.

Use the source locations to check what the getter returns and which item
the matcher selects. If a converter supplies a copy, the control can change
that copy without calling `fromView`. The answer describes the binding,
not whether the user clicked Save.

## Where a form writes the wrong type

An option can take a number and turn it into text. That's valid HTML.
The mistake may be writing that text back to a numeric property.
Run `aurelia_check` on the saved template and follow the warning to
the select's binding. In the [orders example](../../vscode/README.md#five-orders-per-page-eight-on-page-two),
change the option to `model.bind="size"`, save and check again.

For a route that won't open, check the component's **script** too.
The router can try to call a field named `loaded` even though TypeScript
accepts it as data. The new warning points to the field.

## No edits, nine places to check

Suppose your class has a property called `selected` and another
declared as `opaque: unknown`. The template reads `${selected}`
once and `${opaque.selected}` nine times.

Call `aurelia_rename` on the declaration of `selected` with
`newName: "chosen"`. The tool can identify the first use, but it
can’t tell whether `opaque` refers to the same object. It returns
**no edits**.

The [source build](../README.md#develop-from-source) now lets you
[inspect all nine locations](../docs/task-comparison.md#explain-and-rename-a-token):

- `candidateCount` is 9. The first reply shows five.
- Follow `candidateCall` in the same session for the other four,
  even though there’s no next page of edits.
- To list known references, follow `referencesCall` when offered.
  Otherwise start at the same project and position without `newName`,
  `expectedText`, `view` or `page`. Check what `opaque` holds before
  deciding which of the nine possible uses should change.

## Did a warning disappear because you fixed it?

You’re paging through an [`aurelia_check` comparison](../docs/task-comparison.md#compare-saved-checks)
of an HTML file. The only component using it switches to an inline
template. The next page now returns `result: "invalid"`.

A fresh check of the old file can show zero findings. If
`templateScope.representation` is `"unrepresented"`, the tool
didn’t check those bindings. Don’t count the warnings as fixed.

## Compare with the Aurelia 2.0 preview

The [source build](../README.md#develop-from-source), not the published
0.4.0 download, supports the candidate at `candidate-5e3888dfe6`
and the earlier `freeze-5ca34bb1f0` preview. Both still advertise RC.2.
Use `aurelia_framework`
(`framework --view packages`) to see which files each import resolves
to. A file can differ from published RC.2 and still match the preview.

Use `aurelia_migration` (`migration --compareTo candidate-5e3888dfe6`)
for project rules, then follow `navigationCall` for links, calls and old
addresses. Neither changes the active profile. See the [CLI and MCP
examples](../docs/task-comparison.md#compare-with-the-20-preview-source-build)
and [upgrade and rollback walkthrough](../../../docs/freeze-upgrades.md).

In our test app, North and South share a template with
`load="../reports"`. North opens its archive on RC.2 but its report
on the 2.0 preview. South opens its report on both. An edit that restored
North’s archive sent South to the app’s main archive by mistake.

When filtering navigation by `status: "changed"`, follow `siteCall`
to check both uses of the link. The new `projectCall` removes the
filters and keeps you in navigation. `rulesCall` switches to project
rules instead.

## One change in the template, two in the file

A release comparison now shows how many changes match your filters
alongside the total for the project. In the [shipping example](../../../docs/rc-upgrades.md),
both changes are in `main.ts`. A template-only review misses one of them.

[Build from source](../README.md#develop-from-source). Run this from the
language tools checkout, replacing `/work/store` with the absolute path
to the unmodified RC.0 app:

```sh
node packages/mcp/out/query.js migration --workspaceRoot /work/store --compareTo 2.0.0-rc.2 --filePath main.ts --status changed
```

Or call `aurelia_migration` on the server built from the same checkout:

```json
{"workspaceRoot":"/work/store","compareTo":"2.0.0-rc.2","filePath":"main.ts","status":"changed"}
```

MCP 0.4.0 already reports `let-underscores`. In this example, the label
switches from the recipient to the buyer on RC.2. The source build also
reports `observation-watch-immediate`. That watch starts counting
corrections from RC.1 onward.

If the original command shows only one change, run it again without
`--status changed`. A writable `observation` field can leave
[the watch unresolved](../../../docs/rc-upgrades.md#why-did-both-findings-disappear)
even when the callback runs.

Back on the printed example with `readonly observation`, add
`--area templates` to the original command or `"area": "templates"`
to the request. The watch disappears because it’s under `bindings`. In the
structured result, `selectedCounts.changed` drops to 1 while
`counts.changed` stays at 2. Follow `projectCall` to remove the filters.

## Other changes

- `aurelia_framework` now offers [a package view](../../../docs/framework-versions.md#when-the-compiler-matches-more-than-one-release)
  that shows which published releases match a selected JavaScript file.
  The default summary samples unresolved rules. Use
  `view: "rules"` to page through the full list.
- `aurelia_migration` accepts a UTF-16 `offset` alongside `filePath`.
  [Check every use of a shared link](../docs/task-comparison.md#inspect-the-installation-and-a-shared-location-in-a-source-build)
  before editing it. Use `area: "routing"` for release comparisons;
  `view: "navigation"` is available for both full 2.0 previews and both
  historical router snapshots.
- To focus on type signatures or dependency injection, use
  `area: "declarations"` or `area: "services"`. The review doesn’t
  type-check your app against the target packages.
- A framework review no longer fails just because a project starts
  more than one Aurelia app.
