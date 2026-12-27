import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect, describe, vi } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { SemanticApplicationEntrypointSelectionRequiredError } from "@aurelia-ls/semantic-runtime";
import {
  handleRelatedFileSources,
  handleRenameFromTs,
  handleSourceOwnership,
  handleWorkspaceStatus,
  registerCustomHandlers,
} from "../../src/handlers/custom.js";
import { AureliaProtocolRequest } from "../../src/protocol.js";
import {
  createContextTestOperation,
  createTestOperation,
  testAnalysisGeneration,
} from "./test-request-guard.js";
import { testWorkspaceDocumentUris } from "./test-document-uris.js";

const defaultWorkspaceRoot = "/test/workspace";
const defaultDocumentUris = testWorkspaceDocumentUris(defaultWorkspaceRoot);
const defaultTemplateUri = defaultDocumentUris.uriForWorkspaceRelativePath("test.html")!;

function createMockLogger() {
  return {
    log: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
}

function snapshot(
  uri: string,
  text: string,
  version: number | null = null,
  languageId = uri.endsWith(".ts") ? "typescript" : "html",
) {
  return {
    uri,
    languageId,
    version,
    text,
  };
}

function createMockContext(overrides: Record<string, unknown> = {}) {
  const logger = createMockLogger();
  const workspaceRoot = typeof overrides["workspaceRoot"] === "string"
    ? overrides["workspaceRoot"]
    : defaultWorkspaceRoot;
  return {
    logger,
    ensureProgramDocument: vi.fn(() => ({ offsetAt: vi.fn(() => 0) })),
    lookupText: vi.fn(() => null),
    lookupDocumentSnapshot: vi.fn(() => null),
    workspaceRoot,
    documentUris: testWorkspaceDocumentUris(workspaceRoot),
    presentations: { editBlockers: () => [] },
    documents: {
      all: vi.fn(() => []),
    },
    semanticRuntime: {
      authoredSourceOwnership: vi.fn(() => Promise.resolve({
        schemaVersion: "0.2",
        result: "answered",
        selection: "exact",
        coverage: "complete",
        summary: "one exact owner",
        value: {
          sourceFilePath: path.join(workspaceRoot, "src/app.ts"),
          templateOwned: true,
          owners: [{
            projectKey: "app",
            projectRootDir: workspaceRoot,
            projectPath: "src/app.ts",
            role: "app-source",
          }],
        },
        page: null,
      })),
      nativeProjectConfigurations: vi.fn(() => Promise.resolve({
        schemaVersion: "0.2",
        result: "answered",
        selection: "not-applicable",
        coverage: "complete",
        summary: "one exact native configuration",
        value: {
          displayText: "one exact native configuration",
          rows: [{
            projectKey: "app",
            projectRootDir: "/test/workspace",
            filePath: "/test/workspace/aurelia.project.json",
            appliedExcludedSourceRootDirs: ["/test/workspace/golden"],
            diagnosticCount: 0,
          }],
        },
        page: null,
      })),
      appDiagnostics: vi.fn(() =>
        Promise.resolve({
          schemaVersion: "0.2",
          result: "answered",
          selection: "not-applicable",
          coverage: "complete",
          summary: "mock",
          value: {
            displayText: "mock",
            typeScript: null,
            rows: [],
            presentation: {
              rawRowCount: 0,
              primaryCount: 0,
              contextualCount: 0,
              withheldCount: 0,
              complete: true,
              groups: [],
              withheld: [],
            },
          },
          page: null,
        }),
      ),
      templateRenameFromTypeScript: vi.fn(() =>
        Promise.resolve({
          schemaVersion: "0.2",
          result: "answered",
          selection: "not-applicable",
          coverage: "complete",
          summary: "mock",
          value: {
            displayText: "mock",
            status: "available",
            reason: null,
            selectedMemberName: "title",
            placeholder: "title",
            targetSource: null,
            activeSource: null,
            edits: [],
            candidateRows: [],
            templateReferenceCount: 0,
            typeScriptReferenceCount: 0,
          },
          page: null,
        }),
      ),
      workspaceSummary: vi.fn(() => Promise.resolve({
        schemaVersion: "0.2",
        result: "answered",
        selection: "not-applicable",
        coverage: "complete",
        summary: "workspace summary",
        value: {
          workspaceRoot: "/test/workspace",
          workspaceKey: "workspace",
          displayText: "one app",
          nativeProjectConfigurationCount: 1,
          nativeProjectConfigurationDiagnosticCount: 0,
          projectShapeCounts: [{ shapeKind: "aurelia-app", count: 1 }],
          projectAnalysisCounts: [{ analysisKind: "app-world", count: 1 }],
          defaultAppProjectKey: "app",
          appCandidates: [],
          projects: [],
        },
        page: null,
      })),
    },
    ...overrides,
  };
}

test("registers each server request exactly once and leaves native HTML to the client", () => {
  const registered: string[] = [];
  registerCustomHandlers({
    connection: { onRequest(method: string) { registered.push(method); } },
  } as never);

  const methods = Object.values(AureliaProtocolRequest);
  expect(new Set(methods).size).toBe(methods.length);
  const expected = methods.filter(method => method !== AureliaProtocolRequest.NativeHtmlScriptLibrary);
  expect(registered.sort()).toEqual(expected.sort());
});

describe("handleSourceOwnership", () => {
  test("does not classify an app-source document as a template document", async () => {
    const ctx = createMockContext();
    const uri = ctx.documentUris.uriForWorkspaceRelativePath("src/app.ts")!;

    const response = await handleSourceOwnership(ctx as never, { uri }, createContextTestOperation(ctx));

    expect(response).toEqual({
      fingerprint: testAnalysisGeneration.fingerprint,
      sourceUri: ctx.documentUris.resolve(uri).uri,
      answer: expect.objectContaining({
        result: "answered",
        selection: "exact",
        coverage: "complete",
      }),
      templateOwned: false,
      owners: [{
        projectKey: "app",
        rootUri: ctx.documentUris.uriForHostPath(defaultWorkspaceRoot),
        projectPath: "src/app.ts",
        role: "app-source",
      }],
    });
    expect(response).not.toHaveProperty("sourceFilePath");
  });

  test.each([
    ["src/component.html", true],
    ["src/unrelated.html", false],
  ] as const)("derives exact ownership for %s from the bounded converged template set", async (projectPath, expected) => {
    const ctx = createMockContext();
    const uri = ctx.documentUris.uriForWorkspaceRelativePath(projectPath)!;
    const operation = createTestOperation({
      authoredSourceOwnership: vi.fn(async () => ({
        schemaVersion: "0.2",
        result: "answered",
        selection: "exact",
        coverage: "complete",
        summary: "one exact owner",
        value: {
          sourceFilePath: path.join(defaultWorkspaceRoot, projectPath),
          templateOwned: true,
          owners: [{
            projectKey: "app",
            projectRootDir: defaultWorkspaceRoot,
            projectPath,
            role: "template",
          }],
        },
        page: null,
      })),
      templateDocumentOwnership: vi.fn(async () => ({
        schemaVersion: "0.2",
        result: "answered",
        selection: "not-applicable",
        coverage: "complete",
        summary: "one template document",
        value: {
          projectKey: "app",
          rootDir: defaultWorkspaceRoot,
          sources: [{
            kind: "source-file",
            label: "component template",
            path: "src/component.html",
          }],
        },
        page: null,
      })),
    });

    const response = await handleSourceOwnership(ctx as never, { uri }, operation);

    expect(response.templateOwned).toBe(expected);
    expect(operation.templateDocumentOwnership).toHaveBeenCalledWith("app");
  });

  test("checks every exact overlapping project owner without projecting topology", async () => {
    const ctx = createMockContext();
    const projectPath = "src/component.html";
    const uri = ctx.documentUris.uriForWorkspaceRelativePath(projectPath)!;
    const sourceFilePath = path.join(defaultWorkspaceRoot, projectPath);
    const templateDocumentOwnership = vi.fn(async (projectKey: string) => ({
      schemaVersion: "0.2" as const,
      result: "answered" as const,
      selection: "not-applicable" as const,
      coverage: "complete" as const,
      summary: `${projectKey} template documents`,
      value: {
        projectKey,
        rootDir: defaultWorkspaceRoot,
        sources: projectKey === "second"
          ? [{ kind: "source-file", label: "component template", path: projectPath }]
          : [{ kind: "source-file", label: "other template", path: "src/other.html" }],
      },
      page: null,
    }));
    const operation = createTestOperation({
      authoredSourceOwnership: vi.fn(async () => ({
        schemaVersion: "0.2",
        result: "answered",
        selection: "exact",
        coverage: "complete",
        summary: "two exact owners",
        value: {
          sourceFilePath,
          templateOwned: true,
          owners: ["first", "first", "second"].map((projectKey) => ({
            projectKey,
            projectRootDir: defaultWorkspaceRoot,
            projectPath,
            role: "template",
          })),
        },
        page: null,
      })),
      templateDocumentOwnership,
    });

    const response = await handleSourceOwnership(ctx as never, { uri }, operation);

    expect(response.templateOwned).toBe(true);
    expect(templateDocumentOwnership.mock.calls).toEqual([["first"], ["second"]]);
  });
});

describe("related file admission", () => {
  const uri = (name: string) => defaultDocumentUris.uriForWorkspaceRelativePath(name)!;
  const view = uri("src/panel.html");
  const script = uri("src/panel.ts");
  const other = uri("example/page.html");
  const shared = uri("shared.html");
  const refusal = new SemanticApplicationEntrypointSelectionRequiredError(
    "example", 2, 2, 2, "authored-direct", "connectivity-inconclusive", 1,
  );

  function setup(kind = "resource-library-authoring") {
    const ctx = createMockContext();
    const owners = new Map([
      [view, ["ui"]], [script, ["ui"]], [other, ["example"]], [shared, ["example", "ui"]],
    ]);
    const projects = [
      { projectKey: "example", analysisKind: "app-world" },
      { projectKey: "ui", analysisKind: "resource-library-authoring" },
      { projectKey: "unrelated", analysisKind: "app-world" },
    ];
    const workspaceSummary = vi.fn(async () => ({ value: { projects } }));
    const projectCandidates = vi.fn(({ projectKeys }: { projectKeys: string[] }) => ({
      value: projects.filter(project => projectKeys.includes(project.projectKey)),
    }));
    const authoredSourceOwnership = vi.fn(async (source: string) => ({
      value: { owners: (owners.get(source) ?? []).map(projectKey => ({
        projectKey, projectRootDir: defaultWorkspaceRoot, role: "template",
      })) },
    }));
    const templateDocumentOwnership = vi.fn(async (request: string | { projectKey: string }) => {
      const projectKey = typeof request === "string" ? request : request.projectKey;
      if (projectKey === "example") throw refusal;
      const source = (path: string) => ({ path });
      return { value: {
        projectKey,
        ...(typeof request !== "string" && { projectAnalysisKind: kind }),
        sources: [source("src/panel.html"), source("shared.html")],
        components: projectKey !== "ui" ? [] : [
          { elementName: "panel", templateSource: source("src/panel.html"), targetDeclarationSource: source("src/panel.ts") },
          { elementName: "shared", templateSource: source("shared.html"), targetDeclarationSource: source("src/panel.ts") },
        ],
      } };
    });
    const operation = createTestOperation({ workspaceSummary, projectCandidates, authoredSourceOwnership, templateDocumentOwnership });
    const read = (scope?: readonly string[], previous?: string) =>
      handleRelatedFileSources(ctx as never, operation, previous, scope);
    let current = true;
    const probe = (params = { documentVersion: 4 } as { documentVersion: number; previousResultId?: string }, uri = view) =>
      handleSourceOwnership({
        ...ctx, presentations: {
          capture: () => ({ version: 4, isCurrent: () => current }),
          inspect: () => ({ shared: false, issue: null }),
        },
      } as never, { uri, relatedSources: params }, operation);
    return {
      read, probe, ctx, operation, templateDocumentOwnership, authoredSourceOwnership, workspaceSummary, projectCandidates,
      invalidate: () => { current = false; },
    };
  }

  test.each(["app-world", "resource-library-authoring"])("shares only the active %s proof with the exact key projection", async kind => {
    const h = setup(kind);
    const response = await h.probe();
    expect(h.templateDocumentOwnership.mock.calls).toEqual([[{ projectKey: "ui", includeOwnershipAnalysisKind: true }]]);
    expect(h.projectCandidates).not.toHaveBeenCalled();
    expect(h.workspaceSummary).not.toHaveBeenCalled();
    const separate = await h.read([view]);
    expect(response.relatedSources).toEqual({ ...separate, documentVersion: 4 });
    expect(response.relatedSources?.uris).toEqual([view, script]);
    expect((await h.probe({ documentVersion: 4, previousResultId: separate.resultId })).relatedSources)
      .toEqual({ documentVersion: 4, resultId: separate.resultId, uris: null });
  });

  test("does not generalize a template claim across project or presentation boundaries", async () => {
    const h = setup();
    expect((await h.probe({ documentVersion: 3 })).relatedSources).toBeUndefined();
    expect((await h.probe({ documentVersion: 4 }, shared)).relatedSources).toBeUndefined();
    expect(h.templateDocumentOwnership.mock.calls.every(([request]) => typeof request === "string")).toBe(true);
    expect((await setup("outside-aurelia").probe()).relatedSources).toBeUndefined();
    h.authoredSourceOwnership.mockImplementationOnce(async () => ({
      value: { owners: [{ projectKey: "ui", projectRootDir: defaultWorkspaceRoot, role: "template" }] },
    })).mockImplementationOnce(async () => {
      h.invalidate();
      return { value: { owners: [] } };
    });
    expect((await h.probe()).relatedSources).toBeUndefined();
  });

  test("a failed optional projection neither asserts a pair nor poisons an independently proved owner", async () => {
    const h = setup();
    h.templateDocumentOwnership.mockRejectedValueOnce(new Error("classification failed"));
    const plain = await h.probe();
    expect(plain.templateOwned).toBe(true);
    expect(plain.relatedSources).toBeUndefined();
    expect(h.templateDocumentOwnership).toHaveBeenLastCalledWith("ui");
    h.authoredSourceOwnership.mockImplementationOnce(async () => ({
      value: { owners: [{ projectKey: "ui", projectRootDir: defaultWorkspaceRoot, role: "template" }] },
    })).mockRejectedValueOnce(new Error("counterpart failed"));
    const fallback = await h.probe();
    expect(fallback.templateOwned).toBe(true);
    expect(fallback.relatedSources).toBeUndefined();
  });

  test("opens only the exact visible owner once, retaining its paired shortcut but not an ambiguous one", async () => {
    const h = setup();
    const result = await h.read([view, script, view, shared]);
    expect(h.workspaceSummary).not.toHaveBeenCalled();
    expect(h.projectCandidates.mock.calls).toEqual([[{ projectKeys: ["ui"] }]]);
    expect(h.templateDocumentOwnership.mock.calls).toEqual([["ui"]]);
    expect(result.uris).toEqual([view, script]);
    expect(await h.read([script], result.resultId)).toEqual({ resultId: result.resultId, uris: null });
  });

  test("empty, ambiguous, excluded and foreign scopes open no projects and cost no summary read", async () => {
    const h = setup();
    await expect(h.read(null as never)).rejects.toMatchObject({ code: -32602 });
    for (const scope of [[], [uri("readme.html"), shared, "vscode-remote://other/app.ts", view + "?preview"]]) {
      expect((await h.read(scope)).uris).toEqual([]);
    }
    expect(h.templateDocumentOwnership).not.toHaveBeenCalled();
    expect(h.workspaceSummary).not.toHaveBeenCalled();
    expect(h.projectCandidates).not.toHaveBeenCalled();
    expect(h.authoredSourceOwnership.mock.calls).toEqual([[uri("readme.html")], [shared]]);
  });

  test("keeps a healthy sibling and reports a typed refusal even when the proof did not change", async () => {
    const h = setup();
    const initial = await h.read([view]);
    expect(await h.read([view, other], initial.resultId)).toEqual({
      uris: null, resultId: initial.resultId, entrypointSelectionRequired: ["example"],
    });
    expect((await h.read([other], initial.resultId)).uris).toEqual([]);
    expect(await h.read()).toMatchObject({ entrypointSelectionRequired: ["example"], uris: [view, script] });
  });

  test("does not mistake an unrelated operation failure for an unsupported application", async () => {
    const h = setup();
    for (const error of [new Error(refusal.message), refusal]) {
      h.templateDocumentOwnership.mockRejectedValueOnce(error);
      await expect(h.read([view])).rejects.toBe(error);
    }
  });

  test("a refused owner cannot prove template mode or block a separate exact template proof", async () => {
    const h = setup();
    const check = (uri: string) => handleSourceOwnership(h.ctx as never, { uri }, h.operation);
    expect(await check(other)).toMatchObject({ templateOwned: false, entrypointSelectionRequired: ["example"] });
    expect(await check(shared)).toMatchObject({ templateOwned: true, entrypointSelectionRequired: ["example"] });
  });
});

describe("handleWorkspaceStatus", () => {
  test("retention projects only the first matching kind while preserving exact native configuration", async () => {
    const ctx = createMockContext();
    const configUri = defaultDocumentUris.uriForHostPath("/test/workspace/aurelia.project.json");
    const witness = {
      result: "answered", coverage: "complete", selection: "not-applicable", summary: "First Aurelia project",
      value: [{ analysisKind: "aurelia-package-inspection", projectKey: "not-a-workspace-census" }],
    };
    const projectCandidates = vi.fn(() => witness);
    const operation = createTestOperation({ ...ctx.semanticRuntime, projectCandidates });
    const params = { projectAnalysisScope: "first-aurelia" as const, nativeProjectConfigurationUris: [configUri] };
    const status = await handleWorkspaceStatus(ctx as never, params, operation);
    expect(projectCandidates.mock.calls).toEqual([["first-aurelia"]]);
    expect(ctx.semanticRuntime.workspaceSummary).not.toHaveBeenCalled();
    expect(status?.projectAnalysisScope).toBe("first-aurelia");
    expect(status?.projectAnalysisCounts).toEqual([{ analysisKind: "aurelia-package-inspection", count: 1 }]);
    expect(JSON.stringify(status)).not.toContain("not-a-workspace-census");
    projectCandidates.mockReturnValueOnce({ ...witness, value: [] });
    const nativeOnly = await handleWorkspaceStatus(ctx as never, params, operation);
    expect(nativeOnly?.projectAnalysisCounts).toEqual([]);
    expect(nativeOnly?.nativeProjectConfigurations.rows[0]?.sourceUri).toBe(configUri);
  });

  test("returns the semantic-runtime summary envelope without reclassifying project shape", async () => {
    const ctx = createMockContext();
    const operation = createContextTestOperation(ctx);

    const configUri = defaultDocumentUris.uriForHostPath("/test/workspace/aurelia.project.json");
    const response = await handleWorkspaceStatus(ctx as never, {
      nativeProjectConfigurationUris: [configUri],
    }, operation);

    expect(ctx.semanticRuntime.workspaceSummary).toHaveBeenCalledWith();
    expect(ctx.semanticRuntime.nativeProjectConfigurations).toHaveBeenCalledWith([configUri]);
    expect(response?.fingerprint).toBe(testAnalysisGeneration.fingerprint);
    expect(response).not.toHaveProperty("projectAnalysisScope");
    expect(response?.projectAnalysisCounts).toEqual([{ analysisKind: "app-world", count: 1 }]);
    expect(response?.nativeProjectConfigurations.rows).toEqual([{
      projectKey: "app",
      projectRootUri: defaultDocumentUris.uriForHostPath("/test/workspace"),
      sourceUri: defaultDocumentUris.uriForHostPath("/test/workspace/aurelia.project.json"),
      appliedExcludedSourceRootUris: [defaultDocumentUris.uriForHostPath("/test/workspace/golden")],
      diagnosticCount: 0,
    }]);
    expect(response?.answer.coverage).toBe("complete");
    expect(response).not.toHaveProperty("value");
  });
});

describe("handleRenameFromTs", () => {
  const renameWorkspaceRoot = path.resolve("test-workspace");
  const renameTypeScriptUri = pathToFileURL(path.join(renameWorkspaceRoot, "src/app.ts")).toString();

  test("maps one validated TypeScript and Aurelia rename plan", async () => {
    const tsDocument = TextDocument.create(
      renameTypeScriptUri,
      "typescript",
      1,
      "class App { title = ''; }",
    );
    const templateText = "<p>${title}</p>";
    const ctx = createMockContext({
      workspaceRoot: renameWorkspaceRoot,
      ensureProgramDocument: vi.fn(() => tsDocument),
      lookupText: vi.fn(() => templateText),
      lookupDocumentSnapshot: vi.fn((uri: string) =>
        uri.endsWith("/src/app.html")
          ? snapshot(uri, templateText, 4, "html")
          : null,
      ),
    });
    ctx.semanticRuntime.templateRenameFromTypeScript.mockResolvedValue({
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      coverage: "complete",
      summary: "mock",
      value: {
        displayText: "mock",
        status: "available",
        reason: null,
        selectedMemberName: "title",
        placeholder: "title",
        targetSource: {
          kind: "source-span-address",
          label: "src/app.ts@12..17",
          path: "src/app.ts",
          start: 12,
          end: 17,
        },
        activeSource: {
          kind: "source-span-address",
          label: "src/app.ts@12..17",
          path: "src/app.ts",
          start: 12,
          end: 17,
        },
        edits: [
          {
            editKind: "typescript-reference",
            source: {
              kind: "source-span-address",
              label: "src/app.ts@12..17",
              path: "src/app.ts",
              start: 12,
              end: 17,
            },
            oldText: "title",
            newText: "heading",
          },
          {
            editKind: "template-usage",
            source: {
              kind: "source-span-address",
              label: "src/app.html@5..10",
              path: "src/app.html",
              start: 5,
              end: 10,
            },
            oldText: "title",
            newText: "heading",
          },
        ],
        candidateRows: [],
        templateReferenceCount: 1,
        typeScriptReferenceCount: 1,
      },
      page: null,
    });

    const result = await handleRenameFromTs(
      ctx as never,
      {
        uri: tsDocument.uri,
        position: { line: 0, character: 12 },
        newName: "heading",
      },
      createContextTestOperation(ctx),
    );

    expect(
      ctx.semanticRuntime.templateRenameFromTypeScript,
    ).toHaveBeenCalledWith(
      tsDocument.uri,
      { line: 0, character: 12 },
      "heading",
    );
    expect(result).toMatchObject({
      status: "success",
      templateReferenceCount: 1,
      typeScriptReferenceCount: 1,
      candidateCount: 0,
    });
    if (result.status !== "success") {
      throw new Error("Expected successful rename propagation.");
    }
    const changes = result.workspaceEdit.documentChanges ?? [];
    expect(changes).toHaveLength(2);
    expect(changes.find((change) =>
      "textDocument" in change && change.textDocument.uri.endsWith("/src/app.ts")
    )).toMatchObject({
      textDocument: {
        uri: expect.stringContaining("src/app.ts"),
        version: 1,
      },
    });
    const templateChange = changes.find((change) =>
      "textDocument" in change && change.textDocument.uri.endsWith("/src/app.html")
    );
    expect(templateChange).toMatchObject({
      textDocument: {
        uri: expect.stringContaining("src/app.html"),
        version: 4,
      },
    });
    expect(templateChange != null && "edits" in templateChange ? templateChange.edits : []).toEqual([
      {
        range: {
          start: { line: 0, character: 5 },
          end: { line: 0, character: 10 },
        },
        newText: "heading",
      },
    ]);
  });

  test("maps semantic-runtime preparation for a cross-domain symbol", async () => {
    const tsDocument = TextDocument.create(
      renameTypeScriptUri,
      "typescript",
      1,
      "class App { title = ''; }",
    );
    const ctx = createMockContext({
      workspaceRoot: renameWorkspaceRoot,
      ensureProgramDocument: vi.fn(() => tsDocument),
    });
    ctx.semanticRuntime.templateRenameFromTypeScript.mockResolvedValue({
      schemaVersion: "0.2",
      result: "answered",
      selection: "exact",
      coverage: "complete",
      summary: "available",
      value: {
        displayText: "available",
        status: "available",
        reason: null,
        selectedMemberName: "title",
        placeholder: "title",
        targetSource: null,
        activeSource: {
          kind: "source-span-address",
          label: "src/app.ts@12..17",
          path: "src/app.ts",
          start: 12,
          end: 17,
        },
        edits: [],
        candidateRows: [],
        templateReferenceCount: 1,
        typeScriptReferenceCount: 0,
      },
      page: null,
    });

    const result = await handleRenameFromTs(
      ctx as never,
      { uri: tsDocument.uri, position: { line: 0, character: 13 } },
      createContextTestOperation(ctx),
    );

    expect(result).toEqual({
      status: "available",
      selectionKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
      range: {
        start: { line: 0, character: 12 },
        end: { line: 0, character: 17 },
      },
      placeholder: "title",
      message: "available",
      templateReferenceCount: 1,
      typeScriptReferenceCount: 0,
      candidateCount: 0,
      candidates: [],
    });
    expect(ctx.semanticRuntime.templateRenameFromTypeScript).toHaveBeenCalledWith(
      tsDocument.uri,
      { line: 0, character: 13 },
      null,
    );
  });

  test("returns not-applicable when a TypeScript symbol has no Aurelia references", async () => {
    const tsDocument = TextDocument.create(
      renameTypeScriptUri,
      "typescript",
      1,
      "class App { title = ''; }",
    );
    const ctx = createMockContext({
      workspaceRoot: renameWorkspaceRoot,
      ensureProgramDocument: vi.fn(() => tsDocument),
    });
    ctx.semanticRuntime.templateRenameFromTypeScript.mockResolvedValue({
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      coverage: "complete",
      summary: "not applicable",
      value: {
        displayText: "No proven Aurelia references.",
        status: "not-available",
        reason: "no-aurelia-references",
        selectedMemberName: "title",
        placeholder: "title",
        targetSource: null,
        activeSource: null,
        edits: [],
        candidateRows: [],
        templateReferenceCount: 0,
        typeScriptReferenceCount: 0,
      },
      page: null,
    });

    const result = await handleRenameFromTs(
      ctx as never,
      {
        uri: tsDocument.uri,
        position: { line: 0, character: 12 },
        newName: "heading",
      },
      createContextTestOperation(ctx),
    );

    expect(result).toMatchObject({
      status: "not-applicable",
      reason: "no-aurelia-references",
      templateReferenceCount: 0,
      typeScriptReferenceCount: 0,
      candidateCount: 0,
    });
    expect(result).not.toHaveProperty("guardedNativeRename");
  });

  test("a native handoff requires an exact current selection and a readable declaration on both calls", async () => {
    const text = "/* 📦 */ item.serial";
    const doc = TextDocument.create(renameTypeScriptUri, "typescript", 1, text);
    const ctx = createMockContext({
      workspaceRoot: renameWorkspaceRoot,
      ensureProgramDocument: () => doc,
      lookupText: (uri: string) => uri.endsWith("/model.ts") ? "type Row = { 'serial': number }" : null,
    });
    const active = {
      kind: "source-span-address", path: "src/app.ts", label: "serial",
      start: text.indexOf("serial"), end: text.length,
    };
    const target = { ...active, path: "src/model.ts", start: 13, end: 21 };
    const value = {
      status: "not-available", reason: "no-aurelia-references", guardedNativeRename: true,
      selectedMemberName: "serial", placeholder: "serial", activeSource: active, targetSource: target,
      edits: [], candidateRows: [], templateReferenceCount: 0, typeScriptReferenceCount: 0,
    };
    const ask = (patch = {}, newName?: string, character = active.start + 1, coverage = "complete") => {
      ctx.semanticRuntime.templateRenameFromTypeScript.mockResolvedValue({
        schemaVersion: "0.2", result: "answered", selection: "exact", coverage, summary: "native only",
        value: { ...value, ...patch, displayText: "native only" }, page: null,
      });
      return handleRenameFromTs(ctx as never, {
        uri: doc.uri, position: { line: 0, character }, newName,
      }, createContextTestOperation(ctx));
    };
    const first = await ask();
    expect(first).toMatchObject({
      status: "not-applicable", reason: "no-aurelia-references",
      guardedNativeRename: {
        placeholder: "serial", selectionKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        range: { start: doc.positionAt(active.start), end: doc.positionAt(active.end) },
      },
    });
    expect(await ask({}, "updated")).toEqual(first);
    expect(first).not.toHaveProperty("workspaceEdit");
    const invalid = { status: "blocked", reason: "prepare-mapping-failed" };
    for (const patch of [
      { activeSource: { ...active, path: target.path } },
      { activeSource: { ...active, end: active.end - 1 } },
      { targetSource: null }, { targetSource: { ...target, path: "src/missing.ts" } },
      { targetSource: { ...target, end: target.start } }, { targetSource: { ...target, end: 99 } },
      { placeholder: "wrong" }, { selectedMemberName: "wrong" }, { typeScriptReferenceCount: 1 },
    ]) {
      expect(await ask(patch)).toMatchObject(invalid);
      expect(await ask(patch, "updated")).toMatchObject(invalid);
    }
    expect(await ask({}, "updated", 0)).toMatchObject(invalid);
    expect(await ask({}, "updated", active.start, "open")).toMatchObject(invalid);
  });

  test("refuses candidate-bearing propagation with exact authored locations", async () => {
    const tsDocument = TextDocument.create(
      renameTypeScriptUri,
      "typescript",
      1,
      "class App { title = ''; }",
    );
    const templateText = "<p>${title}</p>";
    const ctx = createMockContext({
      workspaceRoot: renameWorkspaceRoot,
      ensureProgramDocument: vi.fn(() => tsDocument),
      lookupText: vi.fn(() => templateText),
    });
    ctx.semanticRuntime.templateRenameFromTypeScript.mockResolvedValue({
      schemaVersion: "0.2",
      result: "answered",
      selection: "exact",
      coverage: "open",
      summary: "unresolved candidates",
      value: {
        displayText: "Rename was refused because one same-name location is unresolved.",
        status: "not-available",
        reason: "unresolved-candidates",
        selectedMemberName: "title",
        placeholder: "title",
        targetSource: null,
        activeSource: {
          kind: "source-span-address",
          label: "src/app.ts@12..17",
          path: "src/app.ts",
          start: 12,
          end: 17,
        },
        edits: [],
        candidateRows: [{
          referenceKind: "template-usage",
          name: "title",
          definitionName: "app",
          bindingKind: "property",
          dependencyKinds: [],
          candidateReason: "target-open",
          source: {
            kind: "source-span-address",
            label: "src/app.html@5..10",
            path: "src/app.html",
            start: 5,
            end: 10,
          },
          targetSource: null,
        }],
        templateReferenceCount: 1,
        typeScriptReferenceCount: 0,
      },
      page: null,
    });

    const result = await handleRenameFromTs(
      ctx as never,
      {
        uri: tsDocument.uri,
        position: { line: 0, character: 12 },
        newName: "heading",
      },
      createContextTestOperation(ctx),
    );

    expect(result).toEqual({
      status: "refused",
      reason: "unresolved-candidates",
      selectedMemberName: "title",
      message: "Rename was refused because one same-name location is unresolved.",
      templateReferenceCount: 1,
      typeScriptReferenceCount: 0,
      candidateCount: 1,
      candidates: [{
        uri: expect.stringContaining("src/app.html"),
        range: {
          start: { line: 0, character: 5 },
          end: { line: 0, character: 10 },
        },
        name: "title",
        reason: "target-open",
      }],
    });
  });

  test("returns blocked when any cross-domain edit fails old-text validation", async () => {
    const tsDocument = TextDocument.create(
      renameTypeScriptUri,
      "typescript",
      1,
      "class App { title = ''; }",
    );
    const ctx = createMockContext({
      workspaceRoot: renameWorkspaceRoot,
      ensureProgramDocument: vi.fn(() => tsDocument),
      lookupText: vi.fn(() => "<p>${stale}</p>"),
      lookupDocumentSnapshot: vi.fn((uri: string) =>
        uri.endsWith("/src/app.html")
          ? snapshot(uri, "<p>${stale}</p>", 4, "html")
          : null,
      ),
    });
    ctx.semanticRuntime.templateRenameFromTypeScript.mockResolvedValue({
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      coverage: "complete",
      summary: "mock",
      value: {
        displayText: "mock",
        status: "available",
        reason: null,
        selectedMemberName: "title",
        placeholder: "title",
        targetSource: null,
        activeSource: null,
        edits: [
          {
            editKind: "template-usage",
            source: {
              kind: "source-span-address",
              label: "src/app.html@5..10",
              path: "src/app.html",
              start: 5,
              end: 10,
            },
            oldText: "title",
            newText: "heading",
          },
        ],
        candidateRows: [],
        templateReferenceCount: 1,
        typeScriptReferenceCount: 0,
      },
      page: null,
    });

    const result = await handleRenameFromTs(
      ctx as never,
      {
        uri: tsDocument.uri,
        position: { line: 0, character: 12 },
        newName: "heading",
      },
      createContextTestOperation(ctx),
    );

    expect(result).toMatchObject({
      status: "blocked",
      reason: "mapping-failed",
      templateReferenceCount: 1,
      typeScriptReferenceCount: 0,
      candidateCount: 0,
    });
    expect(result.status === "blocked" ? result.failures?.[0] : "").toContain(
      'expected "title"',
    );
  });
});
