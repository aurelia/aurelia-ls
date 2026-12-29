# Aurelia 2 for VS Code

Open your app folder and choose a template in Explorer. Put the cursor
on a binding or a link and press **F1** for the Command Palette.

- **Aurelia: Inspect Binding** shows [what a form control writes](#what-changes-when-i-check-the-box).
  A checkbox can change the selected items without calling your setter.
- **Aurelia: Inspect Routing Context** shows [where the router looks](#review-a-router-link)
  and which route supplies a parameter.
- **Aurelia: Check Active File** shows whether the editor checked this
  template, even when **Problems** is empty.
- **Aurelia: Preview Rename** lets you review edits across scripts and
  templates before applying them.

[Rename](#rename) · [Diagnostics](#diagnostics) · [Aurelia Resources](#resource-discovery) · [Upgrades](#review-the-framework-version) · [Project file](#sharing-project-settings) · [Settings](#settings) · [Troubleshooting](#troubleshooting)

## Getting started

Hover over a custom element in an HTML template. In **0.8.0**, you
may see **Name match:** in the status bar first. Leave the pointer in
place. The hover card can name a [different component](#hover).

In a binding like `value.bind="station"`, press **F12** on `station` to
go to its declaration. Use **Shift+F12** to find references or **F2**
to rename it directly.

Press **Alt+R** to switch between a component's class and its separate
HTML template. If several files match, pick one.

**Missing a command?** Press **F1** in a template or script, not in
`package.json`. **Preview Rename** needs an editable file in an
[active Aurelia project](#workspace-activation).

Check your version under **Extensions → Aurelia 2** (`AureliaEffect.aurelia-2`).
Inspect Binding and Inspect Routing Context need **0.7.0** or later.
Version **0.7.3** adds [rename checks for shared code](#when-a-rename-stops).
If you also use [Aurelia MCP](https://github.com/aurelia/aurelia-ls/blob/main/packages/mcp/README.md),
your agent needs **0.5.1** or later for those checks. Updating the
extension doesn't change the edits an older server can propose.

## Rename

Which occurrences of `station` should change if you rename the property to
`locationName`?

```html
<select id="station" value.bind="station">
  <option>West</option>
  <option>North</option>
</select>
<p>Route to: ${dropPoint}</p>
```

```ts
import { watch } from 'aurelia';

export class TicketQueue {
  station = 'West';
  dropPoint = 'West desk';

  @watch('station')
  assignDesk(label: string) {
    this.dropPoint = label + ' desk';
  }
}
```

Put the cursor on the **second** `station` in the opening tag, run
**Aurelia: Preview Rename** and enter `locationName`. If you're reviewing
someone else's patch, start with the code **before** their change.
Open the file in your working tree, not the read-only diff.

Look for three edits: the binding, the property declaration and
`@watch('locationName')`. Without that third edit, you could select
North and still see “Route to: West desk”. The HTML `id` should stay
`station`.

Select a replacement to see the whole file in a read-only diff.
Close the diff to return, then choose
**Continue to Confirmation** → **Apply Rename**, or press Escape to cancel.
Aurelia checks the plan again and sends the edits to VS Code together.

That last check can matter even if neither file changed. For example, if
`watch` comes through a JavaScript module and you change what the module
exports, the string may no longer be an Aurelia property name. Start a fresh
preview if the old one stops applying.

VS Code's **Refactor Preview** works differently. Once the extension hands
the edits to VS Code, it can't check them again when you click Apply or
prevent you from deselecting individual edits. If you expect to leave a
preview open while you work, use the Aurelia command.

### Why is the new name still on disk after Undo?

Say you renamed `title.bind` to `card-title.bind`. The caller, the card's
class and its template all changed. You pressed **Undo** in the caller and
immediately chose **Save All**. The caller says `title.bind` again, but
your build still sees `cardTitle` in the class.

Check the card's tabs **before pressing Undo again**. VS Code can restore
the text before it opens the other files. An early **Save All** can miss
them. If the class and template already say `title`, review the unsaved
changes and save those files. Another Undo could remove an earlier edit.

If you're working on a draft, there's a difference between the two commands:

- **F2** can save a multi-file rename along with earlier edits in the
  affected files, even with **Auto Save** off. VS Code controls this
  separately with `files.refactoring.autoSave`. Undoing the rename won't
  take those earlier edits off disk.
- **Aurelia: Preview Rename** doesn't request a save. With **Auto Save**
  off, you can review the result before saving.

### When the template only shows the total

A quote displays `${total}`. There's no `${price}` in the template,
but renaming `price` can still break the display:

```ts
import { computed } from '@aurelia/runtime';

export class Quote {
  qty = 2;
  price = 7;

  @computed('price')
  get total() { return this.price * this.qty; }

  increase() { this.price++; }
}
```

Preview `price` → `fare` from the declaration. Look for **four** replacements:
the declaration, both uses of `this.price` and the key in `@computed('fare')`.
If the key still says `price`, the total can stay at 14 while the price rises.
After saving, increase the price twice. The total should move to 16, then 18.

### Renaming a public binding

With `@bindable({ attribute: 'display-label' }) labelText`, the component
has two names for one property. Choose the name your change is about:

- Rename `labelText` in the class to change the property and its uses inside
  the component. Callers still write `display-label.bind`.
- Start on `display-label` in a caller's template or on the literal in the
  decorator to change what callers write. The property is still `labelText`.

You can also rename custom elements, attributes, template controllers,
converters and binding behaviors when the extension can find their declarations
and check their uses.

### When a rename stops

An F2 name box can still appear after Aurelia has refused the edit.
Press Escape to close it. If you already submitted a name, VS Code can
announce both “Successfully renamed” and “Made no edits”. Look for **No edits**
and the name you submitted in Aurelia's warning. If it refused that
attempt, there's nothing to undo.

Choose **Show Location** when the warning offers it. It selects the use
that stopped the rename, which may be in another file. **Details**
explains why. If the file has changed, start a fresh preview
rather than following an old warning.

For example, `@computed('pr\x69ce')` in the quote still observes `price`.
Replace just the text between the quotes with `price`, then preview the
rename again. If you can't verify which property a key names, leave the
name alone.

In `<button disabled.bind>Approve</button>`, `disabled` names both the
button property and the value on your view model. Renaming them together
could leave the button enabled. Aurelia stops that rename even if you
start in the script. Write `disabled.bind="disabled"` first,
then press **F2** on `disabled` **inside the quotes**. If you choose
`isDisabled`, the result should be `disabled.bind="isDisabled"`.

The same distinction matters in a listener. If `book({ ticket })` sends
an object to a handler that reads `input.ticket`, spell out
`book({ ticket: ticket })` before renaming the value. The handler still
expects the key on the left.

Suppose you rename a boolean from `busy` to `loading`. Fine for a progress
indicator, but what if the component is also a page? The router can try to
call `loading` when you enter it. Try `isLoading` instead. If you want to
move work out of an existing lifecycle method, keep the method and call
your new helper from it.

A shared template can use one name for different declarations. Choose
**Go to Definition** to see which components supply it. If the uses disagree,
a name would hide another binding, or a reference can't be resolved safely,
Aurelia can refuse the entire edit.

For example, a list shows either outgoing or reviewed shipments. Only
reviewed shipments have a `tracking` field. If a rename changes
`tracking` to `trackKey` in TypeScript but leaves `${item.tracking}`
in the template, TypeScript can pass while the tracking number
disappears from the list. Aurelia can stop that edit even when
**F12** can't identify a single declaration for the template expression.

Check which callers supply the items. If two apps import the same
component, check both, even if the file lives inside just one app.
Aurelia can refuse a partial rename without having a replacement
that works in both apps.

If the proposed component name already appears in the app, check those
tags too. Registering a component under that name can change what an
untouched tag renders. Pick a free name in the affected scope.

If **Find All References** still shows a use, that doesn't mean it's safe
to change it. For an uncertain listener or `<let>` binding, run
[**Aurelia: Review Framework Version**](#review-the-framework-version) →
**Inspect packages by importer**. Check which compiler the app actually
loads. For a rejected [project setting](#sharing-project-settings), check
the owning app's `aurelia.project.json` and its effective exclusions.

When Aurelia refuses F2, it won't offer just the HTML or script half of the
rename. Ordinary script symbols still go to the TypeScript provider. If you
changed [activation](#workspace-activation) or the language server restarted
while the name box was open, wait for the project to reopen and start again.

**Using the native TypeScript 7 extension?** It may get the first request
from a script. Aurelia asks it to hand over cross-file renames when it exposes
that integration. This doesn't change the TypeScript checker Aurelia uses for
templates. If another provider handles F2 or Aurelia isn't running, a
script-only edit tells you little about template uses. Check the preview
from the template before proceeding.

## Diagnostics

Aurelia reports unknown elements and attributes, expression errors and
incompatible bindings in **Problems**. Errors can include invalid project
configuration. Warnings cover likely mistakes the runtime may tolerate.
Information can point to a particular line the analyzer couldn't follow.

### Did I fix it?

Suppose a binding names a property that doesn't exist. Adding the property
can clear the squiggle. So can removing the only import of the template.

With the file active, run **Aurelia: Check Active File**. Read the title before
the count. If two apps both have a `src/views/quote.html`, check the folder
on the **Recheck** row. Even the project names can be identical.

| What you see | What to check |
| --- | --- |
| **Included in app template analysis** | The template participated in this check. Select a finding to jump to it. |
| **Authoring only** | The editor can still flag missing properties here. Check where the app registers the component. |
| **No template matched this file** | Check how the class imports the template, or check the filenames if you rely on conventions. |
| **No Aurelia project owns this file** | The file wasn't checked. Look for an exclusion or a missing workspace folder. |
| **Multiple projects own this file** | Use **Show owning projects** to compare paths and file roles. The check didn't pick a winner. |
| **Limited** or **Template analysis not established** | Read the reason in the picker before interpreting an empty result. |
| **Inputs changed** or **Check unavailable** | Recheck after the edit, or look in [Output](#troubleshooting) if the server is unavailable. |

An exclusion can explain why a finding **reappeared**. For example, changing
`"src/views"` to `"src/views/"` makes that exclusion invalid. If you see
**Check settings** or **Config rejected**, open the indicated
`aurelia.project.json` and check its own entries in **Problems**. Correct
the path if you meant to exclude those views. Recheck the template: it
should now say it wasn't checked, not that the binding was fixed.

The command checks this file now. It doesn't explain how an earlier entry
got into Problems. It shows up to eight locations and checks a location
again before taking you there. For a script, the title also tells you
whether the check found an inline template.

A saved template can have an unsaved neighbor. If you added the property
in the component tab, the editor can see it before a tool reading the files
on disk can. The picker counts other unsaved files in the workspace, not
just the ones that affect this binding. Save the relevant changes before
comparing with a check on disk.

The Problems panel updates as edits settle. A previous underline can linger briefly.
VS Code also groups findings and runs its own validators, so the counts
needn't agree. If a problem stays on text you replaced, [capture a support
report](#troubleshooting) before reloading.

### Five orders per page, eight on page two

If the warning is under `pageSize`, check what the option sends back.

```html
<select value.bind="pageSize">
  <option repeat.for="size of [5, 10, 20]" value.bind="size">${size}</option>
</select>
```

Suppose `pageSize` starts as the number `5`. Choose 10, then 5. The
option's `value` is text, so the component can receive the string `"5"`.
The difference is easy to miss until the next page:

```ts
const start = (this.page - 1) * this.pageSize;
return this.orders.slice(start, start + this.pageSize);
```

On page two, multiplication gives you the number `5`. Addition gives you
`"55"`. With ten orders you still get five. With thirteen, you get all
eight remaining orders.

To keep the number, change **only the option** to `model.bind="size"`.
Leave `value.bind="pageSize"` on the select. A plain `model="5"` won't
set the option's model property. If you store the preference as text,
keep the text and convert it before doing arithmetic.

Check the component's `pageSize`, not the browser's `select.value`. The
latter is a string in both versions.

### A field that stops navigation

An item page can typecheck with `loaded = ''` and still fail when you
open it. The router calls `loaded` as a method. If the field holds an
ID, rename it to `loadedId` and update its uses. If you meant to run
code after loading, define a method instead.

Look for the warning on the field in the routed component's script.
An ordinary child component can use the same name for data.
The warning depends on being able to connect the component to a route
and show that the value isn't callable.

### Quick fixes

Open the light bulb on a finding. For example, you may be able to declare
a missing member on the component named in the message or register a missing
Aurelia feature. A fix is offered only when the extension can work out the
edit. If the source has changed, it checks again and can decline the fix.

### Explanations

These actions depend on where you ask. If the Quick Fix menu doesn't appear
just after you open a template, leave the cursor in place and press **F1**.
Choose **Quick Fix...**, then pick the explanation from the menu. The
explanations aren't listed by name in the Command Palette.

| Where to start | Action |
| --- | --- |
| Quick Fix on a diagnostic about a missing framework feature | **Explain this Aurelia diagnostic** |
| Quick Fix on a binding the analyzer can't fully resolve, even without a squiggle | **Explain this Aurelia binding** |
| Quick Fix on the attribute name in the template | **Explain how Aurelia uses this attribute** |
| Context menu on a resource in **Aurelia Resources** with a template active | **Explain Availability in Active Template** |

For `value.bind="titleText"`, put the cursor on `value.bind`. The explanation
can show the expression `titleText` and what Aurelia generated from the
attribute. It can't tell you the current value of `titleText`. Choose
**Show attribute** to return to the name. The action applies to Aurelia
attribute names, not plain HTML, attribute values or individual parts
inside a multi-binding.

### Analysis limitations

For a registration such as `Aurelia.register(...plugins)`, the list of
plugins may be known only when the app runs. Open **Aurelia Resources** →
**Review Analysis Limitations** to see where this matters. Check the project
on the row: the list covers the apps in the view, which may not include the
one you're editing. **Open Configuration** takes you to the setting when
one exists.

For example, to make this particular limitation a warning, put the following
in `aurelia.project.json` at the project root, or add the rule to your
existing `findings`:

```json
{
  "version": 1,
  "findings": {
    "aurelia.analysis.dynamic-registration-spread": "warning"
  }
}
```

Choose `information`, `warning`, `error` or `off`. With `off`, the finding
and its review row can disappear. The editor still doesn't know which
plugins loaded. The hidden count is per project, not per file. This
setting isn't a general diagnostic filter. See
[Project configuration](https://github.com/aurelia/aurelia-ls/blob/main/docs/project-configuration.md).

### CSS, JavaScript and HTML

In `style="width: ${progress}%"`, the browser might see `width: 75%`.
A CSS validator reading the template sees an interpolation. When a template
belongs to an Aurelia component and contains an interpolation in an enabled
CSS or JavaScript region, the extension switches it to **Aurelia HTML**.
You still get errors in the surrounding CSS or JavaScript, at their
locations in the original file.

- The extension respects `html.validate.styles`, `html.validate.scripts` and
  CSS validation settings. Embedded JavaScript uses the bundled TypeScript
  compiler, browser types and the HTML provider's jQuery declarations when
  available. Project-specific ambient types belong to the script checker.
- Set [Suppress Native](#settings) to `true` to turn off **all** embedded
  CSS and JavaScript findings in a folder's Aurelia templates. This hides
  real errors too. It doesn't change your global HTML settings. Native
  messages can appear briefly while the extension identifies a template.
- Aurelia HTML retains HTML completions. File icons, snippets, formatters and
  settings scoped to `[html]` can differ. Removing the last relevant
  interpolation normally returns the document to HTML. Files outside
  Aurelia's template analysis keep VS Code's validators.

Aurelia also flags some malformed tags, attributes, comments, declarations
and CDATA in foreign content in either mode. This isn't a full HTML validator.
VS Code handles TypeScript and JavaScript errors in script files. For an
invalid decorator, Aurelia can supply the message if the corresponding
native diagnostic is missing.

## Finding your way around a template

### Resource Discovery

An app can register one calendar for everyone and a single report can
register another under the same name. Try these two searches from the
Command Palette:

1. **Aurelia: Go to Resource...** searches the open Aurelia folders. Find
   the component by name or by the file or package that declares it.
2. **Aurelia: Go to Resource Available to Active Template...** asks a
   narrower question: what can I use *here*? Put the cursor in the template
   first. If more than one component uses that template, you may need to
   choose which one you mean.

Importing an element locally can change which class one template uses
without affecting its neighbors. Use **Go to Definition** on the same tag
in both files. See [what changed when a report switched calendars](https://github.com/aurelia/aurelia-ls/blob/main/docs/getting-started.md#how-did-the-daily-report-ever-work).

Open **Aurelia Resources** in Explorer to browse elements, attributes,
template controllers, value converters and binding behaviors by project.
Expand a resource to find its aliases and bindables. The icons and tooltips
tell you where the resource came from and which binding mode a bindable
declares. From the context menu you can open a declaration, its
implementation or a file to the side when those locations are known.

A package that registers components at runtime can leave the list incomplete.
If the resource is listed, right-click it and choose **Explain Availability
in Active Template**. A missing entry alone doesn't prove the resource is
unavailable. If a refresh fails, the
last list can stay on screen marked out of date. Select **Retry Resource
Discovery** or **Open Aurelia Output** on the project.

### Go to Definition

Press **F12** on a tag, attribute, bindable, expression, template local or
a static `load` path or route ID. If several components use the same template,
you can get more than one definition for a property. A missing-member Problem
names the component that lacks it. A Quick Fix to declare it edits that class.

If a package links to a directory in the same workspace, F12 can take you to
a declaration you already have open, including its unsaved text. Avoid editing
both paths to the same file. If they disagree, the editor at the requested path
wins; Aurelia won't choose between conflicting drafts for a third path.
Preserve any unsaved work before repointing a link, then reopen the file.

### Find References

Use **Shift+F12** to find uses of a resource or member. If Aurelia reports
omitted locations, it couldn't verify those uses or match them to source.
Don't assume a short list means the other callers have gone away.

### Hover

While you wait for a hover card, the status bar can show a temporary
preview from the template and nearby scripts. On short lines, you may
also see it beside the code.

- **Name match:** A nearby class declares a matching element or attribute.
- **Possible:** A property or bindable might match the binding here.

Suppose a class next to the template declares `<date-picker>`, but the
report registers a calendar from a different folder under the same name.
The preview can name the nearby class. The hover card can show the
one the report registered.

If the card says **Authoring match**, Aurelia found a declaration it
can use to check the template. **App use unconfirmed** means it couldn't
establish which class the app uses here. Run
[**Aurelia: Check Active File**](#did-i-fix-it) and check the
[registration](#resource-discovery) before changing either class.

Hover a binding to see its type. In a nested `repeat.for`, hover `$this`
for the current context or `$parent` for the context one level out.
On a call, you may see which overload matched and what types a generic
function received. Member cards can include documentation and deprecation
notices from the source.

A bindable's declaration gives its default mode. Hover over the bound
attribute to check the mode at that use. **Mode for this authoring
match** describes the matching declaration. If your app registers a
different class at runtime, its default can differ.

Hover a route ID or path to see
[where the router starts looking](#review-a-router-link). If Aurelia
can't settle a question that affects the answer, the card can include
a short explanation. For the full list of bindables and origins, open
**Aurelia Resources**.

### What changes when I check the box?

```html
<label repeat.for="area of areas">
  <input type="checkbox" model.bind="area"
         matcher.bind="sameArea" checked.bind="selected">
  ${area.name}
</label>
```

Put the cursor on `checked.bind` or on `selected` inside the quotes.
Press **F1** and run **Aurelia: Inspect Binding**. Press Enter on the
first row for the full explanation or choose a source to open it.

In the [delivery alerts example](https://github.com/aurelia/aurelia-ls/blob/main/scripts/application-histories/alerts.mjs),
North is already checked. Check South too. The form still says **Up to
date**, but Save now lists both areas. Why didn't this setter run?

```ts
get selected() { return this._selected; }
set selected(value: Area[]) {
  this._selected = value;
  this.dirty = true;
}
```

The checkbox adds South to the array the getter returned. It never has
to assign a replacement array to `selected`. Compare the **Email alerts**
checkbox: its binding assigns a boolean, which can reach the setter.

Follow the matcher, too. Here `sameArea` compares IDs. Uncheck North and
check it again. The saved North and the North in the list of available
areas have the same ID, but they're different objects. The checkbox
removes the first and adds the second. Restoring the checkmark doesn't
necessarily restore the original selection.

Inspect the binding that handles the change, not just another use of
the property. A getter or converter can return a copy. Check which
array the form saves before concluding that a change reaches storage.
If the links disappear after an edit, choose **Recheck Binding** once
the editor has caught up. For a select that's writing text instead of
numbers, see [the orders example](#five-orders-per-page-eight-on-page-two).

### Completions

Type `<` to look for an element, or ask for completions inside its opening
tag to see bindables and binding commands. Accepting a suggestion can add
`.bind` or the `.for` in `repeat.for` without repeating a command already
present. Inside a binding, suggestions include members, converters and
binding behaviors visible there.

### Binding Mode Hints

Set `aurelia.inlayHints.bindingMode` to `true` to see at a glance which
`.bind` expressions are two-way and which are to-view.

### Semantic Tokens

The extension distinguishes Aurelia tags, attributes, bindables, commands,
controllers, converters, behaviors, events, listener modifiers and
interpolation delimiters. Your theme determines their colors.

### Native structure and editing

Use VS Code's document and workspace symbols, highlights, selection ranges,
paired-tag editing and folding directly in templates.

## Reviewing an upgrade

### Review the framework version

Open a template, script or `aurelia.project.json` and run **Aurelia: Review
Framework Version**. **Inspect active interpretation** shows which rules the
editor uses. A development profile can change those rules without installing
anything.

If you have several apps, use **Choose App…**. You can also run the
command without opening a file first. Choose an app and the editor
opens a file it can associate with that app.

#### Compare with the 2.0 preview

Choose **Compare with Aurelia 2.0 candidate (5e3888dfe6, unreleased)**.
You can leave RC.2 installed and check how the candidate would interpret
the same files, including unsaved edits the editor has picked up.
**Review Router Sites** opens a read-only comparison for that target.
Neither command downloads Aurelia or changes the active profile.

In [the shipping example](https://github.com/aurelia/aurelia-ls/blob/main/docs/freeze-upgrades.md),
a button has both `click.trigger` and `click.trigger:left.stop.prevent`.
RC.2 treats the second attribute as plain text.
The candidate runs both handlers. Look for `event-modifier-fallback`
to see why one click would queue two labels.

The candidate, the earlier preview at `5ca34bb1f0` and published RC.2
all report the same package version. Check the dependencies, aliases and
JavaScript your build and dev server actually use. A matching file
identifies just that file.

Only if you're developing against the verified **candidate**, set the following
fields in the app's `aurelia.project.json`, keeping other settings intact:

```json
{
  "version": 2,
  "frameworkProfile": "candidate-5e3888dfe6"
}
```

Before sharing this file, check **both** tools. VS Code extension 0.6.0
and MCP 0.4.0 reject both preview profiles and use installed rules
instead. Leave the field out if your team needs those versions.

**Inspect active interpretation** should now name the 2.0 candidate. This choice
affects normal editing. Compare back to an individual RC to check rollback;
choosing the candidate again compares the same interpretation, not the build.
Remove `frameworkProfile` or set it to `"installed"` to return to automatic
selection. Restore the actual packages separately. **Recheck** after either
change. For the earlier build, use `"freeze-5ca34bb1f0"`, not a historical
master or router profile.

#### Check what is installed

Select **Inspect packages by importer**. If the manifest says RC.2 but a
compiler entry matches RC.0 and RC.1, don't pick one of those two versions by
guessing. Check the importing file and the selected JavaScript path. Look for
a patch, link, preview request or stale install. A match concerns that entry,
not the entire package or the file your build runs. A type-only import doesn't
establish a runtime version.

**Check types vs published release** lists declaration files that are
missing or differ from the advertised release, even when the JavaScript
matches. An unchanged
`index.d.ts` can re-export a different type from another file. Check which
copy TypeScript resolves. Differences from published RC.2 can be expected
in the preview build; they don't establish which code runs.

**Differs from 2.0 candidate** and **Differs from 2.0 preview** refer
to two different builds. Restoring a published RC.2 declaration can
clear a difference from RC.2 while introducing one from the preview.
Inspect the named import rather than treating a lower count as progress. Neither check certifies
a build.

**Unchanged** and **not verified for rename** can describe the same binding.
Both readings assign it the same name, but the dev server could load a
different compiler. Check [the compiler your app loads](https://github.com/aurelia/aurelia-ls/blob/main/docs/framework-versions.md#when-the-compiler-matches-more-than-one-release)
before renaming either the local or a property it might hide.

**Check other entries** means the selected file can still match while an
alternative file is missing or different, or the package's entry settings
changed. Check which export your dev server and production build each load.
For example, the development export may differ even though the comparison
still uses the original compiler.

**Compare with** lets you ask about the same source under different rules.
For example, compare RC.1 with RC.2 on this line:

```html
<let review_name.bind="message" review-title.bind="message"></let>
```

Under RC.1 the first local is `reviewName`. Under RC.2 it's `review_name`.
The second is `reviewTitle` either way. Check what the rest of the template
reads. A change can be silent if the old name is also a property on the
component.

Select a result to compare the two readings or **Open Source** to inspect
the code. Check unresolved results and **rule gaps** too: a rule can differ
even if the editor found no place to compare it. Both readings use the
current source. Comparing doesn't install anything or change the diagnostics
you see as you edit.

For a [worked RC upgrade and rollback](https://github.com/aurelia/aurelia-ls/blob/main/docs/rc-upgrades.md),
change the name on a shipping label. One release shows the right name
but misses the correction. Another records the change but shows the buyer.

**Show active file only** limits the review to the current file.
Go **Back to whole app** to check other consumers and gaps.
The same line can have different effects in two routes. **Open Placement**
goes to the registration when its source is available.

Choose **Recheck** after a dependency change. The editor withdraws results
when it notices a change, but file events can be missed. Recheck reads the
current inputs, including synchronized unsaved edits, and keeps your
comparison for the same app. **Choose comparison** returns to the targets.

If you're developing against an unpublished build that reports the version
of an earlier release, see [Framework versions](https://github.com/aurelia/aurelia-ls/blob/main/docs/framework-versions.md)
before setting a profile. An active profile changes ordinary editing. A
one-off comparison doesn't need a profile or even a configuration file.

### Review a router migration

A link can have the same `href` before and after an upgrade and still take
you to a different page. Suppose one route has ID `reports` and path
`archive`, while another has path `reports`. With `load="reports"`, the ID
can win on RC.2 and the path can win in the redesign.

**Aurelia: Review Router Migration to 2.0** compares the active app
with the unreleased 2.0 candidate at `5e3888dfe6`. Start here to find
links and calls across the app. Already at the code? [Inspect just
that link or call](#review-a-router-link) first. Both starting points
allow you to [review an edit](#review-one-change) on RC.2.
**Review Router Sites** from the framework comparison is read-only.

**Aurelia: Review Router Migration to #2595** still starts with
the [router snapshot at a46dfd2565](https://github.com/aurelia/aurelia/commit/a46dfd25650105672933a1769d71f0c33fce3a5c).
This snapshot predates the merge. It doesn't represent the current branch
or a final release. If you're already using that profile, switch back to
the installed packages to review an upgrade.

1. Run the command from an app file or choose an app. Use **Choose App or
   Target…** for another project or the older read-only snapshot.
2. Search by file, component, address or the text you wrote. **Filter Results…**
   narrows the list. Select a link, call or guard return to see **all** the
   placements the editor found, even those outside the filter. A shared
   template might change under one parent but not under another.
3. Inspect **Outcomes** for each placement. **Unresolved** means the editor
   couldn't establish what would happen. **Not router-owned** isn't a
   suggestion to rewrite the code. See **Coverage and totals** for gaps.
4. Choose **Review Framework Rules** for either full preview, or **Review Router
   Rules** for a historical snapshot, even if there are no links to change. For
   instance, a change to when a route factory runs can affect a page you
   open directly. Choose **Back to navigation sites** to return.

**Manual Checks** lists examples from the app. Try the click, a copied
address and a bookmark from the old version separately. In the checklist,
press Space to mark a test and Enter to keep the marks for this review.
A new comparison clears them. Keep your own list of URLs you've published.

#### Review one change

With RC.2 installed and active, choose **Review Change** on a supported
link, router call or `canLoad` redirect. This checks one possible
replacement across all placements without applying it.

For the collision above, `load="route: reports"` can preserve
the destination but change the address a user copies. Read **Effect and
trade-offs** before deciding.
**Review only** means Aurelia couldn't establish one safe edit across all
the placements. Try **Compare Placements** to see why.

**Preview Change** opens a read-only diff. Close it and choose **Apply
Change** to recheck and submit just that replacement. The change takes
effect in your source now, without upgrading the router. **Open Changed
Site** takes you to the result. If this is still the last edit in that
file, Undo once there to reverse it.

If the routes, registrations or dependencies change while you review,
choose **Recheck Project**. A link can still be marked **Changed** after
an edit that preserves the click: the rendered addresses may still differ.
See [Router migration](https://github.com/aurelia/aurelia-ls/blob/main/docs/router-migration.md)
for worked examples, old links, and other LSP clients.

### Review a router link

On the same screen, `load="security"` can work beside a viewport and
fail inside it. The first link belongs to the layout. The second
belongs to the page the layout displays.

Hover over `security` or put the cursor there, press **F1** and run
**Aurelia: Inspect Routing Context**. In JavaScript or TypeScript, point at the argument in `this.router.load('security')`,
not the word `load`. The command uses the active project rules.
You don’t need to choose an upgrade.

- Check which component owns the code. A shared template can appear
  under several parents. Choose a placement, then use **Back to all
  placements** to check the others. The editor can’t see your browser.
- Check [where lookup starts](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md). On RC.2, `IContextRouter` starts in
  the routed component by default. `IRouter` starts at the app root.
  An explicit context can override that choice. In `../security`,
  `../` goes up one routing level, even if that level adds nothing
  to the URL.
- Select a result for details. **Open route declaration**, when
  available, shows where the route is registered. The destination
  is a prediction before guards run. In your app, try the click,
  open a copy of the link and reload the address after the click.

**Surprised by the active version?** Choose **Why these rules?** to see
the package imports for this app. An RC.2 label alone can’t distinguish
published RC.2 from the 2.0 preview. Check which JavaScript file the
import selects and what your build actually loads.

**Planning an upgrade?** Choose **Review for Aurelia 2.0** when
available. It compares this exact link or call across **all** its
placements, even if you selected just one. On RC.2, use
[**Review Change**](#review-one-change) to check for a possible edit.
On RC.0 and RC.1 you can compare but not apply a change.
**Back to Routing Context** returns to the original inspection.

To add a comparison on template hover, set `aurelia.routerComparison` to
`"candidate-5e3888dfe6"` for the folder and point at a static `load` value.
Use `"freeze-5ca34bb1f0"` for the earlier preview,
`"redesign-2595-a46dfd2565"` for the updated proposal, `"redesign-2595"`
for the earlier snapshot at `1f1641b78b`,
or `"off"` to stop comparing. Completions, Problems and Go to Definition
still use the active project rules.

#### Which route supplies this parameter?

Suppose `accounts/:id` contains `details/:id`. In the detail page,
two fields can both say `id: string` but refer to different records.

Hover over the last `id` in `this.billing.id`
or over `getRouteParameters` where `billing` is initialized. Look for
the merge strategy. Put the cursor there and run **Aurelia: Inspect Routing Context**.
Choose an example from a link and use **Open incoming link** to see
the source.

Already at a link? Run the same command, choose a placement if needed,
then select **Inspect route parameters**. Choose a result, then
**Open parameter read** for a helper call or **Open loading input**
for a `loading` argument.

**Starting in HTML?** On `${routeParams.itemId}`, put the cursor on
`itemId`. If `routeParams` holds the result of `getRouteParameters()`,
you can inspect that call from the template. A repeat variable with
the same name can refer to an entirely different object.

**Starting in a hook?** Inspect `itemId` in `params.itemId` or
`next.params.itemId` in a routed component’s `loading` or `canLoad`.
For example, open `items/42?itemId=99&ref=nav#details` on a fresh visit to the
[delivery page](https://github.com/aurelia/aurelia-ls/blob/main/docs/delivery-review.md).
The heading says **Delivery 99**. **Mark reviewed** updates **42**.

The page uses `items/:itemId` and `treatQueryAsParameters: true`.
The heading reads the result of `getRouteParameters()`, which picks up
the query value here. The button uses `params.itemId` saved by `loading`,
where the path wins. Inspect both reads before changing either one.

The inspector shows inputs **if the hook runs** and predictions for
a fresh call. A field can still hold an earlier value.
[Check what the button actually saves](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md#which-id-does-the-page-read).

### Vite build profile

**Aurelia: Review Build Profile** shows what your Vite configuration selects
for the default production build and the development server. Check both:
developing with one provider doesn't tell you what you'll deploy. Select
a setting to see its source. Conflicting providers and invalid AOT options
can also appear in Problems on the configuration file.

This review reads the configuration, including unsaved edits. It doesn't
run Vite. An unresolved choice doesn't mean AOT is off. Save and run the
app's own build to check what compiled, especially if it specifies a mode
or a different `--config` file.

## Requirements

Use VS Code 1.91 or later with an Aurelia 2 project in a local folder.
Virtual workspaces aren't supported. We haven't tested remote development
as part of the release.

## Workspace activation

By default, the extension looks for Aurelia dependencies, an open application
entry point or an `aurelia.project.json` file. Any of these can start the
language server. It stays running if it recognizes an app, resource library,
package to inspect or project configuration. Opening ordinary HTML in an
unrelated project shouldn't leave an Aurelia server running.

Each separate workspace folder gets its own server. Nested folders help
the server find projects; they don't necessarily start another server.
Save untitled files inside the workspace before asking Aurelia to check them.

Set `aurelia.activationMode` per workspace folder:

- `auto` uses the checks above.
- `on` keeps the server running for an unusual layout or a project still
  taking shape. It doesn't make every HTML file an Aurelia template.
- `off` excludes that folder and its subfolders. A nested `on` can't override
  it. Other projects may still import files from the folder as dependencies.
  A separately launched MCP server doesn't read this setting.

### Sharing project settings

You can upgrade the extension without creating or changing `aurelia.project.json`.
If you use one, put it at the root of the project it describes. VS Code
offers offline JSON with Comments (JSONC) editing assistance. When the
project is active, Aurelia also checks the configuration against the files
in your workspace.

Use version 1 for exclusions and finding settings. Version 2 adds an optional
`frameworkProfile`. [Check which profiles both tools understand](#compare-with-the-20-preview).
Updating one client doesn't change how the other reads your project.
If anyone still uses extension 0.5.5 or MCP 0.3.4, keep
version 1: those tools reject the **entire** version 2 file, including its
exclusions. See [Project configuration](https://github.com/aurelia/aurelia-ls/blob/main/docs/project-configuration.md)
for examples and how to switch back.

## Settings

These settings apply per workspace folder.

[When the extension starts](#workspace-activation)\
aurelia.activationMode (default: `auto`)

[Show binding modes inline](#binding-mode-hints)\
aurelia.inlayHints.bindingMode (default: `false`)

[Compare router links on hover](#review-a-router-link)\
aurelia.routerComparison (default: `off`)

[Suppress native CSS and JavaScript diagnostics](#css-javascript-and-html)\
aurelia.templateDiagnostics.suppressNative (default: `false`)

## Commands

In the Command Palette (**F1**), type `Aurelia:`. The list depends on your
active file and project. For [contextual explanations](#explanations), use
the light bulb or the resource's context menu instead.

| Command | When to use it |
| --- | --- |
| Open Related File (`Alt+R`) | Switch between the template and its component. |
| Check Active File | [Check a template or script](#did-i-fix-it) even when Problems is empty. |
| Inspect Binding | [Trace a form change](#what-changes-when-i-check-the-box) from a control to the property, matcher or converter. |
| Inspect Routing Context | [Trace a link or call](#review-a-router-link) or [find the source of a route parameter](#which-route-supplies-this-parameter). |
| Preview Rename | [Compare proposed edits](#rename) across files before applying them. |
| Go to Resource... | Search across projects. |
| Go to Resource Available to Active Template... | [Find what you can use](#resource-discovery) at the cursor. |
| Refresh | Update the Aurelia Resources view. |
| Review Build Profile | [Compare Vite build and serve](#vite-build-profile). |
| Review Framework Version | [Inspect installed packages or compare versions](#review-the-framework-version). |
| Review Router Migration to 2.0 | [Compare the app with the 2.0 preview](#review-a-router-migration) and review possible edits. |
| Review Router Migration to #2595 | [Check destinations, addresses and route configuration](#review-a-router-migration). |
| Create Support Report | [Record a failure](#troubleshooting) before reloading. |

## Troubleshooting

**Before reloading**, leave the affected file active and run **Aurelia:
Create Support Report**. Reloading clears information about this session.
The command opens a local JSON document. It doesn't upload anything.

Open **View → Output** for the original messages. Select **Aurelia LS
(Client)** for activation, startup and Worker failures, or **Aurelia
Language Server (`<workspace-folder-name>`)** for a particular folder.

### Nothing happens when I open the project

Check [workspace activation](#workspace-activation) and whether your
TypeScript or JavaScript project includes the source file.

If the folder isn’t ready yet, you can still run **Aurelia: Create Support
Report**. Check `client.admission.current` for the pending step and
`elapsedMs`. A `resolved server module` line in **Aurelia LS (Client)**
means the extension found the server file, not that the server finished
checking the folder.

If `firstWorkspaceStartupFailure` shows `AURELIA_WORKSPACE_STATUS_TIMEOUT`,
the server didn’t confirm the folder in time. Check `nextSuccessfulStart`
to see whether a later attempt succeeded.

In the report, look at `firstWorkspaceStartupFailure`. If the stage is
`resolve-server-module` and the code is `AURELIA_SERVER_MODULE_UNAVAILABLE`,
VS Code couldn't find the server entry point. Check the extension installation.

### A hover takes a long time or never appears

The first hover in a large app can still take a long time. Look at
the status bar:

- **Starting Aurelia…** refers to a workspace folder containing the active
  template. Other folders can start separately.
- **Name match:** or **Possible:** is a [temporary preview](#hover).
  It can disappear before you get a hover card.
- **Aurelia hover pending…** means the editor is still waiting for Aurelia.
  This message can take a moment to appear. Leave the pointer in place
  while you wait, even if the hover just says **Loading...**.

Still no Aurelia help after startup and no sign of a pending hover?
Dismiss any old popup with **Escape**. Move the pointer off the name and
back, or put the text cursor on the name and run **Show or Focus Hover**.
For completions, close the list and run **Trigger Suggest** where you’re
typing. To see whether Aurelia checked this template, run
[**Aurelia: Check Active File**](#did-i-fix-it).

Before reloading, run **Aurelia: Create Support Report**. Note what you
hovered over, roughly how long you waited and whether a card appeared.
A `returned` result doesn’t tell us what VS Code displayed.

In `editorRequests.recent`, look for `textDocument/hover`. Older requests
may have dropped out of the report. The request’s `elapsedMs`
can include waits before the server sees the request and more than one
attempt. Compare it with each attempt’s `workerMs`, when available.
Don’t add those times together.

Even if the server snapshot times out, check `atCollectionEnd` for
requests that were still pending when you ran the command. It shows a
second observation of the same request, or `null` if it dropped out of the
history. On a pending attempt, `lastWorkerProgress.receivedAgoMs` tells
you how long ago the editor received a sample, not how long that phase
took or whether it’s still running. A null sample means the editor has
no matching progress to report. Check `handlerOutcome` on each finished
attempt. Even a cancelled attempt can have taken time in the Worker.

### VS Code says `Request textDocument/diagnostic failed`

Look in `firstDiagnosticFailure` for the error code and, if present,
the incident ID under `serverIncident`. Check `nextSuccessfulPull` to see
whether the editor accepted a later diagnostic result for the same file.

### A squiggle still points at text I replaced

In the server snapshot, open `requests` → `firstRepeatedStaleDiagnostic`.
Compare its `documentId` with the one under `workspace` → `activeDocument`
in the same report.

If the IDs match and `fileContentMismatch` is `true`, include how the
component loads its template when you report the problem.
`nextSuccessfulSequence` identifies a later successful check of that file.

### The app builds but the editor reports a type error

After analysis, open `analysisCache` → `cachedApps` in the server snapshot.
Find your app and compare the editor and workspace compiler versions under
`typeScript`. Include the Aurelia package version separately.

### Sharing the report

An ID such as `workspaceId` is useful within one report. Each report masks
names afresh. Log fingerprints help identify repeated failures without
copying the original lines. Review the report and any Output excerpts
before [filing an issue](https://github.com/aurelia/aurelia-ls/issues).
Include the last action you took and whether the next edit cleared the
problem.

After capturing the report, try **Developer: Reload Window**. To isolate
a Worker startup problem, launch VS Code with
`AURELIA_LS_FORCE_IPC_TRANSPORT=1`. Extension Development Host debugging
already uses IPC.

[Source code](https://github.com/aurelia/aurelia-ls) · [Build from source](https://github.com/aurelia/aurelia-ls/blob/main/docs/development.md)
