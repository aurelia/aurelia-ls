import {
  linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ManagedSemanticWorkspaceOperationStaleError,
  NodeSemanticRuntimeProjectInputHost,
  SemanticSourceWorldCurrentnessKind,
} from "@aurelia-ls/semantic-runtime";
import {
  CodeActionKind,
  ErrorCodes,
  FileChangeType,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  handleInitialize,
  readLifecycleSupportSnapshot,
  registerLifecycleHandlers,
  runServerOperation,
  scheduleAnalysisRefreshForRequestCurrentness,
} from "../../src/handlers/lifecycle.js";
import { SemanticRuntimeLspRequestAbortedError } from "../../src/runtime/semantic-runtime-session.js";
import { OpenDocumentSourceTextOverlay } from "../../src/runtime/open-document-source-text-overlay.js";
import { WatchedFileValues } from "../../src/runtime/watched-file-values.js";
import { runSemanticRuntimeRequest } from "../../src/handlers/request-guard.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { LanguageServerSupportLedger } from "../../src/support-snapshot.js";

const workspaceRoot = path.resolve("test-workspace");
const workspaceUri = pathToFileURL(workspaceRoot).toString();

function workspaceFileUri(relativePath: string): string {
  return pathToFileURL(path.resolve(workspaceRoot, relativePath)).toString();
}

function createGeneration(sourceGeneration = 0, workspaceGeneration = 0) {
  return {
    requestEpoch: sourceGeneration,
    workspaceGeneration,
    sourceGeneration,
    sourceWorldRevision: `source-world:${sourceGeneration}`,
    fingerprint: `semantic-runtime:test:workspace-${workspaceGeneration}:source-${sourceGeneration}`,
  };
}

type DocumentEvent = { document: TextDocument };
type WatchedFilesEvent = { changes: Array<{ uri: string; type: FileChangeType }> };

