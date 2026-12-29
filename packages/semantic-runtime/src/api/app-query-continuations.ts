import {
  InquiryContinuationCost,
  InquiryContinuationEpochDependency,
  InquiryContinuationIntent,
  InquirySourceFacet,
  InquirySourceRequirement,
  inquiryContinuationIntents,
} from '../inquiry/continuation-intent.js';
import {
  InquiryContinuationKind,
} from '../inquiry/answer.js';
import {
  AppBuilderControlManifestRowId,
} from '../app-builder/ontology/control.js';
import {
  AppBuilderEffectContractId,
} from '../app-builder/ontology/effect.js';
import {
  semanticAppQueryCatalogRow,
  semanticAppQueryCatalogShape,
  semanticAppQuerySourceFileLocus,
} from './app-query-catalog.js';
import { isAppWorldFreeAppQuery, routedAppQueryTemplateAnalysisBreadth, semanticAppQueryMaterializationPolicy } from './app-query-policy.js';
import {
  semanticContinuationSourceFacts,
  semanticExactSourceReference,
  semanticSourceReferencesInAnswerRows,
  semanticSourceFacetsForReference,
  type SemanticSourceReference,
} from './source-reference.js';
import {
  SemanticAppQueryKind,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
  SemanticObservedDependencyLocusKind,
  SemanticRuntimeDetail,
  type SemanticAppQuery,
  type SemanticAppQueryCatalogRow,
  type SemanticAppDiagnosticRow,
  type SemanticAppDiagnosticSummaryRow,
  type SemanticBindingUncertaintyExplanation,
  type SemanticFrameworkCapabilityDemandRow,
  type SemanticFrameworkCapabilityExplanation,
  type SemanticResourceAvailabilityExplanation,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeAppQueryBatchResult,
  type SemanticRuntimeContinuationRow,
  type SemanticRuntimePageInput,
  type SemanticRuntimeSourceFileInput,
  type SemanticTemplateDiagnosticRow,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateReferencesResult,
} from './contracts.js';
import {
  SemanticRuntimeAppBuilderQueryKind,
  type SemanticRuntimeAppBuilderQueryRequest,
} from './app-builder.js';
import {
  mergeSemanticRuntimeContinuationRows,
  semanticRuntimeContinuationMatchesRequestedIntents,
  semanticRuntimeContinuationPageInput,
  semanticRuntimeContinuationWithAppBuilderQueryIntentFilter,
  semanticRuntimeContinuationWithAppQueryIntentFilter,
} from './continuation-helpers.js';
import {
  frameworkRegistrationCapabilityFromString,
} from '../registration/framework-registration-manifest.js';

type ContinuationSeedBase = {
  readonly kind: InquiryContinuationKind;
  readonly rationale: string;
  readonly intents: readonly InquiryContinuationIntent[];
  readonly sourceRequirement?: InquirySourceRequirement;
  readonly sourceReferences?: readonly (SemanticSourceReference | null)[];
  readonly cost?: InquiryContinuationCost;
  readonly blockers?: readonly string[];
};

type AppQueryContinuationSeed = ContinuationSeedBase & {
  readonly targetQuery: SemanticAppQuery;
  readonly targetAppBuilderQuery?: never;
};

type AppBuilderContinuationSeed = ContinuationSeedBase & {
  readonly targetQuery?: never;
  readonly targetAppBuilderQuery: SemanticRuntimeAppBuilderQueryRequest;
};

type ContinuationSeed = AppQueryContinuationSeed | AppBuilderContinuationSeed;

/** Issue query families that should be compared with unified diagnostic clusters. */
const ISSUE_SUMMARY_QUERY_KINDS = new Set<SemanticAppQueryKind | `${SemanticAppQueryKind}`>([
  SemanticAppQueryKind.ConfigurationIssues,
  SemanticAppQueryKind.DiIssues,
  SemanticAppQueryKind.ObservationIssues,
  SemanticAppQueryKind.StateIssues,
  SemanticAppQueryKind.ValidationIssues,
  SemanticAppQueryKind.FetchClientIssues,
  SemanticAppQueryKind.DialogIssues,
  SemanticAppQueryKind.ResourceIssues,
  SemanticAppQueryKind.RouteRecognizerIssues,
  SemanticAppQueryKind.RouterIssues,
]);

type IssueContinuationQueryShape = 'row' | 'diagnostic';

type IssueContinuationSpec = {
  readonly source: SemanticAppQueryKind;
  readonly rationale: string;
  readonly target: SemanticAppQueryKind;
  readonly intent: InquiryContinuationIntent.Inspect | InquiryContinuationIntent.Diagnose;
  readonly queryShape: IssueContinuationQueryShape;
};

