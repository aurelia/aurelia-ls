import type { AureliaAppWorldPreTemplateEmission } from '../configuration/app-world-project-pass.js';
import { registrationHidingOpenSeamsForContainer, registrationOpenSeamCanHideResource } from '../di/registration-open-pressure.js';
import { elementResourceCapabilityCandidate } from '../framework/capability-demand-materializer.js';
import { TemplateCompletionSiteKind } from '../inquiry/template-completion.js';
import type { AddressHandle } from '../kernel/handles.js';
import { sourceSpanAddressForAddress } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import { TemplateCompilerHookMembershipState } from '../template/compiler-hook-world.js';
import { readBuiltInVisibleTemplateResource } from '../template/compiler-resource-lookup.js';
import { TemplateResourceVisibilityKind } from '../template/compiler-world-reference.js';
import { HtmlElement, htmlElementAttributeOwnersByElementProduct, HtmlNamespaceKind } from '../template/html-ir.js';
import { HydrateElementInstruction } from '../template/instruction-ir.js';
import { runtimeAttributeName, runtimeElementResourceName } from '../template/runtime-dom-name.js';
import { isTemplateSpecialAttributeName } from '../template/special-attribute-source.js';
import type { TemplateResourceCompilationEmission } from '../template/template-compilation-project-pass.js';
import { answer } from './answer-helpers.js';
import {
  SemanticRuntimeAnswerCoverage, SemanticRuntimeAnswerResult, SemanticRuntimeAnswerSelection,
  type SemanticRuntimeAnswer, type SemanticRuntimeSourceCursorInput, type SemanticTemplateHoverDeclaration,
} from './contracts.js';
import { describeAddress } from './source-reference.js';
import { cursorHtmlRow, definitionRow } from './template-completion.js';

export interface MountedSelection {
  readonly node: HtmlElement;
  readonly definition: CustomElementDefinition;
  readonly source: AddressHandle;
  readonly matchedName: string;
  readonly authored: string;
  readonly closing: boolean;
}

/** Match an authored tag and the compiler's actual hydration, not merely a
 * known resource name. Only compiler facts owned by this generation may
 * enter the proposal. Missing or open resources and built-in capabilities
 * can carry diagnostics on the tag itself. Attributes, expressions and
 * commands have independent receivers and always use the full cursor. */
export function mountedHoverSelection(
  view: KernelStore,
  pre: AureliaAppWorldPreTemplateEmission,
  compilation: TemplateResourceCompilationEmission,
  cursor: SemanticRuntimeSourceCursorInput | null | undefined,
): MountedSelection | null {
  if (cursor?.offset == null || !Number.isSafeInteger(cursor.offset)) return null;
  const { offset } = cursor;
  const { compilerWorld: world, compiledTemplate, html, unit } = compilation;
  const markup = unit.templateSource.markup;
  if (markup == null || html.recoveries.length || compiledTemplate.issues.length
    || compilation.attributeClassification.issues.length || compilation.bindingCommandLowering.issues.length
    || world.issues.length || world.compilerHooks.membershipState !== TemplateCompilerHookMembershipState.ExactNone) return null;
  const { appWorld } = pre;
  if (registrationHidingOpenSeamsForContainer(appWorld.diWorld, appWorld.configuration.openSeamScopes,
    appWorld.containerChainFacts, null, op => registrationOpenSeamCanHideResource(op)).length) return null;
  for (const node of html.nodes) {
    if (!(node instanceof HtmlElement)) continue;
    for (const source of [node.tagNameAddressHandle, node.closingTagNameAddressHandle]) {
      if (source == null) continue;
      const span = view.read(source);
      if (span?.kind !== 'source-span-address' || offset < span.start || offset >= span.end) continue;
      const file = view.read(span.fileHandle);
      if (file?.kind !== 'source-file-address' || file.path !== cursor.filePath
        || node.namespace !== HtmlNamespaceKind.Html || node.recoveries.length
        || html.attributes.some(attr => isTemplateSpecialAttributeName(runtimeAttributeName(attr.rawName, node.namespace))
          && node.attributes.some(ref => ref.productHandle === attr.productHandle))
        || !compiledTemplate.compiledTemplates.some(row => row.compilerReachableNodeProductHandles.includes(node.productHandle))) return null;
      const matches = compiledTemplate.instructions.filter((row): row is HydrateElementInstruction =>
        row instanceof HydrateElementInstruction && row.node.productHandle === node.productHandle);
      const instruction = matches[0];
      if (matches.length !== 1 || instruction?.definitionProductHandle == null
        || instruction.containerless || instruction.auSlotProcessContent || instruction.projections.length
        || instruction.captureSyntaxProductHandles.length) return null;
      const closing = source === node.closingTagNameAddressHandle;
      const authored = markup.slice(span.start, span.end);
      if (!closing && authored !== node.tagName) return null;
      const matchedName = runtimeElementResourceName(authored, node.namespace);
      if (matchedName !== instruction.resourceLookupName
        || runtimeElementResourceName(node.tagName, node.namespace) !== matchedName) return null;
      const winner = world.resourceResolver.el(matchedName);
      if (!winner || winner.visibilityKind === TemplateResourceVisibilityKind.Open
        || winner.definitionProductHandle !== instruction.definitionProductHandle
        || readBuiltInVisibleTemplateResource(view, winner) != null) return null;
      const definition = view.readProductDetail(ResourceProductDetails.Definition, instruction.definitionProductHandle);
      if (!(definition instanceof CustomElementDefinition) || definition.processContent || definition.processContentSlot
        || !definition.target.localName || !definition.target.addressHandle) return null;
      if (enclosingElementNeedsRuntime(view, compilation, node, offset)) return null;
      return { node, definition, source, matchedName, authored, closing };
    }
  }
  return null;
}

