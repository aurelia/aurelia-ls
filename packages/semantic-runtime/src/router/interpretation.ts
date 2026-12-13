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
  const first = target === '2.0.0-rc.0';
  const preNormalization = first || target === '2.0.0-rc.1';
  return Object.freeze({
    label: target.startsWith('2.0.0-rc.') ? target.slice(6).toUpperCase() : semanticFrameworkProfileLabel(target),
    conventionId: convention,
    staticNavFromObject: convention, // Same RouteConfig._create change (#2441).
    fullResidueChildren: !preNormalization, // #2418
    hashLoadBase: !preNormalization, // #2443
    managedHrefBase: !first, // #2391
    eagerLoading: !first, // #2355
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
