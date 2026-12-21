import { frameworkInstallation } from './installation.js';
import {
  CANDIDATE_PROFILE,
  FREEZE_PROFILE,
  isFullPreview,
  type FullPreview,
  frameworkRevision,
  isRouterRedesignProfile,
  publishedFrameworkTarget,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkPackage,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
  type SemanticFrameworkTarget,
} from './versions.js';

const compiler = '@aurelia/template-compiler';
const parser = '@aurelia/expression-parser';
const html = '@aurelia/runtime-html';
const runtime = '@aurelia/runtime';
const conventions = ['@aurelia/vite-plugin', '@aurelia/plugin-conventions'];
const webpack = ['@aurelia/webpack-loader', '@aurelia/plugin-conventions'];
const preprocess = ['@aurelia/plugin-conventions'];
const router = ['@aurelia/router', '@aurelia/route-recognizer', html];
const translation = ['@aurelia/i18n'];
const kernel = ['@aurelia/kernel'];
const observation = [runtime];
const vite = ['@aurelia/vite-plugin'];
const validation = ['@aurelia/validation'];
const validationHtml = ['@aurelia/validation-html'];
const fetchClient = ['@aurelia/fetch-client'];
const dialog = ['@aurelia/dialog'];
const virtual = ['@aurelia/ui-virtualization'];
const compatibility = ['@aurelia/compat-v1'];
const statePlugin = ['@aurelia/state'];
const plugins = new Set<readonly string[]>([translation, validation, validationHtml, fetchClient, dialog, virtual, compatibility, statePlugin]);

