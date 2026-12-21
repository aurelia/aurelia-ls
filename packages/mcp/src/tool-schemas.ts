import { z } from 'zod/v4';
import {
  SEMANTIC_APP_RETENTION_POLICIES,
  SEMANTIC_APP_ANALYSIS_DEPTHS,
  SEMANTIC_TEMPLATE_ANALYSIS_BREADTHS,
  SEMANTIC_APPLICATION_ENTRYPOINT_POLICIES,
  SEMANTIC_DIAGNOSTIC_PROJECTION_POLICIES,
  SEMANTIC_FRAMEWORK_TARGETS,
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  INQUIRY_CONTINUATION_INTENTS,
  SEMANTIC_RUNTIME_DETAIL_VALUES,
  SEMANTIC_TYPE_SYSTEM_DEPENDENCY_CACHE_CLEAR_POLICIES,
  SemanticObservedDependencyLocusKind,
  isFrameworkRegistrationCapability,
} from '@aurelia-ls/semantic-runtime';

const appQueryKindSchema = z.string()
  .describe('App query kind; discover values with aurelia_app_query_catalog.');

const pageSchema = z.object({
  size: z.number().int().nonnegative().optional()
    .describe('Rows per page; 0 for summary. Large values clamp.'),
  cursor: z.string().nullable().optional()
    .describe('Omit first, then reuse nextCursor unchanged.'),
}).strict().describe('Row or summary page.');

const workspaceRootSchema = z.string()
  .describe('Absolute workspace root.');

const projectRootHintsSchema = z.array(z.string()).nullable().optional()
  .describe('Known roots to add to project discovery.');

const excludedWorkspaceRootsSchema = z.array(z.string()).nullable().optional()
  .describe('Subtrees excluded from project and source ownership.');

const projectKeySchema = z.string().nullable().optional()
  .describe('Key from aurelia_workspace_overview; omit for default app.');

const sourceFilePathSchema = z.string().nullable().optional()
  .describe('File selector; queries that cannot scope by file return result=unsupported.');

const analysisDepthSchema = z.enum(SEMANTIC_APP_ANALYSIS_DEPTHS).nullable().optional()
  .describe('Omit for automatic depth.');

const applicationEntrypointPolicySchema = z.enum(SEMANTIC_APPLICATION_ENTRYPOINT_POLICIES).nullable().optional()
  .describe('Aggregate only to analyze independent entrypoints together.');

const includeAuthoringTemplatesSchema = z.boolean().nullable().optional()
  .describe('Include standalone resource-library templates; omit normally.');

const authoringTemplateSourceFilesSchema = z.array(z.string()).nullable().optional()
  .describe('Files for standalone template compilation.');

const authoringTemplateLimitSchema = z.number().int().nonnegative().nullable().optional()
  .describe('Cap for standalone template compilation.');

const appRetentionSchema = z.enum(SEMANTIC_APP_RETENTION_POLICIES).nullable().optional()
  .describe('Explicit pages retain the app by default.');

const continuationIntentSchema = z.array(z.enum(INQUIRY_CONTINUATION_INTENTS)).nullable().optional()
  .describe('Filter follow-up intents; omit for all.');

const detailSchema = z.enum(SEMANTIC_RUNTIME_DETAIL_VALUES).nullable().optional()
  .describe('Compact by default; use handles for kernel handles.');

const diagnosticProjectionSchema = z.enum(SEMANTIC_DIAGNOSTIC_PROJECTION_POLICIES).nullable().optional()
  .describe('Diagnostic projection; use type-projection when TypeChecker cost is wanted.');

const frameworkCapabilitySchema = z.string()
  .refine(isFrameworkRegistrationCapability, 'Unknown Aurelia framework capability.')
  .nullable().optional()
  .describe('Exact closed framework capability selector returned by capability-demand rows and diagnostic continuations for framework-capability-explanation.');

const sourceFileSchema = z.object({
  filePath: z.string()
    .describe('Query file. Check supportsSourceFile in aurelia_app_query_catalog.'),
}).strict().describe('File selector for queries with supportsSourceFile=true.');

const cursorSchema = sourceFileSchema.extend({
  line: z.number().int().nonnegative()
    .describe('Zero-based source line at the selected token.'),
  character: z.number().int().nonnegative()
    .describe('Zero-based character; use member token for member-owner type answers.'),
  offset: z.number().int().nonnegative().nullable().optional()
    .describe('Zero-based offset, if known.'),
}).strict().describe('Source cursor for navigation-context, template cursor or completion queries.');

const observedDependencyLocusSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal(SemanticObservedDependencyLocusKind.Project)
      .describe('Select every dependency occurrence in the project.'),
  }).strict().describe('Project-wide observed-dependency locus.'),
  z.object({
    kind: z.literal(SemanticObservedDependencyLocusKind.SourceFile)
      .describe('Select dependency occurrences anchored to one source file.'),
    sourceFile: sourceFileSchema,
  }).strict().describe('Source-file observed-dependency locus.'),
  z.object({
    kind: z.literal(SemanticObservedDependencyLocusKind.Owner)
      .describe('Select dependency occurrences for one returned owner key.'),
    ownerKey: z.string()
      .describe('Opaque owner key returned by an observed-dependency row.'),
  }).strict().describe('Owner-scoped observed-dependency locus.'),
  z.object({
    kind: z.literal(SemanticObservedDependencyLocusKind.Row)
      .describe('Select one returned dependency row.'),
    rowKey: z.string()
      .describe('Answer-local row key returned by an observed-dependency row.'),
  }).strict().describe('Single-row observed-dependency locus.'),
  z.object({
    kind: z.literal(SemanticObservedDependencyLocusKind.Cluster)
      .describe('Select dependency occurrences for one returned summary cluster.'),
    clusterKey: z.string()
      .describe('Answer-local cluster key returned by a dependency summary row.'),
  }).strict().describe('Summary-cluster observed-dependency locus.'),
]).describe('Family-owned observed-dependency locus returned by dependency row and summary queries.');

const workspaceShape = {
  workspaceRoot: workspaceRootSchema,
  projectRootHints: projectRootHintsSchema,
  excludedWorkspaceRoots: excludedWorkspaceRootsSchema,
} as const;

const cacheWorkspaceSelectorSchema = z.object(workspaceShape).strict()
  .describe('Exact shared semantic workspace descriptor selector; omit the whole object to address every cached session.');

const appRetentionShape = {
  appRetention: appRetentionSchema,
} as const;

const continuationIntentShape = {
  continuationIntents: continuationIntentSchema,
} as const;

const openAppShape = {
  ...workspaceShape,
  projectKey: projectKeySchema,
  sourceFilePath: sourceFilePathSchema,
  analysisDepth: analysisDepthSchema,
  applicationEntrypointPolicy: applicationEntrypointPolicySchema,
  includeAuthoringTemplates: includeAuthoringTemplatesSchema,
  authoringTemplateSourceFiles: authoringTemplateSourceFilesSchema,
  authoringTemplateLimit: authoringTemplateLimitSchema,
  ...appRetentionShape,
  ...continuationIntentShape,
} as const;

const pageShape = {
  page: pageSchema.nullable().optional()
    .describe('Page request; use size=0 for summary only.'),
} as const;

const detailShape = {
  detail: detailSchema,
} as const;

const diagnosticProjectionShape = {
  diagnosticProjection: diagnosticProjectionSchema,
} as const;

const routedSelectorShape = {
  includeIncoming: z.boolean().optional()
    .describe('Only for navigation-context at a helper, hook or template parameter read: inspect saved examples, not current values.'),
  templateAnalysisBreadth: z.enum(SEMANTIC_TEMPLATE_ANALYSIS_BREADTHS).optional()
    .describe('Omit unless replaying the supplied page scope.'),
};

const routerComparisonShape = {
  routerComparison: z.enum(SEMANTIC_ROUTER_MIGRATION_TARGETS).optional()
    .describe('Template cursor only: compare link, click and saved address with an exact target. The two #2595 snapshots predate the 2.0 preview.'),
} as const;

