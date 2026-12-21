import type { Connection, TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { NodeSemanticRuntimeProjectInputHost } from "@aurelia-ls/semantic-runtime";
import type { Logger } from "./services/types.js";
import { OpenDocumentSourceTextOverlay, type SynchronizedSourceInputs } from "./runtime/open-document-source-text-overlay.js";
import {
  checkpointSemanticRuntimeLspOperation,
  SemanticRuntimeLspRequestAbortedError,
  SemanticRuntimeLspSession,
  type SemanticRuntimeLspOpenDocumentMetadata,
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
  /**
   * Find synchronized open-document metadata anywhere in the coarse workspace,
   * including hard-excluded dependency roots. Semantic handlers must read text
   * through their operation-owned document facade instead of this lifecycle helper.
   */
  openWorkspaceDocument(uri: DocumentUri): OpenWorkspaceDocument | null;
  /** Open presentations of this canonical source with different content from the selected input. */
  conflictingPresentations(uri: DocumentUri): readonly DocumentUri[];
  competingSourceUris(): readonly DocumentUri[];
  synchronizedInputs(document: TextDocument, fileName: string): SynchronizedSourceInputs;
  /** Read the current filesystem value without applying synchronized editor overlays. */
  readWorkspaceHostFile(filePath: string): string | undefined;
}

interface OpenWorkspaceDocument extends SemanticRuntimeLspOpenDocumentMetadata {
  /** Only a linked editor can lose its target without a text change. */
  readonly linkState?: "original" | "changed";
}

export interface ServerClientSupport {
  configurationPull: boolean;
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
  const semanticRuntime = new SemanticRuntimeLspSession({
    documentUris,
    isWorkerRetiring: init.isWorkerRetiring,
    projectInputHost: new NodeSemanticRuntimeProjectInputHost(
      sourceTextOverlay,
      init.enableProjectInputCancellationCheckpoints ? () => {
        // A requester may only cancel its own work. Once the whole Worker retires,
        // no waiter needs the shared admission/reconciliation currently blocking shutdown.
        if (init.isWorkerRetiring?.()) throw new SemanticRuntimeLspRequestAbortedError("cancelled");
        checkpointSemanticRuntimeLspOperation();
      } : null,
    ),
    projectInputCurrentnessPolicy: sourceTextOverlay,
    openDocumentMetadata: (uri) => openWorkspaceDocument(uri),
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

  function openWorkspaceDocument(
    uri: DocumentUri,
  ): OpenWorkspaceDocument | null {
    if (documentUris.workspaceHostPath(uri) == null) {
      return null;
    }
    const document = sourceTextOverlay.openDocument(uri);
    if (!document) return null;
    const linkState = sourceTextOverlay.linkState(document);
    return {
      uri: document.uri,
      languageId: document.languageId,
      version: document.version,
      ...(linkState && { linkState }),
    };
  }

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
    openWorkspaceDocument,
    conflictingPresentations: (uri) => sourceTextOverlay.conflictingPresentations(uri),
    competingSourceUris: () => sourceTextOverlay.competingSourceUris(),
    synchronizedInputs: (document, fileName) => sourceTextOverlay.synchronizedInputs(document, fileName),
    readWorkspaceHostFile: (filePath) => workspaceHost.readFile(filePath),
  };
}
