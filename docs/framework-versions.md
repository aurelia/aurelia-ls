# Reviewing an Aurelia framework change

These instructions describe the source build of the language tools. The
published extension and MCP versions listed in [Getting Started](getting-started.md)
may predate framework review.

**For a normal upgrade, start with the app as it is.** You don't need a
configuration file or a second framework installation to ask what would change.

1. Open a template in VS Code and run **Aurelia: Review Framework Version**.
   Inspect the active interpretation first. Check the project and the packages
   resolved by its importers.
2. Choose a target. Check the direction, coverage and counts first. Select a
   finding to compare the two readings, see why it matters and open its
   source. A router-only snapshot opens the read-only
   [navigation inventory](router-migration.md) for that exact pin. Choose
   **Review Router Rules** there to inspect route configuration as well.
3. After an edit or dependency change, run the review again. Save before
   comparing the result with MCP: the editor sees unsaved text, MCP reads
   saved files. Neither a comparison nor a navigation applies a fix.

In [MCP](../packages/mcp/docs/task-comparison.md), select the app by
matching its root in `aurelia_map` with `view: "projects"`. Use the returned
`projectKey` and absolute `workspaceRoot` with `aurelia_framework` to
inspect installed packages, active rules and comparison targets. Then call
`aurelia_migration` with the same project and an explicit `compareTo`.
For example, to focus on changed template sites:

```json
{
  "workspaceRoot": "/absolute/path/to/workspace",
  "projectKey": "store",
  "compareTo": "2.0.0-rc.2",
  "area": "templates",
  "status": "changed"
}
```

Replace the example path and key with your own. Omit the filters for the
whole assessment. Project totals describe the review, not just this page.
Follow the returned next call to continue. To inspect one finding, supply
its `rowId` with the same workspace, project, target and view instead of
filters or a page. After a save or dependency change, restart without IDs or cursors.

If you use the source server's `--expert` mode, select the project with
`aurelia_workspace_overview` instead. Use `aurelia_project_configurations`
with `view: "framework"` for rule observations, optionally with `compareTo`.
The corresponding view for navigation placements is `"router-migration"`.

## What the counts mean

In a rule review, a **rule site** is one rule at one written source range.
Two rules at the same range count separately. A template used several times
can have several readings at one site; the review compares them as a group
without guessing which context on one side corresponds to which on the other.

| Result | How to use it |
| --- | --- |
| Changed | The comparison established different behavior. Check the affected uses before deciding on an edit. |
| Unresolved (`unknown`) | A reading is uncertain or the two sides don't supply comparable evidence. A site seen on just one side is not proof of added or removed behavior. |
| Unchanged | The observed values match for this rule at this site. This is not a verdict on the whole file. |
| Rule gap (`gap`) | A rule is unresolved or differs between interpretations, but no site was observed. This is a project-level check, not another affected location. A file filter omits it. |

Review the gaps even if every page was returned. Complete coverage of the
reported evidence does not establish that every file, runtime path or build
was checked. With no observed sites, the assessment stays open.

## Two views of a router proposal

For either #2595 pin, use the same project and `compareTo` in
`aurelia_migration` and switch `view`:

- `"navigation"` (default): links, imperative calls and guard redirects
  across their routing contexts. Use this view to inspect a destination,
  rendered link or previously saved URL.
- `"rules"`: only router rule sites and gaps. Check derived route IDs,
  factory timing and the observed behavior of static links. This is the
  same comparison as **Review Router Rules** in the editor.

For example, a project can declare a route with
`{ path: 'forecast', component: () => import('./forecast') }`
without writing a single link or router call. The navigation inventory
can be empty. With eager loading off, a comparison from RC.2 to either
proposal can still show that the factory moves from route table setup to
navigation or discovery. With eager loading on, check the unchanged rows.

**Don't add the counts.** A link can appear in both views, and a single
site can have several navigation placements. A change from matching by ID
to matching by path can still reach the same destination.

For a release, a master snapshot or `installed`, routing is one area of
the framework rule review. Those targets do not select a #2595 navigation
inventory.

## What should change?

Consider this template:

```html
<let review_name.bind="message" review-title.bind="message"></let>
<p>${review_name} | ${reviewName} | ${reviewTitle}</p>
```

The RC.1 compiler writes `reviewName`. The RC.2 compiler writes
`review_name`. Both write `reviewTitle`. With no other property of either
name, the missing member in ordinary diagnostics should switch **after** the
upgrade, **not** while you compare. If the component already has a property
of that name, the expression may silently read a different value. Check the
binding and its uses rather than replacing every occurrence of an underscore.

