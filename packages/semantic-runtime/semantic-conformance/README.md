# Semantic Conformance

This folder contains semantic-runtime conformance assertions and the current known-gap ledger.

The conformance matrix is the high-volume semantic layer in a three-layer IDE campaign, not a replacement for its
supporting corpus contract or downstream boundaries:

- supporting fixture verification checks reopened app product facts;
- semantic conformance checks public query behavior, source precision, answer closure, and cross-query agreement;
- lane snapshots check LSP protocol projection;
- extension-host tests check VS Code boundary behavior.

Adapter/unit tests support these layers but do not replace them. Start a semantic or cross-query question here; add a
lane probe when LSP projection can lose or reshape the answer, and add an extension-host journey only when VS Code state,
dirty buffers, cancellation, edit application, diagnostics publication, or undo/redo behavior is part of the contract.

The stable requirement lives in `matrix.json`. It should describe what must be true, not whether the implementation
currently satisfies it.

Fixture truth is part of the contract. A fixture that expects app-root or template behavior must prove its root custom
element through explicit resource metadata or through the build-transform admission the fixture is specifically testing;
`.app({ component })` is not itself a custom-element definition. Prefer explicit `@customElement({ name, template })`
outside convention-policy fixtures. Pair absence assertions with a positive app-root, compilation, or neighboring-row
control so an unopened app cannot make a requirement pass vacuously.

`matrix.json` and `known-gaps.json` both carry local JSON schemas. The runner also enforces the core schema fields so
schema drift fails in CI without relying on an editor or an extra validator package.

Matrix metadata is operational:

- `aureliaDomain` is the framework/semantic subdomain under pressure, and can be filtered with `--aurelia-domain`
  or `--subdomain`;
- `domainAxis` is the semantic pressure area, and can be filtered with `--domain`;
- `capability` is the product/query capability under pressure, and can be filtered with `--capability`;
- `coverageIntent` explains why the row exists, and can be filtered with `--intent`;
- `assertionKind`, `fixture`, and assertion id fragments can be filtered with `--assertion-kind`, `--fixture`, and `--id`.

The runner prints grouped counts for Aurelia domains, semantic pressure domains, coverage intents, capabilities, and
the behavior query kinds actually exercised by each Aurelia domain. Query-kind coverage is derived from expectation
data rather than duplicated as metadata. That is deliberate: these fields are not tags for decoration. Unknown values
are rejected so the matrix does not grow parallel taxonomies by accident.
Unknown CLI flags are rejected for the same reason. Repeated filters are alternatives within one axis and intersect
across axes. Every requested value must match at least one selected assertion, including every `--id` fragment.
A misspelled or conflicting selector is not a successful partial run.

Source loci are also validated before any runtime query or known-gap classification. A `marker`, `startMarker`, or
`endMarker` must occur exactly once in its selected source file unless `markerOccurrence`, `startMarkerOccurrence`, or
`endMarkerOccurrence` explicitly selects a positive one-based occurrence. Within a marker-anchored span, `occurrence`
selects the one-based occurrence of `token` after that anchor; it does not select the marker. Ambiguous loci are test
infrastructure defects and abort the run, so they cannot be hidden by a known-gap row. Prefer a more specific marker
when it communicates the semantic witness; use an explicit occurrence for deliberately repeated gallery examples.

The assertion vocabulary is closed at the expectation, query and row-predicate levels. Use `count` for an exact
nonnegative number of matches, `atLeast` for a positive minimum and `absent: true` for zero. Unrecognized switches
such as `countAtLeast` abort matrix preflight rather than falling back to a check for any match. The contents of
`fields`, `equals`, `catalog` and query `options` remain product-specific.

For `resource-visibility` with `detail: "handles"`, `sameDefinitionInWorlds: true` requires exactly one
matching row per authored scope listed in the assertion's `compilerWorlds` map (world kind → source locus).
The world handles must be distinct and the definition handle shared. For example, an app-root registration
can also be visible in a component's own compilation scope. Two copies of the app-root row would not suffice.
Use this only for whole-collection checks; shadowing is a separate expectation.

For a paged collection, set `query.fetchAllPages: true` to match across every page of `value.rows` or, for template
completions, `value.candidates`. A short page need not be the last page. Absence, exact count and collection length
checks default to all pages, since a match on a later page can invalidate the assertion. Other checks default to the
requested page. Use `query.fetchAllPages: false` for deliberately page-local assertions (for example a size-zero
summary). Query-wide checks must start at the beginning and account for the entire advertised total. A missing,
repeated or stalled continuation is an evidence failure, not proof of absence. Only the paged collection is joined;
transport metadata and nonpaged siblings belong to the initial response. Exhausting returned rows says nothing about
semantic completeness; check `coverage` independently.
The same scope applies to whole-collection equality and fields relative to `rowPath: "value"`. For example,
`fields: { "candidates.length": 1 }` there asserts the same length as `equals: { "value.candidates.length": 1 }`.

App diagnostics group related evidence **within a page**. Appending raw pages cannot reconstruct a group split by a
page boundary. A check on `value.presentation` requires all raw rows on a single page, unless explicitly scoped to a
page with `query.fetchAllPages: false`.

