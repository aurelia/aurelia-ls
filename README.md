# Aurelia 2 language tools

Follow a binding from HTML into JavaScript or TypeScript, or start with a
component and find the templates that use it. The VS Code extension and
the local MCP server for coding agents share the same analyzer.

[Install the VS Code extension (0.5.5)](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2) · [Set up MCP (0.3.4)](packages/mcp/README.md#install-the-published-release) · [In your own app](#in-your-own-app)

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

Ask your agent to [find references to **`value`**](docs/agent-workflows.md#check-the-agents-findings)
on that same line. One of the results from Aurelia MCP points to this
assignment in [`Schedule.apply()`](fixtures/report-export/src/schedule.ts):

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
  binding directions inline. You can also rename across files and see
  binding errors as you edit.
- **MCP:** [Connect your client](packages/mcp/docs/providers/README.md)
  and ask your agent which callers inherit the component's default
  and which override it. The [server](packages/mcp/README.md) reads
  saved files without editing them or running your app. VS Code sees
  unsaved changes too.

If a form edits an object, [check what it writes](docs/getting-started.md#check-a-binding-in-your-own-app).
A one-way binding won't pass a replacement `address` back to the parent,
but both components can still change `address.city` on the same object.

[VS Code reference](packages/vscode/README.md) · [Extension changelog](packages/vscode/CHANGELOG.md) · [Project configuration](docs/project-configuration.md)

## Working from source

[Build the tools](docs/development.md) to try changes that aren't in the
downloads above:

- [Map component uses](docs/agent-workflows.md) with `aurelia_map` in your
  MCP client or `map` in the [CLI](packages/mcp/docs/task-comparison.md#launch).
- [Preview a rename](packages/vscode/README.md#rename) across files in VS Code.
  If a warning disappears, **Aurelia: Check Active File** tells you
  whether the editor still checks the template.
- [Compare framework versions](docs/framework-versions.md) without
  changing dependencies. See how a router upgrade can
  [break a shared link under just one parent](docs/router-migration.md#check-all-placements-before-changing-a-shared-source).

[Architecture](docs/architecture.md) · [Choosing a test](docs/testing.md) · [Changelog](CHANGELOG.md)

## License

MIT
