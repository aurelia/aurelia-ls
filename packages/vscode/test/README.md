# VS Code Tests

Goal: keep the VS Code client tests aligned with concrete product owners:
workspace sessions, the typed LSP facade, feature-owned contributions, and
native VS Code presentation primitives.

Structure:
- `core/`: workspace/session ownership, protocol routing, lifecycle, and logging units
- `features/`: feature modules and command flows
- `integration/`: Vitest activation with stubs and bundled server smoke
- `extension-host/`: opt-in VS Code Extension Development Host reliability tests
- `helpers/`: VS Code API stubs and test utilities

Guidelines:
- Tests import compiled output (`packages/vscode/out`) to match runtime shape;
  use the root `test:vscode` scripts, which build that output first.
- Custom protocol calls go through the typed `ctx.lsp` facade. Long-lived
  presenters own their own latest-wins sequencing rather than a generic query
  cache.
- Product contributions register once for the extension lifetime. Session
  changes update their request-time ownership and visible state; they do not
  dispose and recreate commands, providers, or views.
- Avoid real filesystem/network; use stubs.
- [Activation](integration/activation.test.ts) exercises the real client application
  with a stub VS Code API and language client. This is not a host launch.
  Use the [test selection guide](../../../docs/testing.md) to choose the next layer.
- Extension-host reliability tests launch real VS Code against a disposable
  multi-root workspace containing `fixtures/hello-world` and an unowned plain
  TypeScript project. `pnpm test:vscode:extension-host` serially launches three
  fresh current-stable processes under the shipping Worker transport: Worker
  lifecycle, rename/reliability, and product/support. Its explicit `:worker` and
  `:current-stable` entry points are aliases. Use
  `pnpm test:vscode:extension-host:minimum` for the same three shards on the
  exact declared floor, VS Code 1.91.0. Use
  `pnpm test:vscode:extension-host:ipc` only for the focused current-stable
  product/support control. Every process reports and asserts its actual VS Code
  version, selected transport, and shard before loading the journey.
  CI runs the current-stable and minimum Worker lanes in parallel. Release
  acceptance first packages one exact VSIX, then runs those same lanes in
  parallel with `--installed-vsix`: the artifact is installed once per lane,
  the inert test driver is the only development extension, and the installed
  product inventory and receipt are revalidated after every shard.
  The automated attribute-explanation journey proves the exact invoked Quick
  Fix, hidden command, and production `showInformationMessage` request with
  `{ modal: true }`, including the engine-owned title and uncertainty, and
  records a bounded button count. VS Code's Extension Host test environment
  deliberately refuses modal DialogService rendering and leaves the extension
  API request pending until host teardown, so this lane does not claim visible
  rendering, focus, close, or command settlement. Those UI facts require a
  separate non-test Development Host manual receipt; the product contains no
  test-only dialog behavior and the harness uses no private close command.
  Keep this suite focused on client-boundary behavior that Vitest stubs cannot
  observe, such as multi-file edit application,
  lazy code-action resolution, undo/redo grouping, dirty state, diagnostics
  after rollback, native-provider pass-through, live resource/definition projection,
  quiet configuration defaults, command/view activation, and workspace-root
  retirement. The rename and product/support Worker shards use a private loopback
  workbench connection for literal F2 and Undo. The latter establishes window
  focus before opening the two editor groups, then observes external changes
  without refocusing or issuing requests. Only after those checks does it type
  over the selected name, check both diagnostic ranges and require one Undo
  shortcut and one real Undo edit on the same template, followed by restored diagnostics.
  Set `AURELIA_LS_EXTENSION_HOST_GREP` to a Mocha grep pattern when
  iterating on one host journey, or pass
  `--shard=worker-lifecycle|rename-reliability|product-support` directly to the
  package runner after building and bundling. Every shard must finish and report
  its Mocha counts. With grep, individual shards may have no matches, but the
  combined selection must run at least one test. Selected pending tests fail.
  A filtered run is for iteration, not full acceptance. An unfiltered
  product/support shard requires the Resource Discovery report; a focused
  subset that doesn't reach the report-producing journey does not generate
  that evidence. Any generated report is still verified.
