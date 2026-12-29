import fs from "node:fs";
import { expect, test } from "vitest";
import { DefinitionRequest, HoverRequest, Range, ReferencesRequest } from "vscode-languageserver/node";
import {
  changeDocument, createAureliaAppFixture, fileUri, initialize, openDocument, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

test("the first jump in a child follows its parent's current writer before workspace references widen the app", async () => {
  const parent = '<p>${item.net}</p>\r\n<fee-card row.bind="item"></fee-card><audit-card></audit-card>';
  const childView = "<p>🧾 ${row.net}</p>\r\n<label>${row.toll}</label>";
  const root = fs.realpathSync.native(createAureliaAppFixture({
    "src/app.html": parent,
    "src/app.ts": [
      "import { customElement } from 'aurelia';",
      "import template from './app.html';",
      "import { Fee } from './fee'; import { Audit } from './audit';",
      "import { Entry } from './entry'; import { Entry as Other } from './other';",
      "@customElement({ name: 'invoice-board', template, dependencies: [Fee, Audit] })",
      "export class AppRoot { item = new Entry(); peer = new Other(); }",
    ].join("\n"),
    "src/entry.ts": "export class Entry {\n  net = 21;\n}",
    "src/other.ts": "export class Entry {\n  net = 88;\n}",
    "src/fee.html": childView,
    "src/fee.ts": [
      "import { customElement, bindable } from 'aurelia'; import template from './fee.html';",
      "@customElement({ name: 'fee-card', template }) export class Fee { @bindable row: any; }",
    ].join("\n"),
    "src/audit.html": "<p>${item.net}</p>",
    "src/audit.ts": [
      "import { customElement } from 'aurelia'; import template from './audit.html'; import { Entry } from './entry';",
      "@customElement({ name: 'audit-card', template }) export class Audit { item = new Entry(); }",
    ].join("\n"),
  }));
  const file = (name: string) => fileUri(root, "src/" + name);
  const app = file("app.html"), fee = file("fee.html");
  const { connection, child, pullDiagnosticReport, dispose, getStderr } = startServer(root);
  const at = { textDocument: { uri: fee }, position: { line: 0, character: 13 } };
  const readParent = async () => {
    expect(await connection.sendRequest(HoverRequest.type, {
      textDocument: { uri: app }, position: { line: 0, character: 11 },
    })).toMatchObject({ contents: { value: expect.stringContaining("net: number") } });
  };
  let previous: string | undefined;
  const checkChild = async (target: string) => {
    // Both definitions have the same name, type and coordinates. Only the writer selects the file.
    const declaration = { uri: file(target), range: Range.create(1, 2, 1, 5) };
    expect(await connection.sendRequest(DefinitionRequest.type, at)).toMatchObject([{
      targetUri: declaration.uri, targetSelectionRange: declaration.range,
    }]);
    const report = await pullDiagnosticReport(fee, previous);
    previous = report.resultId;
    // The warning stays put, but a retained suggestion would point to the wrong class.
    const path = "src/" + target;
    expect(report).toMatchObject({
      kind: "full",
      items: [{
        code: "missing-expression-member", range: Range.create(1, 13, 1, 17), message: expect.stringContaining("toll"),
        data: { semanticRuntime: { suggestion: {
          targetMemberName: "toll",
          actionTarget: { source: { path, anchor: { path }, start: 13, end: 18 } },
        } } },
      }],
    });

    // Ask last: the broader request could mask a lost parent on the first child question.
    const references = await connection.sendRequest(ReferencesRequest.type, { ...at, context: { includeDeclaration: true } });
    const expected = [declaration, { uri: fee, range: Range.create(0, 12, 0, 15) }];
    if (target === "entry.ts") {
      for (const uri of [app, file("audit.html")]) expected.push({ uri, range: Range.create(0, 10, 0, 13) });
    }
    expect(references).toHaveLength(expected.length);
    expect(references).toEqual(expect.arrayContaining(expected));
  };
  try {
    await initialize(connection, child, getStderr, root, { diagnostics: {} });
    openDocument(connection, app, "html", parent);
    await readParent();
    openDocument(connection, fee, "html", childView);
    await checkChild("entry.ts");
    changeDocument(connection, app, parent.replace('row.bind="item"', 'row.bind="peer"'), 2);
    await readParent();
    await checkChild("other.ts");
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: app } });
    await checkChild("entry.ts");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
