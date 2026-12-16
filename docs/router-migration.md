# Reviewing a project against router snapshots of #2595

Start with the app on its **published dependencies**. You can compare the
project without installing a router preview, changing the active profile
or editing any files. For some RC.2 sites VS Code can also preview and
apply **one source change**. Look for **Aurelia: Review Router Migration
to #2595** in the Command Palette or `aurelia_migration` in the connected
MCP tool list. VS Code extension 0.5.5 and MCP 0.3.4 predate these reviews.

[The router redesign merged](https://github.com/aurelia/aurelia/pull/2595)
after both supported snapshots. The VS Code project review defaults to
the path and identity rules at [a46dfd2565](https://github.com/aurelia/aurelia/tree/a46dfd25650105672933a1769d71f0c33fce3a5c),
not the merge commit, current master or a final 2.0 release. For example,
the [merged router](https://github.com/aurelia/aurelia/commit/28ce9d0ca4d89bc89c63faff3e713c2e8e7ff58c)
can restore application data in `history.state` on reload where this
snapshot doesn't. The review compares addresses and destinations, not
that data. It does not choose between the
[separate proposals for pages without child routes](https://github.com/aurelia/aurelia/issues/2598).

**Already installed a PR build?** A preview can still report
`2.0.0-rc.2` while a string opens a different page from the one it opens
on published RC.2. If the registered router import or the router's own
runtime or route recognizer dependency requests a `pkg.pr.new` preview,
automatic selection keeps the version visible but leaves router behavior
unresolved. Local builds or overrides may leave no such request. Check
which packages your app loads. Use a [development profile](framework-versions.md)
only to study a specific supported snapshot. To plan the move from RC.2,
review a checkout with the released packages and the original source.

## Start with the project, not a search for strings

Open a template, script or `aurelia.project.json` in VS Code and run
**Aurelia: Review Router Migration to #2595**. The first row summarizes the
project. Select it for review options, or type an action such as
`filter`, `guide` or `recheck` in the picker. If the extension is already
active but no app document is open, the command can start with the app
chooser instead.

Check the app and comparison in the title. **Choose App or Target…** lets
you open a file in another discovered app or compare with the original
snapshot, `1f1641b78b` (read-only). The default is the newer snapshot,
`a46dfd2565`. Neither choice installs a package or switches the
[active interpretation](framework-versions.md), normally the installed
packages. Don't activate the proposal to preview it: comparing a router
with itself won't show what an upgrade would change.

### Find the source behind a difference

The list includes closed files. Search the whole list for a file, an
instruction or a destination. **Filter Results…** narrows it by status,
kind, file or owner. Select **Whole project** to clear the filters. Search
uses the compact summaries; if some terms were omitted, inspect the
placements. **Coverage and totals** explains what was examined and what
couldn't be established.

A **site** is one written operation, such as a link or the argument of a
router call. A **placement** is one use of it in a routing context. Two
links on different lines are separate sites even if the text is identical.
One link in a template used under two parents is one site with two
placements.

For example, the [migration fixture](../fixtures/release-migration/README.md)
has 65 sites and 81 placements. Select **Changed** and you'll see 34 sites
with 41 of 46 placements matching. The other five placements are unchanged
uses of the same sources. Select a site to compare **all** its placements.
Use **Open Source** to inspect the operation or **Related Sources** to
follow a mount, registration or route declaration. **Open Guide** opens a
short local guide without contacting a server.

### Recheck instead of resuming an old edit

Suppose a teammate changes a route declaration while you're reading a link.
The link text is identical, but its destination may no longer be the same.
Choose **Recheck** when prompted, or **Recheck Project** from the review.
The tools repeat the comparison, keeping the filters. Look for **Last
reviewed**: the same site can now be outside the filter. If the editor
can't identify it safely, choose it again. It won't assume the nearest
identically spelled link is the right one.

Use **Manual Checks** to track browser tests, not to dismiss findings.
Compare the old copied link and the address written after navigation.
Tick a check only after trying it. With the keyboard, move down into the
list, use Space to toggle and Enter to keep the selection. Marks are
temporary notes for the current review, not a compatibility score.
After a source edit, an old URL may no longer occur anywhere in the
project. The editor can retain reminders from a confirmed edit in this
session. Record important published URLs separately; these reminders are
neither a persistent history nor evidence about the new build. For a
concrete example, see [the difference between a copied link and a written
address](#a-change-can-preserve-the-click-without-repairing-old-links).

## Compare on hover or from an agent

For comparison directly in a template, set the following in the workspace
folder's VS Code settings:

```json
{ "aurelia.routerComparison": "redesign-2595-a46dfd2565" }
```

Hover the token in `load="reports"`. If the installed router selects an
Archive page by ID while the proposal would select a Report page by path,
the hover explains the change. **F12 still goes to the active declaration.**
Suggestions and Problems also use the active project, not the comparison.
Set the option back to `"off"` to remove this extra hover information.
The older `"redesign-2595"` setting keeps its historical interpretation.

The review follows template resources, router calls in TypeScript and
JavaScript, and navigation values returned from `canLoad`. It can follow
import aliases and inspect a router obtained through dependency injection.
It can also identify an unrelated local `load` method. A declared router
type is a contract, not proof of what the caller supplies. Check the
assumptions on the individual finding.

The [MCP tools](../packages/mcp/docs/task-comparison.md) make no project
writes. Save first. Match the app root in `aurelia_map` with
`view: "projects"`, then call `aurelia_migration` with the returned key
and the same workspace, for example:

```json
{
  "workspaceRoot": "/work/shop",
  "projectKey": "storefront",
  "view": "navigation",
  "compareTo": "redesign-2595-a46dfd2565",
  "page": { "size": 5 }
}
```

Follow `nextCall` without changing the selectors. Also follow `rulesCall`
to inspect the [router rules](framework-versions.md#two-views-of-a-router-proposal)
for the same pin, even with no navigation sites. A rule can lack a source
observation in that report even when the navigation review finds affected
links. Don't add the counts.

Start a new request without
the cursor to filter, for instance with `"kind": "imperative"` or
`"status": "changed"`. To see **every observed placement** of one authored operation,
follow `siteCall` if offered, or keep the project, target and navigation
view and replace filters and paging with `siteId`. Use `rowId` for one
placement. Use `proofCall` when offered for the full readings and source
locations. A refusal isn't a proposed edit. If the comparison is too large
or the site spans pages, inspect every placement manually; combining pages
cannot verify an edit.

After a change, start again without old identifiers. The editor can include
unsaved text; the MCP server can't.

In `--expert` mode use `aurelia_project_configurations`
with `view: "router-migration"` instead. A CLI using the short command
`migration` has the same contract as the default MCP tool.

The original MCP target `redesign-2595` is still pinned to `1f1641b78b`.
The newer pin includes a [fix for disabled href handling](https://github.com/aurelia/aurelia/commit/00469d984e).
With `useHref: false`, the router did not intercept clicks but could still
rewrite the attribute. The fix leaves the value as written. Check the
document base and hash mode: `href="reports"` may now request a document
instead of changing an in-app hash. An object bound to `href` can appear as
`[object Object]`. If you meant to bind a route instruction, check whether
`load` is appropriate. This option doesn't affect `load`.

## One name, two destinations

Suppose the app has these routes in one table:

```ts
{ id: 'reports', path: 'archive', component: Archive },
{ id: 'report-list', path: 'reports', component: Report }
```

Here are different questions about the same spelling in a simple root shell
on RC.2, with ordinary history and a single viewport:

| Authored operation | RC.2 | Proposed behavior |
| --- | --- | --- |
| Click `<a load="reports">` | Shows Archive and writes `/archive` | Shows Report and writes `/reports` |
| Copy that link | Rendered `href` points to `/reports` | Same rendered path |
| Click `<a load="route: reports">` | Shows Archive; rendered path is `/reports` | Still shows Archive; rendered path becomes `/archive` |
| `router.load('reports')` on the root router | Targets Archive | Targets Report |
| `router.load({ component: 'reports' })` | Targets Archive | Still targets Archive |
| `router.generatePath('reports')` | Produces `archive` | Produces `reports` |

These are not interchangeable. In particular, an unchanged rendered path
doesn't establish the clicked destination. A path generator doesn't navigate.
An active check asks about a live route tree. A guard may redirect, deny or
never run. Inspect the operation and starting context before interpreting an
answer.

If the intent is to keep opening Archive in this example, try
`router.load({ component: 'reports' })` in the method and
`load="route: reports"` on the anchor. Recheck the rendered address: keeping
the click does **not** keep the link people copied. If the intent is to open
the page at the path `reports`, the bare string may already express it under
the proposal.

## Preview one change in VS Code

The edit command is for projects with the installed and active RC.2
router, comparing against the a46dfd2565 snapshot. It can handle selected
literal links, router calls in TypeScript or JavaScript, and redirects
returned from `canLoad`. A broader set of operations can be reviewed
without offering edits.

1. Select the site and choose **Review Change**. Check the source file
   and line: two identical links in one template are two separate decisions.
   The command looks at the whole site, including placements outside the
   current filter or page.
2. Read **Effect and trade-offs**. Select **On #2595**, **On the active
   router** or **With LegacyUrlSyntax** to compare the original source with
   the edit at one placement. The aim is to preserve the installed router's
   navigation, not to infer which page the author wanted.
3. Choose **Preview Change**. Inspect the read-only diff, then close that tab
   to return to the original editor. Choose **Apply Change** only if you
   want that edit. Escape cancels. An alternative shown in the original
   finding isn't itself an approved edit.
4. Choose **Open Changed Site** and inspect the result. To undo, use Undo
   once **in the changed file**, which may not be the file you started from.
   Recheck the project after the edit or undo.

The tools analyze the proposed source again before offering it. They check
the operation and route at each placement, including the parameters and
viewport, and compare the links and addresses the edit would produce.
They don't run your application. If a route table, project setting,
dependency or file changes during review, the old proposal may no longer
apply even when its text still matches. Use **Recheck** for a fresh review
or start again in the intended project. If the editor reports that it
can't see an unsaved change, resolve that buffer first.

### A change can preserve the click without repairing old links

In the example above, after changing the anchor to
`load="route: reports"`, compare these four actions:

| Action after the edit | RC.2 | #2595 | #2595 with `LegacyUrlSyntax` |
| --- | --- | --- | --- |
| Click the link | Archive | Archive | Archive |
| Copy the newly rendered link | `/reports` | `/archive` | `/archive` |
| Open the **old copied link** `/reports` | Archive | Report | Archive |
| Open the **old written address** `/archive` | Archive | Archive | Archive |

After you apply this edit, **the link still appears under Changed**.
The click now opens Archive on both routers, but the rendered `href` still
differs between versions. That's a difference to review, not a second
instruction to edit the same link.

These are results for this route table, not a promise about compatibility
mode. Add another route whose **id** is `archive` and whose path is
`further`. A click that opens Archive and writes `/archive` can now
open that third page on reload. Check the old link and the address bar
separately. Changing a source file can't update anyone's bookmarks.

### Other input forms

- A path in an identity slot, such as `{ component: 'items/42' }`, can be
  replaced by a string path only if that path still selects the same route
  and parameters. A different alias for the same component isn't enough.
- In a single outlet named `main`, RC.2 can read `items/42@main` as
  item `42` in that outlet. The proposal can read it as item `42@main`.
  Removing the suffix may change which outlet is used in a different
  layout. Don't strip it project-wide.
- With a route `{ id: 'item', path: 'items/:id', component: Item }`, the
  older `load="item(id=42)"` can become `load="items/42"`. Check that
  the value received by the component is still `42`, not just that
  the same component appeared.
- A dynamic target, a path generator, an active check or a compound
  instruction can require information the review doesn't have. The tools
  don't replace the entire expression with a simpler one just because one
  observed destination matches.

## Check all placements before changing a shared source

**Review only** explains what prevents a change. Use **Compare Placements**
when available.

One template or method can be used under multiple mounts. Suppose Sales has
the collision above and Staff has only the `reports` **path**. The app root
also has a `reports` id, pointing at a third page. A contextual
`load('reports')` can change only under Sales. Switching to an explicit id
there can preserve the Sales destination **but send Staff to the app root**.
The same class calling the root `IRouter` without a context starts at the
root, not at either mount.

Count source sites separately from placements. A site can have a changed
placement and an unchanged one. Don't add the distinct-site counts for
different statuses to compute a project total. A filtered page isn't the
whole inventory.

Also read the coverage notes. For example, an app can use a build plugin to
pair a component with an HTML file that the language tools couldn't identify
as its template. The review can name unexamined files without treating them
as navigation sites. A discovery limit can leave files outside the review
altogether.

| Status | What to do |
| --- | --- |
| Changed | Identify which outcome changes and which one the app needs to preserve. Check each proposed alternative at every placement. |
| Unchanged | Treat it as a control for the modeled operation, not a guarantee about runtime effects. |
| Unknown | Inspect the missing value, live state, context or package evidence. |
| Not ours | A similarly named resource or call isn't a router operation here. Don't migrate it as one. |
| Gap | Inspect the surrounding code or template; the review couldn't follow this use far enough to classify its behavior. |

## Verify the migration in the running app

1. Exercise links and calls from each affected parent. Check the page and
   parameters, the address written after navigation, and the result of
   opening the rendered link in a fresh tab. Repeat after reload.
2. Try real saved addresses, including old viewport and parameter syntax.
   The project can't enumerate users' bookmarks. Test `LegacyUrlSyntax`
   separately if considering it. Reading an old address is different from
   resolving an in-app instruction.
3. Check dynamic values, callbacks and wrappers, lazy registrations, guard
   results, and how callers handle synchronous throws versus rejected
   promises. A method named `load` alone does not establish a router call.
4. Re-run the inventory after the change. Review unknowns and gaps even if
   the changed count is zero.

For runnable examples and their observed outcomes, see the
[router migration fixture](../fixtures/release-migration/README.md).