/** Product-specific issue family follow-ups that remain below edit/authoring policy. */
const ISSUE_CONTINUATION_SPECS: readonly IssueContinuationSpec[] = [
  {
    source: SemanticAppQueryKind.ConfigurationIssues,
    rationale: 'Inspect DI issues that may share the same configuration world.',
    target: SemanticAppQueryKind.DiIssues,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.ConfigurationIssues,
    rationale: 'Inspect admitted source files that contributed configuration evidence.',
    target: SemanticAppQueryKind.SourceFiles,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.DiIssues,
    rationale: 'Inspect configuration issues around the same DI world.',
    target: SemanticAppQueryKind.ConfigurationIssues,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.StateIssues,
    rationale: 'Inspect state-store rows behind these state issues.',
    target: SemanticAppQueryKind.StateStores,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.StateIssues,
    rationale: 'Inspect binding data-flow summaries near state issue pressure.',
    target: SemanticAppQueryKind.BindingDataFlowSummary,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.ValidationIssues,
    rationale: 'Inspect validation binding behavior applications before planning a repair.',
    target: SemanticAppQueryKind.BindingBehaviorApplications,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.ValidationIssues,
    rationale: 'Inspect template diagnostics around validation issue loci.',
    target: SemanticAppQueryKind.TemplateDiagnostics,
    intent: InquiryContinuationIntent.Diagnose,
    queryShape: 'diagnostic',
  },
  {
    source: SemanticAppQueryKind.FetchClientIssues,
    rationale: 'Inspect configuration issues beside fetch-client setup issues.',
    target: SemanticAppQueryKind.ConfigurationIssues,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.FetchClientIssues,
    rationale: 'Inspect source files that contributed fetch-client setup evidence.',
    target: SemanticAppQueryKind.SourceFiles,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.DialogIssues,
    rationale: 'Inspect DI issues beside dialog service and resolver issues.',
    target: SemanticAppQueryKind.DiIssues,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
  {
    source: SemanticAppQueryKind.DialogIssues,
    rationale: 'Inspect resource definitions around dialog component issues.',
    target: SemanticAppQueryKind.ResourceDefinitions,
    intent: InquiryContinuationIntent.Inspect,
    queryShape: 'row',
  },
];

/** Attach typed next moves to public app-query answers from one catalog-aware policy point. */
export function withSemanticAppQueryContinuations<TValue>(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<TValue>,
  catalogRow: SemanticAppQueryCatalogRow = semanticAppQueryCatalogRow(query.kind),
): SemanticRuntimeAnswer<TValue> {
  const neutralQuery: SemanticAppQuery = {
    ...query,
    // The profile budgets the *caller*, not the next page. Inherited and explicit
    // uses of the same claim must not leave different next targets in the graph.
    inquiryProfile: undefined,
    continuationIntents: undefined,
    // Keep only semantic selectors in a retained follow-up. A structurally
    // compatible caller can also carry private view state on its locator.
    cursor: query.cursor == null ? undefined : {
      filePath: query.cursor.filePath,
      line: query.cursor.line,
      character: query.cursor.character,
      ...(query.cursor.offset === undefined ? {} : { offset: query.cursor.offset }),
    },
    sourceFile: query.sourceFile == null ? undefined : { filePath: query.sourceFile.filePath },
    observedDependencyLocus: continuationLocus(query.observedDependencyLocus),
  };
  const continuations = semanticAppQueryContinuationRows(neutralQuery, result, catalogRow);
  if (continuations.length === 0) {
    return result;
  }
  return {
    ...result,
    continuations: mergeSemanticRuntimeContinuationRows(result.continuations ?? [], continuations),
  };
}

function continuationLocus(locus: SemanticAppQuery['observedDependencyLocus']): SemanticAppQuery['observedDependencyLocus'] {
  if (locus == null) return undefined;
  switch (locus.kind) {
    case SemanticObservedDependencyLocusKind.Project: return { kind: locus.kind };
    case SemanticObservedDependencyLocusKind.SourceFile:
      return { kind: locus.kind, sourceFile: { filePath: locus.sourceFile.filePath } };
    case SemanticObservedDependencyLocusKind.Owner: return { kind: locus.kind, ownerKey: locus.ownerKey };
    case SemanticObservedDependencyLocusKind.Row: return { kind: locus.kind, rowKey: locus.rowKey };
    case SemanticObservedDependencyLocusKind.Cluster: return { kind: locus.kind, clusterKey: locus.clusterKey };
  }
}

/** Apply response-envelope continuation policy after the last reusable claim/cache boundary. */
export function projectSemanticAppQueryContinuations<TValue>(
  query: Pick<SemanticAppQuery, 'continuationIntents' | 'diagnosticProjection'>,
  result: SemanticRuntimeAnswer<TValue>,
  appDisposed = false,
): SemanticRuntimeAnswer<TValue> {
  if (appDisposed) {
    result = withoutDisposedAppPages(result);
  }
  if (result.continuations == null || result.continuations.length === 0) {
    return result;
  }
  const diagnosticProjection = query.diagnosticProjection;
  let rows = diagnosticProjection == null
    ? result.continuations
    : result.continuations.map((row) =>
      continuationWithDiagnosticProjection(row, diagnosticProjection)
    );
  const requestedIntents = inquiryContinuationIntents(query.continuationIntents ?? []);
  if (requestedIntents.length > 0) {
    rows = rows
      .filter((row) => semanticRuntimeContinuationMatchesRequestedIntents(row, requestedIntents))
      .map((row) => semanticRuntimeContinuationWithAppBuilderQueryIntentFilter(
        semanticRuntimeContinuationWithAppQueryIntentFilter(row, requestedIntents),
        requestedIntents,
      ));
  }
  // A mixed batch can require a wider template graph than the child would open alone.
  // Project the exact breadth after selector filtering; the cursor is still checked against
  // its retained generation and cannot be revived by merely asking for the same graph.
  const breadth = result.templateAnalysisBreadth;
  if (breadth != null && result.page?.nextCursor != null) {
    rows = rows.map(row => {
      const target = row.targetQuery;
      if (row.kind !== InquiryContinuationKind.NextPage || target == null) return row;
      const minimum = semanticAppQueryCatalogRow(target.kind).minimumTemplateAnalysisBreadth;
      return routedAppQueryTemplateAnalysisBreadth(target, minimum) === breadth
        ? row
        : { ...row, targetQuery: { ...target, templateAnalysisBreadth: breadth } };
    });
  }
  return {
    ...result,
    continuations: rows,
  };
}

/** Project child response-envelope policy only after a reusable routed batch answer has been read. */
export function projectSemanticAppQueryBatchContinuations(
  queries: readonly SemanticAppQuery[],
  result: SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult>,
  appDisposed = false,
): SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult> {
  return {
    ...result,
    value: {
      ...result.value,
      rows: result.value.rows.map((row) => {
        const query = queries[row.index];
        return query == null
          ? row
          : {
              ...row,
              answer: projectSemanticAppQueryContinuations(query, row.answer, appDisposed && !isAppWorldFreeAppQuery(query)),
            };
      }),
    },
  };
}

// Apply this only to app-world answers, after the last reusable claim. An
// opaque cursor from a retired generation cannot be revived by the next call.
function withoutDisposedAppPages<T>(answer: SemanticRuntimeAnswer<T>): SemanticRuntimeAnswer<T> {
  const restart = 'For more rows, restart paging with appRetention=retain-app.';
  if (answer.page?.nextCursor != null) {
    return {
      ...answer,
      page: { ...answer.page, nextCursor: null },
      summary: `${answer.summary} ${restart}`,
      continuations: answer.continuations?.filter(row => row.kind !== InquiryContinuationKind.NextPage),
    };
  }
  // App and router overviews embed child answers directly in the value.
  if (answer.page != null || answer.value == null || typeof answer.value !== 'object') {
    return answer;
  }
  const updates: Record<string, SemanticRuntimeAnswer<unknown>> = {};
  for (const [key, child] of Object.entries(answer.value)) {
    if (isEmbeddedAnswer(child, answer.schemaVersion) && child.page?.nextCursor != null) {
      updates[key] = withoutDisposedAppPages(child);
    }
  }
  return Object.keys(updates).length === 0
    ? answer
    : { ...answer, value: { ...answer.value, ...updates }, summary: `${answer.summary} ${restart}` };
}

function isEmbeddedAnswer(
  value: unknown,
  schemaVersion: SemanticRuntimeAnswer<unknown>['schemaVersion'],
): value is SemanticRuntimeAnswer<unknown> {
  return value != null && typeof value === 'object' && 'schemaVersion' in value && value.schemaVersion === schemaVersion;
}

function continuationWithDiagnosticProjection(
  row: SemanticRuntimeContinuationRow,
  diagnosticProjection: NonNullable<SemanticAppQuery['diagnosticProjection']>,
): SemanticRuntimeContinuationRow {
  if (row.targetQuery == null) {
    return row;
  }
  const targetRow = semanticAppQueryCatalogRow(row.targetQuery.kind);
  if (!targetRow.supportsDiagnosticProjection) {
    return row;
  }
  const targetQuery = semanticAppQueryCatalogShape({
    ...row.targetQuery,
    diagnosticProjection,
  });
  return {
    ...row,
    targetQuery,
    cost: costForQuery(targetQuery, targetRow),
  };
}

function semanticAppQueryContinuationRows(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  catalogRow: SemanticAppQueryCatalogRow,
): readonly SemanticRuntimeContinuationRow[] {
  if (result.result === SemanticRuntimeAnswerResult.Invalid) return [];
  const seeds: ContinuationSeed[] = [];
  const locusQuery = semanticAppQueryCatalogShape(query);
  const sourceFile = semanticAppQuerySourceFileLocus(locusQuery);
  const page = semanticRuntimeContinuationPageInput(query);

  const nextPage = nextPageContinuation(query, result, catalogRow);
  addOverviewContinuations(query, seeds);
  addSourceContinuations(query, seeds, sourceFile, page);
  addDiagnosticContinuations(query, result, seeds, sourceFile, page);
  addDiagnosticValueContinuations(query, result, seeds, sourceFile, page);
  addBindingDiagnosticExplanationContinuations(query, result, seeds);
  if (query.kind === SemanticAppQueryKind.TemplateCursorInfo && query.cursor != null && query.routerComparison == null) {
    const site = result.value as SemanticTemplateCursorInfoResult | null;
    if (site?.selectedRouteTarget != null) {
      seeds.push(withSourceReferences(inspect(
        'Compare click and copied address with the historical #2595 preview, not the current router.',
        { ...cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query), routerComparison: 'redesign-2595' },
      ), [site.activeSource, site.selectedRouteTarget.targetSource]));
    }
  }
  addTemplateContinuations(query, result, seeds, sourceFile, page);
  addRouterContinuations(query, seeds, page);
  addResourceContinuations(query, result, seeds, page);
  addObservationContinuations(query, seeds, page);
  addBindingContinuations(query, result, seeds, sourceFile, page);
  addRenderingContinuations(query, seeds, page);
  addStateAndI18nContinuations(query, seeds, page);
  addFrameworkContinuations(query, result, seeds, sourceFile, page);
  addIssueContinuations(query, result, seeds, page);

  return mergeSemanticRuntimeContinuationRows(nextPage, seeds.map(seedToRow));
}

function addOverviewContinuations(
  query: SemanticAppQuery,
  seeds: ContinuationSeed[],
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.Summary:
      seeds.push(
        inspect(
          'Open the composed app overview after the compact summary.',
          overviewQuery(SemanticAppQueryKind.AppOverview, query),
        ),
        inspect(
          'Inspect runtime topology counts behind the summary.',
          overviewQuery(SemanticAppQueryKind.AppTopology, query),
        ),
        diagnose(
          'Cluster diagnostics before paging detailed issue rows.',
          diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query),
        ),
        inspect(
          'Inspect configured authored analysis limitations before raw semantic audit.',
          rowQuery(SemanticAppQueryKind.AnalysisLimitations, query),
        ),
        inspect(
          'Explicitly audit open semantic seam clusters when raw evidence is needed.',
          overviewQuery(SemanticAppQueryKind.OpenSeamSummary, query),
        ),
        inspect(
          'Inspect router, viewport, route-tree, and navigation shape.',
          overviewQuery(SemanticAppQueryKind.RouterOverview, query),
        ),
      );
      break;
    case SemanticAppQueryKind.AppOverview:
      seeds.push(
        inspect(
          'Open topology rows behind the composed overview.',
          overviewQuery(SemanticAppQueryKind.AppTopology, query),
        ),
        diagnose(
          'Open the diagnostic clusters summarized by the overview.',
          diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query),
        ),
        inspect(
          'Open configured analysis limitations summarized by the overview.',
          rowQuery(SemanticAppQueryKind.AnalysisLimitations, query),
        ),
        inspect(
          'Explicitly audit raw open seam clusters behind semantic uncertainty.',
          overviewQuery(SemanticAppQueryKind.OpenSeamSummary, query),
        ),
        inspect(
          'Inspect router-family rows from the overview.',
          overviewQuery(SemanticAppQueryKind.RouterOverview, query),
        ),
      );
      break;
    case SemanticAppQueryKind.AppTopology:
      seeds.push(
        orient(
          'Return to the composed overview from topology detail.',
          overviewQuery(SemanticAppQueryKind.AppOverview, query),
        ),
        inspect(
          'Inspect resource definitions represented in the topology.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query),
        ),
        inspect(
          'Inspect binding value-flow summaries from topology context.',
          rowQuery(SemanticAppQueryKind.BindingDataFlowSummary, query),
        ),
      );
      break;
  }
}

