import { createHash } from 'node:crypto';
import { SourceFileRole } from '../kernel/address.js';
import { externalizeSourceFileRole } from '../kernel/source-classification.js';
import type { ProjectBootFrame } from '../boot/frames.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import { canonicalTypeSystemPath, canonicalTypeSystemSourcePath } from '../type-system/source-file-path.js';
import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import { DiIssueSubjectKind } from '../di/di-issue.js';
import { SemanticAppAnalysisDepth, semanticAppAnalysisDepthSatisfies } from '../configuration/app-analysis.js';
import { SemanticRuntimeAnswerCoverage } from './contracts.js';
import type {
  SemanticAppDiagnosticPhase,
  SemanticAppDiagnosticRow,
  SemanticAppDiagnosticSummaryRow,
  SemanticAnalysisLimitationRow,
  SemanticAppQuery,
  SemanticAppQueryKind,
  SemanticConfigurationIssueRow,
  SemanticDiIssueRow,
  SemanticDiagnosticOmission,
  SemanticDiagnosticTemplateScope,
  SemanticDialogIssueRow,
  SemanticEvaluationIssueRow,
  SemanticFetchClientIssueRow,
  SemanticObservationIssueRow,
  SemanticResourceIssueRow,
  SemanticRouterIssueRow,
  SemanticRouteRecognizerIssueRow,
  SemanticRuntimeAnswer,
  SemanticStateIssueRow,
  SemanticTemplateDiagnosticRow,
  SemanticTypeScriptDiagnosticRow,
  SemanticValidationIssueRow,
} from './contracts.js';
import {
  semanticSourceReferenceMatchesFilePath,
  type SemanticSourceReference,
} from './source-reference.js';

export type TemplateDiagnosticOmission = Exclude<SemanticDiagnosticOmission, 'binding-observation'>;

// Boot facts are immutable within the captured project. Reuse their digest
// across file checks without retaining the project or any diagnostic rows.
const policyRevisions = new WeakMap<ProjectBootFrame, string>();

function diagnosticPolicyRevision(project: ProjectBootFrame): string {
  const cached = policyRevisions.get(project);
  if (cached != null) return cached;

  // The boot revision includes exact file reads, store handles and source
  // offsets. For comparison use the resulting settings and memberships instead.
  const compiler = project.compilerOptions;
  const hash = createHash('sha256').update(JSON.stringify([
    canonicalTypeSystemPath(project.rootDir), project.projectKey,
    project.authoredSources.excludedRootDirs.map(canonicalTypeSystemPath).sort(),
    project.projectConfiguration.effectiveFindingPolicies.map(rule => [rule.ruleId, rule.disposition]),
    compiler.configFilePath, compiler.options, compiler.configuredProjects,
  ]));
  const files = project.sourceFiles.map(source =>
    JSON.stringify([canonicalTypeSystemSourcePath(source.path), source.role, source.language]));
  for (const file of files.sort()) hash.update(file);
  const revision = hash.digest('base64url');
  policyRevisions.set(project, revision);
  return revision;
}

export function diagnosticComparisonScopeRevision(
  project: ProjectBootFrame,
  framework: SemanticFrameworkSelection,
  projection: SemanticAppQuery['diagnosticProjection'],
): string {
  // Active interpretation, not the observations at edited sites or the
  // generation-local root handles used to decide compiler-world reuse.
  return createHash('sha256').update(JSON.stringify([
    diagnosticPolicyRevision(project), projection ?? 'type-projection',
    framework.profile, framework.revision, framework.rules.map(rule => [rule.id, rule.state]),
  ])).digest('base64url');
}

export function appDiagnosticTotals(rows: readonly SemanticAppDiagnosticRow[]) {
  const severity: Record<string, number> = {};
  const domain: Record<string, number> = {};
  for (const row of rows) {
    severity[row.severity] = (severity[row.severity] ?? 0) + 1;
    domain[row.diagnosticDomain] = (domain[row.diagnosticDomain] ?? 0) + 1;
  }
  return { severity, domain };
}

export function diagnosticTemplateScopeText(scope: SemanticDiagnosticTemplateScope): string {
  const startup = scope.blockedStartup;
  const summary = templateRepresentationText(scope);
  return !startup ? summary : summary + `\nAurelia startup is uncertain at ${JSON.stringify(startup.path)}@${startup.start}..${startup.end}.`
    + ' A register spread could not be resolved. Check that registration and inspect the component separately.';
}

