import { BindingScopeCreatorKind, type BindingScope } from '../configuration/scope.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import type { KernelStore } from '../kernel/store.js';
import type { RuntimeBindingExpressionAccessResolution } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import { normalizeLetBindingTarget } from './attribute-mapper.js';
import { TemplateProductDetails } from './product-details.js';
import { LetBinding, LetBindingScopeEffect, LetBindingTargetContext } from './runtime-binding.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** The selected lowering can be useful for ordinary editing without proving
 * which name an installed compiler writes. Only actual, differing let
 * targets contribute. Never infer one from a substring of the HTML. */
export interface UncertainLetTarget {
  readonly selected: string;
  readonly alternative: string;
  readonly declaration: AddressHandle;
  readonly writesMember: boolean;
  readonly scope: BindingScope;
  readonly selectedKnown: boolean;
}

export function uncertainLetTargets(
  store: ProductDetailReadView, resource: TemplateResourceRuntimeAnalysisEmission,
): readonly UncertainLetTarget[] {
  const rule = resource.compilation.compilerWorld.frameworkRules?.find(r => r.id === 'let-underscores');
  if (rule?.state !== 'unknown' && !rule?.unverifiedTarget) return [];
  const targets: UncertainLetTarget[] = [];
  const { runtimeRendering, scopes } = resource.runtimeAnalysis;
  for (const scope of scopes.derivedScopes) {
    for (const creator of scope.scopeCreators) {
      if (creator.creatorKind !== BindingScopeCreatorKind.RuntimeBindingScopeEffect || creator.productHandle == null) continue;
      const effect = store.readProductDetail(TemplateProductDetails.RuntimeBindingScopeEffect, creator.productHandle);
      if (!(effect instanceof LetBindingScopeEffect) || effect.binding.productHandle == null || effect.targetSourceAddressHandle == null) continue;
      const binding = runtimeRendering.readBinding(effect.binding.productHandle);
      if (!(binding instanceof LetBinding)) continue;
      const syntax = resource.compilation.attributeSyntax.syntaxes.find(row => row.attribute.productHandle === binding.attribute.productHandle);
      if (!syntax) continue;
      const modern = normalizeLetBindingTarget(syntax.target, true);
      const legacy = normalizeLetBindingTarget(syntax.target, false);
      if (modern === legacy) continue;
      targets.push({
        selected: effect.target, alternative: effect.target === modern ? legacy : modern, selectedKnown: rule.state !== 'unknown',
        declaration: effect.targetSourceAddressHandle, scope,
        writesMember: effect.targetContext === LetBindingTargetContext.BindingContext,
      });
    }
  }
  return targets;
}

/** Lookup is against the receiving runtime context, not one immutable
 * snapshot of it. A listener created before a let can read the later write.
 * Never cross a nearer local, a positive ancestor jump or the app boundary. */
export function uncertainLetLookup(
  targets: readonly UncertainLetTarget[], scope: BindingScope | null, name: string, ancestor: number,
): UncertainLetTarget | null {
  if (!targets.length || !scope) return null;
  let current: BindingScope | null = scope;
  for (let depth = 0; current; depth++, current = current.runtimeParent) {
    if (depth < ancestor) continue;
    for (const context of [current.overrideContext, current.bindingContext]) {
      for (const target of targets) {
        if (target.selected !== name && target.alternative !== name) continue;
        const receiver = target.writesMember ? target.scope.bindingContext : target.scope.overrideContext;
        if (receiver.identityHandle === context.identityHandle) return target;
      }
      if (context.lookup(name)) return null;
    }
    if (ancestor > 0 || current.isBoundary) break;
  }
  return null;
}

export function uncertainLetMessage(target: UncertainLetTarget): string {
  return (target.selectedKnown
    ? `The selected <let> rule uses '${target.selected}', but another build could use '${target.alternative}'. `
    : `The compiler could bind <let> to '${target.selected}' or '${target.alternative}'. `)
    + 'Check which template compiler the app uses before renaming this binding.';
}

export function uncertainLetAccess(
  store: KernelStore, targets: readonly UncertainLetTarget[], resolution: RuntimeBindingExpressionAccessResolution,
  replacement?: string,
): UncertainLetTarget | null {
  if (!targets.length || resolution.lexicalLocal || resolution.scopeProductHandle == null) return null;
  let expression = resolution.occurrence.expression;
  // Renaming a member through a receiver whose root could be a different
  // object is unsafe too. A replacement of that member, however, cannot
  // itself introduce a different scope root.
  if (!replacement) {
    while (expression.$kind === 'AccessMember' || expression.$kind === 'CallMember' || expression.$kind === 'AccessKeyed') {
      expression = expression.object;
    }
  }
  if (expression.$kind !== 'AccessScope' && expression.$kind !== 'CallScope') return null;
  const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, resolution.scopeProductHandle);
  const ancestor = resolution.authoredScopeAncestor ?? Math.max(0, expression.ancestor - (resolution.callbackScopeDepth ?? 0));
  return uncertainLetLookup(targets, scope, replacement ?? expression.name.name, ancestor);
}
