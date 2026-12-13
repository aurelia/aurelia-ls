import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { TemplateCompletionCursorContext } from '../inquiry/template-completion.js';
import type { KernelStore } from '../kernel/store.js';
import { frameworkRevision, type SemanticFrameworkObservation } from '../framework/versions.js';
import { assessRouterAttribute } from '../router/migration.js';
import type { SemanticRouterMigrationOutcome, SemanticRouterMigrationRow } from './router-migration.js';
import type { AddressHandle } from '../kernel/handles.js';
import { RouteableComponentKind, type RouterOptionsModel } from '../router/model.js';
import { routerInterpretation } from '../router/interpretation.js';
import { activeRootLink, previewId, reviewRootLink, type LinkMatch, type LinkReview } from '../router/link-comparison.js';
import { RouterResourceInstructionKind, selectedRouterAttribute } from '../router/resource-selection.js';
import { HtmlElement } from '../template/html-ir.js';
import { HydrateAttributeInstruction, MultiAttrInstruction, SetPropertyInstruction } from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import type { SemanticRouterComparison, SemanticRouterDestination, SemanticRouterLinkOutcome } from './contracts.js';
import { describeAddress, semanticExactSourceReference } from './source-reference.js';

type Basis = Pick<SemanticRouterComparison, 'source' | 'slot' | 'registration' | 'owner' | 'target' | 'installedVersion' | 'activeProfile'>;

/** Ask at the selected attribute, never at the first public route row with a matching string. */
export function compareRouterLink(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission,
  resource: TemplateResourceRuntimeAnalysisEmission,
  cursor: TemplateCompletionCursorContext,
  shared: boolean,
  target: Basis['target'],
): SemanticRouterComparison | null {
  const handle = cursor.htmlAttributeProductHandle;
  if (handle == null || cursor.valueSiteProductHandle == null || cursor.htmlNodeProductHandle == null) return null;
  const attribute = store.readProductDetail(TemplateProductDetails.HtmlAttribute, handle);
  const host = store.readProductDetail(TemplateProductDetails.HtmlNode, cursor.htmlNodeProductHandle);
  if (attribute == null || !(host instanceof HtmlElement)) return null;
  const instruction = resourceLocalTemplateInstructions(resource).find(row =>
    row instanceof HydrateAttributeInstruction && row.attribute.productHandle === handle);
  if (!(instruction instanceof HydrateAttributeInstruction)) return null;
  const selected = selectedRouterAttribute(store, instruction.resource);
  const source = describeAddress(store, attribute.sourceAddressHandle);
  if (selected == null || source == null) return null;

  const treeOwners = app.routeInstructions.readViewportInstructionTrees().filter(tree => tree.attributeProductHandle === handle);
  const tree = treeOwners.length === 1 ? treeOwners[0] : null;
  const root = resource.compilation.compilerWorld.world.appRoot?.productHandle;
  const options = shared ? null : tree == null
    ? app.routerOptions.readRouterOptions().find(option => option.appRoot.productHandle === root)
    : app.routerOptions.readRouterOptionsForReference(tree.options);
  const bindings = instruction.bindingInstructionProductHandles.map(product =>
    store.readProductDetail(TemplateProductDetails.Instruction, product));
  const binding = bindings[0];
  // Primary literals and static route: can both lower to SetProperty. Consult the authored segment.
  const segment = cursor.selectedMultiBindingSegmentProductHandle == null ? null
    : store.readProductDetail(TemplateProductDetails.MultiBindingSegment, cursor.selectedMultiBindingSegmentProductHandle);
  const slot = tree?.authoredSlot ?? (selected === RouterResourceInstructionKind.Href ? 'href'
    : segment?.bindable?.reference.name === 'route' ? 'route' : 'primary');
  const basis: Basis = {
    target, slot, source,
    owner: describeAddress(store, options?.appRoot.addressHandle ?? null),
    registration: describeAddress(store, options?.registrationSourceAddressHandle ?? null),
    installedVersion: options?.installedRouterVersion ?? null,
    activeProfile: options?.activeProfile ?? null,
  };
  if (shared || treeOwners.length > 1) return unknown(basis, 'Multiple template owners or placements. Select one app and check each placement.');
  if (options?.registrationProblem != null) return unknown(basis, options.registrationProblem);
  if (target !== 'redesign-2595') {
    const row = assessRouterAttribute(store, app, resource, handle, target);
    if (row == null) return unknown(basis, 'No single authored routing placement. Review all placements in the project.');
    if (row.status === 'not-ours') return null;
    return projectMigrationLink(basis, row);
  }
  if (host.tagName !== 'a' || host.attributes.some(other => other.productHandle !== handle
    && /^(?:href|load|external|data-external|target|download)(?:\.|$)/iu.test(other.rawName ?? ''))) {
    return unknown(basis, 'Click handling depends on the host, competing attributes or browser behavior.');
  }
  if (bindings.length !== 1 || (segment != null && slot !== 'route') || !(binding instanceof SetPropertyInstruction
    || (binding instanceof MultiAttrInstruction && binding.target === 'route' && binding.command == null
      && binding.expressionProductHandle == null))) {
    return unknown(basis, 'Bound or compound link: a live value, context or changed primary binding requires separate target lowering.');
  }
  if (attribute.rawValue !== attribute.value || tree == null) {
    return unknown(basis, 'No single closed instruction for this spelling. Check encoded text, dynamic bindings and route context.');
  }
  if (slot === 'href' && options?.useHref !== true) return unknown(basis, 'Router interception is disabled or open for this href.');
  if (slot !== 'route' && binding.value !== attribute.value) return unknown(basis, 'The authored slot cannot be established.');
  const result = reviewRootLink(app, tree, binding.value);
  return typeof result === 'string' ? unknown(basis, result) : projectReview(store, basis, binding.value, result);
}

