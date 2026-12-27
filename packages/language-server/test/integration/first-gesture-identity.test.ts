import { utimesSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DefinitionRequest, HoverRequest } from "vscode-languageserver/node";
import { routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { AureliaProtocolRequest } from "../../src/protocol.js";
import { changeDocument, decodeHover, fileUri, initialize, openDocument, startServer, waitForExit } from "./helpers/lsp-harness.js";

const view = '<level-meter amount.bind="score"></level-meter>';
const meter = `import { customElement, bindable } from '@aurelia/runtime-html';
@customElement({ name: 'level-meter', template: '<span>\${amount}</span>' })
export class LevelMeter { @bindable amount = 0; }
`;
const owner = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { LevelMeter } from './meter';
import template from './app.html';
@customElement({ name: 'score-app', template, dependencies: [LevelMeter] })
export class App { score = 8; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();
`;
const other = owner.replace("./meter", "./other");
const span = (line: number, start: number, end: number) => ({
  start: { line, character: start }, end: { line, character: end },
});

test("the first template hover and later definitions and diagnostics follow the active registration, not its spelling", async () => {
  const app = routerReviewApp();
  const saveOwner = (text: string) => {
    app.save("app.ts", text);
    utimesSync(path.join(app.root, "app.ts"), 1700000000, 1700000000);
  };
  saveOwner(owner);
  app.save("app.html", view);
  app.save("meter.ts", meter);
  app.save("other.ts", meter.replace("amount = 0", "amount = 'n/a'"));

  const { connection, child, pullDiagnosticReport, dispose, getStderr } = startServer(app.root);
  const uri = fileUri(app.root, "app.html");
  const script = fileUri(app.root, "app.ts");
  const at = (character: number) => ({ textDocument: { uri }, position: { line: 0, character } });
  const tag = () => connection.sendRequest(HoverRequest.type, at(4));
  const problem = {
    code: "binding-target-assignment-strictness",
    range: span(0, 26, 31),
    message: "score has type number, but 'amount' expects string.",
  };
  const checkProvider = async (file: string, type: "number" | "string") => {
    const targetUri = fileUri(app.root, file);
    expect(await connection.sendRequest(HoverRequest.type, at(16))).toMatchObject({
      contents: { value: expect.stringContaining("(bindable) amount: " + type) },
      range: span(0, 13, 19),
    });
    expect(await connection.sendRequest(DefinitionRequest.type, at(4))).toMatchObject([{
      targetUri, targetSelectionRange: span(2, 13, 23),
    }]);
    expect(await connection.sendRequest(DefinitionRequest.type, at(16))).toMatchObject([{
      targetUri, targetSelectionRange: span(2, 36, 42),
    }]);
    const value = await connection.sendRequest(HoverRequest.type, at(28));
    expect(value?.range).toEqual(problem.range);
    expect(decodeHover(value)).toContain("score: number");
    if (type === "string") expect(decodeHover(value)).toContain(problem.message);
    else expect(decodeHover(value)).not.toContain("Warning");
  };
  try {
    await initialize(connection, child, getStderr, app.root, { diagnostics: {} });
    openDocument(connection, uri, "html", view);
    expect(await connection.sendRequest(AureliaProtocolRequest.SourceOwnership, { uri })).toMatchObject({ templateOwned: true });
    const first = await tag();
    expect(first).toMatchObject({
      contents: { value: expect.stringContaining("Implementation: `LevelMeter`") },
      range: span(0, 1, 12),
    });

    // Silent same-length import replacement between the first gesture and
    // the next request. The tag card alone cannot detect a stale hit.
    saveOwner(other);
    await checkProvider("other.ts", "string");
    expect(await tag()).toEqual(first);
    const warning = await pullDiagnosticReport(uri);
    expect(warning).toMatchObject({ kind: "full", items: [problem] });

    // Reverse the order for an unsaved change: Problems before the next gesture.
    openDocument(connection, script, "typescript", other);
    changeDocument(connection, script, owner, 2);
    const fixed = await pullDiagnosticReport(uri, warning.resultId);
    expect(fixed).toMatchObject({ kind: "full", items: [] });
    expect(await tag()).toEqual(first);
    await checkProvider("meter.ts", "number");

    // Undo. Neither the file name of the template nor its contents changed.
    changeDocument(connection, script, other, 3);
    expect(await tag()).toEqual(first);
    await checkProvider("other.ts", "string");
    expect(await pullDiagnosticReport(uri, fixed.resultId)).toMatchObject({ kind: "full", items: [problem] });
  } finally {
    dispose();
    child.kill();
    await waitForExit(child);
    app.dispose();
  }
}, 60_000);
