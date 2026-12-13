# Expression Parser

See [../README.md](../README.md) for the folder-wide rebuild map and Atlas and auLink rule.
See [INTEGRATION.md](./INTEGRATION.md) for template/compiler handoff notes.

This directory contains the provisional Aurelia expression parser used by
`packages/semantic-runtime`.

The parser is intentionally narrower than the compiler that consumes it. The
grammar and canonical AST are useful ore, but the parser predates the kernel and
should not be allowed to absorb compiler ownership just because it already has a
convenient hook. Keep template-specific value-site ownership, binding-command preprocessing,
multi-binding splitting, and lowering above this folder.

This document is meant to be durable. Update it when the parser's public
contract, ownership boundaries, or major internal decomposition change. Do not
rewrite it just because one more consumer starts calling into the parser. It is
also intentionally self-contained: historical implementations may have helped
pressure the current design, but they are not the authority for this document.

The parser is not exempt from the current clean-room rebuild. It is provisionally
retained because its ownership boundaries are clearer than the removed
template/compiler scaffold, but later template work may still rewrite it if the
new authored-template model reveals better primitives.

This folder has not yet had the same full semantic re-integration pass as the
new kernel, resources, configuration, DI, and template substrates. Treat it as
useful parser machinery with a native result algebra, not as a finished materializer
or durable app-map layer. It emits no kernel records by itself; template and
binding-command materializers decide when parser results become products, claims,
open seams, or inquiry answers.

## Public Contract

- `expression-parser.ts` is the public facade.
- `ExpressionParser.parse(...)` defaults to `IsProperty` when no entry family is
  selected explicitly.
- `parsePropertyLike(...)`, `parseIterator(...)`, `parseInterpolation(...)`, and
  `parseCustom(...)` are the direct family entry points for callers that
  already know ownership.
- `ExpressionParseContext.activeOffset` is an inquiry-owned cursor hint for parser families that can expose multiple
  incomplete regions, currently interpolation holes. It selects which frontier is published without changing completed
  AST truth.
- Non-owning transfer is not a parser result. Callers decide whether the
  expression parser owns an authored value before invoking this facade.
- `parse-result-algebra.ts` is parser-owned publication.
- `parse-result-inspection.ts` is the stable query surface for downstream
  consumers that should not rebuild sibling-kind switches locally.
- Member-owner inspection follows the parser's `MemberName` continuation class, not one frontier enum. Both
  `AwaitingMemberName` and `AwaitingChainSegment` can retain a member receiver; the latter covers optional-chain and
  `$parent.` scope-path frontiers. Consumers must spend the published continuation algebra rather than discard those
  receivers and recreate incomplete-syntax policy.
- `ObjectLiteralExpression.keys`, `keySpans`, and `values` are index-aligned. Key spans preserve authored identifier,
  string, and numeric key tokens even though Aurelia's runtime AST only needs decoded key values. Cursor consumers use
  `ExpressionParseResultInspector.objectLiteralKeyContextAtOffset(...)` to distinguish key slots from value expressions
  and to identify already-authored keys; they must not rescan expression text for object punctuation. Incomplete nested
  objects recover their depth from the companion publication's matched-delimiter stack rather than treating every
  object-key frontier as a root object.

## Core Design Decisions

- Canonical AST stays canonical.
- Parser-owned partial or incomplete input never re-enters the AST as fake
  partial nodes.
- Incomplete input is published through companion result families, not through
  `BadExpression`-style sentinels.
- Completed-input grammar and parser-owned companion publication are separate.
- Parser result algebra is native. There is no public adapter layer on top of a
  legacy parser return shape.
- Parser-local failure state is internal only, with retained-failure ranking and companion failure construction kept in
  `completed-input-failures.ts` instead of the cursor/checkpoint state object.
