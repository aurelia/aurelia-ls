# I18n Substrate

This folder owns semantic-runtime products for Aurelia i18n concepts that need to be queryable above configuration and
template syntax.

## Current Shape

`translation-catalog-materialization.ts` reads static `I18nConfiguration` `initOptions.resources` contributions after
configuration recognition, including direct `customize(...)` assignments such as
`options.initOptions = { resources: ... }` and `options.initOptions.resources = ...`. When the static evaluator can close the resource object, nested resource entries become
`I18nTranslationKey` products with locale, namespace, key, source address, identity, provenance, and a typed product
detail slot. `translation-key-product-records.ts` owns the kernel record envelope for those products so catalog
discovery stays separate from identity/provenance/materialization emission.

The first catalog consumers are the public `I18nTranslationKeys` app query, authoring verification, and template
authoring completion for the i18n `t` binding command. Completion receives translation key product handles from the
app-world emission and offers `i18n-translation-key` candidates for static `t="..."` values. The query projects compact
rows with project key, locale, namespace, key, source kind, and optional handles; authoring expected effects can use the
same rows to verify plugin-registration recipes without comparing generated source text. This is a product lane, not a
template answer special case: future hover, definition, diagnostics, rename, or translation coverage inquiries should
read the same key products.

`translation-binding-groups.ts` is the shared positive/negative rendering primitive for i18n `TranslationBinding`
lifecycles. It groups rendered `TranslationBinding` products by the same target element to mirror i18n's
`_getBinding(...)` handoff, where `t-params.bind` mutates the target element's translation binding through
`useParameter(...)`. `key-evaluation-result.ts` mirrors the framework `I18nKeyEvaluationResult` parser and
`TranslationBinding._preprocessAttributes(...)` target-defaulting step for static key expressions, including
semicolon-separated segments, `[title]key` attribute targets, `[text]`/`[html]` aliases, and the default
`textContent`/`img.src` target. `api.I18nTranslationBindings` exposes those groups as row facts with the rendered
element tag, static/dynamic key shape, normalized target properties and target kinds, parameter presence, and lifecycle
issue count; authoring verification uses the same rows through `i18n-translation-binding` expected effects.
Framework i18n also uses expression-parser `CustomExpression` as an opaque carrier for static translation attribute
raw values: the translation binding command creates it, and `TranslationBinding.create(...)` reparses its value as
interpolation before binding. Treat `CustomExpression` pressure in this lane as i18n key/binding semantics first, not
as a generic unsupported expression overlay problem.

`parseI18nTranslationKeyInterpolation(...)` owns that raw-key parser entry for both static key validation and the
opt-in compiler projection. The latter carries the original string plus its exact interpolation result (including
known absence) through the existing instruction/handoff path. AOT realizes the genuine CustomExpression and serves
its remaining parser request from the generated lookup table. Bound keys/parameters already use ordinary AST
projection. This does not add lifecycle simulation or a generic Custom-expression escape hatch.

`translation-binding-issues.ts` owns the framework-grounded `TranslationBinding.create/bind` diagnostic lane. It consumes
the shared groups after runtime rendering and template-scope construction, then emits runtime binding issues for missing
translation keys (`AUR4000`), duplicate parameter binding (`AUR4001`), and key expressions with types outside
the accepted string and nullish values (`AUR4002`). The framework converts null and undefined keys to an empty
string before checking the value. The failure boundary is the i18n runtime binding lifecycle, while the API
consumes the resulting `RuntimeBindingIssue` products through the shared template diagnostic lane.
Rendered `TranslationBinding` products remain expression-visible so cursor, overlay, and source-expression consumers can
ask the right view-model versus parameter-scope question. Translation key bindings stay lifecycle-owned, while
`t-params.bind` also publishes source-only data-flow so its parameter object type remains queryable. Neither form owns a
generic value-channel, and neither should emit generic open seams for missing accessors or observers.
The key and parameter expression lifecycles are intentionally different. Framework `TranslationBinding.bind` evaluates
the dynamic key expression without first calling `astBind(...)`, so binding behaviors such as `& state` unwrap during
key type diagnostics instead of changing the key source scope. Framework `ParameterBinding.bind` does call
`astBind(...)`, but does not implement `useScope`: `& state` therefore does not switch parameter evaluation away from
the view-model scope in the current runtime. Parameter bindings do support `signal` through `handleChange`, but not
throttle/debounce's `limit` hook. `template/runtime-binding-capabilities.ts` owns these independent concrete-binding
facts; executing `astBind` is not sufficient evidence of every binding-behavior capability. Both lifecycles still enter
through the shared runtime binding source-expression projector. The resource plan does not invent bind-time behavior
applications or converter binding for evaluate-only keys. It still retains both behavior and converter resource demand
for the framework's `astUnbind` teardown: no Bind phase is represented by null bind reachability, not removal of the
resource. Behavior cleanup without prior bind state remains explicitly open (a callback can even throw), while explicit
converters still participate in evaluation. This follows current runtime behavior, not a promise to extend i18n/state
compatibility upstream.

