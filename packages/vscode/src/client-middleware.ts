import type { CancellationToken, CodeAction, TextDocument, Uri } from "vscode";
import type { Middleware } from "vscode-languageclient/node";
import type * as LanguageClientProtocol from "vscode-languageclient/node";
import {
  AURELIA_TEMPLATE_CODE_ACTION_RESOLVE_SCHEMA,
  templateCodeActionResolveRefusalFromData,
  type TemplateCodeActionResolveRefusalKind,
} from "@aurelia-ls/language-server/protocol";
import {
  emitExtensionHostObservation,
  extensionHostTailObservationEnabled,
  nextExtensionHostObservationId,
} from "./extension-host-observation.js";
import { AureliaCommand } from "./product-contract.js";
import type { ClientLogger } from "./log.js";
import type { SupportReportService } from "./support-report.js";
import { hasSynchronizedLanguage } from "./client-languages.js";
import type { VscodeApi } from "./vscode-api.js";
import type { NativeTypeScriptProblemOwnership } from "./native-typescript-problem-ownership.js";
import {
  globalActivationTopologyOwner,
  readWorkspaceActivationTopology,
} from "./workspace-activation.js";
import {
  assertWorkspaceEditTransactionCurrent,
} from "./workspace-edit-versions.js";

type MiddlewareRawClient = {
    sendRequest<T>(method: string, params?: unknown, token?: CancellationToken): Promise<T>;
    code2ProtocolConverter: {
      asCodeActionSync(action: CodeAction): LanguageClientProtocol.CodeAction;
    };
    protocol2CodeConverter: {
      asCodeAction(action: LanguageClientProtocol.CodeAction, token: CancellationToken): Promise<CodeAction | undefined>;
    };
};

type MiddlewareLanguageClient = {
  readonly client: MiddlewareRawClient | undefined;
  /** Exact active server-process incarnation for this client and optional source URI. */
  currentIncarnation(client: MiddlewareRawClient, uri?: string): number | null;
};

