# Aurelia 2 language tools

Follow a binding from HTML into JavaScript or TypeScript, or start with a
component and find the templates that use it. The VS Code extension and
the local MCP server for coding agents share the same analyzer.

[Install the VS Code extension (0.6.0)](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2) · [Set up MCP (0.4.0)](packages/mcp/README.md#install-the-published-release) · [In your own app](#in-your-own-app)

## Friday on screen, Thursday in the CSV

In the [sample app](docs/getting-started.md), you move the calendar
from Thursday to Friday. The daily report still exports Thursday's shipments.

You could make the binding two-way in the report or make two-way the
default on the shared calendar. Both fixes produce identical CSVs. The
difference shows up in **Schedule**, before anyone clicks **Apply date**.

The bug appeared when the report [stopped registering its own calendar](docs/getting-started.md#how-did-the-daily-report-ever-work).
Its [template](fixtures/report-export/src/daily-report.html) didn't change:

```html
<date-picker value.bind="day"></date-picker>
```

A text search for `date-picker` finds the same three templates before
and after that edit. Here's what VS Code finds on the unchanged line:

| In `daily-report.html` | With the local registration | Without it (the sample) |
| --- | --- | --- |
| **F12** on `date-picker` | [ReportCalendar](fixtures/report-export/src/report-calendar.ts) | [SharedCalendar](fixtures/report-export/src/shared-calendar.ts) |
| Hover over `value` | Two way | To view |
| **Shift+F12** on `date-picker` | One template | Three templates, including [Schedule](fixtures/report-export/src/schedule.html) |

The shared calendar takes its starting date from `day`. Picking Friday
changes the calendar's `value`, but the [exporter](fixtures/report-export/src/daily-report.ts)
still reads Thursday from `day`.

Ask your agent to find `date-picker` with `aurelia_map`. Then
[look up references to **`value`**](docs/agent-workflows.md#check-the-agents-findings)
on that same line using `aurelia_rename` without `newName`.
One leads to [`Schedule.apply()`](fixtures/report-export/src/schedule.ts):

```ts
this.nextRun = this.picker.value;
```

Schedule uses `value.bind="nextRun"`. With a two-way default, browsing
to Friday changes **Next run** immediately. Fix just the report and
Schedule waits for confirmation. A test that checks the date only after
clicking **Apply date** passes either way.

[Fix the daily report](docs/getting-started.md) · [Review the proposed default with an agent](docs/agent-workflows.md)

## In your own app

- **VS Code:** Press **Shift+F12** on a tag and hover over the bound
  attribute at each use. Turn on `aurelia.inlayHints.bindingMode` to see
  binding directions inline. Before renaming a property across files,
  [preview the edits](packages/vscode/README.md#rename). If a warning
  disappears, run **Aurelia: Check Active File** to see whether the
  editor still checks the template.
- **MCP:** [Connect your client](packages/mcp/docs/providers/README.md)
  and use `aurelia_explain` to check which callers inherit the default
  and which override it. You can also [use the CLI](packages/mcp/README.md#try-the-cli).
  The [server](packages/mcp/README.md) reads
  saved files without editing them or running your app. VS Code sees
  unsaved changes too.

If a form edits an object, [check what it writes](docs/getting-started.md#check-a-binding-in-your-own-app).
A one-way binding won't pass a replacement `address` back to the parent,
but both components can still change `address.city` on the same object.

[VS Code reference](packages/vscode/README.md) · [Extension changelog](packages/vscode/CHANGELOG.md) · [Project configuration](docs/project-configuration.md)

## Before you upgrade

[Compare framework versions](docs/framework-versions.md) without
changing the app's dependencies. Run **Aurelia: Review Framework Version**
in VS Code or use `aurelia_framework` and `aurelia_migration` in MCP.
A [router comparison](docs/router-migration.md#check-all-placements-before-changing-a-shared-source)
can show why a shared link would break under just one parent.

## Working from source

[Build the tools](docs/development.md) · [Architecture](docs/architecture.md) · [Choosing a test](docs/testing.md) · [Changelog](CHANGELOG.md)

## License

MIT
