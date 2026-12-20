import process from 'node:process';
import {
  FREEZE_PROFILE,
  semanticAppQueryCatalogRow,
  SemanticAppQueryKind,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticAppQuery,
  type SemanticBuildProfile,
  type SemanticRuntimeAppQueryRequest,
  type SemanticRuntimeAnalysisCacheClearRequest,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeContinuationRow,
  type SemanticNativeProjectConfigurationsResult,
  type SemanticProjectConfigurationDiagnosticsResult,
  type SemanticRuntimePagePolicy,
  type SemanticRuntimeSessionAnalysisCacheOverviewRequest,
  type SemanticWorkspaceDescriptor,
} from '@aurelia-ls/semantic-runtime';
import {
  SemanticRuntimeSessionRegistry,
  type SemanticRuntimeSessionRegistryOptions,
  type SemanticRuntimeSessionRegistryClearResult,
  type SemanticRuntimeSessionRegistryOverview,
} from './session-registry.js';
import { isFrameworkReviewPage, pageFrameworkReport, type AureliaMcpFrameworkReview } from './framework-review.js';
import { expertBatch, expertCatalog, expertQuery, expertWorkspace } from './query-guidance.js';
import {
  projectRouterMigration,
  routerMigrationRequest,
  type AureliaMcpRouterMigration,
} from './router-migration.js';
import {
  aureliaMcpToolNames,
  type AureliaMcpAnalysisCacheOverviewInput,
  type AureliaMcpAppDiagnosticsInput,
  type AureliaMcpAppOverviewInput,
  type AureliaMcpAppQueryBatchInput,
  type AureliaMcpAppQueryInput,
  type AureliaMcpAppQueryCatalogInput,
  type AureliaMcpClearAnalysisCacheInput,
  type AureliaMcpDiagnosticOverviewInput,
  type AureliaMcpOpenAppInput,
  type AureliaMcpOpenSeamOverviewInput,
  type AureliaMcpProjectConfigurationsInput,
  type AureliaMcpResponse,
  type AureliaMcpRouterOverviewInput,
  type AureliaMcpTemplateCompletionsInput,
  type AureliaMcpTemplateCursorInput,
  type AureliaMcpTemplateDiagnosticsInput,
  type AureliaMcpWorkspaceOverviewInput,
} from './tool-contracts.js';

const MCP_PAGE_POLICY: SemanticRuntimePagePolicy = {
  maxSize: 200,
  maxRowsJsonBytes: 64 * 1024,
};

export type AureliaMcpResponseProjector<TValue, TResult> = (
  response: AureliaMcpResponse<TValue>,
) => TResult | PromiseLike<TResult>;

/** Default direct-adapter projection: portable JSON only, with process-private answer capabilities removed. */
export function projectDetachedAureliaMcpResponse<TValue>(
  response: AureliaMcpResponse<TValue>,
): AureliaMcpResponse<TValue> {
  const serialized = JSON.stringify(response, publicContinuationFields);
  if (serialized === undefined) {
    throw new TypeError('Aurelia MCP responses must be JSON-serializable values.');
  }
  return JSON.parse(serialized) as AureliaMcpResponse<TValue>;
}

// Project every answer envelope at detachment, including overview children
// and batch rows. Keep query selectors and evidence; never loosen the strict
// public single/batch input schemas to accept runtime-only policy.
function publicContinuationFields(key: string, value: unknown): unknown {
  if (key !== 'continuations' || !Array.isArray(value)) return value;
  return value
    .filter((row: SemanticRuntimeContinuationRow) => row.targetAppBuilderQuery == null)
    .map((row: SemanticRuntimeContinuationRow) => {
      if (row.targetQuery == null) return row;
      const { inquiryProfile: _profile, ...targetQuery } = row.targetQuery;
      return { ...row, targetQuery };
    });
}

export class AureliaMcpSemanticRuntimeAdapter {
  constructor(
    private readonly sessions = new SemanticRuntimeSessionRegistry(),
  ) {}

  async workspaceOverview<TResult>(
    input: AureliaMcpWorkspaceOverviewInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    const projectPage = input.projectPage == null ? undefined : { ...input.projectPage };
    return this.answerWorkspace(aureliaMcpToolNames.workspaceOverview, input, context => expertWorkspace(context.runtime.summary({
      projectPage,
      pagePolicy: MCP_PAGE_POLICY,
    })), project);
  }

