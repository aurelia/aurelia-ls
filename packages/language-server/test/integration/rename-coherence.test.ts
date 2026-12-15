import { test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyWorkspaceEditToTrackedDocuments,
  changeDocument,
  collectEdits,
  copyFixtureDirectory,
  createAureliaAppFixture,
  fileUri,
  initialize,
  normalizedUriPath,
  openDocument,
  positionAt,
  type RenameResult,
  startServer,
  type TrackedDocument,
  waitForExit,
} from "./helpers/lsp-harness.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const helloWorldFixture = path.join(repoRoot, "fixtures", "hello-world");

test("rename from either language uses editor columns for a closed BOM-prefixed target", async () => {
  const html = "<p>${heading}</p><p>${neighbor}</p>";
  const script = "import {customElement} from 'aurelia'; import template from './app.html'; @customElement({name:'app-root',template}) export class AppRoot { heading = 'hello'; neighbor = 'kept'; }";
  const fixture = createAureliaAppFixture({ "src/app.html": "\uFEFF" + html, "src/app.ts": "\uFEFF" + script });
  const { connection, child, dispose, getStderr } = startServer(fixture);
  const htmlUri = fileUri(fixture, "src/app.html");
  const scriptUri = fileUri(fixture, "src/app.ts");
  const expectedRange = (text: string) => ({
    start: { line: 0, character: text.indexOf("heading") },
    end: { line: 0, character: text.indexOf("heading") + "heading".length },
  });
  try {
    await initialize(connection, child, getStderr, fixture);
    openDocument(connection, htmlUri, "html", html, 1);
    const fromTemplate = await connection.sendRequest("textDocument/rename", {
      textDocument: { uri: htmlUri }, position: expectedRange(html).start, newName: "caption",
    }) as RenameResult;
    expect(collectEdits(fromTemplate)).toHaveLength(2);
    expect(fromTemplate.documentChanges).toContainEqual({
      textDocument: { uri: scriptUri, version: null },
      edits: [{ range: expectedRange(script), newText: "caption" }],
    });

    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: htmlUri } });
    openDocument(connection, scriptUri, "typescript", script, 1);
    const fromScript = await connection.sendRequest("aurelia/renameFromTs", {
      uri: scriptUri, position: expectedRange(script).start, newName: "caption",
    }) as RenameFromTsResponse;
    if (fromScript.status !== "success") throw new Error("Expected a complete cross-language rename");
    expect(collectEdits(fromScript.workspaceEdit)).toHaveLength(2);
    expect(fromScript.workspaceEdit.documentChanges).toContainEqual({
      textDocument: { uri: htmlUri, version: null },
      edits: [{ range: expectedRange(html), newText: "caption" }],
    });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("template-origin bindable rename stays coherent across immediate open-buffer rename cycles", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    openTrackedDocument(connection, fixture, "src/components/stock-badge.ts", "typescript", documents, openUris);
    openTrackedDocument(connection, fixture, "src/components/stock-badge.html", "html", documents, openUris);
    await pullDiagnostics(myApp.uri);

    await prepareRenameAtNeedle(connection, myApp, "stock-badge item.bind");

    const first = await renameAtNeedle(connection, myApp, "stock-badge item.bind", "item2");
    expect(editPaths(first).sort()).toEqual([
      fileUri(fixture, "src/components/stock-badge.html"),
      fileUri(fixture, "src/components/stock-badge.ts"),
      myApp.uri,
    ].map(normalizedUriPath).sort());
    notifyChangedOpenDocuments(connection, applyWorkspaceEditToTrackedDocuments(first, documents), openUris);

    const second = await renameAtNeedle(connection, myApp, "stock-badge item2.bind", "item");
    notifyChangedOpenDocuments(connection, applyWorkspaceEditToTrackedDocuments(second, documents), openUris);

    const third = await renameAtNeedle(connection, myApp, "stock-badge item.bind", "item2");
    expect(editPaths(third)).toContain(normalizedUriPath(fileUri(fixture, "src/components/stock-badge.ts")));
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("template-origin bindable rename rebuilds from disk for closed edited target files", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    await pullDiagnostics(myApp.uri);

    await prepareRenameAtNeedle(connection, myApp, "stock-badge item.bind");

    const first = await renameAtNeedle(connection, myApp, "stock-badge item.bind", "item2");
    notifyChangedOpenDocuments(connection, applyWorkspaceEditToTrackedDocuments(first, documents), openUris);

    const second = await renameAtNeedle(connection, myApp, "stock-badge item2.bind", "item");
    expect(editPaths(second)).toContain(normalizedUriPath(fileUri(fixture, "src/components/stock-badge.ts")));
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("template-origin rename refuses atomically when a closed target mutates after planning", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    await pullDiagnostics(myApp.uri);
    const originalTemplate = fs.readFileSync(fileURLToPath(myApp.uri), "utf8");
    const closedTargetPath = path.join(fixture, "src/components/stock-badge.ts");
    const originalTarget = fs.readFileSync(closedTargetPath, "utf8");

    const rename = await renameAtNeedle(connection, myApp, "stock-badge item.bind", "item2");
    fs.writeFileSync(closedTargetPath, `// external race\n${originalTarget}`, "utf8");

    expect(() => applyWorkspaceEditToTrackedDocuments(rename, documents))
      .toThrow(/transaction content changed.*stock-badge\.ts/iu);
    expect(fs.readFileSync(fileURLToPath(myApp.uri), "utf8")).toBe(originalTemplate);
    expect(fs.readFileSync(closedTargetPath, "utf8")).toBe(`// external race\n${originalTarget}`);
    expect(fs.readFileSync(fileURLToPath(myApp.uri), "utf8")).not.toContain("item2");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30_000);

test("rename waits for source invalidation when a TypeScript offset shifts immediately before the request", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    const badgeTs = openTrackedDocument(connection, fixture, "src/components/stock-badge.ts", "typescript", documents, openUris);
    await pullDiagnostics(myApp.uri);

    await prepareRenameAtNeedle(connection, myApp, "stock-badge item.bind");

    badgeTs.text = badgeTs.text.replace("export class StockBadge", "// offset canary\nexport class StockBadge");
    badgeTs.version += 1;
    fs.writeFileSync(fileURLToPath(badgeTs.uri), badgeTs.text, "utf8");
    changeDocument(connection, badgeTs.uri, badgeTs.text, badgeTs.version);

    const rename = await renameAtNeedle(connection, myApp, "stock-badge item.bind", "item2");
    expect(editPaths(rename)).toContain(normalizedUriPath(badgeTs.uri));
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("TypeScript-origin bindable rename propagation stays coherent across merged edit cycles", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    const productCardTs = openTrackedDocument(connection, fixture, "src/components/product-card.ts", "typescript", documents, openUris);
    openTrackedDocument(connection, fixture, "src/components/product-card.html", "html", documents, openUris);
    await pullDiagnostics(myApp.uri);

    const first = await renameFromTsAtNeedle(connection, productCardTs, "@bindable item", "item2");
    expectRenameFromTsSuccess(first);
    expect(editPaths(first.workspaceEdit)).toContain(normalizedUriPath(productCardTs.uri));
    const firstChanged = applyWorkspaceEditToTrackedDocuments(first.workspaceEdit, documents);
    notifyChangedOpenDocuments(connection, firstChanged, openUris);

    const second = await renameFromTsAtNeedle(connection, productCardTs, "@bindable item2", "item");
    expectRenameFromTsSuccess(second);
    const secondChanged = applyWorkspaceEditToTrackedDocuments(second.workspaceEdit, documents);
    notifyChangedOpenDocuments(connection, secondChanged, openUris);

    const third = await renameFromTsAtNeedle(connection, productCardTs, "@bindable item", "item2");
    expectRenameFromTsSuccess(third);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("template pulls stay clear across cross-file bindable rename cycles", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    const stockBadgeHtml = openTrackedDocument(connection, fixture, "src/components/stock-badge.html", "html", documents, openUris);
    openTrackedDocument(connection, fixture, "src/components/stock-badge.ts", "typescript", documents, openUris);
    const expectBothClear = async () => {
      expect(await pullDiagnostics(myApp.uri)).toEqual([]);
      expect(await pullDiagnostics(stockBadgeHtml.uri)).toEqual([]);
    };
    await expectBothClear();

    const first = await renameAtNeedle(connection, myApp, "stock-badge item.bind", "item2");
    notifyChangedOpenDocuments(connection, applyWorkspaceEditToTrackedDocuments(first, documents), openUris);
    expect(myApp.text).toContain("stock-badge item2.bind");
    await expectBothClear();

    const second = await renameAtNeedle(connection, myApp, "stock-badge item2.bind", "item");
    notifyChangedOpenDocuments(connection, applyWorkspaceEditToTrackedDocuments(second, documents), openUris);
    expect(myApp.text).toContain("stock-badge item.bind");
    await expectBothClear();
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("a pull between a clean script close and reopen does not strand a template rename", async () => {
  const html = "<p>${state}</p>";
  const script = [
    "import { customElement } from 'aurelia';",
    "import template from './app.html';",
    "@customElement({ name: 'app-root', template })",
    "export class AppRoot { state = 'ready'; }",
  ].join("\n");
  const root = createAureliaAppFixture({ "src/app.html": html, "src/app.ts": script });
  const template = fileUri(root, "src/app.html");
  const owner = fileUri(root, "src/app.ts");
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(root);
  const target = { textDocument: { uri: template }, position: positionAt(html, html.indexOf("state") + 1) };
  const prepare = () => connection.sendRequest("textDocument/prepareRename", target);
  const close = () => connection.sendNotification("textDocument/didClose", { textDocument: { uri: owner } });
  try {
    await initialize(connection, child, getStderr, root);
    openDocument(connection, template, "html", html);
    openDocument(connection, owner, "typescript", script);
    await expect(prepare()).resolves.toMatchObject({ placeholder: "state" });

    // Same bytes and version throughout. A query while the owner is closed re-admits it from disk.
    await close();
    expect(await pullDiagnostics(template, 30_000)).toEqual([]);
    openDocument(connection, owner, "typescript", script);
    await expect(prepare()).resolves.toMatchObject({ placeholder: "state" });
    const edit = await connection.sendRequest<RenameResult>("textDocument/rename", { ...target, newName: "state2" });
    expect(collectEdits(edit)).toHaveLength(2);
    for (const [uri, text] of [[template, html], [owner, script]]) {
      const start = text.indexOf("state");
      expect(edit.documentChanges).toContainEqual({
        textDocument: { uri, version: 1 },
        edits: [{ range: { start: positionAt(text, start), end: positionAt(text, start + 5) }, newText: "state2" }],
      });
    }

    // Equal text on transfer must not pin the old value once disk actually changes.
    await close();
    fs.writeFileSync(path.join(root, "src/app.ts"), script.replace("state", "heading"));
    expect(await pullDiagnostics(template, 30_000)).toContainEqual(expect.objectContaining({
      code: "missing-expression-member", message: expect.stringContaining("state"),
    }));
    fs.writeFileSync(path.join(root, "src/app.ts"), script);
    await expect(prepare()).resolves.toMatchObject({ placeholder: "state" });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test("closed TypeScript source changes invalidate open template diagnostics", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const documents = new Map<string, TrackedDocument>();
  const openUris = new Set<string>();

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html", documents, openUris);
    expect(await pullDiagnostics(myApp.uri)).toEqual([]);

    const displayHintPath = path.join(fixture, "src/attributes/display-hint.ts");
    const displayHintUri = fileUri(fixture, "src/attributes/display-hint.ts");
    const originalDisplayHint = fs.readFileSync(displayHintPath, "utf8");

    fs.writeFileSync(displayHintPath, originalDisplayHint.replace(/\btone\b/g, "ton"), "utf8");
    notifyWatchedFileChanged(connection, displayHintUri);
    expect(await pullDiagnostics(myApp.uri, 10_000)).toContainEqual(expect.objectContaining({
      message: expect.stringContaining('property "tone" is not bindable'),
    }));

    fs.writeFileSync(displayHintPath, originalDisplayHint, "utf8");
    notifyWatchedFileChanged(connection, displayHintUri);
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);

function openTrackedDocument(
  connection: ReturnType<typeof startServer>["connection"],
  fixture: string,
  relPath: string,
  languageId: string,
  documents: Map<string, TrackedDocument>,
  openUris: Set<string>,
): TrackedDocument {
  const uri = fileUri(fixture, relPath);
  const text = fs.readFileSync(path.join(fixture, relPath), "utf8");
  const document: TrackedDocument = { uri, languageId, text, version: 1 };
  documents.set(uri, document);
  openUris.add(uri);
  openDocument(connection, uri, languageId, text, document.version);
  return document;
}

function notifyChangedOpenDocuments(
  connection: ReturnType<typeof startServer>["connection"],
  changed: readonly TrackedDocument[],
  openUris: ReadonlySet<string>,
): void {
  for (const document of changed) {
    if (!openUris.has(document.uri)) continue;
    changeDocument(connection, document.uri, document.text, document.version);
  }
}

function notifyWatchedFileChanged(
  connection: ReturnType<typeof startServer>["connection"],
  uri: string,
): void {
  connection.sendNotification("workspace/didChangeWatchedFiles", {
    changes: [{ uri, type: 2 }],
  });
}

async function prepareRenameAtNeedle(
  connection: ReturnType<typeof startServer>["connection"],
  document: TrackedDocument,
  needle: string,
): Promise<unknown> {
  return connection.sendRequest("textDocument/prepareRename", {
    textDocument: { uri: document.uri },
    position: positionAtNeedle(document, needle),
  });
}

async function renameAtNeedle(
  connection: ReturnType<typeof startServer>["connection"],
  document: TrackedDocument,
  needle: string,
  newName: string,
): Promise<RenameResult> {
  const result = await connection.sendRequest("textDocument/rename", {
    textDocument: { uri: document.uri },
    position: positionAtNeedle(document, needle),
    newName,
  });
  expect(result, `rename at ${needle} should return a WorkspaceEdit`).toBeTruthy();
  return result as RenameResult;
}

type RenameFromTsResponse =
  | {
    status: "success";
    workspaceEdit: RenameResult;
    message: string;
    templateReferenceCount: number;
    typeScriptReferenceCount: number;
    candidateCount: number;
  }
  | {
    status: "available" | "not-applicable" | "refused" | "blocked";
    reason: string;
    message: string;
    failures?: readonly string[];
    templateReferenceCount?: number;
    typeScriptReferenceCount?: number;
    candidateCount?: number;
  };

function expectRenameFromTsSuccess(
  response: RenameFromTsResponse,
): asserts response is Extract<RenameFromTsResponse, { status: "success" }> {
  expect(response.status).toBe("success");
}

async function renameFromTsAtNeedle(
  connection: ReturnType<typeof startServer>["connection"],
  document: TrackedDocument,
  needle: string,
  newName: string,
): Promise<RenameFromTsResponse> {
  return connection.sendRequest("aurelia/renameFromTs", {
    uri: document.uri,
    position: positionAtNeedle(document, needle),
    newName,
  }) as Promise<RenameFromTsResponse>;
}

function positionAtNeedle(document: TrackedDocument, needle: string): { line: number; character: number } {
  const offset = document.text.indexOf(needle);
  expect(offset, `expected to find ${JSON.stringify(needle)} in ${document.uri}`).toBeGreaterThanOrEqual(0);
  const memberStart = needle.indexOf("item");
  return positionAt(document.text, offset + memberStart + 1);
}

function editPaths(edit: RenameResult): string[] {
  return [...new Set(collectEdits(edit).map((row) => normalizedUriPath(row.uri)))];
}
