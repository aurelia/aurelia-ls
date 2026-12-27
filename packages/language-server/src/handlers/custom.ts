/**
 * Custom Aurelia request handlers for VS Code-facing semantic-runtime facades.
 *
 * Query handlers preserve semantic-runtime answer evidence. The shared LSP
 * request boundary keeps cancellation, staleness, and operational failure
 * distinct from normal semantic absence and refusal.
 */
import { prepareTemplateEmbeddedLanguageRegions } from "@aurelia-ls/semantic-runtime/embedded-languages";
import { validateEmbeddedLanguages } from "../embedded-validation.js";
import { aureliaWorkspaceEditContentRevision } from "../protocol.js";
import {
  ErrorCodes,
  LSPErrorCodes,
  ResponseError,
  type CancellationToken,
  type Position,
  type Range,
} from "vscode-languageserver/node";
import {
  canonicalTypeSystemPath,
  frameworkRegistrationCapabilityFromString,
  isSemanticApplicationEntrypointSelectionRequiredError,
  SemanticRuntimeAnswerSelection,
  SemanticRuntimeAnswerResult,
  type SemanticRuntimeAnswer,
  semanticTemplateDocumentOwnershipOwnsSource,
  type SemanticProjectCandidateSummary,
  type SemanticTemplateDocumentOwnershipResult,
} from "@aurelia-ls/semantic-runtime";
import type { ServerContext } from "../context.js";
import type {
  AnalysisLimitationsParams,
  AnalysisLimitationsResponse,
  AppProjectSelectionKind,
  AureliaServerRequests,
  AureliaSupportSnapshotParams,
  AureliaSupportSnapshotResponse,
  AttributeInterpretationExplanationParams,
  AttributeInterpretationExplanationResponse,
  BindingUncertaintyExplanationParams,
  BindingUncertaintyExplanationResponse,
  DocumentUriParams,
  FrameworkCapabilityExplanationParams,
  FrameworkCapabilityExplanationResponse,
  RelatedFilesResponse,
  RelatedFileSourcesResponse,
  RenameCandidateLocation,
  RenameFromTsParams,
  RenameFromTsResponse,
  ResourceInventoryParams,
  ResourceInventoryResponse,
  ResourceAvailabilityExplanationParams,
  ResourceAvailabilityExplanationResponse,
  SourceOwnershipParams,
  SourceOwnershipResponse,
  TemplateResourceAvailabilityParams,
  TemplateResourceAvailabilityResponse,
  WorkspaceStatusResponse,
  WorkspaceStatusParams,
} from "../protocol.js";
import { createLanguageServerSupportSnapshot } from "../support-snapshot.js";
import { handleBuildProfile } from "./build-profile.js";
import { handleFrameworkReport } from "./framework-report.js";
import { handleNavigationContext } from "./navigation-context.js";
import { inspectBinding } from "./inspect-binding.js";
import { handleActiveFileCheck } from "./diagnostics.js";
import { handleRouterMigration, handleRouterMigrationSites } from "./router-migration.js";
import { handleRouterProjects } from "./router-projects.js";
import { handleRouterMigrationEdit } from "./router-migration-edit.js";
import { editInputProblem, renameRefusalEvidence, renameTargetProblem } from "./rename-targets.js";
import {
  AppProjectSelection,
  AureliaProtocolRequest,
  attributeInterpretationExplanationRefusal,
  bindingUncertaintyExplanationRefusal,
  frameworkCapabilityExplanationRefusal,
  resourceAvailabilityExplanationRefusal,
} from "../protocol.js";
import {
  comparePositions,
  explanationContainsPosition,
  mapExplanationAnswer,
  type ExplanationMappingContext,
} from "../mapping/explanation.js";
import {
  mapAttributeInterpretationExplanation,
  mapAttributeInterpretationExplanationContender,
} from "../mapping/attribute-interpretation-explanation.js";
import {
  mapBindingUncertaintyExplanation,
  mapBindingUncertaintyExplanationContender,
} from "../mapping/binding-uncertainty-explanation.js";
import {
  mapFrameworkCapabilityExplanation,
  mapFrameworkCapabilityExplanationContender,
} from "../mapping/framework-capability-explanation.js";
import {
  mapResourceAvailabilityExplanation,
  mapResourceAvailabilityExplanationContender,
} from "../mapping/resource-availability-explanation.js";
import {
  mapAnalysisLimitationEffectivePolicy,
  mapAnalysisLimitationItem,
} from "../mapping/analysis-limitations.js";
import {
  mapGuardedNativeRename,
  mapSemanticRuntimeTemplateRenameCandidates,
  mapSemanticRuntimeTemplatePrepareRename,
  mapSemanticRuntimeTemplateRenameEdit,
} from "../mapping/lsp-types.js";
import {
  mapResourceInventoryItem,
  mapResourceProject,
  mapRuntimeAnswer,
  mapTemplateResourceAvailabilityItem,
  mapTemplateResourceScopeCandidate,
} from "../mapping/resource-discovery.js";
import { createHash } from "node:crypto";
import { relatedFileCandidates, relatedFileSourceUris } from "../mapping/related-files.js";
import {
  semanticSourceReferenceFilePath,
} from "../mapping/source-locations.js";
import {
  readRequestedDocument,
  runSemanticRuntimeDocumentRequest,
  runSemanticRuntimeRequest,
  type SemanticRuntimeDocumentAdmissionFailure,
} from "./request-guard.js";
import {
  isSemanticRuntimeLspRequestAborted,
  type SemanticRuntimeLspOperation,
} from "../runtime/semantic-runtime-session.js";

export type {
  AnalysisLimitationsParams,
  AnalysisLimitationsResponse,
  AttributeInterpretationExplanationParams,
  AttributeInterpretationExplanationResponse,
  BindingUncertaintyExplanationParams,
  BindingUncertaintyExplanationResponse,
  FrameworkCapabilityExplanationParams,
  FrameworkCapabilityExplanationResponse,
  RenameFromTsParams,
  RenameFromTsResponse,
  ResourceInventoryParams,
  ResourceInventoryResponse,
  ResourceAvailabilityExplanationParams,
  ResourceAvailabilityExplanationResponse,
  SourceOwnershipParams,
  SourceOwnershipResponse,
  TemplateResourceAvailabilityParams,
  TemplateResourceAvailabilityResponse,
} from "../protocol.js";

