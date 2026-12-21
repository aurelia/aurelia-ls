import { readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { LSPErrorCodes, type CodeAction } from "vscode-languageserver/node";
import { AureliaProtocolRequest, type RenameFromTsResponse } from "../../src/protocol.js";
import {
  changeDocument, collectEdits, createAureliaAppFixture, createFixture, fileUri, initialize, observeDiagnosticRefreshes, openDocument, positionAt, startServer, waitForExit,
  type RenameResult,
} from "./helpers/lsp-harness.js";

test("a displaced draft belongs to its original reader even when its editor is outside that project", async () => {
  const saved = "<p>${leader}</p>";
  const draft = "<p>${driver}</p>";
  const script = [
    "import { customElement } from 'aurelia'; import template from './day/badge.html';",
    "@customElement({ name: 'delivery', template }) export class App { driver = 'Alex'; leader = 'Noah'; }",
  ].join("\n");
  const app = (name: string) => ({
    [name + "/package.json"]: JSON.stringify({ name, type: "module", dependencies: { aurelia: "^2.0.0-rc.2" } }),
    [name + "/tsconfig.json"]: JSON.stringify({
      compilerOptions: { module: "ESNext", moduleResolution: "Bundler", target: "ES2022", allowArbitraryExtensions: true },
      include: ["src"],
    }),
    [name + "/src/main.ts"]: "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();",
    [name + "/src/app.ts"]: script,
    [name + "/src/day/badge.html"]: saved,
  });
  const fixture = createFixture({
    "package.json": JSON.stringify({ name: "workspace", private: true, workspaces: ["delivery", "peer"] }),
    ...app("delivery"), ...app("peer"),
    "delivery/src/night/badge.html": saved,
  });
  const link = path.join(fixture, "scratch");
  const select = (name: string) => symlinkSync(path.join(fixture, "delivery/src", name), link, process.platform === "win32" ? "junction" : "dir");
  select("day");
  const { connection, child, dispose, getStderr } = startServer(fixture);
  const uri = fileUri(fixture, "scratch/badge.html");
  const source = fileUri(fixture, "delivery/src/day/badge.html");
  const rename = (name: string, newName?: string) => connection.sendRequest<RenameFromTsResponse>(
    AureliaProtocolRequest.RenameFromTypeScript, {
      uri: fileUri(fixture, name + "/src/app.ts"), position: positionAt(script, script.indexOf("driver") + 1), newName,
    });
  const native = { status: "not-applicable", reason: "no-aurelia-references" };
  const move = async (target: string) => {
    unlinkSync(link);
    select(target);
    await connection.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 2 }] });
  };
  try {
    await initialize(connection, child, getStderr, fixture);
    expect(await rename("delivery")).toMatchObject(native);
    openDocument(connection, uri, "html", draft);
    expect(await connection.sendRequest(AureliaProtocolRequest.SourceOwnership, { uri })).toMatchObject({
      owners: [{ projectKey: "workspace" }],
    });
    expect(await connection.sendRequest(AureliaProtocolRequest.SourceOwnership, { uri: source })).toMatchObject({
      owners: [{ projectKey: "delivery" }],
    });
    const observed = { status: "available", templateReferenceCount: 1 };
    expect(await rename("delivery")).toMatchObject(observed);
    await move("night");
    for (const name of [undefined, "pilot"]) {
      expect(await rename("delivery", name)).toMatchObject({
        status: "blocked", reason: "ambiguous-input", message: expect.stringContaining("scratch/badge.html"),
      });
      expect(await rename("peer", name)).toMatchObject(native);
    }
    await move("day");
    expect(await rename("delivery")).toMatchObject(observed);
    await move("night");
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
    expect(await rename("delivery", "pilot")).toMatchObject(native);
    expect(readFileSync(fileURLToPath(source), "utf8")).toBe(saved);
    expect(readFileSync(fileURLToPath(uri), "utf8")).toBe(saved);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(fixture, { recursive: true, force: true });
  }
}, 90_000);