const semanticAppQuerySchema = z.object({
  kind: appQueryKindSchema,
  ...routedSelectorShape,
  ...routerComparisonShape,
  ...pageShape,
  ...detailShape,
  ...diagnosticProjectionShape,
  ...continuationIntentShape,
  includeTypeSurfaces: z.boolean().nullable().optional()
    .describe('Include query-local TypeChecker type surfaces; omit for compact calls.'),
  diagnosticPageSize: z.number().int().positive().nullable().optional()
    .describe('App-overview diagnostic sample size.'),
  analysisLimitationPageSize: z.number().int().nonnegative().nullable().optional()
    .describe('App-overview configured analysis-limitation sample size; use zero for counts and policy trace only.'),
  openSeamPageSize: z.number().int().positive().nullable().optional()
    .describe('App-overview raw open-seam audit sample size; omit for normal product orientation.'),
  openSeamKindKey: z.string().nullable().optional()
    .describe('Open-seam kind filter; use with open-seam query families.'),
  openSeamReasonKind: z.string().nullable().optional()
    .describe('Open-seam reason-kind filter.'),
  sourceRole: z.string().nullable().optional()
    .describe('Open-seam source-role filter.'),
  openSeamClusterKey: z.string().nullable().optional()
    .describe('Answer-local open-seam cluster key returned by open-seam-summary.'),
  openSeamSiteKey: z.string().nullable().optional()
    .describe('Answer-local authored-site key returned by open-seam-sites or open-seams.'),
  rowPageSize: z.number().int().nonnegative().nullable().optional()
    .describe('Router overview row-sample size.'),
  cursor: cursorSchema.nullable().optional()
    .describe('Cursor locus for cursor query kinds.'),
  resourceIdentityKey: z.string().nullable().optional()
    .describe('Exact resource-inventory identity; required by resource-availability-explanation.'),
  templateResourceScopeIdentityKey: z.string().nullable().optional()
    .describe('Exact compiler-scope identity returned by a resource availability query.'),
  frameworkCapability: frameworkCapabilitySchema,
  sourceFile: sourceFileSchema.nullable().optional()
    .describe('Per-query file locus. Check supportsSourceFile in aurelia_app_query_catalog.'),
  observedDependencyLocus: observedDependencyLocusSchema.nullable().optional()
    .describe('Optional project, file, owner, row, or summary-cluster locus for observed-dependency query families.'),
  includeDeclaration: z.boolean().nullable().optional()
    .describe('Include the declaration in template-reference results when the catalog admits it.'),
  newName: z.string().nullable().optional()
    .describe('Replacement name for template rename planning; omit for prepare-only queries.'),
}).strict().describe('Child app query for aurelia_app_query_batch.');

export const workspaceOverviewInputSchema = {
  ...workspaceShape,
  projectPage: pageSchema.nullable().optional()
    .describe('Optional project-row page; omit for counts/app candidates only.'),
} as const;

export const packageNameSchema = z.string().trim().min(1).optional()
  .describe('Only with view=packages. Match an exact package name or import specifier, across all importers in this project.');

export const projectConfigurationsInputSchema = {
  ...workspaceShape,
  view: z.enum(['configurations', 'diagnostics', 'build', 'serve', 'framework', 'packages', 'router-migration']).nullable().optional()
    .describe('Native state (default) or diagnostics; static Vite build/serve (no page); framework, packages or router-migration on saved sources.'),
  packageName: packageNameSchema,
  projectKey: z.string().nullable().optional()
    .describe('From aurelia_workspace_overview projectPage. Required for build/serve, framework, packages and router-migration.'),
  compareTo: z.enum(['installed', ...SEMANTIC_FRAMEWORK_TARGETS]).optional()
    .describe('Hypothetical only. Optional for framework; router-migration requires ' + SEMANTIC_ROUTER_MIGRATION_TARGETS.join(' or ') + '.'),
  kind: z.enum(SEMANTIC_ROUTER_MIGRATION_KINDS).optional()
    .describe('Router migration only: authored site family.'),
  status: z.enum(SEMANTIC_ROUTER_MIGRATION_STATUSES).optional()
    .describe('Router migration only: assessment of each placement.'),
  owner: z.string().min(1).optional()
    .describe('Router migration only: exact returned owner label.'),
  source: z.object({
    filePath: z.string().min(1).describe('Absolute file path from a migration row.'),
    offset: z.number().int().nonnegative().optional().describe('UTF-16 offset in the site. Omit for the whole file.'),
  }).strict().optional().describe('Router migration only: one file or all sites covering an offset.'),
  rowId: z.string().min(1).max(128).optional()
    .describe('Router migration only: copy rows[].id to re-read one placement. Start without other filters or an old cursor.'),
  siteId: z.string().min(1).max(128).optional()
    .describe('Router migration only: keep projectKey, view and compareTo. Replace filters and paging with rows[].siteId for a read-only change review.'),
  sourceFilePaths: z.array(z.string()).nullable().optional()
    .describe('Native views only: exact absolute or workspace-relative aurelia.project.json paths. Omit for all; [] selects none.'),
  ...pageShape,
} as const;

export const analysisCacheOverviewInputSchema = {
  workspace: cacheWorkspaceSelectorSchema.nullable().optional()
    .describe('Exact managed workspace session whose session-local retention rows should be inspected; process-global telemetry is always reported once.'),
  includeKernelBreakdowns: z.boolean().nullable().optional()
    .describe('Include kernel-density breakdowns; omit for low-token checks.'),
  includeDetailDensity: z.boolean().nullable().optional()
    .describe('Include product/hot-detail density; for profiling.'),
  includeQueryClaimRows: z.boolean().nullable().optional()
    .describe('Include retained query-claim rows; omit normally.'),
  rowLimit: z.number().int().nonnegative().nullable().optional()
    .describe('Maximum breakdown rows.'),
} as const;

