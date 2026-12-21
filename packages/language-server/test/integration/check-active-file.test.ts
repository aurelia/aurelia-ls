import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ErrorCodes } from "vscode-languageserver/node";
import { expect, test } from "vitest";
import { AureliaProtocolRequest, type ActiveFileCheckResponse } from "../../src/protocol.js";
import {
  changeDocument, createAureliaAppFixture, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

test("an explicit file check separates a repair from lost ownership on the same untouched template", async () => {
  const script = `import { customElement } from 'aurelia';
import template from './views/queue.html';
@customElement({ name: 'repair-app', template })
export class AppRoot { filter = ''; }`;
  const html = '<!-- 🛠 -->\r\n<input type="checkbox" checked.bind="includeCustomers">';
  const root = createAureliaAppFixture({
    "src/app.ts": script,
    "src/views/queue.html": html,
    "src/views/unpaired.html": "<b>Nothing here</b>",
    "src/types.d.ts": "declare module '*.html' { const value: string; export default value; }",
    "aurelia.project.json": '{"version":2}',
  });
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(root);
  const target = fileUri(root, "src/views/queue.html");
  const owner = fileUri(root, "src/app.ts");
  const unpaired = fileUri(root, "src/views/unpaired.html");
  const check = (uri = target, documentVersion = 1) =>
    connection.sendRequest<ActiveFileCheckResponse>(AureliaProtocolRequest.CheckActiveFile, { uri, documentVersion });
  try {
    await initialize(connection, child, getStderr, root);
    await expect(check(target, 1.5)).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    expect(await check()).toEqual({ status: "stale" });
    openDocument(connection, target, "html", html);
    const before = await check();
    if (before.status !== "checked") throw new Error(JSON.stringify(before));
    expect(before.configuration).toBeUndefined();
    const at = html.indexOf("includeCustomers");
    expect(before.templateScope).toMatchObject({ request: "template-file", representation: "represented" });
    expect(before.owner.projectPath).toBe("src/views/queue.html");
    expect(before.findings).toContainEqual(expect.objectContaining({
      code: "missing-expression-member", range: {
        start: positionAt(html, at), end: positionAt(html, at + "includeCustomers".length),
      },
    }));
    expect((await pullDiagnostics(target, 30_000)).map(row => [row.code, row.range]))
      .toEqual(before.findings.map(row => [row.code, row.range]));
    expect((await check())).toMatchObject({ evidenceKey: before.evidenceKey });
    const name = html.indexOf("checked.bind");
    const position = positionAt(html, name);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: target } });
    // An on-disk SourceDocument uses version zero to satisfy TextDocument.
    // That is not evidence that the editor is still open at version zero.
    const explainZero = () => connection.sendRequest(AureliaProtocolRequest.AttributeInterpretationExplanation, {
      uri: target, documentVersion: 0, projectKey: before.owner.projectKey, position,
      range: { start: position, end: positionAt(html, name + "checked.bind".length) },
    });
    expect(await explainZero()).toMatchObject({
      documentVersion: null, result: { status: "refused", refusal: { kind: "documentUnavailable" } },
    });
    openDocument(connection, target, "html", html, 0);
    expect(await explainZero()).toMatchObject({ documentVersion: 0, result: { status: "explained" } });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: target } });
    openDocument(connection, target, "html", html);
    // A preview buffer can name the same path without being that file.
    // Its apparent repair must not change any request about the real source.
    for (const uri of [target + "?preview=before", owner + "#alternate"]) {
      const preview = uri.startsWith(target) ? "<p>Ready</p>" : script.replace("filter = '';", "includeCustomers = false;");
      openDocument(connection, uri, uri.startsWith(target) ? "html" : "typescript", preview);
      expect(await check()).toMatchObject({ status: "checked", findings: before.findings });
      expect(await pullDiagnostics(target, 30_000)).toMatchObject(before.findings.map(({ code, range }) => ({ code, range })));
      expect(await check(uri)).toEqual({ status: "unavailable" });
      await expect(connection.sendRequest(AureliaProtocolRequest.SourceOwnership, { uri }))
        .rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
      expect(await pullDiagnostics(uri, 30_000)).toEqual([]);
      await connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
    // Another presentation of the same host path is live at the very same
    // version, but only that presentation repaired the expression.
    const alias = target.replace("queue.html", "%71ueue.html");
    openDocument(connection, alias, "html", "<p>Ready</p>");
    expect(await check(alias)).toMatchObject({ status: "checked", documentVersion: 1, count: 0 });
    expect(await check()).toEqual({ status: "stale" });
    for (const method of [AureliaProtocolRequest.BuildProfile, AureliaProtocolRequest.FrameworkReport]) {
      expect(await connection.sendRequest(method, { uri: target, documentVersion: 1 })).toEqual({ status: "stale" });
    }
    expect(await connection.sendRequest(AureliaProtocolRequest.AttributeInterpretationExplanation, {
      uri: target, documentVersion: 1, projectKey: before.owner.projectKey, position,
      range: { start: position, end: positionAt(html, name + "checked.bind".length) },
    })).toMatchObject({ result: { status: "refused", refusal: { kind: "documentVersionMismatch" } } });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: alias } });
    expect(await check()).toMatchObject({ status: "checked", findings: before.findings });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: target } });
    openDocument(connection, alias, "html", html);
    // A client that normalizes URIs can still refer to the only presentation.
    expect(await check()).toMatchObject({ status: "checked", findings: before.findings });
    const secondAlias = target.replace("queue.html", "q%75eue.html");
    openDocument(connection, secondAlias, "html", "<p>Also ready</p>");
    expect(await check()).toEqual({ status: "stale" });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: secondAlias } });
    expect(await check()).toMatchObject({ status: "checked", findings: before.findings });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: alias } });
    openDocument(connection, target, "html", html);
    // The closed model changes on disk, without a test-supplied diagnostic refresh.
    writeFileSync(path.join(root, "src/app.ts"), script.replace("filter = '';", "includeCustomers = false;"));
    const fixed = await check();
    expect(fixed).toMatchObject({ status: "checked", documentVersion: 1, count: 0,
      templateScope: { representation: "represented" }, evidenceKey: expect.not.stringMatching(before.evidenceKey) });
    openDocument(connection, unpaired, "html", "<b>Nothing here</b>");
    expect(await check(unpaired)).toMatchObject({ status: "checked", count: 0,
      templateScope: { request: "template-file", representation: "unrepresented" } });
    openDocument(connection, owner, "typescript", script);
    expect(await check(owner)).toMatchObject({ status: "checked", templateScope: { request: "other-file" } });
    expect(await check()).toMatchObject({ status: "checked", findings: before.findings });
    changeDocument(connection, target, html + "\n", 2);
    expect(await check()).toEqual({ status: "stale" });
    const settings = fileUri(root, "aurelia.project.json");
    openDocument(connection, settings, "jsonc", '{"version":2,"authoredSources":{"excludedRoots":["src/views"]}}');
    expect(await check(target, 2)).toMatchObject({
      status: "unowned", owners: [],
      configuration: { projectKey: before.owner.projectKey, applicationState: "applied", excludedRoot: "src/views",
        source: { uri: settings, documentVersion: 1 }, unappliedSourceScope: false },
    });
    expect(await check(settings)).toEqual({ status: "unavailable" });
    changeDocument(connection, settings, '{"version":2,"authoredSources":{"excludedRoots":["src/views/"]}}', 2);
    const invalid = await check(target, 2);
    expect(invalid).toMatchObject({ status: "checked", count: before.count, findings: before.findings,
      configuration: { applicationState: "partial", unappliedSourceScope: true, source: { uri: settings, documentVersion: 2 } } });
    changeDocument(connection, settings, '{"version":2,"authoredSource":{"excludedRoots":["src/views"]}}', 3);
    const rejected = await check(target, 2);
    expect(rejected).toMatchObject({ status: "checked", count: before.count, findings: before.findings,
      configuration: { applicationState: "rejected", unappliedSourceScope: true, source: { uri: settings, documentVersion: 3 } } });
    if (invalid.status !== "checked" || rejected.status !== "checked") throw new Error("Missing check.");
    expect(invalid.evidenceKey).not.toBe(rejected.evidenceKey);
    changeDocument(connection, settings, '{"version":2}', 4);
    const restored = await check(target, 2);
    expect(restored).toMatchObject({ status: "checked", documentVersion: 2, findings: before.findings });
    expect(restored).not.toHaveProperty("configuration");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