test("replacing a directory link cannot turn the old draft into a clean view or authorize a script-only edit", async () => {
  const first = "<p>${driver}</p>";
  const next = "<p>${leader}</p>";
  const draft = first + "<!-- 📎 -->${missing}";
  const script = [
    "import { customElement } from 'aurelia'; import template from './active/badge.html';",
    "@customElement({ name: 'app-root', template }) export class AppRoot { driver = 'Alex'; leader = 'Noah'; }",
  ].join("\n");
  const fixture = createAureliaAppFixture({
    "src/app.ts": script, "modules/day/badge.html": first, "modules/night/badge.html": next,
    // The logical locator must be an admitted template in its own right.
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "ESNext", moduleResolution: "Bundler", target: "ES2022", preserveSymlinks: true },
      include: ["src"],
    }),
  });
  const link = path.join(fixture, "src/active");
  const select = (name: string) => symlinkSync(path.join(fixture, "modules", name), link, process.platform === "win32" ? "junction" : "dir");
  select("day");
  const { connection, child, pullDiagnosticReport, dispose, getStderr } = startServer(fixture);
  const signals = observeDiagnosticRefreshes();
  const uri = fileUri(fixture, "src/active/badge.html");
  const cursor = { textDocument: { uri }, position: positionAt(first, first.indexOf("driver") + 1) };
  const prepare = () => connection.sendRequest("textDocument/prepareRename", cursor);
  const scriptRename = (newName?: string) => connection.sendRequest<RenameFromTsResponse>(
    AureliaProtocolRequest.RenameFromTypeScript, {
      uri: fileUri(fixture, "src/app.ts"), position: positionAt(script, script.indexOf("driver") + 1), newName,
    });
  async function move(to: string) {
    const before = signals.events.length;
    unlinkSync(link);
    select(to);
    await connection.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 2 }] });
    await signals.waitForRefreshAfter(before);
  }
  try {
    await initialize(connection, child, getStderr, fixture, { diagnostics: signals });
    openDocument(connection, uri, "html", draft);
    await signals.waitForRefreshAfter(0);
    const missing = { code: "missing-expression-member", message: expect.stringContaining("missing") };
    const initial = await pullDiagnosticReport(uri);
    expect(initial).toMatchObject({ kind: "full", items: [missing] });
    expect(await prepare()).toMatchObject({ placeholder: "driver" });

    await move("night");
    const detached = await pullDiagnosticReport(uri, initial.resultId);
    expect(detached).toMatchObject({ kind: "full", items: [{ code: "retargeted-open-document", severity: 3 }] });
    expect(await pullDiagnosticReport(uri, detached.resultId)).toMatchObject({ kind: "unchanged" });
    await expect(prepare()).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
    for (const name of [undefined, "pilot"]) {
      expect(await scriptRename(name)).toMatchObject({ status: "blocked", message: expect.stringContaining("badge.html") });
    }

    // A second spelling can be pinned after the move. Although the two
    // drafts match byte for byte, only the new one can use the night file.
    const alias = uri.replace("badge.html", "%62adge.html");
    openDocument(connection, alias, "html", draft);
    expect(await pullDiagnosticReport(alias)).toMatchObject({ kind: "full", items: [missing] });
    const displaced = await pullDiagnosticReport(uri);
    expect(displaced).toMatchObject({ kind: "full", items: [{ code: "retargeted-open-document" }] });
    expect(await connection.sendRequest("textDocument/definition", cursor)).toBeNull();
    await expect(connection.sendRequest("textDocument/rename", { ...cursor, newName: "pilot" }))
      .rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed, message: expect.stringContaining("link") });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: alias } });

    await move("day");
    const restored = await pullDiagnosticReport(uri, displaced.resultId);
    expect(restored).toMatchObject({ kind: "full", items: [missing] });
    expect(await prepare()).toMatchObject({ placeholder: "driver" });
    await move("night");
    const movedAgain = await pullDiagnosticReport(uri, restored.resultId);
    expect(movedAgain).toMatchObject({ kind: "full", items: [{ code: "retargeted-open-document" }] });
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
    openDocument(connection, uri, "html", next);
    expect(await pullDiagnosticReport(uri, movedAgain.resultId)).toMatchObject({ kind: "full", items: [] });
    expect(await prepare()).toMatchObject({ placeholder: "leader" });
    expect(await scriptRename("pilot")).toMatchObject({ status: "not-applicable", reason: "no-aurelia-references" });
    expect(readFileSync(path.join(fixture, "modules/day/badge.html"), "utf8")).toBe(first);
    expect(readFileSync(fileURLToPath(uri), "utf8")).toBe(next);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(fixture, { recursive: true, force: true });
  }
}, 90_000);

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
    // Neither a virtual template that lacks this use nor a virtual model
    // can authorize native-only fallback or become a workspace edit target.
    for (const [uri, language, text] of [
      [source + "?preview", "html", "<p>Ready</p>"],
      [model + "#preview", "typescript", script.replace("label", "title")],
    ] as const) {
      openDocument(connection, uri, language, text);
      await expectLabelRename();
      await connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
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