- To focus on three-file rename and recovery, use `AURELIA_LS_EXTENSION_HOST_GREP=bindable F2`
  (quote the value) with the `rename-reliability` Worker shard. The tests use the stock badge
  in `fixtures/hello-world`. One cancels F2 with both child files closed. Another tries
  the existing getter `label` with a draft in the child template and another in an unrelated
  component. Both retry `item` → `stockItem`, then use the caller's Undo and Redo shortcuts.
  The `bindable-f2-{closed,dirty}.json` files next to the staged workspace distinguish
  document contents from disk bytes and dirty tabs. With refactoring auto-save enabled,
  F2 can save the affected draft. The unrelated draft must stay unsaved. Only the closed
  scenario invokes Save All, after every dirty model has its own dirty editor. These
  focused checks don't prove that saving immediately after a shortcut catches every file.
- The disposable product/support workspace sets `files.enableTrash: false`.
  The Problems lifecycle test checks that workspace setting and still uses
  VS Code's real workspace edit to delete and recreate the test file. It
  needs neither a system recycle bin nor changes to a user's settings.
- The Worker lifecycle shard tests a real review interrupted during its initial
  response. It also supplies a synthetic JSON-RPC diagnostic failure and delays
  a genuine retry across a source edit. Check the local support document for
  the first failure and the accepted recovery, not an earlier obsolete reply;
  neither the first failure nor log evidence can copy the private markers.
- The product/support shard alone enables diagnostic-provider observation before
  extension activation. For each audited journey target URI it requires IDs that
  are unique within that URI trace, serialized request/terminal pairs with no
  overlap or terminal reuse, and a request begun after the journey cursor whose
  exact current document version returns a full report with a result ID and item
  count. Later attempts must stay at that version: a later full report supersedes
  the receipt, an unchanged report must authenticate result-ID reuse, and an
  explicit server retrigger remains unsettled until a later valid response.
  A local withdrawal during conversion is separate from SDK cancellation and
  server retriggering: the client guard must show that its synchronized input
  revision advanced, and settlement still requires a subsequent valid result.
  Cancellation counts are descriptive: a valid journey does not invent or
  require a scheduler-dependent cancellation, and host-observed server
  retrigger remains distinct from the deterministic request-guard contract.
- In the passive Problems test, an earlier refresh can pull a closed owner's
  repair **after the disk write**, before the targeted refresh. In that case
  VS Code must publish the exact rows of that new full report before the
  next pull. The file watch and matching analysis wave are still required.
  The post-refresh pull must use and return that same result ID at the same
  document and input revisions. The trace uses local tokens, not raw IDs.
  Fresh ownership after the wave, the unrelated marker and 600 ms of stable
  delivery are still required. An unchanged response alone cannot establish
  a repair.
