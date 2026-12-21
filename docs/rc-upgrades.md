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

Comparing with the **unreleased** [Aurelia 2.0 candidate](freeze-upgrades.md)?
Its packages also say RC.2. Choose `candidate-5e3888dfe6` in a source
build of the tools, not the earlier preview or published RC.2.

## Which change are you making?

For a direct RC.0 → RC.2 upgrade, [compare those releases](framework-versions.md#compare-before-you-upgrade).
You don't have to install RC.1 on the way. Read the RC.0 and RC.2 rows
above: the counter starts working, but the label switches to the buyer.
Going back fixes the label and loses the correction again.

A comparison applies both sets of rules to the same source. Comparing
RC.2 with itself won't flag the wrong name. Once you've made a repair,
compare the edited source again.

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
  readonly observation = resolve(IObservation);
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
The name is **unchanged**. Run the app on RC.1, though, and the counter
behaves differently. The command checks only templates. Even without that
filter, neither the 0.6.0 extension nor MCP 0.4.0 reports the watch change.

To see the whole comparison, [read every page in one CLI session](../packages/mcp/docs/task-comparison.md#read-every-page-of-a-cli-comparison).
Routing gaps in this sample aren't failed order checks. There's no
router here. A [source build](#why-did-both-findings-disappear) can
show both changes in the order itself.

**Before switching releases**, stop Vite. Save the original RC.0 files,
including `package.json` and the matching `package-lock.json`. If you
want the CLI when you switch back, save that pair **after** installing
it. Keep the RC.0 app for the repairs below.

To reproduce the first table on another release, run
`npm install --save-exact aurelia@2.0.0-rc.1` or
`npm install --save-exact aurelia@2.0.0-rc.2` in a separate copy of the
sample. Restart Vite and repeat the same click. In an app with more
Aurelia dependencies,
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
`observation-watch-immediate` in `binding()`.

**What if the service can change?** Remove just `readonly` from
`observation`, save `main.ts` and repeat the command. Only the name
change appears. Replace `--status changed` with
`--area bindings --status unknown`. The review found the watch, but
the field could have been reassigned before `binding()` ran.

On RC.0 the first correction still leaves the counter at **0**.
Restore `readonly`: it tells TypeScript this component keeps the same
service. It doesn't start the watch. If your app chooses a service at
runtime, check which one receives the call and test the first edit.

Now save both repairs and repeat the original command. Neither finding
appears. Replace `--status changed` with `--area templates`, then with
`--area bindings --pageSize 20`.
The two findings disappeared for different reasons:

- The local is **unchanged**. The comparison still covers the declaration
  and both compilers agree.
- The watch rule is a **gap**. The releases still differ, but the code
  no longer asks for `immediate: false`. There’s no such call to compare.

`--pageSize 20` sets a maximum. To [read every page](../packages/mcp/docs/task-comparison.md#read-every-page-of-a-cli-comparison)
with this build, run `node packages/mcp/out/query.js --jsonl` from
the checkout. Include the app’s `workspaceRoot` in the first request.

If the order screen *still* uses the option and all you see is a gap,
check whether the review covered that call. Try the first correction in
the running app either way.

### What if the recipient is editable?

The button changes the order and the label follows. Try the other
direction. After both repairs, add these lines below `<let>` in
`main.ts`. Keep the backslash in the template string. Reload the page.

```html
<input value.two-way="recipientName">
<p>On the order: \${gift.recipientName}</p>
```

Replace Jo with Chris. The label says **Ship to Chris**, but
`gift.recipientName` is still Jo and the counter is zero on all three
releases. You edited the local. The **unchanged** result for its name
was correct.

If edits should go straight to the order, bind the input to
`gift.recipientName` instead. Reload, replace Jo with Chris and check the
new line. It should now read **On the order: Chris**. In a real form,
check what gets submitted after combining your edits.
[Two fixes can cancel each other out](framework-versions.md#can-two-fixes-cancel-each-other-out).

## Choose checks for your app

1. [Check which packages your app uses](framework-versions.md#which-version-is-the-app-using).
   Keep the current source, manifest, lockfile and project settings.
   In a separate copy, reinstall the current versions and repeat the
   operation you care about. Record what it did and what it should do.
   They may already differ.
2. [Compare with your target](framework-versions.md#compare-before-you-upgrade).
   Start with the whole project. Pick checks below for both release
   boundaries if you're skipping RC.1. For a downgrade, ask which
   behavior you'd lose.
3. Try edits that work on both versions first. Repeat the comparison.
   Install the target in your copy and inspect the packages again. Run
   your type checker and deployment build. Replay the same actions
   with the same inputs and check what the app saved.

[RC.0 ↔ RC.1](#between-rc0-and-rc1) · [RC.1 ↔ RC.2](#between-rc1-and-rc2) · [Vite builds](#if-you-use-the-aurelia-vite-plugin) · [Rollback](#before-switching-back)

### Between RC.0 and RC.1

- **Watches.** With `immediate: false`, `IObservation.watch` starts
  listening on RC.1 but not RC.0. [Test the first edit on both versions](#make-the-order-safe-to-move-in-either-direction).
  From RC.1, stopping the same handle twice throws `AUR0225`, and
  `run()` won't restart a stopped watch. Create a new watch when you
  need to resume. This is the manual API, not the `@watch` decorator.
- **Computed values.** [Check method decorators](#can-i-put-computed-on-a-method).
  For a getter, an explicit `{ deps: [] }` stopped tracking reads in RC.1.
  To track reads automatically, omit the empty dependency list. Test a
  change to a value read only inside the getter.
- **Vite.** If you import an HTML file directly, [build with the mode you deploy](#if-you-use-the-aurelia-vite-plugin).
  For Vite or webpack hot reload, [try a second edit](#does-hot-reload-still-work-the-second-time).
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
  Before enabling eager loading, try a [child that could match a parameter](router-migration.md#is-this-a-child-route-or-a-parameter).

### Between RC.1 and RC.2

- **Template locals.** Check [`<let>` names containing an underscore](framework-versions.md#compare-before-you-upgrade).
  Try different values for the local and the view-model property.
  If an input edits one of them, [check where the edit goes](#what-if-the-recipient-is-editable).
- **Editable rows.** With `repeat.for="{ name: label } of rows"`,
  an input bound to `label` can write to an outer property on older
  releases. RC.2 gives each row a local. Updating the local doesn't update
  the item. If the edit should persist, bind to `row.name` in
  `repeat.for="row of rows"` and check what you save.
- **Vite.** If the build command sets `--mode`, [try that exact command](#if-you-use-the-aurelia-vite-plugin).
  Check the plugin version separately from `aurelia`. With Vite 8,
  [open a page that uses conventions](#why-is-there-a-decorator-in-my-javascript).
- **Keyboard shortcuts.** RC.2 adds Z to the default key map. If your
  app supplies its own mappings, try the actual shortcut, including
  the modifiers, on both versions.
- **Collection counts.** If the only count is inside an `if.bind`,
  [try removing an item after reopening the view](#does-the-cart-count-change-after-you-reopen-it).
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
  The sample’s `CustomElement.define(...)` is a different API.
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

In the [mixed installation](framework-versions.md#which-version-is-the-app-using),
updating only `aurelia` to RC.2 left the plugin and its conventions at RC.1.
The staging build still failed. Updating the plugin to RC.2 brought in the
RC.2 conventions and both builds passed.

RC.1 added handling for this import. RC.2 distinguishes **build** from
**serve** by command, not by mode. Don't infer the same result for a
namespace import or for a different HTML plugin. If a dependency has
separate development and browser exports, check which file made it into
the bundle. Before RC.2 the plugin could select development code even
outside Aurelia.

On Windows, if a file unexpectedly gets transformed or skipped, check
the drive letter in the module ID. Before RC.2, a difference in case
could prevent either an include or an exclude pattern from matching.

### Why is there a decorator in my JavaScript?

Pair an undecorated `App` class in `app.ts` with `app.html`. Aurelia
conventions can add `@customElement`. If the browser stops there with a
syntax error, inspect the **served module**, not just the class you wrote.

We installed Vite 8.2.2 with each RC. On RC.0 and RC.1 the plugin got
its own copy of Vite 7. Both installs succeeded, but Chromium couldn't
parse the generated decorator. With the RC.2 plugin the same page
rendered. Turning off `transformStandardDecorators` without another
transform brought the error back.

With Vite 7.3.8, setting `esbuild.target` to `'es2022'` in the Vite
config worked on all three releases. A TypeScript target of `ES2022`
alone didn't. These tests use [standard decorators](https://github.com/aurelia/aurelia/blob/v2.0.0-rc.2/packages-tooling/vite-plugin/README.md),
not TypeScript's legacy `experimentalDecorators`.

### Does hot reload still work the second time?

Type a draft into a bound input. Change a visible field in the component
class, such as a heading, and save. Now change the draft, edit the heading
again and save again. Do you see **both** the latest draft and the second
heading?

We tried this on RC.0 with Vite 7.3.8 and the ES2022 setting above.
The second save reloaded the page and lost the draft. With webpack
5.109.2 and no fallback reload, the draft survived but the update
aborted: the heading was stale. Both tests passed on RC.1 and RC.2.
Updating the runtime to RC.2 but keeping `@aurelia/webpack-loader`
on RC.0 still left us with the old heading.

### Does the cart count change after you reopen it?

Start with two items. Keep the list visible, but show the count only
when the cart is open:

```html
<output if.bind="open">${items.length}</output>
<ul><li repeat.for="item of items">${item}</li></ul>
```

Close the cart, push a third item onto the same array, then reopen it.
All three releases show **3**. Now remove that item. You see two rows.
RC.0 and RC.1 show **2**. RC.2 still shows **3**. Remove another and
all three show **1**.

On the [earlier 2.0 preview](freeze-upgrades.md#what-else-should-i-try)
at `5ca34bb1f0`, the count went back to **2** on the first removal.
A direct RC.0 → preview comparison would miss the RC.2 regression.

The missed update takes the count back to its value before the cart
closed. You can also see it with `Map.size` and `Set.size`. A header
badge that stays bound to the same count can hide the problem. If the
cart can stay mounted, try `show.bind` instead of `if.bind` and repeat
the test.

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
versions. Stop the dev server. In the sample, restore the saved RC.0
`package.json` and `package-lock.json`, **not** the original `main.ts`.
Run `npm ci` and `npx tsc`. Check the resolved packages, including any
nested copies. Restart Vite and click **Correct to Chris** once.
You should still see **Ship to Chris** and **Corrections: 1**.
