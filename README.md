# Aurelia 2 language tools

Follow a binding from HTML to the JavaScript or TypeScript behind it.
In VS Code you can find references, rename a member across scripts and
templates, and see binding errors as you edit. Your coding agent can
query the same analyzer through a local MCP server.

[Install the VS Code extension (0.5.5)](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2) · [Set up MCP (0.3.4)](packages/mcp/README.md#install-the-published-release) · [Getting started](docs/getting-started.md)

## Friday on screen, Thursday in the CSV

The [daily dispatch report](docs/getting-started.md#run-the-sample) now
uses the same calendar as the weekly summary. Pick Friday in each and
open the two CSV files. The weekly summary ends on Friday. The daily
report lists Thursday's shipment to Rotterdam instead of Friday's to Utrecht.

The change that broke the daily report didn't touch its HTML:

```html
<date-picker value.bind="day"></date-picker>
```

In VS Code, open [daily-report.html](fixtures/report-export/src/daily-report.html)
in the sample project. Press **F12** on `date-picker` to find the component.
Hover over `value` to see the binding mode. Both answers changed when the
report stopped registering its own calendar.

| Daily report | F12 on the tag | Effective mode on `value` |
| --- | --- | --- |
| Before | [ReportCalendar](fixtures/report-export/src/report-calendar.ts) | two way (bindable default) |
| Now | [SharedCalendar](fixtures/report-export/src/shared-calendar.ts) | to view (framework fallback) |

The daily report still sets the calendar to Thursday. Picking Friday
changes the calendar's `value`, but the binding no longer writes that
choice back to `day`. That's the date the [exporter](fixtures/report-export/src/daily-report.ts) reads.

You could fix this in the daily report or change the default in the
shared calendar. Both give you the right CSV. [Which fix would you ship?](docs/getting-started.md)

## What else would change?

Before you change a component in your own app, find out which screens
rely on its defaults:

- **In VS Code**, press **Shift+F12** on the tag to find references.
  Turn on `aurelia.inlayHints.bindingMode` to see which way `.bind` works
  as you read the templates.
- **With a coding agent**, [connect your MCP client](packages/mcp/docs/providers/README.md)
  and [review the proposed change](docs/agent-workflows.md). For each use it finds,
  the agent can check the component and binding mode with Aurelia MCP.

The [MCP server](packages/mcp/README.md) reads saved files without editing
them or running your app. VS Code sees unsaved edits too. If the two
disagree about a saved template, check for an unsaved change to a
component's registration.

[VS Code reference](packages/vscode/README.md) · [Extension changelog](packages/vscode/CHANGELOG.md) · [Project configuration](docs/project-configuration.md)

## Working from source

[Build the tools](docs/development.md) to try changes that aren't in the
downloads above:

- [Trace a component across screens](docs/agent-workflows.md) with
  `aurelia_map` in an MCP client or `map` in the [new CLI](packages/mcp/docs/task-comparison.md#launch).
- In VS Code, [preview a rename](packages/vscode/README.md#rename) before
  applying it. If an error disappears, **Aurelia: Check Active File**
  tells you whether the editor still checks the template.
- [Compare framework versions](docs/framework-versions.md) without
  changing dependencies. See how a router change could
  [break a shared link under just one parent](docs/router-migration.md#check-all-placements-before-changing-a-shared-source).

[Architecture](docs/architecture.md) · [Choosing a test](docs/testing.md) · [Changelog](CHANGELOG.md)

## License

MIT
