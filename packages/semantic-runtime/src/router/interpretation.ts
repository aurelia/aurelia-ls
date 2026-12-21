import { frameworkTargetRule } from '../framework/release-rules.js';
import {
  semanticFrameworkProfileLabel, SEMANTIC_FRAMEWORK_TARGETS, type SemanticFrameworkTarget,
} from '../framework/versions.js';

/** Semantics of one *registered* router. Published-version and development-target
 * selection belong to the shared framework catalog, not to individual rules. */
export interface RouterInterpretation {
  readonly label: string;
  readonly conventionId: boolean;
  readonly staticNavFromObject: boolean;
  readonly fullResidueChildren: boolean;
  readonly hashLoadBase: boolean;
  readonly managedHrefBase: boolean;
  readonly containerlessViewport: boolean;
  readonly normalizedPaths: boolean;
  readonly contextRouter: boolean;
  readonly loadReceiverUrl: boolean;
  readonly restoreContext: boolean;
  readonly parentBoundary: boolean;
  readonly recovery: boolean;
  readonly redirectWaitsForSubscriber: boolean | undefined;
  readonly navigationState: boolean;
  readonly reloadState: boolean;
  readonly contextualTransition: boolean;
  readonly pageNoFallback: boolean;
  readonly queryOnly: boolean;
  readonly nativeClick: boolean;
  readonly writableTitle: boolean;
  readonly encodedResidue: boolean;
  readonly hashRoot: boolean;
  readonly serializeRecognizedPath: boolean;
  readonly eagerLoading: boolean;
  readonly deferredFactory: boolean;
  readonly splitPathAndIdentity: boolean;
  readonly disabledHrefLiteral: boolean;
  readonly nestedIdentityWithoutParams: boolean;
}

function interpretationForTarget(target: SemanticFrameworkTarget): RouterInterpretation | null {
  // selectRouterTarget has already selected one importer edge. Ask for the
  // same release cells as the report; do not aggregate unrelated package copies.
  const convention = frameworkTargetRule(target, 'router.convention-id');
  const factories = frameworkTargetRule(target, 'router.lazy-factory');
  const links = frameworkTargetRule(target, 'router.link');
  if (convention == null || factories == null || links == null) return null;
  const context = frameworkTargetRule(target, 'router.context');
  const normalized = frameworkTargetRule(target, 'router.path-normalization');
  const eager = frameworkTargetRule(target, 'router.eager-loading');
  const receiver = frameworkTargetRule(target, 'router.load-receiver');
  const viewport = frameworkTargetRule(target, 'router.containerless-viewport');
  if (context == null || normalized == null || eager == null || receiver == null || viewport == null) return null;
  const residue = frameworkTargetRule(target, 'router.encoded-residue');
  const layout = frameworkTargetRule(target, 'router.empty-parent');
  const hashRoot = frameworkTargetRule(target, 'router.hash-root');
  const restore = frameworkTargetRule(target, 'router.cancel-context');
  const title = frameworkTargetRule(target, 'router.node-title');
  if (residue == null || layout == null || hashRoot == null || restore == null || title == null) return null;
  return Object.freeze({
    label: target.startsWith('2.0.0-rc.') ? target.slice(6).toUpperCase() : semanticFrameworkProfileLabel(target),
    conventionId: convention,
    staticNavFromObject: convention, // Same RouteConfig._create change (#2441).
    fullResidueChildren: layout,
    hashLoadBase: normalized, // #2443
    managedHrefBase: context, // #2368
    containerlessViewport: viewport, // #2413
    normalizedPaths: normalized, // #2443
    contextRouter: context, // #2368
    loadReceiverUrl: receiver, // #2391
    restoreContext: restore,
    parentBoundary: frameworkTargetRule(target, 'router.parent-boundary') === true,
    recovery: frameworkTargetRule(target, 'router.navigation-recovery') === true,
    redirectWaitsForSubscriber: frameworkTargetRule(target, 'router.cancel-subscriber'),
    navigationState: frameworkTargetRule(target, 'router.navigation-state') === true,
    reloadState: frameworkTargetRule(target, 'router.reload-state') === true,
    contextualTransition: frameworkTargetRule(target, 'router.contextual-transition') === true,
    pageNoFallback: frameworkTargetRule(target, 'router.page-no-fallback') === true,
    queryOnly: frameworkTargetRule(target, 'router.query-only') === true,
    nativeClick: frameworkTargetRule(target, 'router.native-click') === true,
    writableTitle: title,
    encodedResidue: residue,
    hashRoot,
    serializeRecognizedPath: eager, // Same #2355 ViewportInstruction.toUrlComponent change.
    eagerLoading: eager, // #2355
    deferredFactory: factories,
    splitPathAndIdentity: links,
    disabledHrefLiteral: frameworkTargetRule(target, 'router.disabled-href-literal') === true,
    // RC RouteContext.isEagerInstruction requires params within arrays and children.
    nestedIdentityWithoutParams: links || target === 'master-af62886741',
  });
}

// Share immutable interpretation values by target only. Never retain app registrations here.
const interpretations = new Map(SEMANTIC_FRAMEWORK_TARGETS.map(target => [target, interpretationForTarget(target)]));

export function routerInterpretation(target: SemanticFrameworkTarget | null | undefined): RouterInterpretation | null {
  return target == null ? null : interpretations.get(target) ?? null;
}
