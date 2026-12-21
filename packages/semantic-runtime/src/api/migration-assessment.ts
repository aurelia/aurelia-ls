import { createHash } from 'node:crypto';
import { frameworkInstallation, type SemanticFrameworkInstallation } from '../framework/installation.js';
import {
  CANDIDATE_PROFILE, FREEZE_PROFILE, isFullPreview,
  isRouterRedesignProfile,
  type SemanticFrameworkObservation,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
} from '../framework/versions.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  SemanticRuntimeAnswerCoverage, SemanticRuntimeAnswerResult, type SemanticRuntimeAnalysisBasis, type SemanticRuntimeAnswer,
} from './contracts.js';
import { frameworkObservationKey, type SemanticFrameworkReport } from './framework-report.js';

export const SEMANTIC_MIGRATION_AREAS = Object.freeze([
  'templates', 'expressions', 'bindings', 'conventions', 'i18n', 'routing', 'declarations', 'services', 'other',
] as const);
export type SemanticMigrationArea = typeof SEMANTIC_MIGRATION_AREAS[number];
export type SemanticMigrationStatus = 'changed' | 'unknown' | 'unchanged' | 'gap';

export interface SemanticMigrationCounts {
  readonly changed: number;
  readonly unknown: number;
  readonly unchanged: number;
  /** Rule-level gaps, not additional authored sites. */
  readonly gap: number;
}

export interface SemanticMigrationProfile {
  readonly profile: SemanticFrameworkProfile;
  readonly label: string;
  /** Revision of the interpretation. Not a claim about installed bytes. */
  readonly revision: string | null;
}

export interface SemanticMigrationRow {
  /** A concise effect for one confirmed before/after pair. */
  readonly impact?: string;
  /** Scoped to the exact analysis basis, project and direction of comparison. */
  readonly id: string;
  readonly area: SemanticMigrationArea;
  readonly status: SemanticMigrationStatus;
  readonly rule: string;
  readonly placement?: SemanticFrameworkObservation['placement'];
  /** At least one active reading at this site has an unverified let target. */
  readonly unverifiedTarget?: true;
  /** Absolute path and half-open UTF-16 range; null for an unlocated rule gap. */
  readonly source: { readonly filePath: string; readonly start: number; readonly end: number } | null;
  readonly title: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly why: string;
  /** A verification step, not an authorized edit. */
  readonly review: string;
}

export interface SemanticMigrationAssessment {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly analysisBasis: SemanticRuntimeAnalysisBasis;
  readonly active: SemanticMigrationProfile;
  readonly target: SemanticMigrationProfile;
  /** Distinct advertised versions and unresolved non-type edges, not a global app version. */
  readonly installed: SemanticFrameworkInstallation;
  /** Router-only rows are still rule sites, not navigation placements. */
  readonly scope: 'framework' | 'router-only';
  readonly coverage: 'open' | 'complete';
  readonly summary: string;
  readonly limitations: readonly string[];
  readonly counts: SemanticMigrationCounts;
  readonly areas: readonly { readonly area: SemanticMigrationArea; readonly counts: SemanticMigrationCounts }[];
  readonly rows: readonly SemanticMigrationRow[];
}

