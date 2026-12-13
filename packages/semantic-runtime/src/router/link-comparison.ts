import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { AddressHandle } from '../kernel/handles.js';
import { BuiltInTemplateControllerChildViewCardinality } from '../template/template-controller-semantics.js';
import {
  RouteConfigKind,
  RouterClosureKind,
  RouterNavigationTargetKind,
  RouterIssueKind,
  RouterOptionsFieldStateKind,
  ViewportAgentCandidateResolutionKind,
  ViewportFieldStateKind,
  ViewportRequestModel,
  resolvedRouteableComponentName,
  type RouteConfigModel,
  type RouteParameterValueModel,
  type ViewportInstructionTreeModel,
} from './model.js';
import { routerInterpretation } from './interpretation.js';
import { closedRouteTable } from './route-recognition-materialization.js';

export interface LinkMatch {
  readonly config: RouteConfigModel;
  readonly match: 'id' | 'path';
  readonly declaration: AddressHandle;
  readonly parameters: Readonly<Record<string, string>>;
  readonly path: string;
}

export interface LinkReview {
  readonly installed: LinkMatch;
  readonly path: LinkMatch;
  readonly identity: LinkMatch | null;
  readonly installedReload: LinkMatch;
  readonly generatedRead: LinkMatch | null;
  readonly legacyGeneratedRead: LinkMatch | null;
  readonly viewport: string;
  readonly prefix: string;
  readonly suffix: string;
}

/**
 * Compare one static root link against the path/identity split in #2595 (1f1641b78b).
 * No target checker or second app: only admit inputs where both interpretations use the
 * same route table and where placement and URL writing can be proved without live state.
 */
function rootLinkBasis(
  app: AureliaAppWorldProjectEmission,
  tree: ViewportInstructionTreeModel,
  text: string,
) {
  const options = app.routerOptions.readRouterOptionsForReference(tree.options);
  const rules = routerInterpretation(options?.activeProfile);
  if (options?.registrationProblem != null) return options.registrationProblem;
  if (options == null || rules == null) {
    return 'Requires a supported @aurelia/router version at the selected RouterConfiguration import.';
  }
  if (!options.linkOptionsClosed || options.useUrlFragmentHash == null || options.useEagerLoading !== false
    || options.historyStrategy !== 'push') {
    return 'Needs known routing and history options with a root base (hash mode is supported).';
  }
  const routeContext = app.routeRuntimeTopology.readRouteContexts()
    .find(candidate => candidate.identityHandle === tree.routeContext?.identityHandle);
  const context = app.routeContexts.readRouteConfigContexts()
    .find(candidate => candidate.identityHandle === routeContext?.routeConfigContext?.identityHandle);
  if (routeContext == null || context == null || context.parent != null || routeContext.parent != null) {
    return 'Only shell links are compared. A live page, parent or child context may change lookup.';
  }
  if (tree.closure !== RouterClosureKind.Closed || tree.instructions.length !== 1 || tree.generated != null
    || !/^[\w-]+(?:\/[\w-]+)*(?:@[\w-]+)?$/u.test(text)) {
    return 'Only a closed, simple string or a terminal viewport suffix is compared; check parameters, prefixes, query and fragment manually.';
  }

  const configs = new Map(app.routes.readRouteConfigs().map(config => [config.identityHandle, config]));
  const owner = context.config.identityHandle == null ? null : configs.get(context.config.identityHandle);
  if (owner == null || !closedRouteTable(owner, context, configs) || owner.fallback != null
    || owner.openFields.includes('fallback') || app.routeRecognizer.readIssues().some(issue =>
      issue.recognizer.identityHandle === context.recognizer.identityHandle)) {
    return 'The route table is open, conflicting or uses fallback. Check hooks and lazy registrations at runtime.';
  }
  const viewports = app.routeRuntimeTopology.readViewports()
    .filter(candidate => candidate.routeContext?.identityHandle === routeContext.identityHandle);
  const viewport = viewports[0];
  if (viewports.length !== 1 || viewport?.name == null
    || viewport.presenceCardinality !== BuiltInTemplateControllerChildViewCardinality.Single
    || viewport.fallback != null || viewport.defaultComponent != null
    || viewport.fieldStates.some(field => field.stateKind === ViewportFieldStateKind.Open)) {
    return 'Requires one unconditional, known viewport without default or fallback.';
  }
  const suffix = viewport.name === 'default' ? '' : '@' + viewport.name;
  if (text.includes('@') && !rules.splitPathAndIdentity && (!suffix || !text.endsWith(suffix))) {
    return 'The requested viewport is not the sole named host. Check the live viewport selection.';
  }
  const routes = app.routeRecognition.readRecognizedRoutes()
    .filter(route => route.viewportInstructionTree.identityHandle === tree.identityHandle);
  const recognized = routes.at(-1);
  const node = recognized == null ? null : app.routeTree.readRouteNodes()
    .find(node => node.recognizedRoute?.identityHandle === recognized.identityHandle);
  const installedConfig = node?.config?.identityHandle == null ? null : configs.get(node.config.identityHandle);
  const children = context.childRoutes.map(child => configs.get(child.identityHandle!)!);
  if (routes.length === 0 && rules.splitPathAndIdentity && tree.authoredSlot === 'route'
    && !children.some(child => child.id === text || child.idOrigin === 'open')) {
    return { kind: 'missing-id' as const, rules, options };
  }
  const source = tree.instructions[0]?.sourceAddressHandle;
  if (routes.length === 0 && source != null && app.routeRecognition.readIssues().some(issue =>
    issue.issueKind === RouterIssueKind.InstructionNoFallback && issue.sourceAddressHandle === source
    && issue.routeConfig?.identityHandle === owner.identityHandle)) {
    return { kind: 'miss' as const, rules, options };
  }
  const delegated = routes.length === 2 && routes[0]?.path === '' && routes[0]?.residue === text;
  if ((!delegated && routes.length !== 1) || recognized == null || installedConfig == null || recognized.residue != null
    || node?.viewportCandidateResolution !== ViewportAgentCandidateResolutionKind.Sole) {
    return 'No single active plan. Check redirects, residue, viewport ownership and missing parameters.';
  }
  return {
    kind: 'planned' as const, rules, options, routeContext, context, configs, installedConfig, recognized, children,
    viewportName: viewport.name, suffix, delegated,
  };
}