function addSourceContinuations(
  query: SemanticAppQuery,
  seeds: ContinuationSeed[],
  sourceFile: SemanticRuntimeSourceFileInput | null,
  page: SemanticRuntimePageInput,
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.SourceFiles:
      seeds.push(
        inspect(
          'Inspect static evaluator issues after seeing admitted source files.',
          pagedQuery(SemanticAppQueryKind.EvaluationIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.UnresolvedModules:
      seeds.push(
        inspect(
          'Inspect admitted source files that fed static module resolution.',
          pagedQuery(SemanticAppQueryKind.SourceFiles, query, page),
        ),
        inspect(
          'Inspect evaluator issues related to unresolved module edges.',
          pagedQuery(SemanticAppQueryKind.EvaluationIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.EvaluationIssues:
      seeds.push(
        inspect(
          'Inspect the source set used by static evaluation.',
          pagedQuery(SemanticAppQueryKind.SourceFiles, query, page),
        ),
        diagnose(
          'Compare evaluator issues with app diagnostic clusters.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query), sourceFile),
        ),
      );
      break;
  }
}

function addDiagnosticContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  sourceFile: SemanticRuntimeSourceFileInput | null,
  page: SemanticRuntimePageInput,
): void {
  const templateSources = query.kind === SemanticAppQueryKind.TemplateDiagnostics
    ? templateDiagnosticSourceReferences(result.value)
    : [];
  switch (query.kind) {
    case SemanticAppQueryKind.AppDiagnosticSummary:
      seeds.push(
        diagnose(
          'Page detailed diagnostics for the selected diagnostic clusters.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnostics, query, page), sourceFile),
        ),
        diagnose(
          'Inspect ordinary TypeScript diagnostics for the same project/source locus.',
          withSourceFile(pagedQuery(SemanticAppQueryKind.TypeScriptDiagnostics, query, page), sourceFile),
        ),
        diagnose(
          'Inspect template diagnostics for the same source locus.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
        ),
      );
      break;
    case SemanticAppQueryKind.AppDiagnostics:
      seeds.push(
        orient(
          'Cluster detailed diagnostics back into a summary view.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query, page), sourceFile),
        ),
        diagnose(
          'Compare unified diagnostics with ordinary TypeScript diagnostics.',
          withSourceFile(pagedQuery(SemanticAppQueryKind.TypeScriptDiagnostics, query, page), sourceFile),
        ),
        diagnose(
          'Compare unified diagnostics with template diagnostics.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
        ),
      );
      break;
    case SemanticAppQueryKind.TypeScriptDiagnosticSummary:
      seeds.push(
        diagnose(
          'Page ordinary TypeScript diagnostics behind the summary.',
          withSourceFile(pagedQuery(SemanticAppQueryKind.TypeScriptDiagnostics, query, page), sourceFile),
        ),
        diagnose(
          'Compare TypeScript diagnostic clusters with unified app diagnostic clusters.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query, page), sourceFile),
        ),
      );
      break;
    case SemanticAppQueryKind.TypeScriptDiagnostics:
      seeds.push(
        orient(
          'Cluster ordinary TypeScript diagnostics.',
          withSourceFile(pagedQuery(SemanticAppQueryKind.TypeScriptDiagnosticSummary, query, page), sourceFile),
        ),
        diagnose(
          'Compare TypeScript diagnostics with unified app diagnostics.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnostics, query, page), sourceFile),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateDiagnostics:
      seeds.push(
        withSourceReferences(
          diagnose(
            'Compare template diagnostics with unified app diagnostics.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnostics, query, page), sourceFile),
          ),
          templateSources,
        ),
        withSourceReferences(
          diagnose(
            'Cluster diagnostics for the same template/source locus.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query, page), sourceFile),
          ),
          templateSources,
        ),
      );
      break;
    case SemanticAppQueryKind.AnalysisLimitations: {
      const sources = semanticSourceReferencesInAnswerRows(result.value);
      seeds.push(
        withSourceReferences(
          diagnose(
            'Inspect configured analysis limitations through the unified diagnostic presentation.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnostics, query, page), sourceFile),
          ),
          sources,
        ),
        withSourceReferences(
          inspect(
            'Explicitly audit the conserved open seam sites behind these limitations.',
            withSourceFile(rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page), sourceFile),
          ),
          sources,
        ),
      );
      break;
    }
  }
}

function addDiagnosticValueContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  sourceFile: SemanticRuntimeSourceFileInput | null,
  page: SemanticRuntimePageInput,
): void {
  if (query.kind !== SemanticAppQueryKind.AppDiagnostics && query.kind !== SemanticAppQueryKind.AppDiagnosticSummary) {
    return;
  }
  const relatedTargets = new Set<SemanticAppQueryKind | `${SemanticAppQueryKind}`>();
  const relatedRows = diagnosticValueRows(result.value);
  for (const relatedQueryKind of relatedDiagnosticQueryKinds(relatedRows)) {
    if (relatedTargets.has(relatedQueryKind) || relatedQueryKind === query.kind) {
      continue;
    }
    relatedTargets.add(relatedQueryKind);
    const sourceReferences = relatedDiagnosticSourceReferences(relatedRows, relatedQueryKind);
    seeds.push(
      {
        ...diagnoseForRepair(
          `Inspect ${relatedQueryKind} rows referenced by returned diagnostics.`,
          withSourceFile(rowQuery(relatedQueryKind, query, page), sourceFile),
        ),
        sourceReferences,
        blockers: relatedDiagnosticRepairBlockers(relatedRows, relatedQueryKind),
      },
    );
  }
  const frameworkRows = frameworkCapabilityDiagnosticRows(relatedRows);
  if (frameworkRows.length > 0) {
    if (query.kind === SemanticAppQueryKind.AppDiagnostics) {
      for (const row of frameworkRows) {
        if (!('source' in row) || !('missingInput' in row)) {
          continue;
        }
        const source = semanticExactSourceReference(row.source);
        const frameworkCapability = row.missingInput == null
          ? null
          : frameworkRegistrationCapabilityFromString(row.missingInput);
        if (
          source?.path == null
          || source.start == null
          || source.end == null
          || source.end < source.start
          || frameworkCapability == null
        ) {
          continue;
        }
        seeds.push(
          withSourceReferences(
            inspect(
              'Explain the exact framework capability demand behind this diagnostic.',
              {
                kind: SemanticAppQueryKind.FrameworkCapabilityExplanation,
                cursor: {
                  filePath: source.path,
                  line: 0,
                  character: 0,
                  offset: source.start + Math.floor((source.end - source.start) / 2),
                },
                frameworkCapability,
              },
            ),
            [source],
          ),
        );
      }
    }
    seeds.push(
      withSourceReferences(
        inspect(
          'Inspect framework capability-demand rows behind returned registration diagnostics.',
          withSourceFile(rowQuery(SemanticAppQueryKind.FrameworkCapabilityDemands, query, page), sourceFile),
        ),
        frameworkCapabilityDiagnosticSourceReferences(frameworkRows),
      ),
    );
  }
}

function addBindingDiagnosticExplanationContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
): void {
  const rows = query.kind === SemanticAppQueryKind.TemplateDiagnostics
    ? templateDiagnosticValueRows(result.value)
    : query.kind === SemanticAppQueryKind.AppDiagnostics
      ? diagnosticValueRows(result.value).filter((row): row is SemanticAppDiagnosticRow => 'source' in row)
      : [];
  for (const row of rows) {
    if (
      row.diagnosticKind !== 'weak-expression-member-owner'
      && row.diagnosticKind !== 'binding-source-runtime-branch-open'
    ) {
      continue;
    }
    const source = semanticExactSourceReference(row.source);
    if (source?.path == null || source.start == null || source.end == null || source.end < source.start) {
      continue;
    }
    seeds.push(withSourceReferences(
      inspect(
        'Explain what Aurelia can prove, and what blocks stronger certainty, for this binding.',
        {
          kind: SemanticAppQueryKind.BindingUncertaintyExplanation,
          cursor: {
            filePath: source.path,
            line: 0,
            character: 0,
            offset: source.start + Math.floor((source.end - source.start) / 2),
          },
        },
      ),
      [source],
    ));
  }
}

function addTemplateContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  sourceFile: SemanticRuntimeSourceFileInput | null,
  page: SemanticRuntimePageInput,
): void {
  if (query.cursor != null) {
    switch (query.kind) {
      case SemanticAppQueryKind.TemplateCursorInfo:
        seeds.push(
          navigate(
            'Ask completion candidates at the same source cursor.',
            cursorQuery(SemanticAppQueryKind.TemplateCompletions, query),
          ),
          navigate(
            'Inspect references for the selected member at the same source cursor.',
            cursorQuery(SemanticAppQueryKind.TemplateReferences, query),
          ),
          diagnoseForRepair(
            'Check whether the selected member has a conservative rename edit plan.',
            cursorQuery(SemanticAppQueryKind.TemplateRename, query),
          ),
          diagnoseForRepair(
            'Check whether cursor diagnostics have conservative code-action edit plans.',
            cursorQuery(SemanticAppQueryKind.TemplateCodeActions, query),
          ),
          diagnose(
            'Inspect diagnostics for the cursor source file.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
          ),
        );
        break;
      case SemanticAppQueryKind.TemplateCompletions:
        seeds.push(
          inspect(
            'Inspect semantic cursor context for these completions.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ),
          diagnose(
            'Inspect diagnostics for the completion source file.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
          ),
          diagnoseForRepair(
            'Check whether cursor diagnostics have conservative code-action edit plans.',
            cursorQuery(SemanticAppQueryKind.TemplateCodeActions, query),
          ),
        );
        break;
      case SemanticAppQueryKind.TemplateReferences: {
        if (result.selection !== SemanticRuntimeAnswerSelection.Exact) break;
        const origin = (result.value as SemanticTemplateReferencesResult).origin;
        if (origin === 'typescript-member' || origin === 'typescript-resource') {
          seeds.push(diagnoseForRepair(
            'Check rename availability at this TypeScript cursor. Supply newName to request an edit plan.',
            cursorQuery(origin === 'typescript-member'
              ? SemanticAppQueryKind.TemplateRenameFromTypeScript
              : SemanticAppQueryKind.TemplateRename, query),
          ));
          break;
        }
        seeds.push(
          inspect(
            'Inspect semantic cursor context for these references.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ),
          diagnose(
            'Inspect diagnostics for the references source file.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
          ),
          diagnoseForRepair(
            'Check whether these references can become a conservative rename edit plan.',
            cursorQuery(SemanticAppQueryKind.TemplateRename, query),
          ),
        );
        break;
      }
      case SemanticAppQueryKind.TemplateRenameFromTypeScript:
        // References accepts the declaration cursor. Template cursor context and
        // diagnostics need an authored template locus, which the field does not select.
        seeds.push(navigate(
          'Inspect template references for the selected TypeScript declaration.',
          cursorQuery(SemanticAppQueryKind.TemplateReferences, query),
        ));
        break;
      case SemanticAppQueryKind.TemplateRename:
        seeds.push(
          inspect(
            'Inspect semantic cursor context for this rename plan.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ),
          navigate(
            'Inspect references used by this rename plan.',
            cursorQuery(SemanticAppQueryKind.TemplateReferences, query),
          ),
          diagnose(
            'Inspect diagnostics for the rename source file.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
          ),
        );
        break;
      case SemanticAppQueryKind.TemplateCodeActions:
        seeds.push(
          inspect(
            'Inspect semantic cursor context for these code actions.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ),
          diagnose(
            'Inspect diagnostics behind these code actions.',
            withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
          ),
        );
        break;
      case SemanticAppQueryKind.AttributeInterpretationExplanation:
        seeds.push(
          inspect(
            'Inspect semantic cursor context behind this exact attribute interpretation.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ),
          inspect(
            'Inspect compiled template rows behind this attribute interpretation.',
            rowQuery(SemanticAppQueryKind.TemplateCompilations, query, page),
          ),
          inspect(
            'Inspect exact source-backed open compiler seams that may qualify this interpretation.',
            withSourceFile(rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page), sourceFile),
          ),
        );
        break;
    }
  }

  switch (query.kind) {
    case SemanticAppQueryKind.TemplateDocumentOwnership:
      seeds.push(
        inspect(
          'Inspect converged resource definitions that retain these template sources.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateCompilations:
      seeds.push(
        diagnose(
          'Inspect diagnostics produced from compiled template evidence.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
        ),
        inspect(
          'Inspect resource definitions used by template compilation.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateDiagnostics:
      seeds.push(
        inspect(
          'Inspect resource definitions involved in template diagnostics.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query, page),
        ),
        inspect(
          'Inspect binding flow summaries behind template diagnostics.',
          rowQuery(SemanticAppQueryKind.BindingDataFlowSummary, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateInlayHints:
      seeds.push(
        diagnose(
          'Inspect diagnostics for the inlay hint source file.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
        ),
        inspect(
          'Inspect binding data-flow rows behind resolved binding-mode hints.',
          rowQuery(SemanticAppQueryKind.BindingDataFlows, query, page),
        ),
        inspect(
          'Inspect value-channel rows behind resolved binding-mode hints.',
          rowQuery(SemanticAppQueryKind.BindingValueChannels, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateSemanticTokens:
      seeds.push(
        diagnose(
          'Inspect diagnostics for the semantic-token source file.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
        ),
        inspect(
          'Inspect compiled template rows behind semantic token classification.',
          rowQuery(SemanticAppQueryKind.TemplateCompilations, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateFoldingRanges:
      seeds.push(
        diagnose(
          'Inspect diagnostics for the folding-range source file.',
          withSourceFile(diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page), sourceFile),
        ),
        inspect(
          'Inspect compiled template rows behind foldable authored regions.',
          rowQuery(SemanticAppQueryKind.TemplateCompilations, query, page),
        ),
      );
      break;
  }
}

function addRouterContinuations(
  query: SemanticAppQuery,
  seeds: ContinuationSeed[],
  page: SemanticRuntimePageInput,
): void {
  if (query.kind === SemanticAppQueryKind.RouterOverview) {
    seeds.push(
      inspect(
        'Page configured route rows from the router overview.',
        rowQuery(SemanticAppQueryKind.Routes, query, page),
      ),
      inspect(
        'Inspect route contexts and route-parameter reads.',
        rowQuery(SemanticAppQueryKind.RouteContexts, query, page),
      ),
      diagnose(
        'Inspect router issue rows after the router overview.',
        rowQuery(SemanticAppQueryKind.RouterIssues, query, page),
      ),
    );
    return;
  }

  if (semanticAppQueryCatalogRow(query.kind).group === 'router') {
    seeds.push(
      orient(
        'Return to the router overview before opening another router row table.',
        overviewQuery(SemanticAppQueryKind.RouterOverview, query),
      ),
    );
  }
}

function addResourceContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  page: SemanticRuntimePageInput,
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.ResourceInventory:
      seeds.push(
        inspect(
          'Inspect lower-level resource definitions behind the project inventory.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query, page),
        ),
        inspect(
          'Inspect resource diagnostics related to the project inventory.',
          rowQuery(SemanticAppQueryKind.ResourceIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.ResourceDefinitions:
      seeds.push(
        inspect(
          'Inspect resource diagnostics after resource definitions.',
          rowQuery(SemanticAppQueryKind.ResourceIssues, query, page),
        ),
        inspect(
          'Inspect resource visibility for these definitions.',
          rowQuery(SemanticAppQueryKind.ResourceVisibility, query, page),
        ),
        inspect(
          'Inspect compiled templates that consume these resources.',
          rowQuery(SemanticAppQueryKind.TemplateCompilations, query, page),
        ),
        appBuilderInspect(
          'Inspect the app-builder component API manifest terrain that uses resource-definition rows as deterministic evidence.',
          {
            kind: SemanticRuntimeAppBuilderQueryKind.ControlManifestDetail,
            controlManifestDetail: {
              controlManifestIds: [AppBuilderControlManifestRowId.ComponentApiManifest],
            },
          },
        ),
        appBuilderInspect(
          'Inspect the app-builder effect contract that names resource definitions as component-manifest publication evidence.',
          {
            kind: SemanticRuntimeAppBuilderQueryKind.EffectContractDetail,
            effectContractDetail: {
              effectContractIds: [AppBuilderEffectContractId.ComponentManifestPublication],
            },
          },
        ),
      );
      break;
    case SemanticAppQueryKind.ResourceIssues:
      seeds.push(
        inspect(
          'Inspect resource definitions related to resource issues.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query, page),
        ),
        diagnose(
          'Compare resource issues with unified diagnostic clusters.',
          diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.ResourceVisibility:
      seeds.push(
        inspect(
          'Return from visibility rows to resource definitions.',
          rowQuery(SemanticAppQueryKind.ResourceDefinitions, query, page),
        ),
        inspect(
          'Inspect template compilations using this resource visibility.',
          rowQuery(SemanticAppQueryKind.TemplateCompilations, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateResourceAvailability:
      seeds.push(
        inspect(
          'Inspect the complete project resource inventory behind this template scope.',
          rowQuery(SemanticAppQueryKind.ResourceInventory, query, page),
        ),
        inspect(
          'Inspect semantic cursor context for the selected template.',
          cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
        ),
      );
      break;
    case SemanticAppQueryKind.ResourceAvailabilityExplanation: {
      const explanation = resourceAvailabilityExplanationValue(result.value);
      seeds.push(inspect(
        'Inspect the complete project resource inventory behind this exact resource identity.',
        rowQuery(SemanticAppQueryKind.ResourceInventory, query, page),
      ));
      if (query.cursor != null) {
        seeds.push(withSourceReferences(
          inspect(
            'Inspect the complete effective resource scope behind this explanation.',
            {
              kind: SemanticAppQueryKind.TemplateResourceAvailability,
              cursor: query.cursor,
              templateResourceScopeIdentityKey: explanation?.subject.template.scopeIdentityKey
                ?? query.templateResourceScopeIdentityKey,
            },
          ),
          explanation == null
            ? []
            : [
                explanation.evidence.availabilitySource,
                explanation.evidence.exclusion?.contenderSource ?? null,
                explanation.evidence.exclusion?.winnerSource ?? null,
                ...explanation.evidence.configuration.sources,
          ],
        ));
      }
      const blockerSources = explanation?.evidence.blockers.flatMap((blocker) => blocker.sources) ?? [];
      const blockerSource = blockerSources
        .map(semanticExactSourceReference)
        .find((source) => source?.path != null) ?? null;
      if (blockerSource?.path != null) {
        seeds.push(withSourceReferences(
          inspect(
            'Inspect the authored open semantic sites that keep this availability explanation uncertain.',
            withSourceFile(
              rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page),
              { filePath: blockerSource.path },
            ),
          ),
          blockerSources,
        ));
      }
      break;
    }
  }
}

function addObservationContinuations(
  query: SemanticAppQuery,
  seeds: ContinuationSeed[],
  page: SemanticRuntimePageInput,
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.RuntimeExpressionAccessUses:
      seeds.push(
        inspect(
          'Compare authored access occurrences with binding observed-dependency summaries.',
          rowQuery(SemanticAppQueryKind.BindingObservedDependencySummary, query, page),
        ),
        inspect(
          'Inspect controller-watcher observation effects induced by authored access occurrences.',
          rowQuery(SemanticAppQueryKind.RuntimeWatcherObservedDependencies, query, page),
        ),
        inspect(
          'Inspect source-effect observation effects induced by authored access occurrences.',
          rowQuery(SemanticAppQueryKind.RuntimeEffectObservedDependencies, query, page),
        ),
        inspect(
          'Inspect computed-observer effects induced by authored access occurrences.',
          rowQuery(SemanticAppQueryKind.ComputedObserverObservedDependencies, query, page),
        ),
        diagnose(
          'Inspect observation issues beside authored access occurrences.',
          rowQuery(SemanticAppQueryKind.ObservationIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.ComputedObservationDefinitions:
      seeds.push(
        inspect(
          'Inspect source rows for modeled computed observers.',
          rowQuery(SemanticAppQueryKind.ComputedObserverSources, query, page),
        ),
        inspect(
          'Inspect observed dependencies collected for computed observers.',
          rowQuery(SemanticAppQueryKind.ComputedObserverObservedDependencies, query, page),
        ),
        diagnose(
          'Inspect observation issues related to computed-observer modeling.',
          rowQuery(SemanticAppQueryKind.ObservationIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.ComputedObserverSources:
      seeds.push(
        inspect(
          'Return to computed observation declarations.',
          rowQuery(SemanticAppQueryKind.ComputedObservationDefinitions, query, page),
        ),
        inspect(
          'Inspect dependencies observed from these computed sources.',
          rowQuery(SemanticAppQueryKind.ComputedObserverObservedDependencies, query, page),
        ),
        diagnose(
          'Inspect observation issues beside computed source rows.',
          rowQuery(SemanticAppQueryKind.ObservationIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.ComputedObserverObservedDependencies:
      seeds.push(
        inspect(
          'Inspect computed observer source rows behind these dependencies.',
          rowQuery(SemanticAppQueryKind.ComputedObserverSources, query, page),
        ),
        inspect(
          'Compare computed dependencies with binding observed-dependency summaries.',
          rowQuery(SemanticAppQueryKind.BindingObservedDependencySummary, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.RuntimeEffects:
      seeds.push(
        inspect(
          'Inspect dependencies observed by direct runtime effects.',
          rowQuery(SemanticAppQueryKind.RuntimeEffectObservedDependencies, query, page),
        ),
        diagnose(
          'Inspect observation issues beside direct runtime effects.',
          rowQuery(SemanticAppQueryKind.ObservationIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.RuntimeEffectObservedDependencies:
      seeds.push(
        inspect(
          'Return to direct runtime effect source rows.',
          rowQuery(SemanticAppQueryKind.RuntimeEffects, query, page),
        ),
        inspect(
          'Compare runtime-effect dependencies with binding observed-dependency summaries.',
          rowQuery(SemanticAppQueryKind.BindingObservedDependencySummary, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.ProxyObservableEscapes:
      seeds.push(
        diagnose(
          'Inspect observation issues related to raw/proxy escape calls.',
          rowQuery(SemanticAppQueryKind.ObservationIssues, query, page),
        ),
        inspect(
          'Inspect binding observed-dependency summaries near proxy-observation pressure.',
          rowQuery(SemanticAppQueryKind.BindingObservedDependencySummary, query, page),
        ),
      );
      break;
  }
}

function addBindingContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  sourceFile: SemanticRuntimeSourceFileInput | null,
  page: SemanticRuntimePageInput,
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.BindingUncertaintyExplanation: {
      const explanation = bindingUncertaintyExplanationValue(result.value);
      if (explanation == null) {
        if (query.cursor != null) {
          seeds.push(inspect(
            'Inspect the semantic cursor context after no unique property binding explanation was selected.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ));
        }
        seeds.push(bindingRow(
          'Inspect app-wide binding data-flow rows without claiming a source-scoped match.',
          SemanticAppQueryKind.BindingDataFlows,
          query,
          page,
        ));
        break;
      }
      const explanationSourceFile = explanation.subject.source.path == null
        ? sourceFile
        : { filePath: explanation.subject.source.path };
      if (query.cursor != null) {
        seeds.push(withSourceReferences(
          inspect(
            'Inspect the semantic cursor context behind this exact binding explanation.',
            cursorQuery(SemanticAppQueryKind.TemplateCursorInfo, query),
          ),
          [explanation.subject.source, explanation.subject.expressionSource],
        ));
      }
      if (explanation.evidence.blockers.length > 0 && explanationSourceFile != null) {
        seeds.push(withSourceReferences(
          inspect(
            'Inspect the open semantic sites behind this binding uncertainty.',
            withSourceFile(
              rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page),
              explanationSourceFile,
            ),
          ),
          explanation.evidence.blockers.flatMap((blocker) => blocker.sources),
        ));
      }
      seeds.push(withSourceReferences(
        bindingRow(
          'Inspect app-wide binding data-flow rows that conserve the typed evidence used here.',
          SemanticAppQueryKind.BindingDataFlows,
          query,
          page,
        ),
        [explanation.subject.source, explanation.subject.expressionSource],
      ));
      break;
    }
    case SemanticAppQueryKind.BindingValueChannelSummary:
      seeds.push(bindingRow('Page detailed value-channel rows.', SemanticAppQueryKind.BindingValueChannels, query, page));
      break;
    case SemanticAppQueryKind.BindingDataFlowSummary:
      seeds.push(bindingRow('Page detailed binding data-flow rows.', SemanticAppQueryKind.BindingDataFlows, query, page));
      break;
    case SemanticAppQueryKind.BindingObservedDependencySummary:
      seeds.push(bindingRow('Page detailed observed-dependency rows.', SemanticAppQueryKind.BindingObservedDependencies, query, page));
      break;
    case SemanticAppQueryKind.BindingValueChannels:
      seeds.push(
        bindingSummary('Group value-channel rows.', SemanticAppQueryKind.BindingValueChannelSummary, query, page),
        bindingRow('Classify native control uses backed by value-channel, static submit, route-link, and message rows.', SemanticAppQueryKind.ControlUseInventory, query, page),
      );
      break;
    case SemanticAppQueryKind.BindingDataFlows:
      seeds.push(
        bindingSummary('Group binding data-flow rows.', SemanticAppQueryKind.BindingDataFlowSummary, query, page),
        bindingRow('Classify native control uses backed by binding data-flow, static submit, route-link, and message rows.', SemanticAppQueryKind.ControlUseInventory, query, page),
      );
      break;
    case SemanticAppQueryKind.BindingObservedDependencies:
      seeds.push(bindingSummary('Group observed-dependency rows.', SemanticAppQueryKind.BindingObservedDependencySummary, query, page));
      break;
    case SemanticAppQueryKind.ControlUseInventory:
      seeds.push(
        bindingRow('Inspect runtime value channels that classify authored controls.', SemanticAppQueryKind.BindingValueChannels, query, page),
        bindingRow('Inspect binding data-flow rows behind authored controls.', SemanticAppQueryKind.BindingDataFlows, query, page),
      );
      break;
    case SemanticAppQueryKind.BindingTargetAccesses:
    case SemanticAppQueryKind.TargetOperations:
    case SemanticAppQueryKind.BindingTargetOperations:
    case SemanticAppQueryKind.BindingSourceOperations:
    case SemanticAppQueryKind.BindingBehaviorApplications:
    case SemanticAppQueryKind.ValueConverterApplications:
      seeds.push(
        inspect(
          'Inspect binding value-flow summaries after target/source operations.',
          rowQuery(SemanticAppQueryKind.BindingDataFlowSummary, query, page),
        ),
        diagnose(
          'Inspect template diagnostics for the binding operation locus.',
          diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page),
        ),
      );
      break;
  }
}

function addRenderingContinuations(
  query: SemanticAppQuery,
  seeds: ContinuationSeed[],
  page: SemanticRuntimePageInput,
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.RuntimeControllers:
      seeds.push(
        inspect(
          'Inspect binding data-flow created by runtime controllers.',
          rowQuery(SemanticAppQueryKind.BindingDataFlowSummary, query, page),
        ),
        inspect(
          'Inspect controller-owned watcher rows.',
          rowQuery(SemanticAppQueryKind.RuntimeWatchers, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.RuntimeWatchers:
      seeds.push(
        inspect(
          'Inspect dependencies observed by runtime watchers.',
          rowQuery(SemanticAppQueryKind.RuntimeWatcherObservedDependencies, query, page),
        ),
        inspect(
          'Inspect observed-dependency summary rows.',
          rowQuery(SemanticAppQueryKind.BindingObservedDependencySummary, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.RuntimeWatcherObservedDependencies:
      seeds.push(
        inspect(
          'Group watcher dependencies with binding observed-dependency summaries.',
          rowQuery(SemanticAppQueryKind.BindingObservedDependencySummary, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.RuntimeCompositions:
      seeds.push(
        inspect(
          'Inspect topology around runtime composition rows.',
          overviewQuery(SemanticAppQueryKind.AppTopology, query),
        ),
      );
      break;
    case SemanticAppQueryKind.TemplateContentProjections:
      seeds.push(
        inspect(
          'Inspect controller topology around realized AuSlot projection views.',
          rowQuery(SemanticAppQueryKind.RuntimeControllers, query, page),
        ),
        inspect(
          'Inspect compiled-template projection and native-slot counts.',
          rowQuery(SemanticAppQueryKind.TemplateCompilations, query, page),
        ),
      );
      break;
  }
}

function addStateAndI18nContinuations(
  query: SemanticAppQuery,
  seeds: ContinuationSeed[],
  page: SemanticRuntimePageInput,
): void {
  switch (query.kind) {
    case SemanticAppQueryKind.StateStores:
      seeds.push(
        inspect(
          'Inspect source-level @fromState definitions that reference configured stores.',
          rowQuery(SemanticAppQueryKind.StateGetterBindings, query, page),
        ),
        diagnose(
          'Inspect state modeling issues for discovered state stores.',
          rowQuery(SemanticAppQueryKind.StateIssues, query, page),
        ),
        inspect(
          'Inspect app topology around discovered state stores.',
          overviewQuery(SemanticAppQueryKind.AppTopology, query),
        ),
      );
      break;
    case SemanticAppQueryKind.StateGetterBindings:
      seeds.push(
        inspect(
          'Inspect configured stores referenced by source-level @fromState definitions.',
          rowQuery(SemanticAppQueryKind.StateStores, query, page),
        ),
        diagnose(
          'Inspect state lookup and decorator issues around @fromState bindings.',
          rowQuery(SemanticAppQueryKind.StateIssues, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.I18nTranslationKeys:
      seeds.push(
        inspect(
          'Inspect rendered i18n translation bindings for these keys.',
          rowQuery(SemanticAppQueryKind.I18nTranslationBindings, query, page),
        ),
        diagnose(
          'Inspect template diagnostics around i18n translation usage.',
          diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page),
        ),
      );
      break;
    case SemanticAppQueryKind.I18nTranslationBindings:
      seeds.push(
        inspect(
          'Inspect static i18n translation keys admitted by configuration.',
          rowQuery(SemanticAppQueryKind.I18nTranslationKeys, query, page),
        ),
        diagnose(
          'Inspect template diagnostics around rendered i18n bindings.',
          diagnosticQuery(SemanticAppQueryKind.TemplateDiagnostics, query, page),
        ),
      );
      break;
  }
}

function addFrameworkContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  sourceFile: SemanticRuntimeSourceFileInput | null,
  page: SemanticRuntimePageInput,
): void {
  if (query.kind === SemanticAppQueryKind.FrameworkCapabilityExplanation) {
    const explanation = frameworkCapabilityExplanationValue(result.value);
    if (explanation == null) {
      if (sourceFile != null) {
        seeds.push(
          inspect(
            'Inspect framework capability-demand rows in the cursor source file.',
            withSourceFile(rowQuery(SemanticAppQueryKind.FrameworkCapabilityDemands, query, page), sourceFile),
          ),
        );
      }
      return;
    }
    const explanationSourceFile = explanation.subject.source.path == null
      ? sourceFile
      : { filePath: explanation.subject.source.path };
    seeds.push(
      inspect(
        'Inspect the source-scoped capability-demand facts behind this explanation.',
        withSourceFile(
          rowQuery(SemanticAppQueryKind.FrameworkCapabilityDemands, query, page),
          explanationSourceFile,
        ),
      ),
    );
    const relatedStep = explanation.nextSteps.find((step) =>
      step.kind === 'inspect-query'
      && step.relatedQueryKind != null
      && step.relatedQueryKind !== SemanticAppQueryKind.FrameworkCapabilityDemands
      && step.relatedQueryKind !== SemanticAppQueryKind.OpenSeamSites
    );
    seeds.push(
      inspect(
        `Inspect ${explanation.subject.requiredCapability} related facts in ${explanation.evidence.admission.state} admission context.`,
        rowQuery(
          relatedStep?.relatedQueryKind ?? SemanticAppQueryKind.ConfigurationIssues,
          query,
          page,
        ),
      ),
    );
    if (explanation.evidence.blockers.length > 0) {
      seeds.push(
        inspect(
          'Inspect the open semantic sites behind this capability explanation.',
          withSourceFile(rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page), explanationSourceFile),
        ),
      );
    }
    return;
  }
  if (query.kind !== SemanticAppQueryKind.FrameworkCapabilityDemands) {
    return;
  }
  const rows = frameworkCapabilityDemandValueRows(result.value);
  seeds.push(
    diagnose(
      'Compare framework capability demands with unified diagnostic clusters before planning registration work.',
      withSourceFile(diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query, page), sourceFile),
    ),
    inspect(
      'Inspect configuration issues beside framework registration and package admission posture.',
      rowQuery(SemanticAppQueryKind.ConfigurationIssues, query, page),
    ),
    inspect(
      'Inspect DI issues beside source-service framework capability admission posture.',
      rowQuery(SemanticAppQueryKind.DiIssues, query, page),
    ),
  );
  for (const relatedQueryKind of frameworkCapabilityDemandRelatedQueryKinds(rows)) {
    if (
      relatedQueryKind === query.kind
      || relatedQueryKind === SemanticAppQueryKind.ConfigurationIssues
      || relatedQueryKind === SemanticAppQueryKind.DiIssues
    ) {
      continue;
    }
    seeds.push(
      inspect(
        `Inspect ${relatedQueryKind} rows related to returned framework capability demands.`,
        rowQuery(relatedQueryKind, query, page),
      ),
    );
  }
  if (rows.some((row) =>
    row.admissionState === 'admission-unknown'
    || row.blockingOpenSeamCount > 0
  )) {
    seeds.push(
      inspect(
        'Inspect open seam sites that may explain unknown framework capability admission.',
        rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page),
      ),
    );
  }
}

function frameworkCapabilityExplanationValue(
  value: unknown,
): SemanticFrameworkCapabilityExplanation | null {
  if (
    value == null
    || typeof value !== 'object'
    || !('explanation' in value)
    || value.explanation == null
    || typeof value.explanation !== 'object'
    || !('subject' in value.explanation)
    || !('evidence' in value.explanation)
    || !('nextSteps' in value.explanation)
  ) {
    return null;
  }
  return value.explanation as SemanticFrameworkCapabilityExplanation;
}

function bindingUncertaintyExplanationValue(
  value: unknown,
): SemanticBindingUncertaintyExplanation | null {
  if (
    value == null
    || typeof value !== 'object'
    || !('explanation' in value)
    || value.explanation == null
    || typeof value.explanation !== 'object'
    || !('subject' in value.explanation)
    || !('evidence' in value.explanation)
    || !('uncertainty' in value.explanation)
  ) {
    return null;
  }
  return value.explanation as SemanticBindingUncertaintyExplanation;
}

function resourceAvailabilityExplanationValue(
  value: unknown,
): SemanticResourceAvailabilityExplanation | null {
  if (
    value == null
    || typeof value !== 'object'
    || !('explanation' in value)
    || value.explanation == null
    || typeof value.explanation !== 'object'
    || !('subject' in value.explanation)
    || !('evidence' in value.explanation)
    || !('uncertainty' in value.explanation)
  ) {
    return null;
  }
  return value.explanation as SemanticResourceAvailabilityExplanation;
}

function addIssueContinuations(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  seeds: ContinuationSeed[],
  page: SemanticRuntimePageInput,
): void {
  const firstIssueSeed = seeds.length;
  if (ISSUE_SUMMARY_QUERY_KINDS.has(query.kind)) {
    seeds.push(
      diagnose(
        'Compare issue rows with unified diagnostic clusters.',
        diagnosticQuery(SemanticAppQueryKind.AppDiagnosticSummary, query, page),
      ),
    );
  }

  for (const spec of issueContinuationSpecsFor(query.kind)) {
    seeds.push(issueContinuationSeed(spec, query, page));
  }

  if (query.kind === SemanticAppQueryKind.OpenSeamSummary) {
    seeds.push(
      inspect(
        'Group open seams by unique authored source site before paging raw derivations.',
        rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page),
      ),
      inspect(
        'Page raw open seam rows behind the summary.',
        rowQuery(SemanticAppQueryKind.OpenSeams, query, page),
      ),
    );
  }
  if (query.kind === SemanticAppQueryKind.OpenSeamSites) {
    seeds.push(
      inspect(
        'Page raw open seam rows behind the selected authored sites.',
        rowQuery(SemanticAppQueryKind.OpenSeams, query, page),
      ),
      orient(
        'Group open seams by seam kind and reason signature.',
        rowQuery(SemanticAppQueryKind.OpenSeamSummary, query, page),
      ),
    );
  }
  if (query.kind === SemanticAppQueryKind.OpenSeams) {
    seeds.push(
      orient(
        'Group open seams before choosing a narrower follow-up.',
        rowQuery(SemanticAppQueryKind.OpenSeamSummary, query, page),
      ),
      orient(
        'Group repeated derivation rows by unique authored source site.',
        rowQuery(SemanticAppQueryKind.OpenSeamSites, query, page),
      ),
    );
  }

  if (
    query.kind === SemanticAppQueryKind.OpenSeams
    || query.kind === SemanticAppQueryKind.OpenSeamSites
    || query.kind === SemanticAppQueryKind.OpenSeamSummary
  ) {
    const sourceReferences = semanticSourceReferencesInAnswerRows(result.value);
    for (let index = firstIssueSeed; index < seeds.length; index += 1) {
      const seed = seeds[index];
      if (seed != null) {
        seeds[index] = withSourceReferences(seed, sourceReferences);
      }
    }
  }
}

function issueContinuationSpecsFor(
  source: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
): readonly IssueContinuationSpec[] {
  return ISSUE_CONTINUATION_SPECS.filter((spec) => spec.source === source);
}

function issueContinuationSeed(
  spec: IssueContinuationSpec,
  query: SemanticAppQuery,
  page: SemanticRuntimePageInput,
): ContinuationSeed {
  const targetQuery = spec.queryShape === 'diagnostic'
    ? diagnosticQuery(spec.target, query, page)
    : rowQuery(spec.target, query, page);
  return spec.intent === 'diagnose'
    ? diagnose(spec.rationale, targetQuery)
    : inspect(spec.rationale, targetQuery);
}

function nextPageContinuation(
  query: SemanticAppQuery,
  result: SemanticRuntimeAnswer<unknown>,
  catalogRow: SemanticAppQueryCatalogRow,
): readonly SemanticRuntimeContinuationRow[] {
  if (!catalogRow.supportsPaging || result.page?.nextCursor == null) {
    return [];
  }
  const targetQuery: SemanticAppQuery = {
    ...publicAppQueryBase(query),
    page: {
      ...(query.page ?? {}),
      cursor: result.page.nextCursor,
      size: result.page.size === 0 ? 50 : result.page.size,
    },
  };
  return [
    seedToRow({
      kind: InquiryContinuationKind.NextPage,
      rationale: 'Continue paging this query with the next cursor.',
      targetQuery,
      intents: [InquiryContinuationIntent.Inspect],
    }),
  ];
}

function seedToRow(
  seed: ContinuationSeed,
): SemanticRuntimeContinuationRow {
  if (isAppBuilderContinuationSeed(seed)) {
    return {
      kind: seed.kind,
      rationale: seed.rationale,
      targetAppBuilderQueryKind: seed.targetAppBuilderQuery.kind,
      targetAppBuilderQuery: seed.targetAppBuilderQuery,
      intents: seed.intents,
      cost: seed.cost ?? InquiryContinuationCost.Free,
      evidence: {
        sourceRequirement: seed.sourceRequirement ?? InquirySourceRequirement.NotRequired,
        sourceFacts: semanticContinuationSourceFacts(seed.sourceReferences ?? []),
        epochDependencies: [InquiryContinuationEpochDependency.RuntimeSession],
      },
      blockers: seed.blockers ?? [],
    };
  }
  const targetQuery = semanticAppQueryCatalogShape(seed.targetQuery);
  const targetRow = semanticAppQueryCatalogRow(targetQuery.kind);
  return {
    kind: seed.kind,
    rationale: seed.rationale,
    targetQueryKind: targetQuery.kind,
    targetQuery,
    intents: seed.intents,
    cost: costForQuery(targetQuery, targetRow),
    evidence: {
      sourceRequirement: seed.sourceRequirement
        ?? sourceRequirementForContinuation(targetQuery, seed.intents),
      sourceFacts: semanticContinuationSourceFacts(seed.sourceReferences ?? []),
      epochDependencies: epochDependenciesForQuery(targetQuery, targetRow),
    },
    blockers: seed.blockers ?? [],
  };
}

function orient(
  rationale: string,
  targetQuery: SemanticAppQuery,
): ContinuationSeed {
  return seed(
    InquiryContinuationKind.FollowQuery,
    rationale,
    targetQuery,
    [InquiryContinuationIntent.Orient, InquiryContinuationIntent.Inspect],
  );
}

function inspect(
  rationale: string,
  targetQuery: SemanticAppQuery,
): AppQueryContinuationSeed {
  return seed(
    InquiryContinuationKind.FollowQuery,
    rationale,
    targetQuery,
    [InquiryContinuationIntent.Inspect],
  );
}

function appBuilderInspect(
  rationale: string,
  targetAppBuilderQuery: SemanticRuntimeAppBuilderQueryRequest,
): AppBuilderContinuationSeed {
  return {
    kind: InquiryContinuationKind.FollowQuery,
    rationale,
    targetAppBuilderQuery,
    intents: [InquiryContinuationIntent.Inspect],
    cost: InquiryContinuationCost.Free,
    blockers: [],
  };
}

function diagnose(
  rationale: string,
  targetQuery: SemanticAppQuery,
): AppQueryContinuationSeed {
  return seed(
    InquiryContinuationKind.FollowQuery,
    rationale,
    targetQuery,
    [InquiryContinuationIntent.Diagnose],
  );
}

function diagnoseForRepair(
  rationale: string,
  targetQuery: SemanticAppQuery,
): AppQueryContinuationSeed {
  return seed(
    InquiryContinuationKind.FollowQuery,
    rationale,
    targetQuery,
    [InquiryContinuationIntent.Diagnose, InquiryContinuationIntent.Repair],
  );
}

function navigate(
  rationale: string,
  targetQuery: SemanticAppQuery,
): AppQueryContinuationSeed {
  return seed(
    InquiryContinuationKind.FollowQuery,
    rationale,
    targetQuery,
    [InquiryContinuationIntent.Navigate, InquiryContinuationIntent.Inspect],
  );
}

function seed(
  kind: InquiryContinuationKind,
  rationale: string,
  targetQuery: SemanticAppQuery,
  intents: readonly InquiryContinuationIntent[],
): AppQueryContinuationSeed {
  return {
    kind,
    rationale,
    targetQuery,
    intents,
  };
}

function isAppBuilderContinuationSeed(seed: ContinuationSeed): seed is AppBuilderContinuationSeed {
  return seed.targetAppBuilderQuery != null;
}

function bindingRow(
  rationale: string,
  targetKind: SemanticAppQueryKind,
  query: SemanticAppQuery,
  page: SemanticRuntimePageInput,
): ContinuationSeed {
  return inspect(
    rationale,
    rowQuery(targetKind, query, page),
  );
}

function bindingSummary(
  rationale: string,
  targetKind: SemanticAppQueryKind,
  query: SemanticAppQuery,
  page: SemanticRuntimePageInput,
): ContinuationSeed {
  return inspect(
    rationale,
    rowQuery(targetKind, query, page),
  );
}

function overviewQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  source: SemanticAppQuery,
): SemanticAppQuery {
  return {
    kind,
    ...detailFromQuery(kind, source),
    ...diagnosticProjectionFromQuery(kind, source),
    ...typeSurfacesFromQuery(kind, source),
  };
}

function rowQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  source: SemanticAppQuery,
  page: SemanticRuntimePageInput = semanticRuntimeContinuationPageInput(source),
): SemanticAppQuery {
  return {
    kind,
    ...detailFromQuery(kind, source),
    ...diagnosticProjectionFromQuery(kind, source),
    ...typeSurfacesFromQuery(kind, source),
    ...openSeamFilterFromQuery(kind, source),
    ...observedDependencyLocusFromQuery(kind, source),
    page,
  };
}

function pagedQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  source: SemanticAppQuery,
  page: SemanticRuntimePageInput = semanticRuntimeContinuationPageInput(source),
): SemanticAppQuery {
  return {
    kind,
    ...detailFromQuery(kind, source),
    ...typeSurfacesFromQuery(kind, source),
    page,
  };
}

function diagnosticQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  source: SemanticAppQuery,
  page: SemanticRuntimePageInput = semanticRuntimeContinuationPageInput(source),
): SemanticAppQuery {
  return {
    kind,
    ...detailFromQuery(kind, source),
    ...diagnosticProjectionFromQuery(kind, source),
    ...typeSurfacesFromQuery(kind, source),
    page,
  };
}

function cursorQuery(
  kind:
    | SemanticAppQueryKind.TemplateCompletions
    | SemanticAppQueryKind.TemplateCursorInfo
    | SemanticAppQueryKind.TemplateReferences
    | SemanticAppQueryKind.TemplateRename
    | SemanticAppQueryKind.TemplateRenameFromTypeScript
    | SemanticAppQueryKind.TemplateCodeActions,
  source: SemanticAppQuery,
): SemanticAppQuery {
  return {
    kind,
    cursor: source.cursor,
    ...(kind !== SemanticAppQueryKind.TemplateReferences || source.includeDeclaration == null ? {} : { includeDeclaration: source.includeDeclaration }),
    ...(kind === SemanticAppQueryKind.TemplateReferences && source.originDocumentOnly
      ? { originDocumentOnly: true as const } : {}),
    ...(kind === SemanticAppQueryKind.TemplateRenameFromTypeScript && source.retainDormantListeners
      ? { retainDormantListeners: true as const } : {}),
    ...(
      (kind !== SemanticAppQueryKind.TemplateRename && kind !== SemanticAppQueryKind.TemplateRenameFromTypeScript)
        || source.newName == null
        ? {}
        : { newName: source.newName }
    ),
    ...detailFromQuery(kind, source),
    ...diagnosticProjectionFromQuery(kind, source),
    ...typeSurfacesFromQuery(kind, source),
  };
}

function withSourceFile(
  query: SemanticAppQuery,
  sourceFile: SemanticRuntimeSourceFileInput | null,
): SemanticAppQuery {
  if (sourceFile == null || !semanticAppQueryCatalogRow(query.kind).supportsSourceFile) {
    return query;
  }
  return {
    ...query,
    sourceFile,
  };
}

function detailFromQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  query: SemanticAppQuery,
): Pick<SemanticAppQuery, 'detail'> {
  return query.detail == null || !semanticAppQueryCatalogRow(kind).supportsDetail
    ? {}
    : { detail: query.detail === SemanticRuntimeDetail.Handles ? SemanticRuntimeDetail.Handles : SemanticRuntimeDetail.Compact };
}

function diagnosticProjectionFromQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  query: SemanticAppQuery,
): Pick<SemanticAppQuery, 'diagnosticProjection'> {
  return semanticAppQueryCatalogRow(kind).supportsDiagnosticProjection && query.diagnosticProjection != null
    ? { diagnosticProjection: query.diagnosticProjection }
    : {};
}

function typeSurfacesFromQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  query: SemanticAppQuery,
): Pick<SemanticAppQuery, 'includeTypeSurfaces'> {
  return query.includeTypeSurfaces === true && semanticAppQueryCatalogRow(kind).supportsTypeSurfaces
    ? { includeTypeSurfaces: true }
    : {};
}

function openSeamFilterFromQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  query: SemanticAppQuery,
): Pick<
  SemanticAppQuery,
  'sourceFile' | 'openSeamKindKey' | 'openSeamReasonKind' | 'sourceRole' | 'openSeamClusterKey' | 'openSeamSiteKey'
> {
  if (!semanticAppQueryCatalogRow(kind).supportsOpenSeamFilters) {
    return {};
  }
  return {
    ...(query.sourceFile == null ? {} : { sourceFile: query.sourceFile }),
    ...(query.openSeamKindKey == null ? {} : { openSeamKindKey: query.openSeamKindKey }),
    ...(query.openSeamReasonKind == null ? {} : { openSeamReasonKind: query.openSeamReasonKind }),
    ...(query.sourceRole == null ? {} : { sourceRole: query.sourceRole }),
    ...(query.openSeamClusterKey == null ? {} : { openSeamClusterKey: query.openSeamClusterKey }),
    ...(query.openSeamSiteKey == null ? {} : { openSeamSiteKey: query.openSeamSiteKey }),
  };
}

function observedDependencyLocusFromQuery(
  kind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  query: SemanticAppQuery,
): Pick<SemanticAppQuery, 'observedDependencyLocus'> {
  const acceptedKinds = semanticAppQueryCatalogRow(kind).observedDependencyLocusKinds;
  const current = query.observedDependencyLocus;
  if (current != null && acceptedKinds.includes(current.kind)) {
    return { observedDependencyLocus: current };
  }
  const sourceFile = semanticAppQuerySourceFileLocus(query);
  return sourceFile != null
    && acceptedKinds.includes(SemanticObservedDependencyLocusKind.SourceFile)
      ? {
          observedDependencyLocus: {
            kind: SemanticObservedDependencyLocusKind.SourceFile,
            sourceFile,
          },
        }
      : {};
}

function costForQuery(
  query: SemanticAppQuery,
  row: SemanticAppQueryCatalogRow,
): InquiryContinuationCost {
  if (semanticAppQueryMaterializationPolicy(query, row.materializationPolicy) === 'query-type-projection') {
    return InquiryContinuationCost.QueryTypeProjection;
  }
  switch (row.runtimeBoundary) {
    case 'runtime-static':
      return InquiryContinuationCost.Free;
    case 'project-frame':
    case 'static-evaluation':
      return InquiryContinuationCost.ProjectionOnly;
    case 'app-world':
      return InquiryContinuationCost.AppWorld;
  }
}

function sourceRequirementForContinuation(
  query: SemanticAppQuery,
  intents: readonly InquiryContinuationIntent[],
): InquirySourceRequirement {
  if (intents.includes(InquiryContinuationIntent.Repair) || query.cursor != null) {
    return InquirySourceRequirement.ExactAuthoredSpan;
  }
  return query.sourceFile != null
    ? InquirySourceRequirement.AuthoredSource
    : InquirySourceRequirement.NotRequired;
}

function epochDependenciesForQuery(
  query: SemanticAppQuery,
  row: SemanticAppQueryCatalogRow,
): readonly InquiryContinuationEpochDependency[] {
  const dependencies: InquiryContinuationEpochDependency[] = [];
  switch (row.runtimeBoundary) {
    case 'runtime-static':
      dependencies.push(InquiryContinuationEpochDependency.RuntimeSession);
      break;
    case 'project-frame':
    case 'static-evaluation':
      dependencies.push(InquiryContinuationEpochDependency.ProjectInput);
      break;
    case 'app-world':
      dependencies.push(
        InquiryContinuationEpochDependency.ProjectInput,
        InquiryContinuationEpochDependency.AppWorld,
      );
      break;
  }
  if (
    semanticAppQuerySourceFileLocus(query) != null
    || query.observedDependencyLocus?.kind === SemanticObservedDependencyLocusKind.SourceFile
  ) {
    dependencies.push(InquiryContinuationEpochDependency.SourceInput);
  }
  return dependencies;
}

function relatedDiagnosticQueryKinds(
  rows: readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[],
): readonly (SemanticAppQueryKind | `${SemanticAppQueryKind}`)[] {
  const relatedQueryKinds: (SemanticAppQueryKind | `${SemanticAppQueryKind}`)[] = [];
  const seen = new Set<SemanticAppQueryKind | `${SemanticAppQueryKind}`>();
  for (const row of rows) {
    if (row.relatedQueryKind == null || seen.has(row.relatedQueryKind)) {
      continue;
    }
    seen.add(row.relatedQueryKind);
    relatedQueryKinds.push(row.relatedQueryKind);
  }
  return relatedQueryKinds;
}

function relatedDiagnosticRepairBlockers(
  rows: readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[],
  relatedQueryKind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
): readonly string[] {
  const relatedRows = rows.filter((row) => row.relatedQueryKind === relatedQueryKind);
  if (relatedRows.length === 0) {
    return ['No returned diagnostic row references this related query family.'];
  }
  const blockers: string[] = [];
  const sources = relatedDiagnosticSourceReferences(rows, relatedQueryKind);
  if (relatedRows.some(row => 'sampleSources' in row && row.count > row.sampleSources.length)) {
    blockers.push('The cluster samples do not cover every diagnostic. Inspect the individual rows before repair.');
  }
  if (
    sources.length === 0
    || sources.some((source) =>
      !semanticSourceFacetsForReference(source).includes(InquirySourceFacet.ExactAuthoredSpan)
    )
  ) {
    blockers.push('At least one returned diagnostic row for this related family lacks an exact authored source span.');
  }
  const hasFrameworkOrSemanticAuthority = relatedRows.some((row) =>
    row.frameworkErrorCode != null
    || (typeof row.diagnosticAuthority === 'string' && row.diagnosticAuthority.startsWith('framework-'))
    || row.diagnosticAuthority === 'semantic-runtime-product'
    || row.diagnosticAuthority === 'semantic-authoring-policy'
    || row.diagnosticAuthority === 'typescript'
  );
  if (!hasFrameworkOrSemanticAuthority) {
    blockers.push('No framework, TypeScript, semantic-runtime, or authoring-policy diagnostic authority was returned for this related diagnostic family.');
  }
  return blockers;
}

function relatedDiagnosticSourceReferences(
  rows: readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[],
  relatedQueryKind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
): readonly (SemanticSourceReference | null)[] {
  const sources: (SemanticSourceReference | null)[] = [];
  for (const row of rows) {
    if (row.relatedQueryKind !== relatedQueryKind) {
      continue;
    }
    sources.push(...('sampleSources' in row ? row.sampleSources : [row.source]));
  }
  return sources;
}

function frameworkCapabilityDiagnosticRows(
  rows: readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[],
): readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[] {
  return rows.filter((row) =>
    row.diagnosticKind === 'framework-capability-not-registered'
    || row.diagnosticKind === 'framework-capability-configured-out'
  );
}

function frameworkCapabilityDiagnosticSourceReferences(
  rows: readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[],
): readonly (SemanticSourceReference | null)[] {
  const sources: (SemanticSourceReference | null)[] = [];
  for (const row of rows) {
    sources.push(...('sampleSources' in row ? row.sampleSources : [row.source]));
  }
  return sources;
}

function frameworkCapabilityDemandValueRows(
  value: unknown,
): readonly SemanticFrameworkCapabilityDemandRow[] {
  if (value == null || typeof value !== 'object' || !('rows' in value) || !Array.isArray(value.rows)) {
    return [];
  }
  return value.rows.filter((row): row is SemanticFrameworkCapabilityDemandRow =>
    row != null
    && typeof row === 'object'
    && 'requiredCapability' in row
    && 'admissionState' in row
    && 'relatedQueryKind' in row
  );
}

function frameworkCapabilityDemandRelatedQueryKinds(
  rows: readonly SemanticFrameworkCapabilityDemandRow[],
): readonly (SemanticAppQueryKind | `${SemanticAppQueryKind}`)[] {
  return [...new Set(rows.map((row) => row.relatedQueryKind))].sort((left, right) =>
    left.localeCompare(right)
  );
}

function templateDiagnosticSourceReferences(
  value: unknown,
): readonly (SemanticSourceReference | null)[] {
  const rows = templateDiagnosticValueRows(value);
  return rows.flatMap((row) => [row.source, row.template.source]);
}

function withSourceReferences<TSeed extends ContinuationSeed>(
  seed: TSeed,
  sourceReferences: readonly (SemanticSourceReference | null)[],
): TSeed {
  return {
    ...seed,
    sourceReferences,
  };
}

function diagnosticValueRows(value: unknown): readonly (SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow)[] {
  if (value == null || typeof value !== 'object' || !('rows' in value) || !Array.isArray(value.rows)) {
    return [];
  }
  return value.rows.filter((row): row is SemanticAppDiagnosticRow | SemanticAppDiagnosticSummaryRow =>
    row != null
    && typeof row === 'object'
    && 'relatedQueryKind' in row
    && typeof row.relatedQueryKind === 'string'
  );
}

function templateDiagnosticValueRows(value: unknown): readonly SemanticTemplateDiagnosticRow[] {
  if (value == null || typeof value !== 'object' || !('rows' in value) || !Array.isArray(value.rows)) {
    return [];
  }
  return value.rows.filter((row): row is SemanticTemplateDiagnosticRow =>
    row != null
    && typeof row === 'object'
    && 'source' in row
    && 'template' in row
    && row.template != null
    && typeof row.template === 'object'
    && 'source' in row.template
  );
}

function publicAppQueryBase(query: SemanticAppQuery): SemanticAppQuery {
  return semanticAppQueryCatalogShape(query);
}