function templateRepresentationText(scope: SemanticDiagnosticTemplateScope): string {
  const { candidateFiles, representedCandidates, representedFiles, sharedFiles } = scope;
  const resources = `${scope.appResources} app, ${scope.authoringResources} authoring`;
  const shared = sharedFiles ? ` ${sharedFiles} file(s) have shared template owners.` : '';
  if (scope.request !== 'project') {
    if (representedFiles === 0) {
      return scope.request === 'template-file'
        ? 'Templates: no compiled template resource matched this file. Template checking is not established.'
        : 'Templates: unknown. No compiled template resource matched this file. Other diagnostics may still apply.';
    }
    const qualifier = scope.representation === 'partial' ? 'partial. ' : '';
    return `Templates: ${qualifier}Compiled resources for this file: ${resources}.${shared}`;
  }
  const unmapped = scope.unattributedResources ? ` ${scope.unattributedResources} resource(s) lack an exact file.` : '';
  const matched = representedFiles === 0
    ? 'no file matched a compiled resource'
    : `${representedFiles} file(s) matched compiled resources`;
  const summary = `Templates: ${scope.representation}; ${matched} (${resources}); ${representedCandidates}/${candidateFiles} template candidates represented.${shared}${unmapped}`;
  const missing = candidateFiles - representedCandidates;
  if (!missing) return summary;
  const paths = scope.unrepresentedExamples.map(path => JSON.stringify(path)).filter(path => path.length <= 160);
  const examples = paths.length ? `${paths.length} of ${missing}: ${paths.join(', ')}` : `${missing}; see unrepresentedExamples`;
  return `${summary}\nUnmatched candidates to inspect (not diagnostics), ${examples}.`;
}

const completeDiagnostics = {
  coverage: SemanticRuntimeAnswerCoverage.Complete, diagnosticOmissions: undefined, notice: null,
} as const;

/** Template coverage has a primary cause. A missing observation tier is
 * independent and can coexist with it. Only pass depth when that tier was requested. */
export function diagnosticScope(template: TemplateDiagnosticOmission | null, depth?: SemanticAppAnalysisDepth) {
  const shallow = depth != null && !semanticAppAnalysisDepthSatisfies(depth, SemanticAppAnalysisDepth.BindingObservation);
  if (!template && !shallow) return completeDiagnostics;
  const diagnosticOmissions: SemanticDiagnosticOmission[] = [];
  if (template) diagnosticOmissions.push(template);
  if (shallow) diagnosticOmissions.push('binding-observation');
  const coverage = template === 'source-discovery' || template === 'authoring-template-limit'
    ? SemanticRuntimeAnswerCoverage.Truncated
    : SemanticRuntimeAnswerCoverage.Open;
  const notice = diagnosticOmissions.map(reason => diagnosticOmissionNotice(reason, depth)).join(' ');
  return { coverage, diagnosticOmissions, notice };
}

export function diagnosticOmissionNotice(
  reason: SemanticDiagnosticOmission, depth?: SemanticRuntimeAnswer<unknown>['analysisDepth'],
): string {
  switch (reason) {
    case 'source-discovery':
      return 'Diagnostic coverage: truncated. Source discovery stopped before checking the entire project.';
    case 'authoring-template-limit':
      return 'Diagnostic coverage: truncated. The authoring template limit left at least one selected owner unchecked. Recheck without authoringTemplateLimit.';
    case 'unresolved-registration':
      return 'Diagnostic coverage: open. Unresolved registrations may hide template diagnostics.';
    case 'binding-observation':
      return 'Binding observation was not checked' + (depth ? ` at analysisDepth='${depth}'` : '')
        + ". Use analysisDepth='binding-observation' to include it.";
  }
}

