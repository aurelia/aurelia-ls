import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  DocumentDiagnosticReportKind,
  FileChangeType,
  LSPErrorCodes,
  ResponseError,
  type DidChangeWatchedFilesParams,
  type CancellationToken,
  type DocumentDiagnosticParams,
  type DocumentDiagnosticReport,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createServerContext } from "../../src/context.js";
import { registerDiagnosticHandlers } from "../../src/handlers/diagnostics.js";
import { handleHover, handlePrepareRename, handleRename } from "../../src/handlers/features.js";
import { readLifecycleSupportSnapshot, registerLifecycleHandlers, shutdownLifecycle } from "../../src/handlers/lifecycle.js";
import { runSemanticRuntimeDocumentRequest } from "../../src/handlers/request-guard.js";
import type { SemanticRuntimeLspOperation } from "../../src/runtime/semantic-runtime-session.js";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function foregroundHover(root: string) {
  const file = path.join(root, "src/app.html");
  const uri = pathToFileURL(file).href;
  const html = TextDocument.create(uri, "html", 1, fs.readFileSync(file, "utf8"));
  const position = html.positionAt(html.getText().indexOf("required") + 2);
  let diagnostics!: DiagnosticHandler;
  const logger = { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const ctx = createServerContext({
    connection: {
      languages: { diagnostics: { on(handler: DiagnosticHandler) { diagnostics = handler; } } },
    } as never,
    documents: { get: (key: string) => key === uri ? html : undefined, all: () => [html] } as never,
    logger,
  });
  ctx.configureWorkspace(pathToFileURL(root).href);
  registerDiagnosticHandlers(ctx);
  const card = (op: SemanticRuntimeLspOperation) => handleHover(ctx, { textDocument: { uri }, position }, op);
  const read = (callback: typeof card) => runSemanticRuntimeDocumentRequest(
    ctx, "hover", token, uri, () => null, callback, { requireExactProjectOwner: true },
  );
  const project = vi.fn(async (op: SemanticRuntimeLspOperation) => {
    op.deferEffect({ kind: "log", level: "info", message: "mapped" });
    return card(op);
  });
  const pull = () => diagnostics({ textDocument: { uri } }, token);
  return { ctx, logger, card, read, project, pull, uri, position };
}

describe("language-server dependency currentness", () => {
  test("a rename refusal cannot point at a dependency superseded after mapping", async () => {
    const output = fs.mkdtempSync(path.join(tmpdir(), "generated-state-"));
    temporaryRoots.push(output);
    const preferred = path.join(output, "generated-state.ts");
    const root = fs.realpathSync.native(createWorkspace(preferred));
    const model = "export interface AppState { required: string; }";
    writeWorkspaceFile(root, "shared/app-state.ts", model);
    const { ctx, logger, uri, position } = foregroundHover(root);
    const params = { textDocument: { uri }, position };
    const refusal = {
      code: LSPErrorCodes.RequestFailed,
      data: { reason: "typescript-related-source-not-editable", selectedMemberName: "required" },
    };
    const request = (prepare: boolean, after: () => void, isCancelled = () => false) =>
      runSemanticRuntimeDocumentRequest(ctx, prepare ? "prepareRename" : "rename",
        { ...token, get isCancellationRequested() { return isCancelled(); } }, uri, () => null, async op => {
          op.deferEffect({ kind: "log", level: "info", message: "do not publish" });
          try {
            return prepare
              ? await handlePrepareRename(ctx, params, op)
              : await handleRename(ctx, { ...params, newName: "expected" }, op);
          } catch (error) {
            expect(error).toMatchObject(refusal);
            after();
            throw error;
          }
        });
    try {
      for (const prepare of [true, false]) {
        await expect(request(prepare, () => {})).rejects.toMatchObject({
          ...refusal, message: expect.stringContaining("app-state.ts"),
        });
        const generate = vi.fn(() => fs.writeFileSync(preferred, model));
        await expect(request(prepare, generate)).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
        expect(generate).toHaveBeenCalledOnce();
        await expect(request(prepare, () => {})).rejects.toMatchObject({
          ...refusal, message: expect.stringContaining("generated-state.ts"),
        });
        fs.unlinkSync(preferred);
      }
      let cancelled = false;
      await expect(request(false, () => { cancelled = true; }, () => cancelled))
        .rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      // The same disk change cannot relabel a real failure with the same wire code.
      const failure = new ResponseError(LSPErrorCodes.RequestFailed, "ordinary failure");
      await expect(request(false, () => {
        fs.writeFileSync(preferred, model);
        throw failure;
      })).rejects.toBe(failure);
      expect(logger.info).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    } finally { await ctx.semanticRuntime.dispose(); }
  }, 30_000);

  test("a changed dependency cannot split a foreground projection or replay the reader's effects", async () => {
    const root = fs.realpathSync.native(createWorkspace());
    const source = path.join(root, "shared/app-state.ts");
    const save = (type: "string" | "number") => {
      fs.writeFileSync(source, `export interface AppState { required: ${type}; }\n`);
      fs.utimesSync(source, 1_000_000_000, 1_000_000_000);
    };
    save("string");
    const { ctx, logger, card, read, project, pull } = foregroundHover(root);
    try {
      const first = await pull();
      expect(first).toMatchObject({ kind: "full", items: [] });

      // The hidden dependency changed before the first distinct query. No watcher or editor notification.
      save("number");
      expect(await read(project)).toMatchObject({ contents: { value: expect.stringContaining("number") } });
      expect(project).toHaveBeenCalledOnce();
      expect(logger.info.mock.calls).toEqual([["mapped"]]);

      // Now the first answer is already part of this operation. A second lookup may not silently
      // replace it, nor may the first lookup's effect escape when the combined projection is stale.
      const mixed = vi.fn(async (op: SemanticRuntimeLspOperation) => {
        await project(op);
        save("string");
        return card(op);
      });
      await expect(read(mixed)).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
      expect(mixed).toHaveBeenCalledOnce();
      expect(logger.info.mock.calls).toEqual([["mapped"]]);

      expect(await read(project)).toMatchObject({ contents: { value: expect.stringContaining("string") } });
      expect(project).toHaveBeenCalledTimes(3);
      expect(logger.info.mock.calls).toEqual([["mapped"], ["mapped"]]);
      expect(logger.error).not.toHaveBeenCalled();
    } finally { await ctx.semanticRuntime.dispose(); }
  }, 30_000);

  test("a newly generated module outranks the fallback even between hover mapping and delivery", async () => {
    // Outside the project's directory walk: only the negative resolver evidence can reveal this change.
    const output = fs.mkdtempSync(path.join(tmpdir(), "generated-state-"));
    temporaryRoots.push(output);
    const preferred = path.join(output, "generated-state.ts");
    const root = fs.realpathSync.native(createWorkspace(preferred));
    writeWorkspaceFile(root, "shared/app-state.ts", "export interface AppState { required: string; }");
    const { ctx, logger, read, project, pull } = foregroundHover(root);
    try {
      expect(await pull()).toMatchObject({ kind: "full", items: [] });
      const pending = read(async op => {
        const fallback = await project(op);
        expect(fallback).toMatchObject({ contents: { value: expect.stringContaining("string") } });
        fs.writeFileSync(preferred, "export interface AppState { required: number; }");
        return fallback;
      });
      await expect(pending).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
      expect(project).toHaveBeenCalledOnce();
      expect(logger.info).not.toHaveBeenCalled();

      expect(await read(project)).toMatchObject({ contents: { value: expect.stringContaining("number") } });
      expect(logger.info.mock.calls).toEqual([["mapped"]]);
      expect(logger.error).not.toHaveBeenCalled();
    } finally { await ctx.semanticRuntime.dispose(); }
  }, 30_000);

  test("repeated closed inputs leave requests and diagnostics alone until a contradictory pull", async () => {
    const root = fs.realpathSync.native(createWorkspace());
    const config = path.join(root, "tsconfig.json");
    const state = path.join(root, "shared/app-state.ts");
    const uri = pathToFileURL(path.join(root, "src/app.html")).href;
    const html = TextDocument.create(uri, "html", 1, fs.readFileSync(path.join(root, "src/app.html"), "utf8"));
    let watched!: (params: DidChangeWatchedFilesParams) => void;
    let diagnostics!: DiagnosticHandler;
    const ctx = createServerContext({
      connection: {
        onInitialize: vi.fn(), onInitialized: vi.fn(), onShutdown: vi.fn(), onDidChangeConfiguration: vi.fn(),
        onDidChangeWatchedFiles(handler: typeof watched) { watched = handler; },
        languages: { diagnostics: { on(handler: DiagnosticHandler) { diagnostics = handler; } } },
        sendNotification: vi.fn(),
      } as never,
      documents: {
        get: (key: string) => key === uri ? html : undefined,
        all: () => [html],
        onDidOpen: vi.fn(), onDidChangeContent: vi.fn(), onDidClose: vi.fn(),
      } as never,
      logger: { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    ctx.configureWorkspace(pathToFileURL(root).href);
    registerLifecycleHandlers(ctx);
    registerDiagnosticHandlers(ctx);
    const pull = (previousResultId?: string) => diagnostics({ textDocument: { uri }, previousResultId }, token);
    const signal = (...files: string[]) => watched({
      changes: files.map(file => ({ uri: pathToFileURL(file).href, type: FileChangeType.Changed })),
    });
    try {
      const original = fs.readFileSync(state, "utf8");
      const repair = "export interface AppState { present: string; required: string; }\n";
      signal(state, config, config);
      const first = await pull();
      expect(first).toMatchObject({ kind: "full", items: [expect.objectContaining({ code: "missing-expression-member" })] });
      const before = ctx.semanticRuntime.supportState();
      expect(before.diagnosticCacheEntries).toBeGreaterThan(0);
      fs.writeFileSync(state, original);
      fs.writeFileSync(config, fs.readFileSync(config));
      signal(state, config, config);
      signal(state);
      expect(ctx.semanticRuntime.supportState()).toEqual(before);
      expect(readLifecycleSupportSnapshot(ctx)).toMatchObject({
        counters: {
          watchedFileBatches: 3, analysisRefreshSchedules: 2,
          configurationInvalidatedFileCount: 1, sourceTextInvalidatedFileCount: 1,
        },
      });
      expect(await pull(first.resultId)).toEqual({ kind: "unchanged", resultId: first.resultId });

      // The watcher isn't a complete authority. A pull can observe another
      // value before the next notification restores the original bytes.
      fs.writeFileSync(state, repair);
      const repaired = await pull(first.resultId);
      expect(repaired).toMatchObject({ kind: "full", items: [] });
      fs.writeFileSync(state, original);
      signal(state);
      expect(readLifecycleSupportSnapshot(ctx).counters.sourceTextInvalidations).toBe(2);
      expect(await pull(repaired.resultId)).toMatchObject({ kind: "full", items: [
        expect.objectContaining({ code: "missing-expression-member" }),
      ] });

      fs.writeFileSync(config, fs.readFileSync(config, "utf8") + "\n");
      signal(config, config);
      expect(readLifecycleSupportSnapshot(ctx).counters).toMatchObject({
        configurationInvalidations: 2, configurationInvalidatedFileCount: 2,
      });
    } finally {
      await shutdownLifecycle(ctx);
      await ctx.semanticRuntime.dispose();
    }
  });

  test("revalidates an unowned dependency before accepting an unchanged diagnostic result", async () => {
    const workspaceRoot = createWorkspace();
    const templatePath = path.join(workspaceRoot, "src/app.html");
    const dependencyPath = path.join(workspaceRoot, "shared/app-state.ts");
    const templateUri = pathToFileURL(templatePath).toString();
    const dependencyUri = pathToFileURL(dependencyPath).toString();
    const templateDocument = TextDocument.create(
      templateUri,
      "html",
      1,
      fs.readFileSync(templatePath, "utf8"),
    );
    const documents = {
      get: vi.fn((uri: string) => uri === templateUri ? templateDocument : undefined),
      all: vi.fn(() => [templateDocument]),
    };
    let diagnosticHandler: DiagnosticHandler | null = null;
    const connection = {
      languages: {
        diagnostics: {
          on: vi.fn((handler: DiagnosticHandler) => { diagnosticHandler = handler; }),
        },
      },
    };
    const ctx = createServerContext({
      connection: connection as never,
      documents: documents as never,
      logger: {
        log: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    });
    ctx.configureWorkspace(pathToFileURL(workspaceRoot).toString());
    registerDiagnosticHandlers(ctx);

    expect(diagnosticHandler).not.toBeNull();
    expect(await ctx.semanticRuntime.runRequest(
      null,
      async (operation) => [
        ...(await operation.authoredSourceOwnership(templateUri)).value.owners,
      ],
    )).not.toEqual([]);
    expect(await ctx.semanticRuntime.runRequest(
      null,
      async (operation) => [
        ...(await operation.authoredSourceOwnership(dependencyUri)).value.owners,
      ],
    )).toEqual([]);

    const first = await diagnosticHandler!({
      textDocument: { uri: templateUri },
    } as DocumentDiagnosticParams, token);
    expect(first.kind).toBe(DocumentDiagnosticReportKind.Full);
    if (first.kind !== DocumentDiagnosticReportKind.Full) {
      throw new Error("Expected the first diagnostic pull to return a full report.");
    }
    expect(first.items.some((item) => diagnosticMessage(item.message).includes("required"))).toBe(true);
    expect(ctx.semanticRuntime.mayDependOnFileContent(templatePath)).toBe(true);
    expect(ctx.semanticRuntime.mayDependOnFileContent(dependencyPath)).toBe(true);
    expect(ctx.semanticRuntime.mayDependOnFileContent(path.join(workspaceRoot, "dist/unused.js"))).toBe(false);

    fs.writeFileSync(
      dependencyPath,
      "export interface AppState { present: string; required: string; }\n",
      "utf8",
    );

    expect(await ctx.semanticRuntime.runRequest(
      null,
      async (operation) => [
        ...(await operation.authoredSourceOwnership(dependencyUri)).value.owners,
      ],
    )).toEqual([]);

    const second = await diagnosticHandler!({
      textDocument: { uri: templateUri },
      previousResultId: first.resultId,
    } as DocumentDiagnosticParams, token);

    expect(second.kind).toBe(DocumentDiagnosticReportKind.Full);
    if (second.kind !== DocumentDiagnosticReportKind.Full) {
      throw new Error("Expected dependency revalidation to replace the prior diagnostic report.");
    }
    expect(second.items.some((item) => diagnosticMessage(item.message).includes("required"))).toBe(false);
  }, 30_000);
});

type DiagnosticHandler = (
  params: DocumentDiagnosticParams,
  token: CancellationToken,
) => Promise<DocumentDiagnosticReport>;

const token = {
  isCancellationRequested: false,
  onCancellationRequested: vi.fn(),
} as unknown as CancellationToken;

function createWorkspace(preferredState?: string): string {
  const packageRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const workspaceRoot = fs.mkdtempSync(path.join(packageRoot, ".dependency-currentness-"));
  temporaryRoots.push(workspaceRoot);

  writeWorkspaceFile(workspaceRoot, "package.json", JSON.stringify({
    name: "dependency-currentness-app",
    private: true,
    type: "module",
    dependencies: { aurelia: "^2.0.0-rc.2" },
  }));
  writeWorkspaceFile(workspaceRoot, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      paths: preferredState ? { "@state": [preferredState.replaceAll("\\", "/"), "./shared/app-state.ts"] } : undefined,
      strict: true,
      skipLibCheck: true,
      allowArbitraryExtensions: true,
      noEmit: true,
    },
    include: ["src"],
  }));
  writeWorkspaceFile(workspaceRoot, "aurelia.project.json", JSON.stringify({
    version: 1,
    authoredSources: { excludedRoots: ["shared"] },
  }));
  writeWorkspaceFile(
    workspaceRoot,
    "src/aurelia-assets.d.ts",
    "declare module '*.html' { const markup: string; export default markup; }\n",
  );
  writeWorkspaceFile(workspaceRoot, "src/main.ts", [
    "import Aurelia from 'aurelia';",
    "import { App } from './app.js';",
    "Aurelia.app(App).start();",
    "",
  ].join("\n"));
  writeWorkspaceFile(workspaceRoot, "src/app.ts", [
    "import { customElement } from 'aurelia';",
    "import template from './app.html';",
    `import type { AppState } from '${preferredState ? "@state" : "../shared/app-state.js"}';`,
    "@customElement({ name: 'app-root', template })",
    "export class App { state!: AppState; }",
    "",
  ].join("\n"));
  writeWorkspaceFile(workspaceRoot, "src/app.html", "<main>${state.required}</main>\n");
  writeWorkspaceFile(
    workspaceRoot,
    "shared/app-state.ts",
    "export interface AppState { present: string; }\n",
  );

  return workspaceRoot;
}

function writeWorkspaceFile(workspaceRoot: string, relativePath: string, text: string): void {
  const filePath = path.join(workspaceRoot, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf8");
}

function diagnosticMessage(message: string | { readonly value: string }): string {
  return typeof message === "string" ? message : message.value;
}
