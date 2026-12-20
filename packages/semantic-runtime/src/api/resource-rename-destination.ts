import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { registrationResourceKindFor, ResourceDefinitionKind, runtimeResourceKeyForKind } from '../resources/resource-kind.js';
import { hasBrowserTagIdentity } from '../template/browser-template-parser.js';
import type { TemplateResourceScope } from '../template/compiler-world.js';
import { readVisibleTemplateResourceDefinition } from '../template/compiler-resource-lookup.js';
import { expressionResourceOccurrences } from '../template/expression-resource-occurrence.js';
import { runtimeAcceptedBindingExpressionAstForParse } from '../template/expression-parse-projection.js';
import { isHtmlVoidElement } from '../template/html-elements.js';
import { htmlElementAttributeOwnersByElementProduct } from '../template/html-ir.js';
import { HydrateElementInstruction } from '../template/instruction-ir.js';
import { isRuntimeLetElement, runtimeAttributeName, runtimeElementLookupName } from '../template/runtime-dom-name.js';
import { resourceLocalCompilerReachableHtmlAttributeProductHandles } from '../template/runtime-resource-ownership.js';
import { isTemplateSpecialAttributeName, TemplateSpecialAttributeName } from '../template/special-attribute-source.js';
import { resourceLocalEffectiveTemplateExpressionParses } from '../template/template-expression-selection.js';
import { globalDeclaredType } from '../type-system/dom-node-type.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { attributeRenameDispatchConflict } from './attribute-rename-dispatch.js';
import { describeAddress } from './source-reference.js';

interface RenameTarget {
  readonly resourceKind: ResourceDefinitionKind | `${ResourceDefinitionKind}`;
  readonly selectedName: string;
  readonly definitionProductHandle: ProductHandle | null;
}

/** Check the selected attribute tokens, not other aliases of the same
 * definition. The source-side check also runs during preparation. */
export function attributeRenameUseConflict(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, target: RenameTarget, destination: string | null,
): { implicit: boolean; message: string } | null {
  if (registrationResourceKindFor(target.resourceKind) !== ResourceDefinitionKind.CustomAttribute
    || target.definitionProductHandle == null) return null;
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const { compilation } = resource;
    const uses = compilation.attributeClassification.classifications.filter(classification =>
      classification.resource?.definitionProductHandle === target.definitionProductHandle);
    if (!uses.length) continue;
    const syntaxes = new Map(compilation.attributeSyntax.syntaxes.map(syntax => [syntax.productHandle, syntax]));
    const reachable = resourceLocalCompilerReachableHtmlAttributeProductHandles(resource);
    const owners = htmlElementAttributeOwnersByElementProduct(compilation.html.nodes, compilation.html.attributes);
    for (const use of uses) {
      const syntax = syntaxes.get(use.syntaxProductHandle);
      if (!syntax?.attribute.productHandle || !reachable.has(syntax.attribute.productHandle)
        || syntax.target !== target.selectedName) continue;
      const where = describeAddress(store, syntax.targetSourceAddressHandle)?.label ?? syntax.rawName;
      // Bind commands infer their source from the attribute target before
      // selecting the primary bindable. Plain presence has no such command.
      if (syntax.command && syntax.rawValue === '') return {
        implicit: true,
        message: `An implicit source at ${where} can change when '${target.selectedName}' moves. Supply an explicit binding value first.`,
      };
      if (!destination || !use.ownerNode.productHandle) continue;
      const conflict = attributeRenameDispatchConflict(
        store, compilation.compilerWorld, owners.get(use.ownerNode.productHandle), syntax, destination,
      );
      if (conflict) return { implicit: false, message: conflict };
      // An element input wins before the compiler consults the custom
      // attribute registry, including a public alias of a different field.
      for (const instruction of compilation.compiledTemplate.instructions) {
        if (!(instruction instanceof HydrateElementInstruction)
          || instruction.node.productHandle !== use.ownerNode.productHandle) continue;
        const element = readVisibleTemplateResourceDefinition(store, instruction.resource);
        if (element?.type === ResourceDefinitionKind.CustomElement
          && compilation.compilerWorld.resourceResolver.bindables(element).attr(destination)) {
          return { implicit: false,
            message: `The bindable '${destination}' on '${element.name}' would take precedence over the custom attribute at ${where}.` };
        }
      }
    }
  }
  return null;
}

/** Replacing a registration can capture a site absent from the rename rows.
 * Check the selected key, including aliases, in each consuming compiler scope. */
