import {
  SemanticAppQueryKind,
  SemanticRuntimeAnswerResult,
  type SemanticAppQuery,
  type SemanticComponentAgentsResult,
  type SemanticRecognizedRoutesResult,
  type SemanticRouterOverviewRequest,
  type SemanticRouterOverviewResult,
  type SemanticRouterIssuesResult,
  type SemanticRouterViewportsResult,
  type SemanticRouteConfigsResult,
  type SemanticRouteContextsResult,
  type SemanticRouteContextParameterReadsResult,
  type SemanticRouteNodesResult,
  type SemanticRouteTreesResult,
  type SemanticRuntimeAnswer,
  type SemanticTypedNavigationInstructionsResult,
  type SemanticViewportAgentsResult,
  type SemanticViewportInstructionTreesResult,
} from './contracts.js';
import {
  answer,
  COMPLETE_COLLECTION_ANSWER_OPTIONS,
} from './answer-helpers.js';

export function readSemanticRouterOverview(
  ask: (query: SemanticAppQuery) => SemanticRuntimeAnswer<unknown>,
  request: SemanticRouterOverviewRequest = {},
): SemanticRuntimeAnswer<SemanticRouterOverviewResult> {
  const page = { size: normalizeRouterOverviewRowPageSize(request.rowPageSize) };
  const detail = request.detail ?? undefined;
  const routes = ask({ kind: SemanticAppQueryKind.Routes, page, detail }) as SemanticRuntimeAnswer<SemanticRouteConfigsResult>;
  const routeContexts = ask({ kind: SemanticAppQueryKind.RouteContexts, page, detail }) as SemanticRuntimeAnswer<SemanticRouteContextsResult>;
  const routeContextParameterReads = ask({ kind: SemanticAppQueryKind.RouteContextParameterReads, page, detail }) as SemanticRuntimeAnswer<SemanticRouteContextParameterReadsResult>;
  const routerViewports = ask({ kind: SemanticAppQueryKind.RouterViewports, page, detail }) as SemanticRuntimeAnswer<SemanticRouterViewportsResult>;
  const viewportAgents = ask({ kind: SemanticAppQueryKind.ViewportAgents, page, detail }) as SemanticRuntimeAnswer<SemanticViewportAgentsResult>;
  const componentAgents = ask({ kind: SemanticAppQueryKind.ComponentAgents, page, detail }) as SemanticRuntimeAnswer<SemanticComponentAgentsResult>;
  const typedNavigationInstructions = ask({ kind: SemanticAppQueryKind.TypedNavigationInstructions, page, detail }) as SemanticRuntimeAnswer<SemanticTypedNavigationInstructionsResult>;
  const viewportInstructionTrees = ask({ kind: SemanticAppQueryKind.ViewportInstructionTrees, page, detail }) as SemanticRuntimeAnswer<SemanticViewportInstructionTreesResult>;
  const recognizedRoutes = ask({ kind: SemanticAppQueryKind.RecognizedRoutes, page, detail }) as SemanticRuntimeAnswer<SemanticRecognizedRoutesResult>;
  const routeTrees = ask({ kind: SemanticAppQueryKind.RouteTrees, page, detail }) as SemanticRuntimeAnswer<SemanticRouteTreesResult>;
  const routeNodes = ask({ kind: SemanticAppQueryKind.RouteNodes, page, detail }) as SemanticRuntimeAnswer<SemanticRouteNodesResult>;
  const routerIssues = ask({ kind: SemanticAppQueryKind.RouterIssues, page, detail }) as SemanticRuntimeAnswer<SemanticRouterIssuesResult>;
  const counts = {
    routes: totalRows(routes),
    routeContexts: totalRows(routeContexts),
    routeContextParameterReads: totalRows(routeContextParameterReads),
    routerViewports: totalRows(routerViewports),
    viewportAgents: totalRows(viewportAgents),
    componentAgents: totalRows(componentAgents),
    typedNavigationInstructions: totalRows(typedNavigationInstructions),
    viewportInstructionTrees: totalRows(viewportInstructionTrees),
    recognizedRoutes: totalRows(recognizedRoutes),
    routeTrees: totalRows(routeTrees),
    routeNodes: totalRows(routeNodes),
    routerIssues: totalRows(routerIssues),
  };
  const value = {
    displayText: semanticRouterOverviewDisplayText(counts, page.size),
    counts: {
      ...counts,
    },
    routes,
    routeContexts,
    routeContextParameterReads,
    routerViewports,
    viewportAgents,
    componentAgents,
    typedNavigationInstructions,
    viewportInstructionTrees,
    recognizedRoutes,
    routeTrees,
    routeNodes,
    routerIssues,
  } satisfies SemanticRouterOverviewResult;
  return answer(
    SemanticRuntimeAnswerResult.Answered,
    [
      'Read router overview:',
      `${value.counts.routes} grouped route config source row(s),`,
      `${value.counts.routeContextParameterReads} route-context parameter read(s),`,
      `${value.counts.routerViewports} router viewport(s),`,
      `${value.counts.viewportAgents} viewport agent(s),`,
      `${value.counts.componentAgents} component agent(s),`,
      `${value.counts.typedNavigationInstructions} typed navigation instruction(s),`,
      `${value.counts.routeTrees} route tree(s),`,
      `${value.counts.routeNodes} route node(s),`,
      `and ${value.counts.routerIssues} router issue(s).`,
    ].join(' '),
    value,
    COMPLETE_COLLECTION_ANSWER_OPTIONS,
  );
}

function totalRows(answer: SemanticRuntimeAnswer<unknown>): number {
  return answer.page?.totalRows ?? 0;
}

function normalizeRouterOverviewRowPageSize(value: number | null | undefined): number {
  if (value == null) {
    return 0;
  }
  return Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

function semanticRouterOverviewDisplayText(
  counts: SemanticRouterOverviewResult['counts'],
  rowPageSize: number,
): string {
  const lines = [
    `Router: ${counts.routes} grouped route config source row(s), ${counts.routeContexts} route context(s), ${counts.routeContextParameterReads} route-context parameter read(s), ${counts.recognizedRoutes} recognized route row(s), ${counts.typedNavigationInstructions} typed navigation instruction(s).`,
    `Static realization: ${counts.routerViewports} potential viewport(s), ${counts.viewportAgents} viewport-agent candidate(s), ${counts.componentAgents} planned component agent(s), ${counts.routeTrees} potential/planned route tree(s), ${counts.routeNodes} potential/planned route node(s).`,
  ];
  if (counts.routerIssues === 0) {
    lines.push('Issues: no router issue rows.');
  } else {
    lines.push(`Issues: ${counts.routerIssues} router issue row(s); page router-issues before changing route config.`);
  }
  lines.push(rowPageSize === 0
    ? 'Rows: omitted by default; pass rowPageSize when a few route/navigation samples are useful.'
    : `Rows: requested up to ${rowPageSize} sample row(s) per router family.`);
  lines.push('Next: page routes, typed-navigation-instructions, route-trees, or router-issues with aurelia_app_query when one family needs exact source spans.');
  return lines.join('\n');
}
