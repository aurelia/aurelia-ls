import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
  CancellationReceiverStrategy, createMessageConnection, PortMessageReader, PortMessageWriter, SharedArraySenderStrategy,
} from "vscode-jsonrpc/node";
import { expect, test } from "vitest";
import {
  CancellationTokenSource,
  ConfigurationRequest,
  HoverRequest,
  DefinitionRequest,
  LSPErrorCodes,
  type Diagnostic,
  type LocationLink,
} from "vscode-languageserver/node";
import { declarations, links as shell, routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { AureliaProtocolRequest, type RouterMigrationResponse } from "../../src/protocol.js";
import {
  changeDocument,
  decodeHover,
  fileUri,
  initialize,
  normalizedUriPath,
  openDocument,
  positionAt,
  startServer,
  waitForDiagnostics,
  waitForExit,
} from "./helpers/lsp-harness.js";

test("Worker polls shared cancellation for migration and preserves independent router hover settings", async () => {
  const app = routerReviewApp();
  const worker = new Worker(new URL("../../out/main.js", import.meta.url));
  const connection = createMessageConnection(new PortMessageReader(worker), new PortMessageWriter(worker), undefined, {
    cancellationStrategy: { sender: new SharedArraySenderStrategy(), receiver: CancellationReceiverStrategy.Message },
  });
  const uri = fileUri(app.root, "app.html");
  const token = new CancellationTokenSource();
  let setting = "redesign-2595";
  connection.onRequest(ConfigurationRequest.type, ({ items }) => items.map(item =>
    item.scopeUri === uri && item.section === "aurelia.routerComparison" ? setting : null));
  connection.listen();
  try {
    await connection.sendRequest("initialize", {
      processId: process.pid, rootUri: pathToFileURL(app.root).href, capabilities: { workspace: { configuration: true } },
    });
    await connection.sendNotification("initialized", {});
    openDocument(connection, uri, "html", shell);
    const hover = async () => decodeHover(await connection.sendRequest(HoverRequest.type, {
      textDocument: { uri }, position: { line: 0, character: 10 },
    }, token.token));
    expect(await hover()).toMatch(/#2595.*Report at \/reports/i);
    setting = "off";
    expect(await hover()).not.toContain("#2595");
    const migration = { uri, documentVersion: 1, target: "redesign-2595-a46dfd2565", page: { size: 1 } };
    const cancelled = new CancellationTokenSource();
    const pending = connection.sendRequest(AureliaProtocolRequest.RouterMigration, migration, cancelled.token);
    cancelled.cancel();
    await expect(pending).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    cancelled.dispose();
    const recovered = await connection.sendRequest<RouterMigrationResponse>(AureliaProtocolRequest.RouterMigration, migration, token.token);
    expect(recovered).toMatchObject({ status: "review", page: { returnedRows: 1 } });
    expect(await hover()).not.toContain("#2595");
  } finally {
    token.dispose();
    connection.dispose();
    await worker.terminate();
    app.dispose();
  }
}, 60_000);

test("router preview follows an unsaved route declaration and undo without changing installed F12 or Problems", async () => {
  const app = routerReviewApp();
  app.save("app.html", shell);
  const html = fileUri(app.root, "app.html");
  const script = fileUri(app.root, "app.ts");
  const { connection, child, dispose, getStderr } = startServer(app.root);
  const cursor = (line: number, character = 10) => ({ textDocument: { uri: html }, position: { line, character } });
  const hover = async (line: number, character?: number) =>
    decodeHover(await connection.sendRequest(HoverRequest.type, cursor(line, character)));
  const target = async (line: number, marker: string) => {
    const links = await connection.sendRequest(DefinitionRequest.type, cursor(line, line === 1 ? 17 : 10)) as LocationLink[];
    const start = declarations.indexOf("'reports'", declarations.indexOf(marker));
    expect(links).toHaveLength(1);
    expect(normalizedUriPath(links[0]!.targetUri)).toBe(normalizedUriPath(script));
    expect(links[0]!.targetSelectionRange).toEqual({
      start: positionAt(declarations, start),
      end: positionAt(declarations, start + "'reports'".length),
    });
  };

  try {
    const configuration = { "aurelia.routerComparison": "off" };
    await initialize(connection, child, getStderr, app.root, { configuration });
    openDocument(connection, html, "html", shell);
    openDocument(connection, script, "typescript", declarations);
    const ordinary = await hover(0);
    expect(ordinary).toContain('(route id) "reports"');
    expect(ordinary).not.toContain("#2595");
    configuration["aurelia.routerComparison"] = "redesign-2595";
    const original = await hover(0);
    expect(original).toMatch(/RC\.2.*archive/i);
    expect(original).toMatch(/#2595.*report/i);
    expect(original).toContain("/reports");
    expect(await hover(1, 17)).toMatch(/#2595.*Archive at \/archive/i);
    expect(await hover(2)).toContain('(route path) "archive"');
    await target(0, "id:'reports'");
    await target(1, "id:'reports'");

    changeDocument(connection, script, declarations.replace("id:'reports'", "id:'records'"), 2);
    expect(readFileSync(path.join(app.root, "app.ts"), "utf8")).toBe(declarations);
    const changed = await hover(0);
    expect(changed).toContain('(route path) "reports"');
    expect(changed).not.toMatch(/archive/i);
    expect(await hover(1, 17)).toMatch(/no href/i);
    await target(0, "path:'reports'");
    await target(1, "path:'reports'");
    expect(await waitForDiagnostics(connection, child, getStderr, html, 20_000)).toEqual([]);

    changeDocument(connection, script, declarations, 3);
    expect(await hover(0)).toBe(original);
    await target(0, "id:'reports'");
    configuration["aurelia.routerComparison"] = "off";
    expect(await hover(0)).toBe(ordinary);

    configuration["aurelia.routerComparison"] = "redesign-2595";
    const named = '<a load="items/42@main">item</a>\n<au-viewport name="main"></au-viewport>';
    changeDocument(connection, html, named, 2);
    const item = await hover(0, 15);
    expect(item).toContain("42@main");
    expect(item).toContain("LegacyUrlSyntax");

    configuration["aurelia.routerComparison"] = "off";
    const values = ["./reports", "reports?ref=123", "reports#fragment", "route: reports?ref=123", "reports@default"];
    const rows = values.map(value => `<a load="${value}">link</a>`);
    changeDocument(connection, html, [...rows, "<au-viewport></au-viewport>"].join("\n"), 3);
    for (const [line, row] of rows.entries()) {
      const start = row.indexOf("reports");
      const response = await connection.sendRequest(HoverRequest.type, cursor(line, start + 1));
      expect(decodeHover(response)).toContain('(route id) "reports"');
      expect(response?.range).toEqual({ start: { line, character: start }, end: { line, character: start + 7 } });
      const offToken = line === 0 ? start - 1 : start + 8;
      expect(await connection.sendRequest(DefinitionRequest.type, cursor(line, offToken))).toBeNull();
    }
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 90_000);

test("hover configuration races refuse the old position, and two repeated misses retain distinct ranges", async () => {
  const app = routerReviewApp();
  const html = fileUri(app.root, "app.html");
  const { connection, child, dispose, getStderr } = startServer(app.root);
  try {
    await initialize(connection, child, getStderr, app.root, { configuration: {} });
    openDocument(connection, html, "html", shell);
    const cancelled = new CancellationTokenSource();
    const bad = shell.replaceAll("reports", "typo").replace("route: ", "");
    let pulls = 0;
    connection.onRequest(ConfigurationRequest.type, ({ items }) => items.map(item => {
      if (item.scopeUri !== html || item.section !== "aurelia.routerComparison") return null;
      if (++pulls === 1) cancelled.cancel();
      if (pulls === 2) changeDocument(connection, html, bad, 2);
      return "redesign-2595";
    }));
    const cursor = { textDocument: { uri: html }, position: { line: 0, character: 10 } };
    await expect(connection.sendRequest(HoverRequest.type, cursor, cancelled.token))
      .rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    await expect(connection.sendRequest(HoverRequest.type, cursor))
      .rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
    const misses = async () => {
      const diagnostics = await waitForDiagnostics(connection, child, getStderr, html, 20_000) as Diagnostic[];
      return diagnostics.filter(row => row.code === "AUR3401").map(row => row.range);
    };
    expect(await misses()).toEqual([0, 1].map(line => ({
      start: { line, character: 9 }, end: { line, character: 13 },
    })));
    changeDocument(connection, html, shell, 3);
    expect(await misses()).toEqual([]);
    expect(decodeHover(await connection.sendRequest(HoverRequest.type, cursor))).toContain("#2595");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 90_000);