// Review prompts explain the consequences of the owner's observations. No
// release thresholds, package selection or source matching belong here.
type Guide = readonly [area: SemanticMigrationArea, title: string, why: string, review: string];
const guides = new Map<string, Guide>([
  ['bindable-inheritance', ['bindings', 'Inherited component inputs',
    'A subclass declaration can affect which inputs its parent or a sibling accepts. A binding can update the host instead of the view model.',
    'Create each sibling first in separate runs. Check public aliases and callbacks. Declare shared inputs on the base, not on a sibling or a copied definition.']],
  ['content-observer-inheritance', ['bindings', 'Inherited child and slot observers',
    'Inherited observers may run more than once or be replaced when a subclass reuses the same field.',
    'Project and remove matching nodes on each sibling. Check callback counts. Use distinct fields when both observers are intended.']],
  ['watch-inheritance', ['bindings', 'Inherited watch registration',
    'The first constructor can decide which type receives a method watch. A class watch can affect another definition.',
    'Construct the base and each sibling first in separate runs. Change the observed value and check which callbacks fire and in what order.']],
  ['di-scoped-disposal', ['services', 'Scoped resolver lifetime',
    'A retired view can retain child registrations. A borrowed container must keep its owner’s scoped registrations.',
    'Remove a row or dispose an uncached branch. Verify child cleanup and that a new child resolves the owner’s instance. Check owner teardown separately.']],
  ['observable-field-instance', ['bindings', 'Observable field initialization',
    'The initial field value can come from another instance or change after a stacked decorator runs.',
    'Construct two instances before either field is read. Check distinct defaults, the first callback’s previous value and any stacked decorator transforms.']],
  ['observable-config-types', ['declarations', 'Observable decorator signatures',
    'Separate class and field signatures change return types and which explicit type arguments compile.',
    'Type-check object-form decorators on classes and fields. Try inferred types instead of explicit factory arguments. This is not a runtime change.']],
  ['vite-convention-decorators', ['conventions', 'Decorators added by conventions',
    'Even an undecorated component can acquire @customElement before Vite processes its source.',
    'Check the Vite version, decorator filters and any replacement transform. Load the served and production builds in a browser.']],
  ['vite-hmr-controllers', ['conventions', 'Consecutive hot updates',
    'A second hot update can lose a bound draft even if the first edit preserved it.',
    'Confirm hot replacement is active, edit a bound value, then change the module twice. Check the draft after both changes.']],
  ['vite-drive-casing', ['conventions', 'Windows drive casing in filters',
    'A difference in drive letter casing can change which modules match a transform filter.',
    'Compare actual Vite module IDs to include and exclude patterns. A different drive or project root remains different.']],
  ['array-index-resubscribe', ['bindings', 'Array index after reopening',
    'After an item moves back into its original slot, a stale editor can display the other item but write to the current one.',
    'Hide the only index reader, prepend an item, reopen, then remove it. Compare the display and both records after typing. Test a second reader during a nested batch separately.']],
  ['array-assignment-growth', ['bindings', 'Writing past the end of an array',
    'The written index, length and number of repeated rows can differ. This is not a change to direct JavaScript writes.',
    'With one item, write through the binding beyond the end. Verify the destination, the intervening slots and the rendered rows. Test shrinkage separately.']],
  ['batch-notifications', ['bindings', 'Updates after a batch',
    'The first operation after a batch can reuse stale collection changes. A nested batch also has its own delivery boundary.',
    'Remove an item in a batch, then append twice outside it. Check row order. If a nested batch reopens an editor, check unchanged array-index readings too and verify the saved record.']],
  ['computed-getter-options', ['bindings', 'Computed getter dependencies',
    'Calling the decorator with no arguments differs from explicitly disabling tracking. A function in deps differs from a shorthand selector on older runtimes.',
    'Read the getter through a binding. Change the selected dependency, then an incidental read. Check the first update and any startup error.']],
  ['computed-setter-lookup', ['bindings', 'Writing through a computed getter and setter',
    'After observation begins, a write can fail or succeed without refreshing the displayed value.',
    'Edit through the binding. Check the stored value, then change a dependency and check the display. A getter without a setter is still read-only.']],
  ['computed-nullable-deep', ['bindings', 'Deep observation of a missing model',
    'Loading, clearing or replacing the model can change which graph a computed getter observes.',
    'Start without the model, load it, change a nested field, clear it and replace it. Verify the old model no longer triggers an update.']],
  ['observed-array-arguments', ['bindings', 'Array arguments during observation',
    'A proxy-tracked calculation can return a different result from the same calculation on a plain array.',
    'Compare the bound result with the direct calculation, then mutate the array. Check omitted arguments separately from explicit undefined.']],
  ['observed-record-keys', ['bindings', 'Record fields during observation',
    'An own record field can collide with proxy bookkeeping or be skipped during observation.',
    'Use an actual own data property, as from JSON.parse. Compare the rendered value before and after each field changes.']],
  ['observed-null-prototype', ['bindings', 'Observing a null-prototype record',
    'A direct field read can work even when observing the same record through a getter fails while wrapping the receiver.',
    'Exercise a bound getter with populated data and compare a direct read. When rolling back, check startup and the next update separately.']],
  ['keyed-method-receiver', ['expressions', 'Method selected by a key',
    'Selecting a method by key can change which object it reads and which dependencies it tracks. Listeners can receive a bound callback instead of a bare function.',
    'Check the receiver, return value and next update. Exercise callbacks through the listener, not only direct calls.']],
  ['promise-after-detach', ['templates', 'Promise settling after a view closes',
    'A hidden branch can produce an unhandled rejection even if its final text looks correct after reopening.',
    'Hide the view with the promise pending, then resolve or reject it. Check for unhandled rejections and reopen the view.']],
  ['if-dispose-uncached', ['templates', 'Disposal of an uncached branch',
    'Deactivation and disposal are separate. Check whether closing this branch disposes its children.',
    'Hide, reopen and stop the app. Check child disposal and subscription counts, including asynchronous teardown.']],
  ['hydrate-lifecycle', ['services', 'Hydration startup and teardown',
    'Who owns teardown depends on whether hydration starts the application.',
    'Check isRunning and au-started after hydrate. Verify which operation deactivates the root before disposal.']],
  ['stop-from-started', ['services', 'Shutdown requested in au-started',
    'After asynchronous startup, awaiting start alone does not tell you whether shutdown has run.',
    'Keep the promise returned by stop. Await it separately and check that the intended root detaches once. If you request disposal, verify it too.']],
  ['hydration-child-view', ['bindings', 'Form fields in a hydrated child component',
    'A child and its next sibling can display the right initial text but write to different records after hydration.',
    'Edit each field separately. Check the saved record and the untouched sibling, then update both from the model. Include any as-element host.']],
  ['hydration-nested-targets', ['bindings', 'Targets inside nested hydrated views',
    'Hydration can wire a following field to the wrong input even if the first render looks correct.',
    'Round-trip the actual markup and scope. Edit nested and following inputs independently; inspect both model values, then update each from the model.']],
  ['portal-callback-context', ['templates', 'Which object receives portal callbacks',
    'The object a callback sees as this can differ from the value stored in the callback-context binding.',
    'Close the view, select a second record and reopen. Check this on entry and exit. Set and clear the override and check that the binding still holds what you supplied.']],
  ['portal-callback-types', ['declarations', 'Portal callback parameter type',
    'Portal configuration can use a selector. The callback receives a resolved element, not the selector string.',
    'Type-check handlers and direct test calls with the installed declarations. Do not pass an unresolved selector or null as the callback argument.']],
  ['portal-deactivation-target', ['templates', 'Portal leaving callbacks',
    'Cleanup can run against the destination rather than the element that contained the previous view.',
    'Move between two targets, log the callback arguments and check the final DOM. Repeat with a move requested from a callback.']],
  ['with-view-reattach', ['templates', 'Reopening a with view',
    'An unbound draft can survive reopening and be submitted for a different record. Replacing the model while visible is a separate case.',
    'Enter a draft, hide the branch, select another record and reopen. Check the submitted record and draft. For a nested portal, check the callback receiver as well as its arguments.']],
  ['repeat-row-reattach', ['templates', 'Reopening repeated rows',
    'A retained row can preserve child state even when the displayed text matches a freshly created row.',
    'Reopen the same rows, then replace or reorder them while hidden. Check identities and subscriptions, not only text.']],
  ['collection-count-resubscribe', ['bindings', 'Collection count after resubscribing',
    'After the last listener leaves, an in-place mutation can leave a stale comparison value. The next update back to the old count can be missed.',
    'Remove the last listener at 2 items, add one, restore the binding, then remove one. Check that the view or callback reports 2, not 3.']],
  ['compat-computed-from-types', ['declarations', 'Compatibility decorator result',
    'The declaration for computedFrom can lose type checking without a change to the compatibility JavaScript.',
    'Type-check wrappers that use the returned decorator. Check the actual return value before reading its members.']],
  ['computed-decorator-types', ['declarations', 'Computed factory result',
    'The factory can return any instead of a typed decorator, changing overload resolution and wrapper checks.',
    'Check explicit type arguments and typed factory wrappers. Type changes do not establish which dependencies are tracked.']],
  ['computed-universal-types', ['declarations', 'Computed method signature',
    'A factory result can have explicit signatures for both getters and methods.',
    'Type-check the decorated method and any code that passes the decorator to a wrapper.']],
  ['watch-method-types', ['declarations', 'Watch callback parameters',
    'Method decorator signatures can check new and previous values against the observed type.',
    'Type-check the callback parameters and check how the method is called. The signature does not establish delivery timing.']],
  ['element-define-types', ['declarations', 'Custom element define types',
    'The view-model declarations differ on the obsolete define member. It is not a runtime lifecycle callback.',
    'Check indexed access types and view-model property reads with the target declarations.']],
  ['compose-flush-mode', ['templates', 'Composition scheduling',
    'A value intended for the nested component can be consumed by the composition itself. Async composition can batch changes.',
    'Check the inner component’s inputs and activation order when the model changes. Test any dynamically chosen mode.']],
  ['self-reference-warning', ['templates', 'Recursive component warning',
    'A top-level reference to the same component may trigger a development warning, not a production rejection.',
    'Check for a terminating condition before the child is instantiated. Verify the development build separately.']],
  ['computed-method', ['bindings', 'Observed method',
    'The decorator can be unavailable or reject methods on the older runtime. A method can read dependencies when evaluated in a binding.',
    'Verify the decorator import, initial activation and updates after changing each property read by the method.']],
  ['computed-empty-deps', ['bindings', 'Empty computed dependency list',
    'An explicit empty list can stop dependency discovery for a computed getter.',
    'Change a dependency after first render. Confirm whether the getter should track it.']],
  ['observation-watch-immediate', ['bindings', 'Watch subscription',
    'With immediate: false, skipping the initial callback and delaying the subscription have different effects on the first write.',
    'Check callback counts before and after the first write, explicit start and disposal.']],
  ['computed-deep-cycle', ['bindings', 'Deep observation',
    'A cyclic object graph can overflow the stack on older runtimes. The type alone does not establish a cycle.',
    'Try an actual cycle and a repeated reference. Update a nested value after subscribing.']],
  ['queue-configuration', ['bindings', 'Task queue configuration',
    'A task queue API can be missing on the other runtime.',
    'Check imports against that runtime and test nested asynchronous work.']],
  ['show-detach-guard', ['bindings', 'Pending visibility update',
    'The element can detach before the pending style write runs.',
    'Toggle visibility and remove the view in the same update. Inspect the element after queued work completes.']],
  ['di-class-local', ['services', 'Inherited injection metadata',
    'An inherited cache or annotation can let a base and subclass share the wrong dependencies.',
    'Resolve the base first and the subclass first in separate runs. Check each injected value, not just construction.']],
  ['di-interface-error', ['services', 'Unregistered interface error',
    'A failed lookup can report a different error code. This does not imply the interface is registered.',
    'Check the missing-provider path, including any code that catches specific Aurelia errors.']],
  ['vite-explicit-html', ['conventions', 'Explicit HTML import',
    'The plugin can rewrite an explicit default import before Vite resolves the template.',
    'Inspect the resolved import and emitted template during both serve and build.']],
  ['vite-command-html', ['conventions', 'Vite command and mode',
    'A custom mode can cause serve and build to choose different HTML transforms.',
    'Check serve and build under the actual mode, including command-line overrides.']],
  ['vite-dev-resolution', ['conventions', 'Development resolution',
    'Development resolution can affect other dependencies with conditional exports.',
    'Check resolved Aurelia and third-party modules for both serve and build, including the default mode.']],
  ['vite-standard-decorators', ['conventions', 'Vite decorator transform',
    'Disabling the pre-transform can conflict with standard decorators and prevent startup.',
    'Check the Vite version and pre-transform. Verify decorator filters separately from conventions in serve and build.']],
  ['validation-typed-rules', ['declarations', 'Validation callback types',
    'A callback can see a more specific type. This is a type-checking change, not a validation verdict.',
    'Type-check callback parameters against the actual property type.']],
  ['validation-email-deprecated', ['services', 'Email rule deprecation',
    'A declaration can be deprecated without changing which addresses pass. It does not prove which development build runs.',
    'Check development warnings and your own address requirements before changing the validation rule.']],
  ['validation-scope-guards', ['expressions', 'Optional guards in stored validation expressions',
    'A round trip can turn run?.() into run(). An old writer can discard a guard that a new reader cannot recover.',
    'Check whether the payload contains optional calls or parent lookups. Round-trip a guarded example through the actual writer, reader and expression parser.']],
  ['validation-message-key', ['services', 'Custom validation messages in production',
    'A subclass can update the displayed key in development but leave a stale key in a minified package.',
    'Trigger two different failures in the production build. For RuleWithDynamicMessage, also check that an explicit message key still wins.']],
  ['validation-object-results', ['services', 'Whole-form validation across rows',
    'A valid first row can hide an invalid later row if both use the same property and rule.',
    'Submit a valid row followed by an invalid one sharing the rule. Submit twice. Compare the returned valid flag and each result’s object with the retained errors and the fields showing them.']],
  ['validation-object-trigger', ['bindings', 'First validation on a different row',
    'Editing another row can show errors before its own first blur or focusout.',
    'Validate the first row, edit the second and check before and after leaving its field. Switch the editor to another object with the same displayed value.']],
  ['fetch-retry', ['services', 'Retry decisions and cancellation',
    'A retry hook can run without a second request reaching the server. Retrying a write can apply it twice.',
    'Record the method, URL, headers and body on each attempt, then abort during the delay. Check custom doRetry decisions for POST and PATCH before replaying writes.']],
  ['fetch-retry-replacement-budget', ['services', 'Retry limit after replacing a request',
    'An interceptor that returns a new Request can give a failing operation a fresh retry allowance.',
    'Use a mock transport that fails twice with maxRetries set to 1. Check both requests and rule out a third. Do not retry a write unless the server can safely handle a replay.']],
  ['fetch-body-content-type', ['services', 'Content-Type for form submissions',
    'A client default can replace the multipart boundary or URL-encoded media type supplied by the browser.',
    'Inspect the outgoing Content-Type with the configured defaults and verify that the server reads the fields. Check explicit request headers separately.']],
  ['dialog-when-closed', ['declarations', 'Dialog close types',
    'A different declared return type can affect callers even when the dialog behaves the same.',
    'Type-check result handlers and test close, cancellation and rejection.']],
  ['dialog-cancel-target', ['services', 'Cancel inside a standard dialog',
    'Cancelling a file picker can dismiss the enclosing dialog and lose unsaved input.',
    'Check the active renderer. Cancel a file selection, then dismiss the dialog with Escape. Check the draft and cancellation callbacks separately.']],
  ['virtual-repeat-gap', ['templates', 'Virtual row spacing',
    'Spacing between rows can affect the visible range and scroll offsets.',
    'Inspect the first and last visible rows after scrolling with the actual CSS gap.']],
  ['virtual-repeat-measurement', ['templates', 'Trailing space after variable-size rows',
    'Measured rows can leave more scrollable space after the last item even when all of the rows fit.',
    'Use unequal row sizes with no gap. Check the last visible row and remaining scroll range before adding any spacing. Test the actual layout axis.']],
  ['virtual-repeat-observation', ['bindings', 'Virtual collection updates',
    'An inner collection change may refresh virtual rows even when a converter returns a new collection.',
    'Mutate the underlying collection without replacing it. Check row content and count with and without the converter.']],
  ['virtual-repeat-detach', ['bindings', 'Virtual row cleanup',
    'A removed virtual list can leave row bindings active. A returning row may need to subscribe again.',
    'Remove and restore the list with if.bind, then dispose it. Check row subscriptions, cleanup hooks and duplicate listeners after reattachment.']],
  ['virtual-repeat-types', ['declarations', 'Virtual repeater declaration',
    'A strict library check can fail because the iterator interface requires an internal method missing from the public class declaration.',
    'Check the package with skipLibCheck disabled. Do not implement or call the internal iterator callback to silence a declaration error.']],
  ['compat-listener-types', ['declarations', 'Compatibility listener renderer',
    'The renderer can exist in JavaScript while its re-export has no matching TypeScript declaration.',
    'Type-check the import with skipLibCheck disabled and check inferred exports of any wrappers. Verify the delegate target separately from the runtime-html listener.']],
  ['state-renderer-types', ['declarations', 'State renderer replacements',
    'Renderer types can require injected services that replacement renderers do not need, or expose fields absent from a production build.',
    'Type-check replacements against the correct state or dispatch target and render signature. Avoid relying on private service fields.']],
  ['i18n-renderer-types', ['declarations', 'Translation bind renderer target',
    'A readonly literal target can narrow instruction handling and reject writes that a number type allowed.',
    'Type-check renderer adapters and target assignments against itTranslationBind. This is separate from how translations render.']],
  ['router.context', ['routing', 'Context router support',
    'The scoped router token is not available in every release.',
    'Verify injection in the routed component, not just the root. Check relative links at each mount.']],
  ['router.eager-loading', ['routing', 'Eager route recognition',
    'Eager loading can build a recognizer for a whole route tree.',
    'Check startup, parent parameters and direct child URLs with the configured option.']],
  ['router.load-receiver', ['routing', 'Custom link property',
    'A link component may receive an instruction tree instead of a string.',
    'Inspect the receiving property and verify the actual address on the rendered anchor.']],
  ['router.path-normalization', ['routing', 'Router call behavior',
    'The deployment base and current route can change which path the router resolves.',
    'Test from each calling context, then copy and reload the written address. Check redirects and previous URLs separately.']],
  ['router.containerless-viewport', ['routing', 'Containerless viewport',
    'A completed navigation need not render a page in the document.',
    'Check that the component is visible at startup and after navigating into the viewport.']],
  ['let-underscores', ['templates', '<let> binding name',
    'How the compiler handles underscores affects the target name. A read can fail or select a different property.',
    'Check which value each expression reads. A local can hide a view-model property. With to-binding-context, change the input and verify which field updates and what the app saves.']],
  ['conventions-file-host', ['conventions', 'Preprocessor file operations',
    'Pairing and extension lookup depend on which file host the caller supplies.',
    'Check fileExists and readFile against real pairs. Use the Node host subpath only where the package exports it.']],
  ['conventions-html-hook', ['conventions', 'HTML transform contract',
    'The hook can receive the source unit and produce imports plus a template expression, not just a string.',
    'Check the generated imports and template, including relative module resolution.']],
  ['conventions-hmr-mode', ['conventions', 'Direct preprocessor hot updates',
    'Ambient NODE_ENV and the explicit isDev option can disagree.',
    'Verify the generated hot-update code for development and production. Check which setting the actual host supplies.']],
  ['vite-environment-mode', ['conventions', 'Vite environment mode',
    'The plugin can use the invocation mode when the configuration omits mode.',
    'Check both serve and build, including explicit --mode and useDev.']],
  ['vite-template-assets', ['conventions', 'Template asset resolution',
    'A relative URL can become an import, trigger a missing-file check or fail the transform.',
    'Verify emitted URLs and loaded files under the deployed base, including fragments and source sets.']],
  ['vite-hmr-command', ['conventions', 'Hot-update hook selection',
    'The plugin can choose the hot-update hook by command instead of NODE_ENV.',
    'Exercise both serve and build when NODE_ENV differs from the Vite command. Check generated code and the actual transport.']],
  ['array-literal-context', ['expressions', 'Array literal or iterator',
    'The older parser can mistake text containing “ of ” for an iterator declaration, even outside the brackets.',
    'Test the full binding or interpolation. A literal array in the component can avoid the ambiguous syntax on older parsers.']],
  ['ancestor-missing-read', ['expressions', 'Missing ancestor read',
    'A read above the outer scope can throw even with non-strict evaluation on older runtimes.',
    'Check the actual parent chain and strictness. Test each mount where this view can be used.']],
  ['linked-else', ['templates', 'Linked conditional branches',
    'A later else depends on which conditional controller precedes it.',
    'Check branch order and render each path, including the case where every condition is false.']],
  ['local-bindable-attributes', ['templates', 'Local element bindable collision',
    'A second property can map to the same public attribute as an earlier bindable. The compiler can reject the entire template with AUR0712.',
    'Keep property names unique and give the conflicting bindable a distinct attribute. Check consumers of both names; imageURL defaults to image-u-r-l.']],
  ['compiler-result-types', ['declarations', 'Template compiler result types',
    'compile() can return its input unchanged. The declaration correction does not change the runtime instruction format.',
    'Guard optional instruction fields. Read surrogates as one flat host row, not the nested target rows. Type-check against the selected declarations.']],
  ['property-binding-ast-types', ['declarations', 'Custom expressions in property bindings',
    'The declared input of a binding and the expressions accepted by a downstream visitor can differ.',
    'Check assignments in both directions. Use a visitor that handles CustomExpression or narrow the expression before unparsing.']],
  ['attribute-link-target-types', ['declarations', 'Exact optional link targets',
    'Under exactOptionalPropertyTypes, a present field allowing undefined need not fit an optional string property.',
    'Check the attribute definition where it crosses into the compiler. Compile the consumer with its actual options; do not invent a link target.']],
  ['repeat-double-types', ['declarations', 'Structural Repeat doubles',
    'A class with private state is not interchangeable with a copy of its public members.',
    'Type the double against the public operations the caller consumes. Do not copy private hydration hooks.']],
  ['recognizer-match-types', ['declarations', 'Low-level route recognition',
    'Code reading a single result can see a list, and a positional constructor argument can change meaning.',
    'Exercise a miss, one match and competing matches. Check how a route is chosen and where the path is passed; do not assume the first match wins.']],
  ['viewport-component-types', ['declarations', 'Inferred router declarations',
    'A library can type-check but fail declaration emit or expose a name unavailable to a downstream application.',
    'Emit declarations and consume them against the other package set. For a component result, test an explicit ViewportInstruction["component"] return type.']],
  ['symbol-predicate-types', ['declarations', 'Symbol predicate narrowing',
    'The declared predicate changes type narrowing; the runtime already checks for symbols.',
    'Type-check operations in the guarded branch. Do not treat a narrower type as a runtime conversion.']],
  ['plugin-instructions', ['templates', 'Plugin instruction check',
    'isInstruction may accept a numeric plugin tag outside the core range. This does not establish a valid payload or a registered renderer.',
    'Check nullish inputs and the actual numeric tags you use. Verify the matching renderer separately.']],
  ['native-text', ['templates', 'Native text interpolation',
    'An element content binding and individual text nodes update different DOM targets.',
    'Check initial text and later updates in the native element, including multiple expressions.']],
  ['repeat-object-pattern', ['expressions', 'Repeat object pattern',
    'The iterator parser can reject a pattern before any row locals are created.',
    'Check for duplicate or reserved local names. Verify row-local behavior separately.']],
  ['repeat-array-adjacent-of', ['expressions', 'Array repeat declaration',
    'Spacing around “of” can affect how the iterator assigns array locals.',
    'Check the declaration and the values read by each row, including empty positions.']],
  ['constructor-terminator', ['expressions', 'Bare constructor followed by another token',
    'Taking an extra token can reject valid input, accept a stray separator or silently change the expression.',
    'Check operators, separators and argument counts. Make constructor parentheses explicit and test the resulting value.']],
  ['optional-ancestor', ['expressions', 'Optional ancestor lookup',
    'The depth guarded by ?. determines which missing ancestor can stop evaluation.',
    'Check each missing ancestor separately, including whether a call and its arguments still run.']],
  ['repeat-object-reactivity', ['bindings', 'Reactive repeat locals',
    'A row name may resolve to an outer property instead of a reactive local.',
    'Verify the row value after an item update, the outer scope and any writes through the local.']],
  ['array-result-reconnect', ['bindings', 'Array result observation',
    'A refresh returning the same array can affect observation of subsequent mutations.',
    'Refresh without replacing the array, then mutate it and check the rendered text.']],
  ['keyboard-z', ['bindings', 'Keyboard modifier mapping',
    'The selected key map supplies modifier candidates, not a guarantee of event delivery.',
    'Check the application key map and exercise the shortcut with the actual listener.']],
  ['keyboard-space-tab', ['bindings', 'Space and Tab shortcuts',
    'Changing the key match can start or stop a handler, including its prevent and stop modifiers.',
    'Check the application’s key map and modifier services. Press Space and Tab and verify focus, submission and callback count.']],
  ['event-modifier-fallback', ['bindings', 'Listener activation',
    'A modifier chain can become a listener, or stop being one. A registered binding command can still take priority.',
    'Check for another listener before changing separators. Trigger one gesture and verify callback count, bubbling and the default action.']],
  ['conventions-static-au', ['conventions', 'Template pairing and $au',
    'Incidental $au text can affect whether the conventions transform attaches a paired template.',
    'Check the intended template and any real static definition in the selected Vite build and dev server.']],
  ['conventions-export', ['conventions', 'Private class discovery',
    'Requiring an export can exclude an in-file dependency or prevent a private component from pairing.',
    'Check whether this class should be discovered, how it is exported and whether the selected transform reaches it.']],
  ['i18n-text', ['i18n', 'Translation text rendering',
    'Tags and character references such as &amp; may be displayed literally instead of being parsed as HTML.',
    'Check each locale with a name containing an ampersand. Compare the displayed text. This is not a recommendation to render HTML.']],
  ['router.convention-id', ['routing', 'Route identity',
    'A derived route identifier can differ from its path or component name.',
    'Check named navigation and navigation menus for this registration.']],
  ['router.encoded-residue', ['routing', 'Encoded nested parameters',
    'The same parameter can produce a different written address.',
    'Reload a nested route containing encoded data and test previously issued URLs.']],
  ['router.empty-parent', ['routing', 'Empty parent path',
    'An empty layout can pass the whole path on to children.',
    'Try direct child URLs and compare the fallback under the parent.']],
  ['router.hash-root', ['routing', 'Return to the hash root',
    'The URL can move back to the root without restoring its view.',
    'Open the hash root under the deployed base, navigate away, press Back and verify the visible page.']],
  ['router.cancel-context', ['routing', 'Canceled child navigation',
    'The URL can remain stable while route context changes.',
    'Veto a child change, inspect the parent context and retry.']],
  ['router.node-title', ['routing', 'Route title assignment',
    'Setting title may work in JavaScript but fail type checking.',
    'Type-check the hook and verify the browser title after navigation.']],
  ['router.lazy-factory', ['routing', 'Route factory timing',
    'Deferring a factory can change when route metadata and side effects become available.',
    'Check setup, discovery and the first navigation with the configured eager-loading option.']],
  ['router.parent-boundary', ['routing', 'Eager parent lookup',
    'A relative miss can return the parent itself, fail recursively or throw instead of reaching a fallback.',
    'With eager loading, open the parent alone and try a missing child. Also check overlapping aliases and lazy parents.']],
  ['router.navigation-recovery', ['routing', 'Recovery and displaced loads',
    'Error handlers can start a second navigation before restoration. An older queued load may never settle.',
    'Exercise a failed hook, a retry and overlapping requests. Check event order, the final page and each returned promise.']],
  ['router.cancel-subscriber', ['routing', 'A guard redirect and a load from navigation-cancel',
    'A redirect can overtake a navigation started by the subscriber. The final URL alone can hide a failed transition.',
    'Delay the page opened by the handler. Check the order of the two navigations, both promises and the page that remains visible.']],
  ['router.navigation-state', ['routing', 'Browser history state',
    'An accepted state option need not reach history.state.',
    'Confirm the written entry and what is available after Back.']],
  ['router.reload-state', ['routing', 'Reloading with state',
    'The router can overwrite existing history state on activation.',
    'Reload that entry and verify state separately from a fresh visit.']],
  ['router.contextual-transition', ['routing', 'Scoped transition plan',
    'Child lifecycle work can depend on where a transition override applies.',
    'Load the same nested route twice and check parent and child hooks separately.']],
  ['router.page-no-fallback', ['routing', 'Relative links on a page',
    'The router can try to install a fallback without a viewport instead of canceling. Local paths do not select siblings.',
    'Check the link from the displayed page. If a sibling is intended, test ../ against its parent route context.']],
  ['router.query-only', ['routing', 'Query-only navigation',
    'Changing a query may select an empty path instead of retaining the displayed page.',
    'Start from a non-default page, change the query and verify the resulting route and Back.']],
  ['router.native-click', ['routing', 'Native browser navigation',
    'A generated link may be followed by the browser rather than intercepted.',
    'Check the rendered href and a real click, including target and download behavior.']],
  ['router.link', ['routing', 'Route link behavior',
    'A change to the generated URL or the way a route matches need not change the click destination.',
    'Check the rendered link, a click and a reload under the deployed base path.']],
  ['router.disabled-href-literal', ['routing', 'Disabled href handling',
    'Disabling interception and leaving the authored href untouched are distinct behaviors.',
    'Check the rendered href and a direct request with the configured useHref setting.']],
]);