function unknown(basis: Basis, reason: string): SemanticRouterComparison {
  const hoverLines = [previewHeading(basis, 'unknown'), hoverLine(reason)];
  return {
    ...basis, status: 'unknown', reason, alternatives: [], installed: null, preview: null, withLegacyUrlSyntax: null,
    hoverLines, displayText: hoverLines.join('\n'),
  };
}

function hoverLine(text: string): string {
  const line = text.replace(/[\r\n]+/gu, ' ');
  return line.length <= 160 ? line : line.slice(0, 159).replace(/[\uD800-\uDBFF]$/u, '') + '…';
}

function previewHeading(basis: Basis, status: SemanticRouterComparison['status']): string {
  const label = routerInterpretation(basis.activeProfile)?.label ?? 'unresolved';
  return hoverLine(`Active ${label} → #2595 preview ${frameworkRevision(basis.target)?.slice(0, 10) ?? basis.target}: ${status}.`);
}

function projectMigrationLink(basis: Basis, row: SemanticRouterMigrationRow): SemanticRouterComparison {
  const { before, after, legacy, status, reason } = row;
  if (before == null || after == null || (status !== 'changed' && status !== 'unchanged')) {
    return unknown(basis, reason);
  }
  const describeClick = ({ destination, disposition }: SemanticRouterMigrationOutcome) =>
    destination == null ? disposition : `${destination.component} (${destination.match})`;
  const href = before.href === after.href ? before.href : `${before.href ?? 'none'} → ${after.href ?? 'none'}`;
  const detail = after.disposition === 'native-literal' || after.disposition === 'native-rewritten'
    ? `useHref: false. Browser click, no router interception. Href: ${href ?? 'none'}.`
    : `Before guards: ${describeClick(before)} → ${describeClick(after)}.`
      + (href == null ? '' : ` Href: ${href}.`)
      + (after.reload == null ? '' : ` Reload: ${after.reload.component}.`);
  const hoverLines = [previewHeading(basis, status), hoverLine(detail)];
  return {
    ...basis, status, reason, assessment: { before, after, legacy },
    installed: null, preview: null, withLegacyUrlSyntax: null, alternatives: [], hoverLines,
    displayText: [...hoverLines, reason, before.summary, after.summary, ...row.manualChecks].join('\n'),
  };
}