export function appDiagnosticRows(
  project: ProjectBootFrame,
  query: SemanticAppQuery,
  typeScriptRows: readonly SemanticTypeScriptDiagnosticRow[],
  evaluationRows: readonly SemanticEvaluationIssueRow[],
  configurationRows: readonly SemanticConfigurationIssueRow[],
  diRows: readonly SemanticDiIssueRow[],
  observationRows: readonly SemanticObservationIssueRow[],
  templateRows: readonly SemanticTemplateDiagnosticRow[],
  frameworkRows: readonly SemanticAppDiagnosticRow[],
  resourceRows: readonly SemanticResourceIssueRow[],
  stateRows: readonly SemanticStateIssueRow[],
  validationRows: readonly SemanticValidationIssueRow[],
  fetchClientRows: readonly SemanticFetchClientIssueRow[],
  dialogRows: readonly SemanticDialogIssueRow[],
  routerRows: readonly SemanticRouterIssueRow[],
  routeRows: readonly SemanticRouteRecognizerIssueRow[],
  analysisLimitationRows: readonly SemanticAnalysisLimitationRow[],
): readonly SemanticAppDiagnosticRow[] {
  const projectKey = project.projectKey;
  const sourceFilePath = query.sourceFile?.filePath ?? null;
  return [
    ...typeScriptRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => typeScriptAppDiagnosticRow(row)),
    ...evaluationRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(evaluationAppDiagnosticRow(row), project)),
    ...configurationRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(configurationAppDiagnosticRow(row), project)),
    ...diRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(diAppDiagnosticRow(row), project)),
    ...observationRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(observationAppDiagnosticRow(row), project)),
    ...templateRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .filter(templateDiagnosticContributesToAppDiagnostics)
      .map((row) => appDiagnosticRowWithSourceRole(templateAppDiagnosticRow(projectKey, row), project)),
    ...frameworkRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(row, project)),
    ...resourceRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(resourceAppDiagnosticRow(row), project)),
    ...stateRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(stateAppDiagnosticRow(row), project)),
    ...validationRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(validationAppDiagnosticRow(row), project)),
    ...fetchClientRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(fetchClientAppDiagnosticRow(row), project)),
    ...dialogRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(dialogAppDiagnosticRow(row), project)),
    ...routerRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(routerAppDiagnosticRow(row), project)),
    ...routeRows
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(routeAppDiagnosticRow(row), project)),
    ...analysisLimitationRows
      .filter((row) => row.effectivePolicy.disposition !== 'off')
      .filter((row) => diagnosticSourceMatches(row.source, sourceFilePath))
      .map((row) => appDiagnosticRowWithSourceRole(
        analysisLimitationAppDiagnosticRow(projectKey, row),
        project,
      )),
  ].sort((left, right) =>
    `${left.source?.path ?? ''}:${left.source?.start ?? 0}:${left.diagnosticDomain}:${left.diagnosticKind}`
      .localeCompare(`${right.source?.path ?? ''}:${right.source?.start ?? 0}:${right.diagnosticDomain}:${right.diagnosticKind}`)
      );
}

function analysisLimitationAppDiagnosticRow(
  projectKey: string,
  row: SemanticAnalysisLimitationRow,
): SemanticAppDiagnosticRow {
  if (row.effectivePolicy.disposition === 'off') {
    throw new Error(`Suppressed analysis limitation '${row.findingKey}' cannot enter app diagnostics.`);
  }
  return {
    projectKey,
    diagnosticDomain: 'analysis',
    phase: null,
    diagnosticKind: row.ruleId,
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    frameworkRawErrorAuthority: null,
    severity: row.effectivePolicy.disposition,
    summary: `${row.title}. ${row.explanation} ${row.action}`,
    missingInput: null,
    missingInputs: [],
    source: row.source,
    subject: null,
    diagnosticIdentityHandle: null,
    relatedInformation: [],
    suggestion: null,
    sourceRole: null,
    relatedQueryKind: 'analysis-limitations' satisfies `${SemanticAppQueryKind}`,
  };
}