export function createMiddleware(
  vscode: VscodeApi,
  logger: ClientLogger,
  client: MiddlewareLanguageClient,
  nativeOwnership?: NativeTypeScriptProblemOwnership,
  support?: Pick<SupportReportService, "acceptDiagnosticResult">,
): Middleware {
  // A dependent template can still have the same version when its owner changes.
  // Count this client's synchronized inputs, not all edits in the VS Code window.
  let inputRevision = 0;
  return {
    ...providerMiddleware(vscode, client, () => inputRevision, nativeOwnership, support),
    didOpen: (document, next) => {
      // A clean presentation can displace a linked dirty dependency. Directory links
      // preserve the leaf name; use that as a conservative invalidation filter only.
      // Physical identity and overlay authority remain the server's responsibility.
      const leaf = document.uri.path.split("/").at(-1)?.toLowerCase();
      const raw = client.client;
      if (document.isDirty || vscode.workspace.textDocuments.some(open =>
        open !== document && open.isDirty && !open.isClosed
        && open.uri.path.split("/").at(-1)?.toLowerCase() === leaf
        && (!raw || client.currentIncarnation(raw, open.uri.toString()) === client.currentIncarnation(raw, document.uri.toString()))
      )) inputRevision++;
      return next(document);
    },
    didChange: (event, next) => {
      if (event.contentChanges.length) inputRevision++;
      return next(event);
    },
    didClose: (document, next) => {
      inputRevision++;
      return next(document);
    },
    workspace: {
      didChangeWatchedFile: async (event, next) => {
        const uri = vscode.Uri.parse(event.uri);
        // Global topology events are delivered separately, but still invalidate this client's pending report.
        inputRevision++;
        const topology = readWorkspaceActivationTopology(vscode);
        if (globalActivationTopologyOwner(topology, uri) != null) {
          return;
        }
        await next(event);
      },
    },
    resolveCodeAction: async (action, token, next) => {
      if (!isAureliaTemplateCodeAction(action)) {
        // These commands already have their complete seed. A redundant server
        // resolve lets VS Code retire the action list (and its command arguments)
        // while Enter is being handled. The command still checks the current
        // document and asks the server for the explanation at invocation time.
        const command = action.command?.command;
        if (action.edit == null && (
          command === AureliaCommand.ExplainAttributeInterpretation
          || command === AureliaCommand.ExplainBindingUncertainty
          || command === AureliaCommand.ExplainFrameworkCapability
        )) return action;
        return next(action, token);
      }
      const rawClient = client.client;
      if (!rawClient) {
        return next(action, token);
      }
      const sourceUri = templateCodeActionSourceUri(action);
      const originatingIncarnation = client.currentIncarnation(rawClient, sourceUri ?? undefined);
      if (originatingIncarnation == null) {
        refuseCodeAction(vscode, logger, action.title, "the Aurelia workspace session changed");
        return action;
      }
      // VS Code resolves a lazy action immediately before applying it. Own the
      // raw request so document versions remain available until after the final
      // asynchronous protocol conversion.
      const resolved = await rawClient.sendRequest<LanguageClientProtocol.CodeAction>(
        "codeAction/resolve",
        rawClient.code2ProtocolConverter.asCodeActionSync(action),
        token,
      );
      if (token.isCancellationRequested) {
        return action;
      }
      if (client.currentIncarnation(rawClient, sourceUri ?? undefined) !== originatingIncarnation) {
        refuseCodeAction(vscode, logger, action.title, "the Aurelia workspace session changed");
        return action;
      }
      const converted = await rawClient.protocol2CodeConverter.asCodeAction(resolved, token);
      if (token.isCancellationRequested) {
        return action;
      }
      if (client.currentIncarnation(rawClient, sourceUri ?? undefined) !== originatingIncarnation) {
        refuseCodeAction(vscode, logger, action.title, "the Aurelia workspace session changed");
        return action;
      }
      const refusal = templateCodeActionResolveRefusalFromData(resolved.data);
      if (refusal != null) {
        refuseCodeAction(
          vscode,
          logger,
          action.title,
          refusal.reason,
          templateCodeActionRefusalRecovery(refusal.kind),
        );
        return action;
      }
      if (resolved.edit == null || converted?.edit == null) {
        refuseCodeAction(
          vscode,
          logger,
          action.title,
          "the action is no longer applicable",
        );
        return action;
      }
      try {
        await assertWorkspaceEditTransactionCurrent(
          vscode,
          resolved.edit,
          "editor documents changed",
        );
      } catch (error) {
        refuseCodeAction(
          vscode,
          logger,
          action.title,
          error instanceof Error ? error.message : "editor documents changed",
        );
        return action;
      }
      if (token.isCancellationRequested) {
        return action;
      }
      if (client.currentIncarnation(rawClient, sourceUri ?? undefined) !== originatingIncarnation) {
        refuseCodeAction(vscode, logger, action.title, "the Aurelia workspace session changed");
        return action;
      }
      return converted;
    },
  };
}