function guide(rule: string): Guide {
  return guides.get(rule) ?? [rule.startsWith('router.') ? 'routing' : 'other', rule,
    'The selected rule can affect this operation.', 'Check the observed behavior under both interpretations.'];
}

function profile({ profile, label, revision }: SemanticFrameworkSelection): SemanticMigrationProfile {
  return { profile, label, revision };
}

type Source = NonNullable<SemanticMigrationRow['source']>;
interface Site {
  readonly rule: string;
  readonly source: Source;
  readonly placement?: SemanticFrameworkObservation['placement'];
  readonly active: SemanticFrameworkObservation[];
  readonly target: SemanticFrameworkObservation[];
  readonly equal: SemanticFrameworkObservation[];
  beforeChanges: number;
  afterChanges: number;
}

/** Preserve the report's multiset verdicts. Unknown observations can suppress
 * a comparison, so the changes and controls alone cannot enumerate the sites. */
function collectSites(
  report: SemanticFrameworkReport, proposed: SemanticFrameworkSelection, include: (rule: string) => boolean,
): Map<string, Site> {
  const sites = new Map<string, Site>();
  const files = new Map<string, string>();
  function at(observation: Source & Pick<SemanticFrameworkObservation, 'rule' | 'placement'>): Site | undefined {
    const { rule, filePath, start, end, placement } = observation;
    if (!include(rule)) return undefined;
    let file = files.get(filePath);
    if (file == null) {
      file = canonicalTypeSystemPath(filePath);
      files.set(filePath, file);
    }
    const key = frameworkObservationKey(observation, file);
    let site = sites.get(key);
    if (site == null) {
      site = {
        rule, source: { filePath, start, end }, placement, active: [], target: [], equal: [], beforeChanges: 0, afterChanges: 0,
      };
      sites.set(key, site);
    }
    return site;
  }
  for (const observation of report.active.observations) at(observation)?.active.push(observation);
  for (const observation of proposed.observations) at(observation)?.target.push(observation);
  for (const change of report.changes) {
    const site = at(change);
    if (site == null) continue;
    if (change.kind !== 'added') ++site.beforeChanges;
    if (change.kind !== 'removed') ++site.afterChanges;
  }
  for (const control of report.unchanged) at(control)?.equal.push(control);
  return sites;
}