  async projectConfigurations<TResult>(
    submitted: AureliaMcpProjectConfigurationsInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<
      SemanticNativeProjectConfigurationsResult | SemanticProjectConfigurationDiagnosticsResult
      | SemanticBuildProfile | AureliaMcpFrameworkReview | AureliaMcpRouterMigration
    >, TResult>,
  ): Promise<TResult> {
    // This operation can queue behind a refresh. Bind the read and its
    // advertised next call to the same selectors, including nested source
    // and workspace fields, even if a direct caller reuses the input object.
    const input = structuredClone(submitted);
    const { view, projectKey, compareTo, packageName } = input;
    if (packageName != null && view !== 'packages') throw new TypeError('Use packageName with view=packages.');
    const migration = routerMigrationRequest(input);
    if (migration != null) {
      return this.answerWorkspace(
        aureliaMcpToolNames.projectConfigurations,
        input,
        context => projectRouterMigration(context, input, migration, MCP_PAGE_POLICY),
        project,
      );
    }
    if (compareTo != null && view !== 'framework') {
      throw new TypeError('compareTo is only valid for view=framework or view=router-migration.');
    }
    if (view === 'build' || view === 'serve' || view === 'framework' || view === 'packages') {
      if (projectKey == null || projectKey.trim() === '') {
        throw new TypeError(`view=${view} requires a projectKey from aurelia_workspace_overview.`);
      }
      if (view === 'framework' || view === 'packages') {
        if (input.sourceFilePaths != null) {
          throw new TypeError(`view=${view} reviews one project. Omit sourceFilePaths.`);
        }
        return this.answerWorkspace(
          aureliaMcpToolNames.projectConfigurations,
          input,
          context => {
            const result = pageFrameworkReport(context.runtime.frameworkReport({
              projectKey, compareTo, inquiryProfile: 'mcp-orientation',
            }), input.page, MCP_PAGE_POLICY, view === 'packages' ? { view, packageName } : 'review');
            const page = result.page;
            if (!page || !isFrameworkReviewPage(result.value)) return result;
            const navigationCall = compareTo === FREEZE_PROFILE && !page.cursor ? {
              name: aureliaMcpToolNames.projectConfigurations,
              arguments: { ...input, view: 'router-migration' as const, page: { size: 0 } },
            } : null;
            const nextCall = page.nextCursor ? {
              name: aureliaMcpToolNames.projectConfigurations,
              arguments: { ...input, page: { size: page.size || 10, cursor: page.nextCursor } },
            } : null;
            if (!nextCall && !navigationCall) return result;
            return { ...result, value: { ...result.value, ...(nextCall ? { nextCall } : {}),
              ...(navigationCall ? { navigationCall } : {}) } };
          },
          project,
        );
      }
      if (input.sourceFilePaths != null || input.page != null) {
        throw new TypeError(`view=${view} reads one project. Omit sourceFilePaths and page.`);
      }
      return this.answerWorkspace(
        aureliaMcpToolNames.projectConfigurations,
        input,
        context => context.runtime.buildProfile({ projectKey, command: view, inquiryProfile: 'mcp-orientation' }),
        project,
      );
    }
    const request = {
      projectKey: input.projectKey ?? undefined,
      sourceFilePaths: input.sourceFilePaths ?? undefined,
      page: input.page ?? undefined,
      pagePolicy: MCP_PAGE_POLICY,
      inquiryProfile: 'mcp-orientation' as const,
    };
    return this.answerWorkspace(
      aureliaMcpToolNames.projectConfigurations,
      input,
      (context) => input.view === 'diagnostics'
        ? context.runtime.projectConfigurationDiagnostics(request)
        : context.runtime.nativeProjectConfigurations(request),
      project,
    );
  }

  async analysisCacheOverview<TResult>(
    input: AureliaMcpAnalysisCacheOverviewInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeSessionRegistryOverview, TResult>,
  ): Promise<TResult> {
    return this.sessions.overview(
      input.workspace == null ? undefined : runtimeOptions(input.workspace),
      cacheOverviewRequest(input),
      (overview, descriptor) => project(projectDetachedAureliaMcpResponse(
        toolResponse(aureliaMcpToolNames.analysisCacheOverview, descriptor, overview),
      )),
    );
  }

  async clearAnalysisCache<TResult>(
    input: AureliaMcpClearAnalysisCacheInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeSessionRegistryClearResult, TResult>,
  ): Promise<TResult> {
    return this.sessions.clearAnalysisCache(
      input.workspace == null ? undefined : runtimeOptions(input.workspace),
      cacheClearRequest(input),
      (cleared, descriptor) => project(projectDetachedAureliaMcpResponse(
        toolResponse(aureliaMcpToolNames.clearAnalysisCache, descriptor, cleared),
      )),
    );
  }