function providerMiddleware(
  vscode: VscodeApi,
  client: MiddlewareLanguageClient,
  inputRevision: () => number,
  nativeOwnership?: NativeTypeScriptProblemOwnership,
  support?: Pick<SupportReportService, "acceptDiagnosticResult">,
): Pick<Middleware, "provideDiagnostics" | "provideCompletionItem"> {
  // Only this provider can attest that its own input guard withdrew an
  // otherwise successful conversion. A thrown SDK/client error cannot opt in
  // by carrying a similarly named property.
  const withdrawals = extensionHostTailObservationEnabled() ? new WeakMap<Error, number>() : null;
  const provideDiagnostics: NonNullable<Middleware["provideDiagnostics"]> = async (document, previousResultId, token, next) => {
    const requested = "uri" in document ? document : undefined;
    const uri = "uri" in document ? document.uri : document;
    const key = uri.toString();
    // On retry the SDK can pass the previous (closed) document object for the same URI.
    // Bind to the actual live instance before capturing its version; never inherit a retired result id.
    const find = () => vscode.workspace.textDocuments.find(open => !open.isClosed && open.uri.toString() === key);
    const visible = find();
    // SDK cancellation can retry by URI without re-running the document selector.
    // A switch to Plain Text relinquishes diagnostics, even if the model stayed visible.
    if (visible && !hasSynchronizedLanguage(visible)) return undefined;
    const active = visible ?? (requested?.isClosed ? undefined : requested);
    const version = active?.version;
    const previous = active !== requested ? undefined
      : nativeOwnership == null ? previousResultId : nativeOwnership.previousResultId(uri, previousResultId);
    const raw = client.client;
    const incarnation = raw && client.currentIncarnation(raw, key);
    const revision = inputRevision();
    let report;
    try {
      report = await next(active ?? uri, previous, token);
    } catch (error) {
      // didClose already marked this pull outdated. Re-throwing SDK cancellation here
      // would override that state, retry the same URI in Plain Text and mark the version
      // as pulled, suppressing the next genuine HTML didOpen at the same version.
      const current = find();
      if (current && !hasSynchronizedLanguage(current) && error instanceof vscode.CancellationError) return undefined;
      throw error;
    }
    const now = find();
    if (now && !hasSynchronizedLanguage(now)) return undefined;
    // Pull-on-change is deliberately disabled. Before the settled refresh arrives the SDK's
    // token may still be live while the converted report already describes obsolete text.
    // Cancellation reschedules a pull; an empty/unchanged substitute would silently lose work.
    const latestRevision = inputRevision();
    if (token.isCancellationRequested || active?.isClosed || active?.version !== version || now !== visible
      || revision !== latestRevision || raw !== client.client
      || (raw && incarnation != null && client.currentIncarnation(raw, key) !== incarnation)) {
      const error = new vscode.CancellationError();
      if (!token.isCancellationRequested && revision < latestRevision) withdrawals?.set(error, latestRevision);
      throw error;
    }
    const projected = nativeOwnership == null ? report : nativeOwnership.project(uri, report);
    if (projected && raw) support?.acceptDiagnosticResult(token, key, version, client.currentIncarnation(raw, key));
    return projected;
  };
  if (!withdrawals) return { provideDiagnostics };
  return {
    provideDiagnostics: async (document, previousResultId, token, next) => {
      const observationId = nextExtensionHostObservationId("host-tail-diagnostics");
      if (observationId == null) return provideDiagnostics(document, previousResultId, token, next);
      const documentIdentity = observedDocumentIdentity(document);
      emitExtensionHostObservation({
        source: "language-client-provider",
        observationId,
        phase: "request",
        operation: "diagnostics",
        epochMilliseconds: Date.now(),
        monotonicMilliseconds: performance.now(),
        ...documentIdentity,
        inputRevision: inputRevision(),
        previousResultIdPresent: previousResultId !== undefined,
      });
      try {
        const report = await provideDiagnostics(document, previousResultId, token, next);
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "response",
          operation: "diagnostics",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          reportKind: report?.kind ?? "null",
          itemCount: report != null && "items" in report ? report.items.length : null,
          resultIdPresent: report?.resultId != null,
          cancellationRequested: token.isCancellationRequested,
        });
        return report;
      } catch (error) {
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "failed",
          operation: "diagnostics",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          cancellationRequested: token.isCancellationRequested,
          errorName: error instanceof Error ? error.name : "Error",
          serverRetriggerRequested: diagnosticServerRetriggerRequested(error),
          withdrawnAtInputRevision: error instanceof Error ? withdrawals.get(error) : undefined,
        });
        throw error;
      }
    },
    provideCompletionItem: async (document, position, context, token, next) => {
      const observationId = nextExtensionHostObservationId("host-tail-completion");
      if (observationId == null) return next(document, position, context, token);
      const documentIdentity = observedDocumentIdentity(document);
      emitExtensionHostObservation({
        source: "language-client-provider",
        observationId,
        phase: "request",
        operation: "completion",
        epochMilliseconds: Date.now(),
        monotonicMilliseconds: performance.now(),
        ...documentIdentity,
        line: position.line,
        character: position.character,
      });
      try {
        const result = await next(document, position, context, token);
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "response",
          operation: "completion",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          itemCount: Array.isArray(result) ? result.length : result?.items.length ?? 0,
          isIncomplete: Array.isArray(result) || result == null ? false : result.isIncomplete,
          cancellationRequested: token.isCancellationRequested,
        });
        return result;
      } catch (error) {
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "failed",
          operation: "completion",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          cancellationRequested: token.isCancellationRequested,
          errorName: error instanceof Error ? error.name : "Error",
        });
        throw error;
      }
    },
  };
}