function describe(observation: SemanticFrameworkObservation): string {
  const { rule, state, value, message } = observation;
  if (state === 'known') {
    if (rule === 'let-underscores') return "Targets '" + value + "'.";
    if (rule === 'constructor-terminator' && value === 'AUR0167') return 'Consumes the enclosing delimiter (AUR0167).';
    if (rule === 'repeat-object-pattern' && value === 'AUR0177') return 'Rejects this object pattern (AUR0177).';
    if (rule === 'repeat-object-reactivity' && value === 'no-row-locals') return 'Creates no row locals for this pattern.';
    if (rule === 'conventions-export') {
      // Retain the finding, not an imperative to edit a possibly intentional private class.
      switch (value) {
        case 'missing-export': return 'Rejects the private paired component.';
        case 'skipped': return 'Skips the private class as an in-file dependency.';
      }
    }
  }
  return message;
}

/** Omit the report's matched controls when summarizing a change. Otherwise
 * several identical controls can crowd the actual difference out of view. */
function readings(
  observations: readonly SemanticFrameworkObservation[],
  omit: readonly SemanticFrameworkObservation[],
): string | null {
  if (observations.length === 0) return null;
  const matched = new Map<string, number>();
  for (const row of omit) matched.set(row.value, (matched.get(row.value) ?? 0) + 1);
  const messages = new Map<string, number>();
  for (const row of observations) {
    const skip = matched.get(row.value) ?? 0;
    if (skip > 0) {
      matched.set(row.value, skip - 1);
      continue;
    }
    const description = describe(row);
    messages.set(description, (messages.get(description) ?? 0) + 1);
  }
  const texts = [...messages.keys()].sort().slice(0, 2).map(text => {
    const count = messages.get(text)!;
    const excerpt = text.length > 300 ? text.slice(0, 299).replace(/[\uD800-\uDBFF]$/u, '') + '…' : text;
    return count > 1 ? excerpt + ' × ' + count : excerpt;
  });
  if (messages.size > texts.length) texts.push('+' + (messages.size - texts.length) + ' more readings');
  return texts.join(' / ');
}

