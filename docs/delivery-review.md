# Which delivery does this button update?

A dispatcher opens `items/44`. The heading says **Delivery 44**, and
**Mark reviewed** updates delivery 44. But the heading and the button
get that number from different places.

The heading reads a field in the template. The button uses the ID
that `loading` received when the page opened. You can trace both
without running the app. Then try a link where the two disagree.

[Inspect the code](#from-the-link-to-the-button) · [Run it in a browser](#try-two-ways-to-get-to-the-same-address)

## Set up the sample

Use [Aurelia 2 for VS Code](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
0.7.1 or [Aurelia MCP 0.5.0](../packages/mcp/README.md#install-the-published-release).
For the sample generator, use Node.js 22.19 or 24 and a copy of
[the language tools repository](https://github.com/aurelia/aurelia-ls/archive/refs/heads/main.zip).
Extract the ZIP if needed. You don't need to install or build the tools
in the repository.

From the repository root, create a temporary [Review queue](../scripts/application-histories/lifecycle.mjs)
project:

```sh
node --input-type=module -e "import { lifecycleFixture } from './scripts/application-histories/lifecycle.mjs'; console.log(lifecycleFixture({ nested: true }).root)"
```

In the directory it prints, run `npm install --ignore-scripts`. The
sample uses published Aurelia RC.2. Open that folder in VS Code or
[inspect the saved files](#inspect-the-saved-files) with MCP or the CLI.
You don’t need to start the app yet.

## From the link to the button

In `src/app.html`, put the cursor on `44` in the **Local delivery**
link. Press **F1**, run **Aurelia: Inspect Routing Context** and
choose **Inspect route parameters**. Both `params.itemId` in the
hook and `routeParams.itemId` in the template get `"44"` from the
path `items/:itemId`. If all you need is the source, select the
read and open that route declaration.

### When the same key appears in the query

Now try **Open delivery**, `items/42?itemId=99&ref=nav#details`.
The heading says **Delivery 99**, but the button updates **42**.

1. Put the cursor on `42` and inspect the link as before.
2. Select **loading · params.itemId**. The path `items/:itemId` supplies
   `"42"`. The query supplies `ref: "nav"`. Why did one query value
   get through but not the other?
3. Choose **Open loading input**. In `src/item.ts`, follow
   `params.itemId` into `loadedId`, then into `save()`. The button uses
   `loadedId` for both the storage key and the value. Look for
   `record:42` in local storage, not `record:99`.

In `src/main.ts` the router has `treatQueryAsParameters: true`.
Compare the values during a single call to `loading(params, next)`:

| What the page reads | `itemId` | `ref` | Why |
| --- | --- | --- | --- |
| `params` | `"42"` | `"nav"` | This route’s path wins when the query uses the same key. |
| `next.params` | `"42"` | Not supplied | The next node’s own path parameters, without the query. |
| `this.context.getRouteParameters()` | `"99"` | `"nav"` | The default helper includes the query in this app and sees its value first. |

The **View** field on the page shows what the helper returned
when `loading` ran. The helper uses its own [merge rules](routing-context.md#which-id-does-the-page-read)
even when you call it inside a hook.

## From the heading back to a link

In `src/item.html`, find `${routeParams.itemId}` in the heading.
Put the cursor on `itemId` and run **Aurelia: Inspect Routing Context**.
Choose the incoming example on line 2 of `src/app.html`.
**Open parameter read** leads to the call that initializes the field:

```ts
routeParams = resolve(IRouteContext).getRouteParameters();
```

That call also gets `"99"` on a fresh visit. Now try the identical
expression at the bottom of the template. Inside
`repeat.for="routeParams of recent"`, `routeParams` is the current
row. It shows **sample**. Leave that expression alone if you change
the heading.

### Inspect the saved files

Ask your agent to run `aurelia_explain` on `itemId` in the heading,
then on `42` in the **Open delivery** link. Use the same `workspaceRoot` and
`view: "navigation"`. With the [CLI](../packages/mcp/README.md#try-the-cli),
run these commands from the unmodified sample directory, substituting
the path to your copy of `au-query.js`:

```sh
node /path/to/au-query.js explain --filePath src/item.html --line 0 --character 69 --view navigation
node /path/to/au-query.js explain --filePath src/app.html --line 1 --character 26 --view navigation
```

[Compare the hook and helper](../packages/mcp/docs/task-comparison.md#when-the-hook-and-helper-disagree)
for the **same link**. Look for `99` at the heading and `42` in the hook.
If there are more pages, use a [retained session](../packages/mcp/docs/task-comparison.md#calls)
from the start and follow `nextCall` there.

An incoming example tells you what a call would receive **if it ran**.
In a component with a `canLoad` guard, inspect its input separately.
In a variant of this app we tried `items/77?itemId=44` after opening
the first delivery. The guard saw `"77"` and refused entry. The old
page still showed Delivery 99 and Record 42.

## Try two ways to get to the same address

To run this sample locally, change the script source in the generated
`index.html` from `/src/main.ts` to `/main.js`. In the sample directory:

```sh
npx --yes esbuild@0.27.2 src/main.ts --bundle --format=esm --target=es2022 --loader:.html=text --outfile=main.js --servedir=. --serve=127.0.0.1:0
```

Open the local address it prints. Start each row at the app root in
a new tab with the original settings. Check the heading and **Loads**
before clicking **Mark reviewed**. In the browser’s developer tools,
look at local storage for this origin. If `record:42` is already there,
repeat the test in a fresh private session. An unchanged value alone
won’t tell you whether the second click wrote anything.

| Click | Delivery | Source | Loads | Key written |
| --- | --- | --- | --- | --- |
| Open delivery | 99 | nav | 1 | `record:42` |
| Alternate view | 97 | change | 1 | `record:42` |
| Open delivery, then Alternate view | 99 | nav | 1 | `record:42` |

The last two visits end at `/items/42?itemId=97&ref=change#details`.
On the third visit only the query changed. The router didn’t call
`loading` a second time. Even the field named `fresh` still held
`"99"`. A prediction for a new read of that link can be right
without describing what’s on screen.

Try **Open queue**. The parent path `queues/:itemId` supplies
`"46"` to the helper. The child path `open` supplies no `itemId`
to the child’s hook. The heading says **Delivery 46**, but `save()`
returns without writing. Check the storage entries, not just the label.

We saw these outcomes on RC.0, RC.1, RC.2 and the
earlier 2.0 preview at `5ca34bb1f0`. The [upgrade guide](freeze-upgrades.md)
distinguishes that build from the later 2.0 candidate.

## What would you change?

If the heading should identify the delivery you’re marking, try
replacing **only the heading’s** `${routeParams.itemId}` with
`${loadedId}`. Press **Ctrl+C** to stop the server, run the same
command again and open its new address. **Open delivery** should
now show **Delivery 42**. **View** should still say **99**, and
**Example** should still say **sample**. Check **Open queue** too:
there’s no delivery ID for the heading or button there.

Why not disable query parameters everywhere? Undo the heading change.
Set `treatQueryAsParameters` to `false` in `src/main.ts` and restart
the server again. On **Open delivery** all three reads now get
`"42"`, but you’ve also lost `ref`: **Source** is blank. That’s a
different change. Press **Ctrl+C** when you’re done.
