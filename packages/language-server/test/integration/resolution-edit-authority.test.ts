import { mkdirSync, readFileSync, realpathSync, rmSync, rmdirSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { LSPErrorCodes } from "vscode-languageserver/node";
import {
  applyWorkspaceEditToTrackedDocuments, changeDocument, createFixture, fileUri, initialize, openDocument,
  positionAt, startServer, waitForExit, type RenameResult, type TrackedDocument,
} from "./helpers/lsp-harness.js";

test("the first rename after a silent resolution change follows the declaration, not the import or its bytes", async () => {
  const view = "<p>🚉 ${quote.total} ${rate}</p>";
  const quote = "export interface Quote { total: number; }";
  const rate = "export type Rate = number;";
  const manifest = JSON.stringify({ name: "@shared/quote", version: "1.0.0", types: "index.d.ts" });
  const files = {
    "client/package.json": JSON.stringify({ name: "tickets", type: "module", dependencies: {
      aurelia: "2.0.0-rc.2", "@shared/quote": "1.0.0",
    } }),
    "client/tsconfig.json": JSON.stringify({ compilerOptions: {
      module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [], strict: true, skipLibCheck: true,
      paths: { "@shared/quote": ["./src/quote"] },
    }, include: ["src"] }),
    "client/src/main.ts": "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();",
    "client/src/app.ts": [
      "import { customElement } from 'aurelia'; import template from './app.html';",
      "import type { Quote } from '@shared/quote'; import type { Rate } from '../../outside/rate';",
      "@customElement({ name: 'ticket-app', template }) export class App { quote!: Quote; rate!: Rate; }",
    ].join("\n"),
    "client/src/app.html": view,
    "client/src/views.d.ts": "declare module '*.html' { const value: string; export default value; }",
    "outside/rate.d.ts": rate,
    "east/quote/package.json": manifest, "east/quote/index.d.ts": quote,
    "west/quote/package.json": manifest, "west/quote/index.d.ts": quote,
  };
  const root = realpathSync.native(createFixture(files));
  const client = path.join(root, "client");
  const link = path.join(client, "node_modules/@shared");
  const mount = (name: string) => symlinkSync(path.join(root, name), link, process.platform === "win32" ? "junction" : "dir");
  mkdirSync(path.dirname(link));
  mount("east");
  const local = "client/src/quote.ts";
  const override = path.join(root, local);
  mkdirSync(override); // Present, but not a file. The identical listing will later hide a real source.
  const outside = path.join(root, "outside/rate.d.ts");
  const stamp = () => utimesSync(outside, 1_700_000_000, 1_700_000_000);
  stamp();

  const { connection, child, dispose, getStderr } = startServer(client);
  const uri = fileUri(client, "src/app.html");
  const at = (word: string, text = view) => ({ textDocument: { uri }, position: positionAt(text, text.indexOf(word) + 1) });
  const rename = () => connection.sendRequest<RenameResult>("textDocument/rename", { ...at("total"), newName: "amount" });
  const refusal = { code: LSPErrorCodes.RequestFailed, data: { reason: "typescript-related-source-not-editable" } };
  const range = (text: string, word = "total") => ({
    start: positionAt(text, text.indexOf(word)), end: positionAt(text, text.indexOf(word) + word.length),
  });
  const definition = async (target: string) => {
    expect(await connection.sendRequest("textDocument/definition", at("total"))).toMatchObject([{
      targetUri: fileUri(root, target), targetSelectionRange: range(quote),
    }]);
  };
  const propose = async () => {
    const plan = await rename();
    expect(plan.changes).toBeUndefined();
    expect(plan.documentChanges).toHaveLength(2);
    expect(plan.documentChanges).toEqual(expect.arrayContaining([
      { textDocument: { uri, version: 1 }, edits: [{ range: range(view), newText: "amount" }] },
      { textDocument: { uri: fileUri(root, local), version: null }, edits: [{ range: range(quote), newText: "amount" }] },
    ]));
    return plan;
  };
  const checkRate = async (type: string) => {
    expect(await connection.sendRequest("textDocument/hover", at("rate"))).toMatchObject({
      contents: { value: expect.stringContaining("rate: " + type) },
    });
  };
  const saved = () => Object.fromEntries(Object.keys(files).map(file => [file, readFileSync(path.join(root, file), "utf8")]));
  try {
    await initialize(connection, child, getStderr, client);
    openDocument(connection, uri, "html", view);
    await definition("east/quote/index.d.ts");
    await checkRate("number");
    await expect(rename()).rejects.toMatchObject(refusal);

    unlinkSync(link);
    mount("west");
    await definition("west/quote/index.d.ts");
    writeFileSync(outside, rate.replace("number", "string"));
    stamp();
    await checkRate("string");
    writeFileSync(outside, rate);
    stamp();
    await checkRate("number");

    // No change notification, and no hover to warm the new world before F2.
    rmdirSync(override);
    writeFileSync(override, quote);
    await propose();
    unlinkSync(override);
    mkdirSync(override);
    await expect(rename()).rejects.toMatchObject(refusal);
    await definition("west/quote/index.d.ts");
    expect(saved()).toEqual(files);

    rmdirSync(override);
    writeFileSync(override, quote);
    const plan = await propose();
    const docs = new Map<string, TrackedDocument>([[uri, { uri, text: view, languageId: "html", version: 1 }]]);
    applyWorkspaceEditToTrackedDocuments(plan, docs);
    const edited = view.replace("total", "amount");
    expect(saved()).toEqual({ ...files, "client/src/app.html": edited });
    expect(readFileSync(override, "utf8")).toBe(quote.replace("total", "amount"));
    changeDocument(connection, uri, edited, 2);
    expect(await connection.sendRequest("textDocument/definition", at("amount", edited))).toMatchObject([{
      targetUri: fileUri(root, local), targetSelectionRange: range(quote.replace("total", "amount"), "amount"),
    }]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