export function handleSupportSnapshot(
  ctx: ServerContext,
  params: AureliaSupportSnapshotParams,
  token?: CancellationToken,
): AureliaSupportSnapshotResponse {
  try {
    if (supportSnapshotCancelled(token)) {
      throw new ResponseError(LSPErrorCodes.RequestCancelled, "Aurelia support snapshot was cancelled.");
    }
    const snapshot = createLanguageServerSupportSnapshot(ctx, params);
    if (supportSnapshotCancelled(token)) {
      throw new ResponseError(LSPErrorCodes.RequestCancelled, "Aurelia support snapshot was cancelled.");
    }
    return snapshot;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new ResponseError(ErrorCodes.InvalidParams, error.message);
    }
    throw error;
  }
}

function supportSnapshotCancelled(token: CancellationToken | undefined): boolean {
  return token?.isCancellationRequested === true;
}

type ExplanationSeed =
  | AttributeInterpretationExplanationParams
  | BindingUncertaintyExplanationParams
  | FrameworkCapabilityExplanationParams
  | ResourceAvailabilityExplanationParams;

type ExplanationQueryResult<Explanation, Contender> = {
  readonly projectKey: string;
  readonly explanation: Explanation | null;
  readonly contenders: readonly Contender[];
};

type CommonExplanationRefusal =
  | "documentUnavailable"
  | "documentVersionMismatch"
  | "semanticAnswerUnavailable"
  | "subjectAbsent"
  | "subjectAmbiguous"
  | "subjectMismatch";

function refusedExplanation<Refusal, Contender = never>(
  fingerprint: string,
  documentVersion: number | null,
  refusal: Refusal,
  answer: ReturnType<typeof mapExplanationAnswer> | null = null,
  contenders: readonly Contender[] = [],
) {
  return {
    fingerprint,
    documentVersion,
    answer,
    result: { status: "refused", refusal, contenders },
  } as const;
}

function unauthoredExplanation<Refusal>(
  params: ExplanationSeed,
  refusal: (kind: "sourceNotAuthored") => Refusal,
) {
  return (operation: SemanticRuntimeLspOperation) => refusedExplanation(
    operation.generation.fingerprint,
    operation.documents.openDocument(params.uri)?.version ?? null,
    refusal("sourceNotAuthored"),
  );
}

/**
 * Document admission has already run. Re-prove the command's version before
 * querying, retain even a non-answer's envelope, and never choose a contender.
 * Only the individual feature knows which mapped subject the seed names.
 */
async function resolveExplanation<Raw, RawContender, Explanation, Contender, Refusal>(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  params: ExplanationSeed,
  feature: {
    query: (uri: string) =>
      | Promise<SemanticRuntimeAnswer<ExplanationQueryResult<Raw, RawContender>>>
      | { refusal: Refusal };
    refusal: (kind: CommonExplanationRefusal) => Refusal;
    mapExplanation: (row: Raw, context: ExplanationMappingContext) => Explanation;
    mapContender: (row: RawContender, context: ExplanationMappingContext) => Contender;
    checkSubject: (explanation: Explanation, uri: string, value: { readonly projectKey: string }) => Refusal | null;
  },
) {
  const fingerprint = operation.generation.fingerprint;
  const source = readRequestedDocument(ctx, operation, params);
  if (source.status !== "current") {
    return refusedExplanation(fingerprint, source.version,
      feature.refusal(source.status === "unavailable" ? "documentUnavailable" : "documentVersionMismatch"));
  }
  const { document } = source;

  const query = feature.query(document.uri);
  if ("refusal" in query) return refusedExplanation(fingerprint, document.version, query.refusal);
  const raw = await query;
  const mapping: ExplanationMappingContext = {
    documentUris: ctx.documentUris,
    lookupDocument: uri => operation.documents.lookupReadableDocument(uri),
  };
  const answer = mapExplanationAnswer(raw, mapping);
  if (raw.result !== SemanticRuntimeAnswerResult.Answered) {
    return refusedExplanation(fingerprint, document.version, feature.refusal("semanticAnswerUnavailable"), answer);
  }

  const contenders = raw.value.contenders.map(row => feature.mapContender(row, mapping));
  const refuse = (refusal: Refusal) => refusedExplanation(fingerprint, document.version, refusal, answer, contenders);
  if (raw.selection === SemanticRuntimeAnswerSelection.Absent) return refuse(feature.refusal("subjectAbsent"));
  if (raw.selection === SemanticRuntimeAnswerSelection.Ambiguous) return refuse(feature.refusal("subjectAmbiguous"));
  if (raw.selection !== SemanticRuntimeAnswerSelection.Exact || raw.value.explanation == null) {
    return refuse(feature.refusal("subjectMismatch"));
  }
  const explanation = feature.mapExplanation(raw.value.explanation, mapping);
  const mismatch = feature.checkSubject(explanation, document.uri, raw.value);
  if (mismatch != null) return refuse(mismatch);
  return {
    fingerprint,
    documentVersion: document.version,
    answer,
    result: { status: "explained", explanation, contenders },
  } as const;
}

export async function handleAttributeInterpretationExplanation(
  ctx: ServerContext,
  params: AttributeInterpretationExplanationParams,
  operation: SemanticRuntimeLspOperation,
): Promise<AttributeInterpretationExplanationResponse> {
  if (!validExplanationSeed(params) || !cursorAtRangeStart(params)) {
    throw new Error(
      "Attribute interpretation explanation requires an exact document URI, version, attribute-name range, project key, and range-start cursor.",
    );
  }
  return resolveExplanation(ctx, operation, params, {
    query: uri => operation.attributeInterpretationExplanation(params.projectKey, uri, params.position),
    refusal: attributeInterpretationExplanationRefusal,
    mapExplanation: mapAttributeInterpretationExplanation,
    mapContender: mapAttributeInterpretationExplanationContender,
    checkSubject({ subject }, uri, { projectKey }) {
      if (subject.nameSource.state !== "available") {
        return attributeInterpretationExplanationRefusal("subjectSourceUnavailable");
      }
      const { location } = subject.nameSource;
      if (
        projectKey !== params.projectKey
        || subject.projectKey !== params.projectKey
        || !ctx.documentUris.sameDocument(location.uri, uri)
        || !protocolRangesEqual(location.range, params.range)
        || comparePositions(params.position, params.range.start) !== 0
      ) {
        return attributeInterpretationExplanationRefusal("subjectMismatch");
      }
      return null;
    },
  });
}

