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
  type CompletionList,
  type LocationLink,
} from "vscode-languageserver/node";
import { declarations, links as shell, routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { AureliaProtocolRequest, type RouterMigrationEditResponse, type RouterMigrationResponse } from "../../src/protocol.js";
import {
  changeDocument,
  decodeHover,
  fileUri,
  initialize,
  normalizedUriPath,
  openDocument,
  positionAt,
  startServer,
  waitForExit,
} from "./helpers/lsp-harness.js";

const corrected = "redesign-2595-a46dfd2565";
const freeze = "freeze-5ca34bb1f0";
const candidate = "candidate-5e3888dfe6";
const policySchema = "aurelia-hover-policy/1";

test("Worker polls shared cancellation for migration and preserves independent router hover settings", async () => {
  const app = routerReviewApp();
  const entry = process.env.AURELIA_LS_TEST_SERVER;
  const worker = new Worker(entry == null ? new URL("../../out/main.js", import.meta.url) : path.resolve(entry));
  const connection = createMessageConnection(new PortMessageReader(worker), new PortMessageWriter(worker), undefined, {
    cancellationStrategy: { sender: new SharedArraySenderStrategy(), receiver: CancellationReceiverStrategy.Message },
  });
  const uri = fileUri(app.root, "app.html");
  const token = new CancellationTokenSource();
  let setting = "redesign-2595";
  let pulls = 0;
  connection.onRequest(ConfigurationRequest.type, ({ items }) => items.map(item => {
    if (item.scopeUri !== uri || item.section !== "aurelia.routerComparison") return null;
    pulls++;
    return setting;
  }));
  connection.listen();
  try {
    const initialized = await connection.sendRequest("initialize", {
      processId: process.pid, rootUri: pathToFileURL(app.root).href, capabilities: { workspace: { configuration: true } },
      initializationOptions: { hoverPolicy: policySchema },
    });
    expect(initialized).toMatchObject({ capabilities: { experimental: { aureliaHoverPolicy: {
      schema: policySchema, routerComparisons: expect.arrayContaining([corrected, candidate]),
    } } } });
    await connection.sendNotification("initialized", {});
    openDocument(connection, uri, "html", shell);
    const hover = async (policy?: unknown) => decodeHover(await connection.sendRequest(HoverRequest.method, {
      textDocument: { uri }, position: { line: 0, character: 10 }, aureliaHoverPolicy: policy,
    }, token.token));
    expect(await hover()).toMatch(/#2595.*`Report` at `\/reports`/i);
    const off = { scopeUri: uri, schema: policySchema, routerComparison: "off" };
    const ordinary = await hover(off);
    expect(ordinary).toContain("Active: RC.2");
    expect(ordinary).not.toContain("#2595");
    expect(await hover({ ...off, routerComparison: corrected })).toContain("a46dfd2565");
    expect(pulls).toBe(1);
    for (const invalid of [{ ...off, scopeUri: uri + ".other" }, { ...off, schema: "other" },
      { ...off, routerComparison: false }, { ...off, routerComparison: "latest" }]) {
      expect(await hover(invalid)).toMatch(/#2595.*`Report` at `\/reports`/i);
    }
    expect(pulls).toBe(5);
    setting = corrected;
    expect(await hover()).toContain("a46dfd2565");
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
    if (recovered.status !== "review") throw new Error(recovered.status);
    const site = {
      uri, documentVersion: 1, target: corrected, siteId: recovered.rows[0]!.siteId,
      revision: recovered.revision, reviewKey: recovered.reviewKey,
    };
    const cancelEdit = new CancellationTokenSource();
    const trial = connection.sendRequest(AureliaProtocolRequest.RouterMigrationEdit, site, cancelEdit.token);
    cancelEdit.cancel();
    await expect(trial).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    cancelEdit.dispose();
    const checked = await connection.sendRequest<RouterMigrationEditResponse>(
      AureliaProtocolRequest.RouterMigrationEdit, site, token.token,
    );
    expect(checked).toMatchObject({ status: "proposed", oldText: 'load="reports"', newText: 'load="route: reports"' });
    expect(readFileSync(path.join(app.root, "app.html"), "utf8")).toBe(shell);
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
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(app.root);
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
    expect(decodeHover(await connection.sendRequest(HoverRequest.method, {
      ...cursor(0), aureliaHoverPolicy: { scopeUri: html, schema: policySchema, routerComparison: corrected },
    }))).toBe(ordinary); // No negotiation: only the ordinary configuration pull applies.
    expect(ordinary).toContain("**Aurelia** · `reports` → `Archive` · Active: RC.2");
    expect(ordinary).toContain("Lookup starts in `App` · matched by ID");
    expect(ordinary).toContain("href `/reports` · Address if accepted: `/archive`");
    expect(ordinary).not.toContain("#2595");
    configuration["aurelia.routerComparison"] = "redesign-2595";
    const original = await hover(0);
    expect(original).toContain("`reports` → `Archive` · Active: RC.2");
    expect(original).toContain("Address if accepted: `/archive`");
    expect(original).toMatch(/#2595.*report/i);
    expect(original).toContain("/reports");
    const explicit = await hover(1, 17);
    expect(explicit).toMatch(/#2595.*`Archive` at `\/archive`/i);
    expect(await hover(2)).toContain("`archive` → `Archive`");
    expect(await hover(2)).toContain("matched by path");
    await target(0, "id:'reports'");
    await target(1, "id:'reports'");

    changeDocument(connection, script, declarations.replace("id:'reports'", "id:'records'"), 2);
    expect(readFileSync(path.join(app.root, "app.ts"), "utf8")).toBe(declarations);
    const changed = await hover(0);
    expect(changed).toContain("`reports` → `Report` · Active: RC.2");
    expect(changed).toContain("matched by path");
    expect(changed).not.toMatch(/archive/i);
    const noLink = await hover(1, 17);
    expect(noLink).toMatch(/#2595.*no href/i);
    await target(0, "path:'reports'");
    await target(1, "path:'reports'");
    expect(await pullDiagnostics(html, 20_000)).toEqual([]);

    changeDocument(connection, script, declarations, 3);
    expect(await hover(0)).toBe(original);
    await target(0, "id:'reports'");
    configuration["aurelia.routerComparison"] = "off";
    expect(await hover(0)).toBe(ordinary);

    configuration["aurelia.routerComparison"] = "redesign-2595";
    const named = '<a load="items/42@main">item</a>\n<au-viewport name="main"></au-viewport>';
    changeDocument(connection, html, named, 2);
    const item = await hover(0, 15);
    expect(item).toContain("`id=42@main` at `/items/42@main`");
    expect(item).toContain("LegacyUrlSyntax: saved `/items/42`");
    for (const card of [ordinary, original, explicit, changed, noLink, item]) {
      // The old joined preview and compatibility lines reached 256
      // characters; count both Markdown delimiters and hard breaks.
      expect(card).toContain("Active: RC.2");
      for (const line of card.split("\n")) expect(Array.from(line).length).toBeLessThanOrEqual(160);
    }

    configuration["aurelia.routerComparison"] = "off";
    const values = ["./reports", "reports?ref=123", "reports#fragment", "route: reports?ref=123", "reports@default"];
    const rows = values.map(value => `<a load="${value}">link</a>`);
    changeDocument(connection, html, [...rows, "<au-viewport></au-viewport>"].join("\n"), 3);
    for (const [line, row] of rows.entries()) {
      const start = row.indexOf("reports");
      const response = await connection.sendRequest(HoverRequest.type, cursor(line, start + 1));
      expect(decodeHover(response)).toContain("→ `Archive` · Active: RC.2");
      expect(decodeHover(response)).toContain("matched by ID");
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

test("the corrected proposal is hover-only until an active project profile changes the collision", async () => {
  const app = routerReviewApp();
  const config = '{"version":2}';
  app.save("aurelia.project.json", config);
  const html = fileUri(app.root, "app.html");
  const script = fileUri(app.root, "app.ts");
  const settings = fileUri(app.root, "aurelia.project.json");
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(app.root);
  const configuration = { "aurelia.routerComparison": "off" };
  const cursor = (line: number) => ({
    textDocument: { uri: html }, position: { line, character: line === 1 ? 17 : 10 },
  });
  const hover = async (line = 0) => decodeHover(await connection.sendRequest(HoverRequest.type, cursor(line)));
  const completions = async (line: number) =>
    (await connection.sendRequest<CompletionList>("textDocument/completion", cursor(line))).items
      .filter(item => item.data?.semanticRuntime?.candidateKind === "router-route");
  const inspect = async (line: number, kind: "id" | "path", component: "Archive" | "Report") => {
    const position = cursor(line);
    const tokenStart = position.position.character - 1;
    const range = { start: { line, character: tokenStart }, end: { line, character: tokenStart + "reports".length } };
    const card = await connection.sendRequest(HoverRequest.type, position);
    expect(decodeHover(card)).toContain(`\`reports\` → \`${component}\``);
    expect(decodeHover(card)).toMatch(kind === "id" ? /matched by ID|ID search starts/ : /matched by path|Path starts/);
    expect(card?.range).toEqual(range);
    const links = await connection.sendRequest(DefinitionRequest.type, position) as LocationLink[];
    const start = declarations.indexOf("'reports'", declarations.indexOf(`${kind}:'reports'`));
    expect(links).toHaveLength(1);
    expect(normalizedUriPath(links[0]!.targetUri)).toBe(normalizedUriPath(script));
    expect(links[0]!.targetSelectionRange).toEqual({
      start: positionAt(declarations, start), end: positionAt(declarations, start + "'reports'".length),
    });
    const choices = await completions(line);
    const reports = choices.filter(item => item.label === "reports");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.documentation).toContain(component);
    expect(reports[0]?.textEdit).toEqual({ newText: "reports", range });
    return choices.map(item => item.label);
  };
  const problems = async () => await pullDiagnostics(html, 30_000);
  try {
    await initialize(connection, child, getStderr, app.root, { configuration });
    openDocument(connection, html, "html", shell);
    openDocument(connection, script, "typescript", declarations);
    openDocument(connection, settings, "jsonc", config);
    const original = await inspect(0, "id", "Archive");
    expect(original).toContain("report-list");
    expect(await problems()).toEqual([]);

    configuration["aurelia.routerComparison"] = corrected;
    const comparison = await hover();
    expect(comparison).toContain("a46dfd2565");
    expect(comparison).toContain("Archive");
    expect(comparison).toContain("Report");
    expect(await inspect(0, "id", "Archive")).toEqual(original);
    await inspect(1, "id", "Archive");
    expect(await problems()).toEqual([]);

    configuration["aurelia.routerComparison"] = candidate;
    const latest = await hover();
    expect(latest).toContain("**Compare** · 2.0 candidate");
    expect(latest).not.toMatch(/5e3888dfe6|2\.0 preview/u);
    expect(latest).toContain("Archive");
    expect(latest).toContain("Report");
    expect(await inspect(0, "id", "Archive")).toEqual(original);
    expect(await problems()).toEqual([]);

    configuration["aurelia.routerComparison"] = freeze;
    const frozen = await hover();
    expect(frozen).toContain("**Compare** · 2.0 preview");
    expect(frozen).not.toMatch(/5ca34bb1f0|API freeze/u);
    expect(frozen).not.toContain("a46dfd2565");
    expect(frozen).toContain("Archive");
    expect(frozen).toContain("Report");
    expect(await inspect(0, "id", "Archive")).toEqual(original);
    expect(await problems()).toEqual([]);

    configuration["aurelia.routerComparison"] = "off";
    changeDocument(connection, settings, JSON.stringify({ version: 2, frameworkProfile: freeze }), 2);
    expect(await inspect(0, "path", "Report")).not.toContain("report-list");
    expect(await inspect(1, "id", "Archive")).not.toContain("archive");
    expect(await hover()).toContain("Active: 2.0 preview");
    changeDocument(connection, settings, JSON.stringify({ version: 2, frameworkProfile: candidate }), 3);
    expect(await inspect(0, "path", "Report")).not.toContain("report-list");
    expect(await hover()).toContain("Active: 2.0 candidate");
    changeDocument(connection, settings, config, 4);
    expect(await inspect(0, "id", "Archive")).toEqual(original);
    changeDocument(connection, settings, JSON.stringify({ version: 2, frameworkProfile: corrected }), 5);
    expect(await inspect(0, "path", "Report")).not.toContain("report-list");
    expect(await inspect(1, "id", "Archive")).not.toContain("archive");
    expect(readFileSync(path.join(app.root, "aurelia.project.json"), "utf8")).toBe(config);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: settings } });
    expect(await inspect(0, "id", "Archive")).toEqual(original);

    // Keep an app-owned namesake out of both the active router and an opted-in comparison.
    configuration["aurelia.routerComparison"] = corrected;
    const local = declarations.replace("@route(", "@customAttribute('load') class LoadCustomAttribute {}\n@route(")
      .replace("name:'router-app',", "name:'router-app', dependencies:[LoadCustomAttribute],");
    changeDocument(connection, script, local, 2);
    expect(await hover()).not.toMatch(/#2595|Inspect Routing Context|\(route (?:id|path)\)/u);
    expect(await completions(0)).toEqual([]);
    changeDocument(connection, script, declarations, 3);
    expect(await hover()).toBe(comparison);
    expect(await inspect(0, "id", "Archive")).toEqual(original);

    const disabled = declarations.replace(",RouterConfiguration)",
      ",RouterConfiguration.customize({useHref:false,basePath:'/app/',useUrlFragmentHash:true}))");
    changeDocument(connection, script, disabled, 4);
    changeDocument(connection, html, shell.replace("load=", "href="), 2);
    const correctedHref = await hover();
    expect(correctedHref).toContain("a46dfd2565");
    expect(correctedHref).toMatch(/literal|browser|no router click/i);
    configuration["aurelia.routerComparison"] = "redesign-2595";
    expect(await hover()).not.toContain("a46dfd2565");
    configuration["aurelia.routerComparison"] = "off";
    expect(await hover()).not.toContain("#2595");

    // Applying a completion must not erase the author's slot, prefix, params, query, fragment or viewport.
    changeDocument(connection, script, declarations, 5);
    const cases = [
      ["rep?ref=123#frag", "rep", "reports?ref=123#frag"],
      ["rep@default", "rep", "reports@default"],
      ["./rep?ref=1", "rep", "./reports?ref=1"],
      ["route: reports; params.bind: {}", "reports", "route: reports; params.bind: {}"],
    ] as const;
    const prefix = '<!-- 🌿 --><a load="';
    const markup = cases.map(([value]) => prefix + value + '">Link</a>').concat("<au-viewport></au-viewport>").join("\r\n");
    changeDocument(connection, html, markup, 3);
    for (const [line, [value, token, expected]] of cases.entries()) {
      const start = value.indexOf(token);
      const at = async (offset: number) => (await connection.sendRequest<CompletionList>("textDocument/completion", {
        textDocument: { uri: html }, position: { line, character: prefix.length + offset },
      })).items.filter(item => item.data?.semanticRuntime?.candidateKind === "router-route");
      const edit = (await at(start + 3)).find(row => row.label === "reports")?.textEdit;
      if (!edit || !("range" in edit)) throw new Error(`Missing route edit for ${value}`);
      expect(edit.range).toEqual({
        start: { line, character: prefix.length + start },
        end: { line, character: prefix.length + start + token.length },
      });
      expect(value.slice(0, edit.range.start.character - prefix.length) + edit.newText
        + value.slice(edit.range.end.character - prefix.length)).toBe(expected);
      expect(await at(value.length - 1)).toEqual([]);
    }
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 120_000);

test("hover configuration races refuse the old position, and two repeated misses retain distinct ranges", async () => {
  const app = routerReviewApp();
  const html = fileUri(app.root, "app.html");
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(app.root);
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
      const diagnostics = await pullDiagnostics(html, 20_000);
      return diagnostics.filter(row => row.code === "AUR3401").map(row => row.range);
    };
    const ranges = [0, 1].map(line => ({
      start: { line, character: 9 }, end: { line, character: 13 },
    }));
    expect(await misses()).toEqual(ranges);
    changeDocument(connection, html, bad.replace("typo", "archive"), 3);
    expect(await misses()).toEqual([ranges[1]]);
    changeDocument(connection, html, bad, 4);
    expect(await misses()).toEqual(ranges);
    changeDocument(connection, html, shell, 5);
    expect(await misses()).toEqual([]);
    expect(decodeHover(await connection.sendRequest(HoverRequest.type, cursor))).toContain("#2595");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 90_000);