const batchPeerGuide: Guide = ['bindings', 'Second reader of an array index during a batch',
  'An input can display an interim item while an edit changes the restored item. Switching versions is not a proven fix.',
  'Keep the other reader active. Open this binding in an inner batch, restore the original item before the outer batch ends, then compare the display and saved records. Repeat in separate steps.'];

// A target-specific next step needs one confirmed pair. Read the semantic
// values, not the order of the profiles: either endpoint can be "installed".
function lifecycleChange(rule: string, before: string, after: string) {
  if (before === 'disabled' && after === 'enabled') {
    if (rule === 'hydrate-lifecycle') return {
      why: 'The application owns the hydrated root. Tearing down the root directly can leave the application running.',
      review: 'Check for one au-started event. After hydration, await au.stop(true) before au.dispose() and verify the host is empty.',
    };
    if (rule === 'if-dispose-uncached') return {
      why: 'Closing the branch disposes the view. Manual cleanup could run twice.',
    };
  }
  if (before === 'enabled' && after === 'disabled') {
    if (rule === 'hydrate-lifecycle') return {
      why: 'Hydration bypasses application startup. Calling stop() alone can leave the root active.',
      review: 'Check for code waiting on au-started. After hydration, await root.deactivate() before root.dispose() and verify the host is empty.',
    };
    if (rule === 'if-dispose-uncached') return {
      why: 'A child subscription released only on disposal can remain active after this branch closes.',
    };
  }
  return undefined;
}