export async function handleResourceAvailabilityExplanation(
  ctx: ServerContext,
  params: ResourceAvailabilityExplanationParams,
  operation: SemanticRuntimeLspOperation,
): Promise<ResourceAvailabilityExplanationResponse> {
  if (
    !validExplanationSeed(params)
    || !nonemptyString(params.resourceIdentityKey)
    || (params.templateResourceScopeIdentityKey !== undefined && !nonemptyString(params.templateResourceScopeIdentityKey))
  ) {
    throw new Error(
      "Resource availability explanation requires an exact document URI, version, project, resource identity, optional scope identity, and template cursor.",
    );
  }
  return resolveExplanation(ctx, operation, params, {
    query: uri => operation.resourceAvailabilityExplanation(
      params.projectKey,
      uri,
      params.position,
      params.resourceIdentityKey,
      params.templateResourceScopeIdentityKey ?? null,
    ),
    refusal: resourceAvailabilityExplanationRefusal,
    mapExplanation: mapResourceAvailabilityExplanation,
    mapContender: mapResourceAvailabilityExplanationContender,
    checkSubject({ subject }, uri, { projectKey }) {
      if (subject.template.source.state !== "available") {
        return resourceAvailabilityExplanationRefusal("templateSourceUnavailable");
      }
      const { location } = subject.template.source;
      if (
        projectKey !== params.projectKey
        || subject.projectKey !== params.projectKey
        || subject.resource.projectKey !== params.projectKey
        || subject.resourceIdentityKey !== params.resourceIdentityKey
        || subject.resource.identityKey !== params.resourceIdentityKey
        || (
          params.templateResourceScopeIdentityKey != null
          && subject.template.scopeIdentityKey !== params.templateResourceScopeIdentityKey
        )
        || !ctx.documentUris.sameDocument(location.uri, uri)
        || !explanationContainsPosition(location.range, params.position)
      ) {
        return resourceAvailabilityExplanationRefusal("subjectMismatch");
      }
      return null;
    },
  });
}

export async function handleBindingUncertaintyExplanation(
  ctx: ServerContext,
  params: BindingUncertaintyExplanationParams,
  operation: SemanticRuntimeLspOperation,
): Promise<BindingUncertaintyExplanationResponse> {
  if (
    !validExplanationSeed(params)
    || !protocolRangeIsValid(params.range)
    || !explanationContainsPosition(params.range, params.position)
  ) {
    throw new Error(
      "Binding uncertainty explanation requires an exact document URI, version, binding range, project key, and contained cursor.",
    );
  }
  return resolveExplanation(ctx, operation, params, {
    query: uri => operation.bindingUncertaintyExplanation(params.projectKey, uri, params.position),
    refusal: bindingUncertaintyExplanationRefusal,
    mapExplanation: mapBindingUncertaintyExplanation,
    mapContender: mapBindingUncertaintyExplanationContender,
    checkSubject({ subject }, uri, { projectKey }) {
      if (subject.source.state !== "available") {
        return bindingUncertaintyExplanationRefusal("subjectSourceUnavailable");
      }
      const { location } = subject.source;
      if (
        projectKey !== params.projectKey
        || subject.projectKey !== params.projectKey
        || !ctx.documentUris.sameDocument(location.uri, uri)
        || !protocolRangesEqual(location.range, params.range)
        || !explanationContainsPosition(params.range, params.position)
      ) {
        return bindingUncertaintyExplanationRefusal("subjectMismatch");
      }
      return null;
    },
  });
}

export async function handleFrameworkCapabilityExplanation(
  ctx: ServerContext,
  params: FrameworkCapabilityExplanationParams,
  operation: SemanticRuntimeLspOperation,
): Promise<FrameworkCapabilityExplanationResponse> {
  if (!validExplanationSeed(params) || !nonemptyString(params.frameworkCapability) || !cursorAtRangeStart(params)) {
    throw new Error(
      "Framework capability explanation requires an exact document URI, version, diagnostic range, project key, and capability.",
    );
  }
  return resolveExplanation(ctx, operation, params, {
    query(uri) {
      const capability = frameworkRegistrationCapabilityFromString(params.frameworkCapability);
      return capability == null
        ? { refusal: frameworkCapabilityExplanationRefusal("invalidFrameworkCapability") }
        : operation.frameworkCapabilityExplanation(params.projectKey, uri, params.position, capability);
    },
    refusal: frameworkCapabilityExplanationRefusal,
    mapExplanation: mapFrameworkCapabilityExplanation,
    mapContender: mapFrameworkCapabilityExplanationContender,
    checkSubject({ subject }, uri) {
      if (subject.source.state !== "available") {
        return frameworkCapabilityExplanationRefusal("subjectSourceUnavailable");
      }
      const { location } = subject.source;
      if (
        subject.projectKey !== params.projectKey
        || subject.requiredCapability !== params.frameworkCapability
        || !ctx.documentUris.sameDocument(location.uri, uri)
        || !protocolRangesEqual(location.range, params.range)
      ) {
        return frameworkCapabilityExplanationRefusal("subjectMismatch");
      }
      return null;
    },
  });
}

export async function handleAnalysisLimitations(
  ctx: ServerContext,
  params: AnalysisLimitationsParams | null | undefined,
  operation: SemanticRuntimeLspOperation,
): Promise<AnalysisLimitationsResponse> {
  const generation = operation.generation;
  const mappingContext = {
    documentUris: ctx.documentUris,
    lookupDocument: (uri: string) => operation.documents.lookupReadableDocument(uri),
  };
  const projects: AnalysisLimitationsResponse["projects"][number][] = [];
  for (const candidate of await selectedAppProjects(operation, params?.projectSelection)) {
    try {
      const answer = await operation.analysisLimitations(candidate.projectKey);
      if (answer.value.projectKey !== candidate.projectKey) {
        throw new Error(
          `Analysis limitations returned project '${answer.value.projectKey}' for requested project '${candidate.projectKey}'.`,
        );
      }
      projects.push({
        status: "ready",
        projectKey: candidate.projectKey,
        answer: mapRuntimeAnswer(answer),
        policyFile: {
          uri: ctx.documentUris.uriForHostPath(answer.value.policyFile.filePath),
          exists: answer.value.policyFile.exists,
        },
        effectivePolicies: answer.value.effectivePolicies.map((policy) =>
          mapAnalysisLimitationEffectivePolicy(policy, mappingContext)
        ),
        candidateCount: answer.value.candidateCount,
        suppressedCandidateCount: answer.value.suppressedCandidateCount,
        rows: answer.value.rows.map((row) => mapAnalysisLimitationItem(row, mappingContext)),
      });
    } catch (error) {
      if (isSemanticRuntimeLspRequestAborted(error)) throw error;
      projects.push({
        status: "error",
        projectKey: candidate.projectKey,
        message: requestErrorMessage(error),
      });
    }
  }
  return { fingerprint: generation.fingerprint, projects };
}

const nativeScriptLibraries = new WeakMap<ServerContext, Promise<string | undefined>>();

