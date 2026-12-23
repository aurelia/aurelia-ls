# Comparing an RC with the Aurelia 2.0 preview

A warehouse operator clicks **Print label** once. The order used to open
as well. After the upgrade it stays closed, just as intended. Why did
the printer get **two jobs**?

[Try the example](#one-click-two-listeners) · [Check your own app](#what-else-should-i-try) · [Coming from the earlier preview?](#if-you-tried-the-earlier-preview) · [Switch back](#can-i-switch-back)

Compare your app with the **2.0 candidate** at
[`5e3888dfe6`](https://github.com/aurelia/aurelia/commit/5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48).
Its name in settings and tool requests is `candidate-5e3888dfe6`.
The earlier **2.0 preview** at
[`5ca34bb1f0`](https://github.com/aurelia/aurelia/commit/5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d)
is still available as `freeze-5ca34bb1f0`. Both are unreleased. Their
packages still say `2.0.0-rc.2`. Installing that version from npm
gives you the published RC.2, not either build.

You can try the example on a published RC with the
[Aurelia 2 extension for VS Code](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
(0.7.1) or [Aurelia MCP 0.5.0](../packages/mcp/README.md#install-the-published-release).
Check the target list in each tool you use. Extension 0.6.0 and MCP
0.4.0 can [compare published RCs](rc-upgrades.md) but don't recognize
either preview.

## Compare while the RC is still installed

Keep the source, manifest, lockfile and project settings that produced
the result you're seeing. Record the operation and what you expect it to
do. In the example we want one label and no row click. The old behavior
isn't quite right either.

[Check which packages the app uses](framework-versions.md#which-version-is-the-app-using).
Leave **Installed packages** active. You don't need a second install or
an `aurelia.project.json` file to compare.

- **VS Code:** Open a file in the app, run **Aurelia: Review Framework
  Version** and choose **Compare with Aurelia 2.0 candidate (5e3888dfe6, unreleased)**.
- **MCP:** Ask `aurelia_framework` for the targets. In
  `aurelia_migration` use the same project and workspace, with
  `compareTo: "candidate-5e3888dfe6"` and `view: "rules"`.
- **CLI:** With MCP installed locally, run this from the directory
  containing the installation. For a separate or hoisted install,
  [locate the CLI script](../packages/mcp/README.md#try-the-cli).
  Keep the session open for the entire comparison:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js --jsonl
```

Send one line at a time, replacing `/work/store` with the absolute
workspace path. If the first response lists multiple projects, add the
intended `projectKey` to the second request.

```jsonl
{"name":"aurelia_map","arguments":{"workspaceRoot":"/work/store","view":"projects"}}
{"name":"aurelia_migration","arguments":{"workspaceRoot":"/work/store","compareTo":"candidate-5e3888dfe6","view":"rules"}}
```

Start with the whole app. A filter for changes leaves out
[unresolved sites and rule gaps](framework-versions.md#what-the-counts-mean).
[Follow the remaining pages](../packages/mcp/docs/task-comparison.md#read-every-page-of-a-cli-comparison)
in that session. When present, send the entire `value.value.nextCall`
object as the next line.
File paths within a workspace start at its root, not at the folder named
by `projectKey`.

## One click, two listeners

Try this in an empty `store` directory outside other workspaces. This
example uses Node 24, npm and the **published** RC.2. You can also start
on `2.0.0-rc.0` or `2.0.0-rc.1`. The counters stand in for the printer
and the order screen.

```sh
npm init -y
npm install --save-exact aurelia@2.0.0-rc.2
npm install --save-dev --save-exact typescript@5.9.3 vite@7.3.8
```

Save these three files side by side.

**`index.html`**

```html
<!doctype html>
<order-desk></order-desk>
<script type="module" src="/main.ts"></script>
```

**`tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler",
    "strict": true, "skipLibCheck": true, "noEmit": true, "types": []
  },
  "include": ["main.ts"]
}
```

**`main.ts`** — keep the backslashes so Aurelia evaluates the expressions.

```ts
import { Aurelia, CustomElement } from 'aurelia';

export class OrderDesk {
  labels = 0;
  opens = 0;

  queueLabel() { this.labels++; }
  openOrder() { this.opens++; }
}

const Desk = CustomElement.define({
  name: 'order-desk',
  template: `
    <div click.trigger="openOrder()">
      <button type="button" click.trigger="queueLabel()"
              click.trigger:left.stop.prevent="queueLabel()">
        <span>Print label</span>
      </button>
    </div>
    <p>Labels queued: \${labels}</p>
    <p>Orders opened: \${opens}</p>
  `
}, OrderDesk);

Aurelia.app(Desk).start();
```

Run `npx tsc` and then `npx vite`. Open the address Vite prints and
click the words **Print label** once. On every RC you should see
**Labels queued: 1** and **Orders opened: 1**.

[Compare with the 2.0 candidate](#compare-while-the-rc-is-still-installed).
Look for `event-modifier-fallback` at `click.trigger:left.stop.prevent`.
On these RCs that attribute is plain text to the template compiler.
The first listener queues one label and the click bubbles to the row.
On the candidate the second attribute becomes a listener too. It stops
the click from reaching the row, but **both** listeners on the button
call `queueLabel()`.

Try these edits from the original, reloading before each click.
Each cell shows **labels queued / orders opened**.

| Button attributes | RC.0, RC.1 and RC.2 | Expected on the candidate |
| --- | --- | --- |
| Both as written | 1 / 1 | 2 / 0 |
| Remove only the plain `click.trigger` listener | 0 / 1 | 1 / 0 |
| Keep both but change `left.stop.prevent` to `left+stop+prevent` | 2 / 0 | 2 / 0 |
| Keep just the listener below | **1 / 0** | **1 / 0** |

Replace the whole button with:

```html
<button type="button" click.trigger:left+stop+prevent="queueLabel()">
  <span>Print label</span>
</button>
```

Compare again after each of the last two edits. Both remove the
dotted listener from the review. Only one fixes the duplicate.
You can tell which by clicking the button on the RC you already have.

For built-in modifiers, write a colon after `.trigger` or `.capture` and
join the modifiers with `+`. Don't replace punctuation across the app:
custom commands and patterns can change which binding wins. If you're
working from [offline guidance](../packages/mcp/docs/task-comparison.md#look-up-offline-guidance),
check its source revision. Choosing a profile doesn't update bundled examples.

Check the actual click target too. `left` checks the mouse button. Add
`& self` to the remaining handler and click the inner `<span>`:
**0 / 1**. The listener skips both the method and `stop`, so the click
still reaches the row.

### Can Space print twice too?

Try a different pair of listeners on the same button:

```html
<button type="button" click.trigger="queueLabel()" keydown.trigger:space="queueLabel()">
  <span>Print label</span>
</button>
```

Focus the button and press Space once. In Chromium, each RC queued one
label. The earlier preview queued two. Check for the same duplicate on
the candidate. This time both compilers recognized the binding.
The **runtime** started matching `space` to the space
character in `event.key`. The key handler ran, then the browser activated
the button with a click. Pressing Enter still queued one.

If you're adding a shortcut just to make a native button work from
the keyboard, try the click listener alone. Also test focus order:
`keydown.trigger:tab+prevent` can now match Tab and prevent focus from
moving on.

## If you have the preview build

Work in a separate copy. Match the archive hashes for the
[candidate](../scripts/framework-candidate.json) or the
[earlier preview](../scripts/framework-freeze.json) against the packages
your app uses, including nested dependencies. Check the lockfile and the
files your development and production builds actually load.

In the [package review](framework-versions.md#when-the-compiler-matches-more-than-one-release),
check the importer and the file. For example, look at `dist/esm/index.mjs`:

| Package | What that one file can tell you |
| --- | --- |
| `aurelia` | Identical on RC.1, RC.2, the earlier preview and the candidate. |
| `@aurelia/template-compiler` | The two unreleased builds share a compiler. It differs from published RC.2. |
| `@aurelia/runtime`, `@aurelia/runtime-html`, `@aurelia/router`, `@aurelia/fetch-client` | Each has a distinct candidate entry. Check the ones your app uses. |

With the original button and a published RC.2 compiler alongside the
earlier preview runtime, we still got **1 / 1**. The opposite mix gave
**2 / 0**. So even the duplicate doesn't identify the runtime.

A file can match the candidate and **conflict** with its advertised
RC.2 version. Matches count distinct selected files, not whole packages.
They don't switch the active profile. Don't pick a profile to explain
a mixed installation. Run your type checker too: identical JavaScript
entries can ship with [different TypeScript declarations](framework-versions.md#when-the-build-matches-but-typescript-disagrees).

Once you've verified the **candidate**, set these fields in the app's
[project file](project-configuration.md#framework-profile). Keep any
existing exclusions and findings. Use a private copy if others still
use tools that don't recognize the profile.

```json
{
  "version": 2,
  "frameworkProfile": "candidate-5e3888dfe6"
}
```

Check the active profile in both tools. It changes analysis, not the app.
In VS Code, read **Check types vs published release** separately from
**Differs from 2.0 candidate**. Putting back an RC.2 declaration file can
clear the first warning and introduce the second. Inspect the package and
file; an empty list doesn't verify an installation.

## What else should I try?

Pick the operations your app performs. Repeat them on both builds even
if the comparison didn't find a matching line.

**Skipping an RC?** Also [check the boundaries you cross](rc-upgrades.md#choose-checks-for-your-app).
Don't add up the findings. In the [cart count example](rc-upgrades.md#does-the-cart-count-change-after-you-reopen-it),
only RC.2 showed three beside two rows. RC.0, RC.1 and the earlier
preview all showed two.

### Can I trust the value in the form?

- **A computed field with a setter.** In an input bound two-way to a
  getter/setter pair with `@computed()`, try a setter that trims spaces.
  Paste `edited` with spaces on both sides in one edit. Check the saved
  value **and** a second display of the property. On all three RCs the
  edit saved but the display could stay stale. With
  `@computed({ flush: 'sync' })`, RC.0 worked but RC.1 and RC.2 could
  reject the write with AUR0221. On the candidate both forms called the
  setter once and showed `edited` in both places.
  Change a backing field too. A getter without a setter is still read-only.
- **Rows that change while an editor is closed.** With
  `<input if.bind="open" value.bind="orders[0].code">`, start with
  order A. Close the editor, put B at the front of the same array,
  reopen and remove B. On all three RCs the input could still say B
  while typing changed A. The earlier preview showed A in that sequence.
  Try your actual update order too. With another binding still observing
  the first item, reopening the editor inside a nested `batch` can
  still show B and edit A on the candidate. Check what the app submits.
- **A price set by a parent.** Suppose a base class declares `amount`
  as bindable and defaults `currency` to EUR. Only one subclass makes
  `currency` bindable. On the RCs, defining that subclass first could
  make its sibling accept `currency.bind` too. On the earlier preview
  the sibling displayed and submitted EUR even though its host element's
  `currency` was GBP. If both need the input, declare it on the common base.
- **A form hydrated from server HTML.** If your app hydrates precompiled
  templates, edit a nested field and the next field, one at a time.
  With `<section as-element="delivery-form">` followed by Billing, both
  inputs looked right on the RCs. Typing in Billing changed neither model.
  Typing in Delivery changed **both**. The candidate kept the edits
  separate. Check the other direction too: updating the billing model
  should change only the billing input.

### What did the browser send?

If a request interceptor replaces a request to refresh credentials,
check the retry limit. For a GET to `/orders/42`, we configured a
cloning interceptor followed by `rejectErrorResponses()` and
`withRetry({ maxRetries: 1 })`. In Chromium we set up a mock to
return 503 three times, then 204 to stop any further retries.

On the candidate only two requests went out. Both had the right address
and order header. The second failure rejected the operation. On the
earlier preview we saw **four** requests: a clone could reset the limit.
On all three RCs the retries went to a URL ending in `[object%20Object]`
without the order header. A success there made the original operation
look successful.

Check the method too. On the candidate a POST doesn't retry by default.
Before opting in, make sure the server can recognize a repeated order.
Without HTTP error rejection, the 503 itself resolved the GET in our test.

### Who receives the next callback?

Hide a portal inside `if` and `with`, switch from record A to B and
reopen it. Check `this` in a callback method. With an initially empty
`callback-context.two-way: receiver`, the RCs filled in A, and B's
callback still received A. On the candidate the field stayed empty and
the method ran on B. Omit the override to follow the current record,
or use `callback-context.bind: analyticsService` for a fixed owner.
Clearing an override to `null` or `undefined` now restores the current
context on the next callback.

### Can I get back to the same page?

[Check where the path starts](router-migration.md#comparing-with-the-20-preview).
Open the old address directly on the new build. Repairing a link can
fix the next click but leave the old bookmark pointing elsewhere.
If you retry a missed route, [check which page stays open](router-migration.md#did-the-retry-work)
after the retry succeeds.

## If you tried the earlier preview

If your app still runs `5ca34bb1f0`, keep `freeze-5ca34bb1f0` active
and compare with `candidate-5e3888dfe6`. Repeat the checks above. On
that earlier build even the default `@computed()` pair could reject a
write after observation. A portal **without** an override could keep A
as the receiver. Neither was the result on the published RCs.

Two other problems in that preview **didn't occur in the same tests on the RCs**:

- **Stopping at startup.** If an `au-started` listener calls `stop(true)`
  after asynchronous activation, await the stop itself. On the earlier
  preview startup completed but the first shutdown request was still
  pending and the host still had content. On the candidate the app
  detached, disposed and fired `au-stopped` once. No second stop needed.
- **Navigating during a redirect.** A cancellation listener that starts
  its own navigation could lose it to the redirect. Check
  [both promises, not just the final URL](router-migration.md#did-the-retry-work).

## Can I switch back?

With the candidate active, compare the **current** source with the exact
RC you intend to restore. For example, to return to RC.2, start a new
[CLI session](#compare-while-the-rc-is-still-installed) on the upgraded
files and ask for the rules in the other direction. In a workspace with
several apps, list the projects again and include the intended
`projectKey` in the request:

```jsonl
{"name":"aurelia_migration","arguments":{"workspaceRoot":"/work/store","compareTo":"2.0.0-rc.2","view":"rules"}}
```

For the router part of this comparison, use `area: "routing"` in the
rules view. The placement inventory doesn't run in reverse against a
published RC. Retry the original links and the ones people copied during
the upgrade on the restored app.

`installed` means the packages on disk now. It doesn't remember your
previous installation. Comparing the candidate with itself won't reconstruct
your earlier source either.

Stop the dev server. Keep repairs that work in both builds. Restore
your earlier manifest, lockfile and [project settings](project-configuration.md#sharing-a-configuration-and-rolling-back)
together. For a published RC, remove `frameworkProfile` or set it to
`"installed"`. Keep your exclusions and finding settings. Reinstall
(`npm ci` for an npm project with its lockfile).
Check the active profile and resolved packages again before restarting
the app. Try the same operation: one click should still queue **one**
label without opening the order.

In a real app, use a test queue. Reopen it and check which order got
the new job. Rolling back doesn't undo jobs already queued. Two identical
labels could mean one accidental duplicate or two deliberate requests.
Check the order history before retrying or removing either job.