// Evidence cells, not a version ordering. Do not assign a change to an untested later release.
// One package can select a spelling; an instruction consumed by another package needs the pair.
const rules = {
  'computed-setter-lookup': [observation, 'Preserve the setter and subsequent updates under configured automatic computed tracking (#2624).'],
  'fetch-retry-replacement-budget': [fetchClient, 'Keep the retry budget when an interceptor replaces a request (#2626).'],
  'portal-callback-context': [[html], 'Use the current portal binding context without writing back an implicit override (#2629).'],
  'hydration-child-view': [[html], 'Keep nested custom element targets with the owning view during hydration (#2628).'],
  'stop-from-started': [[html], 'Honor a stop requested from au-started after asynchronous activation (#2625).'],
  'router.cancel-subscriber': [router, 'Keep a guard redirect from overtaking a cancellation subscriber’s navigation (#2627).'],
  'bindable-inheritance': [[html], 'Keep subclass bindables local and inherit base declarations without sharing their map (#2612).'],
  'content-observer-inheritance': [[html], 'Inherit children and slotted observers by field without sharing registrations (#2612).'],
  'watch-inheritance': [[html], 'Collect inherited watch decorators from each declaring class (#2577).'],
  'di-scoped-disposal': [[html], 'Dispose retired uncached views without removing borrowed scoped registrations (#2557).'],
  'observable-field-instance': [observation, 'Read the initial observable field value on each instance (#2548).'],
  'observable-config-types': [observation, 'Type object-form observable decorators separately on classes and fields (#2457).'],
  'vite-convention-decorators': [conventions, 'Handle convention-generated decorators before Vite 8 Oxc (#2449).'],
  'vite-hmr-controllers': [conventions, 'Retain existing controllers across consecutive hot updates (#2378).'],
  'vite-drive-casing': [vite, 'Normalize same-drive Windows module IDs before filtering (#2420).'],
  'collection-count-resubscribe': [observation, 'A detached count observer can miss the first change back after a gap (#2439, #2584).'],
  'array-index-resubscribe': [observation, 'Refresh array indexes when observation starts or resumes (#2610).'],
  'array-assignment-growth': [observation, 'Grow arrays for index and length assignments through Aurelia (#2558).'],
  'batch-notifications': [observation, 'Preserve collection and value changes across batch boundaries (#2541).'],
  'computed-getter-options': [observation, 'Normalize empty and function-valued getter dependency options (#2456).'],
  'computed-nullable-deep': [observation, 'Allow a deep computed dependency to be null or undefined (#2476).'],
  'observed-array-arguments': [observation, 'Preserve array method arguments in proxy-observed reads (#2611).'],
  'observed-record-keys': [observation, 'Track record fields named __raw__, constructor or __proto__ during proxy observation (#2608).'],
  'observed-null-prototype': [observation, 'Wrap null-prototype records during proxy observation (#2470).'],
  'keyed-method-receiver': [observation, 'Keep keyed method receivers, tracking and listener callbacks (#2472).'],
  'promise-after-detach': [[html], 'Ignore late promise settlements after detaching the view (#2572).'],
  'if-dispose-uncached': [[html], 'Dispose uncached if views after deactivation (#2464).'],
  'hydrate-lifecycle': [[html], 'Start hydrated applications through the ordinary lifecycle (#2561).'],
  'hydration-nested-targets': [[html], 'Exclude nested binding targets while hydrating the outer view (#2613).'],
  'portal-callback-types': [[html], 'Declare a resolved Element for portal lifecycle callbacks (#2569).'],
  'portal-deactivation-target': [[html], 'Serialize portal moves and pass the previous target to leaving callbacks (#2569).'],
  'with-view-reattach': [[html], 'Reuse the with view on reattachment (#2603).'],
  'repeat-row-reattach': [[html], 'Reuse retained repeat rows on owner restart (#2570).'],
  'compat-computed-from-types': [compatibility, 'Declare the computedFrom getter decorator result as any instead of void.'],
  'computed-decorator-types': [observation, 'Return any from the computed decorator factory (#2382).'],
  'computed-universal-types': [observation, 'Declare both getter and method decorator signatures on the computed factory result (#2412).'],
  'watch-method-types': [[html], 'Type the watch callback against observed values and the component (#2412).'],
  'element-define-types': [[html], 'Remove obsolete define from custom element view-model types (#2444).'],
  'compose-flush-mode': [[html], 'Consume flush-mode on au-compose instead of forwarding it (#2376).'],
  'self-reference-warning': [[compiler], 'Warn on a direct self-reference in the development compiler (#2361).'],
  'computed-method': [observation, 'Support method observation with @computed and @astTrack (#2382).'],
  'computed-empty-deps': [observation, 'Treat an explicit empty computed dependency list as an override (#2374).'],
  'observation-watch-immediate': [observation, 'Subscribe without invoking the initial callback when immediate is false (#2377).'],
  'computed-deep-cycle': [observation, 'Handle cyclic values during deep observation (#2442).'],
  'queue-configuration': [observation, 'Expose task queue configuration APIs (#2421).'],
  'show-detach-guard': [[html], 'Avoid applying a queued show update after detachment (#2421).'],
  'di-class-local': [kernel, 'Isolate dependency caches and injection metadata between classes (#2440).'],
  'di-interface-error': [kernel, 'Report an unregistered DI interface distinctly (#2438).'],
  'vite-explicit-html': [conventions, 'Rewrite explicit default HTML imports via the template hook (#2386).'],
  'vite-command-html': [vite, 'Choose virtual HTML specifiers by Vite command rather than mode (#2417).'],
  'vite-dev-resolution': [vite, 'Scope development resolution to bare Aurelia imports (#2419).'],
  'vite-standard-decorators': [vite, 'Offer a separate standard decorator transform before Oxc (#2449).'],
  'validation-typed-rules': [validation, 'Retain stronger property and object types in validation rules (#2389).'],
  'validation-email-deprecated': [validation, 'Deprecate PropertyRule.email() (#2387).'],
  'validation-scope-guards': [validation, 'Write and forward optional call and ancestor fields in validation ASTs (#2471).'],
  'validation-message-key': [validation, 'Keep protected _messageKey writes visible to production validation rules (#2618).'],
  'validation-object-results': [validationHtml, 'Keep separate results for objects sharing a property and rule (#2602).'],
  'validation-object-trigger': [validationHtml, 'Scope change-after-first-validation triggers to each object (#2602).'],
  'fetch-retry': [fetchClient, 'Skip aborted requests and restrict default retries to idempotent methods (#2554).'],
  'fetch-body-content-type': [fetchClient, 'Let form and URL-encoded bodies supply Content-Type ahead of defaults (#2555).'],
  'dialog-when-closed': [dialog, 'Preserve dialog result types through whenClosed overloads (#2412).'],
  'dialog-cancel-target': [dialog, 'Ignore cancel events from descendants of the standard dialog (#2579).'],
  'virtual-repeat-gap': [virtual, 'Account for static gaps in virtual-repeat (#2409).'],
  'virtual-repeat-measurement': [virtual, 'Calculate the trailing buffer for variable-size virtual rows (#2409).'],
  'virtual-repeat-observation': [virtual, 'Use a dedicated virtual repeater and observe inner collection changes (#2410).'],
  'virtual-repeat-detach': [virtual, 'Deactivate virtual rows on detach and dispose them with the repeater (#2573).'],
  'virtual-repeat-types': [virtual, 'Keep the virtual repeater declaration free of an unmet internal callback requirement (#2620).'],
  'compat-listener-types': [compatibility, 'Declare the exported compatibility ListenerBindingRenderer (#2620).'],
  'state-renderer-types': [statePlugin, 'Omit injected services from state renderer declarations (#2620).'],
  'i18n-renderer-types': [translation, 'Preserve the readonly translation bind renderer target in declarations (#2620).'],
  'router.context': [router, 'Support IContextRouter and explicit current-context paths (#2368, #2369).'],
  'router.eager-loading': [router, 'Support eager route loading (#2355).'],
  'router.load-receiver': [router, 'Set a string on the custom element\'s load target (#2391).'],
  'router.path-normalization': [router, 'Preserve rooted paths before context selection and normalize base paths (#2443).'],
  'router.containerless-viewport': [router, 'Render containerless viewports (#2413).'],
  'router.encoded-residue': [router, 'Keep child path residue encoded in the route recognizer (#2401).'],
  'router.empty-parent': [router, 'Delegate full paths through empty parents (#2418).'],
  'router.hash-root': [router, 'Recover the empty hash route on Back (#2396).'],
  'router.cancel-context': [router, 'Restore context after a canUnload veto (#2431).'],
  'router.node-title': [router, 'Allow assigning RouteNode.title in TypeScript (#2427).'],
  'let-underscores': [[compiler], 'Preserve underscores in let targets (#2446).'],
  'repeat-object-pattern': [[parser], 'Validate reserved names in repeat object patterns (#2448).'],
  'repeat-object-reactivity': [[parser, runtime, html], 'Expose reactive repeat object properties (#2448).'],
  'conventions-static-au': [conventions, 'Recognize static $au metadata structurally (#2450).'],
  'conventions-export': [conventions, 'Require an exported class for in-file convention discovery (#2455).'],
  'conventions-file-host': [preprocess, 'Supply file operations to the preprocessor explicitly (#2452).'],
  'conventions-html-hook': [preprocess, 'Allow an HTML transform to return imports and a template expression (#2468).'],
  'conventions-hmr-mode': [preprocess, 'Use the explicit isDev option for preprocessor hot updates (#2452).'],
  'vite-environment-mode': [vite, 'Consult the Vite environment mode when config.mode is absent (#2466).'],
  'vite-hmr-command': [conventions, 'Choose the generated hot-update hook by command instead of NODE_ENV (#2452).'],
  'vite-template-assets': [conventions, 'Process relative template asset URLs in Vite (#2468, #2473).'],
  'array-literal-context': [[parser], 'Restrict array destructuring to iterator declarations (#2471).'],
  'ancestor-missing-read': [[runtime], 'Handle absent named ancestor reads according to strictness (#2471).'],
  'linked-else': [[compiler, html], 'Continue a conditional chain through a linked else and if (#2453).'],
  'native-text': [[compiler, html], 'Bind interpolated native textarea and title content as text (#2563).'],
  'local-bindable-attributes': [[compiler], 'Reject duplicate effective attributes on local elements (#2621).'],
  'compiler-result-types': [[compiler], 'Reflect skipped compilation and flat host instructions in compiler declarations (#2620).'],
  'property-binding-ast-types': [[html], 'Include CustomExpression in PropertyBinding.ast (#2475).'],
  'attribute-link-target-types': [[html], 'Distinguish a present linkTarget from an omitted optional field (#2453).'],
  'repeat-double-types': [[html], 'Account for retained private state on Repeat (#2461).'],
  'recognizer-match-types': [['@aurelia/route-recognizer'], 'Return a list of recognized routes and pass a path to RecognizedRoute (#2355).'],
  'viewport-component-types': [['@aurelia/router'], 'Export the NavigationInstructionType declaration used by instruction tags (#2620).'],
  'symbol-predicate-types': [kernel, 'Narrow isSymbol to symbol instead of string (#2382).'],
  'plugin-instructions': [[compiler], 'Recognize numeric plugin instructions outside the core range (#2619).'],
  'repeat-array-adjacent-of': [[parser], 'Assign array repeat locals even without spaces around of.'],
  'constructor-terminator': [[parser], 'Accept a bare constructor before the end of an argument list.'],
  'optional-ancestor': [[parser, runtime], 'Guard the optional ancestor at its authored depth (#2471).'],
  'keyboard-z': [[html], 'Include z, 90 and 122 in the default key map (#2445).'],
  'keyboard-space-tab': [[html], 'Match space and tab to KeyboardEvent.key values U+0020 and Tab (#2614).'],
  'event-modifier-fallback': [[compiler], 'Try a registered listener pattern for modifier chains when no primary pattern or command wins (#2616).'],
  'array-result-reconnect': [[html], 'Reconnect unchanged arrays on content refresh (#2469).'],
  'i18n-text': [translation, 'Render text translations literally instead of parsing HTML (#2424).'],
  'router.convention-id': [router, 'Apply the revised convention route identity.'],
  'router.lazy-factory': [router, 'Recognize lazy route factories (#2556).'],
  'router.parent-boundary': [router, 'Exclude the parent itself from a relative eager lookup (#2593).'],
  'router.navigation-recovery': [router, 'Sequence navigation recovery and settle displaced loads (#2605).'],
  'router.navigation-state': [router, 'Write navigation state to browser history (#2591).'],
  'router.reload-state': [router, 'Keep navigation state when reloading the current history entry (#2591).'],
  'router.contextual-transition': [router, 'Apply a per-call transition plan at the requested context (#2589).'],
  'router.page-no-fallback': [router, 'Cancel a relative miss on a page without child routes or viewports before trying fallback (#2596).'],
  'router.query-only': [router, 'Retain the current route for query-only navigation (#2595).'],
  'router.native-click': [router, 'Leave downloads and non-self targets to the browser (#2594).'],
  'router.link': [router, 'Separate path and identity in the router redesign (#2595).'],
  'router.disabled-href-literal': [router, 'Leave href values as written when useHref is false (#2595, 00469d984e).'],
} as const;
type RuleId = keyof typeof rules;
type Release = Readonly<Partial<Record<RuleId, boolean>>>;

