# Where does this `load` start?

On the Profile page at `/accounts/42`, **Sign-in methods** works.
**Check access** leaves you on Profile. Both links say `load="security"`.
Copy either link and you get `/accounts/42/security`. Paste that address
into a new tab and the sign-in methods appear.

That’s what we saw in a browser with the [unreleased Aurelia 2.0 preview](freeze-upgrades.md)
at `5ca34bb1f0`. On published RC.2, **Check access** also fails,
but the broken link has a clue in its address: `/accounts/42//security`.
Start by finding the template that owns each link.

## Inspect a link in your app

Use a [source build of the language tools](development.md#build-from-source).
The published VS Code extension 0.6.0 and MCP 0.4.0 don’t include
this inspection.

1. In [VS Code](development.md#try-an-edit-in-vs-code), hover over
   the value of `load` or the [argument in a router call](#which-router-did-the-script-call).
   Put the cursor there, press **F1** and run **Aurelia: Inspect Routing Context**.
2. If there are [several placements](#one-link-under-two-parents),
   choose one. The editor sees your source, including unsaved edits.
   It doesn’t know which page is in your browser.
3. Check the component chain and **where lookup starts**. Select a
   result for details. **Open route declaration**, when available,
   shows where the route is registered. A destination is a prediction
   before guards run.

Planning an upgrade? [Check whether VS Code can propose an edit](#can-vs-code-change-the-link-for-me)
without leaving the link or call you’re inspecting.

For saved files, use [`aurelia_explain` or the `explain` CLI](../packages/mcp/docs/task-comparison.md#where-does-this-navigation-start-source-build)
at the same position. Use `view: "navigation"` in MCP or
`--view navigation` in the CLI to focus on placements. Neither tool
runs the app.

## Two links on the same screen

Here are the relevant routes in our example. The app is hosted at `/`.

| Route table | Path | Component |
| --- | --- | --- |
| App | `accounts/:accountId` | Account |
| App | `security` | CompanySecurity |
| Account | `''` (empty) | Profile |
| Account | `security` | Security, with ID `account-security` |

**Account** owns the first link and the viewport:

```html
<a load="security">Sign-in methods</a>
<au-viewport></au-viewport>
```

**Profile** appears inside that viewport. It owns the second link:

```html
<a load="security">Check access</a>
```

The layout looks in Account’s table, where it finds Security. Profile
has no child routes or viewport. Its link starts in Profile and can’t
find a child named `security`. Opening the copied URL starts a new
navigation from the app root instead.

To open the sibling page, change **only the link in Profile** to
`load="../security"`. On the preview this fixes the click **without
changing the rendered link address**.

Why doesn’t `../` discard `42`? It goes up one **routing level**.
Profile contributes no URL segment, while Account contributes two.
Try predicting where a second `../` would take you.

| Link in Profile | Origin | First table searched | Result on RC.2 and the 2.0 preview |
| --- | --- | --- | --- |
| `security` | Profile | Profile | No matching child |
| `../security` | Profile | Account | Security at `/accounts/42/security` |
| `../../security` | Profile | App | CompanySecurity at `/security` |

If you mean the company page, `load="/security"` starts at App on
these two builds. [Earlier RCs can handle a leading slash differently](router-migration.md#which-page-did-the-slash-select).

We checked the destinations in the browser. The tools can see
`accounts/:accountId` without knowing the account number for this
visit. If the result is unresolved, check the parent’s path and the
actual parameter. To isolate the lookup in a test app, try the
fixed path `accounts/42` instead.

## Which router did the script call?

In TypeScript or JavaScript, inspect the **argument** of `load`, not
the method name. These are members of Profile in the same example.
`resolve` comes from `@aurelia/kernel`; the router services come from
`@aurelia/router`.

```ts
local = resolve(IContextRouter);
router = resolve(IRouter);
context = resolve(IRouteContext);

signIn() { return this.local.load('security'); }
sibling() { return this.local.load('../security'); }
policy() { return this.router.load('security'); }
parent() { return this.router.load('../security', { context: this.context }); }
```

- To navigate from a routed component, use `IContextRouter`. In Profile,
  `signIn()` fails for the same reason as **Check access**. In `sibling()`,
  the origin is still Profile, but the parent step makes Account the
  first table searched. In Account itself, `signIn()` already works.
- For app-wide navigation, use `IRouter`. Hover over `security` in
  `policy()`. **In App › Account › Profile** shows where Profile
  appears. **From App** tells you why the call opens CompanySecurity.
- An explicit `context` overrides the default **before** the router
  processes `../`. In `parent()`, that puts the origin back in Profile.
  The call reaches Security, just like `sibling()`.

These calls use RC.2 or the 2.0 preview. RC.0 has no `IContextRouter`.

For `this.router.load(this.destination, { context: this.context })`,
inspect `destination`. The tools may know the receiver but not the value
of the argument. If a caller supplies a context at runtime, check the
object it passes. **Unknown** doesn’t mean the call will fail.

## What if I know the route ID?

On the **2.0 preview**, Profile can also use `load="route: account-security"`
or `this.local.load({ route: 'account-security' })`. Unlike `../security`,
the ID search starts in **Profile**. It checks the nearest table first,
then searches upward. **Account** supplies the match. If Profile registers
the same ID for its own child, the nearer registration wins.

Don’t use that as a cross-version fix. On RC.2 the ID link in this
Profile didn’t reach Security, and the object call failed with AUR3400.
The [relative path](#two-links-on-the-same-screen) worked on both builds.

## One link under two parents

The same Dispatch component appears under North and South. It has
`<a load="../reports">Branch reports</a>` and a button that calls
`this.local.load('../reports')`. Which report will open?

- **App → North → Dispatch:** lookup starts in North and finds
  NorthReports at `/north/reports`.
- **App → South → Dispatch:** lookup starts in South and finds
  SouthReports at `/south/reports`.

Choose **Back to all placements** to check the second answer. If you
see **Limited**, check what’s missing before changing the shared source.
After editing a parent route, use **Recheck at cursor**.

In the running app, try both the link and the button from each branch.
Verify which report appears. A guard can redirect or cancel navigation.
For the link, also open a copy in a fresh tab. Separately, reload the
address you got after clicking. A method call has no link to copy.

## Do I need to compare versions?

No. Inspection uses the [active project rules](framework-versions.md#which-version-is-the-app-using),
normally from the installed packages. You can leave
`aurelia.routerComparison` off. To add a second reading on a
supported template link, [choose a comparison for hover](../packages/vscode/README.md#review-a-router-link).
That doesn’t change the active rules.

**Why does the editor say 2.0 preview when my package says RC.2?**
Choose **Why these rules?** in the routing inspector. Look for the
`@aurelia/router` import in the file that registers your router.
The preview still advertises RC.2. The selected JavaScript can match the
preview but not the published RC.2 file, even when both manifests agree.

The reverse is possible too: you can select preview rules in
`aurelia.project.json` while the app still loads RC.2. Check the
[package evidence](framework-versions.md#which-version-is-the-app-using)
and the bundle your app serves before changing the link.

Already on the preview? **Review Router Migration to 2.0** then checks
the same rules on both sides. To see how a published RC would interpret
this source, run **Aurelia: Review Framework Version** and choose that
release. This won’t change the active profile.

## Can VS Code change the link for me?

For some migrations, yes. The fix for **Check access** above is a
manual edit. Here’s a case where the editor can help.

In a warehouse app, `<a load="reports">Archive</a>` opens Archive
on RC.2 because its route has the ID `reports` and path `archive`.
On the 2.0 preview, the path `reports` opens Reports instead.

1. Put the cursor on `reports` and run **Aurelia: Inspect Routing Context**.
   Choose **Review for Aurelia 2.0**. This compares that exact link
   across **all** its placements, even if you selected just one.
   The target is the unreleased preview at `5ca34bb1f0`, regardless
   of the hover setting.
2. With RC.2 installed and active, choose **Review Change**. This asks
   for a proposal, not an edit. If you see **Review only**, read why
   the editor can’t propose one replacement across all placements.
   On RC.0 and RC.1 the comparison is read-only.
3. Here the proposal is `load="route: reports"`. It keeps the click
   on Archive, but on the preview the link now copies as `/archive`.
   Someone who copied `/reports` on RC.2 will still get Reports after
   the upgrade, not Archive.
4. Choose **Preview Change**, inspect the diff and close it. Confirm
   **Apply Change** to recheck and edit just this link. Other calls
   and installed packages stay as they were.

**No comparison offered?** Check that you’re in your own app source,
the editor could resolve the operation, and the same installed RC is
active in every placement. For a wider search, run
[**Aurelia: Review Router Migration to 2.0**](router-migration.md#comparing-with-the-20-preview).
**Review Router Sites** from the framework comparison is read-only.

For saved source, [`aurelia_migration` or the `migration` CLI](../packages/mcp/docs/task-comparison.md#compare-with-the-20-preview-source-build)
can show a proposal. Neither applies it.