export function appDiagnosticSummaryRows(
  rows: readonly SemanticAppDiagnosticRow[],
): readonly SemanticAppDiagnosticSummaryRow[] {
  const clusters = new Map<string, DiagnosticSummaryCluster>();
  for (const row of rows) {
    const key = diagnosticSummaryKey(row);
    let cluster = clusters.get(key);
    if (cluster == null) {
      cluster = {
        diagnosticDomain: row.diagnosticDomain,
        diagnosticKind: row.diagnosticKind,
        diagnosticAuthority: row.diagnosticAuthority,
        frameworkErrorCode: row.frameworkErrorCode,
        severity: row.severity,
        relatedQueryKind: row.relatedQueryKind,
        count: 0,
        sourceFiles: new Set<string>(),
        sourceRoles: new Map<string, number>(),
        sampleSummary: row.summary,
        sampleSources: [],
      };
      clusters.set(key, cluster);
    }
    cluster.count += 1;
    if (row.source?.path != null) {
      cluster.sourceFiles.add(row.source.path);
    }
    if (row.sourceRole != null) {
      cluster.sourceRoles.set(row.sourceRole, (cluster.sourceRoles.get(row.sourceRole) ?? 0) + 1);
    }
    if (row.source != null && cluster.sampleSources.length < 3 && !cluster.sampleSources.some((source) => source.label === row.source?.label)) {
      if (cluster.sampleSources.length === 0) cluster.sampleSummary = row.summary;
      cluster.sampleSources.push(row.source);
    }
  }
  return [...clusters.values()]
    .map((cluster): SemanticAppDiagnosticSummaryRow => ({
      diagnosticDomain: cluster.diagnosticDomain,
      diagnosticKind: cluster.diagnosticKind,
      diagnosticAuthority: cluster.diagnosticAuthority,
      frameworkErrorCode: cluster.frameworkErrorCode,
      severity: cluster.severity,
      relatedQueryKind: cluster.relatedQueryKind,
      count: cluster.count,
      sourceFileCount: cluster.sourceFiles.size,
      sourceRoles: appDiagnosticSourceRoleCounts(cluster.sourceRoles),
      sampleSummary: cluster.sampleSummary,
      sampleSources: cluster.sampleSources,
    }))
    .sort((left, right) =>
      right.count - left.count
      || left.diagnosticDomain.localeCompare(right.diagnosticDomain)
      || left.diagnosticKind.localeCompare(right.diagnosticKind)
      || left.severity.localeCompare(right.severity)
      || (left.frameworkErrorCode ?? '').localeCompare(right.frameworkErrorCode ?? '')
    );
}

interface DiagnosticSummaryCluster {
  readonly diagnosticDomain: SemanticAppDiagnosticRow['diagnosticDomain'];
  readonly diagnosticKind: SemanticAppDiagnosticRow['diagnosticKind'];
  readonly diagnosticAuthority: SemanticAppDiagnosticRow['diagnosticAuthority'];
  readonly frameworkErrorCode: string | null;
  readonly severity: SemanticAppDiagnosticRow['severity'];
  readonly relatedQueryKind: SemanticAppQueryKind | `${SemanticAppQueryKind}`;
  count: number;
  readonly sourceFiles: Set<string>;
  readonly sourceRoles: Map<string, number>;
  sampleSummary: string;
  readonly sampleSources: SemanticSourceReference[];
}

function diagnosticSummaryKey(row: SemanticAppDiagnosticRow): string {
  return [
    row.diagnosticDomain,
    row.diagnosticKind,
    row.diagnosticAuthority,
    row.frameworkErrorCode ?? 'none',
    row.severity,
    row.relatedQueryKind,
  ].join('\0');
}

/** Shared admission boundary for template facts entering app-level diagnostic presentation. */
export function templateDiagnosticContributesToAppDiagnostics(
  row: SemanticTemplateDiagnosticRow,
): boolean {
  return row.diagnosticKind !== 'router-framework-error';
}

function typeScriptAppDiagnosticRow(
  row: SemanticTypeScriptDiagnosticRow,
): SemanticAppDiagnosticRow {
  return {
    projectKey: row.projectKey,
    diagnosticDomain: 'typescript',
    phase: row.phase,
    diagnosticKind: row.diagnosticKind,
    diagnosticAuthority: 'typescript',
    typeScriptDiagnosticCode: row.code,
    frameworkErrorCode: null,
    frameworkRawErrorAuthority: null,
    severity: row.severity,
    summary: row.message,
    missingInput: null,
    missingInputs: [],
    source: row.source,
    subject: null,
    diagnosticIdentityHandle: null,
    relatedInformation: row.relatedInformation.map((related) => ({
      code: `TS${related.code}`,
      message: related.message,
      source: related.source,
      sourceRole: related.sourceRole,
    })),
    suggestion: null,
    sourceRole: row.sourceRole,
    relatedQueryKind: 'typescript-diagnostics' satisfies `${SemanticAppQueryKind}`,
  };
}

