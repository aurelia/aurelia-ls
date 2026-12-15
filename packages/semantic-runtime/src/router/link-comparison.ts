import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { BuiltInTemplateControllerChildViewCardinality } from '../template/template-controller-semantics.js';
import {
  RouteConfigKind,
  RouterClosureKind,
  RouterIssueKind,
  RouterOptionsFieldStateKind,
  ViewportAgentCandidateResolutionKind,
  ViewportFieldStateKind,
  type RouteConfigModel,
  type ViewportInstructionTreeModel,
} from './model.js';
import { routerInterpretation } from './interpretation.js';
import { closedRouteTable } from './route-recognition-materialization.js';

/** The ordinary framework report must still start at the actual planned
 * controller and recognizer, independently of any hypothetical selection. */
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
    kind: 'planned' as const, rules, options, installedConfig, recognized, suffix, delegated,
  };
}

/** Compatibility floor for the original cursor DTO. It requires a direct
 * active root plan, a supported deployment base and exact declarations.
 * The proposal and all address lookups are assessed by migration.ts. */
export function historicalRootTarget(
  app: AureliaAppWorldProjectEmission, tree: ViewportInstructionTreeModel, text: string,
): RouteConfigModel | string {
  const basis = rootLinkBasis(app, tree, text);
  if (typeof basis === 'string') return basis;
  if (basis.rules.splitPathAndIdentity) {
    return 'The router redesign is already active. Compare back to installed rules in the framework report.';
  }
  if (basis.kind !== 'planned' || basis.delegated) return 'This site comparison requires a single direct root destination.';
  const { options } = basis;
  if (options.basePath || options.fieldStates.some(field =>
    field.field === 'basePath' && field.stateKind !== RouterOptionsFieldStateKind.Defaulted)) {
    return 'This site comparison assumes a root base. Check the configured base in the framework report.';
  }
  return basis.installedConfig;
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
