import type {
  SemanticRuntimeLspGeneration,
  SemanticRuntimeLspOperation,
} from "../../src/runtime/semantic-runtime-session.js";
import { SourceDocument } from "../../src/runtime/source-document.js";

export const testAnalysisGeneration: SemanticRuntimeLspGeneration = {
  requestEpoch: 0,
  workspaceGeneration: 0,
  sourceWorldRevision: "semantic-source-world:test",
  fingerprint: "semantic-runtime:test",
};

interface TestOperationOverrides {
  readonly documents?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export function createTestOperation(
  overrides: TestOperationOverrides = {},
): SemanticRuntimeLspOperation {
  const { documents, ...operationOverrides } = overrides;
  return {
    generation: testAnalysisGeneration,
    documents: {
      openDocument: () => null,
      ensureProgramDocument: () => null,
      lookupDocumentSnapshot: () => null,
      lookupWorkspaceDocument: () => null,
      lookupReadableDocument: () => null,
      ...documents,
    },
    deferEffect: () => {},
    workspaceSummary: unsupportedTestOperationMethod,
    projectCandidates: unsupportedTestOperationMethod,
    sourceFiles: unsupportedTestOperationMethod,
    authoredSourceOwnership: unsupportedTestOperationMethod,
    buildProfile: unsupportedTestOperationMethod,
    frameworkReport: unsupportedTestOperationMethod,
    routerMigration: unsupportedTestOperationMethod,
    routerMigrationSites: unsupportedTestOperationMethod,
    routerMigrationEdit: unsupportedTestOperationMethod,
    nativeProjectConfigurations: unsupportedTestOperationMethod,
    analysisLimitations: unsupportedTestOperationMethod,
    frameworkCapabilityExplanation: unsupportedTestOperationMethod,
    bindingUncertaintyExplanation: unsupportedTestOperationMethod,
    attributeInterpretationExplanation: unsupportedTestOperationMethod,
    projectConfigurationDiagnostics: unsupportedTestOperationMethod,
    templateCompletions: unsupportedTestOperationMethod,
    appDiagnostics: unsupportedTestOperationMethod,
    navigationContext: unsupportedTestOperationMethod,
    templateHover: unsupportedTestOperationMethod,
    templateCursorInfo: unsupportedTestOperationMethod,
    templateReferences: unsupportedTestOperationMethod,
    templateRename: unsupportedTestOperationMethod,
    templateRenameFromTypeScript: unsupportedTestOperationMethod,
    templateDiagnosticAbsentAt: unsupportedTestOperationMethod,
    templateCodeActions: unsupportedTestOperationMethod,
    resourceDefinitions: unsupportedTestOperationMethod,
    resourceInventory: unsupportedTestOperationMethod,
    projectsOwningDocument: unsupportedTestOperationMethod,
    templateResourceAvailability: unsupportedTestOperationMethod,
    resourceAvailabilityExplanation: unsupportedTestOperationMethod,
    templateDocumentOwnership: unsupportedTestOperationMethod,
    templateInlayHints: unsupportedTestOperationMethod,
    templateSemanticTokens: unsupportedTestOperationMethod,
    templateFoldingRanges: unsupportedTestOperationMethod,
    ...operationOverrides,
  } as unknown as SemanticRuntimeLspOperation;
}

function unsupportedTestOperationMethod(..._args: readonly unknown[]): never {
  throw new Error("Test semantic-runtime LSP operation method was not configured.");
}

export const testOperation = createTestOperation();

interface LegacyHandlerTestContext {
  readonly semanticRuntime?: Readonly<Record<string, unknown>>;
  readonly openDocument?: (uri: string) => unknown;
  readonly ensureProgramDocument?: (uri: string) => unknown;
  readonly lookupDocumentSnapshot?: (uri: string) => unknown;
  readonly lookupWorkspaceDocument?: (uri: string) => SourceDocument | null;
  readonly lookupText?: (uri: string) => string | null;
  readonly logger?: Readonly<Record<string, ((message: string) => void) | undefined>>;
  readonly connection?: {
    readonly sendNotification?: (method: string, params: unknown) => unknown;
  };
}

/** Adapt existing handler-test fakes while production source reads move onto an operation. */
export function createContextTestOperation(
  ctx: LegacyHandlerTestContext,
): SemanticRuntimeLspOperation {
  return createTestOperation({
    ...ctx.semanticRuntime,
    documents: {
      openDocument: (uri: string) => ctx.openDocument?.(uri) ?? null,
      ensureProgramDocument: (uri: string) => ctx.ensureProgramDocument?.(uri) ?? null,
      lookupDocumentSnapshot: (uri: string) => ctx.lookupDocumentSnapshot?.(uri) ?? null,
      lookupWorkspaceDocument: (uri: string) =>
        ctx.lookupWorkspaceDocument?.(uri) ?? testSourceDocument(uri, ctx.lookupText?.(uri) ?? null),
      lookupReadableDocument: (uri: string) => testSourceDocument(uri, ctx.lookupText?.(uri) ?? null),
    },
    deferEffect: (effect: unknown) => publishTestEffect(ctx, effect),
  });
}

export function testSourceDocument(uri: string, text: string | null): SourceDocument | null {
  const snapshot = textSnapshot(uri, text);
  return snapshot == null ? null : new SourceDocument(snapshot);
}

function textSnapshot(uri: string, text: string | null) {
  if (text == null) return null;
  return {
    uri,
    languageId: uri.toLowerCase().endsWith(".ts") ? "typescript" : "html",
    version: null,
    text,
  };
}

function publishTestEffect(ctx: LegacyHandlerTestContext, effect: unknown): void {
  if (effect == null || typeof effect !== "object" || !("kind" in effect)) return;
  if (effect.kind === "log" && "level" in effect && "message" in effect) {
    const level = String(effect.level);
    const message = String(effect.message);
    ctx.logger?.[level]?.(message);
    return;
  }
  if (effect.kind === "show-message" && "type" in effect && "message" in effect) {
    ctx.connection?.sendNotification?.("window/showMessage", {
      type: effect.type,
      message: String(effect.message),
    });
  }
}
