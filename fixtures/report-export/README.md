# Dispatch reports

A small Aurelia 2 app for the [daily export investigation](../../docs/getting-started.md).
It starts **after** the daily report switched to the shared calendar.
The wrong date in the daily CSV is intentional. The previous calendar is
still in [the source](src/report-calendar.ts) for comparison.

Copy this directory outside the language tools workspace. In the copy,
with Node.js 22.19 or 24, run:

```sh
npm install
npm run dev
```

Open the address Vite prints. All three calendars start on Thursday,
5 March 2026. Pick Friday in both reports and open the exported files.
For the sample data, Thursday's shipment goes to Rotterdam and Friday's
to Utrecht.

`npm run check` checks TypeScript. `npm run build` also builds the app.
Neither runs an export. No backend is needed; reloading resets the dates.
