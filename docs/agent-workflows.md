# Giving a coding agent an Aurelia task

> Change the card in `owner-b.html` to say “owner b”. Leave the other two cards alone.

An agent finds the class that renders the card, changes the text in its
template and checks the project. No errors. The card in B now says “owner b”.

So does the first card on the page.

## Who else uses this component?

Three templates in this [sample app](../packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes/src)
contain exactly the same line:

```html
<scope-card></scope-card>
```

Search for `scope-card` and you'll find two custom elements, both declared
in [resources.ts](../packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes/src/resources.ts).
Even an answer that points you to the right file leaves the question open.

You can try both examples on the test files in this checkout. You'll need
the [CLI built from source](../packages/mcp/README.md#develop-from-source),
but no running app or MCP client. From the repository root, run:

```sh
node packages/mcp/out/query.js map --query scope-card --workspaceRoot packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes
```

Look at the three lines beginning with `Use`. Each arrow points to the
class that Aurelia selected for that template. The last column below adds
what you'd see in the browser.

| Template | Class | Text in the app |
| --- | --- | --- |
| `component-scopes-app.html` | `GlobalScopeCard` | global |
| `owner-a.html` | `OwnerAScopeCard` | owner a |
| `owner-b.html` | `GlobalScopeCard` | global |

[main.ts](../packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes/src/main.ts)
registers `GlobalScopeCard` for the whole app.
[OwnerA](../packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes/src/owner-a.ts)
lists a different `scope-card` in its `dependencies`.
[OwnerB](../packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes/src/owner-b.ts)
doesn't, so editing `GlobalScopeCard` changes the first and last cards together.

If B needs its own implementation, it can do what A does: register a
different card locally. If only the text varies, consider making it a
bindable input instead.

What about the agent's clean check? This command reports no errors,
even if you change `global` to `owner b` in the template of
`GlobalScopeCard`. Nothing in the code says the first card was supposed
to stay the same.

```sh
node packages/mcp/out/query.js check --view summary --workspaceRoot packages/semantic-runtime/fixtures/pressure/resource-registration-component-scopes
```

## What to put in the request

If your MCP client lists `aurelia_map`, try naming a screen that should stay
the same and giving the agent a way to check it:

> Show the delivery date on order cards in the warehouse queue. Keep the
> customer's order history as it is. Use `aurelia_map` to find out which
> component each screen uses before you edit. Check both screens with an
> order that has a delivery date.

Save the files you want the agent to check, including changes in other
tabs. The analyzer reads from disk. Give `aurelia_map` the absolute
`workspaceRoot` and the tag name as `query`. In a monorepo, use
`view: "projects"` to choose a `projectKey`. File paths are still relative
to `workspaceRoot`. A separate server doesn't inherit
[VS Code's folder exclusions](../packages/mcp/docs/task-comparison.md#workspace-boundaries).

**Using the 0.3.4 download?** It doesn't have `aurelia_map`. If you already
know where a tag occurs, ask for [a cursor lookup](../packages/mcp/README.md#ask-about-a-binding)
on each use. In the example above, try `aurelia_app_query` with
`queryKind: "template-cursor-info"` and the cursor at line 1, character 4
(both zero-based) in each of the three HTML files. Compare
`selectedDefinition.targetName`: the path alone is the same for all three.
That checks the uses you found; it won't find the others for you.

## Which references should the agent leave alone?

This example uses a different project from the
[sample catalog](getting-started.md). You want to rename a field in
[ProductCard](../packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/src/product-card.ts)
from `labelText` to `headlineText`. The component gives it a public name:

```ts
@bindable({ attribute: 'display-label' }) labelText = '';
```

For a read-only preview, start `node packages/mcp/out/query.js --jsonl`
from the checkout root. Paste this line. Lines and characters count from zero:

```json
{"name":"rename","arguments":{"filePath":"src/product-card.ts","line":9,"character":45,"expectedText":"labelText","newName":"headlineText","workspaceRoot":"packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces"}}
```

The plan proposes two edits: the field and the card's own HTML. Now search
[app.html](../packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/src/app.html)
for `display-label.bind`. Why does `preservedAliases` list only one of the
two matches?

The first passes “Roadside Lamp” to the card. Renaming that attribute to
`headline-text.bind` would leave the label blank: the card still expects
`display-label`. The second belongs to a different resource,
[DisplayHint](../packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/src/display-hint.ts).
It also has a field called `labelText`. That's why you should check the
target file even when `expectedText` matches.

## Checking the result

Before editing, paste the object at `value.value.recheckCall` as one line
into the **same running process**. You should get the same two edits and
a status of `available`. In a larger [rename](../packages/mcp/docs/task-comparison.md#explain-and-rename-a-token),
follow `nextCall` for further pages. Stop if the plan is stale or incomplete.
The agent still has to make the edits.

If you make the two edits, save them and send this line in the same terminal:

```json
{"name":"check","arguments":{"view":"summary","workspaceRoot":"packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces"}}
```

Omitting `filePath` includes other templates in the project. Expect zero
diagnostic rows. Check `templateScope` too: `representedCandidates` should
be 2, one for each template. In a running app the card should still say
“Roadside Lamp”.

**What if your project already has errors?** Take a
[baseline](../packages/mcp/docs/task-comparison.md#compare-saved-checks)
before editing. After saving, send the returned `compareCall` in the same
session to see what changed. If an error disappears, check whether the
template disappeared from the analysis too.

For other tasks, see the [CLI and MCP reference](../packages/mcp/docs/task-comparison.md#calls),
[project instructions](../packages/mcp/docs/ai-authoring.md),
[framework versions](framework-versions.md) and [router migration](router-migration.md).