function createLifecycleHarness() {
  let generation = createGeneration();
  const openDocuments = new Map<string, TextDocument>();
  const hostFiles = new Map<string, string>();
  const documentUris = new WorkspaceDocumentUris();
  documentUris.configure(workspaceUri);
  const handlers: {
    initialized?: () => void;
    shutdown?: () => Promise<void>;
    configuration?: () => void;
    watchedFiles?: (event: WatchedFilesEvent) => void;
    open?: (event: DocumentEvent) => void;
    change?: (event: DocumentEvent) => void;
    close?: (event: DocumentEvent) => void;
  } = {};

  const semanticRuntime = {
    configureWorkspace: vi.fn(),
    mayDependOnFileContent: vi.fn((_filePath: string) => true),
    releaseSynchronizedFile: vi.fn(),
    recordProjectTopologyChanged: vi.fn(() => {
      generation = createGeneration(generation.sourceGeneration + 1, generation.workspaceGeneration + 1);
      return generation;
    }),
    recordSourceTextChanged: vi.fn(() => {
      generation = createGeneration(generation.sourceGeneration + 1, generation.workspaceGeneration);
      return generation;
    }),
    recordProjectConfigurationChanged: vi.fn(() => {
      generation = createGeneration(generation.sourceGeneration + 1, generation.workspaceGeneration);
      return generation;
    }),
    runRequest: vi.fn(async (
      _isCancellationRequested: (() => boolean) | null,
      request: (operation: { readonly generation: ReturnType<typeof createGeneration> }) => unknown,
    ) => await request({ generation })),
    invalidateRequests: vi.fn(() => {
      generation = createGeneration(generation.sourceGeneration + 1, generation.workspaceGeneration);
    }),
    dispose: vi.fn(async () => undefined),
  };
  const connection = {
    onInitialize: vi.fn(),
    onInitialized: vi.fn((handler: () => void) => { handlers.initialized = handler; }),
    onShutdown: vi.fn((handler: () => Promise<void>) => { handlers.shutdown = handler; }),
    onDidChangeConfiguration: vi.fn((handler: () => void) => { handlers.configuration = handler; }),
    onDidChangeWatchedFiles: vi.fn((handler: (event: WatchedFilesEvent) => void) => {
      handlers.watchedFiles = handler;
    }),
    sendNotification: vi.fn(async (_method: string, _params: unknown) => undefined),
    client: { register: vi.fn(async () => undefined) },
    languages: {
      diagnostics: { refresh: vi.fn(async () => undefined) },
      inlayHint: { refresh: vi.fn(async () => undefined) },
      semanticTokens: { refresh: vi.fn(async () => undefined) },
    },
  };
  const documents = {
    get: vi.fn((uri: string) => openDocuments.get(documentUris.key(uri)) ?? null),
    all: vi.fn(() => [...openDocuments.values()]),
    onDidOpen: vi.fn((handler: (event: DocumentEvent) => void) => { handlers.open = handler; }),
    onDidChangeContent: vi.fn((handler: (event: DocumentEvent) => void) => { handlers.change = handler; }),
    onDidClose: vi.fn((handler: (event: DocumentEvent) => void) => { handlers.close = handler; }),
  };
  const clientSupport = {
    configurationPull: false,
    configurationChangeRegistration: false,
    diagnosticRefresh: false,
    inlayHintRefresh: false,
    semanticTokensRefresh: false,
  };
  const logger = {
    log: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const ctx = {
    connection,
    documents,
    documentUris,
    semanticRuntime,
    clientSupport,
    logger,
    supportLedger: new LanguageServerSupportLedger(),
    clientSupportsCodeActionResolveEdit: false,
    projectConfigurationParserDiagnostics: "semantic-runtime",
    typeScriptProgramDiagnostics: "semantic-runtime",
    routerComparison: undefined,
    get workspaceRoot() { return documentUris.workspaceRoot; },
    configureWorkspace: vi.fn((
      rootUri: string,
      excludedRootUris: readonly string[] = [],
      _projectRootHintUris: readonly string[] = [],
    ) => {
      documentUris.configure(rootUri, excludedRootUris);
      semanticRuntime.configureWorkspace();
    }),
    ownsDocument: (uri: string) => documentUris.ownsDocument(uri),
    presentations: {
      metadata: (uri: string) => documentUris.workspaceHostPath(uri) == null
        ? null : openDocuments.get(documentUris.key(uri)) ?? null,
      watchedInputs: (uri: string) => openDocuments.has(documentUris.key(uri)) ? [] : null,
      inspect: () => null,
      synchronizedInputs: (_document: TextDocument, fileName: string) => ({ paths: [fileName], competingAlias: false }),
    },
    readWorkspaceHostFile: vi.fn((filePath: string) => hostFiles.get(path.resolve(filePath))),
    openDocument: (uri: string) => documentUris.ownsDocument(uri)
      ? openDocuments.get(documentUris.key(uri)) ?? null
      : null,
    lookupText: vi.fn(() => null),
  };

  registerLifecycleHandlers(ctx as never);

  return {
    ctx,
    handlers,
    semanticRuntime,
    connection,
    clientSupport,
    emitOpen(document: TextDocument) {
      openDocuments.set(documentUris.key(document.uri), document);
      handlers.open?.({ document });
    },
    synchronize(document: TextDocument) {
      openDocuments.set(documentUris.key(document.uri), document);
      handlers.change?.({ document });
    },
    close(document: TextDocument) {
      openDocuments.delete(documentUris.key(document.uri));
      handlers.close?.({ document });
    },
    watch(changes: WatchedFilesEvent["changes"]) {
      handlers.watchedFiles?.({ changes });
    },
    setHostFile(uri: string, text: string | undefined) {
      const filePath = documentUris.workspaceHostPath(uri);
      if (filePath == null) throw new Error(`Cannot set a host file outside the workspace: ${uri}`);
      if (text == null) {
        hostFiles.delete(path.resolve(filePath));
      } else {
        hostFiles.set(path.resolve(filePath), text);
      }
    },
  };
}

function document(
  uri = workspaceFileUri("src/my-app.html"),
  version = 1,
  text = "<template></template>",
): TextDocument {
  const languageId = uri.endsWith(".html")
    ? "html"
    : uri.endsWith(".json") ? "json" : "typescript";
  return TextDocument.create(uri, languageId, version, text);
}

describe("watch impact receipts", () => {
  const schema = "aurelia-watch-impact/1";
  function trigger(watchImpact?: string) {
    const h = createLifecycleHarness();
    const { capabilities } = handleInitialize(h.ctx as never, {
      rootUri: workspaceUri, capabilities: {}, initializationOptions: { watchImpact },
    } as never);
    const change: WatchedFilesEvent["changes"][number] = { uri: workspaceFileUri("src/app.ts"), type: FileChangeType.Changed };
    const offer = (marker: unknown, changes = [change]) => {
      const event = { changes, aureliaWatchImpact: marker };
      h.handlers.watchedFiles!(event);
    };
    return { ...h, capabilities, offer };
  }

  afterEach(() => vi.useRealTimers());

  test("acknowledges only explicitly negotiated batches after processing, without echoing any source", async () => {
    vi.useFakeTimers();
    const h = trigger(schema);
    expect(h.capabilities.experimental).toEqual({ aureliaWatchImpact: schema });
    h.offer({ schema, id: 1, ignored: "private" });
    expect(h.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.connection.sendNotification.mock.calls).toEqual([["aurelia/watchImpact", { schema, id: 1, changed: true }]]);
    h.semanticRuntime.mayDependOnFileContent.mockReturnValue(false);
    h.offer({ schema, id: 2 });
    h.offer({ schema, id: 3 }, [{ uri: workspaceFileUri("src/new-view.html"), type: FileChangeType.Created }]);
    h.offer({ schema, id: 4 }, [{ uri: workspaceFileUri("tsconfig.json"), type: FileChangeType.Changed }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.connection.sendNotification.mock.calls.slice(1)).toEqual([
      ["aurelia/watchImpact", { schema, id: 2, changed: false }],
      ["aurelia/watchImpact", { schema, id: 3, changed: true }],
      ["aurelia/watchImpact", { schema, id: 4, changed: true }],
    ]);
  });

  test("never grants an unchanged receipt on errors, malformed markers or to an older client", async () => {
    vi.useFakeTimers();
    for (const version of [undefined, "older"]) {
      const h = trigger(version);
      expect(h.capabilities.experimental).toBeUndefined();
      h.offer({ schema, id: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.connection.sendNotification).not.toHaveBeenCalled();
      expect(h.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledOnce();
    }
    const h = trigger(schema);
    h.semanticRuntime.mayDependOnFileContent.mockImplementationOnce(() => { throw new Error("failed read"); });
    expect(() => h.offer({ schema, id: 1 })).toThrow("failed read");
    for (const marker of [null, { schema, id: 0 }, { schema, id: 1.5 }, { schema: "new", id: 2 }]) h.offer(marker);
    h.offer({ schema, id: 3 }, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.connection.sendNotification).not.toHaveBeenCalled();
  });
});

describe("initialization", () => {
  test("resolves a workspace folder and records supported refresh capabilities", () => {
    const harness = createLifecycleHarness();
    const fallbackRootUri = pathToFileURL(path.resolve("workspace")).toString();

    const result = handleInitialize(harness.ctx as never, {
      rootUri: null,
      workspaceFolders: [{ uri: fallbackRootUri, name: "workspace" }],
      capabilities: {
        workspace: {
          configuration: true,
          didChangeConfiguration: { dynamicRegistration: true },
          diagnostics: { refreshSupport: true },
          inlayHint: { refreshSupport: true },
          semanticTokens: { refreshSupport: true },
        },
      },
    } as never);

    expect(harness.ctx.configureWorkspace).toHaveBeenCalledWith(fallbackRootUri, [], []);
    expect(harness.ctx.projectConfigurationParserDiagnostics).toBe("semantic-runtime");
    expect(harness.ctx.typeScriptProgramDiagnostics).toBe("semantic-runtime");
    expect(harness.ctx.routerComparison).toBeUndefined();
    expect(harness.clientSupport).toEqual({
      configurationPull: true,
      hoverPolicy: false,
      configurationChangeRegistration: true,
      diagnosticRefresh: true,
      inlayHintRefresh: true,
      semanticTokensRefresh: true,
    });
    expect(result.capabilities.diagnosticProvider).toEqual({
      identifier: "aurelia",
      interFileDependencies: true,
      workspaceDiagnostics: false,
    });
    expect(result.capabilities.codeActionProvider).toEqual({
      codeActionKinds: [CodeActionKind.QuickFix],
      resolveProvider: true,
    });
    expect(result.capabilities.inlayHintProvider).toBe(true);
    expect(result.capabilities.renameProvider).toEqual({ prepareProvider: true });
    expect(result.capabilities.semanticTokensProvider).toEqual(expect.objectContaining({ full: true }));
  });

  test("only omits SDK rename registration for a host explicitly owning F2", () => {
    const initialize = (clientRegistersRename: unknown) => handleInitialize(createLifecycleHarness().ctx as never, {
      rootUri: workspaceUri, initializationOptions: { clientRegistersRename }, capabilities: {},
    } as never).capabilities;
    expect(initialize(true)).not.toHaveProperty("renameProvider");
    expect(initialize(false).renameProvider).toEqual({ prepareProvider: true });
    expect(() => initialize("true")).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));
  });

  test("rejects initialization without a filesystem-backed workspace root", () => {
    const harness = createLifecycleHarness();

    expect(() => handleInitialize(harness.ctx as never, {
      rootUri: null,
      capabilities: {},
    } as never)).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));
  });

  test.each(["redesign-2595-a46dfd2565", "off"])("honors the explicit router hover setting %s without configuration pull", value => {
    const harness = createLifecycleHarness();
    handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri, initializationOptions: { routerComparison: value }, capabilities: {},
    } as never);
    expect(harness.ctx.routerComparison).toBe(value === "off" ? undefined : value);
  });

  test("configures typed nested workspace exclusions and rejects malformed topology", () => {
    const harness = createLifecycleHarness();
    const excludedUri = workspaceFileUri("packages/disabled");
    const projectRootHintUri = workspaceFileUri("packages/app");

    handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri,
      initializationOptions: {
        excludedWorkspaceRootUris: [excludedUri],
        projectRootHintUris: [projectRootHintUri],
        projectConfigurationParserDiagnostics: "client",
        typeScriptProgramDiagnostics: "client",
        routerComparison: "redesign-2595",
      },
      capabilities: {},
    } as never);
    expect(harness.ctx.configureWorkspace).toHaveBeenCalledWith(
      workspaceUri,
      [excludedUri],
      [projectRootHintUri],
    );
    expect(harness.ctx.projectConfigurationParserDiagnostics).toBe("client");
    expect(harness.ctx.typeScriptProgramDiagnostics).toBe("client");
    expect(harness.ctx.routerComparison).toBe("redesign-2595");

    expect(() => handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri,
      initializationOptions: { routerComparison: "ga" },
      capabilities: {},
    } as never)).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));

    expect(() => handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri,
      initializationOptions: { excludedWorkspaceRootUris: "not-an-array" },
      capabilities: {},
    } as never)).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));

    expect(() => handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri,
      initializationOptions: { projectRootHintUris: [42] },
      capabilities: {},
    } as never)).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));

    expect(() => handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri,
      initializationOptions: { projectConfigurationParserDiagnostics: "both" },
      capabilities: {},
    } as never)).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));

    expect(() => handleInitialize(harness.ctx as never, {
      rootUri: workspaceUri,
      initializationOptions: { typeScriptProgramDiagnostics: "both" },
      capabilities: {},
    } as never)).toThrowError(expect.objectContaining({ code: ErrorCodes.InvalidParams }));
  });
});