function appDiagnosticSourceRoleCounts(
  roles: ReadonlyMap<string, number>,
): SemanticAppDiagnosticSummaryRow['sourceRoles'] {
  return [...roles.entries()]
    .map(([role, count]) => ({ role, count }))
    .sort((left, right) => right.count - left.count || left.role.localeCompare(right.role));
}

function appDiagnosticRowWithSourceRole(
  row: SemanticAppDiagnosticRow,
  project: ProjectBootFrame,
): SemanticAppDiagnosticRow {
  if (row.sourceRole != null) {
    return row;
  }
  const sourceRole = sourceRoleForDiagnosticReference(project, row.source);
  return sourceRole == null ? row : { ...row, sourceRole };
}

function sourceRoleForDiagnosticReference(
  project: ProjectBootFrame,
  source: SemanticSourceReference | null,
): SemanticAppDiagnosticRow['sourceRole'] {
  if (source == null) {
    return null;
  }
  if (source.sourceWorkspaceKey != null && source.sourceWorkspaceKey !== project.projectKey) {
    return externalizeSourceFileRole(source.sourceFileRole ?? SourceFileRole.Unknown);
  }
  if (
    source.sourceFileRole === SourceFileRole.ExternalSource
    || source.sourceFileRole === SourceFileRole.Generated
  ) {
    return source.sourceFileRole;
  }
  const hostPath = semanticSourceReferenceHostPath(project.workspaceRootDir, source);
  if (hostPath != null) {
    const admission = project.sourceOwnership.admissionForHostPath(hostPath);
    if (admission != null) return admission.role;
  }
  if (source.sourceFileRole != null) {
    return source.sourceFileRole;
  }
  return sourceRoleForDiagnosticReference(project, source.anchor ?? null);
}

type AppDiagnosticHandles = NonNullable<SemanticAppDiagnosticRow['handles']>;

interface OwnedIssueDiagnosticRow {
  readonly projectKey: string;
  readonly phase: SemanticAppDiagnosticPhase;
  readonly issueKind: SemanticAppDiagnosticRow['diagnosticKind'];
  readonly diagnosticAuthority: SemanticAppDiagnosticRow['diagnosticAuthority'];
  readonly frameworkErrorCode: string | null;
  readonly severity: SemanticAppDiagnosticRow['severity'];
  readonly message: string;
  readonly source: SemanticSourceReference | null;
  readonly handles?: {
    readonly productHandle: AppDiagnosticHandles['productHandle'];
    readonly identityHandle: AppDiagnosticHandles['identityHandle'];
    readonly sourceAddressHandle: AppDiagnosticHandles['sourceAddressHandle'];
  };
}

interface OwnedIssueDiagnosticFacets {
  readonly frameworkRawErrorAuthority?: string | null;
  readonly missingInput?: string | null;
  readonly missingInputs?: readonly string[];
  readonly subject?: SemanticAppDiagnosticRow['subject'];
  readonly relatedInformation?: SemanticAppDiagnosticRow['relatedInformation'];
  readonly suggestion?: SemanticAppDiagnosticRow['suggestion'];
  readonly ownerIdentityHandle?: AppDiagnosticHandles['ownerIdentityHandle'];
  readonly relatedSourceAddressHandles?: AppDiagnosticHandles['relatedSourceAddressHandles'];
}

function ownedIssueAppDiagnosticRow(
  row: OwnedIssueDiagnosticRow,
  diagnosticDomain: SemanticAppDiagnosticRow['diagnosticDomain'],
  relatedQueryKind: SemanticAppQueryKind | `${SemanticAppQueryKind}`,
  facets: OwnedIssueDiagnosticFacets = {},
): SemanticAppDiagnosticRow {
  return {
    projectKey: row.projectKey,
    diagnosticDomain,
    phase: row.phase,
    diagnosticKind: row.issueKind,
    diagnosticAuthority: row.diagnosticAuthority,
    frameworkErrorCode: row.frameworkErrorCode,
    frameworkRawErrorAuthority: facets.frameworkRawErrorAuthority ?? null,
    severity: row.severity,
    summary: row.message,
    missingInput: facets.missingInput ?? null,
    missingInputs: facets.missingInputs ?? [],
    source: row.source,
    subject: facets.subject ?? null,
    diagnosticIdentityHandle: null,
    relatedInformation: facets.relatedInformation ?? [],
    suggestion: facets.suggestion ?? null,
    sourceRole: null,
    relatedQueryKind,
    ...appDiagnosticHandles(
      row.handles,
      facets.ownerIdentityHandle ?? null,
      facets.relatedSourceAddressHandles ?? [],
    ),
  };
}