  appQueryCatalog(input: AureliaMcpAppQueryCatalogInput): Promise<AureliaMcpResponse<SemanticRuntimeAnswer<unknown>>> {
    return Promise.resolve(projectDetachedAureliaMcpResponse(
      toolResponse(
        aureliaMcpToolNames.appQueryCatalog,
        null,
        expertCatalog({
          group: input.group,
          queryKind: input.queryKind,
        }),
      ),
    ));
  }

  async appQuery<TResult>(
    input: AureliaMcpAppQueryInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.appQuery, input, {
      kind: input.queryKind,
      templateAnalysisBreadth: input.templateAnalysisBreadth,
      routerComparison: input.routerComparison,
      page: input.page ?? undefined,
      detail: input.detail ?? undefined,
      cursor: input.cursor ?? undefined,
      resourceIdentityKey: input.resourceIdentityKey ?? undefined,
      templateResourceScopeIdentityKey: input.templateResourceScopeIdentityKey ?? undefined,
      frameworkCapability: input.frameworkCapability ?? undefined,
      sourceFile: normalizedSourceFileInput(input.sourceFile, 'sourceFile'),
      diagnosticProjection: input.diagnosticProjection ?? undefined,
      includeTypeSurfaces: input.includeTypeSurfaces ?? undefined,
      diagnosticPageSize: input.diagnosticPageSize ?? undefined,
      analysisLimitationPageSize: input.analysisLimitationPageSize ?? undefined,
      openSeamPageSize: input.openSeamPageSize ?? undefined,
      openSeamKindKey: input.openSeamKindKey ?? undefined,
      openSeamReasonKind: input.openSeamReasonKind ?? undefined,
      sourceRole: input.sourceRole ?? undefined,
      openSeamClusterKey: input.openSeamClusterKey ?? undefined,
      openSeamSiteKey: input.openSeamSiteKey ?? undefined,
      observedDependencyLocus: input.observedDependencyLocus ?? undefined,
      rowPageSize: input.rowPageSize ?? undefined,
      includeDeclaration: input.includeDeclaration ?? undefined,
      newName: input.newName ?? undefined,
    }, project);
  }

  async appQueryBatch<TResult>(
    submitted: AureliaMcpAppQueryBatchInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    const input = structuredClone(submitted);
    return this.answerWorkspace(
      aureliaMcpToolNames.appQueryBatch,
      input,
      (context) => context.runtime.answerAppQueries({
        projectKey: input.projectKey ?? undefined,
        sourceFilePath: input.sourceFilePath ?? undefined,
        analysisDepth: input.analysisDepth ?? undefined,
        applicationEntrypointPolicy: input.applicationEntrypointPolicy ?? undefined,
        includeAuthoringTemplates: input.includeAuthoringTemplates ?? undefined,
        authoringTemplateSourceFiles: input.authoringTemplateSourceFiles ?? undefined,
        authoringTemplateLimit: input.authoringTemplateLimit ?? undefined,
        appRetention: input.appRetention ?? pagingRetention(input.queries),
        includeAppProfile: input.includeAppProfile ?? undefined,
        includeAppQueryClaimProfiles: input.includeAppQueryClaimProfiles ?? undefined,
        pagePolicy: MCP_PAGE_POLICY,
        inquiryProfile: 'mcp-orientation',
        queries: queriesWithSourceFilePathSelector(
          continuationFilteredQueries(input.queries, input.continuationIntents),
          input.sourceFilePath,
        ),
      }).then(expertBatch),
      project,
    );
  }

  async appOverview<TResult>(
    input: AureliaMcpAppOverviewInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.appOverview, input, {
      kind: SemanticAppQueryKind.AppOverview,
      diagnosticPageSize: input.diagnosticPageSize,
      analysisLimitationPageSize: input.analysisLimitationPageSize,
      openSeamPageSize: input.openSeamPageSize,
    }, project);
  }

  async routerOverview<TResult>(
    input: AureliaMcpRouterOverviewInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.routerOverview, input, {
      kind: SemanticAppQueryKind.RouterOverview,
      rowPageSize: input.rowPageSize,
      detail: input.detail ?? undefined,
    }, project);
  }

  async appDiagnostics<TResult>(
    input: AureliaMcpAppDiagnosticsInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.appDiagnostics, input, {
      kind: SemanticAppQueryKind.AppDiagnostics,
      page: input.page ?? undefined,
      detail: input.detail ?? undefined,
      sourceFile: normalizedSourceFileInput(input.sourceFile, 'sourceFile'),
      diagnosticProjection: input.diagnosticProjection ?? undefined,
    }, project);
  }

  async diagnosticOverview<TResult>(
    input: AureliaMcpDiagnosticOverviewInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.diagnosticOverview, input, {
      kind: SemanticAppQueryKind.AppDiagnosticSummary,
      page: input.page ?? { size: 20 },
      detail: input.detail ?? undefined,
      sourceFile: input.sourceFile ?? undefined,
      diagnosticProjection: input.diagnosticProjection ?? undefined,
    }, project);
  }

  async openSeamOverview<TResult>(
    input: AureliaMcpOpenSeamOverviewInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.openSeamOverview, input, {
      kind: SemanticAppQueryKind.OpenSeamSites,
      page: input.page ?? { size: 20 },
      sourceFile: normalizedSourceFileInput(input.sourceFile, 'sourceFile')
        ?? normalizedSourceFilePathInput(input.sourceFilePath),
      openSeamKindKey: input.openSeamKindKey ?? undefined,
      openSeamReasonKind: input.openSeamReasonKind ?? undefined,
      sourceRole: input.sourceRole ?? undefined,
      openSeamClusterKey: input.openSeamClusterKey ?? undefined,
      openSeamSiteKey: input.openSeamSiteKey ?? undefined,
    }, project);
  }

  async templateCursorInfo<TResult>(
    input: AureliaMcpTemplateCursorInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.templateCursorInfo, input, {
      kind: SemanticAppQueryKind.TemplateCursorInfo,
      routerComparison: input.routerComparison,
      cursor: input.cursor,
      analysisDepth: input.analysisDepth ?? semanticAppQueryCatalogRow(SemanticAppQueryKind.TemplateCursorInfo).minimumAnalysisDepth,
      detail: input.detail ?? undefined,
    }, project);
  }

  async templateCompletions<TResult>(
    input: AureliaMcpTemplateCompletionsInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.templateCompletions, input, {
      kind: SemanticAppQueryKind.TemplateCompletions,
      cursor: input.cursor,
      analysisDepth: input.analysisDepth ?? semanticAppQueryCatalogRow(SemanticAppQueryKind.TemplateCompletions).minimumAnalysisDepth,
      page: input.page ?? undefined,
      detail: input.detail ?? undefined,
    }, project);
  }

  async templateDiagnostics<TResult>(
    input: AureliaMcpTemplateDiagnosticsInput,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    return this.answerAppQuery(aureliaMcpToolNames.templateDiagnostics, input, {
      kind: SemanticAppQueryKind.TemplateDiagnostics,
      sourceFile: normalizedSourceFileInput(input.sourceFile, 'sourceFile'),
      analysisDepth: input.analysisDepth ?? semanticAppQueryCatalogRow(SemanticAppQueryKind.TemplateDiagnostics).minimumAnalysisDepth,
      page: input.page ?? undefined,
      detail: input.detail ?? undefined,
      diagnosticProjection: input.diagnosticProjection ?? undefined,
    }, project);
  }

  dispose(): Promise<void> {
    return this.sessions.disposeAll();
  }

  private async answerAppQuery<TResult>(
    toolName: string,
    input: AureliaMcpOpenAppInput,
    query: SemanticAppQuery & Pick<SemanticRuntimeAppQueryRequest, 'analysisDepth'>,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<unknown>, TResult>,
  ): Promise<TResult> {
    // Resolve the envelope and nested selectors before queueing. A later
    // request can reuse the same cursor, file list or page object.
    const queryWithSelectors = queryWithSourceFilePathSelector(query, input.sourceFilePath);
    const request = structuredClone({
      ...queryWithSelectors,
      projectKey: input.projectKey ?? undefined,
      sourceFilePath: input.sourceFilePath ?? undefined,
      // The issuing projection can be shallower than the ordinary catalog
      // minimum. Let SR choose the implicit depth, as it does for batches.
      analysisDepth: queryWithSelectors.analysisDepth ?? input.analysisDepth ?? undefined,
      applicationEntrypointPolicy: input.applicationEntrypointPolicy ?? undefined,
      includeAuthoringTemplates: input.includeAuthoringTemplates ?? undefined,
      authoringTemplateSourceFiles: input.authoringTemplateSourceFiles ?? undefined,
      authoringTemplateLimit: input.authoringTemplateLimit ?? undefined,
      continuationIntents: queryWithSelectors.continuationIntents ?? input.continuationIntents ?? undefined,
      inquiryProfile: 'mcp-orientation',
      appRetention: input.appRetention ?? pagingRetention([queryWithSelectors]),
      pagePolicy: MCP_PAGE_POLICY,
    } satisfies SemanticRuntimeAppQueryRequest);
    return this.answerWorkspace(toolName, input,
      context => context.runtime.answerAppQuery(request).then(answer => expertQuery(request.kind, answer)),
      project);
  }

  private answerWorkspace<TValue, TResult>(
    toolName: string,
    input: RuntimeOptionsInput,
    answer: (
      context: ManagedSemanticWorkspaceOperationContext,
    ) => SemanticRuntimeAnswer<TValue> | PromiseLike<SemanticRuntimeAnswer<TValue>>,
    project: AureliaMcpResponseProjector<SemanticRuntimeAnswer<TValue>, TResult>,
  ): Promise<TResult> {
    return this.sessions.run(runtimeOptions(input), async (context, descriptor) => {
      const answered = await answer(context);
      return project(projectDetachedAureliaMcpResponse(toolResponse(toolName, descriptor, answered)));
    });
  }
}

