import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { LSPErrorCodes } from "vscode-languageserver/node";
import { AureliaProtocolRequest, type RenameFromTsResponse, type RenamePreparation } from "../../src/protocol.js";
import {
  applyWorkspaceEditToTrackedDocuments, changeDocument, createAureliaAppFixture, fileUri, initialize,
  openDocument, positionAt, startServer, waitForExit, type RenameResult, type TrackedDocument,
} from "./helpers/lsp-harness.js";

const mount = (name: string) => `<shipping-queue shipments.bind="${name}"></shipping-queue>`;
const one = mount("express");
const other = mount("economy");
const view = '<template>📰\r\n  <article repeat.for="item of shipments">🪸 ${item.name} / ${item.bay}</article>\r\n</template>\r\n';

function fixture(shared: boolean) {
  const model = (name: string) => shared
    ? `import type { Address } from './address'; export interface ${name} extends Address { name: string; }`
    : `// 📦\r\nexport interface ${name} { name: string; bay: string; }`;
  return {
    "src/main.ts": "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();",
    "src/app.ts": [
      "import { customElement } from 'aurelia'; import template from './app.html';",
      "import { Queue } from './queue'; import type { Express } from './express'; import type { Economy } from './economy';",
      "@customElement({ name: 'ship-app', template, dependencies: [Queue] })",
      "export class App { express: readonly Express[] = []; economy: readonly Economy[] = []; }",
    ].join("\r\n"),
    "src/app.html": one + other,
    "src/queue.ts": [
      "import { customElement, bindable } from 'aurelia'; import template from './queue.html';",
      "import type { Shipment } from './model';",
      "@customElement({ name: 'shipping-queue', template })",
      "export class Queue { @bindable shipments: readonly Shipment[] = []; }",
    ].join("\r\n"),
    "src/queue.html": view,
    "src/model.ts": "export interface Shipment { name: string; }",
    "src/address.ts": "export interface Address { bay: string; }",
    "src/express.ts": model("Express"),
    "src/economy.ts": model("Economy"),
    "src/assets.d.ts": "declare module '*.html' { const value: string; export default value; }",
  };
}