Focused examples:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime contract:semantic-conformance -- --subdomain template-controller-scope
pnpm --filter @aurelia-ls/semantic-runtime contract:semantic-conformance -- --domain plugin-capabilities
pnpm --filter @aurelia-ls/semantic-runtime contract:semantic-conformance -- --intent domain-contract
pnpm --filter @aurelia-ls/semantic-runtime contract:semantic-conformance -- --capability template-diagnostics
```

Aurelia domain vocabulary:

- `observation-data-flow`: binding lifecycle reachability, effective mode, observer/accessor selection, native value
  channels, source/target flow, converter writeback, and teardown;
- `template-binding-syntax`: authored binding command, attribute-pattern, and binding-language syntax;
- `template-controller-scope`: template controllers, locals, lexical scopes, and scope-introducing syntax;
- `template-expression-typing`: template expression member/type behavior, overlays, completions, and weak/open answers;
- `bindable-contracts`: bindable properties, public attribute names, aliases, and bindable diagnostics;
- `resource-registration`: custom elements/attributes, value converters, binding behaviors, and resource identity;
- `router-composition`: router resources, `load`, `href`, route configs, route recognizer state, and viewports;
- `runtime-composition`: runtime-html dynamic composition surfaces such as `au-compose`;
- `plugin-capability-admission`: framework capability detection, missing plugin registrations, and plugin-owned resources;
- `runtime-api-boundary`: semantic-runtime API/catalog assertions that are not themselves Aurelia framework semantics.

Semantic pressure axes:

- `expression-semantics`: parser grammar, AST meaning, scope paths, evaluation contexts, and expression recovery;
- `data-flow`: value transport and directional assignability between source and target;
- `observation`: dependency collection and connectable versus untracked source evaluation;
- `runtime-lifecycle`: runtime phase order, reachability, setup, teardown, and writeback effects;
- `provenance`: authored and derived source identity retained across kernel and public products;
- `template-syntax`, `type-system`, `overlays`, and `resources`: syntax lowering, checked shapes, TypeScript projection,
  and resource identity/application semantics respectively;
- `diagnostics`, `source-precision`, `query-locus`, `query-contract`, `edit-plan`, `open-honesty`,
  and `plugin-capabilities`: public answer and boundary honesty concerns.

Coverage intents:

- `domain-contract`: durable Aurelia-domain or semantic-runtime behavior, including pressure cases that originally
  exposed unknowns or data-loss seams;
- `regression-contract`: a known behavior or migrated focused contract that should stay stable;
- `boundary-contract`: public API or catalog vocabulary that other consumers use to choose safe calls;

Coverage intent is durable. Whether a requirement currently fails is recorded only in `known-gaps.json`; resolving a
gap must not require changing the requirement's intent.

Transient verdict state lives in `known-gaps.json`:

- a known gap lets the default contract stay green while reporting the failing requirement;
- `--strict` treats known gaps as failures;
- if a known gap starts passing, the contract fails as a resolved gap until the ledger is updated.

This keeps the north-star requirements durable while making today's implementation gaps explicit.

Matrix shape:

- public app-query catalog boundary assertions;
- source precision and cross-query agreement canaries;
- semantic token source exactness over the source gallery, including plugin syntax and template controllers;
- folding range and inlay hint source exactness;
- bindable contract rows for decorator, inherited decorator, class-level decorator, inherited/nearest static, static
  record, and definition-object metadata; merge precedence; coercion/setter policy; open configuration honesty; public
  attribute aliases; binding modes and data flows; cursor/completion surfaces; references; template- and TS-origin
  rename plans; diagnostics; inlay hints; and semantic-token source projection;
- custom-element resource references and rename edit plans;
- resource registration across effective declaration forms, aliases, component-local and compiler-local scopes,
  expression resources, syntax resources, exact duplicate authority, and source-backed convention-transform admission;
- router resource cursor/completion/diagnostic/refusal surfaces, router instruction cursor/completion/diagnostic
  projection, router topology, route recognizer, route-resource instruction closure, route config declaration/routeable
  identity forms, routeable string resolution, router diagnostics, active-link state, static redirect controls, and the
  current router view-model hook completion vocabulary boundary;
- `au-compose` runtime composition rows for component/model/template resolution, recursive resource analysis context,
  activation handoff evidence, and static framework-error diagnostics;
- template-controller scope behavior over repeat locals, nested repeats, `<let>`, `with`, promise branches,
  switch/case, portal, app-owned template controllers, completions, diagnostics, references, and rename edit plans;
- template diagnostics, compiler diagnostics, plugin capability diagnostics, and overlay diagnostic provenance;
- completion member metadata and state-projected owner completion boundaries;
- code-action edit-plan provenance, including safe no-action cases;
- framework capability demand rows before diagnostic/code-action projection.

Counts and pass/gap status are runner output, not documentation state. Run
`pnpm --filter @aurelia-ls/semantic-runtime contract:semantic-conformance`; it expands the assertion sets, validates
the matrix and known-gap ledger, and prints the current active/known-gap totals plus grouped domain counts.
`known-gaps.json` is the sole transient gap ledger: known gaps remain requirement witnesses rather than weakened
expectations.

The matrix is intentionally structural rather than exhaustive. New assertion families should be added when they expose
a new semantic axis, a new answer contract, or a known data-loss risk. Do not add duplicate rows merely to raise the
count.

When expanding the matrix, prefer starting from the Aurelia domain map and uncovered semantic axes rather than migrating
existing focused tests. Existing tests are useful regression contracts, but they should not be mistaken for the main
goal of this matrix: finding the pressure cases we have not modeled crisply yet.

Keep the matrix in one file until a domain becomes too large to review comfortably. Use `--domain` and `--intent` for
focused runs before introducing physical shards.
