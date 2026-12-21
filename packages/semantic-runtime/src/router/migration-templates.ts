import type { ExpressionAstNode } from '../expression/ast.js';
import { FREEZE_PROFILE } from '../framework/versions.js';
import { AuthoredSourceTextCache } from '../kernel/authored-source-text.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { TemplateCompilerIssueKind } from '../template/compiler-issue.js';
import { AttributeClassificationKind, type AttributeSyntax } from '../template/attribute-syntax.js';
import { bindingExpressionAstForProduct } from '../template/expression-parse-product.js';
import { HtmlNamespaceKind, htmlElementAttributeOwnersByAttributeProduct, type HtmlElementAttributeOwner } from '../template/html-ir.js';
import {
  HydrateAttributeInstruction, MultiAttrInstruction, PropertyBindingInstruction, SetPropertyInstruction,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { runtimeAttributeName } from '../template/runtime-dom-name.js';
import {
  resourceLocalCompilerReachableHtmlAttributeProductHandles, resourceLocalTemplateInstructions,
} from '../template/runtime-resource-ownership.js';
import type { ImperativeNavigationValue } from './imperative-types.js';
import { openValue, type MigrationInput } from './migration-input.js';
import type { MigrationContexts, Placement } from './migration-context.js';
import { createLoadReceiverReader, hrefHostKind, loadReceiverUncertainty, RouterResourceInstructionKind, selectedRouterAttribute } from './resource-selection.js';
import { EagerRouteComponentKind, type EagerPathGenerationInstruction } from './route-eager-path-generation.js';
import type { RouteInstructionOccurrence } from './route-instruction-materialization.js';

// A field initializer or an observed binding value does not prove what will
// be supplied on the next change notification or interaction.
function literalTree(node: ExpressionAstNode | null): boolean {
  switch (node?.$kind) {
    case 'PrimitiveLiteral': return true;
    case 'ArrayLiteral': return node.elements.every(literalTree);
    case 'ObjectLiteral': return node.values.every(literalTree);
    default: return false;
  }
}

// Load._getTarget distinguishes the primary path from the explicit id.
// Read only the compiler-selected fields. A component name, parameter map
// or instruction cannot be inferred by evaluating the application.
function literalParameters(node: ExpressionAstNode | null) {
  if (node?.$kind !== 'ObjectLiteral') return null;
  const entries = new Map<string, string>();
  for (const [i, key] of node.keys.entries()) {
    const value = node.values[i];
    if (typeof key !== 'string' || key === '__proto__' || entries.has(key)
      || value?.$kind !== 'PrimitiveLiteral' || typeof value.value !== 'string') return null;
    entries.set(key, value.value);
  }
  return Object.fromEntries(entries);
}

function frozenTarget(
  slot: 'route' | 'primary', literal: string | null, expression: ExpressionAstNode | null,
  parameters: ExpressionAstNode | null, companion: boolean,
): ImperativeNavigationValue {
  const unknown = openValue('Check the complete path or route, parameters and any child instructions at binding time.');
  if (literal != null) {
    if (!companion) return { kind: 'string', value: literal };
    const params = literalParameters(parameters);
    if (!params) return unknown;
    return { kind: 'object', slot: slot === 'route' ? 'route' : 'path', value: literal,
      params, hasParams: true, viewport: null, children: [] };
  }
  if (companion || slot === 'route' || expression?.$kind !== 'ObjectLiteral') return unknown;
  const keys = expression.keys;
  const fields = keys.filter(name => name === 'route' || name === 'path' || name === 'component');
  const field = fields[0];
  if (!field || fields.length !== 1 || new Set(keys).size !== keys.length
    || keys.some(key => key !== field && key !== 'params' && key !== 'viewport')) return unknown;
  const target = expression.values[keys.indexOf(field)];
  const viewport = expression.values[keys.indexOf('viewport')];
  const hasParams = keys.includes('params');
  const params = hasParams ? literalParameters(expression.values[keys.indexOf('params')] ?? null) : {};
  if (!params || target?.$kind !== 'PrimitiveLiteral' || typeof target.value !== 'string') return unknown;
  if (viewport && (viewport.$kind !== 'PrimitiveLiteral' || typeof viewport.value !== 'string')) return unknown;
  return { kind: 'object', slot: field, value: target.value, params, hasParams,
    viewport: viewport?.$kind === 'PrimitiveLiteral' && typeof viewport.value === 'string' ? viewport.value : null, children: [] };
}

function eagerValue(instruction: EagerPathGenerationInstruction): ImperativeNavigationValue {
  const values: [string, string][] = [];
  if (instruction.params.mayHaveUnknownProperties) return openValue('Route parameters have unknown keys.');
  for (const [key, element] of instruction.params.values) {
    if (element.kind !== 'closed' || element.placeholder || element.value == null) {
      return openValue(`The value of route parameter "${key}" is not known at navigation time.`);
    }
    values.push([key, element.value]);
  }
  const fields = {
    params: Object.fromEntries(values), viewport: instruction.viewport, children: instruction.children.map(eagerValue),
  };
  const component = instruction.component;
  if (component.kind === EagerRouteComponentKind.String) {
    return { kind: 'object', slot: 'component', value: component.value, ...fields };
  }
  if (component.kind === EagerRouteComponentKind.RouteableComponent && component.localName != null) {
    return { kind: 'component', name: component.localName, identity: component.resolvedIdentityHandle, ...fields };
  }
  return openValue('No single authored routeable component was established.');
}

function inputValue(
  occurrences: readonly RouteInstructionOccurrence[],
  literal: string | null,
): ImperativeNavigationValue {
  if (literal != null) return { kind: 'string', value: literal };
  const values = occurrences.map(({ value }) => value == null
    ? openValue('A live binding, parameter or context is required. Check the value when the link is used.')
    : typeof value === 'string' ? { kind: 'string' as const, value } : eagerValue(value));
  const first = values[0];
  if (!first) return openValue('No static binding result for this placement.');
  return values.some(value => JSON.stringify(value) !== JSON.stringify(first))
    ? openValue('Different renderings in this placement do not agree on the link value.') : first;
}

function hostBehavior(
  host: HtmlElementAttributeOwner, kind: RouterResourceInstructionKind, useHref: boolean | null,
  syntaxes: ReadonlyMap<ProductHandle | null, AttributeSyntax>,
): Pick<MigrationInput, 'native' | 'reason' | 'excluded'> {
  const attribute = (name: string) => host.attributes.find(attr => runtimeAttributeName(attr.rawName, host.namespace) === name);
  const has = (name: string) => attribute(name) != null;
  if (host.attributes.some(attr => {
    const syntax = syntaxes.get(attr.productHandle);
    return syntax?.command != null && /^(?:target|download|external|data-external)$/u.test(syntax.target);
  })) {
    return { excluded: 'unknown', reason: 'Link interception depends on a bound target, download or external marker.' };
  }
  if (kind === RouterResourceInstructionKind.Href && (has('external') || has('data-external'))) {
    return { excluded: 'not-ours', reason: 'External href is left to the browser.' };
  }
  if (kind === RouterResourceInstructionKind.Href && host.attributes.some(attr => /^load(?:\.|$)/u.test(runtimeAttributeName(attr.rawName, host.namespace)))) {
    return { excluded: 'unknown', reason: 'A load resource may own the click while href can still write the address.' };
  }
  if (kind === RouterResourceInstructionKind.Href && useHref === false) return { native: 'disabled-href' };
  const hostKind = hrefHostKind(host);
  if (hostKind !== 'anchor') return { native: kind === RouterResourceInstructionKind.Href ? hostKind : 'non-anchor' };
  if (has('external') || has('data-external')) return { native: 'browser' };
  if (has('download')) return { native: 'download' };
  const target = attribute('target')?.value;
  if (target === '_blank') return { native: 'new-window' };
  if (target != null && target !== '_self') return { excluded: 'unknown', reason: 'The current browsing context determines target handling.' };
  return {};
}

/** Start at the authored compiler syntax. Neither a missing instruction nor
 * the resource name alone proves a working router link. */
export function* templateMigrationInputs(
  index: MigrationContexts,
  locus?: { readonly resource: TemplateResourceRuntimeAnalysisEmission; readonly attribute: ProductHandle },
  incoming = false,
): Iterable<MigrationInput & {
  readonly targetExpression?: ExpressionAstNode;
  readonly authored?: {
    readonly selection: NonNullable<ReturnType<MigrationContexts['source']>>;
    readonly explicitContext: boolean;
    readonly resource: TemplateResourceRuntimeAnalysisEmission;
    readonly attribute: ProductHandle;
  };
}> {
  const { app, store } = index;
  const texts = new AuthoredSourceTextCache('', app.project.inputGeneration.host);
  for (const resource of locus == null ? [...app.templates.resources, ...app.templates.authoringResources] : [locus.resource]) {
    index.signal?.throwIfAborted();
    const c = resource.compilation;
    const root = c.compilerWorld.world.appRoot;
    const options = root == null ? null : app.routerOptions.readRouterOptionsForAppRoot(root);
    const target = c.definition.target;
    const owner = target.localName ?? c.definition.name;
    const ownerSource = index.source(target.declarationSourceAddressHandle);
    const owners = htmlElementAttributeOwnersByAttributeProduct(c.html.nodes, c.html.attributes);
    const reachable = resourceLocalCompilerReachableHtmlAttributeProductHandles(resource);
    const syntaxes = new Map(c.attributeSyntax.syntaxes.map(syntax => [syntax.attribute.productHandle, syntax]));
    const classifications = new Map(c.attributeClassification.classifications.map(row => [row.syntaxProductHandle, row]));
    const failures = new Set(c.bindingCommandLowering.issues.flatMap(issue =>
      issue.issueKind === TemplateCompilerIssueKind.BindingToNonBindable && issue.sourceAddressHandle != null
        ? [issue.sourceAddressHandle] : []));
    const selected = new Map<ProductHandle, HydrateAttributeInstruction>();
    const instructions = resourceLocalTemplateInstructions(resource);
    const receivers = createLoadReceiverReader(instructions);
    for (const instruction of instructions) {
      if (instruction instanceof HydrateAttributeInstruction && instruction.attribute.productHandle != null) {
        selected.set(instruction.attribute.productHandle, instruction);
      }
    }
    for (const syntax of c.attributeSyntax.syntaxes) {
      const handle = syntax.attribute.productHandle;
      if (handle == null || (locus != null && handle !== locus.attribute)) continue;
      const instruction = selected.get(handle);
      const kind = instruction == null ? null : selectedRouterAttribute(store, instruction.resource);
      if (kind == null && syntax.target !== 'load' && syntax.target !== 'href') continue;
      const host = owners.get(handle);
      const attribute = host?.attributes.find(attr => attr.productHandle === handle);
      const source = index.source(attribute?.sourceAddressHandle);
      if (source == null || attribute == null || host == null || !index.includes(source)) continue;
      // Read only the host span admitted for this compiler product and generation.
      // Reconstructing the string would lose quote style, escapes and whitespace.
      const text = texts.read(source.filePath)?.text.slice(source.start, source.end);
      if (text == null) continue;
      const operation = kind ?? syntax.target;
      const base = { source, owner, ownerSource, ownerIdentity: target.identityHandle, options, operation, kind: 'template' as const, text };
      const classification = classifications.get(syntax.productHandle);
      const open = !reachable.has(handle) || classification?.classificationKind === AttributeClassificationKind.Captured
        || classification?.classificationKind === AttributeClassificationKind.Open;
      const segments = c.bindingCommandLowering.multiBindingSegments.filter(row => row.attribute.productHandle === handle);
      if (instruction == null || kind == null || open) {
        // AUR0707 terminates lowering before hydrate-attribute exists. A
        // selected framework resource plus its exact failed segment still
        // establishes why a frozen path binding cannot start on a release.
        if (!open && options && target.identityHandle != null && !instruction
          && selectedRouterAttribute(store, classification?.resource?.toReference() ?? null) === RouterResourceInstructionKind.Load
          && segments.some(row => row.bindable == null && row.targetSourceAddressHandle != null
            && failures.has(row.targetSourceAddressHandle) && /^path(?:\.|$)/u.test(row.rawName))) {
          const bindingError = 'AUR0707: path is not a bindable on this load attribute. The template cannot compile.';
          let reached = false;
          for (const placement of index.owners.get(target.identityHandle) ?? []) {
            if (placement.options !== options) continue;
            reached = true;
            yield { ...base, slot: 'primary', context: 'owner', placement, bindingError,
              editProblem: bindingError, value: openValue(bindingError) };
          }
          if (reached) continue;
        }
        const reason = open ? 'Captured, unreachable or recovered attribute; check the receiving template.'
          : instruction != null || classification?.bindable != null ? 'A local resource or bindable owns this attribute.'
          : 'No router resource was selected for this attribute in the active compiler scope.';
        yield { ...base, placement: null, slot: null, value: openValue(reason), context: 'unknown',
          excluded: open ? 'gap' : 'not-ours', reason };
        continue;
      }
      const slot = kind === RouterResourceInstructionKind.Href ? 'href'
        : segments.some(row => row.bindable?.reference.name === 'route') ? 'route' : 'primary';
      const companionParams = segments.some(row => row.bindable?.reference.name === 'params');
      let context: MigrationInput['context'] = 'owner';
      let literal: string | null = null;
      const frozenLoad = slot !== 'href' && options?.activeProfile === FREEZE_PROFILE;
      const fieldName = slot === 'href' ? 'value' : frozenLoad && slot === 'primary' ? 'path' : 'route';
      let parameters: ExpressionAstNode | null = null;
      let targetExpression: ExpressionAstNode | null = null;
      let targetsSeen = 0;
      let bound = false;
      let dynamic = false;
      const compound = segments.length > 1;
      const customAttribute = segments.some(row => row.bindable?.reference.name === 'attribute');
      for (const product of instruction.bindingInstructionProductHandles) {
        const binding = store.readProductDetail(TemplateProductDetails.Instruction, product);
        if (!(binding instanceof SetPropertyInstruction || binding instanceof PropertyBindingInstruction
          || binding instanceof MultiAttrInstruction)) continue;
        const field = binding instanceof MultiAttrInstruction ? binding.target : binding.targetProperty;
        const expression = binding instanceof SetPropertyInstruction || binding.expressionProductHandle == null ? null
          : bindingExpressionAstForProduct(store, binding.expressionProductHandle);
        if (field === 'context') {
          context = expression?.$kind === 'PrimitiveLiteral' && expression.value === null ? 'root' : 'unknown';
        } else if (field === 'params') {
          parameters = expression;
          dynamic ||= !literalTree(expression);
        } else if (field === fieldName) {
          targetsSeen++;
          targetExpression = expression;
          if (binding instanceof SetPropertyInstruction || (binding instanceof MultiAttrInstruction
            && binding.command == null && binding.expressionProductHandle == null)) literal = binding.value;
          else {
            bound = true;
            dynamic ||= !literalTree(expression);
            if (expression?.$kind === 'PrimitiveLiteral' && typeof expression.value === 'string') literal = expression.value;
          }
        }
      }
      // Only a cursor needs the accepted target AST. Keep it off project
      // inventories, and never let a companion params or context win.
      const authored = incoming && index.source(!segments.length ? attribute.valueAddressHandle
        : segments.find(s => s.bindable?.reference.name === fieldName)?.sourceAddressHandle);
      const site = {
        ...base,
        ...((locus || incoming) && targetExpression && targetsSeen === 1 && { targetExpression }),
        ...(authored && { authored: {
          selection: authored, resource, attribute: handle,
          explicitContext: segments.some(s => s.bindable?.reference.name === 'context'),
        } }),
      };
      const grouped = new Map<Placement, RouteInstructionOccurrence[]>();
      for (const occurrence of index.occurrences.get(handle) ?? []) {
        const placement = index.placements.get(occurrence.context);
        if (placement == null || placement.options !== options) continue;
        const group = grouped.get(placement) ?? [];
        group.push(occurrence);
        grouped.set(placement, group);
      }
      const behavior = hostBehavior(host, kind, options?.useHref ?? null, syntaxes);
      const other = (pattern: RegExp) => host.attributes.some(attr => attr.productHandle !== handle
        && (pattern.test(attr.rawName) || pattern.test(syntaxes.get(attr.productHandle)?.target ?? '')));
      const customReceiver = receivers(instruction, kind).length !== 0;
      const customHost = customReceiver && hrefHostKind(host) === 'anchor';
      const competing = customHost || other(/^(?:\.\.\.|(?:as-element|href|load|onclick|click)(?:\.|$))/iu);
      const interception = customHost ? loadReceiverUncertainty : 'Another attribute may intercept the click or write the same address.';
      const editProblem = index.target === FREEZE_PROFILE && failures.size
        ? 'This template has a non-bindable target. Resolve its compiler errors before changing a link.'
        : host.namespace !== HtmlNamespaceKind.Html || host.element.recoveries.length > 0
        ? 'The link is not an ordinary, unrecovered HTML anchor.'
        : competing || other(/^(?:external|data-external|target|download)(?:\.|$)/iu)
          ? interception
          : attribute.recoveries.length || attribute.rawValue !== attribute.value || instruction.bindingInstructionProductHandles.length !== 1
            ? 'The compiler did not select a single unrecovered binding with exact source text.' : undefined;
      if (slot === 'href' && literal != null && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(literal.trim())) {
        const reason = 'Absolute or external href, not an Aurelia navigation.';
        yield { ...site, slot, context, placement: null, value: openValue(reason), excluded: 'not-ours', reason };
        continue;
      }
      // A repeated static host can reach this source through a wrapper
      // without a separate instruction occurrence. Do not silently drop it.
      let missing = false;
      for (const host of target.identityHandle == null ? [] : index.owners.get(target.identityHandle) ?? []) {
        if (host.options !== options || grouped.has(host)) continue;
        missing = true;
        const reason = 'A hosting template can reach this link without a confirmed routing context. Check that placement before editing.';
        yield { ...site, slot, context, placement: host, value: openValue(reason), excluded: 'gap', reason };
      }
      if (grouped.size === 0 && !missing) {
        const reason = options?.registrationProblem ?? 'No registered routing placement could be established for this template.';
        yield { ...site, slot, context, placement: null, value: openValue(reason), excluded: 'gap', reason, ...behavior };
      }
      for (const [placement, occurrences] of grouped) {
        const value = frozenLoad && (targetsSeen !== 1 || (slot === 'route'
          && segments.some(row => row.bindable?.reference.name === 'path')))
          ? openValue('Use exactly one path or route. Supplying both values prevents a link (AUR3412); check any live bindings.')
          : dynamic ? openValue('The bound value may change before navigation. Check the live target and parameters.')
          : frozenLoad ? frozenTarget(slot, literal, targetExpression, parameters, companionParams)
          : inputValue(occurrences, companionParams ? null : literal);
        // A selected resource isn't proof of exclusive control over the
        // rendered link. The edit veto also applies to a concrete prediction.
        const effect = competing && !behavior.excluded ? { excluded: 'unknown' as const, reason: interception } : behavior;
        yield { ...site, slot, context, placement, value, bound, companionParams, compound, customAttribute, customReceiver, editProblem, ...effect };
      }
    }
  }
}
