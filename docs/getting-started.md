# Getting started

A teammate renamed a field in a product card and left all the HTML alone.
Here's the whole change:

```diff
- @bindable({ attribute: 'display-label' }) labelText = '';
+ @bindable({ attribute: 'display-label' }) headingText = '';
```

Would you approve it? Search the sample catalog for `display-label` and you'll
find two bindings in the same template. Search for `labelText` and you'll
find two different classes.

When you try this, type the new name by hand. **Rename Symbol** (F2)
can change more than the line we're reviewing.

## Set up VS Code or MCP

If you don't have this repository locally,
[download the ZIP](https://github.com/aurelia/aurelia-ls/archive/refs/heads/main.zip)
and extract it. Copy the whole [`fixtures/hello-world`](../fixtures/hello-world)
folder outside the repository. That's your project for this review.
You can use either tool or both.

- **VS Code:** Install [Aurelia 2](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
  (`AureliaEffect.aurelia-2`, version 0.5.5) in VS Code 1.91 or later.
  Open the copied folder. The sample includes type declarations, so you
  can [follow the bindings](#follow-the-bindings-in-vs-code) without
  installing dependencies.
- **Coding agent:** From the copied folder, [install Aurelia MCP 0.3.4](../packages/mcp/README.md#install-the-published-release)
  and [connect your client](../packages/mcp/docs/providers/README.md).
  Check that the client offers `aurelia_app_query`. If you're using just
  the agent, skip to [the one-line change](#make-the-one-line-change).

## Follow the bindings in VS Code

Before editing, open [`src/my-app.html`](../fixtures/hello-world/src/my-app.html).
Find these two lines. Hover over **`display-label`** in each one, just
before the dot.

```html
display-hint="display-label.bind: preview.name; tone.bind: preview.tone"
```

```html
display-label.bind="item.name"
```

The first maps to `DisplayHint.labelText`. The
[`display-hint` attribute](../fixtures/hello-world/src/attributes/display-hint.ts)
uses that value to set the preview's `title`, such as `Blue kettle (fresh)`.

The second maps to `ProductCard.labelText`. Put the cursor on the
`product-card` tag just above it and press **F12**. You should land on
the class your teammate edited.

## Make the one-line change

In [`src/components/product-card.ts`](../fixtures/hello-world/src/components/product-card.ts),
type `headingText` over `labelText` and save. Leave `'display-label'` alone.

**In VS Code**, hover over `display-label` on `<product-card>` again.
It already maps to `ProductCard.headingText`, even though you haven't
touched the caller. Now open the [card's own template](../fixtures/hello-world/src/components/product-card.html)
and look in **View → Problems**. Which word is underlined?

**With MCP**, open the copied folder in your coding client and ask:

> I changed a field in ProductCard. Check the card's saved template with
> `aurelia_app_query`. Use the absolute path to this folder as `workspaceRoot`,
> `queryKind: "app-diagnostics"` and `sourceFilePath: "src/components/product-card.html"`.
> Show me what the tool reports. Then read the class. Can we fix the
> problem without changing how other components use the card?
> Don't edit any files.

## Finish the rename

Look for `missing-expression-member` in `src/components/product-card.html`:

> Template expression root "labelText" is not available on the current binding scope.

The card's heading still reads the old field. Change that line and save:

```diff
- <h3>${labelText}</h3>
+ <h3>${headingText}</h3>
```

Check the same template again. That finding should disappear. If you're
using an agent, compare the file paths in the two tool calls. A check
limited to the TypeScript file would have missed the error all along.

That's the line to ask for in the review. Leave both bindings in
[`my-app.html`](../fixtures/hello-world/src/my-app.html) alone, for
different reasons:

- The one inside `display-hint` belongs to a different class.
- The one on `<product-card>` really does refer to the field you renamed.
  But `attribute: 'display-label'` gives callers an explicit name for it.
  That's why the caller could find the new field before the card itself could.

## Could a clean template hide a broken callback?

For a separate review, look at [`DisplayHint`](../fixtures/hello-world/src/attributes/display-hint.ts).
If a teammate renamed **its** `labelText` field to `caption` and updated
`this.labelText` to `this.caption`, what else would you look for?

Here Aurelia calls `labelTextChanged()` by convention. With the new field
name it would look for `captionChanged()`. If the author forgot that
method, the title could still look right when the page opens: `binding()`
sets it. Even switching products could hide the mistake, because
`toneChanged()` sets it too.

Ask for a test that changes the product name **without changing the
tone** on the same preview. When we changed “Blue kettle” to “Blue teapot”
without renaming the callback, the heading updated but the title stayed
`Blue kettle (fresh)`. Changing the tone then made the title catch up.

## If you didn't see the error

- **Nothing on hover?** Open the project folder rather than a loose HTML
  file. In **View → Output**, select **Aurelia LS (Client)** for startup problems.
  See [workspace activation](../packages/vscode/README.md#workspace-activation).
- **No finding from MCP?** Check that `workspaceRoot` points to the copy
  you edited, not the original in `fixtures`. Look for
  `src/components/product-card.html` in the request, not `src/my-app.html`.
- **The agent and the editor disagree?** A saved HTML tab can depend on
  an unsaved class. VS Code can see that draft; the MCP server reads disk.
  Save just the change you meant to make, or undo it, then check again.

## Upgrading one host at a time

The extension and MCP install separately. If you have an
[`aurelia.project.json`](project-configuration.md#sharing-a-configuration-and-rolling-back), keep it
at version 1 while anyone uses extension 0.5.5 or MCP 0.3.4. Both reject
the whole version 2 file, including its exclusions.

If you built MCP from source and your client offers `aurelia_check`,
give it the same `workspaceRoot` and set `filePath` to `src/components/product-card.html`.
Omit `queryKind` and `sourceFilePath`.
See [switching clients](../packages/mcp/docs/task-comparison.md#switching-clients)
to keep an existing integration.

## Building from source

To try the same change with **Aurelia: Preview Rename**, follow
[the development guide](development.md#try-an-edit-in-vs-code).
Start with the unmodified sample. Look for the two edits you made by hand,
then press Escape to leave the files alone.

For a different catalog and a similar decision in a terminal, try
[Which references should the agent leave alone?](agent-workflows.md#which-references-should-the-agent-leave-alone)
The two samples use different file paths and line numbers.
