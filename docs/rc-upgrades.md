# Upgrading between Aurelia 2 release candidates

Sam buys a gift for Jo. Someone corrects the recipient to Chris.
The shipping screen should say **Ship to Chris** and record **one
correction**. If you only check the name, RC.0 looks fine. If you only
check the counter, RC.2 looks fine.

Here’s the same app, with matching Aurelia packages at each release:

| Installed | Before the correction | After the correction |
| --- | --- | --- |
| RC.0 | Ship to Jo · 0 | Ship to Chris · **0** |
| RC.1 | Ship to Jo · 0 | Ship to Chris · 1 |
| RC.2 | **Ship to Sam** · 0 | **Ship to Sam** · 1 |

[Run this example](#run-the-shipping-screen) or [choose checks for your app](#choose-checks-for-your-app).

## Which change are you making?

The [framework review](framework-versions.md#compare-before-you-upgrade)
compares the same code under two sets of rules. Use the exact target
(`2.0.0-rc.0`, `2.0.0-rc.1` or `2.0.0-rc.2`). It doesn't install or run
the target. The following table describes what happens in the **unmodified
shipping screen**, not every app or every finding the tools can report.

| From ↓ / to → | RC.0 | RC.1 | RC.2 |
| --- | --- | --- | --- |
| **RC.0** | Same label and missed correction | Counter starts working | Counter starts working, label switches to buyer |
| **RC.1** | Counter stops working | Both still work | Label switches to buyer |
| **RC.2** | Label switches to recipient, counter stops working | Label switches to recipient | Same wrong label |

A comparison with the installed version is a useful control. It won't tell
you whether you started with a bug. For a direct RC.0 → RC.2 upgrade,
compare those two versions first. If you also try RC.1, keep the same
source for the comparison. Once you make a repair, compare the edited
source again rather than adding up two earlier reports.

## Run the shipping screen

Use an empty folder called `store` outside other workspaces. This
example uses Node.js 24 and npm. Start with RC.0:

```sh
npm init -y
npm install --save-exact aurelia@2.0.0-rc.0
npm install --save-dev --save-exact typescript@5.9.3 vite@7.3.8
```

Save these three files side by side. You don't need a starter, a router
or an `aurelia.project.json`.

**`index.html`**

```html
<!doctype html>
<gift-order></gift-order>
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

**`main.ts`** — keep the backslashes before the two dollar signs.
Aurelia should evaluate the expressions, not the JavaScript string.

```ts
import { Aurelia, CustomElement, IObservation, resolve } from 'aurelia';

export class GiftOrder {
  recipientName = 'Sam';
  gift = { recipientName: 'Jo' };
  corrections = 0;
  observation = resolve(IObservation);
  subscription?: ReturnType<IObservation['watch']>;

  binding() {
    this.subscription = this.observation.watch(
      this.gift,
      gift => gift.recipientName,
      () => { this.corrections++; },
      { immediate: false }
    );
  }

  correct() {
    this.gift.recipientName = 'Chris';
  }

  unbinding() {
    this.subscription?.stop();
  }
}

const Order = CustomElement.define({
  name: 'gift-order',
  template: `
    <let recipient_name.bind="gift.recipientName"></let>
    <p>Ship to \${recipientName}</p>
    <p>Corrections: \${corrections}</p>
    <button click.trigger="correct()">Correct to Chris</button>
  `
}, GiftOrder);

Aurelia.app(Order).start();
```

Run `npx tsc`, then `npx vite --port 41733`. Open the address Vite prints
and click **Correct to Chris** once. Check both lines against the first
table. Reload to reset the order.

### What can the tools tell you before you install RC.2?

In VS Code, open the folder, select `main.ts` and
[compare with RC.2](framework-versions.md#in-vs-code).
Or [install Aurelia MCP 0.4.0](../packages/mcp/README.md#install-the-published-release)
in the folder and run its CLI in a second terminal:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js migration --compareTo 2.0.0-rc.2 --area templates
```

Find `let-underscores` at `recipient_name`. The current template
compiler creates a local called `recipientName`. The target compiler
creates `recipient_name`, so the heading falls through to the buyer’s
`recipientName`. Both names exist. A missing-property check won't
settle who gets the gift.

While still on RC.0, change just the comparison target to `2.0.0-rc.1`.
The name is **unchanged**. Run the app on RC.1, though, and the counter behaves
differently. The template comparison didn't check the subscription.
Neither the 0.6.0 extension nor MCP 0.4.0 reports that watch change.

To reproduce the first table on another release, stop Vite and run
`npm install --save-exact aurelia@2.0.0-rc.1` or
`npm install --save-exact aurelia@2.0.0-rc.2` in this sample. Restart
Vite and repeat the same click. Keep an unmodified RC.0 copy for the
next step. In an app with more Aurelia dependencies,
[check the full installation](framework-versions.md#which-version-is-the-app-using)
rather than changing only the umbrella package.

## Make the order safe to move in either direction

**Fix the label before changing packages.** In the `<let>` declaration,
change `recipient_name.bind` to `recipient-name.bind`. Leave the
interpolation alone. All three compilers now give the local the name
`recipientName`. Check the comparison again: look for an **unchanged**
row, not just the disappearance of a changed one.

**Decide whether you still need RC.0.** From RC.1,
`IObservation.watch` with `immediate: false` subscribes now but skips
the initial callback. On RC.0 this example doesn't subscribe. Calling
`run()` to start it also invokes the callback, counting a correction
before anyone makes one.

If RC.0 is a possible rollback, replace `binding()` with this version.
Let the watch start normally and ignore the synchronous initial callback:

```ts
binding() {
  let ready = false;
  this.subscription = this.observation.watch(
    this.gift,
    gift => gift.recipientName,
    () => { if (ready) this.corrections++; }
  );
  ready = true;
}
```

Test the two edits separately. With just the hyphen, RC.0 still misses
the correction. With just the watch change, RC.2 still says Sam.
With both, every release should go from **Jo · 0** to **Chris · 1**.
If you only support RC.1 and RC.2, keep the simpler `immediate: false`.

### Why did both findings disappear?

With the [source build of the CLI](../packages/mcp/README.md#develop-from-source),
you can compare both changes together. This part isn't in the published
0.4.0 CLI. From the tools checkout, point at the original RC.0 sample:

```sh
node packages/mcp/out/query.js migration --workspaceRoot "/work/store" --compareTo 2.0.0-rc.2 --status changed
```

Look for `let-underscores` in the template and
`observation-watch-immediate` in `binding()`. Save both repairs and
repeat the command. Neither finding appears. Now remove `--status changed`
and check the [whole result](framework-versions.md#what-the-counts-mean),
including further pages:

- The local is **unchanged**. The comparison still covers the declaration
  and both compilers agree.
- The watch rule is a **gap**. The releases still differ, but the code
  no longer asks for `immediate: false`. There’s no such call to compare.

If you saw just the gap on an order screen that *still* used the option,
you'd want to find out why the tool missed it. Changing the recipient
in the running app checks the behavior either way.

## Choose checks for your app

Before updating, record the packages your app actually loads and keep
the working manifest, lockfile and project settings. Pick a workflow you
can repeat on the current and target releases. For a downgrade, read
these checks in reverse: which behavior will your app lose?

### Crossing RC.0 ↔ RC.1

- **Watches.** Check the first edit and teardown. From RC.1, stopping
  the same `IObservation.watch` handle twice throws `AUR0225`, and
  `run()` won't restart a stopped watch. Create a new watch when you
  need to resume. This is the manual API, not the `@watch` decorator.
- **Computed values.** [Check method decorators](#can-i-put-computed-on-a-method).
  For a getter, an explicit `{ deps: [] }` stopped tracking reads in RC.1.
  To track reads automatically, omit the empty dependency list. Test a
  change to a value read only inside the getter.
- **Dynamic composition.** If the component inside `<au-compose>` has a
  `flushMode` input, check where `flush-mode="async"` goes. On RC.0
  it can reach the child. From RC.1, `au-compose` consumes it to batch
  composition updates. Give a child setting a different name. Check
  which models reach `activate` when you set two values in one turn.
- **Validation.** A typed `.ensure('name').satisfies(...)` can now catch
  an invalid call on a string. But in the [whole-object example](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.1/docs/user-docs/aurelia-packages/validation/defining-rules.md#L719-L727),
  the callback value becomes `unknown`. Narrow it before reading fields.
  This is a reason to check the app against the new declarations:
  the production ESM entry for `@aurelia/validation` is identical
  across these releases even though the types changed.
- **Routing.** A call that changes only the query can start replacing
  the component. Check [what happens to an unsaved draft](router-migration.md#can-a-q3-note-turn-into-a-q4-note).

### Crossing RC.1 ↔ RC.2

- **Editable rows.** With `repeat.for="{ name: label } of rows"`,
  an input bound to `label` can write to an outer property on older
  releases. RC.2 gives each row a local. Updating the local doesn't update
  the item. If the edit should persist, bind to `row.name` in
  `repeat.for="row of rows"` and check what you save.
- **Keyboard shortcuts.** RC.2 adds Z to the default key map. If your
  app supplies its own mappings, try the actual shortcut, including
  the modifiers, on both versions.
- **Virtual lists.** [Check the initial rows before dispatch](#check-the-first-render-of-a-virtual-list).
  Also try pushing onto an array passed through a converter that returns
  a fresh copy each time. In that case RC.2 can show the new row where
  earlier versions missed it. Replacing the array isn't the same test.
- **Dependency injection.** If a subclass declares different dependencies
  from its base, try requesting the base first, then reverse the order in
  a fresh run. Before RC.2 the subclass could pick up the base's cached
  dependencies. If you match errors by code, a missing interface without
  a default can now report `AUR0012` instead of `AUR0009`.
- **Components.** If your types refer to `ICustomElementViewModel['define']`,
  that declaration disappeared in RC.2. The instance hook didn't run on
  RC.0 or RC.1 either, despite the [older lifecycle guide](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.1/docs/user-docs/components/component-lifecycles.md#L54).
  The `CustomElement.define(...)` used above is a different API.
- **Public types.** Typecheck callers of `dialogService.open(...).whenClosed()`.
  The result now has a typed status. That doesn't type the value a dialog
  returns or make opening the dialog equivalent to confirming it.
  In validation rules, `.email()` is deprecated, not removed.
- **Routing.** Check [rooted links](router-migration.md#which-page-did-the-slash-select),
  [bookmarks with encoded parameters](router-migration.md#keep-a-bookmark-from-the-old-build)
  and [code that reads route IDs](router-migration.md#check-readers-of-route-ids-not-just-links).
  Test under the base path you deploy.

### Can I put `@computed` on a method?

The [reactivity guide](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.1/docs/user-docs/essentials/reactivity.md#L169-L223)
shows how. The [AUR0228 page](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.1/docs/user-docs/developer-guides/error-messages/0203-to-0227/aur0228.md)
on the same release says only getters are allowed. You can also find
both answers in MCP 0.4.0's bundled docs, even from an RC.0 project.
The docs revision isn't your installed version.

On RC.0, don't decorate a method with `@computed`. RC.1 and RC.2
support it experimentally for calls in an observation context, such as a
template binding. To check a method that reads `this.filter`, change
only the filter, not an argument to the method. If you listed explicit
dependencies, did you include `filter`? A normal call from JavaScript
won't show whether the template will update.

### If you use the Aurelia Vite plugin

Try the commands you actually deploy, especially a production build
with a custom mode. With an explicit default import such as
`import template from './panel.html'` and the official plugin, a
Vite 7.3.8 library build gave three different results:

| Matching plugin and conventions | Build with `--mode production` | Build with `--mode staging` |
| --- | --- | --- |
| RC.0 | Missing default export | Missing default export |
| RC.1 | Built | Missing default export |
| RC.2 | Built | Built |

RC.1 added handling for this import. RC.2 distinguishes **build** from
**serve** by command, not by mode. Don't infer the same result for a
namespace import or for a different HTML plugin. If a dependency has
separate development and browser exports, check which file made it into
the bundle. Before RC.2 the plugin could select development code even
outside Aurelia.

Using Vite 8? The RC.2 plugin can also transform standard decorators.
Check the [decorator settings](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.2/packages-tooling/vite-plugin/README.md)
before copying a legacy `experimentalDecorators` configuration. A review
of your Vite settings doesn't substitute for running the build.

### Check the first render of a virtual list

The component has `items = ['draft']`. The store starts with
`{ items: ['saved'] }`. Publishing replaces the store's list with
`['published']`. Which row appears before anyone clicks Publish?

| Binding | RC.0 and RC.1 | RC.2 | After Publish, all three |
| --- | --- | --- | --- |
| `repeat.for="item of items & state"` | saved | saved | published |
| `virtual-repeat.for="item of items & state"` | saved | **draft** | published |

This example combines [state binding](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.2/docs/user-docs/aurelia-packages/state.md#L168-L178)
with [virtual repeat](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.2/docs/user-docs/developer-guides/ui-virtualization.md#L43).
It uses `StateDefaultConfiguration` and `DefaultVirtualizationConfiguration`
with matching packages. Checking only after dispatch misses the difference.

For these rows, expose the store list under its own name with
`fromState` from `@aurelia/state`:

```ts
@fromState((s: { items: string[] }) => s.items)
savedItems!: string[];
```

Use `virtual-repeat.for="item of savedItems"` without `& state`.
The first row should be **saved** and change to **published** on all
three releases.

RC.2 also uses a static `gap` in its scroll calculations. That option
doesn't add CSS. If the measured height already includes a bottom margin,
adding the same gap can count it twice. Check the last rows as well as
the first ones.

## Before switching back

A reverse comparison still reads today's source. It doesn't undo edits,
restore data or test old bookmarks. Keep the edits that work on both
versions. Stop the dev server. Restore the earlier dependency set and
its lockfile together, reinstall and try the same inputs again. In an npm
project with a matching lockfile, use `npm ci`. Verify the resolved
packages after reinstalling, including any nested copies.
