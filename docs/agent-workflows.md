# Reviewing a shared component with a coding agent

> There's a proposed fix for the daily export: make `SharedCalendar.value`
> two-way by default. Which screens would behave differently on this
> branch? Would you merge it?

Try this review on the [dispatch reports](getting-started.md#run-the-sample).
If you've already fixed the daily report in Getting Started, keep your
edit. It changes the answer.

## Who else uses this component?

Save the files you want the agent to review. Start with the tools your
client already has:

- **MCP 0.3.4:** Search for `date-picker` and use the [binding lookup](../packages/mcp/README.md#ask-about-a-binding)
  on each use. Search gives you candidates. A tag can resolve to a different
  class elsewhere, and an alias can hide a use from a text search.
- **[Source build](../packages/mcp/README.md#develop-from-source):** Use
  `aurelia_map` to look up `date-picker` in the app and `aurelia_explain`
  on `value` in each template. If your client doesn't offer both tools,
  you can [check from a terminal](#check-the-agents-findings).

In the sample, the map returns **five matches**. Two are component declarations:
[`ReportCalendar`](../fixtures/report-export/src/report-calendar.ts) and
[`SharedCalendar`](../fixtures/report-export/src/shared-calendar.ts).
The three uses all point to `SharedCalendar`.

That gives you three callers to check. How many would behave differently?
For each binding, follow the date into the code that uses it.

| Caller | In the original sample | If the default changed |
| --- | --- | --- |
| [Daily dispatch](../fixtures/report-export/src/daily-report.html) | `value.bind="day"` | Picking Friday updates `day`. The CSV finally lists Friday's shipment. |
| [Weekly summary](../fixtures/report-export/src/weekly-report.html) | `value.two-way="weekEnding"` | No change. The report already asks for two-way binding. |
| [Schedule](../fixtures/report-export/src/schedule.html) | `value.bind="nextRun"` | Picking Friday updates `nextRun` before you click **Apply date**. |

If you already have `value.two-way="day"` in the daily report, only
Schedule would change. Keep the fix in the daily template and leave the
shared calendar alone.

## What would convince you?

We tried both patches separately: changing the shared default and
changing just the daily binding. With Friday selected, we got the same
rows in both CSV files. Even **Next run** showed Friday after we
clicked **Apply date** in both versions.

Ask for one more observation. What date did **Next run** show *before*
the click? With the local fix it was still Thursday. With the shared
change it was already Friday. The [Apply button](../fixtures/report-export/src/schedule.ts)
had nothing left to do.

Give an agent the behavior you want to preserve, even on a screen
outside the original bug report. A clean template check won't tell it
that changing the schedule requires confirmation.

## Check the agent's findings

The MCP server reads saved files. To check a download or the moment
the schedule changes, run the app separately.

To repeat the agent's lookups without an MCP client, use the CLI built
from source. From the language tools checkout, replace `/work/report-export`
with the path to the copy the agent reviewed. Quote the path if it contains spaces.

```sh
node packages/mcp/out/query.js map --workspaceRoot /work/report-export --query date-picker
node packages/mcp/out/query.js explain --workspaceRoot /work/report-export --filePath src/schedule.html --line 3 --character 16
```

In the map, look for the three lines starting with `Use`. In the second
result, look for `Mode here: toView`. Try `src/weekly-report.html` at
the same position. The component is the same, but the mode is `twoWay`.
Line and character count from zero.

[CLI and MCP reference](../packages/mcp/docs/task-comparison.md#calls) · [Project instructions for agents](../packages/mcp/docs/ai-authoring.md) · [Comparing saved checks](../packages/mcp/docs/task-comparison.md#compare-saved-checks) · [Router migration](router-migration.md)
