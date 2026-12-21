import { linkSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { ServerContext } from "../../src/context.js";
import { handleRouterProjects } from "../../src/handlers/router-projects.js";
import { selectReviewProject } from "../../src/handlers/review-project.js";
import { aureliaWorkspaceEditContentRevision } from "../../src/protocol.js";
import { SourceDocument } from "../../src/runtime/source-document.js";
import { languageIdForSource } from "../../src/utils/document-kind.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { createFixture, fileUri } from "../integration/helpers/lsp-harness.js";
import { createTestOperation, testAnalysisGeneration } from "./test-request-guard.js";

const temporary: string[] = [];
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

const directoryLink = (target: string, name: string) =>
  symlinkSync(target, name, process.platform === "win32" ? "junction" : "dir");

function fixture(files: Record<string, string>) {
  const root = createFixture(files);
  temporary.push(root);
  const documentUris = new WorkspaceDocumentUris();
  const uri = (name: string) => fileUri(root, name);
  const host = (name: string) => path.join(root, name);
  const ctx = { documentUris, ownsDocument: (uri: string) => documentUris.ownsDocument(uri) } as ServerContext;
  const reads: string[] = [];
  const buffers = new Map<string, { version: number; text: string }>();
  const openDocument = (uri: string) => {
    const buffer = buffers.get(uri);
    return buffer ? new SourceDocument({ uri, languageId: languageIdForSource(uri), ...buffer }) : null;
  };
  const documents = {
    openDocument,
    lookupReadableDocument(uri: string) {
      reads.push(uri);
      return openDocument(uri) ?? new SourceDocument({
        uri, languageId: languageIdForSource(uri), version: null,
        text: readFileSync(documentUris.hostPath(uri)!, "utf8"),
      });
    },
  };
  return { ctx, uri, host, documents, reads, buffers };
}

test("resolves exact app anchors from native configuration or nested project-relative admissions, not filenames", async () => {
  const f = fixture({
    "north/aurelia.project.json": '{"version":2}',
    "south/aurelia.project.json": '{"version":2,"frameworkProfile":"bad"}',
    "north/src/app.html": "different", "south/src/app.html": "\uFEFF🌿 current",
    "south/src/shared.ts": "shared", "south/src/types.d.ts": "declare const a: number;",
    "south/src/generated.ts": "generated",
  });
  f.ctx.documentUris.configure(f.uri("."));
  const north = { projectKey: "north", rootDir: f.host("north") };
  const south = { projectKey: "south", rootDir: f.host("south") };
  const sourceRequests: string[] = [];
  const generation = { ...testAnalysisGeneration };
  const operation = createTestOperation({
    generation, documents: f.documents,
    workspaceSummary: () => ({ result: "answered", value: {
      workspaceKey: "workspace", nativeProjectConfigurationCount: 2, appCandidates: [north, south],
    } }),
    nativeProjectConfigurations: ([uri]: string[]) => {
      const project = uri === f.uri("north/aurelia.project.json") ? north : south;
      return { result: "answered", value: { rows: [{
        projectKey: project.projectKey, projectRootDir: project.rootDir, filePath: f.ctx.documentUris.hostPath(uri!),
        applicationState: project === north ? "applied" : "partial",
      }] } };
    },
    sourceFiles: (projectKey: string) => {
      sourceRequests.push(projectKey);
      return { result: "answered", value: { rows: [
        { projectKey, path: "src/types.d.ts", role: "declaration" },
        { projectKey, path: "src/generated.ts", role: "generated" },
        { projectKey, path: "src/shared.ts", role: "app-source" },
        { projectKey, path: "src/app.html", role: "template" },
      ] } };
    },
    authoredSourceOwnership: (uri: string) => ({
      result: "answered", value: { sourceFilePath: f.ctx.documentUris.hostPath(uri), owners: uri.endsWith(".html")
        ? [{ projectKey: south.projectKey, projectRootDir: south.rootDir, role: "template" }]
        : [north, south].map(project => ({ projectKey: project.projectKey, projectRootDir: project.rootDir, role: "app-source" })) },
    }),
  });
  const catalog = () => handleRouterProjects(f.ctx, operation);
  const initial = await catalog();
  const html = f.uri("south/src/app.html");
  expect(sourceRequests).toEqual(["south"]);
  expect(f.reads).toEqual([f.uri("north/aurelia.project.json"), html]);
  expect(initial.projects).toMatchObject([
    { projectKey: "north", projectRootUri: f.uri("north"), anchor: { uri: f.uri("north/aurelia.project.json") }, reason: null },
    { projectKey: "south", projectRootUri: f.uri("south"), anchor: {
      uri: html, range: null, documentVersion: null, contentRevision: aureliaWorkspaceEditContentRevision("🌿 current"),
    }, reason: null },
  ]);
  expect(initial.projects[0]!.key).not.toBe(initial.projects[1]!.key);
  generation.requestEpoch++;
  generation.fingerprint = "different-request";
  expect(await catalog()).toEqual(initial);
  f.buffers.set(html, { version: 3, text: "dirty" });
  const changed = await catalog();
  expect(changed.projects[0]).toEqual(initial.projects[0]);
  expect(changed.projects[1]!.key).not.toBe(initial.projects[1]!.key);
  expect(changed.projects[1]!.scopeKey).toBe(initial.projects[1]!.scopeKey);
  expect(changed.projects[1]!.anchor).toMatchObject({
    uri: html, documentVersion: 3, contentRevision: aureliaWorkspaceEditContentRevision("dirty"),
  });
  f.buffers.set(html, { version: 3, text: "reopened" });
  expect((await catalog()).projects[1]!.key).not.toBe(changed.projects[1]!.key);
});

test("never projects another client, a sibling alias or an ambiguous admission into the app picker", async () => {
  const f = fixture({
    "workspace/app/excluded/main.ts": "excluded", "workspace/other/main.ts": "sibling",
    "workspace/app/aurelia.project.json": "{}", "elsewhere/main.ts": "outside",
    "workspace/app/ambiguous.ts": "shared",
  });
  f.ctx.documentUris.configure(f.uri("workspace"), [f.uri("workspace/app/excluded")]);
  directoryLink(f.host("workspace/other"), f.host("workspace/app/alias"));
  directoryLink(f.host("elsewhere"), f.host("workspace/redirected"));
  linkSync(f.host("workspace/other/main.ts"), f.host("workspace/app/hard.ts"));
  const projects = ["workspace/app", "workspace/app/excluded", "workspace/redirected", "elsewhere"]
    .map(name => ({ projectKey: path.basename(name), rootDir: f.host(name) }));
  const owner = { projectKey: "app", projectRootDir: f.host("workspace/app"), role: "app-source" };
  const queries: string[] = [];
  const ownership: string[] = [];
  const operation = createTestOperation({
    documents: f.documents,
    workspaceSummary: () => ({ result: "answered", value: {
      workspaceKey: "workspace", nativeProjectConfigurationCount: 1, appCandidates: projects,
    } }),
    nativeProjectConfigurations: () => ({ result: "answered", value: { rows: [
      { ...owner, filePath: f.host("workspace/app/aurelia.project.json"), applicationState: "applied" },
      { ...owner, projectKey: "second", filePath: f.host("workspace/app/aurelia.project.json"), applicationState: "applied" },
    ] } }),
    sourceFiles: (projectKey: string) => {
      queries.push(projectKey);
      return { result: "answered", value: {
        rows: ["../other/main.ts", "alias/main.ts", "missing.ts", "excluded/main.ts", "hard.ts", "ambiguous.ts"]
          .map(path => ({ projectKey, path, role: "app-source" })),
      } };
    },
    authoredSourceOwnership: (uri: string) => {
      ownership.push(uri);
      return { result: "answered", value: {
        sourceFilePath: f.ctx.documentUris.hostPath(uri), owners: [owner, { ...owner, projectKey: "sibling" }],
      } };
    },
  });
  const result = await handleRouterProjects(f.ctx, operation);
  expect(result.projects).toMatchObject([
    { projectKey: "app", anchor: null, reason: expect.stringContaining("uniquely owned") },
    { projectKey: "redirected", anchor: null, reason: expect.stringContaining("link") },
  ]);
  expect(queries).toEqual(["app"]);
  expect(ownership).toEqual([f.uri("workspace/app/ambiguous.ts")]);
  expect(f.reads).toEqual([]);
});

test("direct review and project selection agree on the workspace boundary, including an unsaved origin", async () => {
  const f = fixture({ "actual/aurelia.project.json": "{}", "outer/main.ts": "" });
  const rootDir = f.host("outer/app");
  directoryLink(f.host("actual"), rootDir);
  const owner = { projectKey: "app", projectRootDir: rootDir };
  const config = f.uri("outer/app/aurelia.project.json");
  const draft = f.uri("outer/app/draft.html");
  f.buffers.set(config, { version: 3, text: "{}" });
  f.buffers.set(draft, { version: 3, text: "unsaved" });
  const operation = createTestOperation({
    documents: f.documents,
    workspaceSummary: () => ({ result: "answered", value: {
      workspaceKey: "outer", nativeProjectConfigurationCount: 1, appCandidates: [{ projectKey: "app", rootDir }],
    } }),
    nativeProjectConfigurations: () => ({ result: "answered", value: { rows: [
      { ...owner, filePath: f.host("outer/app/aurelia.project.json"), applicationState: "applied", diagnosticCount: 0 },
    ] } }),
    authoredSourceOwnership: () => ({ result: "answered", value: { owners: [owner] } }),
  });
  const select = (uri: string) => selectReviewProject(f.ctx, { uri, documentVersion: 3 }, operation);
  const anchor = async () => (await handleRouterProjects(f.ctx, operation)).projects[0]?.anchor;

  f.ctx.documentUris.configure(f.uri("outer"));
  expect(await anchor()).toBeNull();
  expect((await select(config)).status).toBe("unowned");
  expect((await select(draft)).status).toBe("unowned");
  expect(f.reads).toEqual([]);

  // The same spelling is valid when the user explicitly opened that project as the workspace.
  f.ctx.documentUris.configure(f.uri("outer/app"));
  expect(await anchor()).toMatchObject({ uri: config, documentVersion: 3 });
  expect((await select(config)).status).toBe("ready");
  expect((await select(draft)).status).toBe("ready");
  f.buffers.delete(draft);
  expect((await select(draft)).status).toBe("stale");
});

test("a workspace junction supports a real authored script but retargeting invalidates an equal-byte anchor", async () => {
  const f = fixture({ "first/main.js": "same", "other/main.js": "same" });
  const rootDir = f.host("app");
  directoryLink(f.host("first"), rootDir);
  f.ctx.documentUris.configure(f.uri("app"));
  const operation = createTestOperation({
    documents: f.documents,
    workspaceSummary: () => ({ result: "answered", value: {
      workspaceKey: "workspace", nativeProjectConfigurationCount: 0, appCandidates: [{ projectKey: "app", rootDir }],
    } }),
    sourceFiles: () => ({ result: "answered", value: { rows: [
      { projectKey: "app", path: "main.js", role: "app-source" },
    ] } }),
    authoredSourceOwnership: () => ({ result: "answered", value: {
      sourceFilePath: f.host("app/main.js"), owners: [{ projectKey: "app", projectRootDir: rootDir, role: "app-source" }],
    } }),
  });
  const read = async () => (await handleRouterProjects(f.ctx, operation)).projects[0]!;
  const original = await read();
  expect(original.anchor?.uri).toBe(f.uri("app/main.js"));
  unlinkSync(rootDir);
  directoryLink(f.host("other"), rootDir);
  const moved = await read();
  expect(moved.anchor).toEqual(original.anchor);
  expect(moved.key).not.toBe(original.key);
  expect(moved.scopeKey).not.toBe(original.scopeKey);
});