const rc0 = {
  'computed-setter-lookup': true,
  'fetch-retry-replacement-budget': false,
  'portal-callback-context': false,
  'hydration-child-view': false,
  'stop-from-started': true,
  'router.cancel-subscriber': true,
  'bindable-inheritance': false,
  'content-observer-inheritance': false,
  'watch-inheritance': false,
  'di-scoped-disposal': false,
  'observable-field-instance': false,
  'observable-config-types': false,
  'vite-convention-decorators': false,
  'vite-hmr-controllers': false,
  'vite-drive-casing': false,
  'collection-count-resubscribe': false,
  'array-index-resubscribe': false,
  'array-assignment-growth': false,
  'batch-notifications': false,
  'computed-getter-options': false,
  'computed-nullable-deep': false,
  'observed-array-arguments': false,
  'observed-record-keys': false,
  'observed-null-prototype': false,
  'keyed-method-receiver': false,
  'promise-after-detach': false,
  'if-dispose-uncached': false,
  'hydrate-lifecycle': false,
  'hydration-nested-targets': false,
  'portal-callback-types': false,
  'portal-deactivation-target': false,
  'with-view-reattach': false,
  'repeat-row-reattach': false,
  'compat-computed-from-types': false,
  'computed-decorator-types': false,
  'computed-universal-types': false,
  'watch-method-types': false,
  'element-define-types': false,
  'compose-flush-mode': false,
  'self-reference-warning': false,
  'computed-method': false,
  'computed-empty-deps': false,
  'observation-watch-immediate': false,
  'computed-deep-cycle': false,
  'queue-configuration': false,
  'show-detach-guard': false,
  'di-class-local': false,
  'di-interface-error': false,
  'vite-explicit-html': false,
  'vite-command-html': false,
  'vite-dev-resolution': false,
  'vite-standard-decorators': false,
  'validation-typed-rules': false,
  'validation-email-deprecated': false,
  'validation-scope-guards': false,
  'validation-message-key': false,
  'validation-object-results': false,
  'validation-object-trigger': false,
  'fetch-retry': false,
  'fetch-body-content-type': false,
  'dialog-when-closed': false,
  'dialog-cancel-target': false,
  'virtual-repeat-gap': false,
  'virtual-repeat-measurement': false,
  'virtual-repeat-observation': false,
  'virtual-repeat-detach': false,
  'virtual-repeat-types': true,
  'compat-listener-types': false,
  'state-renderer-types': false,
  'i18n-renderer-types': false,
  'router.context': false,
  'router.eager-loading': false,
  'router.parent-boundary': false,
  'router.load-receiver': false,
  'router.path-normalization': false,
  'router.containerless-viewport': false,
  'router.encoded-residue': false,
  'router.empty-parent': false,
  'router.hash-root': false,
  'router.cancel-context': false,
  'router.node-title': false,
  'let-underscores': false,
  'conventions-static-au': false,
  'conventions-export': false,
  'conventions-file-host': false,
  'conventions-html-hook': false,
  'conventions-hmr-mode': false,
  'vite-environment-mode': false,
  'vite-hmr-command': false,
  'vite-template-assets': false,
  'array-literal-context': false,
  'ancestor-missing-read': false,
  'repeat-object-pattern': false,
  'repeat-object-reactivity': false,
  'linked-else': false,
  'native-text': false,
  'local-bindable-attributes': false,
  'compiler-result-types': false,
  'property-binding-ast-types': false,
  'attribute-link-target-types': false,
  'repeat-double-types': false,
  'recognizer-match-types': false,
  'viewport-component-types': false,
  'symbol-predicate-types': false,
  'plugin-instructions': false,
  'repeat-array-adjacent-of': false,
  'constructor-terminator': false,
  'optional-ancestor': false,
  'keyboard-z': false,
  'keyboard-space-tab': false,
  'event-modifier-fallback': false,
  'array-result-reconnect': false,
  'i18n-text': false,
  'router.convention-id': false,
  'router.lazy-factory': false,
  'router.navigation-recovery': false,
  'router.navigation-state': false,
  'router.reload-state': false,
  'router.contextual-transition': false,
  'router.page-no-fallback': false,
  'router.query-only': false,
  'router.native-click': false,
  'router.link': false,
  'router.disabled-href-literal': false,
} satisfies Record<RuleId, boolean>;
const rc1 = {
  ...rc0,
  'computed-setter-lookup': false,
  'recognizer-match-types': true,
  'symbol-predicate-types': true,
  'vite-hmr-controllers': true,
  'compat-computed-from-types': true,
  'computed-decorator-types': true,
  'compose-flush-mode': true,
  'self-reference-warning': true,
  'computed-method': true,
  'computed-empty-deps': true,
  'observation-watch-immediate': true,
  'vite-explicit-html': true,
  'validation-typed-rules': true,
  'router.context': true,
  'router.eager-loading': true,
  'router.load-receiver': true,
};
const rc2 = {
  ...rc1,
  'vite-convention-decorators': true,
  'vite-drive-casing': true,
  'collection-count-resubscribe': true,
  'compat-computed-from-types': false,
  'computed-decorator-types': false,
  'computed-universal-types': true,
  'watch-method-types': true,
  'element-define-types': true,
  'computed-deep-cycle': true,
  'queue-configuration': true,
  'show-detach-guard': true,
  'di-class-local': true,
  'di-interface-error': true,
  'vite-command-html': true,
  'vite-dev-resolution': true,
  'vite-standard-decorators': true,
  'validation-email-deprecated': true,
  'dialog-when-closed': true,
  'virtual-repeat-gap': true,
  'virtual-repeat-measurement': true,
  'virtual-repeat-observation': true,
  // Only RC.2 introduced the iterator interface with the missing member.
  'virtual-repeat-types': false,
  'router.path-normalization': true,
  'router.containerless-viewport': true,
  'router.encoded-residue': true,
  'router.empty-parent': true,
  'router.hash-root': true,
  'router.cancel-context': true,
  'router.node-title': true,
  'keyboard-z': true,
  'let-underscores': true,
  'conventions-static-au': true,
  'repeat-object-pattern': true,
  'repeat-object-reactivity': true,
  'router.convention-id': true,
};
const master = {
  ...rc2,
  'stop-from-started': false,
  'property-binding-ast-types': true,
  'attribute-link-target-types': true,
  'repeat-double-types': true,
  'validation-scope-guards': true,
  'watch-inheritance': true,
  'di-scoped-disposal': true,
  'observable-field-instance': true,
  'observable-config-types': true,
  // #2584 restores delivery without retaining an owner subscription as RC.0/.1 did.
  'collection-count-resubscribe': false,
  'array-assignment-growth': true,
  'batch-notifications': true,
  'computed-getter-options': true,
  'observed-null-prototype': true,
  'computed-nullable-deep': true,
  'keyed-method-receiver': true,
  'promise-after-detach': true,
  'if-dispose-uncached': true,
  'hydrate-lifecycle': true,
  'portal-callback-types': true,
  'portal-deactivation-target': true,
  'repeat-row-reattach': true,
  'conventions-export': true,
  'conventions-file-host': true,
  'conventions-html-hook': true,
  'conventions-hmr-mode': true,
  'vite-environment-mode': true,
  'vite-hmr-command': true,
  'vite-template-assets': true,
  'array-literal-context': true,
  'ancestor-missing-read': true,
  'linked-else': true,
  'native-text': true,
  'repeat-array-adjacent-of': true,
  'constructor-terminator': true,
  'optional-ancestor': true,
  'array-result-reconnect': true,
  'router.lazy-factory': true,
  'i18n-text': true,
  'fetch-retry': true,
  'dialog-cancel-target': true,
  'virtual-repeat-detach': true,
};
const originalRedesign = {
  'router.parent-boundary': true,
  'router.navigation-recovery': false,
  'router.navigation-state': true,
  'router.reload-state': false,
  'router.contextual-transition': true,
  'router.page-no-fallback': false,
  'router.query-only': true,
  'router.native-click': true,
  'router.context': true,
  'router.eager-loading': true,
  'router.load-receiver': true,
  'router.path-normalization': true,
  'router.containerless-viewport': true,
  'router.encoded-residue': true,
  'router.empty-parent': true,
  'router.hash-root': true,
  'router.cancel-context': true,
  'router.node-title': true,
  'router.convention-id': true, 'router.lazy-factory': true, 'router.link': true,
  'router.disabled-href-literal': false,
};
const freeze = {
  ...master, ...originalRedesign, 'router.disabled-href-literal': true,
  'keyboard-space-tab': true,
  'event-modifier-fallback': true,
  'validation-message-key': true,
  'validation-object-results': true,
  'validation-object-trigger': true,
  'fetch-body-content-type': true,
  'bindable-inheritance': true, 'content-observer-inheritance': true,
  'router.navigation-recovery': true, 'router.page-no-fallback': true, 'router.reload-state': true,
  'router.cancel-subscriber': false,
  'virtual-repeat-types': true,
  'compat-listener-types': true,
  'state-renderer-types': true,
  'i18n-renderer-types': true,
  'array-index-resubscribe': true,
  'observed-array-arguments': true,
  'observed-record-keys': true,
  'hydration-nested-targets': true,
  'with-view-reattach': true,
  'local-bindable-attributes': true,
  'compiler-result-types': true,
  'viewport-component-types': true,
  'plugin-instructions': true,
};
const releases: Readonly<Record<SemanticFrameworkTarget, Release>> = {
  '2.0.0-rc.0': rc0,
  '2.0.0-rc.1': rc1,
  '2.0.0-rc.2': rc2,
  'master-af62886741': master,
  [FREEZE_PROFILE]: freeze,
  [CANDIDATE_PROFILE]: {
    ...freeze,
    'computed-setter-lookup': true,
    'fetch-retry-replacement-budget': true,
    'portal-callback-context': true,
    'hydration-child-view': true,
    'stop-from-started': true,
    'router.cancel-subscriber': true,
  },
  'redesign-2595': originalRedesign,
  'redesign-2595-a46dfd2565': { ...originalRedesign, 'router.disabled-href-literal': true },
};