function appDiagnosticHandles(
  handles: OwnedIssueDiagnosticRow['handles'],
  ownerIdentityHandle: AppDiagnosticHandles['ownerIdentityHandle'],
  relatedSourceAddressHandles: AppDiagnosticHandles['relatedSourceAddressHandles'],
  overlayOrigin: Pick<AppDiagnosticHandles, 'overlayOriginKey' | 'overlayFileName' | 'overlaySegmentLabel'> | null = null,
): { readonly handles?: AppDiagnosticHandles } {
  if (handles == null) {
    return {};
  }
  return {
    handles: {
      productHandle: handles.productHandle,
      identityHandle: handles.identityHandle,
      ownerIdentityHandle,
      sourceAddressHandle: handles.sourceAddressHandle,
      relatedSourceAddressHandles,
      templateSourceAddressHandle: null,
      resourceDefinitionProductHandle: null,
      overlayOriginKey: overlayOrigin?.overlayOriginKey ?? null,
      overlayFileName: overlayOrigin?.overlayFileName ?? null,
      overlaySegmentLabel: overlayOrigin?.overlaySegmentLabel ?? null,
    },
  };
}

function evaluationAppDiagnosticRow(
  row: SemanticEvaluationIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'evaluation', 'evaluation-issues', {
    frameworkRawErrorAuthority: row.frameworkRawErrorAuthority,
    subject: {
      subjectKind: row.subjectKind,
      subjectName: null,
      source: row.source,
    },
  });
}

function configurationAppDiagnosticRow(
  row: SemanticConfigurationIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'configuration', 'configuration-issues');
}

function diAppDiagnosticRow(
  row: SemanticDiIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'di', 'di-issues', {
    subject: {
      subjectKind: row.subjectKind,
      subjectName: diDiagnosticSubjectName(row),
      source: row.source,
    },
  });
}

function diDiagnosticSubjectName(
  row: SemanticDiIssueRow,
): string | null {
  switch (row.subjectKind) {
    case DiIssueSubjectKind.ResourceSlot:
      return row.resourceKey;
    case DiIssueSubjectKind.ResolveCall:
      return row.resolveCall?.keyExpressionText ?? null;
    case DiIssueSubjectKind.InjectDecorator:
      return row.injectDecorator?.targetName ?? null;
    case DiIssueSubjectKind.ContainerApiCall:
      return row.containerApiCall?.wrappedKeyName
        ?? row.containerApiCall?.keyExpressionText
        ?? null;
    case DiIssueSubjectKind.DependencyCycle:
      return row.dependencyCycle?.entryKeyName ?? null;
    case DiIssueSubjectKind.RegistrationCascade:
      return null;
  }
  return null;
}

function observationAppDiagnosticRow(
  row: SemanticObservationIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'observation', 'observation-issues', {
    subject: row.subjectName == null
      ? null
      : {
        subjectKind: 'observation-member',
        subjectName: row.subjectName,
        source: row.source,
      },
    suggestion: row.suggestion,
    relatedInformation: row.relatedInformation,
    relatedSourceAddressHandles: row.handles?.relatedSourceAddressHandles ?? [],
  });
}