function observedDocumentIdentity(document: TextDocument | Uri): {
  readonly uri: string;
  readonly documentVersion: number | null;
} {
  return "uri" in document
    ? { uri: document.uri.toString(), documentVersion: document.version }
    : { uri: document.toString(), documentVersion: null };
}

function diagnosticServerRetriggerRequested(error: unknown): boolean {
  try {
    if (error == null || typeof error !== "object" || !("data" in error)) return false;
    const data = error.data;
    return data != null
      && typeof data === "object"
      && "retriggerRequest" in data
      && data.retriggerRequest === true;
  } catch {
    return false;
  }
}

function isAureliaTemplateCodeAction(action: CodeAction): boolean {
  const data = (action as CodeAction & { readonly data?: unknown }).data;
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }
  const semanticRuntime = (data as Record<string, unknown>)["semanticRuntime"];
  if (semanticRuntime == null || typeof semanticRuntime !== "object" || Array.isArray(semanticRuntime)) {
    return false;
  }
  const resolve = (semanticRuntime as Record<string, unknown>)["resolve"];
  return resolve != null
    && typeof resolve === "object"
    && !Array.isArray(resolve)
    && (resolve as Record<string, unknown>)["schema"] === AURELIA_TEMPLATE_CODE_ACTION_RESOLVE_SCHEMA;
}

function templateCodeActionSourceUri(action: CodeAction): string | null {
  const data = (action as CodeAction & { readonly data?: unknown }).data;
  if (data == null || typeof data !== "object" || Array.isArray(data)) return null;
  const semanticRuntime = (data as Record<string, unknown>)["semanticRuntime"];
  if (semanticRuntime == null || typeof semanticRuntime !== "object" || Array.isArray(semanticRuntime)) return null;
  const resolve = (semanticRuntime as Record<string, unknown>)["resolve"];
  if (resolve == null || typeof resolve !== "object" || Array.isArray(resolve)) return null;
  const textDocument = (resolve as Record<string, unknown>)["textDocument"];
  if (textDocument == null || typeof textDocument !== "object" || Array.isArray(textDocument)) return null;
  const uri = (textDocument as Record<string, unknown>)["uri"];
  return typeof uri === "string" ? uri : null;
}

function refuseCodeAction(
  vscode: VscodeApi,
  logger: ClientLogger,
  title: string,
  reason: string,
  recovery = "Request the code action again.",
): void {
  logger.warn(`[codeAction] '${title}' was not applied because ${reason}`);
  void vscode.window.showWarningMessage(
    `Aurelia code action was not applied because ${reason}. ${recovery}`,
  );
}

function templateCodeActionRefusalRecovery(kind: TemplateCodeActionResolveRefusalKind): string {
  switch (kind) {
    case "sourceDocumentUnavailable":
      return "Restore or reopen the source document before requesting another code action.";
    case "semanticPlanNoLongerMatches":
      return "Review the current source, then request a fresh code action.";
    case "semanticPlanAmbiguous":
      return "Disambiguate the current source before requesting another code action.";
    case "editMappingFailed":
      return "Review the current source and make the change manually.";
  }
}