function readNativeHtmlScriptLibrary(ctx: ServerContext): Promise<string | undefined> {
  let library = nativeScriptLibraries.get(ctx);
  if (!library) {
    // No path is supplied by the document. Each Worker asks its client once for the installed HTML provider's library.
    library = ctx.connection.sendRequest<unknown>(AureliaProtocolRequest.NativeHtmlScriptLibrary)
      .then(text => typeof text === "string" ? text : undefined, () => undefined);
    nativeScriptLibraries.set(ctx, library);
  }
  return library;
}

export async function handleSourceOwnership(
  ctx: ServerContext,
  params: SourceOwnershipParams,
  operation: SemanticRuntimeLspOperation,
): Promise<SourceOwnershipResponse> {
  const sourceFilePath = params?.uri && ctx.documentUris.authoredHostPath(params.uri);
  if (!sourceFilePath) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Source ownership requires a workspace file URI.");
  }
  const generation = operation.generation;
  const answer = await operation.authoredSourceOwnership(params.uri);
  // Runtime template-edit ownership intentionally includes script-side inline-template carriers. The document-language
  // protocol is narrower: only converged external/HTML template sources may opt an HTML document into Aurelia mode.
  const entrypointSelectionRequired: string[] = [];
  const keys = params.relatedSources;
  const presentation = keys && !params.embeddedValidation && answer.value.owners.length === 1
    && Number.isSafeInteger(keys.documentVersion) ? ctx.presentations.capture(params.uri) : undefined;
  const canShare = () => {
    if (!presentation || presentation.version !== keys?.documentVersion || !presentation.isCurrent()) return false;
    const view = ctx.presentations.inspect(params.uri);
    return !!view && !view.shared && !view.issue && presentation.isCurrent();
  };
  const classify = canShare();
  const ownership = await authoredTemplateOwnership(
    ctx, operation, sourceFilePath, answer.value.owners, entrypointSelectionRequired, classify,
  );
  const templateOwned = ownership != null;
  let relatedSources: SourceOwnershipResponse["relatedSources"];
  if (keys && classify && ownership && ownership.projectKey === answer.value.owners[0]?.projectKey
    && supportsRelatedSources(ownership.projectAnalysisKind) && canShare()) {
    try {
      const result = await readRelatedFileSources(ctx, operation, keys.previousResultId, [params.uri], ownership);
      relatedSources = { ...result, documentVersion: keys.documentVersion };
    } catch (error) {
      // The independent Related request still owns reporting a mapping
      // failure. Cancellation and the enclosing operation's proof still apply.
      if (isSemanticRuntimeLspRequestAborted(error)) throw error;
    }
  }
  const request = params.embeddedValidation;
  let embeddedValidation: SourceOwnershipResponse["embeddedValidation"];
  if (templateOwned && answer.value.owners.length === 1 && request && (request.styles || request.scripts)) {
    const document = operation.documents.ensureProgramDocument(params.uri);
    const text = document?.getText();
    if (document && text != null && aureliaWorkspaceEditContentRevision(text) === request.revision) {
      // Membership alone must not open the deeper template-token graph.
      // Only a possible enabled interpolation needs compiler evidence.
      const project = prepareTemplateEmbeddedLanguageRegions(text, request);
      const regions = project ? project((await operation.templateSemanticTokens(document)).value.rows) : [];
      const hasEnabledInterpolation = regions.some(region =>
        region.holes.length > 0 && (region.language === "css" ? request.styles : request.scripts)
      );
      const nativeHtmlScriptLibrary = hasEnabledInterpolation && request.scripts && request.useNativeHtmlScriptLibrary
        && regions.some(region => region.language === "javascript") ? await readNativeHtmlScriptLibrary(ctx) : undefined;
      embeddedValidation = {
        revision: request.revision,
        diagnostics: hasEnabledInterpolation
          ? validateEmbeddedLanguages(document, regions, { ...request, nativeHtmlScriptLibrary })
          : null,
      };
    }
  }
  const response: SourceOwnershipResponse = {
    fingerprint: generation.fingerprint,
    sourceUri: ctx.documentUris.resolve(params.uri).uri,
    answer: mapRuntimeAnswer(answer),
    templateOwned,
    ...(entrypointSelectionRequired.length > 0 && { entrypointSelectionRequired }),
    ...(embeddedValidation && { embeddedValidation }),
    owners: answer.value.owners.map((owner) => ({
      projectKey: owner.projectKey,
      rootUri: ctx.documentUris.uriForHostPath(owner.projectRootDir),
      projectPath: owner.projectPath,
      role: owner.role,
    })),
  };
  return relatedSources && canShare() ? { ...response, relatedSources } : response;
}

/** A refused project cannot establish a pair, but does not invalidate a sibling's independent proof. */
async function projectTemplateOwnership(
  operation: SemanticRuntimeLspOperation,
  projectKey: string,
  entrypointSelectionRequired: string[],
  classify = false,
) {
  try {
    if (classify) {
      try {
        return (await operation.templateDocumentOwnership({ projectKey, includeOwnershipAnalysisKind: true })).value;
      } catch (error) {
        if (isSemanticRuntimeLspRequestAborted(error) || isSemanticApplicationEntrypointSelectionRequiredError(error)) throw error;
        // A failed optional classification is not evidence for the owner.
        // Ask the ordinary question and keep all normal egress checks.
      }
    }
    return (await operation.templateDocumentOwnership(projectKey)).value;
  } catch (error) {
    if (!isSemanticApplicationEntrypointSelectionRequiredError(error) || error.projectKey !== projectKey) throw error;
    entrypointSelectionRequired.push(projectKey);
    return null;
  }
}

async function authoredTemplateOwnership(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  sourceFilePath: string,
  owners: readonly { readonly projectKey: string; readonly role: string }[],
  entrypointSelectionRequired: string[],
  classify: boolean,
): Promise<SemanticTemplateDocumentOwnershipResult | null> {
  const templateProjectKeys = [...new Set(
    owners
      .filter((owner) => owner.role === "template")
      .map((owner) => owner.projectKey),
  )].sort();
  const requested = canonicalTypeSystemPath(sourceFilePath);
  for (const projectKey of templateProjectKeys) {
    // The converged ownership set belongs to the project generation, not the requested document. One retained bounded
    // answer can therefore recheck every open HTML document in the project without materializing application topology.
    const ownership = await projectTemplateOwnership(operation, projectKey, entrypointSelectionRequired, classify);
    if (ownership && semanticTemplateDocumentOwnershipOwnsSource(ownership, (source) => {
      const candidate = semanticSourceReferenceFilePath(source, ctx.documentUris);
      return candidate != null && canonicalTypeSystemPath(candidate) === requested;
    })) {
      return ownership;
    }
  }
  return null;
}

