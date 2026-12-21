import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { TemplateCompletionCursorContext } from '../inquiry/template-completion.js';
import type { KernelStore } from '../kernel/store.js';
import { CANDIDATE_PROFILE, isFullPreview, frameworkRevision, type SemanticFrameworkObservation } from '../framework/versions.js';
import { assessRouterAttribute } from '../router/migration.js';
import type { SemanticRouterMigrationOutcome, SemanticRouterMigrationRow } from './router-migration.js';
import type { AddressHandle } from '../kernel/handles.js';
import { RouteableComponentKind, type RouterOptionsModel } from '../router/model.js';
import { routerInterpretation } from '../router/interpretation.js';
import { navigationObservations } from '../router/navigation-observations.js';
import { routerViewportObservations } from '../router/viewport-observations.js';
import { historicalRootTarget } from '../router/link-comparison.js';
import { writtenAddress, type Effect, type Reading } from '../router/migration-effect.js';
import type { Match } from '../router/migration-resolution.js';
import { hrefHostKind, RouterResourceInstructionKind, selectedRouterAttribute } from '../router/resource-selection.js';
import { HtmlElement } from '../template/html-ir.js';
import { HydrateAttributeInstruction, MultiAttrInstruction, SetPropertyInstruction } from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import type { SemanticRouterComparison, SemanticRouterDestination, SemanticRouterLinkOutcome } from './contracts.js';
import { describeAddress, semanticExactSourceReference } from './source-reference.js';
import { frameworkObservationKey } from './framework-report.js';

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
  const assessment = assessRouterAttribute(store, app, resource, handle, target);
  if (!assessment) return unknown(basis, 'No single authored routing placement. Review all placements in the project.');
  const { row, before } = assessment.review;
  if (row.status === 'not-ours') return null;
  if (target !== 'redesign-2595') return projectMigrationLink(basis, row);
  if (hrefHostKind(host) !== 'anchor' || host.attributes.some(other => other.productHandle !== handle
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
  const active = historicalRootTarget(app, tree, binding.value);
  if (typeof active === 'string') return unknown(basis, active);
  if (row.status === 'unknown') return unknown(basis, row.reason);
  if (before?.attempt.kind !== 'match' || active.identityHandle !== before.attempt.config.identityHandle) {
    return unknown(basis, 'The active plan is not confirmed by the placement assessment.');
  }
  return projectReview(store, basis, assessment);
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
  return hoverLine(`Active ${label} → ${basis.target === CANDIDATE_PROFILE ? '2.0 candidate' : isFullPreview(basis.target) ? '2.0 preview' : '#2595 preview'} ${frameworkRevision(basis.target)?.slice(0, 10) ?? basis.target}: ${status}.`);
}

function projectMigrationLink(basis: Basis, row: SemanticRouterMigrationRow): SemanticRouterComparison {
  const { before, after, legacy, status, reason } = row;
  if (before == null || after == null || (status !== 'changed' && status !== 'unchanged')) {
    return unknown(basis, reason);
  }
  const describeClick = ({ destination, disposition }: SemanticRouterMigrationOutcome) =>
    destination == null ? disposition : `${destination.component} (${destination.match})`;
  const href = before.href === after.href ? before.href : `${before.href ?? 'none'} → ${after.href ?? 'none'}`;
  const detail = after.disposition === 'native' ? `No router click on this host. Href: ${href ?? 'none'}.`
    : after.disposition === 'native-literal' || after.disposition === 'native-rewritten'
    ? `useHref: false. Browser click, no router interception. Href: ${href ?? 'none'}.`
    : `Before guards: ${describeClick(before)} → ${describeClick(after)}.`
      + (href == null ? '' : ` Href: ${href}.`)
      + (after.reload == null ? '' : ` Reload: ${after.reload.component}.`);
  const hoverLines = [previewHeading(basis, status), hoverLine(detail)];
  if (after.disposition === 'no-href') hoverLines.push(hoverLine(after.summary));
  else if (after.lookup) hoverLines.push(hoverLine(after.lookup));
  return {
    ...basis, status, reason, assessment: { before, after, legacy },
    installed: null, preview: null, withLegacyUrlSyntax: null, alternatives: [], hoverLines,
    displayText: [...hoverLines, reason, before.summary, after.summary, ...row.manualChecks].join('\n'),
  };
}

/** The first pin's cursor contract requires an address and declaration on
 * each known destination. This is a projection of the assessment, not a
 * second route resolver. In particular a saved URL is never the new click. */
function projectReview(
  store: KernelStore, basis: Basis, assessment: NonNullable<ReturnType<typeof assessRouterAttribute>>,
): SemanticRouterComparison {
  const { review: { before, after, legacy, row }, alternative, shadow } = assessment;
  const { reason, status } = row;
  if (!before || !after || !legacy || !before.outcome.href || (status !== 'changed' && status !== 'unchanged')) {
    return unknown(basis, reason);
  }
  const authored = before.outcome.href;
  function project(effect: Effect, reading: Reading): SemanticRouterLinkOutcome | null {
    const destination = (match: Match | null | undefined): SemanticRouterDestination | null => {
      if (!match || match.selected.parent || match.config.openFields.length || match.config.childRoutes.length
        || match.config.paths.length !== 1) return null;
      const { viewport, parameters, match: kind, component, id } = match.destination;
      const declaration = describeAddress(store, match.declaration);
      const address = writtenAddress(match, reading);
      if (!declaration || !address || !viewport || (kind !== 'id' && kind !== 'path')) return null;
      return { component, id, match: kind, parameters, viewport, declaration, address };
    };
    const savedAddress = destination(effect.enter?.(authored));
    if (!savedAddress) return null;
    const { href, address } = effect.outcome;
    if (href == null && effect.attempt.kind === 'no-id') {
      return { href, savedAddress, click: null, copiedHref: null, reloadAfterClick: null };
    }
    const click = effect.attempt.kind === 'match' ? destination(effect.attempt) : null;
    const copiedHref = destination(effect.enter?.(href));
    const reloadAfterClick = destination(effect.enter?.(address));
    if (!click || click.address !== address || !copiedHref || !reloadAfterClick) return null;
    return { href, savedAddress, click, copiedHref, reloadAfterClick };
  }
  const installed = project(before, 'active');
  const preview = project(after, 'proposal');
  const withLegacyUrlSyntax = project(legacy, 'legacy');
  if (!installed?.click || !preview || !withLegacyUrlSyntax) {
    return unknown(basis, 'No single root plan and address reading with exact declarations. Check every placement in the project review.');
  }
  const sourceLabel = routerInterpretation(basis.activeProfile)!.label;
  const summary = `${sourceLabel}: ${describe(installed.click)} (href ${authored}) → #2595 preview ${frameworkRevision(basis.target)?.slice(0, 10) ?? basis.target}: `
    + (preview.click ? `${describe(preview.click)} (href ${preview.href ?? 'none'}).` : 'no href; click unknown.');
  const detail = shadow
    ? `${sourceLabel} reload: ${describe(installed.reloadAfterClick)}. LegacyUrlSyntax: opening ${preview.href ?? authored} selects ${describe(withLegacyUrlSyntax.copiedHref ?? withLegacyUrlSyntax.savedAddress)}.`
    : alternative
      ? `LegacyUrlSyntax: saved ${describe(withLegacyUrlSyntax.savedAddress)}. To keep the RC click: "${alternative.value}" (href ${alternative.href}).`
      : reason;
  const displayText = [
    summary, reason, `${sourceLabel} reload: ${describe(installed.reloadAfterClick)}. Preview copied href: ${describe(preview.copiedHref)}. With LegacyUrlSyntax: ${describe(withLegacyUrlSyntax.copiedHref)}.`,
    `Preview saved ${authored}: ${describe(preview.savedAddress)}. With LegacyUrlSyntax: ${describe(withLegacyUrlSyntax.savedAddress)}; click ${describe(withLegacyUrlSyntax.click)}; reload ${describe(withLegacyUrlSyntax.reloadAfterClick)}.`,
    ...(alternative ? [`Alternative: "${alternative.value}" → ${alternative.href}. ${alternative.preserves}`] : []),
    `${basis.activeProfile?.startsWith('2.0.0-rc.') ? 'RC' : 'Active'} declaration: ${installed.click.declaration.label}. Path: ${preview.savedAddress.declaration.label}. Check existing bookmarks separately.`,
    'Unpublished rule comparison, root base /, ordinary click before guards. Not a target typecheck or proof of activation.',
  ].join('\n');
  return {
    ...basis, status, reason, installed, preview, withLegacyUrlSyntax,
    alternatives: alternative ? [alternative] : [], hoverLines: [hoverLine(summary), hoverLine(detail)], displayText,
  };
}

function describe(destination: SemanticRouterDestination | null): string {
  if (destination == null) return 'unknown';
  const params = Object.entries(destination.parameters).map(([name, value]) => ` ${name}=${value}`).join('');
  return `${destination.component}${params} at ${destination.address}`;
}

type Routed = NonNullable<SemanticRouterMigrationOutcome['destination']>;
interface Issued extends Pick<SemanticRouterMigrationOutcome, 'href' | 'address'> {
  readonly selected: Routed | null;
  readonly reload: Routed | null;
  readonly copied: Routed | null;
  readonly disposition: string;
}

function issued(effect: Effect): Issued {
  const { href, address, destination, disposition, reload, copied } = effect.outcome;
  return { href, address, selected: destination, reload, copied, disposition };
}

function shortDestination(target: Routed, includeId: boolean): string {
  const params = Object.entries(target.parameters).map(([name, value]) => ` ${name}=${value}`).join('');
  const viewport = target.viewport && target.viewport !== 'default' ? ' @' + target.viewport : '';
  return target.component + params + viewport + (includeId && target.id ? ' (' + target.id + ')' : '');
}

function transition(before: Routed, after: Routed) {
  const distinguish = before.component === after.component && before.id !== after.id;
  const from = shortDestination(before, distinguish);
  const to = shortDestination(after, distinguish);
  return from === to ? null : from + ' → ' + to;
}

/** One compact consequence, not another source of change detection. Avoid
 * claiming two pages are equivalent merely because the same class renders
 * them. Never invent an activation or pair ambiguous residuals. */
function navigationImpact(rule: string, before: Issued, after: Issued) {
  const action = rule === 'router.link' ? 'Click' : 'Navigation';
  let text: string | null = null;
  if (before.selected && after.selected) {
    const direct = transition(before.selected, after.selected);
    const href = before.href && after.href && before.href !== after.href
      ? 'href ' + before.href + ' → ' + after.href : null;
    const reload = before.address && before.address === after.address && before.reload && after.reload
      && transition(before.reload, after.reload);
    const copied = before.href && before.href === after.href && before.copied && after.copied
      && transition(before.copied, after.copied);
    if (direct) {
      text = action + ': ' + direct + (href ? ' · ' + href : before.href && before.href === after.href ? ' · same href' : '');
    } else if (href) {
      text = action + ': ' + shortDestination(after.selected, false) + ' · ' + href;
    } else if (before.address && after.address && before.address !== after.address) {
      text = 'Written URL: ' + before.address + ' → ' + after.address;
    } else if (reload || copied) {
      text = reload ? 'Reload: ' + reload : 'Open copy: ' + copied;
    } else if (before.selected.match !== after.selected.match) {
      text = action + ': ' + shortDestination(after.selected, false) + ' · ' + before.selected.match + ' → ' + after.selected.match;
    }
  } else if (before.disposition === 'no-match' && after.disposition === 'rejected') {
    text = 'Miss: AUR3401 → rejected navigation';
  } else if (before.disposition === 'rejected' && after.disposition === 'no-match') {
    text = 'Miss: rejected navigation → AUR3401';
  }
  return text && text.length <= 160 && !/[\r\n]/u.test(text) ? text : undefined;
}
export type RouterEntryReview =
  | { readonly capture: Map<string, Issued | null> }
  | { readonly previous: ReadonlyMap<string, Issued | null> };

/** Re-resolve the original URLs at the new root. Never infer re-entry
 * from the new click or from a generated path with an unknown caller. */
function priorAddressDetail(old: Issued, effect: Effect): string {
  const { href, address } = effect.outcome;
  if (!effect.enter || (old.href === href && old.address === address)) return '';
  const read = (role: string, value: string) => {
    const match = effect.enter?.(value);
    const details = match ? [match.destination.component, ...Object.entries(match.destination.parameters)
      .map(([name, parameter]) => name + '=' + parameter)].join(' ')
      : effect.misses?.(value) ? 'no matching route' : 'unresolved';
    return ' Prior ' + role + ' ' + value + ' → ' + details + '.';
  };
  if (old.href && old.href === old.address) return read('href and written URL', old.href);
  return (old.href && old.href !== href ? read('href', old.href) : '')
    + (old.address && old.address !== address ? read('written URL', old.address) : '');
}

/** Detached, source-addressed facts for one committed profile. No global
 * package lookup: only a reached registration and its own router products. */
export function routerFrameworkObservations(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission, signal?: AbortSignal, entries?: RouterEntryReview,
): readonly SemanticFrameworkObservation[] {
  const observations = [...routerViewportObservations(store, app)];
  const record = (
    rule: string,
    handle: AddressHandle | null,
    options: RouterOptionsModel,
    fact: { value: string; detail?: string } | string,
  ) => {
    const source = semanticExactSourceReference(describeAddress(store, handle));
    if (source?.path == null || source.start == null || source.end == null) return;
    const location = app.project.sourceOwnership.resolveWorkspacePath(source.path);
    if (location.kind !== 'resolved') return;
    const label = routerInterpretation(options.activeProfile)?.label;
    const state = label != null && options.registrationProblem == null && typeof fact !== 'string' ? 'known' : 'unknown';
    const value = options.registrationProblem ?? (label == null ? 'No supported router version at this registration.'
      : typeof fact === 'string' ? fact : fact.value);
    const detail = state === 'known' && typeof fact !== 'string' ? fact.detail ?? '' : '';
    observations.push({
      rule, filePath: location.source.hostPath, start: source.start, end: source.end, state, value,
      message: `${label ?? 'Unresolved router'}: ${value}${detail}`,
    });
  };

  const configs = new Map(app.routes.readRouteConfigs().map(config => [config.identityHandle, config]));
  for (const context of app.routeContexts.readRouteConfigContexts()) {
    const options = app.routerOptions.readRouterOptionsForReference(context.options);
    if (options == null || context.parent == null || context.config.identityHandle == null) continue;
    const config = configs.get(context.config.identityHandle);
    if (config == null) continue;
    const component = config.component;
    if (config.paths.includes('') && config.childRoutes.length > 0) {
      const rules = routerInterpretation(options.activeProfile);
      record('router.empty-parent', config.sourceAddressHandle, options,
        !options.linkOptionsClosed || options.useEagerLoading || config.openFields.some(field => field === 'path' || field === 'children')
          ? 'Check eager recognition and the effective routes of this layout.'
          : { value: rules?.fullResidueChildren
            ? 'An empty layout can pass the whole unmatched path to its children.'
            : 'A full unmatched path stops before child lookup. Check the fallback or a failed deep link.' });
    }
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
          : {
            value: `${component.localName ?? 'Component'} path ${JSON.stringify(config.paths)}: id ${JSON.stringify(config.id) ?? 'null'}, nav ${String(config.nav)}.`,
            // #2441 can change the lookup key without changing the address.
            detail: config.idOrigin === 'convention'
              ? ` If grouping parameters by route, check the key ${JSON.stringify(config.id ?? context.friendlyPath)}.`
              : undefined,
          });
    }
  }

  if (!entries) return observations.concat(navigationObservations(store, app, signal));
  // Only detached facts cross between the short-lived worlds. Suppress
  // ambiguous pairings; repeated source text is not a placement key.
  const details = new Map<string, { detail: string; impact?: string } | null>();
  const navigation = navigationObservations(store, app, signal, (row, effect) => {
    if (!row.placement) return;
    const key = frameworkObservationKey(row);
    if ('capture' in entries) {
      const { capture } = entries;
      capture.set(key, !effect?.enter || row.state !== 'known' || capture.has(key) ? null : issued(effect));
    } else {
      const old = entries.previous.get(key);
      if (old) details.set(key, effect && !details.has(key) ? {
        detail: priorAddressDetail(old, effect),
        impact: row.state === 'known' ? navigationImpact(row.rule, old, issued(effect)) : undefined,
      } : null);
    }
  });
  if (!details.size) return observations.concat(navigation);
  // Keep the endpoint value untouched. Replay evidence explains the impact;
  // presentation alone must not create a change or mutate an active answer.
  return observations.concat(navigation.map(row => {
    const delta = row.placement && details.get(frameworkObservationKey(row));
    return delta ? { ...row, message: row.message + delta.detail, ...(delta.impact && { impact: delta.impact }) } : row;
  }));
}