export function reviewRootLink(
  app: AureliaAppWorldProjectEmission,
  tree: ViewportInstructionTreeModel,
  text: string,
): LinkReview | string {
  const basis = rootLinkBasis(app, tree, text);
  if (typeof basis === 'string') return basis;
  if (basis.rules.splitPathAndIdentity) {
    return 'The router redesign is already active. Compare back to installed rules in the framework report.';
  }
  if (basis.kind !== 'planned' || basis.delegated) return 'This site comparison requires a single direct root destination.';
  const { options, routeContext, context, configs, installedConfig, recognized, children, viewportName, suffix } = basis;
  if (options.basePath || options.fieldStates.some(field =>
    field.field === 'basePath' && field.stateKind !== RouterOptionsFieldStateKind.Defaulted)) {
    return 'This site comparison assumes a root base. Check the configured base in the framework report.';
  }
  const eligible = (config: RouteConfigModel) => {
    const name = resolvedRouteableComponentName(config.component);
    return name != null && config.routeKind !== RouteConfigKind.Redirect && config.openFields.length === 0
      && config.childRoutes.length === 0 && config.paths.length === 1
      && app.routeRuntimeTopology.resolveViewportAgentCandidates(
        routeContext.identityHandle, new ViewportRequestModel(config.viewport ?? 'default', name),
      ).resolutionKind === ViewportAgentCandidateResolutionKind.Sole;
  };

  const literalPath = (value: string): LinkMatch | null => {
    const result = app.routeRecognition.matchPath(context, value);
    const config = result == null ? null : configs.get(result.config);
    return config == null || result == null || !eligible(config) ? null : linkMatch(config, 'path', value, result.parameters);
  };
  const path = literalPath(text);
  if (path == null || !eligible(installedConfig)) {
    return 'No single literal path match on the shared closed table. An unmatched path is not a missing generated href.';
  }
  const installed = linkMatch(installedConfig,
    recognized.targetKind === RouterNavigationTargetKind.RouteId ? 'id' : 'path',
    recognized.path, recognized.parameters);
  if (installed == null) return 'Missing exact declarations or closed parameter assignments.';

  // A component-derived id survives a path override on RC.2 but is re-derived in this preview.
  // Never confuse such an id with a written one, or choose a duplicate by array order.
  const identities = children.filter(child => previewId(child) === text);
  const written = identities.filter(hasWrittenId);
  const candidates = written.length === 0 ? identities : written;
  if (candidates.length > 1 || children.some(child => child.idOrigin === 'open')) {
    return 'Ambiguous or open route identities. Review each registration before choosing a destination.';
  }
  let identity: LinkMatch | null = null;
  if (candidates[0] != null) {
    const config = candidates[0];
    const value = config.paths[0];
    if (!eligible(config) || !value || !/^[\w-]+(?:\/[\w-]+)*$/u.test(value)
      || app.routeRecognition.matchPath(context, value)?.config !== config.identityHandle) {
      return 'Identity requires parameter generation, aliases or another placement. No unique static generated href.';
    }
    identity = linkMatch(config, 'id', value, [], true);
    if (identity == null) return 'Missing exact id declaration.';
  }
  if (installed.match === 'id' && identity?.config !== installed.config) {
    return 'The effective id changes under the proposed mount rule. Review the component declaration and mount together.';
  }

  // Reading a written address is a new lookup. A second id may shadow the path
  // generated by the first. Do not follow the resulting address as yet another click.
  const readOldAddress = (value: string): LinkMatch | null => {
    if (value.includes('/')) return literalPath(value);
    const matches = children.filter(child => child.id === value);
    if (matches.length === 0) return literalPath(value);
    const config = matches[0]!;
    const generated = config.paths[0];
    if (matches.length !== 1 || !eligible(config) || !generated || !/^[\w-]+(?:\/[\w-]+)*$/u.test(generated)
      || config.id !== previewId(config)) return null;
    return linkMatch(config, 'id', generated, []);
  };
  const installedReload = readOldAddress(installed.path);
  const generatedRead = identity == null ? null : literalPath(identity.path);
  const legacyGeneratedRead = identity == null ? null : readOldAddress(identity.path);
  if (installedReload == null || (identity != null && (generatedRead == null || legacyGeneratedRead == null))) {
    return 'Could not prove what re-opening the generated address selects. Check competing ids and parameters.';
  }
  if (text.includes('@') && (!text.includes('/') || installed.config !== path.config
    || installed.path + suffix !== text || !Object.values(path.parameters).some(value => value.endsWith(suffix)))) {
    return 'Viewport syntax does not reduce to the same parameterized route. Review URL entry separately.';
  }
  return {
    installed, path, identity, installedReload, generatedRead, legacyGeneratedRead,
    viewport: viewportName, suffix, prefix: options.useUrlFragmentHash ? '/#/' : '/',
  };
}