/** An explicit page request needs its generation for the next opaque cursor. */
function pagingRetention(queries: readonly SemanticAppQuery[]): 'retain-app' | undefined {
  return queries.some(query => query.page != null || query.rowPageSize != null
    || query.diagnosticPageSize != null || query.analysisLimitationPageSize != null || query.openSeamPageSize != null)
    ? 'retain-app'
    : undefined;
}

function continuationFilteredQueries(
  queries: readonly SemanticAppQuery[],
  continuationIntents: SemanticRuntimeAppQueryRequest['continuationIntents'],
): readonly SemanticAppQuery[] {
  if (continuationIntents == null || continuationIntents.length === 0) {
    return queries;
  }
  return queries.map((query) => ({
    ...query,
    continuationIntents: query.continuationIntents ?? continuationIntents,
  }));
}

function queriesWithSourceFilePathSelector(
  queries: readonly SemanticAppQuery[],
  sourceFilePath: string | null | undefined,
): readonly SemanticAppQuery[] {
  if (sourceFilePath == null) {
    return queries;
  }
  return queries.map((query) => queryWithSourceFilePathSelector(query, sourceFilePath));
}

function queryWithSourceFilePathSelector<TQuery extends SemanticAppQuery>(
  query: TQuery,
  sourceFilePath: string | null | undefined,
): TQuery {
  if (sourceFilePath == null || query.sourceFile != null) {
    return query;
  }
  return {
    ...query,
    sourceFile: normalizedSourceFilePathInput(sourceFilePath),
  };
}