export async function handleResourceInventory(
  ctx: ServerContext,
  params: ResourceInventoryParams | null | undefined,
  operation: SemanticRuntimeLspOperation,
): Promise<ResourceInventoryResponse> {
  const generation = operation.generation;
  const mappingContext = {
    documentUris: ctx.documentUris,
    lookupDocument: (uri: string) => operation.documents.lookupReadableDocument(uri),
  };
  const projects: ResourceInventoryResponse["projects"][number][] = [];
  for (const candidate of await selectedAppProjects(
    operation,
    params?.projectSelection,
    params?.projectKey,
  )) {
    const project = mapResourceProject(candidate, ctx.documentUris);
    try {
      const answer = await operation.resourceInventory(
        candidate.projectKey,
        params?.includeTypeSurfaces === true,
      );
      if (answer.value.projectKey !== candidate.projectKey) {
        throw new Error(
          `Resource inventory returned project '${answer.value.projectKey}' for requested project '${candidate.projectKey}'.`,
        );
      }
      projects.push({
        status: "ready",
        project,
        answer: mapRuntimeAnswer(answer),
        typeSurfacesIncluded: answer.value.typeSurfacesIncluded,
        resources: answer.value.rows.map((row) => mapResourceInventoryItem(row, mappingContext)),
        completeness: answer.value.completeness,
      });
    } catch (error) {
      if (isSemanticRuntimeLspRequestAborted(error)) throw error;
      projects.push({ status: "error", project, message: requestErrorMessage(error) });
    }
  }
  return { fingerprint: generation.fingerprint, projects };
}

async function selectedAppProjects(
  operation: SemanticRuntimeLspOperation,
  selection: AppProjectSelectionKind | null | undefined,
  projectKey: string | null | undefined = null,
): Promise<readonly SemanticProjectCandidateSummary[]> {
  if (projectKey != null) {
    if (selection != null) {
      throw new TypeError("App project selection and an exact project key are mutually exclusive.");
    }
    return operation.projectCandidates({ projectKeys: [projectKey] }).value
      .filter(candidate => candidate.shapeKind === "aurelia-app" && candidate.projectKey === projectKey);
  }
  switch (selection) {
    case null:
    case undefined:
      return (await operation.workspaceSummary()).value.appCandidates;
    case AppProjectSelection.DefaultApp:
      return operation.projectCandidates("default-app").value;
    default:
      throw new TypeError(`Unsupported app project selection '${String(selection)}'.`);
  }
}

export async function handleTemplateResourceAvailability(
  ctx: ServerContext,
  params: TemplateResourceAvailabilityParams,
  operation: SemanticRuntimeLspOperation,
): Promise<TemplateResourceAvailabilityResponse> {
  if (!params?.uri || params.position == null) {
    throw new Error("Template resource availability requires a document URI and cursor position.");
  }
  const generation = operation.generation;
  const document = operation.documents.ensureProgramDocument(params.uri);
  const fingerprint = generation.fingerprint;
  if (document == null) {
    return { fingerprint, projectSelection: { status: "absent", candidates: [] } };
  }
  const owners = await operation.projectsOwningDocument(document);
  const candidates = owners.map((owner) => mapResourceProject(owner, ctx.documentUris));
  const selectedOwner = params.projectKey == null
    ? owners.length === 1 ? owners[0]! : null
    : owners.find((owner) => owner.projectKey === params.projectKey) ?? null;
  if (selectedOwner == null) {
    return {
      fingerprint,
      projectSelection: {
        status: params.projectKey == null && owners.length > 1 ? "ambiguous" : "absent",
        candidates,
      },
    };
  }

  const answer = await operation.templateResourceAvailability(
    selectedOwner.projectKey,
    document.uri,
    params.position,
    params.templateResourceScopeIdentityKey ?? null,
  );
  const mappingContext = {
    documentUris: ctx.documentUris,
    lookupDocument: (uri: string) => operation.documents.lookupReadableDocument(uri),
  };
  return {
    fingerprint,
    projectSelection: {
      status: "exact",
      project: mapResourceProject(selectedOwner, ctx.documentUris),
      answer: mapRuntimeAnswer(answer),
      selectedTemplate: answer.value.selectedTemplate == null
        ? null
        : mapTemplateResourceScopeCandidate(answer.value.selectedTemplate, mappingContext),
      templateCandidates: answer.value.candidates.map((candidate) =>
        mapTemplateResourceScopeCandidate(candidate, mappingContext)
      ),
      resources: answer.value.rows.map((row) => mapTemplateResourceAvailabilityItem(row, mappingContext)),
      completeness: answer.value.completeness,
    },
  };
}

export async function handleWorkspaceStatus(
  ctx: ServerContext,
  params: WorkspaceStatusParams | null | undefined,
  operation: SemanticRuntimeLspOperation,
): Promise<WorkspaceStatusResponse | null> {
  const generation = operation.generation;
  const projectStatus = params?.projectAnalysisScope === "first-aurelia"
    ? operation.projectCandidates("first-aurelia")
    : await operation.workspaceSummary();
  const nativeProjectConfigurations = await operation.nativeProjectConfigurations(
    params?.nativeProjectConfigurationUris ?? [],
  );
  return {
    fingerprint: generation.fingerprint,
    answer: mapRuntimeAnswer(projectStatus),
    ...("projectAnalysisCounts" in projectStatus.value
      ? { projectAnalysisCounts: projectStatus.value.projectAnalysisCounts }
      : {
          projectAnalysisScope: "first-aurelia" as const,
          projectAnalysisCounts: projectStatus.value.map(({ analysisKind }) => ({ analysisKind, count: 1 })),
        }),
    nativeProjectConfigurations: {
      answer: mapRuntimeAnswer(nativeProjectConfigurations),
      rows: nativeProjectConfigurations.value.rows.map((configuration) => ({
        projectKey: configuration.projectKey,
        projectRootUri: ctx.documentUris.uriForHostPath(configuration.projectRootDir),
        sourceUri: ctx.documentUris.uriForHostPath(configuration.filePath),
        appliedExcludedSourceRootUris: configuration.appliedExcludedSourceRootDirs.map((rootDir) =>
          ctx.documentUris.uriForHostPath(rootDir)
        ),
        diagnosticCount: configuration.diagnosticCount,
      })),
    },
  };
}

// ============================================================================
// TS-side rename → template propagation
// ============================================================================