export function resourceRenameDestinationConflict(
  store: KernelStore, emission: AureliaAppWorldProjectEmission,
  target: RenameTarget,
  destination: string,
): string | null {
  if (target.selectedName === destination) return null;
  const kind = registrationResourceKindFor(target.resourceKind);
  const selected = target.definitionProductHandle;
  if (kind == null || selected == null) return 'Cannot verify the registration affected by this rename.';
  const from = runtimeResourceKeyForKind(kind, target.selectedName);
  const to = runtimeResourceKeyForKind(kind, destination);
  if (!from || !to) return 'Cannot verify the resource lookup keys.';
  if (kind === ResourceDefinitionKind.CustomAttribute && isTemplateSpecialAttributeName(destination)) {
    return `'${destination}' is consumed by the template compiler before ordinary attribute lookup.`;
  }
  if (kind === ResourceDefinitionKind.CustomElement) {
    const tags = globalDeclaredType(emission.typeSystem, 'HTMLElementTagNameMap');
    if (isHtmlVoidElement(destination) || (tags && checkerPropertySymbol(emission.typeSystem.checker, tags, destination))) {
      return `'${destination}' is an HTML element name. Renaming '${target.selectedName}' could change parsing or native behavior.`;
    }
  }
  let visible = false;
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const { compilation, runtimeAnalysis } = resource;
    const scopes = new Set<TemplateResourceScope>([compilation.compilerWorld.resourceScope]);
    for (const context of runtimeAnalysis.runtimeRendering.dynamicInstructionContexts) scopes.add(context.resourceScope);
    for (const { origin } of runtimeAnalysis.runtimeComposition.spreads.compilations) {
      if (origin.kind !== 'template') scopes.add(origin.resourceScope);
    }
    let relevant = false;
    let winsSource = false;
    for (const scope of scopes) {
      const current = scope.lookups.find(row => row.lookupKey === from);
      const owns = current?.winner.definitionProductHandle === selected;
      const masked = scope.exclusions.some(row => row.loser.definitionProductHandle === selected && row.lookupKeys.includes(from));
      if (!owns && !masked) continue;
      relevant = visible = true;
      winsSource ||= owns;
      const occupied = scope.lookups.find(row => row.lookupKey === to)
        ?? scope.blockedLookups.find(row => row.lookupKey === to);
      // A component-local winner can deliberately mask the global name.
      // Renaming the loser doesn't move those uses; renaming the winner
      // moves its uses with it. Both scopes still constrain the destination.
      const competing = scope.exclusions.find(row => row.lookupKeys.includes(to)
        || (row.lookupKeys.includes(from) && (!current || row.winner.definitionProductHandle == null
          || row.winner.definitionProductHandle !== current.winner.definitionProductHandle
          || row.loser.definitionProductHandle == null)));
      if (occupied || competing) {
        const where = describeAddress(store, occupied?.sourceAddressHandle ?? competing?.winnerKeySourceAddressHandle ?? null);
        return `Renaming '${target.selectedName}' to '${destination}' conflicts with another registration in '${compilation.definition.name}'`
          + (where ? ` at ${where.label}.` : '.');
      }
    }
    if (!relevant) continue;
    const captures = (where: string) => `'${destination}' would capture an existing use at ${where} in '${compilation.definition.name}'.`;
    if (kind === ResourceDefinitionKind.CustomElement) {
      const { nodes, attributes } = compilation.html;
      for (const owner of htmlElementAttributeOwnersByElementProduct(nodes, attributes).values()) {
        const asElement = owner.attributes.find(attr =>
          runtimeAttributeName(attr.rawName, owner.namespace) === String(TemplateSpecialAttributeName.AsElement));
        const lookup = runtimeElementLookupName(owner.tagName, owner.namespace, asElement?.value ?? null);
        if (winsSource && lookup === target.selectedName && !asElement) {
          if (isRuntimeLetElement(destination, owner.namespace)) {
            return `Aurelia compiles <${destination}> as a let declaration before custom element lookup.`;
          }
          if (hasBrowserTagIdentity(destination)) {
            return `The browser may change parsing or namespace for <${destination}> before Aurelia looks up the element.`;
          }
        }
        if (lookup === destination) {
          const handle = asElement?.valueAddressHandle ?? owner.element.tagNameAddressHandle;
          return captures(describeAddress(store, handle)?.label ?? owner.tagName);
        }
        // The DOM supplies the decoded value even when there is no
        // hydration row for that spelling. The edit list only moves
        // authored name matches. An untouched lookup could expose a
        // shadowed definition; moving the loser cannot cause that.
        if (winsSource && lookup === target.selectedName && asElement
          && asElement.rawValue.toLowerCase() !== target.selectedName.toLowerCase()) {
          const where = describeAddress(store, asElement.valueAddressHandle)?.label ?? owner.tagName;
          return `The as-element use at ${where} would be left behind. Spell '${target.selectedName}' directly before renaming.`;
        }
      }
    } else if (kind === ResourceDefinitionKind.CustomAttribute) {
      for (const syntax of compilation.attributeSyntax.syntaxes) {
        if (syntax.target === destination) return captures(describeAddress(store, syntax.sourceAddressHandle)?.label ?? syntax.rawName);
      }
    } else {
      for (const parse of resourceLocalEffectiveTemplateExpressionParses(store, resource)) {
        const expression = runtimeAcceptedBindingExpressionAstForParse(parse);
        if (expression && expressionResourceOccurrences(expression).some(o =>
          o.resourceKind === kind && o.expression.name.name === destination)) {
          return captures(describeAddress(store, parse.sourceAddressHandle)?.label ?? destination);
        }
      }
    }
  }
  return visible ? null : `No compiler scope proves ownership of '${target.selectedName}'.`;
}