/** Shared normalization of one admitted template diagnostic into the app presentation vocabulary. */
export function templateAppDiagnosticRow(
  projectKey: string,
  row: SemanticTemplateDiagnosticRow,
): SemanticAppDiagnosticRow {
  return {
    projectKey,
    diagnosticDomain: 'template',
    phase: row.phase,
    diagnosticKind: row.diagnosticKind,
    diagnosticAuthority: row.diagnosticAuthority,
    ...(row.typeScriptDiagnosticCode == null
      ? {}
      : { typeScriptDiagnosticCode: row.typeScriptDiagnosticCode }),
    frameworkErrorCode: row.frameworkErrorCode,
    frameworkRawErrorAuthority: null,
    severity: row.severity,
    summary: row.summary,
    missingInput: row.missingInput,
    missingInputs: row.missingInputs,
    source: row.source,
    subject: row.subject ?? null,
    diagnosticIdentityHandle: row.diagnosticIdentityHandle,
    ...(row.diagnosticRelations == null ? {} : { diagnosticRelations: row.diagnosticRelations }),
    relatedInformation: row.relatedInformation ?? [],
    suggestion: row.suggestion,
    sourceRole: null,
    relatedQueryKind: 'template-diagnostics' satisfies `${SemanticAppQueryKind}`,
    ...appDiagnosticHandles(
      row.handles == null
        ? undefined
        : {
          productHandle: row.handles.semanticProductHandle,
          identityHandle: row.handles.semanticIdentityHandle,
          sourceAddressHandle: row.handles.sourceAddressHandle,
        },
      null,
      [],
      {
        overlayOriginKey: row.handles?.overlayOriginKey ?? null,
        overlayFileName: row.handles?.overlayFileName ?? null,
        overlaySegmentLabel: row.handles?.overlaySegmentLabel ?? null,
      },
    ),
  };
}

function resourceAppDiagnosticRow(
  row: SemanticResourceIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'resource', 'resource-issues', {
    subject: row.resource.resourceKind == null
      ? null
      : {
        subjectKind: row.resource.resourceKind,
        subjectName: row.resource.name ?? row.resource.key,
        source: row.source ?? row.resource.source,
      },
    relatedInformation: row.relatedInformation,
    ownerIdentityHandle: row.handles?.ownerDefinitionIdentityHandle ?? null,
    relatedSourceAddressHandles: row.handles?.relatedSourceAddressHandles ?? [],
  });
}

function stateAppDiagnosticRow(
  row: SemanticStateIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'state', 'state-issues', {
    frameworkRawErrorAuthority: row.frameworkRawErrorAuthority,
    ownerIdentityHandle: row.handles?.ownerIdentityHandle ?? null,
  });
}

function validationAppDiagnosticRow(
  row: SemanticValidationIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'validation', 'validation-issues', {
    ownerIdentityHandle: row.handles?.ownerIdentityHandle ?? null,
  });
}

function fetchClientAppDiagnosticRow(
  row: SemanticFetchClientIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'fetch-client', 'fetch-client-issues', {
    ownerIdentityHandle: row.handles?.ownerIdentityHandle ?? null,
  });
}

function dialogAppDiagnosticRow(
  row: SemanticDialogIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'dialog', 'dialog-issues', {
    ownerIdentityHandle: row.handles?.ownerIdentityHandle ?? null,
  });
}

export function routerAppDiagnosticRow(
  row: SemanticRouterIssueRow,
): SemanticAppDiagnosticRow {
  return ownedIssueAppDiagnosticRow(row, 'router', 'router-issues', {
    missingInput: row.missingInput,
    missingInputs: row.missingInputs,
    suggestion: row.suggestion,
    relatedInformation: row.relatedInformation,
    relatedSourceAddressHandles: row.handles?.relatedSourceAddressHandles ?? [],
  });
}

function routeAppDiagnosticRow(
  row: SemanticRouteRecognizerIssueRow,
): SemanticAppDiagnosticRow {
  return {
    projectKey: row.projectKey,
    diagnosticDomain: 'route-recognizer',
    phase: null,
    diagnosticKind: row.issueKind,
    diagnosticAuthority: row.diagnosticAuthority,
    frameworkErrorCode: row.frameworkErrorCode,
    frameworkRawErrorAuthority: row.frameworkRawErrorAuthority,
    severity: 'error',
    summary: row.message,
    missingInput: null,
    missingInputs: [],
    source: row.source,
    subject: null,
    diagnosticIdentityHandle: null,
    relatedInformation: [],
    suggestion: null,
    sourceRole: null,
    relatedQueryKind: 'route-recognizer-issues' satisfies `${SemanticAppQueryKind}`,
    ...appDiagnosticHandles(row.handles, null, []),
  };
}

function diagnosticSourceMatches(
  source: SemanticSourceReference | null,
  filePath: string | null,
): boolean {
  return filePath == null
    || diagnosticSourceReferenceMatches(source, filePath);
}

function diagnosticSourceReferenceMatches(
  source: SemanticSourceReference | null,
  filePath: string,
): boolean {
  return semanticSourceReferenceMatchesFilePath(source, filePath);
}