export async function handleRenameFromTs(
  ctx: ServerContext,
  params: RenameFromTsParams,
  operation: SemanticRuntimeLspOperation,
): Promise<RenameFromTsResponse> {
  if (!params?.uri || !protocolPositionIsValid(params.position) || (params.newName != null && typeof params.newName !== "string")) {
    return renameFromTsBlocked("invalid-request", "Aurelia cross-domain rename requires a URI and position, with an optional new name.");
  }

  const sourcePath = ctx.documentUris.authoredHostPath(params.uri);
  const source = params.documentVersion == null ? null
    : readRequestedDocument(ctx, operation, { uri: params.uri, documentVersion: params.documentVersion });
  if (source && source.status !== "current") {
    return renameFromTsBlocked("document-changed", "The source document changed. Retry the rename.");
  }
  const doc = sourcePath == null ? null : source?.document ?? operation.documents.ensureProgramDocument(params.uri);
  if (doc == null || sourcePath == null) {
    return renameFromTsBlocked("document-unavailable", "Aurelia cross-domain rename could not read the TypeScript document.");
  }
  const answer = await operation.templateRenameFromTypeScript(
    doc.uri,
    params.position,
    params.newName ?? null,
  );
  const templateReferenceCount = answer.value.templateReferenceCount;
  const typeScriptReferenceCount = answer.value.typeScriptReferenceCount;
  const candidateCount = answer.value.candidateRows.length;
  const candidateMapping = mapSemanticRuntimeTemplateRenameCandidates(
    answer,
    (uri) => operation.documents.lookupReadableDocument(uri),
    {
      documentUris: ctx.documentUris,
      originDocument: doc,
    },
  );
  const candidates = candidateMapping.value;
  if (candidateMapping.failures.length > 0) {
    return renameFromTsBlocked(
      "candidate-mapping-failed",
      `Aurelia could not preserve every unresolved rename candidate: ${candidateMapping.failures.join(" ")}`,
      candidateMapping.failures,
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    );
  }
  const guardedNativeRename = answer.value.guardedNativeRename
    ? mapGuardedNativeRename(answer, uri => operation.documents.lookupReadableDocument(uri), {
      documentUris: ctx.documentUris, originDocument: doc, position: params.position,
    }) : undefined;
  if (guardedNativeRename === null) {
    return renameFromTsBlocked("prepare-mapping-failed", "Aurelia could not verify the native rename selection.");
  }
  if (answer.value.status !== "available") {
    const reason = answer.value.reason ?? answer.value.status;
    const message = answer.value.displayText || answer.summary;
    operation.deferEffect({
      kind: "log",
      level: "info",
      message: `[renameFromTs] cross-domain rename declined for ${sourcePath}: ${reason}`,
    });
    if (reason === "no-aurelia-references" || reason === "no-source-backed-member") {
      // A newer presentation can hide even the lookup that would have
      // required a guard. Check the scope that established the negative,
      // not just whether the winning draft still shows a capture risk.
      const problem = await editInputProblem(ctx, operation, {
        origin: params.uri, includePeers: answer.value.checkedPeerTemplates,
      });
      if (problem) return renameFromTsBlocked("ambiguous-input", problem);
      return {
        status: "not-applicable",
        reason,
        ...(guardedNativeRename && { guardedNativeRename }),
        message,
        templateReferenceCount,
        typeScriptReferenceCount,
        candidateCount,
        candidates,
      };
    }
    const refused = answer.value.status === "invalid-name" || reason === "unresolved-candidates"
      || reason === "name-conflict" || reason === "shared-template-targets" || reason === "route-parameter-key";
    return {
      status: refused ? "refused" : "blocked",
      reason,
      message,
      ...await renameRefusalEvidence(ctx, operation, doc, answer),
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    };
  }

  if (params.newName == null) {
    const prepared = mapSemanticRuntimeTemplatePrepareRename(answer, {
      documentUris: ctx.documentUris,
      originDocument: doc,
    });
    if (prepared == null) {
      return renameFromTsBlocked(
        "prepare-mapping-failed",
        "Aurelia cross-domain rename could not map the selected TypeScript token.",
        undefined,
        templateReferenceCount,
        typeScriptReferenceCount,
        candidateCount,
        candidates,
      );
    }
    return {
      status: "available",
      ...prepared,
      message: answer.value.displayText || answer.summary,
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    };
  }
  if (answer.value.edits.length === 0) {
    return renameFromTsBlocked(
      "empty-edit-plan",
      `Aurelia claimed a cross-domain rename for ${sourcePath} but produced no edits.`,
      undefined,
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    );
  }
  const mapping = mapSemanticRuntimeTemplateRenameEdit(answer, (uri) => operation.documents.lookupDocumentSnapshot(uri), {
    documentUris: ctx.documentUris,
    originDocument: doc,
  });
  if (mapping.edit == null) {
    operation.deferEffect({
      kind: "log",
      level: "warn",
      message: `[renameFromTs] cross-domain edit mapping was blocked: ${mapping.failures.join(" ")}`,
    });
    return renameFromTsBlocked(
      "mapping-failed",
      `Aurelia cross-domain rename was blocked: ${mapping.failures.join(" ")}`,
      mapping.failures,
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    );
  }

  const fileCount = new Set((mapping.edit.documentChanges ?? [])
    .filter((change) => "textDocument" in change)
    .map((change) => change.textDocument.uri)).size;

  if (fileCount > 0) {
    operation.deferEffect({
      kind: "log",
      level: "info",
      message: `[renameFromTs] prepared ${fileCount} file(s), ${typeScriptReferenceCount} TypeScript and ${templateReferenceCount} Aurelia reference(s)`,
    });
  }
  return fileCount
    ? {
      status: "success",
      workspaceEdit: mapping.edit,
      message: answer.value.displayText || answer.summary,
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    }
    : {
      status: "blocked",
      reason: "empty-workspace-edit",
      message: "Aurelia cross-domain rename produced no mappable file edits.",
      templateReferenceCount,
      typeScriptReferenceCount,
      candidateCount,
      candidates,
    };
}

function renameFromTsBlocked(
  reason: string,
  message: string,
  failures?: readonly string[],
  templateReferenceCount?: number,
  typeScriptReferenceCount?: number,
  candidateCount?: number,
  candidates?: readonly RenameCandidateLocation[],
): RenameFromTsResponse {
  return {
    status: "blocked",
    reason,
    message,
    ...(failures == null ? {} : { failures }),
    ...(templateReferenceCount == null ? {} : { templateReferenceCount }),
    ...(typeScriptReferenceCount == null ? {} : { typeScriptReferenceCount }),
    ...(candidateCount == null ? {} : { candidateCount }),
    ...(candidates == null ? {} : { candidates }),
  };
}

function isRelatedFileScope(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(uri => typeof uri === "string");
}

/** File URIs whose current project has an actual navigable counterpart. */
export async function handleRelatedFileSources(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  previousResultId?: string,
  sourceUris?: readonly string[],
): Promise<RelatedFileSourcesResponse> {
  if (sourceUris !== undefined && !isRelatedFileScope(sourceUris)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Expected an array of related-file source URIs.");
  }
  return readRelatedFileSources(ctx, operation, previousResultId, sourceUris);
}