export const clearAnalysisCacheInputSchema = {
  workspace: cacheWorkspaceSelectorSchema.nullable().optional()
    .describe('Exact managed workspace session whose session-local retained analysis should be reclaimed; omit for every retained session. This selector does not scope the process cache policy.'),
  typeSystemDependencyCacheClearPolicy: z.enum(SEMANTIC_TYPE_SYSTEM_DEPENDENCY_CACHE_CLEAR_POLICIES).nullable().optional()
    .describe('Process-global dependency SourceFile cache policy; omit to preserve warm libs. A non-preserve policy can affect every workspace descriptor in the process.'),
} as const;

export const appQueryCatalogInputSchema = {
  group: z.string().nullable().optional()
    .describe('Optional catalog group filter; omit for all groups.'),
  queryKind: appQueryKindSchema.nullable().optional()
    .describe('Optional exact query kind; omit for the menu.'),
} as const;

export const patternMenuInputSchema = {
  query: z.string().nullable().optional()
    .describe('Optional case-insensitive search over pattern id, title, and summary.'),
} as const;

export const patternExampleInputSchema = {
  patternId: z.string()
    .describe('Stable pattern id returned by aurelia_pattern_menu.'),
} as const;

export const docsSearchInputSchema = {
  query: z.string().min(1)
    .describe('Non-empty search text for the bundled Aurelia docs corpus.'),
  documentPathPrefix: z.string().nullable().optional()
    .describe('Optional docs path prefix such as router/ or templates/. Omit for all current docs except permanently excluded search surfaces.'),
  page: pageSchema.nullable().optional()
    .describe('Optional page request; large sizes clamp. Use nextCursor from the prior docs search response.'),
} as const;

export const docsFetchInputSchema = {
  documentPath: z.string()
    .describe('Docs path returned by aurelia_docs_search, such as router/route-parameters.md.'),
  sectionAnchor: z.string().nullable().optional()
    .describe('Optional section anchor returned by aurelia_docs_search; omit for a compact page fetch.'),
  maxChars: z.number().int().positive().nullable().optional()
    .describe('Optional content character budget; omitted uses a compact default and large values clamp.'),
} as const;

export const appQueryInputSchema = {
  ...openAppShape,
  ...routedSelectorShape,
  ...routerComparisonShape,
  ...pageShape,
  ...detailShape,
  ...diagnosticProjectionShape,
  ...continuationIntentShape,
  queryKind: appQueryKindSchema,
  cursor: cursorSchema.nullable().optional()
    .describe('Cursor locus. Use member token for member-owner type answers.'),
  resourceIdentityKey: z.string().nullable().optional()
    .describe('Exact resource-inventory identity; required by resource-availability-explanation.'),
  templateResourceScopeIdentityKey: z.string().nullable().optional()
    .describe('Exact compiler-scope identity returned by a resource availability query.'),
  frameworkCapability: frameworkCapabilitySchema,
  sourceFile: sourceFileSchema.nullable().optional()
    .describe('Per-query file scope. Check supportsSourceFile; unsupported returns result=unsupported.'),
  includeTypeSurfaces: z.boolean().nullable().optional()
    .describe('Include query-local TypeChecker type surfaces when the selected query admits them.'),
  diagnosticPageSize: z.number().int().positive().nullable().optional()
    .describe('App-overview diagnostic sample size.'),
  analysisLimitationPageSize: z.number().int().nonnegative().nullable().optional()
    .describe('App-overview configured analysis-limitation sample size; use zero for counts and policy trace only.'),
  openSeamPageSize: z.number().int().positive().nullable().optional()
    .describe('App-overview raw open-seam audit sample size; omit for normal product orientation.'),
  openSeamKindKey: z.string().nullable().optional()
    .describe('Open-seam kind filter.'),
  openSeamReasonKind: z.string().nullable().optional()
    .describe('Open-seam reason-kind filter.'),
  sourceRole: z.string().nullable().optional()
    .describe('Open-seam source-role filter.'),
  openSeamClusterKey: z.string().nullable().optional()
    .describe('Answer-local open-seam cluster key returned by open-seam-summary.'),
  openSeamSiteKey: z.string().nullable().optional()
    .describe('Answer-local authored-site key returned by open-seam-sites or open-seams.'),
  observedDependencyLocus: observedDependencyLocusSchema.nullable().optional()
    .describe('Optional project, file, owner, row, or summary-cluster locus for observed-dependency query families.'),
  rowPageSize: z.number().int().nonnegative().nullable().optional()
    .describe('Router overview row-sample size.'),
  includeDeclaration: z.boolean().nullable().optional()
    .describe('Include the declaration in template-reference results when the catalog admits it.'),
  newName: z.string().nullable().optional()
    .describe('Replacement name for template rename planning; omit for prepare-only queries.'),
} as const;

