# Aurelia 2 language tools

Follow a binding from HTML into JavaScript or TypeScript, or start with a
component and find the templates that use it. The VS Code extension and
the local MCP server for coding agents share the same analyzer.

[Install the VS Code extension (0.8.0)](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2) · [Set up MCP (0.5.2)](packages/mcp/README.md#install-the-published-release) · [Try the CLI](packages/mcp/README.md#try-the-cli) · [What’s new](CHANGELOG.md)

## In your own app

- **VS Code:** On a custom element tag, press **F12** to open its class
  or **Shift+F12** to find its uses. Hover over a bound attribute to see
  which way the value flows. If you see **Name match:** or **Possible:**
  first, that's a [temporary preview](packages/vscode/README.md#hover)
  from nearby code.
- **MCP:** [Connect your client](packages/mcp/docs/providers/README.md)
  and ask your agent to [trace a binding](packages/mcp/README.md#ask-about-a-binding).
  Find the tag with `aurelia_map`. On the bound attribute, `aurelia_explain`
  can tell you whether the caller inherits the default binding mode
  or overrides it.

VS Code sees unsaved edits. The [MCP server](packages/mcp/README.md) and
CLI read saved files without editing them or running your app.

If you use VS Code and MCP, **update both**. Each checks renames
independently. An older version can miss [a second app that uses the
same template](packages/mcp/README.md#check-a-rename).

[Check a binding in your app](docs/getting-started.md#check-a-binding-in-your-own-app) · [Preview a rename](packages/vscode/README.md#rename) · [Compare diagnostics across saves](packages/mcp/docs/task-comparison.md#compare-saved-checks)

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

## What does the form write?

Why does Save see a new selection when the form still says **Up to date**?
Run **Aurelia: Inspect Binding** on `checked.bind` or ask your agent to
use `aurelia_explain` there. A checkbox can [add an item to the existing
array](packages/vscode/README.md#what-changes-when-i-check-the-box) without
calling the setter that marks the form dirty.

On a routed page, the heading and the button can [use different IDs
from the same link](docs/delivery-review.md). Trace the ID in the heading
with **Aurelia: Inspect Routing Context** or [ask your agent](packages/mcp/README.md#which-record-will-the-button-update)
to compare it with the one the button uses.

## Before you upgrade

[Check which packages your app uses](docs/framework-versions.md#which-version-is-the-app-using)
and [compare with another release](docs/framework-versions.md#compare-before-you-upgrade)
without installing it. Run **Aurelia: Review Framework Version** in VS Code
or use `aurelia_framework` and `aurelia_migration` in MCP.

[Compare an RC with the Aurelia 2.0 candidate](docs/freeze-upgrades.md)
to see how one click can queue two shipping labels. The candidate at
`5e3888dfe6` is **unreleased**. You can compare it with your current
app without switching the rules the editor uses.

[Upgrading between RCs](docs/rc-upgrades.md#choose-checks-for-your-app) · [Check a shared link under each parent](docs/routing-context.md#one-link-under-two-parents) · [Review a router migration](packages/vscode/README.md#review-a-router-migration)

[VS Code reference](packages/vscode/README.md) · [Extension changelog](packages/vscode/CHANGELOG.md) · [Project configuration](docs/project-configuration.md)

## Working from source

The [language server](packages/language-server) connects VS Code to the
[semantic runtime](packages/semantic-runtime/README.md) shared with MCP
and the CLI.

[Build the tools](docs/development.md) · [Architecture](docs/architecture.md) · [Choosing a test](docs/testing.md)

## License

MIT
