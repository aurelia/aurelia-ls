import { test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  changeDocument,
  copyFixtureDirectory,
  fileUri,
  initialize,
  observeDiagnosticRefreshes,
  openDocument,
  pathFromFileUri,
  positionAt,
  startServer,
  type TrackedDocument,
  waitForExit,
} from "./helpers/lsp-harness.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const helloWorldFixture = path.join(repoRoot, "fixtures", "hello-world");

test("template diagnostics use current dirty-buffer spans after offset churn", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html");
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);

    changeOpenBufferDocument(
      connection,
      myApp,
      `<!-- inserted before diagnostics -->\n${myApp.text.replace("state.searchText", "state.missingSearchText")}`,
    );

    const rows = await pullDiagnostics(myApp.uri, 10_000);
    const matches = rows.filter((row) => row.message.includes("missingSearchText"));
    expect(matches).toHaveLength(1);
    const [diagnostic] = matches;
    const start = myApp.text.indexOf("missingSearchText");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(diagnostic.range).toEqual({
      start: positionAt(myApp.text, start),
      end: positionAt(myApp.text, start + "missingSearchText".length),
    });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);

test("the first pull after a burst of opens and updates reflects the latest unsaved template", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const serverLogs: string[] = [];
  const logSubscription = connection.onNotification(
    "window/logMessage",
    (params: { message?: unknown }) => {
      if (typeof params.message === "string") {
        serverLogs.push(params.message);
      }
    },
  );

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html");
    const searchOffset = myApp.text.indexOf("state.searchText") + "state.".length;
    expect(searchOffset).toBeGreaterThanOrEqual("state.".length);
    await connection.sendRequest("textDocument/hover", {
      textDocument: { uri: myApp.uri },
      position: positionAt(myApp.text, searchOffset),
    });

    for (const [relPath, languageId] of [
      ["src/my-app.ts", "typescript"],
      ["src/components/product-card.html", "html"],
      ["src/components/product-card.ts", "typescript"],
      ["src/components/stock-badge.html", "html"],
      ["src/components/stock-badge.ts", "typescript"],
      ["src/attributes/display-hint.ts", "typescript"],
    ] as const) {
      openTrackedDocument(connection, fixture, relPath, languageId);
    }

    changeOpenBufferDocument(
      connection,
      myApp,
      myApp.text.replace("${preview.name}", "${heading()}"),
    );

    try {
      const rows = await pullDiagnostics(myApp.uri, 10000);
      const start = myApp.text.indexOf("heading()");
      expect(start).toBeGreaterThanOrEqual(0);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        code: "AUR0111",
        range: { start: positionAt(myApp.text, start), end: positionAt(myApp.text, start + "heading()".length) },
        relatedInformation: [expect.objectContaining({
          message: expect.stringContaining("TS2349"),
          location: { uri: myApp.uri, range: {
            start: positionAt(myApp.text, start), end: positionAt(myApp.text, start + "heading".length),
          } },
        })],
      });
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nServer lifecycle log:\n${serverLogs.join("\n")}`,
        { cause: error },
      );
    }
  } finally {
    logSubscription.dispose();
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 60000);

test("first pulls after a burst of dirty opens return each document's own marker", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);

  try {
    await initialize(connection, child, getStderr, fixture);
    const cases = [
      {
        relPath: "src/my-app.html",
        marker: "missingMyAppOpen",
        change: (text: string) => text.replace("preview.name", "preview.missingMyAppOpen"),
      },
      {
        relPath: "src/components/product-card.html",
        marker: "missingProductOpen",
        change: (text: string) => text.replace("item.description", "item.missingProductOpen"),
      },
      {
        relPath: "src/components/stock-badge.html",
        marker: "missingStockOpen",
        change: (text: string) => text.replace("item?.tone", "item?.missingStockOpen"),
      },
    ] as const;

    const opened = cases.map(({ relPath, change }) => {
      const text = change(fs.readFileSync(path.join(fixture, relPath), "utf8"));
      return openTrackedDocumentWithText(
        connection,
        fixture,
        relPath,
        "html",
        text,
      );
    });

    const reports = await Promise.all(opened.map(doc => pullDiagnostics(doc.uri, 10_000)));
    for (let index = 0; index < cases.length; index += 1) {
      const marker = cases[index]!.marker;
      const document = opened[index]!;
      const rows = reports[index]!;
      expect(rows).toHaveLength(1);
      expect(rows[0].message).toContain(marker);
      const start = document.text.indexOf(marker);
      expect(rows[0].range).toEqual({
        start: positionAt(document.text, start),
        end: positionAt(document.text, start + marker.length),
      });
    }
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 60000);

test("first and post-refresh pulls are clear after an unsaved invalid-to-valid burst", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const refreshes = observeDiagnosticRefreshes();

  try {
    await initialize(connection, child, getStderr, fixture, { diagnostics: refreshes });
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html");
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);

    const original = myApp.text;
    const broken = original.replace("state.searchText", "state.transientMissing");
    // First show that this specific defect is detectable on this fixture.
    const faultCursor = refreshes.events.length;
    changeOpenBufferDocument(connection, myApp, broken);
    await refreshes.waitForRefreshAfter(faultCursor);
    await expectUnsavedMarker(pullDiagnostics, myApp, "transientMissing");
    const repairCursor = refreshes.events.length;
    changeOpenBufferDocument(connection, myApp, original);
    await refreshes.waitForRefreshAfter(repairCursor);
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);

    const burstCursor = refreshes.events.length;
    changeOpenBufferDocument(connection, myApp, broken);
    changeOpenBufferDocument(connection, myApp, original);
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);
    await refreshes.waitForRefreshAfter(burstCursor);
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);
    expect(fs.readFileSync(pathFromFileUri(myApp.uri), "utf8")).toBe(original);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);

test("a dirty template marker is absent from the sibling's own diagnostic pull", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);

  try {
    await initialize(connection, child, getStderr, fixture);
    const myApp = openTrackedDocument(connection, fixture, "src/my-app.html", "html");
    const productCardHtml = openTrackedDocument(connection, fixture, "src/components/product-card.html", "html");
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);
    expect(await pullDiagnostics(productCardHtml.uri, 10_000)).toEqual([]);
    changeOpenBufferDocument(
      connection,
      productCardHtml,
      productCardHtml.text.replace("item.description", "missingCardMember"),
    );

    await expectUnsavedMarker(pullDiagnostics, productCardHtml, "missingCardMember");
    // A clean sibling is not enough: pulling an unowned template could also return [].
    expect(await pullDiagnostics(myApp.uri, 10_000)).toEqual([]);
    changeOpenBufferDocument(connection, myApp, myApp.text.replace("preview.name", "preview.siblingOnly"));
    const siblingRows = await pullDiagnostics(myApp.uri, 10_000);
    expect(siblingRows.map(row => row.message)).toEqual([expect.stringContaining("siblingOnly")]);
    expect(siblingRows[0].message).not.toContain("missingCardMember");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);

test("closing a dirty diagnostic document returns diagnostics to the host-owned text", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);

  try {
    await initialize(connection, child, getStderr, fixture);
    const productCardHtml = openTrackedDocument(connection, fixture, "src/components/product-card.html", "html");
    expect(await pullDiagnostics(productCardHtml.uri, 10_000)).toEqual([]);

    changeOpenBufferDocument(
      connection,
      productCardHtml,
      productCardHtml.text.replace("item.description", "missingCardMember"),
    );
    await expectUnsavedMarker(pullDiagnostics, productCardHtml, "missingCardMember");

    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: productCardHtml.uri } });
    const cleared = await pullDiagnostics(productCardHtml.uri);
    expect(cleared).toEqual([]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);

async function expectUnsavedMarker(
  pull: ReturnType<typeof startServer>["pullDiagnostics"],
  document: TrackedDocument,
  marker: string,
) {
  const start = document.text.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(fs.readFileSync(pathFromFileUri(document.uri), "utf8")).not.toContain(marker);
  expect(await pull(document.uri, 10_000)).toContainEqual(expect.objectContaining({
    message: expect.stringContaining(marker),
    range: { start: positionAt(document.text, start), end: positionAt(document.text, start + marker.length) },
  }));
}

function openTrackedDocument(
  connection: ReturnType<typeof startServer>["connection"],
  fixture: string,
  relPath: string,
  languageId: string,
): TrackedDocument {
  const text = fs.readFileSync(path.join(fixture, relPath), "utf8");
  return openTrackedDocumentWithText(connection, fixture, relPath, languageId, text);
}

function openTrackedDocumentWithText(
  connection: ReturnType<typeof startServer>["connection"],
  fixture: string,
  relPath: string,
  languageId: string,
  text: string,
): TrackedDocument {
  const uri = fileUri(fixture, relPath);
  const document: TrackedDocument = { uri, languageId, text, version: 1 };
  openDocument(connection, uri, languageId, text, document.version);
  return document;
}

function changeOpenBufferDocument(
  connection: ReturnType<typeof startServer>["connection"],
  document: TrackedDocument,
  text: string,
): void {
  expect(text, `expected ${document.uri} to change`).not.toBe(document.text);
  document.text = text;
  document.version += 1;
  changeDocument(connection, document.uri, document.text, document.version);
}
