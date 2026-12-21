import path from "node:path";
import {
  DiagnosticSeverity,
  ErrorCodes,
  ResponseError,
  type CancellationToken,
  type Diagnostic,
  type DocumentDiagnosticParams,
  type DocumentDiagnosticReport,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import {
  AURELIA_PROJECT_CONFIGURATION_FILE_NAME,
  inferSourceLanguage,
  isSemanticBuildConfigurationFile,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SourceLanguage,
} from "@aurelia-ls/semantic-runtime";
import type { ServerContext } from "../context.js";
import type { ActiveFileCheckConfiguration, ActiveFileCheckParams, ActiveFileCheckResponse, SourceOwnershipOwner } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";
import { stableDigest } from "../utils/stable-digest.js";
import {
  mapSemanticProjectConfigurationDiagnostics,
  mapSemanticRuntimeAppDiagnostics,
} from "../mapping/lsp-types.js";
import { readRequestedDocument, runSemanticRuntimeDiagnosticRequest } from "./request-guard.js";
import { buildProfileDiagnostics } from "./build-profile.js";
import { reviewWorkspace } from "./review-project.js";
import { reviewLocations } from "./review-locations.js";

const DIAGNOSTIC_PRESENTATION_SCHEMA = "lsp-document-diagnostics/v3";

export function registerDiagnosticHandlers(ctx: ServerContext): void {
  ctx.connection.languages.diagnostics.on((params, token) =>
    documentDiagnostics(ctx, params, token));
}

async function documentDiagnostics(
  ctx: ServerContext,
  params: DocumentDiagnosticParams,
  token: CancellationToken,
): Promise<DocumentDiagnosticReport> {
  // A diagnostic pull has no version. The requested buffer can disagree with
  // the compiler's input even when they have the same canonical URI and version.
  // Cache this notice separately so a healthy report can't mask the conflict.
  const issue = ctx.presentations.inspect(params.textDocument.uri)?.issue;
  return runSemanticRuntimeDiagnosticRequest(ctx, token, {
    uri: params.textDocument.uri,
    identifier: params.identifier ?? null,
    previousResultId: params.previousResultId ?? null,
    projectionKey: issue ? DIAGNOSTIC_PRESENTATION_SCHEMA + ":" + issue : DIAGNOSTIC_PRESENTATION_SCHEMA,
  }, async (operation, setStage) => {
    const document = operation.documents.ensureProgramDocument(params.textDocument.uri);
    if (document == null || issue === "retargeted-presentation") {
      if (issue && ctx.ownsDocument(params.textDocument.uri)) {
        setStage("ownership");
        const membership = await operation.authoredSourceOwnership(params.textDocument.uri);
        if (membership.value.owners.length === 1) {
          return [issue === "retargeted-presentation" ? retargetedDocumentNotice() : conflictingDocumentNotice()];
        }
      }
      return [];
    }

    if (isNativeProjectConfiguration(ctx, document.uri)) {
      if (issue === "conflicting-presentation") return [conflictingDocumentNotice()];
      setStage("configuration");
      const answer = await operation.projectConfigurationDiagnostics(document.uri);
      setStage("mapping");
      const visibleAnswer = ctx.projectConfigurationParserDiagnostics === "client"
        ? {
            ...answer,
            value: {
              ...answer.value,
              rows: answer.value.rows.filter((row) => !isClientOwnedProjectConfigurationParserDiagnostic(
                row.diagnosticKind,
              )),
            },
          }
        : answer;
      const mapped = mapSemanticProjectConfigurationDiagnostics(visibleAnswer, document, ctx.documentUris);
      if (mapped.failures.length > 0) {
        operation.deferEffect({
          kind: "log",
          level: "warn",
          message: `[diagnostics] omitted ${mapped.failures.length} project-configuration row(s): ${mapped.failures.join(" ")}`,
        });
      }
      return mapped.value;
    }

    // JSON participates in the client selector only so native project configuration can
    // reach this session-owned validator. Other JSON documents keep their native editor
    // behavior and never enter Aurelia app-diagnostic projection.
    if (inferSourceLanguage(document.uri) === SourceLanguage.Json) {
      return [];
    }

    setStage("ownership");
    const ownership = await operation.authoredSourceOwnership(document.uri);
    // A document diagnostic pull has no project selector. Publishing either owner's rows would make Problems depend
    // on arbitrary project order, so overlap stays explicitly clear while project-aware discovery exposes candidates.
    if (ownership.value.owners.length !== 1) {
      return [];
    }
    if (issue === "conflicting-presentation") return [conflictingDocumentNotice()];

    setStage("analysis");
    const answer = await operation.appDiagnostics(document);
    setStage("mapping");
    const mapped = mapAppFile(ctx, operation, document, ownership.value.owners[0]!.projectKey, ownership.value.sourceFilePath, answer);
    if (mapped.failures.length > 0) {
      operation.deferEffect({
        kind: "log",
        level: "warn",
        message: `[diagnostics] omitted ${mapped.failures.length} source-backed row(s): ${mapped.failures.join(" ")}`,
      });
    }
    return mapped.value;
  });
}

function retargetedDocumentNotice(): Diagnostic {
  return {
    source: "aurelia", severity: DiagnosticSeverity.Information, code: "retargeted-open-document",
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    message: "The link to this file changed while it was open. Preserve your draft and reopen the file to check the current target.",
  };
}

/** A stable conflict calls for neither a cancellation retry nor a clean bill of health. */
function conflictingDocumentNotice(): Diagnostic {
  return {
    source: "aurelia", severity: DiagnosticSeverity.Information, code: "conflicting-open-document",
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    message: "Two open documents disagree about this file. Close the duplicate so Aurelia can check this buffer.",
  };
}

/** Both readers use the same presentation and native-client policy. Only
 * the ordinary pull above publishes a report or advances a result ID. */
function mapAppFile(
  ctx: ServerContext, operation: SemanticRuntimeLspOperation, document: TextDocument,
  projectKey: string, filePath: string, answer: Awaited<ReturnType<SemanticRuntimeLspOperation["appDiagnostics"]>>,
) {
  const mapped = mapSemanticRuntimeAppDiagnostics(answer, document, ctx.documentUris,
    uri => operation.documents.lookupReadableDocument(uri),
    { clientOwnsTypeScriptProgramDiagnostics: ctx.typeScriptProgramDiagnostics === "client" });
  if (!isSemanticBuildConfigurationFile(filePath)) return mapped;
  return { ...mapped, value: [...mapped.value, ...buildProfileDiagnostics(ctx, operation, projectKey, document.uri)] };
}

/** Ask boot for effective settings, not for the contents of a nearby JSON file.
 * With no owner, only an applied exclusion under a single project is evidence.
 * Do not turn that project into an owner or infer that the user meant to exclude the file. */
async function checkConfiguration(
  ctx: ServerContext, operation: SemanticRuntimeLspOperation, file: string, owner?: SourceOwnershipOwner,
): Promise<ActiveFileCheckConfiguration | undefined> {
  const { documentUris } = ctx;
  const workspace = documentUris.workspaceRoot;
  if (!workspace || !isHostPathAtOrUnder(file, workspace)) return;
  const configUri = (root: string) => documentUris.uriForHostPath(path.join(root, AURELIA_PROJECT_CONFIGURATION_FILE_NAME));
  const candidates: string[] = [];
  if (owner) {
    const root = documentUris.authoredHostPath(owner.rootUri);
    if (root == null || !isHostPathAtOrUnder(root, workspace)) return;
    candidates.push(configUri(root));
  } else {
    // Exact paths filter the existing configuration inventory. No filesystem walk.
    for (let root = path.dirname(file); isHostPathAtOrUnder(root, workspace); root = path.dirname(root)) {
      candidates.push(configUri(root));
      if (root === path.dirname(root)) break;
    }
  }
  const answer = await operation.nativeProjectConfigurations(candidates);
  if (answer.result !== SemanticRuntimeAnswerResult.Answered) return;
  const matches = answer.value.rows.filter(row => owner
    ? row.projectKey === owner.projectKey && documentUris.sameDocument(row.projectRootDir, owner.rootUri)
      && row.diagnosticCount > 0
    : row.appliedExcludedSourceRootDirs.some(root => isHostPathAtOrUnder(file, root)));
  if (matches.length !== 1) return;
  const row = matches[0]!;
  const { projectRootDir, filePath, projectKey, applicationState, unappliedSourceScope, diagnosticCount } = row;
  if (!isHostPathAtOrUnder(projectRootDir, workspace) || !isHostPathAtOrUnder(file, projectRootDir)
    || !documentUris.sameDocument(filePath, configUri(projectRootDir))) return;
  const excluded = !owner && row.appliedExcludedSourceRootDirs.find(root => isHostPathAtOrUnder(file, root));
  const { directPath } = reviewWorkspace(documentUris);
  return {
    projectKey, rootUri: documentUris.uriForHostPath(projectRootDir), applicationState, unappliedSourceScope, diagnosticCount,
    source: directPath(projectRootDir) && directPath(filePath) ? reviewLocations(ctx, operation)(null, filePath) : null,
    ...(!excluded ? {} : { excludedRoot: path.relative(projectRootDir, excluded).replaceAll("\\", "/") }),
  };
}

/** An explicit check of one open buffer. Project admission alone does not
 * establish that the diagnostic scan represented this template. */
export async function handleActiveFileCheck(
  ctx: ServerContext, params: ActiveFileCheckParams, operation: SemanticRuntimeLspOperation,
): Promise<ActiveFileCheckResponse> {
  if (typeof params?.uri !== "string" || !params.uri || !Number.isSafeInteger(params.documentVersion)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Check Active File needs an open document URI and version.");
  }
  const { uri, documentVersion } = params;
  const file = ctx.documentUris.authoredHostPath(uri);
  if (!file
    || ![SourceLanguage.Html, SourceLanguage.JavaScript, SourceLanguage.TypeScript].includes(inferSourceLanguage(file))) {
    return { status: "unavailable" };
  }
  const source = readRequestedDocument(ctx, operation, params);
  if (source.status !== "current") return { status: "stale" };
  const { document } = source;
  const membership = await operation.authoredSourceOwnership(uri);
  if (membership.result !== SemanticRuntimeAnswerResult.Answered || !ctx.documentUris.sameDocument(membership.value.sourceFilePath, uri)) {
    return { status: "unavailable" };
  }
  const owners = membership.value.owners.map(({ projectKey, projectRootDir, projectPath, role }) => ({
    projectKey, rootUri: ctx.documentUris.uriForHostPath(projectRootDir), projectPath, role,
  }));
  if (owners.length > 1) return { uri, documentVersion, status: "ambiguous", owners };
  const owner = owners[0];
  const configuration = await checkConfiguration(ctx, operation, file, owner);
  if (!owner) return { uri, documentVersion, status: "unowned", owners, configuration };
  const answer = await operation.appDiagnostics(document);
  if (answer.result !== SemanticRuntimeAnswerResult.Answered || !answer.analysisBasis?.revision) return { status: "unavailable" };
  const mapped = mapAppFile(ctx, operation, document, owner.projectKey, file, answer);
  const { request, representation, appResources, authoringResources, sharedFiles, discoveryTruncated } = answer.value.templateScope;
  const limits: string[] = (answer.diagnosticOmissions ?? []).map(reason => {
    switch (reason) {
      case "source-discovery": return "Source discovery stopped before checking the entire project.";
      case "authoring-template-limit": return "Some template owners could not be checked.";
      case "unresolved-registration": return "Unresolved registrations may hide template findings.";
      case "binding-observation": return "Binding observation was not checked.";
    }
  });
  if (!limits.length && answer.coverage !== SemanticRuntimeAnswerCoverage.Complete) limits.push("The check has incomplete coverage.");
  if (mapped.failures.length) limits.push("Some findings could not be located in the source.");
  const review = {
    uri, documentVersion, owner, limits, configuration,
    templateScope: { request, representation, appResources, authoringResources, sharedFiles, discoveryTruncated },
    count: mapped.value.length,
    findings: mapped.value.slice(0, 8).map(({ range, code, message, severity }) => ({ range, code, message, severity })),
  };
  return { ...review, status: "checked", evidenceKey: stableDigest({ review, revision: answer.analysisBasis.revision }) };
}

function isClientOwnedProjectConfigurationParserDiagnostic(
  diagnosticKind: string,
): boolean {
  return diagnosticKind === "aurelia-project-config-syntax"
    || diagnosticKind === "aurelia-project-config-duplicate-property";
}

function isNativeProjectConfiguration(ctx: ServerContext, uri: string): boolean {
  return ctx.documentUris.hasHostFileName(uri, AURELIA_PROJECT_CONFIGURATION_FILE_NAME);
}
