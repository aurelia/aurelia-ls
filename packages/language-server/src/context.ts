import type { Connection, TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { NodeSemanticRuntimeProjectInputHost } from "@aurelia-ls/semantic-runtime";
import type { Logger } from "./services/types.js";
import { OpenDocumentSourceTextOverlay, type EditorPresentations } from "./runtime/open-document-source-text-overlay.js";
import { WatchedFileValues } from "./runtime/watched-file-values.js";
import {
  checkpointSemanticRuntimeLspOperation,
  SemanticRuntimeLspRequestAbortedError,
  SemanticRuntimeLspSession,
} from "./runtime/semantic-runtime-session.js";
import {
  WorkspaceDocumentUris,
  type DocumentUri,
} from "./utils/document-uri.js";
import type {
  ProjectConfigurationParserDiagnosticsOwner,
  RouterComparison,
  TypeScriptProgramDiagnosticsOwner,
} from "./protocol.js";
import { LanguageServerSupportLedger } from "./support-snapshot.js";
import { observeWorkerInputCheckpoint } from "./worker-request-timing.js";

/**
 * Shared server context passed to all handlers.
 * Holds references to core services and provides workspace utilities.
 */
export interface ServerContext {
  readonly isWorkerRetiring?: () => boolean;
  readonly connection: Connection;
  readonly documents: TextDocuments<TextDocument>;
  readonly logger: Logger;
  readonly semanticRuntime: SemanticRuntimeLspSession;
  readonly supportLedger: LanguageServerSupportLedger;
  readonly clientSupport: ServerClientSupport;
  readonly documentUris: WorkspaceDocumentUris;

  readonly workspaceRoot: string | null;
  /** Client can preserve CodeAction.data and lazily resolve the edit property. */
  clientSupportsCodeActionResolveEdit: boolean;
  /** Owner of native configuration parser diagnostics for this transport. */
  projectConfigurationParserDiagnostics: ProjectConfigurationParserDiagnosticsOwner;
  /** Owner of ordinary TypeScript Program diagnostics for this transport. */
  typeScriptProgramDiagnostics: TypeScriptProgramDiagnosticsOwner;
  /** Hover policy only. Never change the installed app's semantic rules or diagnostics. */
  routerComparison?: RouterComparison;

  configureWorkspace(
    rootUri: DocumentUri,
    excludedRootUris?: readonly DocumentUri[],
    projectRootHintUris?: readonly DocumentUri[],
  ): void;

  ownsDocument(uri: DocumentUri): boolean;
  /** Editor identity only. Semantic text comes from the operation's document facade. */
  readonly presentations: EditorPresentations;
  /** Without a host that can see intervening pulls, always honor the notification. */
  readonly watchedValues?: Pick<WatchedFileValues, "isRepeatedWrite" | "forget" | "clear">;
  /** Read the current filesystem value without applying synchronized editor overlays. */
  readWorkspaceHostFile(filePath: string): string | undefined;
}

export interface ServerClientSupport {
  configurationPull: boolean;
  hoverPolicy?: boolean;
  configurationChangeRegistration: boolean;
  inlayHintRefresh: boolean;
  semanticTokensRefresh: boolean;
  diagnosticRefresh: boolean;
}

export interface ServerContextInit {
  connection: Connection;
  documents: TextDocuments<TextDocument>;
  logger: Logger;
  /** Enable host-read cancellation polling for transports that can update tokens while JavaScript is busy. */
  enableProjectInputCancellationCheckpoints?: boolean;
  /** One-way lifetime signal separate from the per-request cancellation token. */
  isWorkerRetiring?: () => boolean;
}

export function createServerContext(init: ServerContextInit): ServerContext {
  const { connection, documents, logger } = init;

  const documentUris = new WorkspaceDocumentUris();
  const sourceTextOverlay = new OpenDocumentSourceTextOverlay(documents, documentUris);
  const workspaceHost = new NodeSemanticRuntimeProjectInputHost();
  const watchedValues = new WatchedFileValues(
    documentUris,
    sourceTextOverlay,
    init.enableProjectInputCancellationCheckpoints ? () => {
      // A requester may only cancel its own work. Once the whole Worker retires,
      // no waiter needs the shared admission/reconciliation currently blocking shutdown.
      if (init.isWorkerRetiring?.()) throw new SemanticRuntimeLspRequestAbortedError("cancelled");
      checkpointSemanticRuntimeLspOperation();
      observeWorkerInputCheckpoint();
    } : undefined,
  );
  const semanticRuntime = new SemanticRuntimeLspSession({
    documentUris,
    isWorkerRetiring: init.isWorkerRetiring,
    projectInputHost: watchedValues,
    projectInputCurrentnessPolicy: sourceTextOverlay,
    openDocumentMetadata: (uri) => sourceTextOverlay.metadata(uri),
    activeTemplateIdentity: (fileName) => sourceTextOverlay.activeTemplateIdentity(fileName),
    linkedPresentationUri: (fileName) => sourceTextOverlay.linkedPresentationUri(fileName),
    publishEffect: (effect) => {
      switch (effect.kind) {
        case "log":
          logger[effect.level](effect.message);
          return;
        case "show-message":
          return connection.sendNotification("window/showMessage", {
            type: effect.type,
            message: effect.message,
          });
      }
    },
  });
  const supportLedger = new LanguageServerSupportLedger();
  const clientSupport: ServerClientSupport = {
    configurationPull: false,
    configurationChangeRegistration: false,
    inlayHintRefresh: false,
    semanticTokensRefresh: false,
    diagnosticRefresh: false,
  };

  return {
    connection,
    isWorkerRetiring: init.isWorkerRetiring,
    documents,
    logger,
    semanticRuntime,
    supportLedger,
    clientSupport,
    documentUris,

    get workspaceRoot() { return documentUris.workspaceRoot; },
    configureWorkspace(rootUri, excludedRootUris = [], projectRootHintUris = []) {
      documentUris.configure(rootUri, excludedRootUris);
      watchedValues.clear();
      sourceTextOverlay.reindexOpenDocuments();
      const projectRootHints = projectRootHintUris.map((uri) => {
        const hostPath = documentUris.workspaceHostPath(uri);
        if (hostPath == null) {
          throw new Error(`Project root hint '${uri}' is not inside workspace '${rootUri}'.`);
        }
        return hostPath;
      });
      semanticRuntime.configureWorkspace(projectRootHints);
    },
    clientSupportsCodeActionResolveEdit: false,
    projectConfigurationParserDiagnostics: "semantic-runtime",
    typeScriptProgramDiagnostics: "semantic-runtime",

    ownsDocument: (uri) => documentUris.ownsDocument(uri),
    presentations: sourceTextOverlay,
    watchedValues,
    readWorkspaceHostFile: (filePath) => workspaceHost.readFile(filePath),
  };
}
