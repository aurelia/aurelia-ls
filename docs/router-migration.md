# Reviewing a project for router proposal #2595

Use the development build of the language tools. The review asks what would
change if this project used the path and identity rules from
[#2595 at a46dfd2565](https://github.com/aurelia/aurelia/tree/a46dfd25650105672933a1769d71f0c33fce3a5c).
It's a read-only comparison, not a GA prediction. It does not choose between
the [separate proposals for pages without child routes](https://github.com/aurelia/aurelia/issues/2598).

## Start with the project, not a search for strings

Open an app template or script in VS Code and run **Aurelia: Review Router
Migration to #2595**. Check the project and framework basis first. The review
uses the [active interpretation](framework-versions.md), normally the
installed packages. Don't activate the router proposal to preview it. If
it's already active, comparing it with itself won't tell you what an upgrade
from the installed router would change.

The inventory includes files that aren't open. Search in the picker narrows
the current page; use the filters to narrow the project. Inspect the reason
and related sources for a finding. If a route, registration, package or
buffer changes, recheck before relying on a previous selection. Reviewing
doesn't switch live diagnostics or apply fixes.

For example, if a teammate changes a route declaration on disk while the
list is open, selecting a row can offer **Recheck** instead of showing the
old destination. Rechecking starts a fresh project review, without the
old filter or page. If you switched projects, run the command again
from a document in the project you intend to review.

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

For MCP, save first. Get the exact project key for the app root from
`aurelia_workspace_overview`. Call `aurelia_project_configurations` with
that key and the same workspace, for example:

```json
{
  "workspaceRoot": "/work/shop",
  "projectKey": "storefront",
  "view": "router-migration",
  "compareTo": "redesign-2595-a46dfd2565",
  "page": { "size": 10 }
}
```

Keep the selectors when following a page cursor. Start a new request without
the cursor to filter, for instance with `"kind": "imperative"` or
`"status": "changed"`. To see **every observed placement** of one authored operation,
remove other filters and pass its `siteId`. Use `rowId` for one placement.
After a change, start again without old identifiers. The editor can include
unsaved text; the MCP server can't.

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

## Check all placements before changing a shared source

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
