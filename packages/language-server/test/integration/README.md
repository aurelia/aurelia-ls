# Stdio diagnostics in integration tests

`startServer` launches the existing `packages/language-server/out/main.js` over stdio unless the caller
supplies `AURELIA_LS_TEST_SERVER`. These tests do not start an editor. Keep three observations separate:

- **Server signal:** pass `observeDiagnosticRefreshes()` as `initialize`'s `diagnostics` option. Capture
  `events.length` before an edit and await `waitForRefreshAfter(cursor)` **before** any new pull, hover,
  ownership lookup or focus change if the question is whether the server initiated refresh. This only
  records analysis notifications and acknowledges refresh requests. A pending refresh is not a report.
- **Active request:** `await server.pullDiagnostics(uri)` issues one fresh Aurelia document request and
  returns the checked items of a full reply. Only an actual empty array counts as a zero-item result.
  Missing rows, malformed reports, unrequested reuse, errors, timeouts and server exit do not. Don't poll
  until a desired result appears: a later request can itself trigger analysis and hide the first answer.
- **Installed UI:** these checks cannot prove that a client accepted or displayed a report. That needs
  [Extension Host evidence](../../../vscode/test/README.md) tied to the URI and editor state.

For result-ID histories use `server.pullDiagnosticReport(uri)` and then
`server.pullDiagnosticReport(uri, previous.resultId)`. Unlike a one-shot query, these cycles need a
non-empty ID. The harness binds the previous full reply to this connection and exact URI. A matching
`unchanged` result has `retainedItems` from that reply, **not** a new `items` array. Use the same API
throughout a cycle; a fresh row-only pull starts over. When testing invalidation, explicitly require
a new **full** reply. Only tests opting into `{ retrigger: true }` retry an explicit
`ServerCancelled` with `data.retriggerRequest === true`, never an unwanted but successful result.

See [wire fault controls](diagnostic-pulls.test.ts), [a real edit → reuse → repair](diagnostic-pull-lifecycle.test.ts)
and [membership vs. removal](diagnostics-uri-lifecycle.test.ts). Assert a positive marker and exact range
where possible. A valid empty reply can also mean no unique owner. Hold the source and an independent
marker fixed when proving that a specific diagnostic was withdrawn.
