import fs from "node:fs";
import { expect, test } from "vitest";
import { HoverRequest, Range, TextEdit, type CompletionList, type Position } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  changeDocument, createAureliaAppFixture, decodeHover, fileUri, initialize, openDocument, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

test("Problems follow a moving typo, an accepted completion and a discarded re-export draft", async () => {
  const view = [
    "<p>🧾 ${item.cost}</p>",
    "<strong>${item.flag}</strong>",
    "<small>${fees.tax} ${fees.vat}</small>",
  ].join("\r\n");
  const source = "export { Line, fees } from './api';";
  const root = fs.realpathSync.native(createAureliaAppFixture({
    "src/app.html": view,
    "src/app.ts": [
      "import { customElement } from 'aurelia';",
      "import template from './app.html';",
      "import { Line, fees } from './source';",
      "@customElement({ name: 'order-form', template })",
      "export class AppRoot { item = new Line(); fees = fees; }",
    ].join("\n"),
    "src/source.ts": source,
    "src/api.ts": "export class Line { cost = 21; flag = true; }\nexport const fees = { tax: 2 };",
    "src/csv.ts": "export class Line { cost = '21'; flag = true; }\nexport const fees = { vat: 2 };",
  }));
  const { connection, child, pullDiagnosticReport, dispose, getStderr } = startServer(root);
  const uri = fileUri(root, "src/app.html");
  const barrel = fileUri(root, "src/source.ts");
  const cost = Range.create(0, 13, 0, 17); // after a surrogate pair
  const flag = Range.create(1, 15, 1, 19);
  const at = (line: number, character: number) => ({ textDocument: { uri }, position: { line, character } });
  const missing = (name: string, range: Range) => ({
    code: "missing-expression-member", source: "aurelia", severity: 2, message: expect.stringContaining(name), range,
  });
  const vat = missing("vat", Range.create(2, 26, 2, 29));
  const tax = missing("tax", Range.create(2, 14, 2, 17));
  let previous: string | undefined;
  const problems = async (...items: ReturnType<typeof missing>[]) => {
    const report = await pullDiagnosticReport(uri, previous);
    expect(report).toMatchObject({ kind: "full", items });
    expect(report.resultId).not.toBe(previous);
    previous = report.resultId;
  };
  const offer = async (position: Position, range: Range, label: string, type: string) => {
    const list = await connection.sendRequest<CompletionList>("textDocument/completion", {
      textDocument: { uri }, position,
    });
    expect(list.items.map(item => item.label).sort()).toEqual(["cost", "flag"]);
    const choice = list.items.find(item => item.label === label)!;
    expect(choice).toMatchObject({
      detail: expect.stringContaining(type), documentation: expect.stringContaining("Type: `" + type + "`"),
      textEdit: { range, newText: label },
    });
    expect(choice.additionalTextEdits ?? []).toEqual([]);
    expect(choice.command).toBeUndefined();
    if (!TextEdit.is(choice.textEdit)) throw new Error("Expected a single completion edit");
    return choice.textEdit;
  };
  const hoverCost = async (type: string) => {
    const hover = await connection.sendRequest(HoverRequest.type, at(0, 14));
    expect(hover?.range).toEqual(cost);
    expect(decodeHover(hover)).toContain("cost: " + type);
    expect(decodeHover(hover)).not.toContain("missing-expression-member");
  };
  const price = async (file: string, type: string) => {
    // Declarations have identical coordinates in both modules, and both menus have identical labels.
    expect(await connection.sendRequest("textDocument/definition", at(0, 14))).toMatchObject([{
      targetUri: fileUri(root, file), targetSelectionRange: Range.create(0, 20, 0, 24),
    }]);
    await hoverCost(type);
    await offer(cost.start, cost, "cost", type);
  };

  try {
    await initialize(connection, child, getStderr, root, { diagnostics: {} });
    openDocument(connection, uri, "html", view);
    await price("src/api.ts", "number");
    await problems(vat);

    changeDocument(connection, uri, view.replace("item.cost", "item.lost"), 2);
    await problems(missing("lost", cost), vat);
    expect(await connection.sendRequest(HoverRequest.type, at(0, 14))).toMatchObject({
      range: cost, contents: { value: expect.stringContaining("missing-expression-member") },
    });

    // Same warning, name and count. Hover the repaired site before pulling the moved warning.
    changeDocument(connection, uri, view.replace("item.flag", "item.lost"), 3);
    await hoverCost("number");
    await problems(missing("lost", flag), vat);

    const draft = view.replace("item.flag", "item.fl");
    changeDocument(connection, uri, draft, 4);
    const partial = Range.create(1, 15, 1, 17);
    const edit = await offer(partial.end, partial, "flag", "boolean");
    const repaired = TextDocument.applyEdits(TextDocument.create(uri, "html", 4, draft), [edit]);
    expect(repaired).toBe(view);
    changeDocument(connection, uri, repaired, 5);
    await problems(vat);

    // Keep HTML at version 5. Problems go first on switch, definition first on discard.
    openDocument(connection, barrel, "typescript", source);
    changeDocument(connection, barrel, source.replace("./api", "./csv"), 2);
    await problems(tax);
    await price("src/csv.ts", "string");
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: barrel } });
    await price("src/api.ts", "number");
    await problems(vat);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