interface RuntimeOptionsInput {
  readonly workspaceRoot?: string | null;
  readonly projectRootHints?: readonly string[] | null;
  readonly excludedWorkspaceRoots?: readonly string[] | null;
}

function runtimeOptions(input: RuntimeOptionsInput): SemanticRuntimeSessionRegistryOptions {
  return {
    workspaceRoot: input.workspaceRoot ?? process.cwd(),
    projectRootHints: input.projectRootHints ?? undefined,
    excludedWorkspaceRoots: input.excludedWorkspaceRoots ?? undefined,
  };
}

function cacheOverviewRequest(
  input: AureliaMcpAnalysisCacheOverviewInput,
): SemanticRuntimeSessionAnalysisCacheOverviewRequest {
  return {
    includeKernelBreakdowns: input.includeKernelBreakdowns ?? undefined,
    includeDetailDensity: input.includeDetailDensity ?? undefined,
    includeQueryClaimRows: input.includeQueryClaimRows ?? undefined,
    rowLimit: input.rowLimit ?? undefined,
  };
}

function cacheClearRequest(
  input: AureliaMcpClearAnalysisCacheInput,
): SemanticRuntimeAnalysisCacheClearRequest {
  return {
    typeSystemDependencyCacheClearPolicy: input.typeSystemDependencyCacheClearPolicy ?? undefined,
  };
}

function normalizedSourceFileInput(
  value: unknown,
  fieldName: string,
): { readonly filePath: string } | undefined {
  if (value == null) {
    return undefined;
  }
  if (!isPlainRecord(value) || typeof value.filePath !== 'string') {
    throw new Error(
      `${fieldName} must be an object with a string filePath field, for example { "filePath": "src/my-app.html" }.`,
    );
  }
  return {
    filePath: value.filePath,
  };
}

function normalizedSourceFilePathInput(
  value: string | null | undefined,
): { readonly filePath: string } | undefined {
  return value == null ? undefined : { filePath: value };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function toolResponse<TValue>(
  tool: string,
  workspaceDescriptor: SemanticWorkspaceDescriptor | null,
  value: TValue,
): AureliaMcpResponse<TValue> {
  return {
    tool,
    generatedAt: new Date().toISOString(),
    workspaceRoot: workspaceDescriptor?.workspaceRoot ?? null,
    workspaceDescriptor,
    value,
  };
}