- Host-inclusive tail measurement is a separate opt-in product/support lane,
  never another acceptance shard or required CI job. Run
  `pnpm -w build` and `pnpm --filter aurelia-2 bundle` once, then run
  `pnpm measure:ide:host-tails -- --cohort=<safe-name>` from a clean tracked
  tree to collect the fixed current-stable and exact-1.91.0 Worker cohorts.
  The collector uses the medium routed-storefront fixture, one fresh isolated
  host/profile per observation, and alternating diagnostics/completion pair
  order. It retains raw reports, stdout, stderr, and process metadata under
  `.temp/stage4-extension-host-tails/`. Each launch uses a deterministic short
  sequence directory (`s01` through `s50`) with `w`, `u`, and `e` workspace,
  user-data, and extensions paths; the full lane/pair/position/journey name is
  retained in process and cohort metadata rather than repeated in the Windows
  filesystem path. Before any VS Code resolution or launch on Windows, the
  collector projects the required own Client-log path and fails closed if it
  exceeds the 259-character legacy spdlog budget. The current Stage 4D cohort
  names and short layout also leave room for the longer optional server output
  log, but that descriptive output log is not a structural validity artifact.
  Each copied `w` fixture also gets a platform-appropriate `node_modules` link
  to `packages/semantic-runtime/node_modules` (a junction on Windows and a
  directory symbolic link elsewhere). The collector resolves the output,
  sample, workspace, and link target paths, rejects layouts that escape the
  isolated output tree or point anywhere except that exact dependency target,
  and requires both `aurelia` and `@aurelia/router` to resolve identically from
  the copied workspace before Electron launches. Process/cohort v5 evidence
  records the link strategy, exact target, and both resolved modules; the
  dedicated suite emits sample v4 and `--plan` emits plan v3.
  An interrupted or timed-out launch has one ten-second cleanup budget for
  terminating the helper tree and closing its inherited streams. On Windows
  the collector uses `Process.Kill(true)` through a standard PowerShell 7
  installation when present, checking that the helper still belongs to the
  collector. Otherwise it uses the system `taskkill /PID … /T /F`. It never
  retries a failed command against a potentially reused PID. POSIX uses the
  detached process group. Cleanup does not turn a timed-out launch into a pass.
  Any invalid preregistered sample aborts
  the cohort without retry, replacement, or exclusion. Use `--plan` for a
  zero-launch plan or `--smoke` for one explicitly discarded sample per
  journey. Smoke evidence is never authoritative. The authoritative measure is
  the fresh-host first-target-provider tail under automatic admission:
  launch-to-receipt remains primary. Shipping `workspaceContains` eagerly
  activates the extension before test execution on both supported VS Code
  lanes. The suite refuses to activate an inactive extension, requires
  `activationMode=auto`, an unopened and unshown target, and zero open
  workspace-owned documents in served language IDs, then awaits the already
  active API only as a readiness check. Provider observations are claimed only
  from test-entry listener attachment through receipt; the cold argument does
  not claim visibility into earlier events. Instead it combines that observed
  `zeroObservedDocumentProviderRequestsBeforeTrigger` canary, reconfirmed
  immediately before the journey trigger, with the causal unopened/unshown/open-document
  preconditions. After exit, the collector also requires one `exthost.log` and
  exactly one Aurelia `startup:true` activation record from either accepted
  package-manifest `workspaceContains` event; `api`, `onLanguage`, non-startup,
  missing, and duplicate activation evidence invalidate the cohort. VS Code may
  natively cancel and reschedule diagnostics pulls as open/focus state settles.
  Sample v4 therefore requires one suite trigger with no suite retry and accepts
  any finite serialized sequence of request/authenticated-Canceled-failure pairs
  followed by exactly one request/full-response pair in the same host. Every
  attempt must retain one globally unique correlated ID, the same target URI and
  document version, no previous result ID, and no overlap; each canceled attempt
  must carry client-token or server-retrigger evidence, and the final response
  must be full, uncanceled, and carry a result ID. The 25-second receipt timeout
  starts before the sole suite trigger and ends at the full response, while
  request-local timing spans the first provider request through that final
  response and the host-inclusive guard remains strictly below 30 seconds. Plan
  v3 preregisters this policy. Cohort v5 reports each lane's diagnostic
  cancellation-count acquisition order and distribution as descriptive evidence
  with no post-hoc acceptance threshold. Raw child stderr is retained and hashed as
  descriptive VS Code evidence, while structural Worker health comes from the
  exact isolated workspace start/stop and Worker-fault markers in the
  extension's own Client log. Complete structurally valid authoritative
  cohorts are adjudicated separately against the collector's preregistered
  host-local review guards for this repository-and-machine baseline (these are
  not universal product SLOs): current-stable uses median and nearest-rank p95
  request/provider-start guards, minimum uses the corresponding medians only,
  and both lanes use strict 30-second host-inclusive maxima. A failed latency
  adjudication remains
  fully retained but makes the measurement command exit nonzero; smoke and
  incomplete/invalid cohorts are never latency-adjudicated.