function projectReview(
  store: KernelStore, basis: Basis, text: string, review: LinkReview,
): SemanticRouterComparison {
  const sourceLabel = routerInterpretation(basis.activeProfile)!.label;
  const { installed: rc, path, identity, viewport, suffix, prefix } = review;
  const explicit = basis.slot === 'route';
  const choice = explicit ? identity : path;
  const authored = prefix + text;
  const rendered = choice == null ? null : prefix + choice.path;
  const destination = (match: LinkMatch, address: string, installed = false): SemanticRouterDestination => ({
    component: match.config.component!.localName!,
    id: installed ? match.config.id : previewId(match.config),
    match: match.match, parameters: match.parameters, viewport, address,
    declaration: describeAddress(store, match.declaration)!,
  });
  const original = destination(rc, prefix + rc.path + suffix, true);
  const literal = destination(path, authored);
  const click = choice == null ? null : destination(choice, prefix + choice.path);
  const reload = destination(review.installedReload, prefix + review.installedReload.path + suffix, true);
  const installed: SemanticRouterLinkOutcome = {
    href: authored, click: original, copiedHref: original, savedAddress: original, reloadAfterClick: reload,
  };
  // An explicit identity generates its path. Subsequent URL reads do not see the original slot.
  const generated = !explicit ? literal : review.generatedRead == null ? null
    : destination(review.generatedRead, prefix + review.generatedRead.path);
  const preview: SemanticRouterLinkOutcome = {
    href: rendered, click, savedAddress: literal, copiedHref: generated, reloadAfterClick: generated,
  };
  // LegacyUrlSyntax reads *addresses* with RC syntax. New authored strings still use path
  // grammar. A literal @ in a parameter must be escaped on write so that a reload preserves it.
  const legacyRead = destination(rc, prefix + rc.path);
  const absorbedViewport = text.includes('@');
  const escaped = click == null || explicit ? click : { ...click, address: click.address.replace('@', '%40') };
  const legacyCopy = !explicit ? legacyRead : review.legacyGeneratedRead == null ? null
    : destination(review.legacyGeneratedRead, prefix + review.legacyGeneratedRead.path);
  const legacy: SemanticRouterLinkOutcome = {
    href: rendered, click: escaped, savedAddress: legacyRead, copiedHref: legacyCopy,
    reloadAfterClick: !explicit && absorbedViewport ? escaped : legacyCopy,
  };

  const shadow = review.installedReload.config !== rc.config;
  const changed = choice?.config !== rc.config || absorbedViewport || rendered !== authored
    || original.address !== click?.address || original.component !== literal.component;
  const alternatives: SemanticRouterComparison['alternatives'][number][] = [];
  let reason: string;
  if (choice == null) {
    reason = `No id "${text}". ${sourceLabel} falls back to the path; explicit route: in the preview requires an id. No click inferred.`;
    if (!absorbedViewport && path.config === rc.config) {
      alternatives.push({ value: text, href: authored, preserves: 'Use the bare path to keep the RC click and href.' });
    }
  } else if (absorbedViewport && !explicit) {
    reason = `${sourceLabel} targets viewport ${viewport}; the preview consumes ${suffix} as parameter text. LegacyUrlSyntax affects URLs, not clicks.`;
  } else if (explicit && choice.config !== rc.config) {
    reason = `${sourceLabel} matches the slash-separated path; explicit route: in the preview selects the entire id and generates a different href.`;
    if (!absorbedViewport && path.config === rc.config) {
      alternatives.push({ value: text, href: authored, preserves: 'Keep the RC path, parameters and href by using a bare path.' });
    }
  } else if (choice.config !== rc.config) {
    reason = `${sourceLabel} tries the local id before the competing path; the preview uses the path. Same href, different click.`;
    if (!shadow && identity?.config === rc.config && basis.slot === 'primary') {
      alternatives.push({ value: 'route: ' + text, href: prefix + identity.path, preserves: 'Keep the RC click, not the original href.' });
    }
  } else if (rendered !== authored) {
    reason = `Explicit route: generates the id's path. The old address ${authored} now selects ${literal.component} without LegacyUrlSyntax.`;
  } else if (original.address !== click?.address) {
    reason = 'The clicked route is unchanged but the preview omits the sole viewport name from the written address.';
  } else {
    reason = 'The same path selects the same route, parameters and href on this placement.';
  }
  if (absorbedViewport && review.installedReload.config === rc.config) {
    // The suffix-free path was independently recognized when checking RC address re-entry.
    alternatives.push({ value: rc.path, href: prefix + rc.path, preserves: 'Keep the parameter on the sole viewport; the copied href changes.' });
  }
  const summary = `${sourceLabel}: ${describe(original)} (href ${authored}) → #2595 preview ${frameworkRevision(basis.target)?.slice(0, 10) ?? basis.target}: ${click == null ? 'no href; click unknown' : describe(click) + ' (href ' + rendered + ')'}.`;
  const alternative = alternatives[0];
  let detail = reason;
  if (shadow && legacyCopy != null && rendered != null) {
    detail = `${sourceLabel} reload: ${reload.component}. LegacyUrlSyntax: opening ${rendered} selects ${legacyCopy.component}. Review competing ids.`;
  } else if (alternative != null && absorbedViewport && explicit && choice != null) {
    detail = `The preview uses the entire id, not a parameter. Use ${alternative.value} to keep RC params; href changes.`;
  } else if (alternative != null && absorbedViewport) {
    const effect = escaped == null ? 'no id, no generated href' : `click writes ${escaped.address}`;
    detail = `LegacyUrlSyntax: saved ${describe(legacyRead)}, ${effect}. Use ${alternative.value} to keep RC params; href changes.`;
  } else if (alternative != null) {
    const cause = choice == null ? 'Missing id' : explicit ? 'Preview uses the whole id, not the RC path' : `Id wins before path on ${sourceLabel}`;
    detail = `${cause}; use "${alternative.value}" to keep the RC click (href ${alternative.href}).`;
  }
  const displayText = [
    summary, reason, `${sourceLabel} reload: ${describe(reload)}. Preview copied href: ${describe(generated)}. With LegacyUrlSyntax: ${describe(legacyCopy)}.`,
    `Preview saved ${authored}: ${describe(literal)}. With LegacyUrlSyntax: ${describe(legacyRead)}; click ${describe(escaped)}; reload ${describe(legacy.reloadAfterClick)}.`,
    ...alternatives.map(item => `Alternative: "${item.value}" → ${item.href}. ${item.preserves}`),
    `RC declaration: ${original.declaration.label}. Path: ${literal.declaration.label}. Check existing bookmarks separately.`,
    'Unpublished rule comparison, root base /, ordinary click before guards. Not a target typecheck or proof of activation.',
  ].join('\n');
  return {
    ...basis, status: changed ? 'changed' : 'unchanged', reason, installed, preview, withLegacyUrlSyntax: legacy,
    alternatives, hoverLines: [hoverLine(summary), hoverLine(detail)], displayText,
  };
}

