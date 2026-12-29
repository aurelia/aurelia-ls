import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { HoverRequest, Range } from "vscode-languageserver/node";
import {
  changeDocument, createAureliaAppFixture, fileUri, initialize, openDocument, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

test("Undo can change the owner of an unchanged warning when a closed caller takes over", async () => {
  const checkout = '<money-total amount.bind="gross"></money-total><invoice-page></invoice-page>';
  const invoice = '<money-total amount.bind="unit"></money-total>';
  const total = '<output if.bind="amount">€ ${amount.toFixed(2)}</output>';
  const root = fs.realpathSync.native(createAureliaAppFixture({
    "src/app.html": checkout,
    "src/app.ts": [
      "import { customElement } from 'aurelia'; import template from './app.html';",
      "import { Money } from './money'; import { Invoice } from './invoice';",
      "@customElement({ name: 'order-page', template, dependencies: [Money, Invoice] })",
      "export class AppRoot { gross = 27; title = 'Basil'; }",
    ].join("\n"),
    "src/invoice.html": invoice,
    "src/invoice.ts": [
      "import { customElement } from 'aurelia'; import template from './invoice.html'; import { Money } from './money';",
      "@customElement({ name: 'invoice-page', template, dependencies: [Money] })",
      "export class Invoice { unit = 21; flag = true; }",
    ].join("\n"),
    "src/money.html": total,
    "src/money.ts": [
      "import { bindable, customElement } from 'aurelia'; import template from './money.html';",
      "@customElement({ name: 'money-total', template }) export class Money { @bindable amount = 0; }",
    ].join("\n"),
  }));
  const caller = fileUri(root, "src/app.html"), receiver = fileUri(root, "src/money.html");
  const save = (text: string) => {
    const file = path.join(root, "src/invoice.html");
    fs.writeFileSync(file, text);
    fs.utimesSync(file, 1700000000, 1700000000);
  };
  const { connection, child, pullDiagnosticReport, dispose, getStderr } = startServer(root);
  let previous: string | undefined;
  const check = async (type: string) => {
    // Pull before the hover: same code, severity, range and message need not mean unchanged actions.
    const report = await pullDiagnosticReport(receiver, previous);
    previous = report.resultId;
    expect(report).toMatchObject({
      kind: "full",
      items: type === "number" ? [] : [{
        code: "missing-expression-member", range: Range.create(0, 36, 0, 43),
        data: { semanticRuntime: { suggestion: {
          ownerTypeDisplay: type, actionTarget: { memberName: "toFixed", typeDisplay: type },
        } } },
      }],
    });
    expect(await connection.sendRequest(HoverRequest.type, {
      textDocument: { uri: receiver }, position: { line: 0, character: 18 },
    })).toMatchObject({ contents: { value: expect.stringContaining("amount: " + type) } });
  };
  try {
    save(invoice);
    await initialize(connection, child, getStderr, root, { diagnostics: {} });
    openDocument(connection, caller, "html", checkout);
    openDocument(connection, receiver, "html", total);
    await check("number");
    changeDocument(connection, caller, checkout.replace("gross", "title"), 2);
    expect(await pullDiagnosticReport(caller)).toMatchObject({ items: [{ code: "binding-target-assignment-strictness" }] });
    await check("string | number");
    save(invoice.replace("unit", "flag")); // no notification, same mtime and size
    changeDocument(connection, caller, checkout, 3);
    expect(await pullDiagnosticReport(caller)).toMatchObject({ items: [] });
    await check("number | boolean");
    save(invoice);
    await check("number");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
