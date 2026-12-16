# Aurelia 2 language tools

Follow a binding from HTML to the JavaScript or TypeScript behind it.
In VS Code you can find references, rename a member across scripts and
templates, and see binding errors as you edit. Your coding agent can
query the same analyzer through a local MCP server.

[Install the VS Code extension (0.5.5)](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2) · [Set up MCP (0.3.4)](packages/mcp/README.md#install-the-published-release) · [Getting started](docs/getting-started.md)

## What does `display-label` refer to?

In [the catalog template](fixtures/hello-world/src/my-app.html), two
bindings called `display-label` point to properties named `labelText`
in different classes.

```html
<section
  display-hint="display-label.bind: preview.name; tone.bind: preview.tone">
  …
</section>
<product-card display-label.bind="item.name"></product-card>
```

[Review a one-line change to the card](docs/getting-started.md). In VS Code, hover
over each `display-label` in `src/my-app.html`. Or [ask your agent](packages/mcp/README.md#ask-about-a-binding)
to find the declaration behind each binding with Aurelia MCP.

| In the template | Maps to | In the app |
| --- | --- | --- |
| Inside `display-hint` | [`DisplayHint.labelText`](fixtures/hello-world/src/attributes/display-hint.ts) | The preview's tooltip: **Blue kettle (fresh)** |
| On `<product-card>` | [`ProductCard.labelText`](fixtures/hello-world/src/components/product-card.ts) | The [card heading](fixtures/hello-world/src/components/product-card.html): **Blue kettle** |

On `<product-card>`, the hover also shows **Effective mode: to view**.
`item.name` supplies `labelText`. If the card assigns a new string to
`labelText`, the change stops there. The same `.bind` can work both ways
on a component that declares a two-way default.

## Ask your coding agent

[Connect your MCP client](packages/mcp/docs/providers/README.md)
and try a question like this with a file and field from your app:

> The account picker in `src/invoice.html` shows the new account, but
> saving the invoice still uses the old one. Use the Aurelia MCP server
> to inspect `selected.bind="billedTo"` on `<account-picker>`. Can the
> picker update `billedTo` through this binding? Show me the declaration
> and the effective mode before suggesting a fix.

The [MCP server](packages/mcp/README.md) reads saved files without editing
them or running the app. VS Code sees unsaved edits too. If the two disagree
about a saved template, check for unsaved changes in its component class.

## Find a component in VS Code

Open your app folder and type `<` in a template to see element completions.
If a component you use elsewhere is missing, keep the template active
and open **Aurelia Resources** in Explorer. If you see the component
there, right-click it and choose **Explain Availability in Active Template**.

[VS Code reference](packages/vscode/README.md) · [Extension changelog](packages/vscode/CHANGELOG.md) · [Project configuration](docs/project-configuration.md)

## Working from source

[Build the tools](docs/development.md) to try changes that aren't in the
downloads above:

- In VS Code, [preview a rename](packages/vscode/README.md#rename) before
  applying it. If an error disappears, **Aurelia: Check Active File**
  tells you whether the editor still checks the template.
- [Trace a component across screens](docs/agent-workflows.md) with
  `aurelia_map` in an MCP client or `map` in the [new CLI](packages/mcp/docs/task-comparison.md#launch).
- [Review a framework upgrade](docs/framework-versions.md) without
  changing your app's dependencies.

[Architecture](docs/architecture.md) · [Choosing a test](docs/testing.md) · [Changelog](CHANGELOG.md)

## License

MIT
