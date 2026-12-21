# Router migration: which address did you save?

Debugging the app you have now? In a source build you can
[inspect where a link or router call starts](routing-context.md)
without comparing versions.

Moving between RC.0, RC.1 and RC.2? [Check the published routers](#moving-between-published-rcs).
For the [unreleased 2.0 candidate](#comparing-with-the-20-preview), use the
separate target in a source build of the language tools.
The booking example below compares RC.2 with a **pre-merge snapshot**,
not another published release.

You send a colleague a link to the agent fares in a booking app and
bookmark the page yourself. After a router upgrade, your bookmark still
works. Your colleague sees the public prices.

Before changing the app, try **Copy link address** on **Partner terms**.
You get `/offers`. Now click the link and look in the address bar:
`/contracts`. Both addresses work on Aurelia RC.2.

Leave the released router installed. We'll compare RC.2 with
[snapshot `a46dfd2565` of #2595](https://github.com/aurelia/aurelia/tree/a46dfd25650105672933a1769d71f0c33fce3a5c),
the default target of **Review Router Migration to #2595**. If you already
installed a preview, [check which router you're comparing](#which-router-am-i-comparing)
first.

You can [review the project in VS Code](#start-with-the-project-not-a-search-for-strings)
or [ask an agent](#compare-on-hover-or-from-an-agent) about saved files.
Use the [Aurelia 2 extension](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
for VS Code (0.6.0) or [Aurelia MCP 0.4.0](../packages/mcp/README.md#install-the-published-release).

## One name, two destinations

Here's the desk menu in `desk.html`. The invoice button opens the same
page as the first link.

```html
<a load="offers">Partner terms</a>
<button click.trigger="review()">Review invoice</button>
<a load="cabins">Cabins</a>
<au-viewport></au-viewport>
```

Look for `offers` in the route table below. To try the example, use the
published RC.2 packages, standard decorators and a build that imports
HTML as text. This entry point uses ordinary browser history with a
base of `/`.

```ts
import { resolve } from '@aurelia/kernel';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { IRouter, route, RouterConfiguration } from '@aurelia/router';
import template from './desk.html';

@customElement({ name: 'agent-rates', template: '<h1>Agent fares</h1>' })
export class Contract {}

@customElement({ name: 'promotions-page', template: '<h1>Public offers</h1>' })
export class Offers {}

@customElement({ name: 'cabins-page', template: '<h1>Cabins</h1>' })
export class Cabins {}

@route({ routes: [
  { id: 'offers', path: 'contracts', component: Contract },
  { id: 'public', path: 'offers', component: Offers },
  { id: 'cabins', path: 'cabins', component: Cabins }
] })
@customElement({ name: 'booking-desk', template })
export class Desk {
  readonly router = resolve(IRouter);
  review() { return this.router.load('offers'); }
}

new Aurelia()
  .register(StandardConfiguration, RouterConfiguration)
  .app({ host: document.body, component: Desk })
  .start();
```

On RC.2, the router finds a route with the **id** `offers` first. The
snapshot treats the bare string as a **path**. Both routes exist, so
nothing has to fail for a customer to get the wrong fares.

| With the original source | Published RC.2 | Snapshot `a46dfd2565` |
| --- | --- | --- |
| Click **Partner terms** | Agent fares · `/contracts` | Public offers · `/offers` |
| Click **Review invoice** | Agent fares · `/contracts` | Public offers · `/offers` |
| Copy **Partner terms** without clicking | `/offers` | `/offers` |
| Click **Cabins** | Cabins · `/cabins` | Cabins · `/cabins` |

Checking the link's `href` alone would miss the change. Leave the Cabins
link alone: the id and path already take you to the same page.

## Start with the project, not a search for strings

Open a template, script or `aurelia.project.json` in the app and run
**Aurelia: Review Router Migration to #2595**. Check the app and target
in the picker. With an active workspace but no app document open, you can
start by choosing an app. **Choose App or Target…** lets you open a file
in another app or select the earlier, read-only snapshot.

The first row opens the project options. You can also type `filter`,
`guide` or `recheck`. **Open Guide** works offline.

### Find the source behind a difference

Search for `offers`. You can find both the link and the method, even if
their files aren't open. The editor calls each written operation a
**site**. Repeat the link on another line and you have two sites.
Use one link [under two parents](#check-all-placements-before-changing-a-shared-source)
and you have one site with two **placements**.

1. Select the link. Look under **All placements**. Choose a placement
   and open **Outcomes** to compare the destination, the rendered link
   and the address after a click. **More** expands long explanations.
2. Use **Open Source** to see the link, or **Related Sources** to find
   the route declaration, owner, registration or mount. To resume after
   opening a source file, run the command again in the app.
3. Look at the call in `review()` separately. The button has no link
   to copy, but the address it writes can still end up in a bookmark.

The review follows router calls in TypeScript and JavaScript through
import aliases and dependency injection. It also checks redirects
returned by `canLoad`. If it can't tell whether a call goes to the
router, check what the caller passed in. A local method named `load`
might just fill a cache.

Choose **Review Router Rules** even if you don't find any links. For
example, a route with a path and `component: () => import('./forecast')`
can change *when* the factory runs. The [rule review](framework-versions.md#two-views-of-a-router-proposal)
checks configuration across the app. It can cover some of the same code
as the navigation review, so don't add their counts.

## Preview one change in VS Code

In this example the editor can propose a change when your installed and
active router is RC.2 and the target is `a46dfd2565`. It can do this for
some literal links, router calls and redirects returned by `canLoad`.
You can still review differences on RC.1 without applying edits.

For **Partner terms**, we want to keep opening Agent fares. Say which
route you mean by giving its id explicitly:

```html
<a load="route: offers">Partner terms</a>
```

1. Select the original link and choose **Review Change**. Check the
   file and line. The editor considers every placement of this site,
   including those outside the current filter.
2. Read **Effect and trade-offs**. Choose **On #2595**, **On the active
   router** or **With LegacyUrlSyntax** to compare the original and
   edited source on that router. Check the parameters and viewport as
   well as the component.
3. Select **Preview Change** and inspect the read-only diff. Close the
   diff tab to return. **Apply Change** rechecks the proposal and edits
   just this occurrence in your app now. Escape cancels. No package is
   installed or changed.
4. Choose **Open Changed Site** to inspect the result. If it's still
   the last edit in that file, **Undo** once there to reverse it. It may
   not be the file you started from. Recheck after the edit or undo.

What about **Review invoice**? The link edit didn't touch `review()`.
On the snapshot, the button still opens Public offers. If it should
take agents to their contract, review this second change:

```ts
review() { return this.router.load({ component: 'offers' }); }
```

Here `component` takes the route id. What if a third call is *supposed*
to open the public page at `/offers`? The bare string does that on the
snapshot, but still opens Agent fares on RC.2. The editor tries to
preserve what RC.2 does. It can't decide which fare that caller needs.

### A change can preserve the click without repairing old links

Run **Recheck Project** after both edits. The **Changed** filter now
finds one site instead of two: **Partner terms**. The click takes you
to Agent fares on both routers. Look at what happens when you copy
the link.

| After the edit | RC.2 | Snapshot | Snapshot with `LegacyUrlSyntax` |
| --- | --- | --- | --- |
| Click **Partner terms** | Agent fares | Agent fares | Agent fares |
| Copy the link now | `/offers` | `/contracts` | `/contracts` |
| Open the old copied link `/offers` | Agent fares | Public offers | Agent fares |
| Open the old bookmark `/contracts` | Agent fares | Agent fares | Agent fares |

If your app receives only `/offers`, it can't distinguish a link an agent
sent last month from a new link to a public offer. Decide where that URL
should go. Editing the anchor again won't change anyone's saved copy.

`LegacyUrlSyntax` changes how the snapshot reads an incoming URL. It
doesn't turn the old in-app instructions back on. With that option, try
the **original** `load="offers"`: clicking opens Public offers, but
reloading `/offers` opens Agent fares.

Even the bookmark depends on the route table. Suppose you add a support
page with id `contracts` and path `help`. With `LegacyUrlSyntax`, the
**edited** link opens Agent fares and writes `/contracts`. Reload and
you get Support.

## Check all placements before changing a shared source

This example compares RC.2 with the **historical router proposal**
`a46dfd2565`. For other targets, see [published RCs](#moving-between-published-rcs)
or [the 2.0 candidate](#comparing-with-the-20-preview).

Suppose you filter for changes under North and find this link in a
template shared with South:

```html
<a id="parent" load="../reports">Sibling</a>
```

In the [router test fixture](../fixtures/release-migration/README.md#test-one-alternative-at-a-time),
North has an id and a competing path named `reports`. South has only the
path. The app root has its own `reports` id.

| Link and router | From `/north/new` | From `/south/new` |
| --- | --- | --- |
| Original link on RC.2 | `/north/archive` | `/south/reports` |
| Same link on the snapshot | `/north/reports` | `/south/reports` |
| `load="route: ../reports"` on the snapshot | `/north/archive` | `/archive` |

The explicit id restores North's old destination but takes South out of
its branch. The same thing happens if you use `IContextRouter` and change
`this.local.load('../reports')` to `this.local.load({ component: '../reports' })`.
A call on the root `IRouter` without a context starts at the root instead.

When you see **Review only**, use **Compare Placements** if offered.
An alternative shown for North may be wrong for South. Check where each
use starts before deciding whether the parents need different instructions.
Before editing, copy the link under **each** parent. Click it and record
the address bar separately.

| Start here | Keep this destination | Check on the new build and again after rollback |
| --- | --- | --- |
| North | North’s archive | Click, open the old copy, reload the bookmarked address |
| South | South’s reports | Repeat from South. The app’s root archive is a different screen. |

Try the new links on the restored build too. A working click can still
leave someone with a bookmark they can’t reopen.

### Read the filters and counts

**Filter Results…** combines status, kind, current file and owner. All
filters must match the *same placement*. Select **Whole project** to
clear them. Text search uses summaries and can miss terms omitted from
the index. Open a site to inspect all its placements.

The [sample app](../fixtures/release-migration/README.md#check-the-public-inventory)
has 65 sites and 81 placements. **Changed** selects 34 sites with 46
placements. Only 41 of those placements changed. The other five are
all under `/south/new`, including the link above. Each of those five
sites appears under both **Changed** and **Unchanged**.

In a source build, the filtered heading uses the **whole project** as
the denominator: 34 of 65 sites, 41 of 81 placements. The shared link
itself says **1/2 match**. Choose **Show Whole Project** to clear the
filter without changing the app or comparison. If you preview an edit
to a shared link, the confirmation names one example placement. Review
the others before applying it.

| VS Code filter | What to check |
| --- | --- |
| Changed | Which outcome matters? Would a change preserve it everywhere this source runs? |
| Unchanged | Try it as a control, as with Cabins. Is the runtime behavior also the same? |
| Unresolved | Which value, package, starting context or live state is missing? |
| Coverage gaps | Can you trace the call or binding where the review stopped? |
| Not router-owned | Check the receiver or resource. Don't migrate a local namesake. |

Open **Coverage and totals** to see what the review could examine. A
build plugin can pair a component with an HTML file that the editor
doesn't recognize as its template. Some unexamined files can be listed;
others may never have been discovered. Zero changes doesn't settle either
case.

### Other input forms

- With `{ id: 'item', path: 'items/:id', component: Item }`, the old
  `load="item(id=42)"` can become `load="items/42"`. Check that the
  component receives `42`. For an object such as `{ component: 'items/42' }`,
  first check whether a string path selects the same route and parameters.
  Two routes can use the same component.
- In a single outlet named `main`, RC.2 can read `items/42@main` as
  item `42` in that outlet. The snapshot can read it as item `42@main`.
  Removing the suffix everywhere could change the outlet in another layout.
- `router.generatePath('offers')` returns `contracts` on RC.2 and `offers`
  on the snapshot in the booking app. It doesn't navigate. An active check
  depends on the live route tree. Try the operation the app actually uses.
- Dynamic targets, compound instructions and calls with query options
  can require manual work. Even when the review can show a URL for a
  `load` call with literal `queryParams`, it won't propose a replacement
  for that call.

### Recheck instead of resuming an old edit

A teammate can change the meaning of `offers` by editing just the route
table. Choose **Recheck** when prompted, or **Recheck Project** from
the review. The editor keeps the filters. Look for **Last reviewed**
even if the site now falls outside the filter. If the editor can't
identify the same occurrence, choose it again.

The editor also rechecks dependencies, configuration and open buffers
before submitting a change. If a change isn't visible to the editor,
restore the file's usual language mode, save it or discard the changes.
Check the encoding and line endings if the editor can't safely replace
text. It won't normalize a file as part of this edit.

## Verify the migration in the running app

Try the build you intend to deploy, with the real base URL and server
configuration. Keep a list of published URLs outside the editor.

1. From each parent, click the link and exercise the corresponding
   method or guard. Check the page, parameters, viewport and address bar.
   A guard can redirect or cancel a navigation before the address changes.
2. Open the rendered link in a fresh tab. Reload it. Try Back and Forward.
   Separately open the old copied link and the old address from the
   browser bar. Repeat with `LegacyUrlSyntax` if you're considering it.
3. Try dynamic inputs, wrappers and lazy routes. For calls that fail,
   check whether the caller handles both a synchronous throw and a
   rejected promise.
4. Rerun the review. Check remaining differences, unresolved sites and
   gaps. Keep the tests for links you deliberately left alone.

**Manual Checks** helps you track these tests. From the project list it
covers the whole app, even with a filter active. Use ↓ to focus the list,
Space to mark a test you ran and Enter to keep the marks for this review.
One URL can appear at several sites. Checking that address once doesn't
test every click. Marks reset when the review changes. **At edit**
reminders can retain earlier URLs for recent edits in the same session,
but the list is limited.

## Compare on hover or from an agent

For a quick comparison in VS Code, set this in the workspace folder's
settings:

```json
{ "aurelia.routerComparison": "redesign-2595-a46dfd2565" }
```

Hover `offers` in the original link. Look for `Contract` by ID on RC.2
and `Offers` by path on the snapshot.
**F12 still goes to the active declaration.** Suggestions and Problems
also use the active project. Hover covers supported static links, not
guard outcomes or live state. Set the option back to `"off"` to hide the
comparison.

For a [saved-file review](../packages/mcp/docs/task-comparison.md), ask
the agent to match the app's directory in `aurelia_map` with
`view: "projects"`. Use the returned key and the same workspace in
`aurelia_migration`. For example:

```json
{
  "workspaceRoot": "/work/booking",
  "projectKey": "desk-rc2",
  "view": "navigation",
  "compareTo": "redesign-2595-a46dfd2565",
  "page": { "size": 5 }
}
```

- Follow `nextCall` without changing the selectors. Follow `rulesCall`
  when offered to inspect the same snapshot's router rules.
- To see just the calls in code, start without a cursor and add
  `"kind": "imperative"`. To see changes, use `"status": "changed"`.
- For one site, follow `siteCall` or replace filters and paging with
  `siteId`. Keep the project, workspace, target and navigation view.
  Use `rowId` for one placement. Follow `proofCall` when offered for
  full details and source locations. If a site spans pages, inspect
  every placement manually. Joining pages can't authorize an edit.

MCP doesn't write the changes. It sees saved files; VS Code can already
be showing the effect of an unsaved route declaration. After saving,
restart without old IDs or cursors. The CLI command is `migration`.
In MCP 0.4.0's `--expert` mode, use
`aurelia_project_configurations` with `view: "router-migration"`.

## Which router am I comparing?

The active rules normally come from the installed packages. To ask what
would change, leave those rules in place and choose a **comparison**.
Switching the active profile first can leave you comparing the snapshot
with itself.

| Comparison target | What it selects |
| --- | --- |
| `candidate-5e3888dfe6` | **Source builds only.** The [unreleased Aurelia 2.0 candidate](#comparing-with-the-20-preview), including the merged router. |
| `freeze-5ca34bb1f0` | **Source builds only.** The earlier 2.0 preview. [Check listeners that navigate during a redirect](#did-the-retry-work). |
| `redesign-2595-a46dfd2565` | The [later snapshot](https://github.com/aurelia/aurelia/tree/a46dfd25650105672933a1769d71f0c33fce3a5c), including the [disabled href fix](https://github.com/aurelia/aurelia/commit/00469d984e). The default for the #2595 command. |
| `redesign-2595` | The [original snapshot](https://github.com/aurelia/aurelia/commit/1f1641b78b), read-only. This older setting still means the same revision. |

With `useHref: false`, the earlier snapshot could still rewrite the
attribute even though the router didn't handle the click. The later one
leaves it to the browser. Check the document base and hash mode:
`href="reports"` can request a document instead of changing an in-app
hash. An object bound to `href` can appear as `[object Object]`. If you
meant a router instruction, consider `load`, which this option doesn't
affect.

[The redesign merged](https://github.com/aurelia/aurelia/pull/2595)
after both snapshots. Neither tracks master or predicts the final 2.0
release. For example, the [merged router](https://github.com/aurelia/aurelia/commit/28ce9d0ca4d89bc89c63faff3e713c2e8e7ff58c)
can restore app data in `history.state` on reload where the snapshot
doesn't. Test that data separately. Neither snapshot includes the later
[decision about pages without child routes](https://github.com/aurelia/aurelia/pull/2596).

**Already installed a PR build?** A preview can still report
`2.0.0-rc.2` while the original **Partner terms** link opens Public
offers. In that case the edit above would *change* its destination.
The tools check for `pkg.pr.new` requests at the router registration
and in the router's own dependencies on `@aurelia/runtime-html` and
`@aurelia/route-recognizer`. With the default `installed` profile, a
preview request leaves the version visible but router behavior unresolved.
Local builds and overrides may leave no such request. Check which
packages actually load. Use a [development profile](framework-versions.md)
to study a specific snapshot. To plan the move from RC.2, compare the
original source on the published packages.

**In the source build**, a proposal can be refused even if the selected
router file matches RC.2. For example, the dev server might load a
preview from `index.dev.mjs` while the production build still loads
RC.2 from `index.mjs`. An edit that preserves the production destination
can switch pages during development. Check the router and its dependencies
[in both builds](framework-versions.md#when-the-compiler-matches-more-than-one-release).
After correcting the installation, request a new proposal.

## Comparing with the 2.0 preview

Use the [source build](freeze-upgrades.md#compare-while-the-rc-is-still-installed).
Leave your RC active. The 2.0 command now compares with the unreleased
**2.0 candidate** at `5e3888dfe6`. The #2595 command still starts with
the pre-merge router snapshot.

- **At a link or call:** run **Aurelia: Inspect Routing Context** and
  choose [**Review for Aurelia 2.0**](routing-context.md#can-vs-code-change-the-link-for-me)
  when offered. Check all placements of that operation.
- **Across the app:** run **Aurelia: Review Router Migration to 2.0**.
  From either starting point, **Review Change** can check for one
  proposed edit with RC.2 installed and active. To revisit the earlier
  preview at `5ca34bb1f0`, use **Choose App or Target…**.
- **Across the framework:** run **Aurelia: Review Framework Version**.
  Its **Review Router Sites** option opens a read-only comparison.

With `aurelia_migration`, keep the same app and
`compareTo: "candidate-5e3888dfe6"`. Use `view: "rules"` for the full review
or `view: "navigation"` for the [site review](#compare-on-hover-or-from-an-agent).
Keep the view and target on subsequent calls. Don't resume a review
started against the earlier preview or one of the snapshots.

### Did the retry work?

You're on `/archive`. Your app tries to open a missing route.
An `au:router:navigation-cancel` listener immediately calls
`router.load('retry')`. That call resolves to `true`. Where do you end up?

| With `restorePreviousRouteTreeOnError: true` | What we saw in the browser |
| --- | --- |
| RC.0, RC.1 and RC.2 | The retry succeeded, **then** the router restored `/archive`. |
| Earlier preview and candidate | The router restored `/archive` **first**. The retry left us on `/retry`. |

The original call rejected with AUR3401 in both cases. Check the page
and address after the retry **and** the restoration finish. When we
waited until after restoration to retry, all builds ended on `/retry`.

A **redirect** can also trigger a cancellation, but it's a different
case. Our guard redirected to `/other`. The cancellation listener
started `/slow`, where another guard had to finish first. On the RCs
and the candidate, `/slow` opened, then `/other`. Both calls succeeded.
Only the earlier preview let the redirect overtake the listener's
navigation. That call failed with AUR3352. All builds ended on
`/other`, so check both promises as well as the page.

### Does the old address still work?

Try the [booking example](#one-name-two-destinations) on the candidate
with its default URL syntax. Before you upgrade, **copy** the Partner
terms link (`/offers`), then **click** it and bookmark `/contracts`.
Both addresses open Agent fares on RC.2.

After the [two edits](#preview-one-change-in-vs-code), **Partner terms**
and **Review invoice** should both open Agent fares on the candidate.
So should `/contracts`. But open the old `/offers` in a new tab and you
get **Public offers**. Test the original addresses again on rollback,
not just the links the repaired app produces.

Keep `{ component: 'offers' }` in `review()` if you need that rollback.
The candidate also accepts `{ route: 'offers' }` in the call. In this example
the latter passed TypeScript on the RCs too, but clicking **Review invoice**
failed with AUR3400. That's a different spelling choice from the link's
`load="route: offers"`, which worked on the RCs and the earlier preview.

### Can the Members page open Admins?

The Users layout has two child routes, `members` and `admins`. The
Members page has no child routes and no `<au-viewport>`. At
`/users/members`, try this link **inside Members**:

```html
<a load="admins">Admins</a>
```

The link can render `/users/members/admins`. Clicking it doesn't open
Admins. Both `admins` and `./admins` start the lookup in Members.
Even if the root has a `fallback`, the candidate doesn't try to put it
inside Members. An attempt that failed with AUR3174 on the RCs with
that fallback now fails with AUR3401.

For this lookup in a development build of the candidate, AUR3401 suggests
writing `../admins` instead. It doesn't retry the navigation. Change the link to
`load="../admins"` to start at Users. Click it, then reload the address:
both should open Admins at `/users/admins` on the RCs and the candidate.
In the **Users layout** itself, `load="admins"` already works. Don't
change every occurrence of the string.

For a return to a published RC, [compare with that release](freeze-upgrades.md#can-i-switch-back).
The candidate inventory isn't a reverse edit plan. Comparing the candidate
with itself doesn't offer an upgrade edit.

## Moving between published RCs

Choose the exact release in [Review Framework Version](framework-versions.md#compare-before-you-upgrade),
not **Review Router Migration to #2595**. Check the installed
`@aurelia/router` and the `@aurelia/route-recognizer` that router imports.
The results below are from apps with matching packages. They're checks
to run in your app, not a list of changes the editor promises to find.

In MCP, use `aurelia_migration` with `compareTo` set to the release,
`view: "rules"` and `area: "routing"`. The separate navigation inventory
and edit review don't target published RCs. If you
[build the new tools from source](development.md#build-from-source),
check the placement of each reported link. One template can supply the
same link to several parents. [Inspect the whole range](../packages/mcp/docs/task-comparison.md#inspect-the-installation-and-a-shared-location-in-a-source-build)
before acting on a result filtered to changes.

### Can a Q3 note turn into a Q4 note?

A rates page copies `next.queryParams.get('period')` into its heading
in `loading`. The user can type a draft note. Start at
`/rate-reports?period=Q3`, type **Revisit FX rate** and change just the
query, keeping the same route and path parameters:

```ts
await router.load('rate-reports', {
  queryParams: { period: 'Q4' },
  transitionPlan: 'replace'
});
```

In all three releases, the URL and `ICurrentRoute.query` say Q4.
Try each call from a fresh Q3 draft:

| Option on this call | RC.0 | RC.1 and RC.2 |
| --- | --- | --- |
| Omit `transitionPlan` | Q3 heading, draft stays | Q3 heading, draft stays |
| `'replace'` | Q3 heading, draft stays | Q4 heading, draft gone |
| `'invoke-lifecycles'` | Q3 heading, draft stays | Q4 heading, **Q3 draft still present** |

From RC.1 the explicit call option takes effect even on this query-only
change. A `transitionPlan: 'replace'` on the **route** alone still gives
the first row here. Before choosing between reuse and replacement, decide
what the note belongs to. If it belongs to a quarter, save or set it
aside under Q3 before switching. Save a different note in Q4, then
reopen both quarters. Which note did each one get?

### Is this a child route or a parameter?

Suppose a parent accepts both `parent` and `parent/:id`, and its
child has path `child`. Open a link with `load="parent/child"`.
The address is `/parent/child` either way. Did the child render?

With the default settings in this example, the parent takes `child`
as the value of `:id` on all three releases. With `useEagerLoading: true`,
the child route wins on RC.1 and RC.2. RC.0 doesn't support that option.
If you're going back to RC.0, also check imports of `IContextRouter`:
that release doesn't export it.

### Which page did the slash select?

With a base of `/`, give the app root and its `sales` child a route with
`path: 'target'`. Put `<a load="/target">Open</a>` inside Sales. On RC.0 and
RC.1 the link opens the local page at `/sales/target`; on RC.2 it opens
the root page at `/target`. Both destinations exist, so a successful
navigation alone misses the change.

In this layout, `load="target"` opens the local page on all three.
`load="../target"` opens the root page on all three because Sales is
exactly one level down. Recheck each parent before changing a shared link.

### Keep a bookmark from the old build

With `sales` as a parent and `item/:id` as its child, try
`<a load="sales/item/foo%20bar">Item</a>` at the root. The item page
receives `foo bar` after the click on every RC. Now bookmark the
**address bar** and reload:

| Release | Address after the click | Reload in the same app |
| --- | --- | --- |
| RC.0 | `/sales/i/item/foo%20bar` | No matching route |
| RC.1 | `/sales/item/foo%20bar/item/foo%20bar` | No matching route |
| RC.2 | `/sales/item/foo%20bar` | Opens the item |

In this example **Copy link address** gives the intended path on all
three. Upgrading fixes the next click. It doesn't rewrite a URL someone
already saved. Try those old addresses against the new deployment and
decide which need redirects.

**Using hash routing?** Start at `/app/#/`, navigate to an item,
then press **Back**. In an app with base path `/app/`, RC.0 and
RC.1 restored the address but left the item visible (`AUR3500`).
RC.2 showed Home again. Testing only at the site root (`/#/`)
missed the difference.

### Check readers of route IDs, not just links

If two paths capture the same parameter name, [trace the value to
the call that reads it](routing-context.md#which-id-does-the-page-read).
With `by-route`, also check the keys the router uses to group values.

A parent named `booking-desk` mounts the bare class `Reports` with
`routes: [Reports]`. Its element name is `rate-reports` and it declares
no route settings. In that child, read the query by route using its
`IRouteContext` after opening `/rate-reports?period=Q4`:

```ts
const periods = context.getRouteParameters({
  mergeStrategy: 'by-route',
  includeQueryParams: true
}).period;
```

The child key in `periods` is `booking-desk/rate-reports` on RC.0 and
RC.1, but `rate-reports` on RC.2. The address doesn't change. If another
part of the app uses that key, give the route an explicit ID and update
the lookup together. For example, `{ id: 'quarterly', path: 'rate-reports',
component: Reports }` gives the child key `quarterly` on all three.

## Other LSP clients

The [language server protocol](../packages/language-server/src/protocol.ts)
separates discovery, review and editing. None of these requests writes files.
Clients without `workspace/configuration` can enable comparison on hover
with `"routerComparison": "redesign-2595-a46dfd2565"` in
`initializationOptions`.

For [one link or call under the active rules](routing-context.md),
the source build accepts `aurelia/navigationContext` with the open
document’s `uri`, `documentVersion` and cursor `position`. No target
is needed. For a `review`, show each placement separately. Check
`coverage` and `reason` before interpreting an empty list. Recheck
the current position and response before opening a source location.

For a comparison with another router:

1. **Choose an app.** Send `aurelia/routerProjects` with `{}`. Before
   switching editors, recheck the selected project's identity, source
   and `scopeKey`. Use a fresh, verified `anchor` to open a document in
   that app. Start a new review there.
2. **List sites.** Send `aurelia/routerMigrationSites` with the open
   document's `uri`, `documentVersion`, an explicit `target` from the
   table above and optionally `page: { size: 25 }`. Keep the returned
   `reviewKey` and pass `page.nextCursor` as `page.cursor` with the
   same filters. Pages count sites. Each site's `matching` and `counts`
   describe matching and total placements.
3. **Inspect a site.** Send `aurelia/routerMigration` with the same
   origin, target and `reviewKey`, plus `siteId` instead of filters.
   Page through all placements. Don't reuse cursors across methods,
   filters, targets or apps. Reread the same page and compare
   `evidenceKey` before navigating. For stale results, start over
   without keys or cursors.
4. **Request a proposal** only for `redesign-2595-a46dfd2565` or, with
   the source build, `candidate-5e3888dfe6` or `freeze-5ca34bb1f0`.
   Start from the verified RC.2 installation, not an active preview. Send
   `aurelia/routerMigrationEdit` with `uri`, `documentVersion`, `target`,
   the inventory's `revision` and `reviewKey`, and the selected `siteId`.
   Don't supply a project, filter, path, range or replacement.
5. **Confirm and recheck.** For `proposed`, show the placements and diff.
   After explicit confirmation, repeat the same request with its `planKey`.
   Require an identical proposal including `proposalId`. Check the current
   buffers, target version, physical identity and bytes against
   `workspaceEdit.aureliaWorkspaceEditTransaction`. Reject partial
   conversions. The client owns application and undo. Never apply a
   refused, stale, unavailable, unowned or ambiguous result.
