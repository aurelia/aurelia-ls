import type { KernelStore } from '../kernel/store.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { uncertainLetAccess, uncertainLetTargets, type UncertainLetTarget } from '../template/let-target-authority.js';
import { resourceLocalRuntimeBindingExpressionAccessResolutions, resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import { CheckerTypeShapeAccess } from '../type-system/checker-type-shape-access.js';
import { runtimeScopeNamedLookup } from '../template/runtime-scope-named-lookup.js';
import { LetBindingInstruction } from '../template/instruction-ir.js';
import { normalizeLetBindingTarget } from '../template/attribute-mapper.js';
import { bindableAttributeNameForProperty } from '../resources/bindable-attribute.js';
import { checkerTypeMemberSourceAddressHandle } from '../type-system/checker-type-member-source.js';
import { describeAddress, semanticExactSourceReference, semanticSourceReferenceContainsFileOffset, type SemanticSourceReference } from './source-reference.js';
import type { SemanticRuntimeSourceCursorInput } from './contracts.js';

/** HTML lowercases attribute names. Encode the new declaration (not
 * expression uses) and prove that every contributing compiler spelling
 * decodes it to the requested identifier. Do not apply this to repeats. */
export function letDeclarationRename(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, name: string,
  matches: (source: SemanticSourceReference | null) => boolean,
) {
  const attribute = bindableAttributeNameForProperty(name);
  let found = false;
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const rule = resource.compilation.compilerWorld.frameworkRules?.find(row => row.id === 'let-underscores');
    for (const instruction of resourceLocalTemplateInstructions(resource)) {
      if (!(instruction instanceof LetBindingInstruction) || !matches(describeAddress(store, instruction.targetSourceAddressHandle))) continue;
      found = true;
      const current = normalizeLetBindingTarget(attribute, true);
      const legacy = normalizeLetBindingTarget(attribute, false);
      if (current !== legacy && (!rule || rule.state === 'unknown' || rule.unverifiedTarget)) {
        return { problem: `The new <let> name could become '${current}' or '${legacy}'. Check the template compiler or use a name without underscores.` };
      }
      if ((rule?.state === 'disabled' ? legacy : current) !== name) {
        return { problem: `The selected template compiler does not preserve '${name}' as a <let> name. Choose a different name.` };
      }
    }
  }
  return found ? { attribute } : null;
}

export function uncertainLetAtCursor(
  store: KernelStore, resource: TemplateResourceRuntimeAnalysisEmission, cursor: SemanticRuntimeSourceCursorInput,
) {
  if (cursor.offset == null) return null;
  const targets = uncertainLetTargets(store, resource);
  if (!targets.length) return null;
  for (const target of targets) {
    const source = semanticExactSourceReference(describeAddress(store, target.declaration));
    if (semanticSourceReferenceContainsFileOffset(source, cursor.filePath, cursor.offset)) {
      return { source, name: target.selected, target };
    }
  }
  for (const resolution of resourceLocalRuntimeBindingExpressionAccessResolutions(store, resource)) {
    const source = semanticExactSourceReference(describeAddress(store, resolution.nameSourceAddressHandle));
    if (!semanticSourceReferenceContainsFileOffset(source, cursor.filePath, cursor.offset)) continue;
    const target = uncertainLetAccess(store, targets, resolution);
    const node = resolution.occurrence.expression;
    if (target && (node.$kind === 'AccessScope' || node.$kind === 'CallScope' || node.$kind === 'AccessMember' || node.$kind === 'CallMember')) {
      return { source, name: node.name.name, target };
    }
  }
  return null;
}

/** A local under the selected lowering can hide a VM member whose read
 * would need editing under the other lowering. Resolve by receiver and
 * declaration, not just a repeated spelling in another app component. */
export function letMemberMayParticipate(
  store: KernelStore, types: CheckerTypeShapeAccess, risk: UncertainLetTarget, name: string,
  matches: (source: SemanticSourceReference | null) => boolean,
  exactReceiver = false,
): boolean {
  const scope = risk.scope.predecessor ?? risk.scope;
  // Removing the possible override exposes the ordinary lookup, which
  // can continue past a repeat scope. A direct writer or $parent jump
  // instead belongs to one exact receiver.
  const context = risk.writesMember || exactReceiver ? scope.bindingContext
    : runtimeScopeNamedLookup(types, scope, name)?.context ?? scope.bindingContext;
  const slot = context.lookup(name);
  if (slot && matches(describeAddress(store, slot.sourceAddressHandle))) return true;
  if (!context.contextType) return false;
  const owner = types.resolveReference(context.contextType);
  if (!owner) return false;
  const member = types.memberValueAccess(owner, name, `let-binding-owner:${owner.productHandle}:${name}`).member;
  return !!member && matches(describeAddress(store, checkerTypeMemberSourceAddressHandle(store, member)));
}

/** Before yielding to native TS, check implicit writes even if there are no
 * reference rows. An edited root may also acquire a new, closer owner. */
export function uncertainLetDestination(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, oldName: string, newName: string | null | undefined,
  owns: (source: SemanticSourceReference | null) => boolean, edits: (source: SemanticSourceReference | null) => boolean,
) {
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const risks = uncertainLetTargets(store, resource);
    if (!risks.length) continue;
    for (const risk of risks) {
      if (!risk.writesMember || ![oldName, newName].some(name => risk.selected === name || risk.alternative === name)) continue;
      const types = new CheckerTypeShapeAccess(store, emission.templates.expressionWorld.projector);
      if (letMemberMayParticipate(store, types, risk, oldName, owns)) return risk;
    }
    if (!newName || !risks.some(r => r.selected === newName || r.alternative === newName)) continue;
    for (const resolution of resourceLocalRuntimeBindingExpressionAccessResolutions(store, resource)) {
      const risk = uncertainLetAccess(store, risks, resolution, newName);
      if (risk && edits(describeAddress(store, resolution.nameSourceAddressHandle))) return risk;
    }
  }
  return null;
}
