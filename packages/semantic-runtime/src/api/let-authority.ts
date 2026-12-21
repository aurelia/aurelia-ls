import type { KernelStore } from '../kernel/store.js';
import type { RuntimeBindingExpressionAccessResolution } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import { bindingContextSlotTargetTypeShape } from '../configuration/binding-scope-slot-projector.js';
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

function withoutLet(types: CheckerTypeShapeAccess, risk: UncertainLetTarget, name: string, exactReceiver: boolean) {
  const scope = risk.scope.predecessor ?? risk.scope;
  // Removing the possible override exposes the ordinary lookup, which
  // can continue past a repeat scope. A direct writer or $parent jump
  // instead belongs to one exact receiver.
  return risk.writesMember || exactReceiver ? scope.bindingContext
    : runtimeScopeNamedLookup(types, scope, name)?.context ?? scope.bindingContext;
}

function letMemberMayParticipate(
  store: KernelStore, types: CheckerTypeShapeAccess, risk: UncertainLetTarget, name: string,
  matches: (source: SemanticSourceReference | null) => boolean, exactReceiver = false,
): boolean {
  const context = withoutLet(types, risk, name, exactReceiver);
  const slot = context.lookup(name);
  if (slot && matches(describeAddress(store, slot.sourceAddressHandle))) return true;
  if (!context.contextType) return false;
  const owner = types.resolveReference(context.contextType);
  if (!owner) return false;
  const member = types.memberValueAccess(owner, name, `let-binding-owner:${owner.productHandle}:${name}`).member;
  return !!member && matches(describeAddress(store, checkerTypeMemberSourceAddressHandle(store, member)));
}

/** A local can hide a VM read, or supply an entirely different receiver
 * for a member chain. Trace both type origins, not all namesakes in the
 * project. The ordinary access links describe just the selected one. */
export function letAccessMayParticipate(
  store: KernelStore, types: CheckerTypeShapeAccess, risk: UncertainLetTarget, resolution: RuntimeBindingExpressionAccessResolution,
  name: string, matches: (source: SemanticSourceReference | null) => boolean,
): boolean {
  const node = resolution.occurrence.expression;
  const exact = (resolution.authoredScopeAncestor ?? 0) > 0;
  if (node.$kind === 'AccessScope' || node.$kind === 'CallScope') {
    return node.name.name === name && letMemberMayParticipate(store, types, risk, name, matches, exact);
  }
  if ((node.$kind !== 'AccessMember' && node.$kind !== 'CallMember') || node.name.name !== name) return false;
  const path: string[] = [];
  let root = node.object;
  while (root.$kind === 'AccessMember') {
    path.unshift(root.name.name);
    root = root.object;
  }
  // The result of a call or computed receiver may be open.
  if (root.$kind !== 'AccessScope') return true;
  const original = withoutLet(types, risk, root.name.name, exact || root.ancestor > 0);
  const local = risk.writesMember ? risk.scope.bindingContext : risk.scope.overrideContext;
  const slots = [original.lookup(root.name.name), local.lookup(risk.selected)];
  for (const slot of slots) {
    // Lazy checker references do not necessarily have a product yet.
    let type = slot && bindingContextSlotTargetTypeShape(types.projector, slot,
      `let-receiver:${slot.sourceAddressHandle ?? risk.declaration}:${slot.name}`);
    for (const key of path) type = type && types.memberValueType(type, key, `let-receiver:${type.productHandle}:${key}`);
    if (!type) return true;
    const member = types.memberValueAccess(type, name, `let-receiver:${type.productHandle}:${name}`).member;
    if (member && matches(describeAddress(store, checkerTypeMemberSourceAddressHandle(store, member)))) return true;
  }
  return false;
}

/** A to-binding-context declaration can write a member even when nothing
 * reads it. For a proposed name also check the reads an edit would redirect. */
export function* uncertainLetMembers(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, oldName: string, spelling: string,
  owns: (source: SemanticSourceReference | null) => boolean, edits?: (source: SemanticSourceReference | null) => boolean,
) {
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const risks = uncertainLetTargets(store, resource);
    if (!risks.some(r => r.selected === spelling || r.alternative === spelling)) continue;
    const definitionName = resource.compilation.definition.name;
    for (const risk of risks) {
      if (!risk.writesMember || (risk.selected !== spelling && risk.alternative !== spelling)) continue;
      const types = new CheckerTypeShapeAccess(store, emission.templates.expressionWorld.projector);
      if (letMemberMayParticipate(store, types, risk, oldName, owns)) {
        yield { risk, definitionName, source: semanticExactSourceReference(describeAddress(store, risk.declaration)) };
      }
    }
    if (!edits) continue;
    for (const resolution of resourceLocalRuntimeBindingExpressionAccessResolutions(store, resource)) {
      const risk = uncertainLetAccess(store, risks, resolution, spelling);
      if (!risk) continue;
      const source = describeAddress(store, resolution.nameSourceAddressHandle);
      if (edits(source)) yield { risk, definitionName, source };
    }
  }
}
