# Aurelia Patterns

Curated Aurelia pattern data and curation tooling for AI-facing guidance.

This package owns the pattern contract and catalog before MCP integration. It is
intentionally independent from `@aurelia-ls/semantic-runtime`.

It also owns the package-grade corpus parser for pattern curation. Atlas can
inform the design as prior art, but this package should parse and classify
official Aurelia docs, examples, and tests through its own purpose-built
machinery rather than depending on Atlas corpus APIs.

## Current Scope

- stable public pattern ids;
- compact menu rows;
- fetched pattern examples;
- curated source bundles;
- assumptions and handoff notes for adaptation;
- optional references only to stable, already-fetchable public surfaces;
- self-contained semantic corpus parsing and curation reports for pattern
  authoring;
- bundled Aurelia docs snapshots for offline MCP runtime grounding;
- compact bundled docs search/fetch helpers for MCP docs grounding.

## Curation Pipeline

The parser is not a public pattern generator. It is an evidence engine for
curation:

1. Read the local or bundled GitBook docs corpus.
2. Parse markdown structure, navigation targets, sections, code fences, and
   GitBook directive metadata.
3. Classify source units and extract internal affordance signals.
4. Emit candidate/admission review reports.
5. Keep public catalog records admitted and curated explicitly.

The docs search/fetch helpers expose bounded section-level docs context from
the same parsed corpus. They are for retrieval and review, not automatic pattern
admission.

The admitted public catalog currently covers component/resource, form,
template/binding, service/data, collection, shell, and router patterns. The
catalog itself is source-owned in `src/pattern-catalog.ts`; avoid duplicating
the full pattern id list in prose. To inspect one admitted pattern and its docs
evidence, run:

```powershell
pnpm --filter @aurelia-ls/patterns report -- <patternId>
```

Convenience `report:<slug>` scripts exist for each admitted pattern. The report
connects the pattern record to docs evidence and checks the curated catalog
entry for expected, deferred, non-default, and excluded signals.

Run the full catalog quality guard with:

```powershell
pnpm --filter @aurelia-ls/patterns test
```

This builds the package, runs the public contract tests and exercises the
service and form examples against the built Aurelia checkout. The latter uses
the actual catalog files and DI container, a local response stub, and deliberate
out-of-order completions and duplicate submissions. It does not send requests
or substitute for a browser test. The command also checks every admitted pattern
evidence report against the local docs corpus and typechecks each curated source
bundle against the local Aurelia declarations. Use the narrower guards while
debugging:

```powershell
pnpm --filter @aurelia-ls/patterns test:contract
node --test packages/patterns/scripts/service-effects.test.mjs
pnpm --filter @aurelia-ls/patterns check:evidence
pnpm --filter @aurelia-ls/patterns check:copyability
```

### Mounted router checks

To test the navigation examples against a **trusted, isolated npm fixture**, pass the
directory containing its `node_modules`. Use matching Aurelia packages including
`aurelia`, `@aurelia/router`, `@aurelia/runtime`, `@aurelia/runtime-html` and
`@aurelia/plugin-conventions`. The workspace's Playwright Chromium must be installed.
For example, from the repository root:

```powershell
pnpm --filter @aurelia-ls/patterns run check:router-navigation -- $rc2Root $candidateRoot
```

This separate browser check uses each installation's conventions plugin to pair
the catalog's actual TypeScript and HTML, not test substitutes for a missing
viewport or page. It runs the route table as the application root, in history
mode with base `/` and default router-managed anchors. It checks click results,
rendered URLs, direct entry, reload and Back for distinct destinations. Controls
include empty aliases, an intentional guard redirect, an unknown help URL, the
host's own menu and a company id containing an encoded slash.

The eight covered patterns are `router.navigation-links`, `router.active-navigation`,
`router.auth-session-guard`, `router.relative-context-navigation`,
`router.critical-loading`, `router.guard-redirect`, `router.error-fallback` and
`router.route-parameters`. The auth check starts the supplied `main.ts` and compares
redirects with an authorized visit. Its in-memory sign-in does not persist across
document loads. The menu check also verifies active styling and hidden routes.
The route-parameter example handles an encoded slash in a company ID, not arbitrary
literal percent signs on older routers.

Check the printed router digest against the intended build; their version strings
alone do not distinguish them. This is not a claim about a different mount,
disabled interception, another corpus revision or other catalog entries.

## Dependency Boundary

- no direct dependency on Atlas;
- no direct dependency from Atlas back into this package;
- no direct dependency on semantic-runtime, MCP, or app-builder from this
  package; consuming adapters may depend on patterns through thin integration
  layers;
- corpus parsing should read stable source inputs, such as official Aurelia docs
  and framework tests, through local package-owned readers and classifiers.

## Bundled Docs Corpus

The MCP runtime should not perform web requests to answer Aurelia pattern or
docs-grounded guidance. When the MCP is published, the publish/package step
should copy a snapshot of the Aurelia docs corpus into the package artifact and
include a generated manifest for the copied source revision, file counts, hashes,
and docs root.

Build a local snapshot with:

```powershell
pnpm --filter @aurelia-ls/patterns docs:snapshot
```

The snapshot writer copies `aurelia/docs/user-docs` by default and writes:

```text
docs/aurelia-user-docs
docs/aurelia-user-docs.manifest.json
```

`packages/mcp` calls the same package-owned writer during `release:pack`, so
release tarballs fail loudly when the local docs checkout is missing and include
the copied corpus plus manifest when packaging succeeds. The v1 manifest
identifies the corpus root as `.`, not the local checkout path. The file
list and aggregate digest use ordinal order of normalized relative paths,
independent of directory traversal and system locale.

During development, the parser may read from the local `aurelia/docs` checkout.
Published MCP builds should read from the bundled snapshot through this package.
Public docs URLs may still appear as navigation references, but they are not a
runtime fetch requirement.

The package-level `searchAureliaDocs` and `fetchAureliaDocs` APIs return compact
public rows and bounded page/section payloads. Search omits permanently
excluded docs surfaces such as `router-direct/`; explicit fetches for excluded
paths remain possible for provenance and return caution text.

Pass a search hit's `documentPath` and `sectionAnchor` unchanged to
`fetchAureliaDocs`. Selectors are local to the docs snapshot. For a repeated
heading (for example **Steps** in several recipes) or text with no slug, a line
suffix identifies the section; the public link points to the document rather
than an invented web fragment. An old ambiguous bare slug still returns the
first occurrence with a caution.

`page.totalRows` counts all matches, also when `page.size` is zero. Treat
`nextCursor` as opaque and replay it with the same query, document path prefix
and corpus. The page size can change. Restart without a cursor if the scope
changes. In-range legacy `after:N` offsets are accepted for compatibility but
cannot establish that scope.

MCP tools consume this package through a thin adapter and should keep transport
concerns out of the pattern contract.
