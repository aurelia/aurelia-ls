# semantic-runtime

`semantic-runtime` is the shared in-repo project model used by the language
server, MCP, Atlas, and IDE features, with room for future analysis consumers.
It owns project discovery, framework and template analysis, type projection,
diagnostics, explanations, and query currentness. Internal app-builder and
fixture tooling also live here; the snapshot/query CLI and recipe-authoring APIs
are retired.

For installed versions, project profiles and comparison rules, see the
[framework evidence and compatibility matrix](FRAMEWORK-VERSIONS.md).

Build the package with:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime build
```

Run the aggregate app API pressure lane with:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime pressure:app-api
pnpm --filter @aurelia-ls/semantic-runtime pressure:app-api -- --fixture typescript-project-diagnostics
pnpm --filter @aurelia-ls/semantic-runtime pressure:app-api -- --fixture app-builder:task-form-validated-starter
pnpm --filter @aurelia-ls/semantic-runtime pressure:app-api -- --root packages/semantic-runtime/fixtures/pressure
pnpm --filter @aurelia-ls/semantic-runtime pressure:app-api -- --fixture pressure:app-builder-part-source-gallery --query binding-value-channel-summary --rows 20
```

Use `--query`/`--queries` to focus a probe on one or more `SemanticAppQueryKind` values, including query families that
are not part of the default aggregate set. `--rows` overrides the bounded page size for query families that page rows.
Fixture names without a prefix resolve under `fixtures/pressure`; use `pressure:<name>` for an explicit pressure fixture,
including current app-builder pressure fixtures.

Run route-scoped semantic contracts with:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime contract:suite -- --route observation
pnpm --filter @aurelia-ls/semantic-runtime contract:suite -- --route app-pattern.policy
pnpm --filter @aurelia-ls/semantic-runtime contract:suite -- --domain forms --tier fast
```

The suite builds once, then runs the selected row-backed contracts. Use `--list`
alone to see the registry, or with filters to preview the selection without
building. Route filters accept exact IDs, aliases and dotted prefixes. Repeat a
filter or separate alternatives with commas or semicolons. Routes, domains and
tiers intersect; unknown or blank terms and empty selections fail before build.
The contracts check semantic effects and exported product rows without depending
on snapshots or internal helper structure.
Successful child scripts are compact by default; use `--verbose` for full JSON
while debugging.

Run generic fixture typechecking or manifest-backed effect verification with:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime check:fixture-typecheck
pnpm --filter @aurelia-ls/semantic-runtime check:fixture-manifests
```

The fixture checks accept directories (including collections); manifest verification
also accepts a `semantic-fixture.json` file. Relative paths resolve from this package,
then the workspace, then the invoking directory. Each input must exist and select at
least one eligible fixture. Selection errors are reported together before running any
fixture or writing verification snapshots. Overlapping inputs run each path once.
Packages with a tsconfig use its file selection; for inputless solution configs
select the referenced projects directly. Source-only fixtures use TypeScript
files under `src` and an HTML declaration shim.

Without arguments, typechecking selects generated fixtures and `app-pattern-*` /
`app-builder-*` pressure fixtures; manifest verification scans both collections.
`check:fixture-runtime` defaults to runnable generated apps and installs and builds
copies. Its optional `FIXTURE_RUNTIME_START` and `FIXTURE_RUNTIME_LIMIT` (fallbacks
`SMOKE_START` and `SMOKE_LIMIT`) are nonnegative integers applied after selection.
A zero limit or a start past the last app reports `emptyShard: true` and the
pre-slice `eligibleFixtureCount`; it cannot hide a missing root.

Fixture lanes have distinct roles. `fixtures/pressure` contains analyzer
pressure, including migrated app-pattern fixtures. Its `app-builder-*` entries
contain internal app-builder output examples. Public MCP authoring guidance comes
from `packages/patterns`.

Run the inquiry-aware construction/query telemetry lane with:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime profile:app-telemetry
```

The profiler separates app construction, query projection, and retained-query
costs. Optional breakdowns cover kernel/product density, TypeScript project and
cache work, source-file composition, and serialized answer and continuation
size. Use it before changing cache policy, materialization depth, hot details,
source-address storage, continuation presentation, or app-opening defaults.

Set `SEMANTIC_RUNTIME_PRESSURE_ROOTS` to a path-delimited list of external roots when using external clean-room apps as a
transient pressure surface. Treat the output as local inspection material: do not promote exact paths, project keys, row
names, source text, or app-specific open-reason details from external clean-room roots into tracked files. Use
`SEMANTIC_RUNTIME_APP_ANALYSIS_DEPTH=runtime-topology` as the first large-app depth, then deepen to `binding-targets` or
`binding-observation` only when the question needs binding/type products.

Large selected apps can still need an explicit Node heap while app-world memory work is in progress:

```powershell
$env:NODE_OPTIONS='--max-old-space-size=8192'
```

The [source map](src/README.md) identifies the layer that owns each semantic decision.
The [pressure fixture guide](fixtures/pressure/README.md) describes the applications and checks that exercise them.
