# Comparing an RC with the Aurelia 2.0 preview

A warehouse operator clicks **Print label** once. The order used to open
as well. After the upgrade it stays closed, just as intended. Why did
the printer get **two jobs**?

[Try the example](#one-click-two-listeners) · [Check your own app](#what-else-should-i-try) · [Switch back](#can-i-switch-back)

The **2.0 preview** in this guide is one unreleased build of Aurelia
at [`5ca34bb1f0`](https://github.com/aurelia/aurelia/commit/5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d).
Its identifier in settings and tool requests is `freeze-5ca34bb1f0`.
Its packages still say `2.0.0-rc.2`. Installing that version from npm
gives you the published RC.2, not this build.

Use a [source build of the language tools](development.md#build-from-source)
that offers this target. The published VS Code extension 0.6.0 and
MCP 0.4.0 can [compare published RCs](rc-upgrades.md) but don't know
this preview. Check the target list, not just the tool's version number.

## Compare while the RC is still installed

Keep the source, manifest, lockfile and project settings that produced
the result you're seeing. Record the operation and what you expect it to
do. In the example we want one label and no row click. The old behavior
isn't quite right either.

[Check which packages the app uses](framework-versions.md#which-version-is-the-app-using).
Leave **Installed packages** active. You don't need a second install or
an `aurelia.project.json` file to compare.

- **VS Code:** Open a file in the app, run **Aurelia: Review Framework
  Version** and choose **Compare with Aurelia 2.0 preview (5ca34bb1f0, unreleased)**.
- **MCP:** Ask `aurelia_framework` for the targets. In
  `aurelia_migration` use the same project and workspace, with
  `compareTo: "freeze-5ca34bb1f0"` and `view: "rules"`.
- **CLI:** From the language tools checkout, start a [source CLI](../packages/mcp/README.md#develop-from-source)
  session. Keep it open for the entire comparison:

```sh
node packages/mcp/out/query.js --jsonl
```

Send one line at a time, replacing `/work/store` with the absolute
workspace path. If the first response lists multiple projects, add the
intended `projectKey` to the second request.

```jsonl
{"name":"aurelia_map","arguments":{"workspaceRoot":"/work/store","view":"projects"}}
{"name":"aurelia_migration","arguments":{"workspaceRoot":"/work/store","compareTo":"freeze-5ca34bb1f0","view":"rules"}}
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

[Compare with the 2.0 preview](#compare-while-the-rc-is-still-installed).
Look for `event-modifier-fallback` at `click.trigger:left.stop.prevent`.
On these RCs that attribute is plain text to the template compiler.
The first listener queues one label and the click bubbles to the row.
On the preview the second attribute becomes a listener too. It stops
the click from reaching the row, but **both** listeners on the button
call `queueLabel()`.

Try these edits from the original, reloading before each click.
Each cell shows **labels queued / orders opened**.

| Button attributes | RC.0, RC.1 and RC.2 | 2.0 preview |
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

Repeat the comparison and click again. The third row is why agreement
between compilers isn't enough. You can reproduce the duplicate on an
RC without installing the preview.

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
label. The preview queued two. This time both compilers recognized
the binding. The **runtime** started matching `space` to the space
character in `event.key`. The key handler ran, then the browser activated
the button with a click. Pressing Enter still queued one.

If you're adding a shortcut just to make a native button work from
the keyboard, try the click listener alone. Also test focus order:
`keydown.trigger:tab+prevent` can now match Tab and prevent focus from
moving on.

## If you have the preview build

Work in a separate copy. Verify the [archive identities](../scripts/framework-freeze.json)
for the packages your app uses, including nested dependencies.
Check the lockfile and the files your build actually loads. With the
original button, a published RC.2 compiler alongside the preview runtime
still gave **1 / 1**. The opposite mix gave **2 / 0**.

The [package review](framework-versions.md#when-the-compiler-matches-more-than-one-release)
can match a selected JavaScript file to both RC.2 and the preview. The
production ESM entry for `aurelia` is identical in both. A file that
matches **only** the preview can instead report a conflict with its
advertised RC.2 version. These matches count distinct selected files,
not whole packages. Neither result selects the preview automatically.
Run your type checker too: identical JavaScript
entries can ship with [different TypeScript declarations](framework-versions.md#when-the-build-matches-but-typescript-disagrees).

Once you've verified the build, set these fields in the app's
[project file](project-configuration.md#framework-profile). Keep any
existing exclusions and findings. Use a private copy if others still
use tools that don't recognize the profile.

```json
{
  "version": 2,
  "frameworkProfile": "freeze-5ca34bb1f0"
}
```

Check the active profile. It changes analysis, not the app. Distinguish
differences **from published RC.2** from differences **from the preview**.
Putting back an RC.2 declaration file can reduce the first count while
introducing a difference from the preview. Inspect the package and file;
an empty list doesn't verify an installation.

## What else should I try?

- **Rows that change while an editor is closed.** With
  `<input if.bind="open" value.bind="orders[0].code">`, start with
  order A. Close the editor, put B at the front of the same array,
  reopen and remove B. On all three RCs the input could still say B
  while typing changed A. The preview showed A in that sequence. Try
  your actual update order too. With another binding still observing
  the first item, reopening the editor inside a nested `batch` can
  still show B and edit A on the preview. Check what the app submits.
- **A price set by a parent.** Suppose a base class declares `amount`
  as bindable and defaults `currency` to EUR. Only one subclass makes
  `currency` bindable. On the RCs, defining that subclass first could
  make its sibling accept `currency.bind` too. On the preview the sibling
  displayed and submitted EUR even though its host element's `currency`
  was GBP. If both need the input, declare it on the common base.
- **Saved links.** [Check where the path starts](router-migration.md#comparing-with-the-20-preview).
  Open the old address directly on the new build. Repairing a link can
  fix the next click but leave the old bookmark pointing elsewhere.
- **Skipping an RC?** Also [check the boundaries you cross](rc-upgrades.md#choose-checks-for-your-app).
  Don't add up the findings. In the [cart count example](rc-upgrades.md#does-the-cart-count-change-after-you-reopen-it),
  only RC.2 showed three beside two rows. RC.0, RC.1 and the preview
  all showed two.

## Can I switch back?

With the preview active, compare the **current** source with the exact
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
previous installation. Comparing the preview with itself won't reconstruct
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