/** Element capability and renderer errors cover the entire host, not just
 * its name. A descendant can therefore have the right alias and still
 * need the ordinary cursor's warning. Sibling hosts do not own this site. */
function enclosingElementNeedsRuntime(
  store: KernelStore,
  compilation: TemplateResourceCompilationEmission,
  selected: HtmlElement,
  offset: number,
): boolean {
  const { html, compiledTemplate } = compilation;
  const hosts = html.nodes.filter((node): node is HtmlElement => {
    if (!(node instanceof HtmlElement) || node === selected) return false;
    const span = sourceSpanAddressForAddress(store, node.sourceAddressHandle);
    return span != null && span.start <= offset && offset <= span.end;
  });
  if (!hosts.length) return false;
  const owners = htmlElementAttributeOwnersByElementProduct(hosts, html.attributes);
  for (const owner of owners.values()) {
    if (elementResourceCapabilityCandidate(store, compilation, owner)) return true;
  }
  return compiledTemplate.instructions.some(row =>
    row instanceof HydrateElementInstruction && row.node.productHandle != null && owners.has(row.node.productHandle)
    && (row.definitionProductHandle == null
      || !(store.readProductDetail(ResourceProductDetails.Definition, row.definitionProductHandle) instanceof CustomElementDefinition)));
}

export function readMountedHover(
  store: KernelStore,
  selected: MountedSelection,
): SemanticRuntimeAnswer<SemanticTemplateHoverDeclaration> {
  const { node, source, definition, matchedName, authored } = selected;
  return answer<SemanticTemplateHoverDeclaration>(SemanticRuntimeAnswerResult.Answered,
    'Resolved a mounted element declaration.', {
      kind: 'mounted-resource',
      siteKind: selected.closing ? TemplateCompletionSiteKind.Unknown : TemplateCompletionSiteKind.ElementName,
      html: cursorHtmlRow(store, { htmlNodeProductHandle: node.productHandle, htmlAttributeProductHandle: null }, false),
      activeSource: describeAddress(store, source),
      selectedDefinition: definitionRow(store, definition, matchedName, authored, false),
      selectedBindable: null,
      valueSite: null,
      uncertainty: null,
    }, { selection: SemanticRuntimeAnswerSelection.Exact, coverage: SemanticRuntimeAnswerCoverage.Complete });
}
