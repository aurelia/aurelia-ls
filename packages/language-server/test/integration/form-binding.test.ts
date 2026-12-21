import { rmSync } from "node:fs";
import { expect, test } from "vitest";
import { DefinitionRequest, ErrorCodes, HoverRequest } from "vscode-languageserver/node";
import { AureliaProtocolRequest, type BindingInspectionResponse } from "../../src/protocol.js";
import {
  changeDocument, createAureliaAppFixture, decodeHover, fileUri, initialize,
  openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const script = `import { customElement } from 'aurelia';
import template from './app.html';
@customElement({ name: 'app-root', template })
export class AppRoot {
  item = 5;
  same(a: number, b: number) { return a === b; }
  private saved = [1, 5];
  get selected() { return this.saved; }
  set selected(value: number[]) { this.saved = value; }
  /** @deprecated Use archived instead. */
  enabled = false;
}`;
const html = [
  '<!-- 📬 --><input type="checkbox" checked.bind="selected" model.bind="item" matcher.bind="same">',
  '<input type="checkbox" checked.bind="enabled">',
  '<input type="checkbox" checked.to-view="selected" model.bind="item">',
  '<output>${selected}</output>',
].join("\r\n");

function span(text: string, token: string, after = "") {
  const start = text.indexOf(token, text.indexOf(after));
  expect(start).toBeGreaterThanOrEqual(0);
  return { start: positionAt(text, start), end: positionAt(text, start + token.length) };
}

test("the selected occurrence explains a form write, with live control, declaration and companion ranges", async () => {
  const app = createAureliaAppFixture({ "src/app.ts": script, "src/app.html": html });
  const uri = fileUri(app, "src/app.html"), ts = fileUri(app, "src/app.ts");
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(app);
  const inspect = (position: ReturnType<typeof positionAt>, documentVersion = 1) =>
    connection.sendRequest<BindingInspectionResponse>(AureliaProtocolRequest.InspectBinding, { uri, position, documentVersion });
  const hover = (position: ReturnType<typeof positionAt>) =>
    connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position });
  try {
    await initialize(connection, child, getStderr, app);
    openDocument(connection, uri, "html", html);
    const selected = span(html, "selected");
    const expected = {
      status: "review", attribute: "checked.bind", direction: "two-way",
      summary: expect.stringMatching(/array.*setter/iu),
      binding: { uri, range: span(html, "checked.bind"), documentVersion: 1 },
      declaration: { uri: ts, range: span(script, "selected", "set selected"), documentVersion: null },
      expression: { uri, range: selected },
      supplier: { uri, range: span(html, "item") }, matcher: { uri, range: span(html, "same") },
      valueName: "item", matcherName: "same",
    };
    const current = await inspect(selected.start);
    expect(current).toMatchObject(expected);
    if (current.status !== "review") throw new Error("Missing binding");
    expect(await inspect(selected.start)).toEqual(current);
    const member = await hover(selected.start);
    expect(member?.range).toEqual(selected);
    expect(decodeHover(member)).toMatch(/selected: number\[\].*array.*Inspect Binding/isu);
    expect(await connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri }, position: selected.start,
    })).not.toBeNull();
    for (const token of ["checked", "bind"]) {
      const position = span(html, token).start;
      expect(await inspect(position)).toMatchObject(expected);
      expect(decodeHover(await hover(position))).toMatch(/array.*Inspect Binding/isu);
    }
    for (const position of [span(html, "item").start, span(html, "same").start,
      selected.end, span(html, "selected", "<output>").start]) {
      expect(await inspect(position)).toEqual({ status: "not-at-binding" });
      expect(decodeHover(await hover(position))).not.toContain("Inspect Binding");
    }
    const enabled = decodeHover(await hover(span(html, "enabled").start));
    expect(enabled).toMatch(/enabled: boolean.*Deprecated.*true or false/isu);
    expect(await inspect(span(html, "selected", "checked.to-view").start)).toMatchObject({
      direction: "source-to-target", summary: expect.stringMatching(/read|no write/iu),
    });
    expect(await pullDiagnostics(uri, 10_000)).toEqual([]);
    await expect(connection.sendRequest(AureliaProtocolRequest.InspectBinding, {
      uri, position: selected.start, documentVersion: 1, projectRootUri: "file:///elsewhere",
    })).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    expect(await inspect({ line: 999, character: 2 })).toEqual({ status: "stale" });

    // Same cursor, no change to the HTML version. The current supplier
    // still exists, but this getter is now boolean, not an array.
    const flag = script.replace("[1, 5]", "true").replace("value: number[]", "value: boolean");
    openDocument(connection, ts, "typescript", flag);
    expect(await inspect(selected.start)).toMatchObject({
      status: "review", evidenceKey: expect.not.stringMatching(current.evidenceKey),
      declaration: { uri: ts, documentVersion: 1 }, summary: expect.stringMatching(/true or false|boolean/iu),
      supplier: null, matcher: null,
    });
    changeDocument(connection, ts, script, 2);
    const shifted = "\r\n" + html;
    changeDocument(connection, uri, shifted, 2);
    expect(await inspect(selected.start)).toEqual({ status: "stale" });
    expect(await inspect(span(shifted, "selected").start, 2)).toMatchObject({
      status: "review", summary: current.summary, expression: { range: span(shifted, "selected") },
      declaration: { uri: ts, documentVersion: 2 }, supplier: { range: span(shifted, "item") },
    });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(app, { recursive: true, force: true });
  }
}, 90_000);

test("the explicit inspection respects inline template offsets but not the same text in an unrelated string", async () => {
  const control = '<input type="checkbox" checked.bind="enabled">';
  const source = [
    "import { customElement } from 'aurelia';",
    `const example = '${control}';`,
    `@customElement({ name: 'app-root', template: '<!-- 📬 -->${control}' })`,
    "export class AppRoot { enabled = true; }",
  ].join("\r\n");
  const app = createAureliaAppFixture({ "src/app.ts": source });
  const uri = fileUri(app, "src/app.ts");
  const { connection, child, dispose, getStderr } = startServer(app);
  const inspect = (after: string) => connection.sendRequest<BindingInspectionResponse>(
    AureliaProtocolRequest.InspectBinding, { uri, position: span(source, "enabled", after).start, documentVersion: 1 },
  );
  try {
    await initialize(connection, child, getStderr, app);
    openDocument(connection, uri, "typescript", source);
    expect(await inspect("template:")).toMatchObject({
      status: "review", control: "checkbox",
      binding: { uri, range: span(source, "checked.bind", "template:") },
      declaration: { uri, range: span(source, "enabled", "class AppRoot") },
    });
    expect(await inspect("const example")).not.toMatchObject({ status: "review" });
    expect(await inspect("class AppRoot")).not.toMatchObject({ status: "review" });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(app, { recursive: true, force: true });
  }
}, 60_000);