function siteRow(id: string, site: Site): SemanticMigrationRow {
  const { active, target, source, rule, beforeChanges, afterChanges, equal } = site;
  const peer = rule === 'array-index-resubscribe'
    && [...active, ...target].every(row => row.value === 'nested-batch-peer');
  const [area, title, consequence, check] = peer ? batchPeerGuide : guide(rule);
  let review = check;
  const multiple = active.length > 1 || target.length > 1;
  let status: SemanticMigrationStatus;
  let why: string;
  if (active.some(row => row.state === 'unknown') || target.some(row => row.state === 'unknown')) {
    status = 'unknown';
    why = 'At least one reading is unresolved. A change or a match cannot be established at this site.';
  } else if (!active.length || !target.length) {
    status = 'unknown';
    why = 'Only the ' + (active.length ? 'active' : 'target')
      + ' interpretation has an observation. Absence does not prove that behavior was added or removed.';
  } else if (active.length !== target.length) {
    status = 'unknown';
    why = 'The observations do not cover the same number of contexts. A site-wide comparison is unresolved.';
  } else if (beforeChanges > 0 && beforeChanges === afterChanges && beforeChanges + equal.length === active.length) {
    status = 'changed';
    const change = multiple ? undefined : lifecycleChange(rule, active[0]!.value, target[0]!.value);
    why = change?.why ?? consequence;
    review = change?.review ?? check;
  } else if (equal.length === active.length) {
    status = 'unchanged';
    why = peer ? consequence : 'The observed semantic values match. This does not establish compatibility beyond this rule and site.';
  } else {
    status = 'unknown';
    why = 'No confirmed comparison for these observations.';
  }
  const omit = status === 'changed' ? equal : [];
  if (multiple) why += ' Several readings share this range; individual contexts are not paired.';
  if (omit.length) why += ' Matching readings omitted: ' + omit.length + '.';
  return {
    id, area, status, rule, source, ...(site.placement ? { placement: site.placement } : {}),
    ...(status === 'changed' && !multiple && target[0]?.impact ? { impact: target[0].impact } : {}),
    ...(active.some(row => row.unverifiedTarget) ? { unverifiedTarget: true } : {}),
    title, before: readings(active, omit), after: readings(target, omit), why, review,
  };
}