function hasWrittenId(config: RouteConfigModel): boolean {
  return config.idOrigin === 'mount-id' || config.idOrigin === 'component-id';
}

export function previewId(config: RouteConfigModel): string | null {
  return hasWrittenId(config) ? config.id : config.paths[0] ?? null;
}

function linkMatch(
  config: RouteConfigModel,
  match: LinkMatch['match'],
  path: string,
  parameters: readonly RouteParameterValueModel[],
  preview = false,
): LinkMatch | null {
  const declaration = match === 'id' && (!preview || hasWrittenId(config))
    ? config.idSourceAddressHandle
    : config.pathSourceAddressHandles[0];
  if (declaration == null || config.component?.localName == null
    || parameters.some(parameter => parameter.isResidue || parameter.value == null)) return null;
  return {
    config, match, path, declaration,
    parameters: Object.fromEntries(parameters.map(parameter => [parameter.name, parameter.value!])),
  };
}

/** A single side of a framework comparison. Use the actual planned node of that
 * interpretation, not a cursor proposal or a comparison of diagnostic lists. */
export function activeRootLink(
  app: AureliaAppWorldProjectEmission,
  tree: ViewportInstructionTreeModel,
  text: string,
): { value: string } | string {
  const basis = rootLinkBasis(app, tree, text);
  if (typeof basis === 'string') return basis;
  if (basis.kind === 'missing-id') return { value: 'No matching route id; no generated href. Click not inferred.' };
  if (basis.kind === 'miss') return { value: 'No matching route or fallback (AUR3401); check the active route table.' };
  const { installedConfig: config, options, rules, recognized, suffix } = basis;
  if (config.component?.localName == null || config.childRoutes.length !== 0 || config.openFields.length !== 0
    || config.component.resolvedIdentityHandle == null || config.routeKind === RouteConfigKind.Redirect) {
    return 'Destination needs a resolved leaf component. Check lazy routes, redirects and live placement.';
  }
  if (tree.authoredSlot === 'href' && options.useHref !== true) return 'This href has no proved router interception.';
  if (options.basePath && !/^\/(?:[\w-]+\/)*[\w-]*$/u.test(options.basePath)) return 'Unsupported deployment base.';
  const base = (options.basePath ?? '').replace(/\/$/u, '');
  const hash = options.useUrlFragmentHash === true;
  const prefix = hash ? '/#/' : '/';
  // #2443: hash-mode load joins the base only from RC.2 onward. The
  // separately registered href attribute started doing so in RC.1.
  const includeBase = tree.authoredSlot === 'href' ? rules.managedHrefBase : !hash || rules.hashLoadBase;
  const hrefPath = rules.splitPathAndIdentity && tree.authoredSlot === 'route' ? recognized.path : text;
  const href = tree.authoredSlot === 'href' && !hash && !includeBase
    ? hrefPath : (includeBase ? base : '') + prefix + hrefPath;
  const parameters = recognized.parameters
    .filter(parameter => !parameter.isResidue && parameter.value != null)
    .map(parameter => `${parameter.name}=${parameter.value ?? ''}`);
  const written = base + prefix + recognized.path + (rules.splitPathAndIdentity ? '' : suffix);
  const component = [config.component.localName, ...parameters].join(' ');
  const via = basis.delegated ? 'empty parent and ' : '';
  return { value: `href ${href}; click ${component} via ${via}${recognized.targetKind}; writes ${written} if navigation succeeds.` };
}
