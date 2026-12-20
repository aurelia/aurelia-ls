import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { LSPErrorCodes, type CodeAction } from "vscode-languageserver/node";
import { AureliaProtocolRequest, type RenameFromTsResponse } from "../../src/protocol.js";
import {
  changeDocument, collectEdits, createAureliaAppFixture, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
  type RenameResult,
} from "./helpers/lsp-harness.js";

test("one retained session never chooses an edit by presentation order, including a use hidden from TS rename", async () => {
  const html = "<p>${label} ${total}</p>";
  const script = [
    "import { customElement } from 'aurelia'; import template from './shared.html';",
    "@customElement({ name: 'app-root', template }) export class AppRoot { label = 5; idref = 6; }",
  ].join("\n");
  const fixture = createAureliaAppFixture({ "src/app.ts": script, "src/shared.html": html });
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(fixture);
  const source = fileUri(fixture, "src/shared.html");
  const other = source.replace("shared.html", "%73hared.html");
  const model = fileUri(fixture, "src/app.ts");
  const cursor = { textDocument: { uri: source }, position: positionAt(html, html.indexOf("label") + 1) };
  const prepare = (uri = source) => connection.sendRequest("textDocument/prepareRename", { ...cursor, textDocument: { uri } });
  const rename = () => connection.sendRequest<RenameResult>("textDocument/rename", { ...cursor, newName: "caption" });
  const scriptRename = (newName?: string) => connection.sendRequest<RenameFromTsResponse>(
    AureliaProtocolRequest.RenameFromTypeScript, {
      uri: model, position: positionAt(script, script.indexOf("label") + 1), newName,
    });
  const position = positionAt(html, html.indexOf("total") + 1);
  const resolve = (action: CodeAction) => connection.sendRequest<CodeAction>("codeAction/resolve", action);
  const expectLabelRename = async () => {
    expect(await prepare()).toMatchObject({ placeholder: "label" });
    const edits = collectEdits(await rename());
    expect(edits).toHaveLength(2);
    for (const [uri, text] of [[model, script], [source, html]] as const) {
      const start = text.indexOf("label");
      expect(edits).toContainEqual({
        uri, range: { start: positionAt(text, start), end: positionAt(text, start + 5) }, newText: "caption",
      });
    }
    expect(await scriptRename("caption")).toMatchObject({ status: "success" });
  };
  try {
    await initialize(connection, child, getStderr, fixture);
    openDocument(connection, source, "html", html);
    await expectLabelRename();
    const [action] = await connection.sendRequest<CodeAction[]>("textDocument/codeAction", {
      textDocument: { uri: source }, range: { start: position, end: position }, context: { diagnostics: [] },
    });
    expect((await resolve(action!)).edit).toBeDefined();
    // Both buffers use version 1. The second replaces the only use of
    // label at exactly the same range, and the repair would edit only app.ts.
    openDocument(connection, other, "html", html.replace("label", "idref"));
    expect(await pullDiagnostics(other, 30_000)).toMatchObject([
      { code: "missing-expression-member", message: expect.stringContaining("total") },
    ]);
    expect(await pullDiagnostics(source, 30_000)).toMatchObject([{ code: "conflicting-open-document" }]);
    await expect(prepare()).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed, message: expect.stringContaining("shared.html") });
    await expect(rename()).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
    for (const name of [undefined, "caption"]) {
      expect(await scriptRename(name)).toMatchObject({ status: "blocked", message: expect.stringContaining("shared.html") });
    }
    expect((await resolve(action!)).edit).toBeUndefined();
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: source } });
    expect(await prepare(other)).toMatchObject({ placeholder: "idref" });
    // The remaining editor has no label use, but still reads the missing
    // total. Yielding at prepare would let a native rename capture that read.
    expect(await scriptRename()).toMatchObject({ status: "available", placeholder: "label", templateReferenceCount: 0 });
    expect(await scriptRename("total")).toMatchObject({ status: "refused", reason: "name-conflict" });
    const start = script.indexOf("label");
    expect(await scriptRename("caption")).toMatchObject({
      status: "success", templateReferenceCount: 0, typeScriptReferenceCount: 1,
      workspaceEdit: { documentChanges: [{
        textDocument: { uri: model },
        edits: [{
          range: { start: positionAt(script, start), end: positionAt(script, start + "label".length) },
          newText: "caption",
        }],
      }] },
    });
    // With no remaining lookup at risk, the native provider can take over.
    changeDocument(connection, other, "<p>${idref}</p>", 2);
    expect(await scriptRename("caption")).toMatchObject({ status: "not-applicable", reason: "no-aurelia-references" });
    openDocument(connection, source, "html", html);
    await expect(prepare(other)).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: other } });
    await expectLabelRename();
    expect((await resolve(action!)).edit).toBeDefined();
    const otherScript = model.replace("app.ts", "%61pp.ts");
    openDocument(connection, model, "typescript", script);
    openDocument(connection, otherScript, "typescript", script.replace("label", "title"));
    const selection = { uri: model, documentVersion: 1, position: positionAt(script, script.indexOf("label") + 1) };
    const read = () => connection.sendRequest<RenameFromTsResponse>(AureliaProtocolRequest.RenameFromTypeScript, selection);
    expect(await read()).toMatchObject({ status: "blocked", reason: "document-changed" });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: otherScript } });
    expect(await read()).toMatchObject({ status: "available", placeholder: "label" });
    expect(readFileSync(fileURLToPath(model), "utf8")).toBe(script);
    expect(readFileSync(fileURLToPath(source), "utf8")).toBe(html);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(fixture, { recursive: true, force: true });
  }
}, 60_000);