const checkEvidence: Record<SemanticMigrationArea, string> = {
  templates: 'Check the template compiler and runtime-html selected by this app.',
  expressions: 'Check the expression parser and runtime resolved by this app.',
  bindings: 'Check the parser, runtime and runtime-html versions for the binding.',
  conventions: 'Check the active Vite plugin, its conventions dependency and file filters for both build and serve.',
  i18n: 'Check the registered translation provider, catalog and text targets.',
  routing: 'If this app uses routing, verify the router registration and its dependencies.',
  declarations: 'Check the declarations resolved by the project checker and type-check the consuming code.',
  services: 'Check the service import, registration and actual provider in the application container.',
  other: 'Check the package and registration evidence for this rule.',
};

function ruleGap(
  id: string, rule: string, active: SemanticFrameworkRule | undefined, target: SemanticFrameworkRule | undefined, open: boolean,
): SemanticMigrationRow {
  const [area, title, , review] = guide(rule);
  const explain = (row: SemanticFrameworkRule | undefined) => row == null ? null : row.state + ': ' + row.explanation;
  return {
    id, rule, area, status: 'gap', source: null, title,
    before: explain(active), after: explain(target),
    why: open ? 'The rule could not be established for both interpretations. No authored site was observed.'
      : 'The rule changes, but no authored site was observed. This is not a confirmed change to the app.',
    review: open ? checkEvidence[area] : 'If this applies outside the observed sites: ' + review,
  };
}

function counts() {
  return { changed: 0, unknown: 0, unchanged: 0, gap: 0 };
}

const priority: readonly SemanticMigrationStatus[] = ['changed', 'unknown', 'gap', 'unchanged'];
function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareRows(a: SemanticMigrationRow, b: SemanticMigrationRow): number {
  return priority.indexOf(a.status) - priority.indexOf(b.status)
    || SEMANTIC_MIGRATION_AREAS.indexOf(a.area) - SEMANTIC_MIGRATION_AREAS.indexOf(b.area)
    || compare(a.source?.filePath ?? '', b.source?.filePath ?? '')
    || (a.source?.start ?? 0) - (b.source?.start ?? 0) || (a.source?.end ?? 0) - (b.source?.end ?? 0)
    || compare(a.rule, b.rule) || compare(a.placement?.key ?? '', b.placement?.key ?? '');
}

/** Pure projection of a single unpaged comparison. Callers retain the original
 * answer for currentness checks; portable identifiers are not live receipts. */