describe("document source authority", () => {
  test("projects bounded lifecycle invalidation and settled-wave counters", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      const source = document();
      harness.setHostFile(source.uri, "<template>host</template>");

      harness.emitOpen(source);
      harness.synchronize(source);
      const pending = readLifecycleSupportSnapshot(harness.ctx as never);
      expect(pending).toMatchObject({
        registered: true,
        pendingAnalysisRefresh: true,
        pendingAnalysisChangeKind: "source-text",
        pendingChangedSourceCount: 1,
        counters: {
          documentOpen: 1,
          documentSynchronizations: 1,
          sourceTextInvalidations: 1,
          sourceTextInvalidatedFileCount: 1,
          analysisRefreshSchedules: 1,
          analysisWavesStarted: 0,
          analysisWavesPublished: 0,
        },
      });

      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();
      expect(readLifecycleSupportSnapshot(harness.ctx as never)).toMatchObject({
        pendingAnalysisRefresh: false,
        pendingAnalysisChangeKind: null,
        pendingChangedSourceCount: 0,
        counters: {
          analysisWavesStarted: 1,
          analysisWavesPublished: 1,
        },
      });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("advances synchronized dependency inputs inside an excluded workspace subtree", async () => {
    const harness = createLifecycleHarness();
    harness.ctx.configureWorkspace(workspaceUri, [workspaceFileUri("packages/disabled")]);
    const doc = document(workspaceFileUri("packages/disabled/src/my-app.html"));

    harness.emitOpen(doc);
    harness.synchronize(doc);
    harness.close(doc);
    harness.watch([{ uri: doc.uri, type: FileChangeType.Changed }]);
    await settleAsyncWork();

    expect(harness.ctx.ownsDocument(doc.uri)).toBe(false);
    expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledTimes(3);
    expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenNthCalledWith(
      1,
      [path.resolve(workspaceRoot, "packages/disabled/src/my-app.html")],
    );
    expect(harness.semanticRuntime.recordProjectTopologyChanged).not.toHaveBeenCalled();
  });

  test("forwards excluded structural watcher events without granting authored ownership", () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      const excludedRoot = workspaceFileUri("packages/disabled");
      const markerUri = workspaceFileUri("packages/disabled/package.json");
      const sourceUri = workspaceFileUri("packages/disabled/src/dependency.ts");
      harness.ctx.configureWorkspace(workspaceUri, [excludedRoot]);

      harness.watch([
        { uri: markerUri, type: FileChangeType.Created },
        { uri: sourceUri, type: FileChangeType.Deleted },
      ]);

      expect(harness.ctx.ownsDocument(markerUri)).toBe(false);
      expect(harness.ctx.ownsDocument(sourceUri)).toBe(false);
      expect(harness.semanticRuntime.recordProjectTopologyChanged).toHaveBeenCalledWith([
        path.resolve(workspaceRoot, "packages/disabled/package.json"),
        path.resolve(workspaceRoot, "packages/disabled/src/dependency.ts"),
      ]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("ignores events outside semantic-runtime source admission", async () => {
    const harness = createLifecycleHarness();
    const doc = TextDocument.create(
      workspaceFileUri("notes.txt"),
      "html",
      1,
      "<template></template>",
    );

    harness.emitOpen(doc);
    harness.synchronize(doc);
    harness.close(doc);
    await settleAsyncWork();

    expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
    expect(harness.connection.sendNotification).not.toHaveBeenCalled();
    expect(harness.connection.languages.diagnostics.refresh).not.toHaveBeenCalled();
  });

  test("advances source text only from the synchronized-content event", () => {
    const harness = createLifecycleHarness();
    const doc = document();

    harness.emitOpen(doc);
    expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();

    harness.synchronize(doc);
    expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledOnce();
  });

  test.each([
    "src/my-app.html",
    "src/my-app.ts",
    "aurelia.project.json",
  ])("does not advance analysis when clean %s text opens, synchronizes, and closes", async (relativePath) => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      const doc = document(workspaceFileUri(relativePath), 1, "host text");
      harness.setHostFile(doc.uri, doc.getText());

      harness.emitOpen(doc);
      harness.synchronize(doc);
      harness.close(doc);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
      expect(harness.semanticRuntime.recordProjectConfigurationChanged).not.toHaveBeenCalled();
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("treats a filesystem UTF-8 BOM as encoding metadata for clean editor text", () => {
    const harness = createLifecycleHarness();
    const uri = workspaceFileUri("src/bom-template.html");
    const clean = document(uri, 1, "<template>clean</template>");
    harness.setHostFile(uri, `\uFEFF${clean.getText()}`);

    harness.emitOpen(clean);
    harness.synchronize(clean);
    harness.close(clean);

    expect(harness.semanticRuntime.releaseSynchronizedFile).toHaveBeenCalledWith(harness.ctx.documentUris.hostPath(uri));
    expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
    expect(harness.connection.sendNotification).not.toHaveBeenCalled();
  });

  test("does not erase a BOM authored into the synchronized editor buffer", () => {
    const harness = createLifecycleHarness();
    const uri = workspaceFileUri("src/authored-bom.html");
    const clean = document(uri, 1, "<template>clean</template>");
    const dirty = document(uri, 2, `\uFEFF${clean.getText()}`);
    harness.setHostFile(uri, clean.getText());

    harness.emitOpen(clean);
    harness.synchronize(clean);
    harness.synchronize(dirty);
    expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledOnce();

    harness.close(dirty);
    expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledTimes(2);
  });

  test("advances once for a dirty overlay and again when unsaved close restores different host text", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      const uri = workspaceFileUri("src/my-app.html");
      const clean = document(uri, 1, "<template>host</template>");
      const dirty = document(uri, 2, "<template>dirty</template>");
      harness.setHostFile(uri, clean.getText());

      harness.emitOpen(clean);
      harness.synchronize(clean);
      harness.synchronize(dirty);
      harness.close(dirty);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledTimes(2);
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({
          changeKind: "source-text",
          changedSourceUris: [uri],
        }),
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("does not advance again when save makes the dirty overlay the close-time host value", () => {
    const harness = createLifecycleHarness();
    const uri = workspaceFileUri("src/my-app.ts");
    const clean = document(uri, 1, "export const value = 1;");
    const dirty = document(uri, 2, "export const value = 2;");
    harness.setHostFile(uri, clean.getText());

    harness.emitOpen(clean);
    harness.synchronize(clean);
    harness.synchronize(dirty);
    harness.setHostFile(uri, dirty.getText());
    harness.close(dirty);

    expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledOnce();
  });

  test("coalesces synchronized edits into one settled analysis notification", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      harness.clientSupport.inlayHintRefresh = true;
      harness.clientSupport.semanticTokensRefresh = true;
      const doc = document();

      harness.synchronize(doc);
      harness.synchronize(document(doc.uri, 2, "<template>${value}</template>"));
      await vi.advanceTimersByTimeAsync(299);
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await settleAsyncWork();

      expect(harness.ctx.logger.error.mock.calls).toEqual([]);
      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        {
          fingerprint: "semantic-runtime:test:workspace-0:source-2",
          changeKind: "source-text",
          changedSourceUris: [doc.uri],
        },
      );
      expect(harness.connection.languages.semanticTokens.refresh).toHaveBeenCalledOnce();
      expect(harness.connection.languages.inlayHint.refresh).toHaveBeenCalledOnce();
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("publishes no analysis effects until managed egress accepts the generation", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      harness.clientSupport.inlayHintRefresh = true;
      harness.clientSupport.semanticTokensRefresh = true;
      const egress = deferred<void>();
      harness.semanticRuntime.runRequest.mockImplementationOnce(async (_probe, request) => {
        const value = await request({ generation: createGeneration(1) });
        await egress.promise;
        return value;
      });

      harness.synchronize(document());
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.runRequest).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
      expect(harness.connection.languages.diagnostics.refresh).not.toHaveBeenCalled();
      expect(harness.connection.languages.inlayHint.refresh).not.toHaveBeenCalled();
      expect(harness.connection.languages.semanticTokens.refresh).not.toHaveBeenCalled();

      egress.resolve(undefined);
      await settleAsyncWork();

      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
      expect(harness.connection.languages.inlayHint.refresh).toHaveBeenCalledOnce();
      expect(harness.connection.languages.semanticTokens.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("discards a stale managed generation and retries from a new ingress", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      harness.semanticRuntime.runRequest.mockImplementationOnce(async (_probe, request) => {
        await request({ generation: createGeneration(1) });
        throw lspStaleError(managedStaleError(SemanticSourceWorldCurrentnessKind.FreshBootRequired));
      });

      harness.synchronize(document());
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.runRequest).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
      expect(harness.connection.languages.diagnostics.refresh).not.toHaveBeenCalled();
      expect(harness.ctx.logger.error).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.runRequest).toHaveBeenCalledTimes(2);
      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({ changeKind: "topology" }),
      );
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("publishes one settled wave when a request discovers managed currentness outside the event stream", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      harness.clientSupport.inlayHintRefresh = true;
      harness.clientSupport.semanticTokensRefresh = true;

      expect(scheduleAnalysisRefreshForRequestCurrentness(
        harness.ctx as never,
        managedStaleError(),
      )).toBe(true);
      expect(scheduleAnalysisRefreshForRequestCurrentness(
        harness.ctx as never,
        managedStaleError(),
      )).toBe(true);

      await vi.advanceTimersByTimeAsync(299);
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await settleAsyncWork();

      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({
          changeKind: "source-text",
          changedSourceUris: [],
        }),
      );
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
      expect(harness.connection.languages.inlayHint.refresh).toHaveBeenCalledOnce();
      expect(harness.connection.languages.semanticTokens.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each(["discovery-first", "edit-first"] as const)(
    "keeps unscoped source movement broad for one coalesced wave (%s)",
    async order => {
      vi.useFakeTimers();
      try {
        const harness = createLifecycleHarness();
        harness.clientSupport.diagnosticRefresh = true;
        const discover = () => scheduleAnalysisRefreshForRequestCurrentness(harness.ctx as never, managedStaleError());
        const view = document();
        if (order === "discovery-first") discover();
        harness.synchronize(view);
        if (order === "edit-first") discover();
        await vi.advanceTimersByTimeAsync(300);
        await settleAsyncWork();

        expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
        expect(harness.connection.sendNotification).toHaveBeenCalledWith(
          "aurelia/analysisChanged",
          expect.objectContaining({ changeKind: "source-text", changedSourceUris: [] }),
        );
        expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();

        // A subsequent ordinary edit can once again publish its exact, deduplicated scope.
        harness.synchronize(document(view.uri, 2, "<p>second</p>"));
        harness.synchronize(document(view.uri, 3, "<p>third</p>"));
        await vi.advanceTimersByTimeAsync(300);
        await settleAsyncWork();
        expect(harness.connection.sendNotification).toHaveBeenCalledTimes(2);
        expect(harness.connection.sendNotification).toHaveBeenLastCalledWith(
          "aurelia/analysisChanged",
          expect.objectContaining({ changeKind: "source-text", changedSourceUris: [view.uri] }),
        );
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test.each(["success", "cancellation"] as const)(
    "withdraws %s of an in-progress wave on Worker retirement before the shutdown message arrives",
    async phase => {
      vi.useFakeTimers();
      try {
        const harness = createLifecycleHarness();
        harness.clientSupport.diagnosticRefresh = true;
        const gate = deferred<void>();
        harness.semanticRuntime.runRequest.mockImplementationOnce(async (_probe, request) => {
          await gate.promise;
          if (phase === "cancellation") throw new SemanticRuntimeLspRequestAbortedError("cancelled");
          return request({ generation: createGeneration(1) });
        });
        harness.synchronize(document());
        await vi.advanceTimersByTimeAsync(300);
        expect(harness.semanticRuntime.runRequest).toHaveBeenCalledOnce();
        Object.assign(harness.ctx, { isWorkerRetiring: () => true });
        gate.resolve(undefined);
        harness.synchronize(document(workspaceFileUri("src/other.html")));
        await vi.advanceTimersByTimeAsync(600);
        await settleAsyncWork();
        expect(harness.semanticRuntime.runRequest).toHaveBeenCalledOnce();
        expect(harness.connection.sendNotification).not.toHaveBeenCalled();
        expect(harness.connection.languages.diagnostics.refresh).not.toHaveBeenCalled();
        expect(readLifecycleSupportSnapshot(harness.ctx as never).counters.backgroundTaskFailures).toBe(0);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test.each(["initial", "retry", "pending"] as const)(
    "conserves unknown source breadth across a stale retry when discovered in the %s wave",
    async phase => {
      vi.useFakeTimers();
      try {
        const harness = createLifecycleHarness();
        harness.clientSupport.diagnosticRefresh = true;
        const gate = deferred<void>();
        harness.semanticRuntime.runRequest.mockImplementationOnce(async () => {
          await gate.promise;
          throw phase === "retry" ? lspStaleError(managedStaleError()) : new SemanticRuntimeLspRequestAbortedError("stale");
        });
        const discover = () => scheduleAnalysisRefreshForRequestCurrentness(harness.ctx as never, managedStaleError());
        if (phase === "initial") discover();
        else harness.synchronize(document());
        await vi.advanceTimersByTimeAsync(300);

        // A second source event has scheduled a wave before the first one's egress fails.
        harness.synchronize(document(workspaceFileUri("src/other.html")));
        if (phase === "pending") discover();
        gate.resolve(undefined);
        await settleAsyncWork();
        await vi.advanceTimersByTimeAsync(600);
        await settleAsyncWork();

        expect(harness.semanticRuntime.runRequest).toHaveBeenCalledTimes(2);
        expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
        expect(harness.connection.sendNotification).toHaveBeenCalledWith(
          "aurelia/analysisChanged",
          expect.objectContaining({ changeKind: "source-text", changedSourceUris: [] }),
        );
        expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
        expect(readLifecycleSupportSnapshot(harness.ctx as never).counters.analysisWaveStaleRetries).toBe(1);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test("hands request-discovered managed staleness to the registered lifecycle owner", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.semanticRuntime.runRequest.mockRejectedValueOnce(managedStaleError());

      await expect(runSemanticRuntimeRequest(
        harness.ctx as never,
        "sourceOwnership",
        { isCancellationRequested: false } as never,
        () => null,
      )).rejects.toMatchObject({ code: -32801 });

      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({
          changeKind: "source-text",
          changedSourceUris: [],
        }),
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("escalates request-discovered source-world replacement without duplicating request-epoch events", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();

      expect(scheduleAnalysisRefreshForRequestCurrentness(
        harness.ctx as never,
        new SemanticRuntimeLspRequestAbortedError("stale"),
      )).toBe(false);
      expect(scheduleAnalysisRefreshForRequestCurrentness(
        harness.ctx as never,
        lspStaleError(managedStaleError(SemanticSourceWorldCurrentnessKind.FreshBootRequired)),
      )).toBe(true);

      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({ changeKind: "topology" }),
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("retries a request-epoch stale analysis without escalating its change kind", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.semanticRuntime.runRequest.mockRejectedValueOnce(
        new SemanticRuntimeLspRequestAbortedError("stale"),
      );

      harness.synchronize(document());
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({
          changeKind: "source-text",
          changedSourceUris: [workspaceFileUri("src/my-app.html")],
        }),
      );
      expect(harness.ctx.logger.error).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("returns diagnostic authority to the workspace host on close", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      const doc = document();

      harness.emitOpen(doc);
      harness.synchronize(doc);
      harness.close(doc);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledTimes(2);
      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each([
    "package.json",
    "jsconfig.json",
    "tsconfig.json",
    "tsconfig.app.json",
    "aurelia.project.json",
  ])("advances synchronized and closed %s as exact configuration values", (configurationFile) => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      const uri = workspaceFileUri(configurationFile);
      const first = document(uri, 1, "{}");
      const second = document(uri, 2, '{"version":1}');

      harness.emitOpen(first);
      harness.synchronize(first);
      harness.synchronize(second);
      harness.close(second);

      expect(harness.semanticRuntime.recordProjectConfigurationChanged).toHaveBeenCalledTimes(3);
      expect(harness.semanticRuntime.recordProjectTopologyChanged).not.toHaveBeenCalled();
      expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe("repeated closed input writes", () => {
  let root: string;
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  function fixture() {
    vi.useFakeTimers();
    root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "aurelia-watch-")));
    const harness = createLifecycleHarness();
    harness.ctx.configureWorkspace(pathToFileURL(root).href);
    const disk = new NodeSemanticRuntimeProjectInputHost();
    harness.ctx.readWorkspaceHostFile.mockImplementation(file => disk.readFile(file));
    const overlay = new OpenDocumentSourceTextOverlay({
      get: () => undefined, all: () => [],
      onDidChangeContent: vi.fn(), onDidOpen: vi.fn(), onDidClose: vi.fn(),
    }, harness.ctx.documentUris);
    const host = new WatchedFileValues(harness.ctx.documentUris, overlay);
    Object.assign(harness.ctx, { watchedValues: host });
    harness.clientSupport.diagnosticRefresh = true;
    const create = (name: string, text = "export const n = 0;") => {
      const file = path.join(root, name);
      writeFileSync(file, text);
      return file;
    };
    const signal = (...files: string[]) => harness.watch(files.map(file => ({
      uri: pathToFileURL(file).href, type: FileChangeType.Changed,
    })));
    return { ...harness, host, create, signal, invalidations: harness.semanticRuntime.recordSourceTextChanged };
  }

  test("identical writes do not even postpone the first refresh, while a same-length edit gets another", async () => {
    const h = fixture();
    const file = h.create("counter.ts");
    h.signal(file, file);
    for (let i = 0; i < 17; i++) {
      await vi.advanceTimersByTimeAsync(100);
      writeFileSync(file, "export const n = 0;");
      h.signal(file);
      if (i === 2) expect(h.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    }
    expect(h.invalidations).toHaveBeenCalledOnce();
    expect(h.connection.sendNotification).toHaveBeenCalledOnce();
    expect(h.ctx.readWorkspaceHostFile).toHaveBeenCalledTimes(18);
    writeFileSync(file, "export const n = 1;");
    h.signal(file);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
    expect(h.connection.languages.diagnostics.refresh).toHaveBeenCalledTimes(2);
    writeFileSync(file, "\uFEFFexport const n = 1;");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(3);
  });

  test("a clean close cannot promote an intervening disk read into proof of a delivered update", () => {
    const h = fixture();
    const file = h.create("helper.ts");
    const doc = document(pathToFileURL(file).href, 1, "export const n = 0;");
    h.signal(file);
    h.emitOpen(doc);
    h.synchronize(doc);
    h.signal(file);
    h.close(doc);
    expect(h.invalidations).toHaveBeenCalledOnce();
    writeFileSync(file, "export const n = 1;");
    expect(h.host.readFile(file)).toContain("n = 1");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
  });

  test("unreadable values, structural notices and hard links cannot borrow an old witness", () => {
    const h = fixture();
    const file = h.create("first.ts");
    h.signal(file);
    h.watch([{ uri: pathToFileURL(file).href, type: FileChangeType.Created }]);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
    h.ctx.readWorkspaceHostFile.mockReturnValueOnce(undefined);
    h.signal(file);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(4);
    linkSync(file, path.join(root, "hard.ts"));
    h.signal(file);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(6);
    unlinkSync(file);
    h.signal(file);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(8);
  });

  test("two ordinary inputs with the same leaf are not interchangeable, even with identical text", () => {
    const h = fixture();
    mkdirSync(path.join(root, "nested"));
    const first = h.create("owner.ts");
    const second = h.create("nested/owner.ts");
    h.signal(first);
    h.signal(second);
    expect(h.invalidations).toHaveBeenLastCalledWith([second]);
    h.signal(first);
    expect(h.invalidations).toHaveBeenCalledTimes(3);
    expect(h.invalidations).toHaveBeenLastCalledWith([first]);
  });

  test("a negative host observation survives a same-inode restoration until another invalidation", () => {
    const h = fixture();
    const file = h.create("counter.ts");
    const away = path.join(root, "away");
    h.signal(file);
    renameSync(file, away);
    expect(h.host.fileExists(file)).toBe(false);
    renameSync(away, file);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
  });

  test("an intervening contradictory read through a junction disarms the direct path, even after restoration", () => {
    const h = fixture();
    mkdirSync(path.join(root, "src"));
    const file = h.create("src/owner.ts");
    const link = path.join(root, "link");
    symlinkSync(path.dirname(file), link, process.platform === "win32" ? "junction" : "dir");
    const linked = path.join(link, "owner.ts");
    h.signal(file);
    writeFileSync(file, "export const n = 1;");
    expect(h.host.readFile(linked)).toContain("n = 1");
    writeFileSync(file, "export const n = 0;");
    expect(h.host.readFile(file)).toContain("n = 0");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
    h.signal(linked);
    h.signal(linked);
    expect(h.invalidations).toHaveBeenCalledTimes(4);
    expect(h.invalidations).toHaveBeenLastCalledWith([linked, file]);
  });

  test("a workspace below a stable alias keeps its direct-file proof across physical reads, not retargets", () => {
    const h = fixture();
    const link = path.join(root, "alias");
    const workspace = path.join(link, "app");
    const locate = (parent: string) => path.join(root, parent, "app", "src", "counter.ts");
    const aliasTo = (parent: string) => symlinkSync(
      path.join(root, parent), link, process.platform === "win32" ? "junction" : "dir",
    );
    const original = locate("first");
    const replacement = locate("second");
    for (const file of [original, replacement]) mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(original, "original");
    aliasTo("first");
    h.ctx.configureWorkspace(pathToFileURL(workspace).href);
    const file = locate("alias");
    h.signal(file);
    expect(h.ctx.documentUris.sameDocument(h.host.realpath(file), original)).toBe(true);
    expect(h.host.readFile(original)).toBe("original");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledOnce();

    writeFileSync(original, "different");
    expect(h.host.readFile(original)).toBe("different");
    writeFileSync(original, "original");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
    renameSync(original, replacement);
    expect(h.host.fileExists(original)).toBe(false);
    renameSync(replacement, original);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(3);

    // Keep the *file* inode and text identical. A new workspace projection
    // must not be mistaken for another write through the old locator.
    renameSync(original, replacement);
    unlinkSync(link);
    aliasTo("second");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(4);
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(4);
    // Replace the file at the very same path during the comparison.
    // Even matching text and stable realpath cannot prove identity here.
    const read = h.ctx.readWorkspaceHostFile.getMockImplementation()!;
    h.ctx.readWorkspaceHostFile.mockImplementationOnce(name => {
      renameSync(replacement, original);
      writeFileSync(replacement, "original");
      return read(name);
    });
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(5);
    writeFileSync(file, "changed");
    h.signal(file);
    expect(h.invalidations).toHaveBeenCalledTimes(6);
  });

  test("mass writes and large files bound extra reads without excluding any input", () => {
    const h = fixture();
    const files = Array.from({ length: 65 }, (_, i) => h.create(`part${i}.ts`));
    h.signal(...files);
    expect(h.invalidations).toHaveBeenLastCalledWith(files);
    expect(h.ctx.readWorkspaceHostFile).toHaveBeenCalledTimes(16);
    for (const f of files.slice(16)) h.signal(f);
    h.signal(files[0]!);
    expect(h.invalidations).toHaveBeenLastCalledWith([files[0]]);
    const large = h.create("large.ts", " ".repeat(65_537));
    h.ctx.readWorkspaceHostFile.mockClear();
    h.signal(large);
    h.signal(large);
    expect(h.ctx.readWorkspaceHostFile).not.toHaveBeenCalled();
    expect(h.invalidations).toHaveBeenLastCalledWith([large]);
  });

  test.each(["wave", "delivery"] as const)("an identical write can recover a failed %s", async failure => {
    const h = fixture();
    const file = h.create("helper.ts");
    if (failure === "wave") h.semanticRuntime.runRequest.mockRejectedValueOnce(new Error("broken"));
    else h.connection.languages.diagnostics.refresh.mockRejectedValueOnce(new Error("broken"));
    h.signal(file);
    await vi.advanceTimersByTimeAsync(300);
    h.signal(file);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.invalidations).toHaveBeenCalledTimes(2);
    expect(h.connection.languages.diagnostics.refresh).toHaveBeenCalledTimes(failure === "wave" ? 1 : 2);
  });
});

describe("workspace source events", () => {
  test("does not replay a filesystem save for an already-open source", async () => {
    const harness = createLifecycleHarness();
    const doc = document(workspaceFileUri("src/my-app.mts"));
    harness.emitOpen(doc);

    harness.watch([{ uri: doc.uri, type: FileChangeType.Changed }]);
    await settleAsyncWork();

    expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
    expect(harness.semanticRuntime.recordProjectTopologyChanged).not.toHaveBeenCalled();
  });

  test("refreshes diagnostics after a closed admitted source changes", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;

      harness.watch([{ uri: workspaceFileUri("src/configuration.cjs"), type: FileChangeType.Changed }]);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledOnce();
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("a watcher reporting only a package link still invalidates its captured workspace target", () => {
    const root = mkdtempSync(path.join(tmpdir(), "aurelia-watch-alias-"));
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.ctx.configureWorkspace(pathToFileURL(root).href);
      const real = path.join(root, "shared");
      const target = path.join(real, "index.d.ts");
      const link = path.join(root, "dependency");
      mkdirSync(real);
      writeFileSync(target, "export {};");
      symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
      const event = { uri: pathToFileURL(path.join(link, "index.d.ts")).href, type: FileChangeType.Changed } as const;
      harness.semanticRuntime.mayDependOnFileContent.mockImplementation(filePath =>
        harness.ctx.documentUris.sameDocument(filePath, target));
      harness.watch([event]);
      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenNthCalledWith(1, [target]);
      harness.watch([event, { uri: pathToFileURL(target).href, type: FileChangeType.Changed }]);
      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenNthCalledWith(2, [target]);
      harness.emitOpen(document(pathToFileURL(target).href, 1, "export {};"));
      harness.watch([event]);
      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledTimes(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("irrelevant closed output writes cannot postpone a pending authored repair", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      harness.semanticRuntime.mayDependOnFileContent.mockReturnValue(false);
      const active = document();
      harness.synchronize(active);
      for (let index = 0; index < 6; index++) {
        await vi.advanceTimersByTimeAsync(100);
        harness.watch([{ uri: workspaceFileUri("dist/pulse.js"), type: FileChangeType.Changed }]);
      }
      expect(harness.semanticRuntime.recordSourceTextChanged).toHaveBeenCalledTimes(1);
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("a stream of consumed input changes still publishes a bounded refresh", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      for (let index = 0; index < 15; index++) {
        harness.watch([{ uri: workspaceFileUri("src/app.ts"), type: FileChangeType.Changed }]);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(300);
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("coalesces closed-source and synchronized edits into one diagnostic refresh", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      const doc = document();

      const closedUri = workspaceFileUri("src/configuration.cjs");
      harness.watch([{ uri: closedUri, type: FileChangeType.Changed }]);
      harness.synchronize(doc);
      harness.synchronize(document(doc.uri, 2, "<template>${next}</template>"));
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({
          changeKind: "source-text",
          changedSourceUris: [closedUri, doc.uri].sort((left, right) => left < right ? -1 : left > right ? 1 : 0),
        }),
      );
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each([
    FileChangeType.Created,
    FileChangeType.Deleted,
  ])("treats source %s as one structural-membership event", async (changeType) => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;

      harness.watch([
        { uri: workspaceFileUri("src/feature.mts"), type: changeType as FileChangeType },
        { uri: workspaceFileUri("src/feature.html"), type: changeType as FileChangeType },
        { uri: workspaceFileUri("src/feature.css"), type: changeType as FileChangeType },
        { uri: workspaceFileUri("src/feature.json"), type: changeType as FileChangeType },
      ]);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordProjectTopologyChanged).toHaveBeenCalledOnce();
      expect(harness.semanticRuntime.recordProjectTopologyChanged).toHaveBeenCalledWith([
        path.resolve(workspaceRoot, "src/feature.mts"),
        path.resolve(workspaceRoot, "src/feature.html"),
        path.resolve(workspaceRoot, "src/feature.css"),
        path.resolve(workspaceRoot, "src/feature.json"),
      ]);
      expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each([
    "package.json",
    "jsconfig.json",
    "tsconfig.json",
    "tsconfig.app.json",
    "aurelia.project.json",
  ])("advances watched %s edits as exact configuration values", async (configurationFile) => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();

      harness.watch([{ uri: workspaceFileUri(configurationFile), type: FileChangeType.Changed }]);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordProjectConfigurationChanged).toHaveBeenCalledOnce();
      expect(harness.semanticRuntime.recordProjectConfigurationChanged).toHaveBeenCalledWith([
        path.resolve(workspaceRoot, configurationFile),
      ]);
      expect(harness.semanticRuntime.recordProjectTopologyChanged).not.toHaveBeenCalled();
      expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each([
    ...[
      "package.json",
      "jsconfig.json",
      "tsconfig.json",
      "aurelia.project.json",
    ].flatMap((configurationFile) => [
      [configurationFile, FileChangeType.Created] as const,
      [configurationFile, FileChangeType.Deleted] as const,
    ]),
  ])("treats structural %s %s as topology", async (configurationFile, changeType) => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();

      harness.watch([{
        uri: workspaceFileUri(configurationFile),
        type: changeType as FileChangeType,
      }]);
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.recordProjectTopologyChanged).toHaveBeenCalledOnce();
      expect(harness.semanticRuntime.recordProjectTopologyChanged).toHaveBeenCalledWith([
        path.resolve(workspaceRoot, configurationFile),
      ]);
      expect(harness.semanticRuntime.recordProjectConfigurationChanged).not.toHaveBeenCalled();
      expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("does not replay a watched save for an open project configuration", async () => {
    const harness = createLifecycleHarness();
    const config = document(workspaceFileUri("aurelia.project.json"), 1, '{"version":1}');
    harness.emitOpen(config);

    harness.watch([{ uri: config.uri, type: FileChangeType.Changed }]);
    await settleAsyncWork();

    expect(harness.semanticRuntime.recordProjectTopologyChanged).not.toHaveBeenCalled();
    expect(harness.semanticRuntime.recordProjectConfigurationChanged).not.toHaveBeenCalled();
    expect(harness.semanticRuntime.recordSourceTextChanged).not.toHaveBeenCalled();
  });

  test.each([
    "source-then-topology",
    "topology-then-source",
  ] as const)("preserves topology dominance for %s debounce order", async (order) => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      const recordSource = () => harness.synchronize(document());
      const recordTopology = () => harness.watch([{
        uri: workspaceFileUri("aurelia.project.json"),
        type: FileChangeType.Changed,
      }]);

      if (order === "source-then-topology") {
        recordSource();
        recordTopology();
      } else {
        recordTopology();
        recordSource();
      }
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.connection.sendNotification).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).toHaveBeenCalledWith(
        "aurelia/analysisChanged",
        expect.objectContaining({ changeKind: "topology" }),
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe("configuration and shutdown", () => {
  test("registers inlay invalidation and refreshes hints without rebuilding the project", async () => {
    const harness = createLifecycleHarness();
    harness.clientSupport.configurationChangeRegistration = true;
    harness.clientSupport.inlayHintRefresh = true;

    harness.handlers.initialized?.();
    await settleAsyncWork();
    expect(harness.connection.client.register).toHaveBeenCalledWith(
      expect.objectContaining({ method: "workspace/didChangeConfiguration" }),
      { section: "aurelia.inlayHints" },
    );

    harness.handlers.configuration?.();
    await settleAsyncWork();
    expect(harness.connection.languages.inlayHint.refresh).toHaveBeenCalledOnce();
    expect(harness.semanticRuntime.recordProjectTopologyChanged).not.toHaveBeenCalled();
  });

  test("reports a background lifecycle failure through its single task owner", async () => {
    const harness = createLifecycleHarness();
    harness.clientSupport.configurationChangeRegistration = true;
    harness.connection.client.register.mockRejectedValueOnce(new Error("registration failed"));

    harness.handlers.initialized?.();
    await waitFor(() => harness.ctx.logger.error.mock.calls.length === 1);

    expect(harness.ctx.logger.error).toHaveBeenCalledWith(
      expect.stringContaining("configuration registration failed: Error: registration failed"),
    );
  });

  test("shares one prompt shutdown and retires resources after foreground operations settle", async () => {
    const harness = createLifecycleHarness();
    let resolveOperation!: () => void;
    const operation = runServerOperation(
      harness.ctx as never,
      () => new Promise<void>((resolve) => { resolveOperation = resolve; }),
    );
    await Promise.resolve();

    const first = harness.handlers.shutdown?.();
    const second = harness.handlers.shutdown?.();
    expect(first).toBe(second);
    await first;
    expect(harness.semanticRuntime.invalidateRequests).toHaveBeenCalledOnce();
    expect(harness.semanticRuntime.dispose).not.toHaveBeenCalled();

    resolveOperation();
    await operation;
    await settleAsyncWork();

    expect(harness.semanticRuntime.dispose).toHaveBeenCalledOnce();
  });

  test("cancels pending analysis refreshes before disposing the semantic session", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.synchronize(document());

      await harness.handlers.shutdown?.();
      await settleAsyncWork();
      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();

      expect(harness.semanticRuntime.dispose).toHaveBeenCalledOnce();
      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
      expect(harness.connection.languages.diagnostics.refresh).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("suppresses analysis effects when shutdown begins during managed egress", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      const egress = deferred<void>();
      harness.semanticRuntime.runRequest.mockImplementationOnce(async (_probe, request) => {
        const value = await request({ generation: createGeneration(1) });
        await egress.promise;
        return value;
      });
      harness.synchronize(document());

      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();
      expect(harness.semanticRuntime.runRequest).toHaveBeenCalledOnce();

      await harness.handlers.shutdown?.();
      egress.resolve(undefined);
      await settleAsyncWork();

      expect(harness.connection.sendNotification).not.toHaveBeenCalled();
      expect(harness.connection.languages.diagnostics.refresh).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("does not let an unanswered client refresh acknowledgement block shutdown", async () => {
    vi.useFakeTimers();
    try {
      const harness = createLifecycleHarness();
      harness.clientSupport.diagnosticRefresh = true;
      harness.connection.languages.diagnostics.refresh.mockImplementationOnce(
        () => new Promise<void>(() => {}),
      );
      harness.synchronize(document());

      await vi.advanceTimersByTimeAsync(300);
      await settleAsyncWork();
      expect(harness.connection.languages.diagnostics.refresh).toHaveBeenCalledOnce();

      await harness.handlers.shutdown?.();
      await settleAsyncWork();
      expect(harness.semanticRuntime.dispose).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

async function settleAsyncWork(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function managedStaleError(
  currentnessKind: SemanticSourceWorldCurrentnessKind.FreshBootRequired | null = null,
): ManagedSemanticWorkspaceOperationStaleError {
  return new ManagedSemanticWorkspaceOperationStaleError({
    message: "Managed semantic operation became stale.",
    reason: currentnessKind == null ? "analysis-currentness-changed" : "source-world-changed",
    currentnessKind,
    previousSourceWorldRevision: "source-world:1",
    nextSourceWorldRevision: currentnessKind == null ? "source-world:1" : "source-world:2",
    analysisBasisRevision: currentnessKind == null ? "analysis-basis:1" : null,
    changedReadKeys: [],
    changedFacets: [],
    changedSemanticFactKeys: currentnessKind == null ? ["semantic-domain:test"] : [],
  });
}

function lspStaleError(cause: unknown): SemanticRuntimeLspRequestAbortedError {
  return new SemanticRuntimeLspRequestAbortedError("stale", cause);
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for lifecycle work to settle.");
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