The installed version is the one at the relevant import, not a dependency
range or the newest copy in the workspace. An RC.1 runtime can load its own
nested RC.1 compiler even when a tool at the workspace root finds RC.2.
Different packages own different decisions. A compiler can determine the
spelling above without proving that the runtime understands a new instruction.
Likewise, an installed conventions plugin does not establish that it processes
a particular file, and a router dependency is not a router registration.

## When the package version hasn't changed

| What you're doing | Active interpretation | Compare with |
| --- | --- | --- |
| Preparing an RC.1 app for RC.2 | Installed | `2.0.0-rc.2` |
| Checking an RC.2 app against a development snapshot | Installed | `master-af62886741` |
| Editing against that snapshot while it still advertises RC.2 | `master-af62886741` | `installed` to see the difference in reverse |
| Investigating the router redesign on that snapshot | `master-af62886741` | `redesign-2595-a46dfd2565` (router only) |

Only the last two rows need an override. In the app's own
[`aurelia.project.json`](project-configuration.md#framework-profile):

```json
{
  "version": 2,
  "frameworkProfile": "master-af62886741"
}
```

This changes live analysis. For example, with conventions active on a paired
component, a private `StampCustomAttribute` in the same file can be included
on RC.2 but skipped by the development transform. Export the class if it is
meant to be an in-file dependency, then check the app with its actual build
configuration. Don't apply that advice indiscriminately to excluded files.

Remove `frameworkProfile` or set it to `"installed"` to return to automatic
selection. A pin identifies a reviewed revision, not a moving branch. It
doesn't change the installed package facts, run the application, switch the
Vite compiler target or grant AOT support. If an older host also reads this
project, keep configuration version 1 without `frameworkProfile` until
both hosts support version 2. Older readers can ignore the entire file,
including exclusions.

The [#2595 merge](https://github.com/aurelia/aurelia/pull/2595) came **after**
`master-af62886741`. Both router snapshots also predate the merge:
`redesign-2595` means `1f1641b78b`, before the `useHref: false` fix;
`redesign-2595-a46dfd2565` includes that fix. Neither represents the final
PR tip, tracks current master or predicts a 2.0 release. As an active
profile, each changes router rules only; other rules still use installed
packages. As a comparison, each keeps the active non-router interpretation.

An explicit `pkg.pr.new` dependency can advertise RC.2 but behave differently.
For example, the #2595 preview at `95ee0f2` parses `[item]of pairs` as
array destructuring, unlike the published RC.2 parser. When the importing
manifest identifies such a preview request, automatic review leaves the
affected release rules unresolved. It doesn't select a snapshot for you.
Check the installed revision and test the app. A request doesn't prove
what ran, and a lockfile override, a linked checkout or repackaged build
can differ without such a request.

Published comparisons cover `2.0.0-rc.1`, `2.0.0-rc.2` and the limited
historical control `2.0.0-rc.0`. These numbers are comparison targets, not
valid overrides in `aurelia.project.json`. Missing, mixed or
unrecognized versions can leave individual rules unresolved. A review only
covers the behavior it identifies; zero confirmed changes is not a clean
bill of health. Check dynamic routes and existing bookmarked URLs in a real
browser. See the [compatibility matrix](../packages/semantic-runtime/FRAMEWORK-VERSIONS.md#verified-changes)
for the verified differences and exclusions.

For a project-wide review of router links, imperative calls and guard
redirects, use the [router migration inventory](router-migration.md).

## Maintaining the next profile

1. Pin an immutable revision and a distinct name in the
   [profile catalog](../packages/semantic-runtime/src/framework/versions.ts).
   Preserve the meaning of older pins. Separate proposals that may ship
   independently.
2. Verify each behavior against both package sets. Record which packages
   implement it in the [release rules](../packages/semantic-runtime/src/framework/release-rules.ts).
   Keep lowering, registration and observation in their existing owners.
   Give new observed rules an area and a verification step in the
   [migration assessment](../packages/semantic-runtime/src/api/migration-assessment.ts).
   Check an example that should **not** change, too.
3. Exercise the [installed fixture](../fixtures/release-versions/README.md)
   outside this checkout. Test a mixed workspace, a dependency-only
   replacement, reversal and a linked build whose manifest still names the
   previous release. Check the actual emitted binding or registration and
   the editor and MCP answers, not only the rule flags.
4. On publication, inspect the real npm artifacts. Give the exact published
   version only the behaviors verified there. Don't promote a whole preview
   by renaming it. Check configuration and editor schema parity, both hosts'
   target lists and the old pin again. A new compiler ABI needs separate
   build qualification.
