# Reviewing an Aurelia framework change

Your app is on RC.2. The staging build still fails on an HTML import
that RC.2 was supposed to fix. Did the upgrade miss something?

Use the [Aurelia 2 extension](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
for VS Code (0.6.0) or [Aurelia MCP 0.4.0](../packages/mcp/README.md#install-the-published-release)
to check which packages your app uses and [compare with another release](#compare-before-you-upgrade).
You don't need a second installation or an `aurelia.project.json` file.

[Choose upgrade checks for your app](rc-upgrades.md#choose-checks-for-your-app) · [Run the same example on all three RCs](rc-upgrades.md)

For the [unreleased 2.0 candidate](freeze-upgrades.md), use a source build
and compare with `candidate-5e3888dfe6`. The earlier preview remains
`freeze-5ca34bb1f0`. Both cover the full framework, not just the router.

## Which version is the app using?

Look at **who imports the package**. In one Vite app we updated
`aurelia` from RC.1 to RC.2 and left the plugin pinned to RC.1.
At the project root, `node_modules/@aurelia/template-compiler` still
contained RC.1. The app’s runtime resolved a different copy.

| Start here | Follow the import to | Version in this app |
| --- | --- | --- |
| `@aurelia/runtime-html` | `@aurelia/template-compiler` | RC.2, nested under `aurelia` |
| `vite.config.ts` | `@aurelia/vite-plugin` | RC.1 |
| That plugin | `@aurelia/plugin-conventions` | RC.1 |

Check the compiler to explain the name of a local in a template.
If the build fails to import an HTML file, [check the plugin and the build command](rc-upgrades.md#if-you-use-the-aurelia-vite-plugin).
Finding the plugin on disk doesn't prove it processed that file.

**In VS Code**, open a file from the app. Run **Aurelia: Review Framework Version**.
In 0.6.0 choose **Inspect active interpretation**. Under **Installed · by importer**,
find the import from `@aurelia/runtime-html` to `@aurelia/template-compiler`.
Check what it requested, which version it found and the manifest path.

**With MCP**, call [`aurelia_map`](../packages/mcp/docs/task-comparison.md)
with the absolute `workspaceRoot` and `view: "projects"`. Find the app by
directory. Give `aurelia_framework` the same root and the app’s `projectKey`.
Look for the importer and package together. Follow `nextCall` in the same
session if there's another page.

**From the terminal**, run the [CLI](../packages/mcp/README.md#try-the-cli)
from the app directory. With a local install:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js framework
```

Check the project and active profile. **Installed packages** is the
default. A [development profile](#when-the-package-version-hasnt-changed)
can select different rules for the same installation. If you have a
[source build](#when-the-compiler-matches-more-than-one-release), you
can also compare selected JavaScript entries with the published files.

## Compare before you upgrade

Start from the app that produces today’s behavior. Choose the release
you plan to install: `2.0.0-rc.0`, `2.0.0-rc.1` or
`2.0.0-rc.2`. These are comparison targets, not `frameworkProfile` settings.
The review applies the target's rules to the same source files.
It won't predict which dependencies your package manager will update.

Take the [shipping screen](rc-upgrades.md#run-the-shipping-screen).
On RC.1 the label says **Ship to Jo**. On RC.2 the same template says
**Ship to Sam**. Both the view model and `gift` have a `recipientName`,
so a missing-property check won't catch the mistake.

```html
<let recipient_name.bind="gift.recipientName"></let>
<p>Ship to ${recipientName}</p>
```

RC.0 and RC.1 create a local called `recipientName`. RC.2 keeps the
underscore, so the interpolation reads the buyer's `recipientName`
from the view model instead. Change the declaration to
`recipient-name.bind` and all three compilers create `recipientName`.
Changing the interpolation to `${recipient_name}` would fix RC.2
but break the earlier versions. If the label is the only use of this
local, you can also read `${gift.recipientName}` directly.

Edit the declaration here. **Rename** on the interpolation can rename
the buyer's property instead. Before renaming a property near a
`<let>`, check both the old name and the proposed one against the
locals. A new name can make a read refer to a local for the first time.
If the compiler is uncertain, resolve that first and try different
values for the buyer and recipient.

In the **source build**, the editor and MCP can refuse a rename when
those two spellings would point to different owners. Don't finish it by
renaming just the TypeScript property. [Check which compiler each build uses](#when-the-compiler-matches-more-than-one-release),
then preview the rename again.

A linked install can change that answer without changing the app or
its version numbers. Suppose the app links to an RC.2 runtime. Beside
the link sits an RC.1 compiler; beside the runtime itself sits RC.2.
Normally Vite follows the link before looking for the compiler. With
`resolve.preserveSymlinks: true`, it can find RC.1 instead.

If you use `resolve.dedupe`, check **where Vite found the runtime**
as well as which compiler it loaded. Two links can point to the same
`@aurelia/runtime-html` file. Asking Vite to use the link at the project
root can change which compiler that file imports when links are preserved.
Check the command you actually use: `serve` and `build` can have different
settings for links, deduplication and `resolve.alias`.

The [implementation table](../packages/semantic-runtime/FRAMEWORK-VERSIONS.md#verified-changes)
describes this checkout. The published tools cover only some of these
changes. Comparing **RC.0 to RC.2**, they find the spelling change but
miss a [change to a watch callback in the same component](rc-upgrades.md#what-can-the-tools-tell-you-before-you-install-rc2).

### In VS Code

1. With a template or script open in your current app, run
   **Aurelia: Review Framework Version**. Check the project and active
   profile in the title. The default is **Installed packages**.
2. For the label on RC.0 or RC.1, choose **Compare with Aurelia 2.0.0-rc.2**.
   Search for `recipient_name` or `let-underscores`.
   The result points to the declaration in `<let>`,
   not the interpolation on the next line.
3. Select the result to see which name each compiler uses. Choose
   **Open Source** to inspect the binding or **Back** to review another
   finding. Longer explanations have a **More** button.
4. Make the hyphen edit and run the comparison again. Look for
   `recipient-name` under **Unchanged behavior** in 0.6.0 or **Matching
   rule observations** in the source build. [Try changing the recipient](rc-upgrades.md#make-the-order-safe-to-move-in-either-direction)
   before and after the upgrade.

The review includes unsaved edits. It won't apply changes or put
hypothetical errors in Problems. The editor checks again before opening
source and can ask you to repeat an outdated review. If several projects
own the file, start from the intended project's `aurelia.project.json`.

### With MCP

MCP reads files on disk. Save the template **and its view model**.
If you use the [Codex example](../packages/mcp/docs/providers/codex.md),
its four tools don't include version reviews. Check that the client
permits `aurelia_framework` and `aurelia_migration` or use the
[CLI](../packages/mcp/README.md#try-the-cli). Use the same app and project
key as in the [installation check](#which-version-is-the-app-using).

For the label example, pass these arguments to `aurelia_migration`, using
your own root and project key. For an app-wide first pass, omit `area`
and `status` so you can also see unresolved results and gaps:

```json
{
  "workspaceRoot": "/absolute/path/to/workspace",
  "projectKey": "store",
  "compareTo": "2.0.0-rc.2",
  "area": "templates",
  "status": "changed"
}
```

The `let-underscores` row shows the change from `recipientName` to
`recipient_name`. Save the hyphen edit and repeat the request. The row
disappears because you asked for changes. Remove `status` to find it again
as `unchanged`. Remove `area` too to review the whole project.

Follow `nextCall` for another page in the same session.
[See how to do that in the CLI](../packages/mcp/docs/task-comparison.md#read-every-page-of-a-cli-comparison).

To inspect one finding, keep the workspace, project and `compareTo`, set `view: "rules"`
and replace the filters and page with its `rowId`. After saving a change or
replacing a dependency, start again without IDs or cursors.

In `--expert` mode, choose the app with `aurelia_workspace_overview`. Use
`aurelia_project_configurations` with `view: "framework"` and optional
`compareTo` for rule observations, or `view: "router-migration"` for
navigation.

## What the counts mean

The first result in VS Code gives project totals. Select it for coverage and
a breakdown by area. MCP reports the same project totals even if you ask for
one file or one page.

A **rule site** is one rule at one location. Two rules at the same location
count twice. The published tools group results at a shared source range.
If different parents use that template, check the behavior under each
parent before changing the shared line. See [two findings that disappear
for different reasons](rc-upgrades.md#why-did-both-findings-disappear).

| Result | What to check |
| --- | --- |
| Changed (`changed`) | What relies on the difference? For the label, look for reads of both names. |
| Unresolved (`unknown`) | The tools couldn't compare the two sides reliably. For example, seeing a site on only one side doesn't establish that a feature appeared or disappeared. |
| Unchanged (`unchanged`) | Both versions agree on this rule here. Other uses in the same file can still differ. |
| Rule gap (`gap`) | The rule differs or is unresolved, but the tools found no site to check. Look for uses outside the review. A file filter omits these project-wide gaps. |

When confirmed and uncertain results appear together, the editor offers a
shortcut to the unresolved sites or gaps. Choose **Back to all results** to
return. If the review found no sites, coverage stays open. Even a complete
review covers only the rules and sites it reports. Build and test the app
after the upgrade.

### Can two fixes cancel each other out?

The depot picker shows **North**, but the shipping request preview says
**South**. Here's the binding:

```html
<let to-binding-context ship_to_id.bind="selected"></let>
```

Unlike the gift label's local, this binding writes to the view model.
Both `shipToId` and `ship_to_id` start at South. When `selected` changes
to North, RC.0 and RC.1 write `shipToId`. RC.2 writes `ship_to_id`.
The form's `submit()` reads `this.shipToId`. Two developers fix the RC.2
request independently. What happens when they merge?

| Edit | Destination on RC.0 and RC.1 | Destination on RC.2 |
| --- | --- | --- |
| Neither | North | **South** |
| Read `this.ship_to_id` in `submit()` | **South** | North |
| Write with `ship-to-id.bind` | North | North |
| Both | **South** | **South** |

With both edits the compilers agree on the name. The form reads the
other field. If you need to roll back by changing packages alone,
keep just the hyphen edit. Change the depot and check the request on
both versions.

**Recheck** doesn't replay an earlier install. With **Installed packages**
active, comparing this app with RC.2 after upgrading it to RC.2 shows
even the **original** declaration as unchanged. Keep the earlier result
alongside the source and lockfile that produced it.

### When a build fails but the import looks fine

An [HTML import in a Vite library](rc-upgrades.md#if-you-use-the-aurelia-vite-plugin)
worked in a production build on RC.1 and failed with `--mode staging`.
Nothing in the app's `vite.config.ts` set the mode. It came from the
command line.

Comparing RC.1 with RC.2 in a **source build**, the import in
`src/main.ts` showed up as **unchanged** for the default build. The
project review also had a **gap** for `vite-command-html`. Filtering
by `src/main.ts` hid that gap. Running the staging build on both releases
showed why it mattered: only RC.2 could build that import in staging.

### One shared link, two results

The **source build** can report separate results for the same line
when it can identify distinct placements. For example, a link in one
template can have a different destination under each parent. A change
under one parent and no change under the other count as two findings,
not two edits. **Open Source** takes you to the shared line.
**Open Placement**, when offered, takes you to the context used for
that reading. Check the [other readings](../packages/mcp/docs/task-comparison.md#inspect-the-installation-and-a-shared-location-in-a-source-build)
before acting on a filtered result.

## When the compiler matches more than one release

RC.0 and RC.1 ship identical production JavaScript for the
`@aurelia/template-compiler` entry `dist/esm/index.mjs`. In the
[shipping screen](rc-upgrades.md), that compiler gives both versions
the same name for the recipient. But whether a correction gets counted
depends on `@aurelia/runtime`. Those entries differ.

**In a [source build](development.md#build-from-source)**, choose
**Inspect packages by importer** in the VS Code review. If you have the
wrong project, use **Choose App…**. In the [source CLI](../packages/mcp/README.md#develop-from-source),
try these from the language tools checkout with the path to your copy:

```sh
node packages/mcp/out/query.js framework --workspaceRoot "/work/store" --view packages --packageName "@aurelia/template-compiler"
node packages/mcp/out/query.js framework --workspaceRoot "/work/store" --view packages --packageName "@aurelia/runtime"
```

On the RC.0 sample, look at the compiler import from
`@aurelia/runtime-html`. Its manifest says RC.0. The entry matches
**RC.0 and RC.1**. The runtime entry matches **RC.0 only**.
You haven't installed two compilers. The same file belongs to both
releases. Their **development** entries (`dist/esm/index.dev.mjs`)
differ: RC.1 can warn about a component that includes itself without
a guard. A production entry match can't tell you whether you'll see
that warning.

**What if the entry matches but the review still warns?** Suppose the
RC.1 compiler has the right production file but a copy of RC.0's
`index.dev.mjs`. The review flags the development file and still uses
the production entry to compare the label. If it flags `package.json`,
check the entry settings, including conditional exports. Find out which
file the dev server and the deployment build each use.

An alias can change the answer **without changing any installed file**.
Suppose `resolve.alias` redirects `@aurelia/template-compiler` to an older
copy when you run Vite. The analyzer can still find the expected RC.2 file.
Check the alias for the command you're running. If the review says a
pattern *might* apply, it hasn't established that the redirect happened.
Inspect the loaded module before editing the binding. A custom resolver
or a different Vite config can also change the result without a warning.

| What the source build reports | Next check |
| --- | --- |
| `matched` | Read all matching versions. Check whether the package and entry you care about are the ones your bundler selects. |
| `conflict` | The selected file matches a different build from the advertised version. Check the lockfile, overrides and any linked package. [Both unreleased builds advertise RC.2](freeze-upgrades.md#if-you-have-the-preview-build). |
| `unrecognized` | No catalog match for the JavaScript at that entry. Check for a patch or preview. This doesn't identify a branch. |
| `unavailable` or no entry evidence | The tool may lack a JavaScript entry or a reference for this version. An identical file in an older release doesn't verify this one. |

For a conflict or unrecognized build, don't rely on the manifest to
settle the affected rule. Check the actual installation. Replacing it
with a pinned interpretation would tell you what that pin means, not
which version you have.

Without comparable JavaScript, the tools can still use version
metadata. A type-only import doesn't select a runtime.

These are checks of the analyzer's selected JavaScript entries, not
proof that a whole package is unchanged or that the browser ran those
files. After replacing a package, **Recheck** in the source extension
or start a fresh MCP review without old cursors.

### When the build matches but TypeScript disagrees

The JavaScript entries for `@aurelia/state` match between published
RC.2 and the [2.0 candidate](freeze-upgrades.md). The declarations for its
binding renderers in `dist/types/state-templating.d.ts` differ.
That difference alone doesn't mean dispatch or rendering changed.

Even checking `dist/types/index.d.ts` isn't always enough. In
`@aurelia/template-compiler` that file is identical on all three RCs and
the candidate. Follow the re-export of `ITemplateCompiler`. With strict
null checks, TypeScript lets you read `result.instructions.length`
after `compile()` on the RCs. With the candidate declarations it reports
that `instructions` may be missing (TS18048). For example,
when there's no template to compile, the compiler can return the input
unchanged. Check for instructions before using them.

If a review flags a declaration, check the file behind the import in
the affected project. Typecheck each install separately. Two copies with
the same package name and version can share a TypeScript resolution even
when their files differ. A comparison doesn't switch your type checker
to the target declarations.

## When the package version hasn't changed

Several different builds say `2.0.0-rc.2`. Check the revision before
choosing a profile. For instance, the [2.0 candidate and earlier preview](freeze-upgrades.md#if-you-have-the-preview-build)
share the same template compiler, but differ in how the router handles
[a navigation started during a redirect](router-migration.md#did-the-retry-work).
Check the router file to distinguish those builds. Neither is the older
development snapshot named `master-af62886741`.

The framework at `af62886741` still reports RC.2. Yet the same
[review panel](../fixtures/release-versions/app/src/review-panel.html)
behaves differently with Vite conventions enabled. On published RC.2,
the `stamp` attribute sets the browser tab title to **Stamped**. On the
development checkout the panel still says **Review**, but the tab keeps
the [original title](../fixtures/release-versions/app/index.html), **Release review**.

Look at [the two classes in the same file](../fixtures/release-versions/app/src/review-panel.ts).
Only `ReviewPanel` is exported. The development version skips
`StampCustomAttribute`. Export that class too and the title changes again.
In your app, check that conventions process the file before changing its
exports.

**Considering the change?** Leave **Installed packages** active and
compare with `master-af62886741`. Only that review uses the development
rules.

**Already running that exact checkout?** You can use those rules for
everyday editing. First make sure everyone's tools support version 2 of
the [project file](project-configuration.md#framework-profile). Older tools
reject the **entire** file, including exclusions. If you still need
[version 1](project-configuration.md#sharing-a-configuration-and-rolling-back),
stick with a comparison.

Otherwise, set these fields in the app's `aurelia.project.json`. Keep
your existing exclusions and finding settings.

```json
{
  "version": 2,
  "frameworkProfile": "master-af62886741"
}
```

Now the development rules are active. To check a proposed return to
published RC.2, compare with `2.0.0-rc.2`. **Installed packages**
(`installed`) reads what's installed now, not the version you had before
an upgrade. Remove `frameworkProfile` or set it to `"installed"` to return
to automatic selection.

The profile refers to a fixed revision, not the tip of master. It changes
analysis without installing packages, running the app, switching the Vite
compiler or changing AOT support.

### Preview packages

Packages from a pull request can also advertise RC.2. For instance, the
parser in the #2595 preview at `95ee0f2` recognizes `[item]of pairs` as
array destructuring where published RC.2 doesn't. If an importing manifest
requests a `pkg.pr.new` preview, automatic selection leaves the affected rules
unresolved rather than guessing a revision. Verify the installed code and
try the behavior in the app. A lockfile override, linked checkout or
repackaged build can go undetected.

## Two views of a router proposal

Consider a route with no links to it:

```ts
const route = { path: 'forecast', component: () => import('./forecast') };
```

Even if the [navigation inventory](router-migration.md) is empty, the
upgrade can change when the import runs. With eager loading off, RC.2
calls the factory when it sets up the route table. Both router snapshots
defer the call until navigation or discovery. With `useEagerLoading: true`,
the two readings for the factory should agree.

Selecting a router snapshot in **Review Framework Version** opens a
read-only review. Inspect both views for the same app and revision:

- **Navigation** (MCP `aurelia_migration`, `view: "navigation"`, the default
  for these snapshots) shows template links, calls in code and guard
  redirects in their routing contexts. Check the destination, the rendered
  address and any bookmarks people already have.
- **Review Router Rules** (`view: "rules"` with the same `compareTo`)
  includes route IDs, factory timing and the behavior of static links.
  A link can appear in both views, and one link can occur in several
  contexts. Don't add the counts. Even a change from matching by ID to
  matching by path can still take you to the same page.

`redesign-2595` names `1f1641b78b`. `redesign-2595-a46dfd2565` includes
the later `useHref: false` fix. Both snapshots and `master-af62886741`
predate the [#2595 merge](https://github.com/aurelia/aurelia/pull/2595).
Neither router snapshot represents the merge or a final 2.0 release.

To study the router on top of `master-af62886741`, keep that profile active
and **compare with** a router snapshot. The comparison keeps the development
rules for templates. If you set `frameworkProfile` to the router snapshot
instead, all non-router rules come from installed packages.

For release, master and `installed` targets, the review includes routing
rules alongside other framework rules. The
[2.0 candidate and earlier preview](router-migration.md#comparing-with-the-20-preview)
also have a navigation inventory. Unlike the two router snapshots,
their default review covers the whole framework.

## Maintaining the next profile

1. Start with the [release census](../scripts/release-census.json).
   With the framework release tags available, run
   `node scripts/release-census.mjs` from the repository root. It compares
   the checked-in ledger with public npm archives. Investigate differences
   before updating it with `--write`. Check each published package, not just `aurelia`:
   a new package version doesn't prove all its dependencies changed.
2. Give each new revision a distinct name in the
   [profile catalog](../packages/semantic-runtime/src/framework/versions.ts).
   Keep old names tied to their original commits. Regenerate the entry
   catalog with `node scripts/framework-build-catalog.mjs --write`, then
   run the same command without `--write` to check it. Inspect new entry
   layouts, conditional exports and shared chunks before trusting a match.
   Keep the [candidate](../scripts/framework-candidate.json) and
   [earlier preview](../scripts/framework-freeze.json) separate from the
   published census. Check the [re-exported declarations](../scripts/framework-declarations.mjs)
   as well as each package's entry point.
3. Check both versions. Identify which packages implement the behavior in
   [release rules](../packages/semantic-runtime/src/framework/release-rules.ts).
   Keep lowering, registration and observation in the code that performs
   them. Give each new rule an area and a verification step in the
   [migration assessment](../packages/semantic-runtime/src/api/migration-assessment.ts).
4. Try the [installed fixture](../fixtures/release-versions/README.md)
   outside the checkout. Include a mixed workspace, a dependency-only
   switch and reversal, and a linked build that still reports the previous
   release. Compare the emitted binding or registration with what the editor
   and MCP report. Include a case that should stay the same.
5. Test the new RC as **both** source and target against every published
   RC, including itself. Add it to the [native matrix](../scripts/release-versions-matrix.mjs)
   with explicit expected outcomes. Run `node --test scripts/release-versions.test.mjs`
   to check the missing-release and replacement controls.
   Compare direct jumps with adjacent upgrades on
   the same app. Include a cross-version fix and an unchanged control.
   Check the example and rollback on installed tools as well as a build
   from this checkout.
6. On publication, check the actual npm packages before enabling a rule
   for that exact version. Don't promote a whole preview by renaming it.
   Check the configuration and editor schemas, both tools' comparison
   targets and the older profile again. Qualify new compiler ABIs separately
   for builds.