- Parser-local failures may carry an exact Aurelia framework parser error label through
  `framework-error-code.ts`, but only when the semantic-runtime parser is modeling the
  same `expression-parser ErrorNames` row checked through Atlas `framework.errors`.
  The local table stores the framework package, enum, member name, and AUR label
  because labels can collide across framework packages. Do not infer those labels
  later from diagnostic wording. Companion/frontier publications preserve the parser
  failure message and framework label so saved-file diagnostics can surface parser-owned
  errors without weakening cursor-time incomplete-input recovery. Keep these labels low
  in the corridor that owns the grammar fact: for example, primary parsing owns
  unsupported spread, invalid object literal keys, and unknown scanner characters;
  arrow parsing owns invalid arrow parameter lists, default/destructuring
  parameters, rest placement, and unsupported block bodies;
  broader API code should not retrofit those framework labels after publication.
- `global-names.ts` owns the Aurelia expression-parser `AccessGlobal` allow-list. Keep it mirrored to the framework
  parser/test list and reuse it from evaluator/type/source-value consumers instead of duplicating host-global names.
- `array-method-semantics.ts` owns the shared native Array method descriptor for expression semantics. It keeps
  framework `astEvaluate` collection observation, product-recognized callback execution, and synthetic Array type
  projection visibly separate while letting TypeChecker projection, source-value reduction, and connectable observation
  ask one classification question before adding method-specific behavior.
- Parser publication enums are string-valued where they can escape into product
  records or inquiry payloads. Numeric bitmasks remain internal classifier
  helpers only.

## Internal Ownership Map

- `ast.ts`
  Canonical AST carriers plus local/source span carriers. `ExpressionPrimitiveLiteralValue` is the parser-level
  primitive value union shared by evaluation, TypeChecker projection, and observation value-channel domains before each
  substrate wraps the value in its own runtime/evaluator product. `mapExpressionPrimitiveLiteralValue(...)` is the
  shared primitive-literal dispatch point; downstream substrates provide only their wrapping policy, not a fresh
  `typeof` switch over parser literals.
- `expression-scanner.ts`
  Tokenization, token flags, and scanner hot path. The top-level scan path
  dispatches to module-level token-family helpers for punctuation/operators so
  new lexical grammar should land in the relevant family helper instead of
  regrowing the main scanner branch. Pure character classification and pure
  punctuation/operator token law are module-level scanner substrate; keep
  scanner instance methods for mutable cursor/token state plus identifier,
  number, and string scanning.
- `expression-parser.ts`
  Public facade and family dispatch for expression-owned input.
- `parse-result-algebra.ts`
  Public result families, frontier/gap vocabulary, interpolation and iterator
  companion envelopes.
- `parse-result-inspection.ts`
  Stable family/outcome inspection helpers for consumers. Member-owner and member-name reads share one AST traversal
  primitive so new expression kinds do not require parallel recursive switches in cursor, diagnostic, and hover paths.
  Object-literal key-context inspection is parser-owned for the same reason: nested objects, shorthand keys, companion
  prefixes, and key/value source boundaries should not be reconstructed by completion lanes.
  Parse-result consumers narrow the closed result algebra through `ExpressionParseResultKind` or inspector type guards,
  never by probing for incidental fields such as `ast`, `activeHole`, or `frontierKind`. Use `instanceof` only for a
  nominal nested carrier that has no discriminator of its own and remains inside the parser process.
- `runtime-assignment.ts`
  Expression-level `astAssign` target and value-converter chain helpers. Binding data-flow, template scope
  construction, overlays, and diagnostics should share these transparent-wrapper rules instead of rediscovering
  assignment targets through template-local parser helpers.
- `completed-input-parser-state.ts`
  Parser state engine: scanner cursor, checkpoints, rebasing, and local/global
  offset translation.
- `completed-input-failures.ts`
  Parser-local retained-failure selection, hard-error construction, companion
  failure construction, and gap descriptor creation. Corridors ask
  `state.failures` so recovery policy does not hide in cursor state.
