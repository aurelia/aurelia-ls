import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  DocumentDiagnosticReportKind,
  FileChangeType,
  type DidChangeWatchedFilesParams,
  type CancellationToken,
  type DocumentDiagnosticParams,
  type DocumentDiagnosticReport,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createServerContext } from "../../src/context.js";
import { registerDiagnosticHandlers } from "../../src/handlers/diagnostics.js";
import { readLifecycleSupportSnapshot, registerLifecycleHandlers, shutdownLifecycle } from "../../src/handlers/lifecycle.js";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("language-server dependency currentness", () => {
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

function createWorkspace(): string {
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
    "import type { AppState } from '../shared/app-state.js';",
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
