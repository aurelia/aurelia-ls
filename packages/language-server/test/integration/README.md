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

## What does an unrelated package cost?

Build the language server, then run the same app with and without sibling
libraries. Both commands create a fresh temporary workspace and a real Node
Worker. Neither runs npm install or opens VS Code.

```sh
pnpm --filter @aurelia-ls/language-server build
pnpm --filter @aurelia-ls/language-server measure:workspace --siblings=0
pnpm --filter @aurelia-ls/language-server measure:workspace --siblings=24 --components=24 --json
```

Compare `warm`, `ownership` and `after-highlight` first. The `workspace`
phase asks for one Aurelia project, like automatic activation. We check the
full project count last to avoid warming the other packages for the probe.

* `reads` counts synchronous Node filesystem calls in the server, including
  failed lookups. The JSON breaks these down by method. `absent` counts
  `existsSync` calls that returned false.
* `siblings` counts calls below `packages/`. `distinct` counts unique
  method/path pairs across all locations. Neither counts physical disk reads.
* `milliseconds` includes instrumentation and, for edits, the scheduled
  refresh. This is a workload comparison, not a latency gate.

The [small CI run](workspace-scale.test.ts) checks the same answers as the
larger probe. The resource inventory must stay open because one registration
cannot be resolved. A closed dependency changes type without changing size
or modification time. A missing package declaration appears, then disappears.
The server gets no watcher notifications for these disk changes.