test.each([false, true])("repeat rename requires one symbol family, not just compatible values (inherited: %s)", async shared => {
  const original = fixture(shared);
  const root = createAureliaAppFixture(original);
  const { connection, child, dispose, getStderr, pullDiagnostics } = startServer(root);
  const documents = new Map<string, TrackedDocument>();
  const pathOf = (file: string) => path.join(root, "src", file);
  const uri = (file: string) => fileUri(root, "src/" + file);
  const doc = (file: string) => documents.get(uri(file))!;
  const readAll = () => Object.fromEntries(Object.keys(original).map(file =>
    [file, readFileSync(path.join(root, file), "utf8")]));
  const select = (file: string, field: string) => {
    const text = doc(file).text;
    const start = file === "queue.html" ? text.indexOf("item." + field) + 5 : text.indexOf(field + ": string");
    expect(text.slice(start, start + field.length)).toBe(field);
    return {
      position: positionAt(text, start + 1),
      range: { start: positionAt(text, start), end: positionAt(text, start + field.length) },
    };
  };
  const html = (field: string) => ({
    textDocument: { uri: uri("queue.html") }, position: select("queue.html", field).position,
  });
  const ts = (file: string, name: string, newName?: string) =>
    connection.sendRequest<RenameFromTsResponse>(AureliaProtocolRequest.RenameFromTypeScript, {
      uri: uri(file), position: select(file, name).position, documentVersion: doc(file).version, newName,
    });
  const mountPair = (text: string) => {
    const parent = doc("app.html");
    parent.text = text;
    writeFileSync(pathOf("app.html"), text);
    changeDocument(connection, parent.uri, text, ++parent.version);
  };
  async function refuseBoth() {
    const before = readAll();
    expect(await pullDiagnostics(uri("queue.html"))).toEqual([]);
    const failure = { reason: "shared-template-targets", selectedMemberName: "bay" };
    for (const [method, request] of [
      ["textDocument/prepareRename", html("bay")],
      ["textDocument/rename", { ...html("bay"), newName: "dock" }],
    ] as const) {
      await expect(connection.sendRequest(method, request))
        .rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed, data: failure });
    }
    // Not-applicable would let a native TS-only partial edit slip through.
    for (const file of ["express.ts", "economy.ts"]) {
      for (const name of [undefined, "dock"]) {
        const reply = await ts(file, "bay", name);
        expect(reply).toMatchObject({ ...failure, status: "refused" });
        expect(reply).not.toHaveProperty("workspaceEdit");
      }
    }
    expect(readAll()).toEqual(before);
  }
  async function apply(file: string, from: string, to: string, origin: "html" | "ts") {
    const before = readAll();
    const cursor = html(from);
    const prepared = await connection.sendRequest<RenamePreparation>("textDocument/prepareRename", cursor);
    expect(prepared).toMatchObject({ placeholder: from, range: select("queue.html", from).range });
    expect(await ts(file, from)).toMatchObject({ status: "available", placeholder: from, range: select(file, from).range });
    const fromView = await connection.sendRequest<RenameResult>("textDocument/rename", { ...cursor, newName: to });
    const fromScript = await ts(file, from, to);
    if (fromScript.status !== "success") throw new Error(JSON.stringify(fromScript));
    const fromTs = fromScript.workspaceEdit as RenameResult;
    const expected = ["queue.html", file].map(name => ({
      textDocument: { uri: uri(name), version: doc(name).version },
      edits: [{ range: select(name, from).range, newText: to }],
    }));
    for (const plan of [fromView, fromTs]) {
      expect(plan.documentChanges).toHaveLength(2);
      expect(plan.documentChanges).toEqual(expect.arrayContaining(expected));
      expect(plan.changes).toBeUndefined();
    }
    const changed = applyWorkspaceEditToTrackedDocuments(origin === "ts" ? fromTs : fromView, documents);
    for (const row of changed) changeDocument(connection, row.uri, row.text, row.version);
    expect(readAll()).toEqual({
      ...before,
      ["src/" + file]: before["src/" + file]!.replace(from + ": string", to + ": string"),
      "src/queue.html": before["src/queue.html"]!.replace("item." + from, "item." + to),
    });
    expect(await pullDiagnostics(uri("queue.html"))).toEqual([]);
  }
  try {
    await initialize(connection, child, getStderr, root);
    for (const name of ["economy.ts", "app.html", "queue.html", "express.ts", "address.ts"]) {
      const text = readFileSync(pathOf(name), "utf8");
      const languageId = name.endsWith(".html") ? "html" : "typescript";
      documents.set(uri(name), { uri: uri(name), text, languageId, version: 1 });
      openDocument(connection, uri(name), languageId, text);
      if (name === "economy.ts" && !shared) {
        // Even when neither HTML file was ever opened, the second declaration
        // is not available for a native-only rename.
        expect(await ts(name, "bay")).toMatchObject({ status: "refused", reason: "shared-template-targets" });
      }
    }
    if (shared) {
      await apply("address.ts", "bay", "dock", "ts");
      await apply("address.ts", "dock", "bay", "html");
    } else {
      await refuseBoth();
      mountPair(other + one);
      await refuseBoth();
      mountPair(one + one);
      expect(await ts("economy.ts", "bay")).toMatchObject({
        status: "not-applicable", reason: "no-aurelia-references", candidateCount: 0,
      });
      await apply("express.ts", "bay", "dock", "html");
      await apply("express.ts", "dock", "bay", "ts");
      mountPair(other);
      await apply("economy.ts", "bay", "dock", "ts");
      await apply("economy.ts", "dock", "bay", "html");
      mountPair(one + other);
      await refuseBoth();
    }
    expect(readAll()).toEqual(original);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