- Extension-host E2E is the low-volume third layer of the IDE campaign. The
  semantic conformance matrix owns high-volume query truth and lane-harness
  owns medium-volume LSP projection, so do not reproduce either corpus here.
  Add a host journey when the expected result depends on VS Code state or API
  spending rather than on a single semantic answer.
- The VSIX release gate is package-once, attest-once, and exact-byte reuse.
  `pnpm package:ide:vsix` lets the pinned package-local VSCE 4.1.1 invocation
  run the minified prepublish lifecycle exactly once, validates raw ZIP
  structure plus JSZip CRCs and the exact local release inventory, and writes
  a commit-addressed `.release/aurelia-2-<version>-<head12>.vsix` with an
  immutable manifest and SHA-256 sidecar. `pnpm verify:ide:vsix` only revalidates those existing bytes,
  their clean Git HEAD and inputs; it never packages again. Archive contract
  tests use synthetic in-memory ZIPs and dependency-injected lifecycle seams,
  so they perform no packaging, download, network request, or Electron launch.
- To exercise the packaged language server on a fresh npm workspace, run
  `node packages/language-server/scripts/probe-release-workspace.mjs <manifest.json> <installed-dist/server/main.cjs>`
  from the checkout root. The probe matches the bundle to the VSIX receipt and checks both project-local
  TypeScript 5.9.3 and 6.0.3. Supply one exact TypeScript version as the third argument for a focused run.
  It opens an explicit inline component before installation, installs the project's dependencies,
  navigates a package-provided component, and applies and reverses a cross-file rename in a sibling Vite app.
  The ordinary development suite skips the npm installs.
- `pnpm verify:ide:vsix:installed` consumes that already-verified, current-HEAD
  artifact without building or repackaging it. It resolves current stable VS
  Code once, installs the exact VSIX once into an isolated extensions/profile
  pair, and launches one fresh host with only the inert installed-test driver
  under `--extensionDevelopmentPath`. The Aurelia extension must be the sole
  installed product, remain outside the source and driver roots, activate from
  its shipping `workspaceContains` event, and return the exact native
  `searchText` Property/type-member completion for a template that was unopened
  and unshown at driver entry, then opened without being shown before that completion. It then
  exercises the shipped **Open Related File** command from
  that template to its exact file-backed TypeScript counterpart and proves that
  neither document nor either file's bytes were changed. The retained evidence binds the
  installed payload byte-for-byte to the archive receipt, except for VS Code's
  deterministic `package.json` rewrite: all archived fields remain exact, while
  the canonical tab-serialized `__metadata` must carry a timestamp inside the
  sole install window, target platform `undefined`, and the exact packaged-byte
  total. Its filesystem contract additionally requires the one installer-owned
  root `.vsixmanifest` to equal the generated `extension.vsixmanifest` archive
  control byte-for-byte; every other added file or directory remains forbidden.
  The gate authenticates the driver Test context and product Production launch
  topology, and preserves the raw driver report, install/host streams, Client
  log, and Extension Host log.
  Existing evidence is never overwritten and no failed run is retried or
  replaced. `pnpm --filter aurelia-2 release:verify-installed -- --plan` is
  non-launching; the focused installed contract uses injected download,
  installer, and host seams and never starts Electron or the network.
  The inert driver is necessary because both the VS Code 1.91 and current test
  runners require an extension-development path before they execute an
  `--extensionTestsPath`; using only the inert driver keeps the installed
  Aurelia product off the development-extension path.
- The publish workflow requires a successful full `main` CI push run for the
  exact tagged commit. It packages the VSIX once, passes the exact artifact,
  receipt, and checksum by artifact ID to parallel current/minimum installed
  host jobs, and publishes those same bytes only after both lanes pass. The
  final job repeats the focused installed-VSIX acceptance before attestation;
  it does not rerun semantic, language-server, or source-extension suites that
  the admitted CI run already owns.