export function assessFrameworkMigration(
  answer: SemanticRuntimeAnswer<SemanticFrameworkReport>,
): SemanticMigrationAssessment {
  const { value: report, analysisBasis } = answer;
  if (answer.result !== SemanticRuntimeAnswerResult.Answered || answer.page != null || !analysisBasis?.revision) {
    throw new TypeError('Migration assessment requires an answered, unpaged framework report with an analysis basis.');
  }
  const { projectKey, projectRoot, active, proposed } = report;
  if (proposed == null) throw new TypeError('Choose an explicit framework comparison target before assessing migration.');
  const installed = frameworkInstallation(active);
  const identity = {
    projectKey, projectRoot, analysisBasis: { ...analysisBasis }, active: profile(active), target: profile(proposed), installed,
  };
  // Rechecking after an install compares the current source again. The
  // previous installation is not an implicit baseline. A version on a
  // linked or conflicting edge is a claim, not a verified running build.
  const label = (selection: SemanticFrameworkSelection) => selection.profile !== 'installed' ? selection.label
    : installed.versions.length === 0 ? 'Installed packages (version unresolved)'
    : 'Installed packages (advertised: ' + installed.versions.join(', ') + ')';
  const direction = label(active) + ' → ' + label(proposed);
  const total = counts();
  // A router overlay inherits non-router rules. Neither those controls nor
  // their gaps belong here. Route metadata can change without any navigation.
  const routerOnly = isRouterRedesignProfile(proposed.profile);
  const include = (rule: string) => !routerOnly || rule.startsWith('router.');
  const prefix = createHash('sha256').update(JSON.stringify([
    'framework-migration:1', analysisBasis.semanticWorkspaceKey, analysisBasis.revision, projectKey, projectRoot,
    active.profile, active.revision, proposed.profile, proposed.revision,
  ]));
  const id = (key: string) => prefix.copy().update(key).digest('base64url');
  const rows: SemanticMigrationRow[] = [];
  const observed = new Set<string>();
  for (const [key, site] of collectSites(report, proposed, include)) {
    observed.add(site.rule);
    rows.push(siteRow(id(key), site));
  }
  const before = new Map(active.rules.map(row => [row.id, row]));
  const after = new Map(proposed.rules.map(row => [row.id, row]));
  let openRules = 0;
  for (const rule of new Set([...before.keys(), ...after.keys()])) {
    if (!include(rule)) continue;
    const from = before.get(rule);
    const to = after.get(rule);
    const unresolved = from == null || to == null || from.state === 'unknown' || to.state === 'unknown';
    if (unresolved) ++openRules;
    if (observed.has(rule) || (!unresolved && from.state === to.state)) continue;
    rows.push(ruleGap(id(JSON.stringify([rule])), rule, from, to, unresolved));
  }
  rows.sort(compareRows);
  const byArea = new Map<SemanticMigrationArea, ReturnType<typeof counts>>();
  for (const row of rows) {
    let area = byArea.get(row.area);
    if (area == null) {
      area = counts();
      byArea.set(row.area, area);
    }
    ++area[row.status];
    ++total[row.status];
  }
  const areas = SEMANTIC_MIGRATION_AREAS.flatMap(area =>
    byArea.has(area) ? [{ area, counts: byArea.get(area)! }] : []);
  const limitations = [
    'Both readings use the current source. Rechecking does not compare with an earlier install or edit.',
    'Only observed rule sites are compared. Missing observations do not prove compatibility or authorize edits.',
  ];
  if (routerOnly) {
    limitations.push(
      'This router-only snapshot predates the #2595 merge. It does not track master or a final release. Route identity and factory timing can change without a navigation site.',
      'A link may appear in both views. Do not add rule counts to navigation sites or placements.',
    );
    if (answer.coverage === SemanticRuntimeAnswerCoverage.Open) {
      limitations.push('The underlying framework report has open coverage, which may include non-router evidence.');
    }
  } else {
    limitations.push('Routing covers selected rule observations, not all navigation placements or imperative calls.');
    if (isFullPreview(proposed.profile)) {
      limitations.push('Review navigation separately. Do not add rule counts to navigation sites or placements.');
    }
  }
  const empty = routerOnly ? 'No authored router rule sites were observed in either interpretation.'
    : 'No authored rule sites were observed in either interpretation.';
  if (!observed.size) limitations.unshift(empty);
  if (active.profile === proposed.profile) limitations.push('This target repeats the active interpretation; it is a control.');
  if (openRules) limitations.push('Unresolved project rules: ' + openRules + '. Individual sites may have stronger evidence.');
  if (installed.multipleCopies.length) {
    limitations.push('Several instances of ' + installed.multipleCopies.join(', ')
      + ' were resolved. Identical versions and files do not guarantee shared service identities. Check startup in each app.');
  }
  if (installed.versions.length > 1) limitations.push('Mixed installed versions: check the owning importer for each rule.');
  if (installed.linked) limitations.push('Linked packages advertise versions; this does not establish the running revision.');
  if (installed.preview) {
    limitations.push('A dependency requests a PR build. Verify the installed revision before relying on a release or snapshot comparison.');
  }
  if (installed.remapped?.length) {
    limitations.push('Vite aliases, deduplication or link handling may redirect ' + installed.remapped.join(', ')
      + '. Check the modules loaded by the build and dev server, not just the resolved package files.');
  }
  if (installed.variantIssues) {
    limitations.push('Entry settings or alternative files differ from the reference build. The comparison uses the analyzer’s selection; check which files the app actually loads.');
  }
  if (installed.differentFromFreeze?.length) limitations.push(
    'Check the files in ' + installed.differentFromFreeze.join(', ') + ' against ' + FREEZE_PROFILE + '. Some differ or are missing.',
  );
  if (installed.differentFromCandidate?.length) limitations.push(
    'Check the files in ' + installed.differentFromCandidate.join(', ') + ' against ' + CANDIDATE_PROFILE + '. Some differ or are missing.',
  );
  if (installed.declarationIssues) limitations.push(
    'Some declaration files differ from the advertised release or are missing. Check which copy TypeScript uses, independently of the JavaScript entry.',
  );
  if (installed.freezeEntries && active.profile !== FREEZE_PROFILE) limitations.push(
    'Some selected files match only ' + FREEZE_PROFILE + ', not the advertised release. Check all owners before selecting a preview.',
  );
  if (installed.candidateEntries && active.profile !== CANDIDATE_PROFILE) limitations.push(
    'Some selected files match only ' + CANDIDATE_PROFILE + ', not the advertised release. Verify all owners before selecting a candidate.',
  );
  if (installed.conflicts) limitations.push('Installed implementation does not match the advertised release. Check the resolved entry and its importer.');
  if (installed.unverified) limitations.push('Some package references lack comparable implementation evidence. Check the reported paths.');
  if (installed.unresolved) limitations.push('Missing, unsupported or unresolved package references: ' + installed.unresolved + '.');
  if (installed.unresolvedTypes) limitations.push('Unresolved type-only references: ' + installed.unresolvedTypes
    + '. Check the declarations selected by TypeScript; this does not establish a runtime dependency.');
  if (answer.coverage === SemanticRuntimeAnswerCoverage.Truncated) limitations.push('The underlying analysis was truncated.');
  const open = answer.coverage !== SemanticRuntimeAnswerCoverage.Complete || !observed.size || total.gap > 0 || total.unknown > 0
    || installed.unresolved > 0 || !!installed.unresolvedTypes || installed.conflicts > 0 || installed.unverified > 0 || installed.multipleCopies.length > 0
    || installed.preview || !!installed.remapped?.length || !!installed.variantIssues || !!installed.declarationIssues
    || !!installed.differentFromFreeze?.length || !!installed.differentFromCandidate?.length || openRules > 0;
  const findings = observed.size === 0 ? empty
    : total.changed + ' changed, ' + total.unknown + ' unresolved, ' + total.unchanged + ' matching rule sites.';
  const summary = direction + ': ' + findings + ' Rule gaps: ' + total.gap + '. Coverage: '
    + (open ? 'open.' : 'complete for the reported evidence only.')
    + (routerOnly ? ' Navigation placements are separate.' : '');
  return {
    ...identity, scope: routerOnly ? 'router-only' : 'framework', coverage: open ? 'open' : 'complete',
    summary, limitations, counts: total, areas, rows,
  };
}
