import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DefinitionRequest, HoverRequest, Range } from "vscode-languageserver/node";
import {
  changeDocument, createAureliaAppFixture, fileUri, initialize, openDocument, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

test("an HTML-valued registration and a newly resolved model can change both sides of a valid binding", async () => {
  const view = '<market-sign></market-sign>\r\n<rate-cell amount.bind="row.cost"></rate-cell>\r\n<p>🧾 ${row.cost}</p>';
  const sign = '<b>Retail</b>\r\n<small>${region}</small>';
  const rate = (initial: string) => [
    "import { customElement, bindable } from 'aurelia';",
    "@customElement({ name: 'rate-cell', template: 'Rate' })",
    "export class RateCell { @bindable amount = " + initial + "; }",
  ].join("\n");
  const model = "export interface Order {\n  cost: number;\n}";
  const root = fs.realpathSync.native(createAureliaAppFixture({
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "ESNext", moduleResolution: "Bundler", target: "ES2022", strict: true, noEmit: true,
        paths: { "shipping-plan": ["./vendor/partner", "./vendor/base"] },
      },
      include: ["src"],
    }),
    "src/types.d.ts": "declare module '*.html' { const value: string; export default value; }",
    "src/app.html": view,
    "src/app.ts": [
      "import { customElement } from 'aurelia'; import template from './app.html';",
      "import { MarketSign } from './sign'; import type { Order } from 'shipping-plan';",
      "import { RateCell as Retail } from './retail'; import { RateCell as Online } from './online';",
      "import { caption } from './market';",
      "const Price = caption.includes('Online') ? Online : Retail;",
      "@customElement({ name: 'invoice-board', template, dependencies: [MarketSign, Price] })",
      "export class AppRoot { row!: Order; }",
    ].join("\n"),
    "src/market.ts": "export { default as caption } from './sign.html';",
    "src/sign.html": sign,
    "src/sign.ts": [
      "import { customElement } from 'aurelia'; import template from './sign.html';",
      "@customElement({ name: 'market-sign', template }) export class MarketSign { region = 'BE'; }",
    ].join("\n"),
    "src/retail.ts": rate("0"),
    "src/online.ts": rate("'-'"),
    "vendor/base.ts": model,
  }));
  const { connection, child, pullDiagnosticReport, dispose, getStderr } = startServer(root);
  const app = fileUri(root, "src/app.html"), banner = fileUri(root, "src/sign.html");
  const partner = path.join(root, "vendor/partner.ts");
  const definition = async (line: number, character: number, file: string, range: Range) => {
    const links = await connection.sendRequest(DefinitionRequest.type, { textDocument: { uri: app }, position: { line, character } });
    expect(links).toMatchObject([{ targetUri: fileUri(root, file), targetSelectionRange: range }]);
  };
  const receiver = (name: string) => definition(1, 12, "src/" + name + ".ts", Range.create(2, 34, 2, 40));
  const value = (name: string) => definition(2, 13, "vendor/" + name + ".ts", Range.create(1, 2, 1, 6));
  try {
    await initialize(connection, child, getStderr, root, { diagnostics: {} });
    openDocument(connection, app, "html", view);
    const first = await pullDiagnosticReport(app);
    expect(first).toMatchObject({ kind: "full", items: [] });
    await receiver("retail");
    await value("base");
    openDocument(connection, banner, "html", sign);
    expect(await connection.sendRequest(HoverRequest.type, {
      textDocument: { uri: banner }, position: { line: 1, character: 10 },
    })).toMatchObject({ contents: { value: expect.stringContaining("region: string") } });

    // The editor only announces the other template's edit. This also consumes
    // its imported string; the type-only path winner appears outside include.
    fs.writeFileSync(partner, model.replace("number", "string"));
    fs.utimesSync(partner, 1700000000, 1700000000);
    changeDocument(connection, banner, sign.replace("Retail", "Online"), 2);
    const both = await pullDiagnosticReport(app, first.resultId);
    expect(both.kind === "full" ? both.items : both.retainedItems).toEqual([]);
    // A doubly stale answer also looks clean. Check the exact same-span owners.
    await receiver("online");
    await value("partner");

    fs.writeFileSync(partner, model);
    fs.utimesSync(partner, 1700000000, 1700000000);
    const mismatch = await pullDiagnosticReport(app, both.resultId);
    expect(mismatch).toMatchObject({ kind: "full", items: [{
      code: "binding-target-assignment-strictness", range: Range.create(1, 24, 1, 32),
      message: "row.cost has type number, but 'amount' expects string.",
    }] });
    fs.unlinkSync(partner);
    await value("base");
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: banner } });
    await receiver("retail");
    expect(await pullDiagnosticReport(app, mismatch.resultId)).toMatchObject({ kind: "full", items: [] });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
