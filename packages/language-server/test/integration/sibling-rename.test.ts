import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { LSPErrorCodes } from "vscode-languageserver/node";
import { AureliaProtocolRequest, type RenameFromTsResponse } from "../../src/protocol.js";
import { siblingRenameFiles, source, type AppName, type Sharing } from "../fixtures/sibling-rename.js";
import {
  applyWorkspaceEditToTrackedDocuments, changeDocument, createFixture, fileUri, initialize, openDocument,
  positionAt, startServer, waitForExit, type RenameResult, type TrackedDocument,
} from "./helpers/lsp-harness.js";

test.each([
  ["north", "alias"],
  ["south", "barrel"],
  ["north", "view"],
  ["north", "model"],
  ["north", "peer-only"],
  ["north", "copies"],
] as const)("sibling rename: %s owns the files (%s)", async (owner: AppName, sharing: Sharing) => {
  const peer = owner === "north" ? "south" : "north";
  const original = siblingRenameFiles(owner, sharing);
  const root = createFixture(original);
  const { connection, child, dispose, getStderr, pullDiagnostics } = startServer(root);
  const documents = new Map<string, TrackedDocument>();
  const uri = (file: string) => fileUri(root, file);
  const readAll = () => Object.fromEntries(Object.keys(original).map(file =>
    [file, readFileSync(path.join(root, file), "utf8")]));
  const view = source(owner, "queue.html");
  const model = source(owner, "details.ts");
  const controller = source(owner, "queue.ts");
  const parent = source(owner, "app.html");

  function select(file: string, word: string) {
    const key = uri(file);
    if (!documents.has(key)) {
      const languageId = file.endsWith(".html") ? "html" : "typescript";
      const text = readFileSync(path.join(root, file), "utf8");
      openDocument(connection, key, languageId, text);
      documents.set(key, { uri: key, text, languageId, version: 1 });
    }
    const { text, version } = documents.get(key)!;
    const start = text.indexOf(word);
    expect(start, file + ": " + word).toBeGreaterThanOrEqual(0);
    return {
      textDocument: { uri: key, version },
      position: positionAt(text, start + 1),
      range: { start: positionAt(text, start), end: positionAt(text, start + word.length) },
    };
  }
  const where = (file: string, word: string) => {
    const { textDocument, position } = select(file, word);
    return { textDocument: { uri: textDocument.uri }, position };
  };
  const script = (file: string, word: string, newName?: string) => {
    const { textDocument, position } = select(file, word);
    return connection.sendRequest<RenameFromTsResponse>(AureliaProtocolRequest.RenameFromTypeScript, {
      uri: textDocument.uri, documentVersion: textDocument.version, position, newName,
    });
  };
  async function refuseScript(file: string, word: string, status = "refused", reason = "shared-template-targets") {
    for (const replacement of [undefined, "renamed"]) {
      const answer = await script(file, word, replacement);
      expect(answer, file + ": " + word).toMatchObject({ status, reason });
      expect(answer).not.toHaveProperty("workspaceEdit");
    }
  }
  async function refuseView(file: string, word: string, reason = "shared-template-targets") {
    for (const name of [undefined, "renamed"]) {
      await expect(connection.sendRequest(name ? "textDocument/rename" : "textDocument/prepareRename", {
        ...where(file, word), newName: name,
      }), file + ": " + word).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed, data: { reason } });
    }
  }
  async function apply(file: string, word: string, newName: string, targets: string[]) {
    const before = readAll();
    const expected = targets.map(target => {
      const { textDocument, range } = select(target, word);
      return { textDocument, edits: [{ range, newText: newName }] };
    });
    let plan: RenameResult;
    if (file.endsWith(".ts")) {
      expect(await script(file, word)).toMatchObject({ status: "available", placeholder: word });
      const reply = await script(file, word, newName);
      if (reply.status !== "success") throw new Error(JSON.stringify(reply));
      plan = reply.workspaceEdit as RenameResult;
    } else {
      const cursor = where(file, word);
      expect(await connection.sendRequest("textDocument/prepareRename", cursor))
        .toMatchObject({ range: select(file, word).range, placeholder: word });
      plan = await connection.sendRequest("textDocument/rename", { ...cursor, newName });
    }
    expect(plan.changes).toBeUndefined();
    expect(plan.documentChanges).toHaveLength(expected.length);
    expect(plan.documentChanges).toEqual(expect.arrayContaining(expected));
    const changed = applyWorkspaceEditToTrackedDocuments(plan, documents);
    for (const row of changed) changeDocument(connection, row.uri, row.text, row.version);
    for (const target of targets) before[target] = before[target].replace(word, newName);
    expect(readAll()).toEqual(before);
    for (const target of targets.filter(f => f.endsWith(".html"))) expect(await pullDiagnostics(uri(target))).toEqual([]);
  }

  try {
    await initialize(connection, child, getStderr, root);
    if (sharing !== "copies") {
      // The first F2 may happen in TS with every template closed. A not-applicable
      // reply would let the native extension make just the declaration edit.
      await refuseScript(model, "bay");
      const reader = sharing === "peer-only" ? source(peer, "queue.html") : view;
      await refuseView(reader, "bay", sharing === "peer-only" ? "typescript-related-source-not-editable" : undefined);
      expect(await connection.sendRequest("textDocument/definition", where(reader, "bay"))).toMatchObject([
        { targetUri: uri(model), targetSelectionRange: select(model, "bay").range },
      ]);
      if (sharing === "peer-only") {
        // The second project reads App.serial, never Shipment.serial.
        const nativeOnly = async (field: string) => {
          const prepared = await script(model, field);
          expect(prepared).toMatchObject({
            status: "not-applicable", reason: "no-aurelia-references", candidateCount: 0,
            guardedNativeRename: {
              range: select(model, field).range, placeholder: field,
              selectionKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
            },
          });
          const safe = await script(model, field, "numbering");
          expect(safe).toEqual(prepared);
          expect(safe).not.toHaveProperty("workspaceEdit");
        };
        await nativeOnly("serial");
        // A new name can capture an untouched outer read in the peer's with-scope.
        const outer = source(peer, "queue.ts");
        expect(await connection.sendRequest("textDocument/definition", where(reader, "discount"))).toMatchObject([
          { targetUri: uri(outer), targetSelectionRange: select(outer, "discount").range },
        ]);
        const conflict = await script(model, "serial", "discount");
        expect(conflict).toMatchObject({ status: "blocked", reason: "incomplete-template-coverage" });
        expect(conflict).not.toHaveProperty("workspaceEdit");
        // An ordinary TS member with no such receiver needs no interception.
        const independent = await script(source(owner, "app.ts"), "debugCount");
        expect(independent).toMatchObject({ status: "not-applicable", reason: "no-aurelia-references" });
        expect(independent).not.toHaveProperty("guardedNativeRename");
        // A competing URI for the same peer view can hide both the capture
        // and the only use of bay. Neither absence licenses a native rename.
        const duplicate = uri(reader).replace("queue.html", "%71ueue.html");
        openDocument(connection, duplicate, "html", "<p>Preview</p>");
        await refuseScript(model, "serial", "blocked", "ambiguous-input");
        await refuseScript(model, "bay", "blocked", "ambiguous-input");
        expect(await script(source(owner, "app.ts"), "debugCount")).toEqual(independent);
        await connection.sendNotification("textDocument/didClose", { textDocument: { uri: duplicate } });
        await nativeOnly("serial");
        // An unsaved edit in the other project reverses the two decisions.
        // Rechecking just this script or the disk copy of the peer is insufficient.
        const open = documents.get(uri(reader))!;
        open.text = original[reader].replace("item.bay", "item.serial");
        changeDocument(connection, open.uri, open.text, ++open.version);
        await refuseScript(model, "serial");
        await nativeOnly("bay");
        open.text = original[reader];
        changeDocument(connection, open.uri, open.text, ++open.version);
        await refuseScript(model, "bay");
        await nativeOnly("serial");
      } else if (sharing !== "model") {
        await refuseScript(controller, "shipments");
        await refuseView(parent, "shipments");
      }
      if (sharing === "alias" || sharing === "barrel") {
        await refuseView(source(peer, "app.html"), "shipments", "typescript-related-source-not-editable");
        await refuseScript(source(peer, "details.ts"), "bay", "blocked", "source-not-editable");
      }
      expect(readAll()).toEqual(original);
      if (sharing === "model") {
        // The shared field is not a shared bindable. The two components are independent.
        await apply(controller, "shipments", "parcels", [parent, controller, view]);
        await apply(parent, "parcels", "shipments", [parent, controller, view]);
      }
      // The parent also contains bindings that do not cross a project boundary.
      const local = [parent, source(owner, "app.ts")];
      await apply(parent, "caption", "heading", local);
      await apply(local[1], "heading", "caption", local);
    } else {
      // Both apps have byte-identical owners, models and views; only one changes.
      await apply(model, "bay", "dock", [model, view]);
      await apply(view, "dock", "bay", [model, view]);
      const other = ["app.html", "queue.ts", "queue.html"].map(name => source(peer, name));
      await apply(other[0], "shipments", "parcels", other);
      await apply(other[1], "parcels", "shipments", other);
    }
    expect(readAll()).toEqual(original);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