export const appQueryBatchInputSchema = {
  ...openAppShape,
  ...continuationIntentShape,
  queries: z.array(semanticAppQuerySchema).min(1)
    .describe('Child app queries through one opened app/query-claim boundary.'),
  includeAppProfile: z.boolean().nullable().optional()
    .describe('Include app construction profile; omit normally.'),
  includeAppQueryClaimProfiles: z.boolean().nullable().optional()
    .describe('Include query-claim profiles; omit unless profiling.'),
} as const;

export const appOverviewInputSchema = {
  ...openAppShape,
  diagnosticPageSize: z.number().int().positive().nullable().optional()
    .describe('Diagnostic sample size inside app overview.'),
  analysisLimitationPageSize: z.number().int().nonnegative().nullable().optional()
    .describe('Configured analysis-limitation sample size inside app overview; use zero for counts and policy trace only.'),
  openSeamPageSize: z.number().int().positive().nullable().optional()
    .describe('Raw open-seam audit sample size inside app overview; omit for normal product orientation.'),
} as const;

export const routerOverviewInputSchema = {
  ...openAppShape,
  rowPageSize: z.number().int().nonnegative().nullable().optional()
    .describe('Sample rows per router-owned collection.'),
  detail: detailSchema,
} as const;

export const openSeamOverviewInputSchema = {
  ...openAppShape,
  ...pageShape,
  sourceFile: sourceFileSchema.nullable().optional()
    .describe('Per-query open-seam file scope.'),
  openSeamKindKey: z.string().nullable().optional()
    .describe('Open-seam kind filter.'),
  openSeamReasonKind: z.string().nullable().optional()
    .describe('Open-seam reason-kind filter.'),
  sourceRole: z.string().nullable().optional()
    .describe('Open-seam source-role filter.'),
  openSeamClusterKey: z.string().nullable().optional()
    .describe('Answer-local open-seam cluster key returned by open-seam-summary.'),
  openSeamSiteKey: z.string().nullable().optional()
    .describe('Answer-local authored-site key returned by open-seam-sites or open-seams.'),
} as const;

export const appDiagnosticsInputSchema = {
  ...openAppShape,
  ...pageShape,
  ...detailShape,
  ...diagnosticProjectionShape,
  ...continuationIntentShape,
  sourceFile: sourceFileSchema.nullable().optional()
    .describe('Per-query diagnostics file scope.'),
} as const;

export const diagnosticOverviewInputSchema = appDiagnosticsInputSchema;

const templateCursorShape = {
  ...workspaceShape,
  ...detailShape,
  ...continuationIntentShape,
  ...appRetentionShape,
  cursor: cursorSchema,
  projectKey: projectKeySchema,
  analysisDepth: analysisDepthSchema,
  applicationEntrypointPolicy: applicationEntrypointPolicySchema,
  includeAuthoringTemplates: includeAuthoringTemplatesSchema,
  authoringTemplateSourceFiles: authoringTemplateSourceFilesSchema,
  authoringTemplateLimit: authoringTemplateLimitSchema,
} as const;

export const templateCursorInfoInputSchema = { ...templateCursorShape, ...routerComparisonShape } as const;

export const templateCompletionsInputSchema = {
  ...templateCursorShape,
  ...pageShape,
} as const;

export const templateDiagnosticsInputSchema = {
  ...workspaceShape,
  ...pageShape,
  ...detailShape,
  ...diagnosticProjectionShape,
  ...continuationIntentShape,
  ...appRetentionShape,
  sourceFile: sourceFileSchema.nullable().optional()
    .describe('Optional template diagnostics file scope.'),
  projectKey: projectKeySchema,
  analysisDepth: analysisDepthSchema,
  applicationEntrypointPolicy: applicationEntrypointPolicySchema,
  includeAuthoringTemplates: includeAuthoringTemplatesSchema,
  authoringTemplateSourceFiles: authoringTemplateSourceFilesSchema,
  authoringTemplateLimit: authoringTemplateLimitSchema,
} as const;

export const aureliaMcpResponseOutputSchema = {
  tool: z.string(),
  generatedAt: z.string(),
  workspaceRoot: z.string().nullable(),
  workspaceDescriptor: z.unknown().nullable()
    .describe('Shared workspace descriptor; null when not workspace-scoped.'),
  value: z.unknown(),
} as const;