## Version review: translation text output

The target name alone does not describe the writer. In RC.0–RC.2 the
[translation binding](https://github.com/aurelia/aurelia/blob/4ff6090659/packages/i18n/src/t/translation-binding.ts#L306-L334)
passes even `textContent` through an HTML parser. At the pinned master revision,
[#2424](https://github.com/aurelia/aurelia/commit/24e2aad3088c793ab878773175c5d538fcbe7c99) writes literal text for default and
`[text]` translations, as [documented](https://github.com/aurelia/aurelia/blob/af62886741/docs/user-docs/aurelia-packages/internationalization.md#L316-L365).
[#2562](https://github.com/aurelia/aurelia/commit/5171a561b40da3634c64d020d856c9c99f6fba03) can reuse an existing translation-owned
text node; it does not change this distinction. The [native integration tests](https://github.com/aurelia/aurelia/blob/af62886741/packages/__tests__/src/i18n/t/translation-integration.spec.ts#L173-L294)
cover tag-shaped text, HTML precedence in both orders, empty values, and node reuse.

The `i18n-text` review joins actual rendered bindings to the existing catalog. It keeps a marker for
static strings containing tag-like text or HTML character references, not the translated string. For example, `<span t="welcome">`
with `welcome: '<b>Hello</b>'` merits review: if that entry is used, the tags become visible characters.
Likewise, `Tom &amp; Mary` can display the five characters `&amp;` instead of one ampersand.
A plain `Tom & Mary` is not a candidate. Check the wording in each affected locale.
A comparison does not select a language, resolve fallback,
predict live DOM contents, diagnose a security issue, or recommend switching to HTML.

The [review tests](../../test/framework-versions-i18n.test.ts) exercise a single registered customization,
the `translation` namespace and one static text target. Dynamic or missing values remain unverified,
not unchanged. Parameterized, compound and interpolated keys, custom lookup settings,
ambiguous registrations, image sources, and HTML-capable targets stay outside this check. Existing
key completion and binding lifecycle diagnostics do not depend on these review restrictions.

## Boundaries

- I18n syntax visibility remains in `template/built-in-syntax-catalog-materializer.ts`, because translation attribute
  aliases change the compiler syntax catalog.
- Translation-key catalog materialization belongs here, because it is configuration-owned data that later template
  inquiries and authoring verification consume.
- Top-level `I18nConfiguration` option shape belongs to `configuration/configuration-option-shape-issues.ts`. Do not
  make the catalog accept invalid shortcuts such as top-level `resources`; the framework places translation resources
  under `initOptions.resources`.
- Translation-binding lifecycle products and diagnostics belong here, but only after renderer output has established
  the target element and parameter/key bindings that Aurelia would join through `TranslationBinding.useParameter(...)`.
- Dynamic loaders, backend plugins, and runtime language switching should remain open seams until a framework-grounded
  product exists for them.
- Imported JSON resource modules use the evaluator's asset-module source-span helper over the shared kernel
  `AuthoredSourceTextCache`, so key products can point back to authored JSON property spans instead of the generated
  `export default ...` wrapper. HTML/CSS asset string mappings remain out of scope for this folder.
