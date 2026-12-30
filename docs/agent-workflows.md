# Reviewing a shared default with a coding agent

The [dispatch app](getting-started.md#run-the-sample) uses one date picker
in two reports and a schedule. The team wants it to send the selected date
back to the caller by default. Here's the proposed change to
[`src/shared-calendar.ts`](../fixtures/report-export/src/shared-calendar.ts):

```diff
-import { bindable, customElement } from 'aurelia';
+import { BindingMode, bindable, customElement } from 'aurelia';
 import template from './shared-calendar.html';

 @customElement({ name: 'date-picker', template })
 export class SharedCalendar {
-  @bindable value = '';
+  @bindable({ mode: BindingMode.twoWay }) value = '';
```

Suppose your agent checks the proposed branch and reports,
**“All three callers use two-way binding.”** That's correct.
Which of them *started* using two-way binding because of this patch?

## Which callers depend on the default?

Have the agent [find the callers](#check-the-agents-findings). For
each use, ask which class the tag selects, who chose two-way binding
and what the caller does with the date.

Compare these two results for `value` on the proposed branch:

```text
Weekly summary   Mode here: twoWay (explicit-command)
Schedule         Mode here: twoWay (bindable-default)
```

[Weekly summary](../fixtures/report-export/src/weekly-report.html)
already says `value.two-way="weekEnding"`. It would work the same way
even if you reverted the patch. [Schedule](../fixtures/report-export/src/schedule.html)
says `value.bind="nextRun"`. It inherits the new default.

What about [Daily dispatch](../fixtures/report-export/src/daily-report.html)?
In the original sample, `value.bind="day"` inherits the new default
and Friday's shipment finally makes it into Friday's CSV.
If you [already fixed the caller](getting-started.md#who-else-uses-the-calendar)
with `value.two-way`, the **only** behavior this patch changes is Schedule.

Why insist on the class name? The [old daily report](getting-started.md#how-did-the-daily-report-ever-work)
would also give you `twoWay (bindable-default)`. But that default came
from `ReportCalendar`. This patch doesn't touch it.

## Would you merge it?

Both CSVs look right. In Schedule, pick Friday, click **Apply date**
and check **Next run**. That looks right too.

Browse back to Wednesday and **don't click Apply**. With the patch,
**Next run** has already moved to Wednesday. The binding did the job
of the [Apply button](../fixtures/report-export/src/schedule.ts).

If the job was to fix one export, keep the change in the daily report.
If the team wants two-way binding as the default for *future* pickers,
ask for one more edit in `src/schedule.html`:

```html
<date-picker value.to-view="nextRun" component.ref="picker"></date-picker>
```

Now Schedule sends `nextRun` into the picker. Keeping `component.ref`
lets `apply()` read the selection when you confirm. Reload, apply Friday
and browse back to Wednesday. This time **Next run** should stay on
Friday until you click Apply again.

Both designs can pass that test. The decision is what the next developer
should get when they write `<date-picker value.bind="day">`.

## Check the agent's findings

In [your copy of the sample](getting-started.md#run-the-sample), keep
any fix you made to the daily report. MCP reads saved files. Check them
as they are, then with the patch to `shared-calendar.ts`, then with the
extra edit to Schedule. Use the browser to check the downloads and
when **Next run** changes.

### With the default tasks

After [installing MCP 0.5.2](../packages/mcp/README.md#install-the-published-release),
give the agent the absolute path to the sample as `workspaceRoot`.
Use the copy you actually edited.

1. Ask for `aurelia_map` with `query: "date-picker"`. Of the five matches,
   three are uses. The other two are declarations. Check which class
   each `Use` line points to. In the sample, all three select
   `SharedCalendar`. If Daily selects `ReportCalendar` instead, check
   whether you restored the local registration.
2. On `value` in the daily report, ask for **references**. Call
   `aurelia_rename` **without** `newName`, using these arguments:

   ```json
   {
     "workspaceRoot": "/work/report-export",
     "filePath": "src/daily-report.html",
     "line": 3,
     "character": 16
   }
   ```

   Follow `nextCall` in the same session until there are no more pages.
   Check the caller in [`src/schedule.ts`](../fixtures/report-export/src/schedule.ts).
   That's where `apply()` reads `this.picker.value`. A list that stops
   at the HTML bindings misses the code that commits the date.
3. Give `aurelia_explain` the original arguments above to check the mode.
   Repeat for `src/weekly-report.html` and `src/schedule.html`.
   The position is the same in all three files. Lines and characters
   start at zero.

In Schedule, **Mode here** goes from `toView` to `twoWay` with the shared
change, then back to `toView` when you make the exception explicit.

### From the terminal

The [installed CLI](../packages/mcp/README.md#try-the-cli) can answer the
same questions. From the sample directory with a local installation:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js map --query date-picker
node ./node_modules/@aurelia-ls/mcp/au-query.js explain --filePath src/schedule.html --line 3 --character 16
```

For references, start `node ./node_modules/@aurelia-ls/mcp/au-query.js --jsonl`
and send this line:

```json
{"name":"rename","arguments":{"filePath":"src/daily-report.html","line":3,"character":16}}
```

While the reply includes `value.value.nextCall`, send that entire
object as one line in the same session.

### With MCP 0.3.4

Use this route if your client lists `aurelia_app_query`, including
[expert mode on 0.5.2](../packages/mcp/docs/task-comparison.md#switching-clients).
Give that tool the following arguments for the **tag name**. Replace
the root with your absolute path. Line and character start at zero.

```json
{
  "workspaceRoot": "/work/report-export",
  "queryKind": "template-references",
  "cursor": { "filePath": "src/daily-report.html", "line": 3, "character": 5 }
}
```

The full structured result has six locations: opening and closing tags
in three templates. The text summary can omit locations. If the full
list has only two, check whether you restored the daily report's local
registration. You may be looking at references to `ReportCalendar`.

With the shared calendar selected, change just `character` to `16`.
Now you get references to **`value`**. One takes you to `this.picker.value`
in [`Schedule.apply()`](../fixtures/report-export/src/schedule.ts).

To see the mode, keep the cursor on `value` and change `queryKind` to
[`template-cursor-info`](../packages/mcp/README.md#using-the-query-tools).
Repeat at the same position in `src/weekly-report.html` and `src/schedule.html`.
Look for the reason after `via`. The structured result's `selectedDefinition`
identifies the class. If your client only shows text, verify the callers
and their registrations in the source or use **F12** on each tag in VS Code.

[CLI and MCP reference](../packages/mcp/docs/task-comparison.md#calls) · [Project instructions for agents](../packages/mcp/docs/ai-authoring.md) · [Comparing saved checks](../packages/mcp/docs/task-comparison.md#compare-saved-checks)