function supportsRelatedSources(kind: SemanticTemplateDocumentOwnershipResult["projectAnalysisKind"]): boolean {
  return kind === "app-world" || kind === "resource-library-authoring";
}

async function readRelatedFileSources(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  previousResultId: string | undefined,
  sourceUris: readonly string[] | undefined,
  selected?: SemanticTemplateDocumentOwnershipResult,
): Promise<RelatedFileSourcesResponse> {
  // Match the exact-owner requirement of getRelatedFiles. Authored ownership is a boot-index
  // lookup; template ownership still needs the project's converged definitions.
  const owners = new Map<string, string | null>();
  const ownerOf = async (uri: string) => {
    const file = ctx.documentUris.authoredHostPath(uri);
    if (file == null) return null;
    const key = canonicalTypeSystemPath(file);
    if (!owners.has(key)) {
      const { owners: matches } = (await operation.authoredSourceOwnership(uri)).value;
      owners.set(key, matches.length === 1 ? matches[0]!.projectKey : null);
    }
    const projectKey = owners.get(key);
    return projectKey == null ? null : { projectKey, key };
  };
  const visible = new Map<string, Set<string>>();
  for (const uri of sourceUris ?? []) {
    const owner = await ownerOf(uri);
    if (!owner) continue;
    const paths = visible.get(owner.projectKey) ?? new Set<string>();
    paths.add(owner.key);
    visible.set(owner.projectKey, paths);
  }
  const entrypointSelectionRequired: string[] = [];
  const sources = new Set<string>();
  const projects = selected ? [{ projectKey: selected.projectKey, analysisKind: selected.projectAnalysisKind }]
    : sourceUris == null ? (await operation.workspaceSummary(true)).value.projects
    : visible.size > 0 ? operation.projectCandidates({ projectKeys: [...visible.keys()] }).value : [];
  for (const project of projects) {
    if (!supportsRelatedSources(project.analysisKind)) continue;
    const paths = visible.get(project.projectKey);
    if (sourceUris && !paths) continue;
    const ownership = selected ?? await projectTemplateOwnership(operation, project.projectKey, entrypointSelectionRequired);
    if (!ownership) continue;
    for (const uri of relatedFileSourceUris(ownership, ctx.documentUris, paths)) {
      if ((await ownerOf(uri))?.projectKey === project.projectKey) sources.add(uri);
    }
  }
  const uris = [...sources].sort();
  const resultId = createHash("sha256").update(JSON.stringify(uris)).digest("hex");
  return {
    resultId, uris: previousResultId === resultId ? null : uris,
    ...(entrypointSelectionRequired.length > 0 && { entrypointSelectionRequired }),
  };
}

export async function handleGetRelatedFiles(
  ctx: ServerContext,
  params: DocumentUriParams,
  operation: SemanticRuntimeLspOperation,
): Promise<RelatedFilesResponse> {
  const uri = params?.uri;
  if (!uri) return [];
  const filePath = ctx.documentUris.authoredHostPath(uri);
  if (filePath == null) return [];
  const ownership = await operation.templateDocumentOwnership({ sourceFilePath: filePath });
  return relatedFileCandidates(ownership.value, filePath, ctx.documentUris);
}

/**
 * Registers all custom Aurelia request handlers on the connection.
 */