export function frameworkTargetRule(target: SemanticFrameworkTarget, id: RuleId): boolean | undefined {
  return releases[target][id];
}

// Separate from the #2610 first-listener decision. A peer can retain
// an interim item on these tested endpoints; do not infer later pins.
const nestedIndexWitnesses = new Set<string>(['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE, CANDIDATE_PROFILE]);

export function hasNestedIndexWitness(selection: SemanticFrameworkSelection, base: SemanticFrameworkProfile): boolean {
  const profile = isRouterRedesignProfile(selection.profile) ? base : selection.profile;
  if (profile !== 'installed') return nestedIndexWitnesses.has(profile);
  const owners = selection.packages.filter(edge => edge.name === runtime && edge.kind !== 'type'
    && (edge.role === 'compiler' || edge.role === 'other'));
  return owners.length > 0 && owners.every(edge => edge.version != null && nestedIndexWitnesses.has(edge.version));
}

const ruleIds = Object.keys(rules) as RuleId[];

function toolingRule(id: RuleId): boolean {
  const [owners] = rules[id];
  return owners === conventions || owners === vite;
}

// A changed declaration can invalidate a type claim without affecting the
// runtime. Other rules in the same package keep their own evidence.
// When an observer reads the actual overload or member shape it can
// corroborate a site even in a locally rebuilt package. Keep drift visible
// in the installation, not as a veto over this stronger, local proof.
const shapeChecked = new Set([
  'property-binding-ast-types', 'attribute-link-target-types', 'repeat-double-types',
  'recognizer-match-types', 'viewport-component-types', 'symbol-predicate-types',
  'observable-config-types',
  'compat-computed-from-types', 'computed-decorator-types', 'computed-universal-types',
  'element-define-types', 'watch-method-types', 'dialog-when-closed',
  'validation-typed-rules', 'validation-email-deprecated',
]);
const declarationLeaves = new Map<string, readonly string[]>([
  ['compiler-result-types', ['interfaces-template-compiler', 'template-compiler']],
  ['portal-callback-types', ['resources/template-controllers/portal']],
  ['compat-listener-types', ['compat-event']],
  ['state-renderer-types', ['state-templating']],
  ['i18n-renderer-types', ['t/translation-renderer']],
  ['virtual-repeat-types', ['iterate-binding', 'virtual-repeat']],
]);

function declarationRule(id: RuleId): boolean {
  return shapeChecked.has(id) || declarationLeaves.has(id);
}

// Keep optional package gaps out of unrelated projects. An unresolved
// request is still evidence of demand, even if its owner cannot be proved.
function relevantRule(id: RuleId, packages: readonly SemanticFrameworkPackage[]): boolean {
  const [owners] = rules[id];
  if (id === 'viewport-component-types' || id === 'recognizer-match-types') {
    // Low-level callers, not the installation of a registered router.
    return packages.some(row => row.kind !== 'dependency' && (row.name === owners[0] || row.specifier === owners[0]));
  }
  if (owners === preprocess) {
    // Vite's own nested library is not a user call to preprocess().
    return packages.some(row => row.role === 'other' && row.kind === 'value'
      && (row.name === preprocess[0] || row.specifier === preprocess[0]));
  }
  if (id.startsWith('vite-') && !packages.some(row => row.kind !== 'type'
    && (row.name === vite[0] || row.specifier === vite[0]))) return false;
  if (!plugins.has(owners) && owners !== kernel && !id.startsWith('vite-')) return true;
  return owners.some(name => packages.some(row => (row.kind !== 'type' || declarationRule(id))
    && (row.name === name || row.specifier === name)));
}

/** A profile cannot supply shared transform reach when command providers disagree. */
export function conventionRules(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  base: SemanticFrameworkProfile,
  provider: 'vite' | 'webpack' = 'vite',
): readonly SemanticFrameworkRule[] {
  if (packages.length === 0) return [];
  return ruleIds.filter(id => toolingRule(id) && (provider === 'vite' || id.startsWith('conventions-')))
    .map(id => selectRule(id, profile, packages, publishedRules, base, provider === 'webpack' ? webpack : rules[id][0]));
}

/** Class decorators execute at the declaring module, before app configuration
 * selects a compiler. Keep this subset on the same release evidence table. */
export function resourceMetadataRules(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  base: SemanticFrameworkProfile,
) {
  const state = (id: RuleId) => selectRule(id, profile, packages, publishedRules, base).state;
  return {
    bindableInheritance: state('bindable-inheritance'),
    contentInheritance: state('content-observer-inheritance'),
    watchInheritance: state('watch-inheritance'),
  };
}

/** Pure selection seam for testing a prospective *partial* rollover without adding a fake public release. */
export function frameworkRules(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  published: ReadonlyMap<string, Release> = publishedRules,
  base: SemanticFrameworkProfile = 'installed',
  tooling?: readonly SemanticFrameworkRule[],
): readonly SemanticFrameworkRule[] {
  const relevant = ruleIds.filter(id => relevantRule(id, packages));
  return relevant.map(id => {
    if (toolingRule(id) && tooling != null) {
      // Reuse the convention transform's exact decision. A dormant install
      // must neither override it nor close a missing active provider.
      return tooling.find(rule => rule.id === id) ?? selectRule(id, profile, [], published, base);
    }
    return selectRule(id, profile, packages, published, base);
  });
}

/** A target is a reading, not permission to change source. A freeze user
 * can replace a config, compiler and its helper in three different saves.
 * Require the implementing chain of this app, including dev variants of
 * both spelling owners, before dependent references are safe to edit. */
function hasPreviewSpelling(packages: readonly SemanticFrameworkPackage[], profile: FullPreview): boolean {
  const edges = packages.filter(row => row.kind !== 'type' && row.role === 'compiler');
  const compilers = edges.filter(row => row.specifier === compiler || row.name === compiler);
  const helpers = edges.filter(row => row.specifier === '@aurelia/kernel'
    && compilers.some(parent => parent.runtimeFile === row.importer));
  const selectors = edges.filter(row => row.specifier === html || row.name === html || row.name === 'aurelia');
  return compilers.length > 0 && compilers.every(row => helpers.some(helper => helper.importer === row.runtimeFile))
    && [...compilers, ...helpers, ...selectors].every(row => row.build?.variantFiles != null)
    && [...compilers, ...helpers, ...selectors].every(row => row.status === 'resolved' && row.version === '2.0.0-rc.2'
      && !row.viteRemap && !row.viteAliasRisk && !row.previewRequest && !row.build?.variantIssues?.length
      && row.build?.matches.includes(profile));
}

function selectRule(
  id: RuleId,
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  published: ReadonlyMap<string, Release>,
  base: SemanticFrameworkProfile,
  owners: readonly string[] = rules[id][0],
): SemanticFrameworkRule {
  const role = owners === router ? 'router' : toolingRule(id) ? 'tooling'
    : owners === preprocess || plugins.has(owners) ? 'other'
    : owners === kernel || owners === observation || declarationRule(id) || id === 'plugin-instructions' ? 'service' : 'compiler';
  const effective = isRouterRedesignProfile(profile) && role !== 'router'
    ? isRouterRedesignProfile(base) ? 'installed' : base : profile;
  const compilerOwnsEdits = id === 'let-underscores' || id === 'event-modifier-fallback';
  let enabled: boolean | undefined;
  let basis: string;
  if (effective !== 'installed') {
    enabled = releases[effective][id];
    basis = semanticFrameworkProfileLabel(effective) + ' (explicit)';
    if (isFullPreview(effective) && compilerOwnsEdits && !hasPreviewSpelling(packages, effective)) {
      return Object.freeze({
        ...describeRule(id, enabled, effective, basis + '. The installed compiler chain does not verify this preview for editing'),
        unverifiedTarget: true,
      });
    }
    if (effective === 'master-af62886741' && compilerOwnsEdits) {
      // The historical reading cannot prove which grammar or spelling
      // the application will actually use after an installation change.
      const actual = selectRule(id, 'installed', packages, published, 'installed');
      if (actual.state !== (enabled ? 'enabled' : 'disabled') || actual.unverifiedTarget) {
        return Object.freeze({
          ...describeRule(id, enabled, effective, basis + '. The installed compiler chain does not verify this reading for editing'),
          unverifiedTarget: true,
        });
      }
    }
  } else if (owners === router) {
    // The compiler worlds precede DI. Neither a router decorator nor an
    // arbitrary combination of package edges establishes a registration.
    basis = 'no verified RouterConfiguration registration';
  } else {
    // Framework services can come directly from a package API or via the
    // app runtime. Neither a router-only dependency nor tooling proves one.
    const rows = packages.filter(row => (role === 'service'
      ? row.role === 'other' || row.role === 'compiler' || (id === 'viewport-component-types' && row.role === 'router')
      : row.role === role)
      && (owners === preprocess ? row.kind === 'value' : row.kind !== 'type' || declarationRule(id)));
    const matched = owners.flatMap(name => rows.filter(row => row.name === name || row.specifier === name));
    const leaves = declarationLeaves.get(id);
    if (leaves && matched.some(row => row.declarationIssues?.some(file => file === 'dist/types/index.d.ts'
      || leaves.some(stem => file === 'dist/types/' + stem + '.d.ts')))) {
      return describeRule(id, undefined, effective, 'declarations differ from the advertised release; check the type owner');
    }
    // At the implementing import only: an explicit PR build may advertise
    // a published version without implementing that release's behavior.
    const preview = matched.some(row => row.previewRequest);
    const changed = (row: SemanticFrameworkPackage) =>
      row.build?.state === 'unrecognized' || row.build?.state === 'conflict';
    const conflict = matched.some(changed);
    // The legacy compiler delegates local spelling to kernel.camelCase.
    // Probe the compiler's own edge, not any unrelated kernel in the app.
    const kernels = compilerOwnsEdits
      ? rows.filter(row => row.kind === 'dependency' && row.specifier === '@aurelia/kernel'
        && matched.some(parent => parent.runtimeFile === row.importer))
      : [];
    const kernelUnverified = kernels.some(row => row.previewRequest || changed(row)
      || (row.status !== 'resolved' && matched.some(parent =>
        parent.runtimeFile === row.importer && parent.build?.state === 'matched')));
    // The listener grammar lives entirely in template-compiler. A different
    // kernel can affect DI, not which spelling this grammar accepts.
    const alteredKernel = id === 'let-underscores' && kernelUnverified;
    // A configured bundler alias can divert either the implementation or
    // the import that selected it. Never borrow remaps from another root.
    const selectors = role === 'compiler' ? rows.filter(row => row.name === 'aurelia' || row.name === html) : [];
    const contradicted = selectors.find(row => changed(row) || row.status === 'mismatch' || row.previewRequest);
    const remapped = [...matched, ...kernels, ...selectors].find(row => row.viteRemap || row.tsRemap);
    const versions = new Set(matched.map(row => row.version));
    const version = matched[0]?.version;
    const complete = owners.every(name => matched.some(row => row.name === name))
      && (role !== 'tooling' || matched.every(row => row.runtimeFile != null))
      && matched.every(row => row.status === 'resolved' || row.status === 'unsupported');
    if (!preview && !conflict && !contradicted && !alteredKernel && !remapped && complete && versions.size === 1 && version != null) {
      enabled = published.get(version)?.[id];
    }
    basis = remapped?.tsRemap ? 'TypeScript and bare JavaScript resolution disagree for ' + remapped.specifier + '; check the runtime import'
      : remapped ? 'Vite can redirect ' + remapped.specifier + '; verify the build and dev server'
      : preview ? 'preview dependency requested; the advertised version does not establish release behavior'
      : conflict ? 'implementation does not match the advertised release; verify the installed build'
      : contradicted ? 'the selected ' + contradicted.name + ' entry does not verify the implementation chain'
      : alteredKernel ? 'the compiler uses an unverified kernel implementation'
      : !complete ? 'missing or unresolved package evidence'
      : versions.size !== 1 ? 'mixed installed versions'
      : enabled == null ? 'unverified installed version' : 'installed ' + version;
    if (enabled != null && compilerOwnsEdits) {
      const risk = [...matched, ...kernels, ...selectors].find(row => row.viteAliasRisk);
      const selectorRisk = selectors.find(row => row.status !== 'resolved'
        || !row.build?.variantFiles || row.build.variantIssues?.length);
      if (risk || kernelUnverified || selectorRisk || [...matched, ...kernels].some(row => row.status !== 'resolved'
        || row.build?.state === 'unavailable' || row.build?.variantIssues?.length)) {
        if (risk) basis += '. Cannot rule out a Vite alias for ' + risk.specifier + '; verify the loaded compiler before editing';
        if (kernelUnverified) basis += '. Verify the kernel supplying command registrations before editing';
        if (selectorRisk) basis += '. Verify the ' + selectorRisk.name + ' entry and its conditional exports before editing';
        return Object.freeze({
          ...describeRule(id, enabled, effective, basis),
          unverifiedTarget: true,
        });
      }
    }
  }
  return describeRule(id, enabled, effective, basis, owners);
}

function describeRule(
  id: RuleId,
  enabled: boolean | undefined,
  effective: SemanticFrameworkProfile,
  basis: string,
  owners: readonly string[] = rules[id][0],
): SemanticFrameworkRule {
  const [, description] = rules[id];
  const state = enabled == null ? 'unknown' : enabled ? 'enabled' : 'disabled';
  return Object.freeze({
    id, state, basis: effective === 'installed' ? 'installed' : 'explicit',
    explanation: description + ' ' + owners.join(' + ') + ': ' + basis + (basis.endsWith('.') ? '' : '.'),
  });
}

const publishedRules = new Map<string, Release>(
  Object.entries(releases).filter(([id]) => publishedFrameworkTarget(id) != null),
);

export function selectFramework(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  base?: SemanticFrameworkProfile,
  tooling?: readonly SemanticFrameworkRule[],
): SemanticFrameworkSelection {
  return summarize(profile, packages, frameworkRules(profile, packages, publishedRules, base, tooling));
}

/** Finalize only the installed router cells after DI, never the active compiler's rules. */
export function withRegisteredRouter(
  selection: SemanticFrameworkSelection,
  version: string | null,
  problem: string | null,
): SemanticFrameworkSelection {
  const release = problem == null && version != null ? publishedRules.get(version) : undefined;
  const basis = problem ?? (release == null ? 'unverified router version at registration' : 'registered router ' + version);
  const registered = new Map<string, SemanticFrameworkRule>();
  for (const id of ruleIds) {
    if (rules[id][0] === router) registered.set(id, describeRule(id, release?.[id], 'installed', basis));
  }
  return summarize(selection.profile, selection.packages, selection.rules.map(row => registered.get(row.id) ?? row));
}

function summarize(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  selected: readonly SemanticFrameworkRule[],
): SemanticFrameworkSelection {
  const unknown = selected.filter(row => row.state === 'unknown').length;
  const label = semanticFrameworkProfileLabel(profile);
  const { versions, preview, multipleCopies, conflicts, unverified, freezeEntries, candidateEntries, unresolvedTypes } = frameworkInstallation({ packages });
  const installed = versions.length > 1 ? 'Mixed installed versions' : versions.length === 0
    ? 'No established installed version' : (preview || conflicts || unverified ? 'Advertised version ' : 'Installed ') + versions[0];
  return Object.freeze({
    profile, label, revision: frameworkRevision(profile), packages, rules: Object.freeze(selected),
    observations: Object.freeze([]),
    summary: label + '. ' + installed + '; ' + unknown + ' of ' + selected.length + ' rules unresolved.'
      + (unresolvedTypes ? ' Unresolved type-only references: ' + unresolvedTypes + '.' : '')
      + (packages.some(row => row.viteRemap) ? ' Vite aliases, deduplication or link handling may redirect imports. Check the build and dev server.' : '')
      + (packages.some(row => row.tsRemap) ? ' TypeScript and bare JavaScript package resolution disagree.' : '')
      + (preview ? ' A dependency requests a PR build. Check the actual revision; the manifest version may describe an older release.' : '')
      + (candidateEntries ? ' Selected JS entries matching only ' + CANDIDATE_PROFILE + ': ' + candidateEntries + '.' : '')
      + (freezeEntries ? ' Selected JS entries matching only ' + FREEZE_PROFILE + ': ' + freezeEntries + '.' : '')
      + (conflicts ? ' Some implementations differ from the advertised release. Check the owning importers.' : '')
      + (multipleCopies.length === 0 ? '' : ' Found multiple physical copies of ' + multipleCopies.join(', ') + '. Check which modules the build loads.')
      + (profile === 'installed' ? '' : ' Explicit interpretation; installation unchanged.')
      + ' Resolution alone does not prove registration or runtime module identity.',
  });
}
