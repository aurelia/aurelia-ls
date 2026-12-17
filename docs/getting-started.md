# Getting started: fix the daily export

**Daily dispatch** has a new calendar. You pick Friday and still get
Thursday's shipments. You could fix this in the calendar or in the
report. Both fixes give you the right CSV. Which would you keep?

[Run the sample](#run-the-sample) or
[check a binding in your own app](#compare-the-bindings).

## Compare the exports

Both reports start on Thursday, 5 March 2026. Click **›** (Next day)
once in **Daily dispatch** and once in **Weekly summary** to pick Friday,
6 March. Choose **Export daily CSV** and **Export weekly CSV**. Open both
files.

- `daily.csv` lists Thursday's shipment: `2026-03-05,DS-104,Rotterdam`.
- `weekly.csv` counts three shipments in the week ending Friday: `2026-03-06,3`.

## Compare the bindings

**In VS Code**, install [Aurelia 2](https://marketplace.visualstudio.com/items?itemName=AureliaEffect.aurelia-2)
(`AureliaEffect.aurelia-2`) and open your copy of the `report-export`
folder. In each template, press **F12** on the custom element's tag
(`date-picker` here) to find the component. Go back and hover over the
attribute name (`value`) to see which way the binding works at that use.

**Prefer a coding agent?** [Install Aurelia MCP 0.3.4](../packages/mcp/README.md#install-the-published-release)
and [connect your client](../packages/mcp/docs/providers/README.md).
Ask the agent to find the uses of `date-picker` and look up the component
and binding mode at each one with `aurelia_app_query`. See [the binding
lookup](../packages/mcp/README.md#ask-about-a-binding). The server reads
saved files. It doesn't run the app.

Both reports use [`SharedCalendar`](../fixtures/report-export/src/shared-calendar.ts).
Compare their bindings:

| Template | On `<date-picker>` | Effective mode |
| --- | --- | --- |
| [`src/daily-report.html`](../fixtures/report-export/src/daily-report.html) | `value.bind="day"` | to view |
| [`src/weekly-report.html`](../fixtures/report-export/src/weekly-report.html) | `value.two-way="weekEnding"` | two way |

In Daily dispatch, **to view** means the calendar gets Thursday from
`day`. Picking Friday changes the calendar's `value`, but `day` stays
Thursday. That's the date [`exportDay()`](../fixtures/report-export/src/daily-report.ts)
uses to filter shipments. In Weekly summary, **two way** sends Friday
back to `weekEnding`.

### How did the daily report ever work?

Its HTML hasn't changed. Here's what the team removed from
[`src/daily-report.ts`](../fixtures/report-export/src/daily-report.ts):

```diff
-import { ReportCalendar } from './report-calendar';

 @customElement({
   name: 'daily-report',
   template,
-  dependencies: [ReportCalendar],
 })
```

`value.bind` uses the component's default for `value`.
[`ReportCalendar`](../fixtures/report-export/src/report-calendar.ts)
specified two-way. Without that local registration, the same tag now
picks up the calendar registered in [`src/main.ts`](../fixtures/report-export/src/main.ts).
It takes Aurelia's default for a bindable, **to view**. Both bindings
are valid. You can run `npm run check` and get a clean TypeScript check
even while the report exports the wrong shipment.

To see the old behavior in the editor, put the two removed lines back
without saving. Try **F12** and hover again in the unchanged HTML.
VS Code now sees `ReportCalendar`; a tool reading the saved project
still sees `SharedCalendar`. Undo those two additions before continuing.

## Who else uses the calendar?

Press **Shift+F12** on `date-picker` in the daily report or check your
agent's list. Count **templates**, not matches. VS Code can list both the
opening and closing tags as well as the declaration. Alongside the two
reports you'll find [`src/schedule.html`](../fixtures/report-export/src/schedule.html).

Click **›** in **Schedule**. The calendar shows Friday, but **Next run**
stays on Thursday until you click **Apply date**.

Check `value.bind="nextRun"`. It's **to view** too. Here that's deliberate:
[`apply()`](../fixtures/report-export/src/schedule.ts) copies the date
from the picker when you confirm. Making the shared calendar two-way
by default would change `nextRun` as soon as you browsed to Friday.

Instead, follow the weekly report's example. Change just the daily
binding in `src/daily-report.html` and save:

```html
<date-picker value.two-way="day"></date-picker>
```

Check `value` again. The effective mode is now **two way** even though
the default is still **to view**.

Reload the page, pick Friday in Daily dispatch and export again. Look
for `2026-03-06,DS-105,Utrecht` in the new CSV. In Schedule, check that
**Next run** stays on Thursday while you browse Friday, then moves to
Friday when you click **Apply date**.

## Run the sample

If you don't have this repository, [download the ZIP](https://github.com/aurelia/aurelia-ls/archive/refs/heads/main.zip)
and extract it. Copy [`fixtures/report-export`](../fixtures/report-export)
outside the repository. In the copy, with Node.js 22.19 or 24, run:

```sh
npm install
npm run dev
```

Open the local address the server prints and [compare the exports](#compare-the-exports).
The sample runs in your browser. **Apply date** updates the displayed
schedule for this session; it doesn't schedule a real export.

[Review the change with an agent](agent-workflows.md) · [VS Code reference](../packages/vscode/README.md) · [Build the language tools](development.md)
