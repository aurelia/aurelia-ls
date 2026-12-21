# Aurelia 2 language tools

Follow a binding from HTML into JavaScript or TypeScript, or start with a
component and find the templates that use it. The VS Code extension and
the local MCP server for coding agents share the same analyzer.

[Install the VS Code extension (0.6.0)](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2) · [Set up MCP (0.4.0)](packages/mcp/README.md#install-the-published-release) · [Try the CLI](packages/mcp/README.md#try-the-cli) · [What’s new](CHANGELOG.md)

## In your own app

- **VS Code:** On a custom element tag, press **F12** to open its class
  or **Shift+F12** to find its uses. Hover over a bound attribute to see
  which way the value flows.
- **MCP:** [Connect your client](packages/mcp/docs/providers/README.md)
  and ask your agent to [trace a binding](packages/mcp/README.md#ask-about-a-binding).
  `aurelia_map` shows which class each tag uses. `aurelia_explain` tells
  you whether the caller inherits the default binding mode or overrides it.

VS Code sees unsaved edits. The [MCP server](packages/mcp/README.md) and
CLI read saved files without editing them or running your app.

[Check a component binding](docs/getting-started.md#check-a-binding-in-your-own-app) · [What does a checkbox save?](packages/vscode/README.md#what-changes-when-i-check-the-box) · [Preview a rename](packages/vscode/README.md#rename) · [Did I fix it?](packages/vscode/README.md#did-i-fix-it) · [Compare diagnostics across saves](packages/mcp/docs/task-comparison.md#compare-saved-checks)

## Which templates use this component?

Two templates can use the same tag for different components. In the
sample app, the daily report switched to the shared date picker when it
[dropped a local registration](docs/getting-started.md#how-did-the-daily-report-ever-work).
Its [HTML](fixtures/report-export/src/daily-report.html) didn't change:

```html
<date-picker value.bind="day"></date-picker>
```

A text search still finds `date-picker` in the same three templates.
Here’s what the tools find on that line:

| At this tag | Before → now |
| --- | --- |
| Component | [ReportCalendar](fixtures/report-export/src/report-calendar.ts) → [SharedCalendar](fixtures/report-export/src/shared-calendar.ts) |
| Templates using that component | One → three |
| Binding mode for `value` | Two way → to view |

The picker shows the date you choose, but it no longer updates `day`.
The report exports the old date.

[Fix the report in the sample app](docs/getting-started.md) · [Review a change to the shared default with an agent](docs/agent-workflows.md)

## Before you upgrade

[Check which packages your app uses](docs/framework-versions.md#which-version-is-the-app-using)
and [compare with another release](docs/framework-versions.md#compare-before-you-upgrade)
without installing it. Run **Aurelia: Review Framework Version** in VS Code
or use `aurelia_framework` and `aurelia_migration` in MCP.

[Upgrading between RCs](docs/rc-upgrades.md#choose-checks-for-your-app) · [Check a shared link against the historical router proposal](docs/router-migration.md#check-all-placements-before-changing-a-shared-source)

Working from source? [Compare an RC with the Aurelia 2.0 candidate](docs/freeze-upgrades.md)
and see how one click can queue two shipping labels.

[VS Code reference](packages/vscode/README.md) · [Extension changelog](packages/vscode/CHANGELOG.md) · [Project configuration](docs/project-configuration.md)

## Working from source

Follow a link from [where the router starts looking](docs/routing-context.md)
to [which `id` the page reads](docs/routing-context.md#which-id-does-the-page-read).
In the [Review queue](docs/delivery-review.md), trace the number in a
heading and the ID that **Mark reviewed** writes. Try it without
upgrading Aurelia.

The [language server](packages/language-server) connects VS Code to the
[semantic runtime](packages/semantic-runtime/README.md) shared with MCP
and the CLI.

[Build the tools](docs/development.md) · [Architecture](docs/architecture.md) · [Choosing a test](docs/testing.md)

## License

MIT
