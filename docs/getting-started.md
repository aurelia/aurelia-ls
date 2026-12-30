# Getting started: fix the daily export

Pick Friday in **Daily dispatch** and you get Thursday's shipments.
It looks like the export is a day behind. Pick Wednesday and it's a day
ahead.

The weekly report uses the same calendar and gets the date right.
What does it do differently?

[Run the sample](#run-the-sample) · [Check a binding in your own app](#check-a-binding-in-your-own-app)

## Run the sample

Copy [`fixtures/report-export`](../fixtures/report-export) outside
the repository. If you don't have a checkout, [download the ZIP](https://github.com/aurelia/aurelia-ls/archive/refs/heads/main.zip)
and extract it first. In the copy, with Node.js 22.19 or 24, run:

```sh
npm install
npm run dev
```

Open the address Vite prints. All three calendars start on Thursday,
March 5, 2026. Reload to reset them.

## Compare the exports

Click **›** (Next day) once in each report. Both calendars show Friday.
Choose **Export daily CSV** and **Export weekly CSV**, then open the files.

- `daily.csv` lists Thursday's shipment: `2026-03-05,DS-104,Rotterdam`.
- `weekly.csv` counts three shipments in the week ending Friday: `2026-03-06,3`.

Now click **‹** twice in Daily dispatch to get to Wednesday. Export again.
It's still Rotterdam. The daily report is using the date it started with.

## Compare the bindings

Find `<date-picker>` in [`daily-report.html`](../fixtures/report-export/src/daily-report.html)
and [`weekly-report.html`](../fixtures/report-export/src/weekly-report.html).
Check where each report binds to the picker, not the input inside it.

**In VS Code**, install [Aurelia 2](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
(`AureliaEffect.aurelia-2`, version 0.8.0) and open your copy of `report-export`.
Press **F12** on `date-picker` to find its class. Go back and hover
over `value`. Look for the binding direction on the hover card.

**Prefer a coding agent?** [Install Aurelia MCP 0.5.2](../packages/mcp/README.md#install-the-published-release)
and [connect your client](../packages/mcp/docs/providers/README.md).
Ask the agent to find `date-picker` with `aurelia_map`, then use
[`aurelia_explain` on `value`](../packages/mcp/README.md#ask-about-a-binding)
in each saved template. Look for the component and **Mode here**.
[Still using 0.3.4?](agent-workflows.md#with-mcp-034)

Both tags resolve to [`SharedCalendar`](../fixtures/report-export/src/shared-calendar.ts).
Clicking an arrow changes its `value`. Does the report get the new date?

| Report | Binding | Effective mode |
| --- | --- | --- |
| Daily dispatch | `value.bind="day"` | to view |
| Weekly summary | `value.two-way="weekEnding"` | two way |

Here, **to view** means *into the calendar*. The picker gets Thursday
from `day`, but changing `value` doesn't change `day`.
[`exportDay()`](../fixtures/report-export/src/daily-report.ts) still
filters shipments by Thursday. The weekly binding also sends the new date
back to [`weekEnding`](../fixtures/report-export/src/weekly-report.ts).
That's how Friday reaches the CSV.

### How did the daily report ever work?

Nobody changed `value.bind="day"`. The team removed two lines from
[`src/daily-report.ts`](../fixtures/report-export/src/daily-report.ts):

```diff
-import { ReportCalendar } from './report-calendar';
 import template from './daily-report.html';

 @customElement({
   name: 'daily-report',
   template,
-  dependencies: [ReportCalendar],
 })
```

The daily report used to register [`ReportCalendar`](../fixtures/report-export/src/report-calendar.ts)
locally. Its `value` was two-way by default. Without that registration,
the same tag picks up `SharedCalendar` from [`main.ts`](../fixtures/report-export/src/main.ts).
That class leaves `value` at Aurelia's default for a bindable, **to view**.
`.bind` follows the selected component's default. Both bindings are valid.
With `daily-report.html` open, run **Aurelia: Check Active File**.
In MCP, give `aurelia_check` the same `workspaceRoot` and
`filePath: "src/daily-report.html"`. Both tools include the template
without flagging this binding. The TypeScript check (`npm run check`)
passes too. None of them knows which day's shipments you meant to export.

Press **Shift+F12** on `date-picker` in the daily template. Now put the
two lines back in the script. Return to the unchanged HTML and press
**Shift+F12** again. Which templates disappeared from the list?
Hover over `value` and try **F12** on the tag to see why.

Until you save the script, VS Code sees `ReportCalendar` while MCP still
sees `SharedCalendar`. Remove the two lines again and save before continuing.

## Who else uses the calendar?

You could make `SharedCalendar.value` two-way by default. Before you do,
press **Shift+F12** on `date-picker` in the daily template or ask your
agent to [find its callers](agent-workflows.md#check-the-agents-findings).
Count templates, not opening and closing tags.

The third caller, [Schedule](../fixtures/report-export/src/schedule.html),
uses `value.bind="nextRun"`. Pick Friday there. **Next run** stays on
Thursday until you click **Apply date**. That's intentional.
[`apply()`](../fixtures/report-export/src/schedule.ts)
copies the date from the picker when you confirm. A two-way default
would change the schedule while you were still browsing.

Borrow the weekly report's binding instead. In `src/daily-report.html`,
change just the picker and save:

```html
<date-picker value.two-way="day"></date-picker>
```

Check `value` again: **two way** here, still **to view** by default.

Reload and pick Friday in Daily dispatch. Export again and look for
`2026-03-06,DS-105,Utrecht`. In Schedule, pick Friday too. Check that
**Next run** stays at `2026-03-05` until you click **Apply date**, then
moves to `2026-03-06`. The sample doesn't schedule a real export.

What if the team wants new pickers to update their callers by default?
[Review that change with an agent](agent-workflows.md).

## Check a binding in your own app

Start with the value your app actually sends. Should it change as soon
as someone makes a selection, or only when they confirm it?

Find where the caller passes that value to the control. In VS Code,
press **F12** on the tag, then go back and hover over the bound attribute.
Or ask your agent for [the same lookup with MCP](../packages/mcp/README.md#ask-about-a-binding).

While you hover, VS Code may show **Name match:** or **Possible:**
in the status bar. That's a [temporary hint](../packages/vscode/README.md#hover)
from nearby code. Wait for the hover card. If the card says
**App use unconfirmed**, the editor found a declaration but couldn't
establish that the app uses it here. Check the caller's dependencies
and what the app registers at startup.

**Can you shorten `value.two-way` to `value.bind`?** Suppose a setting
chooses between the two calendars. Both can show Friday. With
`.two-way`, both send Friday back. With `.bind`, only `ReportCalendar`
does. Check the CSV under both settings before relying on a default.

If the class and binding mode look right, check what the control writes.
Does it update the bindable or just the text it displays?

For an object, try two kinds of edit. Choosing a depot might replace
`address`, while typing changes `address.city` on the very object the
caller holds. A one-way binding doesn't make a copy. For each edit, check
which city prints on the label after **Cancel** and after **Apply**.
If changes should wait for confirmation, consider editing a separate draft.

[VS Code reference](../packages/vscode/README.md) · [Build the language tools](development.md)
