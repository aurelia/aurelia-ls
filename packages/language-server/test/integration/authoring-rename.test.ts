import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { LSPErrorCodes } from "vscode-languageserver/node";
import {
  AureliaProtocolRequest, type ProtocolWorkspaceEdit, type RenameFromTsResponse, type RenamePreparation,
} from "../../src/protocol.js";
import {
  changeDocument, copyFixtureDirectory, createAureliaAppFixture, fileUri, initialize, normalizedUriPath,
  openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const fixture = path.resolve(import.meta.dirname, "../../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces");
const edits = (result: ProtocolWorkspaceEdit) => result.documentChanges!.flatMap(change => {
  if (!("textDocument" in change)) throw new Error("Unexpected resource operation");
  return change.edits.map(edit => {
    if (!("newText" in edit)) throw new Error("Unexpected snippet");
    return { file: path.basename(normalizedUriPath(change.textDocument.uri)), text: edit.newText, start: edit.range.start };
  });
});

test("the public alias and internal member have different edits and rechecking sees an unedited dependency", async () => {
  const root = copyFixtureDirectory(fixture);
  const { connection, child, dispose, getStderr } = startServer(root);
  const script = fileUri(root, "src/product-card.ts");
  const template = fileUri(root, "src/product-card.html");
  const caller = fileUri(root, "src/app.html");
  const dependency = path.join(root, "src/app.ts");
  const baseline = readFileSync(dependency, "utf8");
  const body = readFileSync(path.join(root, "src/product-card.ts"), "utf8");
  const usage = readFileSync(path.join(root, "src/app.html"), "utf8");
  const local = readFileSync(path.join(root, "src/product-card.html"), "utf8");
  const member = positionAt(body, body.indexOf("labelText =") + 1);
  const label = { textDocument: { uri: caller }, position: positionAt(usage, usage.indexOf("display-label.bind") + 1) };
  const ts = (newName?: string, documentVersion = 1, position = member) =>
    connection.sendRequest<RenameFromTsResponse>(AureliaProtocolRequest.RenameFromTypeScript, {
      uri: script, documentVersion, position, newName,
    });
  const plan = async () => {
    const result = await ts("internalLabel");
    if (result.status !== "success") throw new Error(JSON.stringify(result));
    return result.workspaceEdit;
  };
  try {
    await initialize(connection, child, getStderr, root);
    openDocument(connection, script, "typescript", body);
    openDocument(connection, caller, "html", usage);
    const prepared = await ts();
    if (prepared.status !== "available") throw new Error(prepared.message);
    expect(prepared.placeholder).toBe("labelText");
    expect(await ts("internalLabel", 2)).toMatchObject({ status: "blocked", reason: "document-changed" });
    const internal = await plan();
    expect(internal.aureliaRename).toMatchObject({
      selectionKey: prepared.selectionKey, preservedAliases: { total: 1, examples: ["display-label"] },
    });
    expect(edits(internal)).toEqual(expect.arrayContaining([
      { file: "product-card.ts", text: "internalLabel", start: positionAt(body, body.indexOf("labelText =")) },
      { file: "product-card.html", text: "internalLabel", start: positionAt(local, local.indexOf("labelText")) },
    ]));
    expect(edits(internal)).toHaveLength(2);
    expect((await plan()).aureliaRename?.planKey).toBe(internal.aureliaRename!.planKey);

    const publicName = await connection.sendRequest<RenamePreparation>("textDocument/prepareRename", label);
    expect(publicName.placeholder).toBe("display-label");
    expect(publicName.selectionKey).not.toBe(prepared.selectionKey);
    const publicEdit = await connection.sendRequest<ProtocolWorkspaceEdit>("textDocument/rename", {
      ...label, newName: "public-label",
    });
    expect(publicEdit.aureliaRename?.selectionKey).toBe(publicName.selectionKey);
    expect(edits(publicEdit)).toEqual([
      { file: "app.html", text: "public-label", start: positionAt(usage, usage.indexOf("display-label.bind")) },
      { file: "product-card.ts", text: "public-label", start: positionAt(body, body.indexOf("display-label")) },
    ]);
    const literal = positionAt(body, body.indexOf("display-label") + "display-".length);
    const alias = await ts(undefined, 1, literal);
    if (alias.status !== "available") throw new Error(alias.message);
    expect(alias.placeholder).toBe("display-label");
    expect(alias.range).toEqual({ start: positionAt(body, body.indexOf("display-label")),
      end: positionAt(body, body.indexOf("display-label") + "display-label".length) });
    const literalEdit = await ts("public-label", 1, literal);
    if (literalEdit.status !== "success") throw new Error(literalEdit.message);
    expect(literalEdit.workspaceEdit.aureliaRename?.selectionKey).toBe(alias.selectionKey);
    expect(edits(literalEdit.workspaceEdit)).toEqual(edits(publicEdit));
    expect(await ts("title", 1, literal)).toMatchObject({ status: "refused", reason: "name-conflict" });
    // The identically spelled display-hint binding and the internal property are not part of this edit.
    expect(await ts("title")).toMatchObject({ status: "refused", reason: "name-conflict" });
    expect(await ts("displayLabel", 1, positionAt(body, body.indexOf("title =") + 1)))
      .toMatchObject({ status: "refused", reason: "name-conflict" });
    await expect(connection.sendRequest("textDocument/rename", { ...label, newName: "title" }))
      .rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed, data: { reason: "name-conflict" } });

    writeFileSync(dependency, baseline + "\n// input-only change\n");
    const sameEdits = await plan();
    expect(sameEdits.documentChanges).toEqual(internal.documentChanges);
    expect(sameEdits.aureliaRename?.planKey).not.toBe(internal.aureliaRename!.planKey);
    writeFileSync(dependency, baseline + "\nexport function readLabel(p: ProductCard){return p.labelText;}\n");
    const added = await plan();
    expect(edits(added)).toContainEqual(expect.objectContaining({ file: "app.ts", text: "internalLabel" }));
    expect(added.aureliaRename?.planKey).not.toBe(internal.aureliaRename!.planKey);
    writeFileSync(dependency, baseline);
    expect((await plan()).aureliaRename).toEqual(internal.aureliaRename);

    openDocument(connection, template, "html", local);
    const fromView = await connection.sendRequest<ProtocolWorkspaceEdit>("textDocument/rename", {
      textDocument: { uri: template }, position: positionAt(local, local.indexOf("labelText") + 1), newName: "internalLabel",
    });
    expect(fromView.aureliaRename?.preservedAliases).toEqual(internal.aureliaRename!.preservedAliases);
    expect(edits(fromView)).toEqual(edits(internal));
    changeDocument(connection, template, local.replace("<p>", '<p repeat.for="item of [1,2]">'), 2);
    expect(await ts("item")).toMatchObject({ status: "refused", reason: "name-conflict" });
    changeDocument(connection, template, "<!-- 🌿 -->\r\n" + local, 3);
    const shifted = await plan();
    expect(edits(shifted).find(row => row.file === "product-card.html")?.start.line)
      .toBe(positionAt(local, local.indexOf("labelText")).line + 1);
    expect(shifted.aureliaWorkspaceEditTransaction?.documents.find(file => file.uri.endsWith("/product-card.html"))?.version).toBe(3);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: template } });
    expect((await plan()).aureliaRename).toEqual(internal.aureliaRename);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("shared template disagreement refuses both origins, inherited agreement includes an unmounted consumer", async () => {
  const shared = "<p>${label}</p>";
  const source = `import { customElement } from 'aurelia';
import template from './shared.html';
import latent from './latent.html';
export class Base { label = 'base'; }
@customElement({ name: 'one-view', template }) export class One extends Base {}
@customElement({ name: 'two-view', template }) export class Two { label = 'other'; }
@customElement({ name: 'latent-view', template: latent }) export class Latent extends Base {}
@customElement({ name:'app-root', dependencies:[One,Two], template:'<one-view></one-view><two-view></two-view>' })
export class App {}`;
  const root = createAureliaAppFixture({
    "src/app.ts": source, "src/shared.html": shared, "src/latent.html": shared,
    "src/main.ts": "import Aurelia from 'aurelia'; import {App} from './app'; Aurelia.app(App).start();",
  });
  const { connection, child, dispose, getStderr } = startServer(root);
  const script = fileUri(root, "src/app.ts");
  const template = fileUri(root, "src/shared.html");
  const cursor = { textDocument: { uri: template }, position: positionAt(shared, shared.indexOf("label") + 1) };
  const ts = () => connection.sendRequest<RenameFromTsResponse>(AureliaProtocolRequest.RenameFromTypeScript, {
    uri: script, position: positionAt(source, source.indexOf("label =") + 1), newName: "caption",
  });
  const html = () => connection.sendRequest<ProtocolWorkspaceEdit>("textDocument/rename", { ...cursor, newName: "caption" });
  try {
    await initialize(connection, child, getStderr, root);
    openDocument(connection, script, "typescript", source);
    openDocument(connection, template, "html", shared);
    await expect(html()).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed, data: { reason: "shared-template-targets" } });
    expect(await ts()).toMatchObject({ status: "refused", reason: "shared-template-targets" });
    const common = source.replace("class Two { label = 'other'; }", "class Two extends Base {}");
    changeDocument(connection, script, common, 2);
    const result = await ts();
    if (result.status !== "success") throw new Error(JSON.stringify(result));
    for (const edit of [result.workspaceEdit, await html()]) {
      expect(edits(edit).map(row => row.file).sort()).toEqual(["app.ts", "latent.html", "shared.html"]);
    }
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: script } });
    await expect(html()).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test("native and template rename keep observable and watched inputs connected and block a stale dynamic watcher", async () => {
  const view = '<input value.bind="filter"><input value.bind="station">';
  const body = `import { customElement, observable, watch } from 'aurelia';
import template from './app.html';
@customElement({ name: 'ticket-queue', template }) export class App {
  @observable filter = '';
  station = 'West';
  filterChanged() {}
  @watch('station') assignDesk() {}
}`;
  const root = createAureliaAppFixture({
    "src/app.ts": body, "src/app.html": view,
    "src/main.ts": "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();",
  });
  const { connection, child, dispose, getStderr } = startServer(root);
  const script = fileUri(root, "src/app.ts");
  const template = fileUri(root, "src/app.html");
  const ts = (token: string, newName?: string, documentVersion = 1) =>
    connection.sendRequest<RenameFromTsResponse>(AureliaProtocolRequest.RenameFromTypeScript, {
      uri: script, position: positionAt(body, body.indexOf(token) + 1), newName, documentVersion,
    });
  const html = (token: string, newName: string) => connection.sendRequest<ProtocolWorkspaceEdit>("textDocument/rename", {
    textDocument: { uri: template }, position: positionAt(view, view.indexOf(token) + 1), newName,
  });
  try {
    await initialize(connection, child, getStderr, root);
    openDocument(connection, script, "typescript", body);
    openDocument(connection, template, "html", view);
    for (const [member, next, companion, at] of [
      ["filter", "searchText", "searchTextChanged", body.indexOf("filterChanged")],
      ["station", "locationName", "locationName", body.lastIndexOf("station")],
    ] as const) {
      expect(await ts(member)).toMatchObject({ status: "available", placeholder: member });
      const result = await ts(member, next);
      if (result.status !== "success") throw new Error(JSON.stringify(result));
      const fromTemplate = await html(member, next);
      expect(edits(fromTemplate)).toEqual(edits(result.workspaceEdit));
      expect(edits(fromTemplate)).toHaveLength(3);
      expect(edits(fromTemplate)).toContainEqual({ file: "app.ts", text: companion, start: positionAt(body, at) });
      expect(fromTemplate.aureliaWorkspaceEditTransaction?.documents).toHaveLength(2);
    }
    expect(await ts("filterChanged")).toMatchObject({ status: "refused", reason: "name-conflict" });
    changeDocument(connection, script, body.replace("@watch('station')", "@watch(resolveKey())"), 2);
    expect(await ts("station", "locationName", 2)).toMatchObject({ status: "refused", reason: "unresolved-candidates" });
    await expect(html("station", "locationName")).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
    changeDocument(connection, script, body, 3);
    expect(edits(await html("station", "locationName"))).toHaveLength(3);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