function describe(destination: SemanticRouterDestination | null): string {
  if (destination == null) return 'unknown';
  const params = Object.entries(destination.parameters).map(([name, value]) => ` ${name}=${value}`).join('');
  return `${destination.component}${params} at ${destination.address}`;
}

/** Detached, source-addressed facts for one committed profile. No global
 * package lookup: only a reached registration and its own router products. */
export function routerFrameworkObservations(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission,
): readonly SemanticFrameworkObservation[] {
  const observations: SemanticFrameworkObservation[] = [];
  const record = (
    rule: string,
    handle: AddressHandle | null,
    options: RouterOptionsModel,
    fact: { value: string } | string,
  ) => {
    const source = semanticExactSourceReference(describeAddress(store, handle));
    if (source?.path == null || source.start == null || source.end == null) return;
    const location = app.project.sourceOwnership.resolveWorkspacePath(source.path);
    if (location.kind !== 'resolved') return;
    const label = routerInterpretation(options.activeProfile)?.label;
    const state = label != null && options.registrationProblem == null && typeof fact !== 'string' ? 'known' : 'unknown';
    const value = options.registrationProblem ?? (label == null ? 'No supported router version at this registration.'
      : typeof fact === 'string' ? fact : fact.value);
    observations.push({
      rule, filePath: location.source.hostPath, start: source.start, end: source.end, state, value,
      message: `${label ?? 'Unresolved router'}: ${value}`,
    });
  };

  const configs = new Map(app.routes.readRouteConfigs().map(config => [config.identityHandle, config]));
  for (const context of app.routeContexts.readRouteConfigContexts()) {
    const options = app.routerOptions.readRouterOptionsForReference(context.options);
    if (options == null || context.parent == null || context.config.identityHandle == null) continue;
    const config = configs.get(context.config.identityHandle);
    if (config == null) continue;
    const component = config.component;
    if (component?.componentKind === RouteableComponentKind.Factory) {
      const rules = routerInterpretation(options.activeProfile);
      const deferred = rules?.deferredFactory && options.useEagerLoading === false && config.paths.length > 0;
      record('router.lazy-factory', component.sourceAddressHandle, options,
        !options.linkOptionsClosed || config.openFields.includes('path') || config.openFields.includes('redirectTo')
          ? 'Factory timing depends on the active path, redirect and eager loading options.'
          : { value: deferred
            ? 'Lazy route: parent metadata registered at setup; factory deferred until navigation or discovery.'
            : 'Route factory resolved during route table setup, not deferred until navigation.' });
    } else if (component?.resolvedIdentityHandle != null) {
      record('router.convention-id', config.sourceAddressHandle, options,
        config.openFields.some(field => field === 'id' || field === 'path' || field === 'nav')
          ? 'The effective route id or navigation setting depends on a runtime value.'
          : { value: `${component.localName ?? 'Component'} path ${JSON.stringify(config.paths)}: id ${JSON.stringify(config.id) ?? 'null'}, nav ${String(config.nav)}.` });
    }
  }

  const trees = app.routeInstructions.readViewportInstructionTrees();
  for (const resource of app.templates.resources) {
    const root = resource.compilation.compilerWorld.world.appRoot;
    const options = root == null ? null : app.routerOptions.readRouterOptionsForAppRoot(root);
    if (options == null) continue;
    for (const instruction of resourceLocalTemplateInstructions(resource)) {
      if (!(instruction instanceof HydrateAttributeInstruction)
        || selectedRouterAttribute(store, instruction.resource) == null) continue;
      const handle = instruction.attribute.productHandle;
      const attribute = handle == null ? null : store.readProductDetail(TemplateProductDetails.HtmlAttribute, handle);
      if (attribute == null || instruction.node.productHandle == null) continue;
      const host = store.readProductDetail(TemplateProductDetails.HtmlNode, instruction.node.productHandle);
      const placements = trees.filter(tree => tree.attributeProductHandle === handle);
      const [bindingHandle] = instruction.bindingInstructionProductHandles;
      const binding = bindingHandle == null ? null : store.readProductDetail(TemplateProductDetails.Instruction, bindingHandle);
      if (!(host instanceof HtmlElement) || host.tagName !== 'a') continue;
      const fact = placements.length === 1 && instruction.bindingInstructionProductHandles.length === 1
        && attribute.value === attribute.rawValue && binding instanceof SetPropertyInstruction
        && !host.attributes.some(other => other.productHandle !== handle
          && /^(?:href|load|external|data-external|target|download)(?:\.|$)/iu.test(other.rawName ?? ''))
        ? activeRootLink(app, placements[0]!, binding.value)
        : 'No single static route link. Check active ownership, live bindings, host attributes and lowering.';
      record('router.link', attribute.sourceAddressHandle, options, fact);
    }
  }
  return observations;
}