- `framework-error-code.ts`
  Exact Aurelia parser error-code links that parser failures can publish when
  a semantic-runtime grammar failure is known to correspond to an
  `expression-parser ErrorNames` member.
- `completed-input-delimiters.ts`
  Parser-local delimiter stack and matched-delimiter snapshots. Corridors push
  and pop through `state.delimiters` directly so delimiter law does not hide as
  generic parser-state cursor mechanics.
- `completed-input-prefix-refs.ts`
  Parser-local closed-subtree witnesses used by companion recovery. Grammar
  corridors choose which prefixes matter; this builder owns how those partial
  arrays, objects, binding patterns, templates, and relation tags are published.
- `completed-input-companion-builder.ts`
  Parser-local companion shaping and widening.
- `completed-input-publication.ts`
  Lift from parser-local failure state to public property-like and iterator
  result families.
- `interpolation-parser.ts`
  Interpolation-specific scanning, ordered-hole ownership, and interpolation
  companion publication.
- `expression-boundary-scanner.ts`
  Template-aware `${...}` delimiter lookahead shared by HTML interpolation and
  JavaScript template-literal parsing.

## Completed-Input Corridors

`CompletedInputParser` now acts as a precedence pipeline over shared parser
state, with special corridors split out by ownership:

- `completed-input-primary-corridor.ts`
  Literal primaries, identifiers, scope/global access roots, arrays, objects,
  and parens. Object literal parsing keeps entry/value/separator recovery as
  separate helpers so future object grammar can attach to the right point
  without reopening one giant primary branch. Leading `..` is scanned as its
  own token and published as the framework `AUR0179` failure rather than
  collapsing into generic trailing-token noise. Shared missing closing
  delimiter publication carries `AUR0167` so paren, indexed-access, call,
  arrow-head, and binding-pattern close gaps keep the framework parser code
  visible without duplicating it at every caller. Scope-special roots preserve
  ordered `$this`/`$parent` qualifier spans, exact-ancestor lookup, and optional
  access in `AuthoredScopePath` even when the runtime-shaped AST lowers them to
  `AccessScope`/`CallScope`; downstream consumers should spend that syntax provenance
  instead of re-reading source text for `$this.` or `$parent.` prefixes.
  Consecutive parents form a single lookup even across `?.`. The last guarded
  qualifier determines `scopeOptionalAncestor` including the arrow offset. For
  `$parent?.$parent.title`, a missing first parent short-circuits the lookup;
  if only the second is absent, the first guard does not hide that failure.
  The selected parser records whether the guard survives named-lookup lowering.
  RC.0–RC.2 accept `$parent?.label` but produce an unguarded `AccessScope`;
  a missing scope can still fail, as can `$parent?.run()` in strict mode.
  In the explicit master preview the runtime and checker spend the lowered
  depth, the alias overlay emits the guard at that depth, and the optional
  call guard remains independent. Authoring still sees the qualifier spans
  (including for assignment rejection). This does not admit a new AOT target:
  the RC.2 handoff stays pending, only the separately selected paired compiler
  preview can project `optionalAncestor`. See the [upstream lookup and call
  controls](https://github.com/aurelia/aurelia/blob/af62886741e5f4fbf6a7ca386565c163cd03e374/packages/__tests__/src/2-runtime/ast.optional.spec.ts).
- `completed-input-left-hand-side-corridor.ts`
  `new`, member access, optional chaining, keyed access, calls, and tagged
  template handoff. It also owns Aurelia's optional-chain/tagged-template
  exclusion: once the receiver expression contains an optional-chain segment,
  a following template tag publishes the framework `AUR0172` failure, while an
  invalid `?.` continuation publishes `AUR0171`; post-receiver `..` and `...`
  publish the framework expected-identifier failure (`AUR0153`). `new`
  expression parsing follows the framework left-hand-side split: member/keyed
  constructor targets are parsed before constructor arguments, but call and
  tagged-template tails resume only after the `NewExpression` is closed. This
  keeps `new Foo()` from becoming a call-shaped constructor target and prevents
  runtime AST diagnostics from seeing class construction as an ordinary call.
  The selected RC parser consumes an extra token after a bare constructor:
  `entries.push(new Entry)` and `[new Map, label]` fail with AUR0167. The
  parser retains the closed constructor for navigation. Master preserves
  these delimiters; `entries.push(new Entry())` works on both. This rule
  covers a matching close or a comma before an identifier, not arbitrary
  operators or every way that a swallowed comma can change a parse.
  Call-scope lowering copies `AccessScope.authoredScopePath`, so grouping
  retains the selected receiver. `($parent?.method)()` ends the receiver guard,
  while `($parent?.method)?.()` retains it and separately guards the callee.
- `completed-input-tail-corridor.ts`
  Value-converter and binding-behavior tails.
- `completed-input-arrow-corridor.ts`
  Arrow-head ownership, committed invalid heads, and arrow-owned body gaps.
- `completed-input-template-corridor.ts`
  Template literal scanning plus nested `${...}` hole handoff.
- `completed-input-binding-pattern-corridor.ts`
  Binding declaration grammar for iterator headers: identifiers, defaults,
  array/object patterns, holes, rest entries, separators, and missing-close
  recovery. Keep destructuring recovery here so iterator parsing can stay on
  repeat-header law rather than becoming the whole binding-pattern grammar.
- `completed-input-iterator-corridor.ts`
  Iterator header grammar, `of` separator law, iterable handoff, and raw `;`
  tail visibility. It delegates binding-pattern parsing to the binding-pattern
  corridor and should stay focused on repeat-header publication. Stray `of`
  outside the separator position carries Aurelia's `AUR0161` parse code, both
  for property-like expressions and for iterator iterable tails.
- `parse-result-inspection.ts`
  Parser-owned result and AST inspection helpers. Use `visitExpressionAstNodes`
  for caller-side collection and `expressionAstNodeContainsKind` for predicate
  checks over an expression subtree instead of growing new switches over
  expression or binding-pattern node kinds in template, inquiry, or diagnostic code.

If another parser feature arrives, the first question should be "which corridor
owns this?" rather than "which giant parser method do we patch?"

Interpolation uses a template-aware boundary lookahead before it invokes the
completed-input parser. The interpolation layer detects authored unescaped `${` starts,
uses `expression-boundary-scanner.ts` to find the matching top-level `}` across
strings, comments, object literals, and nested template-literal holes, and then
hands the completed-input parser only the expression slice it owns. The same
lookahead is shared by `completed-input-template-corridor.ts`, so HTML
interpolation and JavaScript template literals agree on `${...}` delimiter
truth without asking EOF to stand in for a maybe-closed hole.

Escaped text uses the framework parser's cooked string law. A `${` opener is
escaped only when preceded by an odd run of backslashes; even runs leave a
cooked backslash part and still open interpolation. Interpolation parts,
template-literal cooked chunks, and string literal escapes all share
`unescapeExpressionCode` / `cookExpressionStringSegment` from
`expression-scanner.ts` so runtime-shaped `Interpolation.parts` and
`TemplateExpression.cooked` do not drift from Aurelia's parser tests.

Interpolation publication is a separate frame from boundary extraction. The
frame owns active-hole selection, suppressed-hole promotion when the cursor is
outside all holes, strict missing-close publication, and absolute source-span
rebasing. If future work needs more interpolation scanner residue, add it beside
that publication frame rather than weakening the completed-input parser or
reintroducing nullable span fallbacks.

## Important Provisional Decisions

- The parser has been trimmed away from caller-side selection and non-owning
  transfer, but its grammar corridors and recovery publication still deserve a
  deeper audit against runtime grammar and the new inquiry/value-site substrate.
- `IsFunction` currently shares the property-like grammar core. If function-only
  grammar or recovery ever diverges materially, split it at the corridor level,
  not by duplicating the whole parser.
- Iterator tails after `;` are intentionally preserved as raw visibility rather
  than fully parsed grammar. That is a runtime-shaped split point and may stay
  optional tooling enrichment.
- Interpolation currently publishes:
  - ordered closed holes
  - one active hole companion
  - later suppressed malformed-hole visibility
  This is enough for honest parser-owned recovery today. If later consumers
  need richer interpolation scanner residue, add a dedicated scan-state carrier
  beside the current hole carriers instead of overloading the existing
  boundary-state objects.
- Aurelia's runtime parser can accept a final interpolation hole at EOF. The
  semantic-runtime parser keeps that framework behavior visible as pressure but
  publishes a successful expression with a missing interpolation `}` as an
  interpolation frontier. That gives authoring tools honest incomplete-input
  truth while preserving the parsed expression subtree.
- Runtime/compiler consumers that need Aurelia-accepted expression semantics
  should not weaken the parser publication to get it. The template layer owns
  that projection in `../template/expression-parse-projection.ts`, so the parse
  product can keep a companion/frontier state while binding data-flow still
  spends the runtime-accepted expression lane.
- Inquiry follows the same split: a final missing interpolation close can stay
  visible as cursor-info/diagnostic truth without suppressing expression-scope
  completions for the accepted expression body.
- Cursor-aware interpolation does not create a second AST family. It uses the caller's active offset to choose the
  active companion hole while preserving the same ordered closed/suppressed hole model.
- `parse()` still defaults to `IsProperty`. If later callers need a true
  tri-state of explicit family, inferred family, and parser-declined ownership,
  grow that above the parser in the caller-owned template/compiler layer.

## What The Parser Explicitly Does Not Own

- Binding-command-to-entry-family ownership policy.
- Text-node vs attribute interpolation provenance.
- Multi-binding splitting for semicolon-separated custom-attribute syntax.
- Attribute-pattern selection and normalized attribute syntax.
- Runtime instruction spend or binding materialization.

Those are template/compiler concerns above the parser.

## Integration Boundary

The parser itself is meant to stay stable while template/compiler callers evolve.
Current handoff status, template/compiler ownership seams, and integration pressure live in
[INTEGRATION.md](./INTEGRATION.md).

Keep this README focused on parser contract and ownership. If a note is mainly
about how current compiler callers have or have not spent the parser yet, it
probably belongs in `INTEGRATION.md` instead.

## Current Integration Slice

`../template/value-site.ts` and
`../template/value-site-materializer.ts` are now the compiler-owned
value-site layer above the parser.

That layer decides, for each authored value site:

- which authored site family this is
- whether the parser owns the site
- which parser entry family to invoke when it does
- when ownership is transferred to a secondary grammar or command-owned carrier
- which provenance stays attached to the authored site above the parser

The parser should continue to receive one expression-owned value at a time with
an entry family. Non-owning transfer stays above it. It should not become aware
of semicolon-separated multi-binding strings, attribute-pattern policy, or
text-vs-attribute interpolation distinctions.

The current integration still carries a product-detail pressure: parser results
are rich in-process objects attached to template value-site emissions and parse
products. The kernel product envelope records only the product handle, kind,
identity, address, provenance, and claims. If inquiry later needs durable parser
publication expansion, add a typed product-detail layer for parser publications
rather than serializing arbitrary parser objects through `MaterializedProduct`.

## If You Need To Change Something

- Grammar or recovery law:
  start in the relevant completed-input corridor or `interpolation-parser.ts`.
- Public result shape:
  start in `parse-result-algebra.ts` and `parse-result-inspection.ts`.
- Caller ownership:
  start in the template/compiler value-site layer above the parser.
- Span/provenance or parser-local retained state:
  start in `ast.ts`, `completed-input-parser-state.ts`, or
  `parse-companion-state.ts`.

When in doubt, preserve the separation:

- caller chooses ownership
- parser publishes parsing truth
- template/compiler layers spend authored-site provenance above that