export function registerCustomHandlers(ctx: ServerContext): void {
  // Narrow the string overload without changing JSON-RPC argument or cancellation handling.
  const connection: {
    onRequest<M extends keyof AureliaServerRequests>(
      method: M,
      handler: (params: AureliaServerRequests[M]["params"], token: CancellationToken) =>
        AureliaServerRequests[M]["response"] | Promise<AureliaServerRequests[M]["response"]>,
    ): void;
  } = ctx.connection;

  // Support inspection is deliberately detached from semantic request admission. It may read existing cache counters,
  // but it never asks an app query or causes an app epoch to open/deepen.
  connection.onRequest(AureliaProtocolRequest.SupportSnapshot, (params, token) => handleSupportSnapshot(ctx, params, token));
  connection.onRequest(AureliaProtocolRequest.CheckActiveFile, (params, token) =>
    request(ctx, "checkActiveFile", token, params?.uri,
      (guard) => handleActiveFileCheck(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.AnalysisLimitations, (params, token) =>
    request(ctx, "analysisLimitations", token, undefined,
      (guard) => handleAnalysisLimitations(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.BuildProfile, (params, token) =>
    request(ctx, "buildProfile", token, params?.uri,
      (guard) => handleBuildProfile(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.FrameworkReport, (params, token) =>
    request(ctx, "frameworkReport", token, params?.uri,
      (guard) => handleFrameworkReport(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.InspectBinding, async (params, token) => {
    const editor = typeof params?.uri === "string" ? ctx.presentations.capture(params.uri) : null;
    const answer = await request(ctx, "inspectBinding", token, params?.uri,
      guard => inspectBinding(ctx, params, guard));
    return editor?.isCurrent() ? answer : { status: "stale" as const };
  });
  connection.onRequest(AureliaProtocolRequest.NavigationContext, async (params, token) => {
    const editor = typeof params?.uri === "string" ? ctx.presentations.capture(params.uri) : null;
    const answer = await request(ctx, "navigationContext", token, params?.uri,
      guard => handleNavigationContext(ctx, params, guard));
    return editor?.isCurrent() ? answer : { status: "stale" as const };
  });
  connection.onRequest(AureliaProtocolRequest.RouterMigration, (params, token) =>
    request(ctx, "routerMigration", token, params?.uri,
      (guard) => handleRouterMigration(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.RouterMigrationSites, (params, token) =>
    request(ctx, "routerMigrationSites", token, params?.uri,
      (guard) => handleRouterMigrationSites(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.RouterProjects, (params, token) =>
    request(ctx, "routerProjects", token, undefined, guard => {
      if (params != null && (typeof params !== "object" || Array.isArray(params) || Object.keys(params).length)) {
        throw new ResponseError(ErrorCodes.InvalidParams, "Router project discovery does not accept a project or source path.");
      }
      return handleRouterProjects(ctx, guard);
    }));
  connection.onRequest(AureliaProtocolRequest.RouterMigrationEdit, (params, token) =>
    request(ctx, "routerMigrationEdit", token, params?.uri,
      (guard) => handleRouterMigrationEdit(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.SourceOwnership, (params, token) =>
    request(ctx, "sourceOwnership", token, params?.uri,
      (guard) => handleSourceOwnership(ctx, params, guard)));
  connection.onRequest(
    AureliaProtocolRequest.AttributeInterpretationExplanation,
    (params, token) =>
      documentRequest<AttributeInterpretationExplanationResponse>(
        ctx, "attributeInterpretationExplanation", token, params.uri,
        unauthoredExplanation(params, attributeInterpretationExplanationRefusal),
        guard => handleAttributeInterpretationExplanation(ctx, params, guard),
      ),
  );
  connection.onRequest(
    AureliaProtocolRequest.BindingUncertaintyExplanation,
    (params, token) =>
      documentRequest<BindingUncertaintyExplanationResponse>(
        ctx, "bindingUncertaintyExplanation", token, params.uri,
        unauthoredExplanation(params, bindingUncertaintyExplanationRefusal),
        guard => handleBindingUncertaintyExplanation(ctx, params, guard),
      ),
  );
  connection.onRequest(
    AureliaProtocolRequest.FrameworkCapabilityExplanation,
    (params, token) =>
      documentRequest<FrameworkCapabilityExplanationResponse>(
        ctx, "frameworkCapabilityExplanation", token, params.uri,
        unauthoredExplanation(params, frameworkCapabilityExplanationRefusal),
        guard => handleFrameworkCapabilityExplanation(ctx, params, guard),
      ),
  );
  connection.onRequest(AureliaProtocolRequest.ResourceInventory, (params, token) =>
    request(ctx, "resourceInventory", token, undefined,
      (guard) => handleResourceInventory(ctx, params, guard)));
  connection.onRequest(
    AureliaProtocolRequest.ResourceAvailabilityExplanation,
    (params, token) =>
      documentRequest<ResourceAvailabilityExplanationResponse>(
        ctx, "resourceAvailabilityExplanation", token, params.uri,
        unauthoredExplanation(params, resourceAvailabilityExplanationRefusal),
        guard => handleResourceAvailabilityExplanation(ctx, params, guard),
      ),
  );
  connection.onRequest(
    AureliaProtocolRequest.TemplateResourceAvailability,
    (params, token) =>
      documentRequest(ctx, "templateResourceAvailability", token, params.uri,
        (operation): TemplateResourceAvailabilityResponse => ({
          fingerprint: operation.generation.fingerprint,
          projectSelection: { status: "absent", candidates: [] },
        }),
        (guard) => handleTemplateResourceAvailability(ctx, params, guard)),
  );
  connection.onRequest(AureliaProtocolRequest.RelatedFileSources, (params, token) =>
    request(ctx, "relatedFileSources", token, undefined,
      (guard) => handleRelatedFileSources(ctx, guard, params?.previousResultId, params?.sourceUris)));

  connection.onRequest(AureliaProtocolRequest.RelatedFiles, (params, token) =>
    documentRequest(ctx, "getRelatedFiles", token, params.uri,
      () => [],
      (guard) => handleGetRelatedFiles(ctx, params, guard),
      { requireExactProjectOwner: true }));
  connection.onRequest(AureliaProtocolRequest.WorkspaceStatus, (params, token) =>
    request(ctx, "workspaceStatus", token, undefined,
      (guard) => handleWorkspaceStatus(ctx, params, guard)));
  connection.onRequest(AureliaProtocolRequest.RenameFromTypeScript, (params, token) =>
    documentRequest(ctx, "renameFromTs", token, params.uri,
      (_operation, failure): RenameFromTsResponse => ({
        status: failure === "ambiguous" ? "blocked" : "not-applicable",
        reason: failure === "ambiguous" ? "source-project-ambiguous" : "source-not-authored",
        message: failure === "ambiguous"
          ? "Aurelia cross-domain rename is unavailable because this source belongs to multiple projects."
          : "Aurelia cross-domain rename is unavailable because this source is not authored by the project.",
        templateReferenceCount: 0,
        typeScriptReferenceCount: 0,
        candidateCount: 0,
        candidates: [],
      }),
      async guard => {
        const answer = await handleRenameFromTs(ctx, params, guard);
        if (answer.status === "success") {
          const reason = await renameTargetProblem(ctx, guard, params.uri, answer.workspaceEdit);
          if (reason) return renameFromTsBlocked("target-unavailable", reason);
        } else if (answer.status === "available") {
          const reason = await editInputProblem(ctx, guard, { origin: params.uri });
          if (reason) return renameFromTsBlocked("ambiguous-input", reason);
        }
        return answer;
      },
      { requireExactProjectOwner: true }));
}

function nonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validExplanationSeed(params: ExplanationSeed | null | undefined): boolean {
  return params != null
    && nonemptyString(params.uri)
    && Number.isSafeInteger(params.documentVersion)
    && params.documentVersion >= 0
    && nonemptyString(params.projectKey)
    && protocolPositionIsValid(params.position);
}

function cursorAtRangeStart({ range, position }: { range: Range; position: Position }): boolean {
  return protocolRangeIsValid(range) && comparePositions(position, range.start) === 0;
}

function protocolPositionIsValid(position: unknown): position is Position {
  if (position == null || typeof position !== "object" || Array.isArray(position)) return false;
  const candidate = position as Record<string, unknown>;
  return Number.isSafeInteger(candidate["line"])
    && (candidate["line"] as number) >= 0
    && Number.isSafeInteger(candidate["character"])
    && (candidate["character"] as number) >= 0;
}

function protocolRangeIsValid(range: unknown): range is Range {
  if (range == null || typeof range !== "object" || Array.isArray(range)) return false;
  const candidate = range as Record<string, unknown>;
  return protocolPositionIsValid(candidate["start"])
    && protocolPositionIsValid(candidate["end"])
    && comparePositions(candidate["end"], candidate["start"]) >= 0;
}

function protocolRangesEqual(left: Range, right: Range): boolean {
  return comparePositions(left.start, right.start) === 0 && comparePositions(left.end, right.end) === 0;
}

function documentRequest<T>(
  ctx: ServerContext,
  feature: string,
  token: CancellationToken,
  uri: string,
  whenUnavailable: (
    operation: SemanticRuntimeLspOperation,
    failure: SemanticRuntimeDocumentAdmissionFailure,
  ) => T | Promise<T>,
  handler: (operation: SemanticRuntimeLspOperation) => T | Promise<T>,
  options: { readonly requireExactProjectOwner?: boolean } = {},
): Promise<T> {
  return runSemanticRuntimeDocumentRequest(
    ctx,
    feature,
    token,
    uri,
    whenUnavailable,
    handler,
    options,
  );
}

function request<T>(
  ctx: ServerContext,
  feature: string,
  token: CancellationToken,
  uri: string | undefined,
  handler: (operation: SemanticRuntimeLspOperation) => T | Promise<T>,
): Promise<T> {
  return runSemanticRuntimeRequest(ctx, feature, token, handler, uri);
}

function requestErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
