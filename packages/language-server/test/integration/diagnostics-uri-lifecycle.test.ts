import { expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { MessageConnection } from "vscode-languageserver/node";
import {
  createAureliaAppFixture,
  fileUri,
  initialize,
  observeDiagnosticRefreshes,
  startServer,
  waitForExit,
} from "./helpers/lsp-harness.js";

const CREATED = 1;
const CHANGED = 2;
const DELETED = 3;

test("diagnostics retire old file and folder URIs and settle after delete/recreate churn", async () => {
  const fixture = createLifecycleFixture();
  const { connection, child, dispose, getStderr, pullDiagnosticReport } = startServer(fixture);
  const refreshes = observeDiagnosticRefreshes();

  try {
    await initialize(connection, child, getStderr, fixture, {
      diagnostics: refreshes,
    });

    const initialRelativePath = "src/components/lifecycle-card.html";
    const initialUri = fileUri(fixture, initialRelativePath);
    const initial = await expectDiagnostic(pullDiagnosticReport, initialUri, "missingLifecycle");

    const fileRenamedRelativePath = "src/components/renamed-card.html";
    let refreshCursor = refreshes.events.length;
    renameTemplateFile(fixture, initialRelativePath, fileRenamedRelativePath);
    notifyWatchedFiles(connection, [
      { uri: initialUri, type: DELETED },
      { uri: fileUri(fixture, fileRenamedRelativePath), type: CREATED },
      { uri: fileUri(fixture, "src/components/lifecycle-card.ts"), type: CHANGED },
    ]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    await expectExplicitClear(pullDiagnosticReport, initialUri, initial.resultId);
    let currentUri = fileUri(fixture, fileRenamedRelativePath);
    let current = await expectDiagnostic(pullDiagnosticReport, currentUri, "missingLifecycle");

    // Exercise two opposite structural transitions inside one debounce window. The
    // intermediate URI was previously published, but only the final authored URI may
    // retain Problems after the coalesced generation settles.
    renameTemplateFile(fixture, fileRenamedRelativePath, initialRelativePath);
    refreshCursor = refreshes.events.length;
    notifyWatchedFiles(connection, [
      { uri: currentUri, type: DELETED },
      { uri: initialUri, type: CREATED },
      { uri: fileUri(fixture, "src/components/lifecycle-card.ts"), type: CHANGED },
    ]);
    renameTemplateFile(fixture, initialRelativePath, fileRenamedRelativePath);
    notifyWatchedFiles(connection, [
      { uri: initialUri, type: DELETED },
      { uri: currentUri, type: CREATED },
      { uri: fileUri(fixture, "src/components/lifecycle-card.ts"), type: CHANGED },
    ]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    await expectExplicitClear(pullDiagnosticReport, initialUri);
    current = await expectDiagnostic(pullDiagnosticReport, currentUri, "missingLifecycle", current.resultId);

    const oldFolderRelativePath = "src/components";
    const newFolderRelativePath = "src/renamed-components";
    const oldFolderUri = currentUri;
    refreshCursor = refreshes.events.length;
    renameComponentFolder(fixture, oldFolderRelativePath, newFolderRelativePath);
    currentUri = fileUri(fixture, `${newFolderRelativePath}/renamed-card.html`);
    notifyWatchedFiles(connection, [
      { uri: oldFolderUri, type: DELETED },
      { uri: fileUri(fixture, `${oldFolderRelativePath}/lifecycle-card.ts`), type: DELETED },
      { uri: currentUri, type: CREATED },
      { uri: fileUri(fixture, `${newFolderRelativePath}/lifecycle-card.ts`), type: CREATED },
      { uri: fileUri(fixture, "src/app.ts"), type: CHANGED },
    ]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    await expectExplicitClear(pullDiagnosticReport, oldFolderUri, current.resultId);
    current = await expectDiagnostic(pullDiagnosticReport, currentUri, "missingLifecycle");

    const currentPath = path.join(fixture, newFolderRelativePath, "renamed-card.html");
    const retainedText = fs.readFileSync(currentPath, "utf8");
    refreshCursor = refreshes.events.length;
    fs.unlinkSync(currentPath);
    notifyWatchedFiles(connection, [{ uri: currentUri, type: DELETED }]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    await expectExplicitClear(pullDiagnosticReport, currentUri, current.resultId);

    fs.writeFileSync(currentPath, retainedText, "utf8");
    refreshCursor = refreshes.events.length;
    notifyWatchedFiles(connection, [{ uri: currentUri, type: CREATED }]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    await expectDiagnostic(pullDiagnosticReport, currentUri, "missingLifecycle");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 90_000);

test("diagnostics clear and reappear when authored-source configuration membership changes", async () => {
  const fixture = createLifecycleFixture();
  const { connection, child, dispose, getStderr, pullDiagnosticReport } = startServer(fixture);
  const configPath = path.join(fixture, "aurelia.project.json");
  const configUri = fileUri(fixture, "aurelia.project.json");
  const templateUri = fileUri(fixture, "src/components/lifecycle-card.html");
  const refreshes = observeDiagnosticRefreshes();

  try {
    await initialize(connection, child, getStderr, fixture, {
      diagnostics: refreshes,
    });
    const admitted = await expectDiagnostic(pullDiagnosticReport, templateUri, "missingLifecycle");

    let refreshCursor = refreshes.events.length;
    fs.writeFileSync(configPath, JSON.stringify({
      version: 1,
      authoredSources: { excludedRoots: ["src/components"] },
    }), "utf8");
    notifyWatchedFiles(connection, [{ uri: configUri, type: CHANGED }]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    const excluded = await expectExplicitClear(pullDiagnosticReport, templateUri, admitted.resultId);
    expect(excluded.resultId).not.toBe(admitted.resultId);

    refreshCursor = refreshes.events.length;
    fs.writeFileSync(configPath, JSON.stringify({ version: 1 }), "utf8");
    notifyWatchedFiles(connection, [{ uri: configUri, type: CHANGED }]);
    await refreshes.waitForRefreshAfter(refreshCursor);

    const readmitted = await expectDiagnostic(
      pullDiagnosticReport,
      templateUri,
      "missingLifecycle",
      excluded.resultId,
    );
    expect(readmitted.resultId).not.toBe(excluded.resultId);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 60_000);

test("closing either presentation URI restores the remaining buffer or disk diagnostics", async () => {
  const fixture = createLifecycleFixture();
  const { connection, child, dispose, getStderr, pullDiagnosticReport } = startServer(fixture);
  const uri = fileUri(fixture, "src/components/lifecycle-card.html");
  const alias = uri.replace("lifecycle-card.html", "%6Cifecycle-card.html");
  const disk = "<template>${missingLifecycle}</template>";
  const open = (u: string, text: string) => connection.sendNotification("textDocument/didOpen", {
    textDocument: { uri: u, languageId: "html", version: 1, text },
  });
  const close = (u: string) => connection.sendNotification("textDocument/didClose", { textDocument: { uri: u } });
  try {
    await initialize(connection, child, getStderr, fixture);
    for (const closeOriginalFirst of [false, true]) {
      await open(uri, disk.replace("missingLifecycle", "existing"));
      await expectExplicitClear(pullDiagnosticReport, uri);
      await open(alias, disk);
      // The alias is the current compiler input. Its missing member is not
      // present in the other buffer, so its coordinates must not be copied.
      await expectDiagnostic(pullDiagnosticReport, alias, "missingLifecycle");
      await expectPresentationNotice(pullDiagnosticReport, uri);
      await close(closeOriginalFirst ? uri : alias);
      if (closeOriginalFirst) await expectDiagnostic(pullDiagnosticReport, alias, "missingLifecycle");
      else await expectExplicitClear(pullDiagnosticReport, uri);
      await close(closeOriginalFirst ? alias : uri);
      await expectDiagnostic(pullDiagnosticReport, uri, "missingLifecycle");
    }
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 45_000);

async function expectPresentationNotice(
  pull: ReturnType<typeof startServer>["pullDiagnosticReport"],
  uri: string,
  previous?: string,
) {
  const result = await pull(uri, previous);
  expect(result).toMatchObject({
    kind: "full",
    items: [{
      code: "conflicting-open-document", severity: 3, source: "aurelia",
      message: expect.stringMatching(/close/i),
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    }],
  });
  return result.resultId;
}

test("a second presentation cannot lend its clean report or its symbol to another open buffer", async () => {
  const root = createLifecycleFixture();
  const { connection, child, dispose, getStderr, pullDiagnosticReport: pull } = startServer(root);
  const a = fileUri(root, "src/components/lifecycle-card.html");
  const b = a.replace("lifecycle-card.html", "%6Cifecycle-card.html");
  const normalized = a.replace("lifecycle-card.html", "l%69fecycle-card.html");
  const missing = "<template>${mistaken}</template>";
  const valid = missing.replace("mistaken", "existing");
  const open = (uri: string, text: string) => connection.sendNotification("textDocument/didOpen", {
    textDocument: { uri, languageId: "html", version: 1, text },
  });
  const position = { line: 0, character: missing.indexOf("mistaken") + 1 };
  const lookup = (uri: string) => connection.sendRequest("textDocument/definition", { textDocument: { uri }, position });
  const refreshes = observeDiagnosticRefreshes();
  try {
    await initialize(connection, child, getStderr, root, { diagnostics: refreshes });
    await open(a, missing);
    const broken = await expectDiagnostic(pull, a, "mistaken");
    await open(b, valid);
    await expectExplicitClear(pull, b);
    const conflict = await expectPresentationNotice(pull, a, broken.resultId);
    expect(await pull(a, conflict)).toMatchObject({ kind: "unchanged", resultId: conflict });
    const neither = await expectPresentationNotice(pull, normalized);
    for (const uri of [a, normalized]) {
      expect(await lookup(uri)).toBeNull();
      expect(await connection.sendRequest("textDocument/hover", { textDocument: { uri }, position })).toBeNull();
      expect(await connection.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } }))
        .toEqual({ data: [] });
    }
    const selected = await lookup(b);
    expect(selected).toMatchObject([{ targetUri: fileUri(root, "src/components/lifecycle-card.ts") }]);
    // Only the losing buffer changes here. The selected text stays identical,
    // yet a previous conflict report has to retire, including under a third URI.
    const cursor = refreshes.events.length;
    await connection.sendNotification("textDocument/didChange", {
      textDocument: { uri: a, version: 2 }, contentChanges: [{ text: valid }],
    });
    await refreshes.waitForRefreshAfter(cursor);
    await expectExplicitClear(pull, a, conflict);
    await expectExplicitClear(pull, normalized, neither);
    expect(await lookup(normalized)).toEqual(selected);

    await connection.sendNotification("textDocument/didChange", {
      textDocument: { uri: b, version: 2 }, contentChanges: [{ text: missing }],
    });
    await expectDiagnostic(pull, b, "mistaken");
    const again = await expectPresentationNotice(pull, normalized);
    const closing = refreshes.events.length;
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: a } });
    await refreshes.waitForRefreshAfter(closing);
    await expectDiagnostic(pull, normalized, "mistaken", again);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

function createLifecycleFixture(): string {
  return createAureliaAppFixture({
    "aurelia.project.json": JSON.stringify({ version: 1 }),
    "src/app.ts": [
      "import { customElement } from 'aurelia';",
      "import { LifecycleCard } from './components/lifecycle-card';",
      "@customElement({ name: 'app-root', template: '<template><lifecycle-card></lifecycle-card></template>', dependencies: [LifecycleCard] })",
      "export class AppRoot {}",
    ].join("\n"),
    "src/components/lifecycle-card.ts": [
      "import { customElement } from 'aurelia';",
      "import template from './lifecycle-card.html';",
      "@customElement({ name: 'lifecycle-card', template })",
      "export class LifecycleCard { existing = 1; }",
    ].join("\n"),
    "src/components/lifecycle-card.html": "<template>${missingLifecycle}</template>",
  });
}

function renameTemplateFile(
  fixture: string,
  oldRelativePath: string,
  newRelativePath: string,
): void {
  fs.renameSync(path.join(fixture, oldRelativePath), path.join(fixture, newRelativePath));
  const viewModelPath = path.join(fixture, "src/components/lifecycle-card.ts");
  const nextModule = `./${path.basename(newRelativePath)}`;
  fs.writeFileSync(
    viewModelPath,
    fs.readFileSync(viewModelPath, "utf8").replace(/\.\/(?:lifecycle-card|renamed-card)\.html/u, nextModule),
    "utf8",
  );
}

function renameComponentFolder(
  fixture: string,
  oldRelativePath: string,
  newRelativePath: string,
): void {
  fs.renameSync(path.join(fixture, oldRelativePath), path.join(fixture, newRelativePath));
  const appPath = path.join(fixture, "src/app.ts");
  fs.writeFileSync(
    appPath,
    fs.readFileSync(appPath, "utf8").replace("./components/lifecycle-card", "./renamed-components/lifecycle-card"),
    "utf8",
  );
}

function notifyWatchedFiles(
  connection: MessageConnection,
  changes: readonly { readonly uri: string; readonly type: number }[],
): void {
  connection.sendNotification("workspace/didChangeWatchedFiles", { changes });
}

async function expectDiagnostic(
  pull: ReturnType<typeof startServer>["pullDiagnosticReport"],
  uri: string,
  marker: string,
  previousResultId?: string,
) {
  const report = await pull(uri, previousResultId, { retrigger: true });
  expect(report.kind).toBe("full");
  if (report.kind !== "full") throw new Error(`Expected a full diagnostic report for ${uri}.`);
  expect(report.items.some((item) => item.message.includes(marker))).toBe(true);
  return report;
}

async function expectExplicitClear(
  pull: ReturnType<typeof startServer>["pullDiagnosticReport"],
  uri: string,
  previousResultId?: string,
) {
  const report = await pull(uri, previousResultId, { retrigger: true });
  expect(report.kind).toBe("full");
  if (report.kind !== "full") throw new Error(`Expected an explicit full clear for ${uri}.`);
  expect(report.items).toEqual([]);
  return report;
}
