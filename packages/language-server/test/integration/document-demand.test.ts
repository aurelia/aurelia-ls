import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { CodeActionTriggerKind, type CodeAction, type Hover } from "vscode-languageserver/node";
import {
  AureliaProtocolRequest, aureliaWorkspaceEditContentRevision,
  type AureliaSupportSnapshotResponse, type SourceOwnershipResponse,
} from "../../src/protocol.js";
import {
  changeDocument, createAureliaAppFixture, decodeHover, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const first = [
  "<section>",
  "  <span>${title}</span>",
  "  <span>${typo}</span>",
  '  <input value.bind="title">',
  "</section>",
].join("\n");
const other = '<div style="width: ${amount}px; color: #12zz34">${amount}</div>';

function application(view = first) {
  const component = (name: string, file: string, field: string) => [
    "import { customElement } from '@aurelia/runtime-html';",
    `import template from './${file}.html';`,
    `@customElement({ name: '${file}-card', template }) export class ${name} { ${field} }`,
  ].join("\n");
  return createAureliaAppFixture({
    "src/main.ts": [
      "import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
      "import { App } from './app';",
      "new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();",
    ].join("\n"),
    "src/app.ts": [
      "import { customElement } from '@aurelia/runtime-html';",
      "import template from './app.html';",
      "import { First } from './first'; import { Other } from './other'; import { Spare } from './spare';",
      "@customElement({ name: 'store-front', template, dependencies: [First, Other, Spare] }) export class App {}",
    ].join("\n"),
    "src/app.html": "<first-card></first-card><other-card></other-card><spare-card></spare-card>",
    "src/first.ts": component("First", "first", "title: string = 'one';"),
    "src/first.html": view,
    "src/other.ts": component("Other", "other", "amount: number = 2;"),
    "src/other.html": other,
    "src/spare.ts": component("Spare", "spare", "name = 'three';"),
    "src/spare.html": "<p>${name}</p>",
    "src/assets.d.ts": "declare module '*.html' { const value: string; export default value; }",
  }, { "@aurelia/runtime-html": "^2.0.0-rc.2" });
}

function session(root: string) {
  const { connection, child, dispose, getStderr, pullDiagnostics } = startServer(root);
  const uri = (name: string) => fileUri(root, "src/" + name);
  const snapshot = async () => {
    const report = await connection.sendRequest<AureliaSupportSnapshotResponse>(
      AureliaProtocolRequest.SupportSnapshot, { identitySalt: Buffer.alloc(32, 1).toString("base64url") },
    );
    if (report.analysisCache.status !== "available") throw new Error("Missing analysis cache evidence");
    expect(report.analysisCache.cachedApps).toHaveLength(1);
    return report.analysisCache.cachedApps[0]!;
  };
  const action = (text: string, offset: number, triggerKind: CodeActionTriggerKind = CodeActionTriggerKind.Automatic) => {
    const at = positionAt(text, offset);
    return connection.sendRequest<CodeAction[] | null>("textDocument/codeAction", {
      textDocument: { uri: uri("first.html") }, range: { start: at, end: at },
      context: { diagnostics: [], triggerKind },
    });
  };
  return {
    connection, uri, snapshot, action, pullDiagnostics,
    async start(view: string) {
      await initialize(connection, child, getStderr, root, { configuration: { "aurelia.inlayHints.bindingMode": true } });
      openDocument(connection, uri("first.html"), "html", view);
    },
    async close() {
      dispose();
      child.kill("SIGKILL");
      await waitForExit(child);
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("the first card and a sibling's embedded validation retain only their demanded documents through a repair", async () => {
  const s = session(application());
  const { connection, uri, snapshot, pullDiagnostics } = s;
  const textDocument = { uri: uri("first.html") };
  const card = async (text: string, type: string) => {
    const start = text.indexOf("title");
    const answer = await connection.sendRequest<Hover>("textDocument/hover", { textDocument, position: positionAt(text, start + 1) });
    expect(decodeHover(answer)).toContain("title: " + type);
    expect(answer.range).toEqual({ start: positionAt(text, start), end: positionAt(text, start + 5) });
    const tags = [text.indexOf("section"), text.lastIndexOf("section")];
    const ranges = tags.map(at => ({ start: positionAt(text, at), end: positionAt(text, at + "section".length) }));
    for (const at of tags) {
      expect(await connection.sendRequest("textDocument/linkedEditingRange", {
        textDocument, position: positionAt(text, at + 1),
      })).toEqual({ ranges, wordPattern: "[-_A-Za-z0-9]+" });
    }
  };
  try {
    await s.start(first);
    expect(await s.action(first, 0)).toBeNull(); // automatic, no client diagnostic supplied
    expect(await snapshot()).toMatchObject({ runtimeTemplateFileCount: 1, analysisDepth: "binding-observation" });
    const items = await pullDiagnostics(textDocument.uri);
    expect(items.map(row => row.code)).toEqual(["missing-expression-member"]);
    expect(items[0]!.range.start).toEqual(positionAt(first, first.indexOf("typo")));
    const range = { start: positionAt(first, 0), end: positionAt(first, first.length) };
    expect(await connection.sendRequest("textDocument/inlayHint", { textDocument, range }))
      .toContainEqual(expect.objectContaining({ label: ": twoWay" }));
    const tokens = await connection.sendRequest<{ data: number[] }>("textDocument/semanticTokens/full", { textDocument });
    expect(tokens.data.length).toBeGreaterThan(0);
    expect(await connection.sendRequest("textDocument/foldingRange", { textDocument }))
      .toContainEqual(expect.objectContaining({ startLine: 0 }));
    await card(first, "string");
    const title = positionAt(first, first.indexOf("title") + 1);
    expect(await connection.sendRequest("textDocument/definition", { textDocument, position: title }))
      .toMatchObject([{ targetUri: uri("first.ts") }]);
    expect(await connection.sendRequest(AureliaProtocolRequest.InspectBinding, {
      uri: textDocument.uri, documentVersion: 1, position: positionAt(first, first.indexOf("value.bind") + 1),
    })).toMatchObject({ status: "review", attribute: "value.bind", control: "input", direction: "two-way" });
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);

    // The sibling is first acquired by an embedded-language ownership check,
    // before diagnostics. Its token demand must not downgrade the active app.
    const sibling = uri("other.html");
    openDocument(connection, sibling, "html", other);
    const owned = await connection.sendRequest<SourceOwnershipResponse>(AureliaProtocolRequest.SourceOwnership, {
      uri: sibling, embeddedValidation: { styles: true, scripts: false, revision: aureliaWorkspaceEditContentRevision(other) },
    });
    expect(owned.templateOwned).toBe(true);
    expect(owned.embeddedValidation?.diagnostics).toContainEqual(expect.objectContaining({ source: "css" }));
    expect(await snapshot()).toMatchObject({ runtimeTemplateFileCount: 2, analysisDepth: "binding-observation" });
    const amount = await connection.sendRequest<Hover>("textDocument/hover", {
      textDocument: { uri: sibling }, position: positionAt(other, other.lastIndexOf("amount") + 1),
    });
    expect(decodeHover(amount)).toContain("amount: number");
    await card(first, "string");
    expect((await snapshot()).runtimeTemplateFileCount).toBe(2);

    const moved = "<!-- label -->\n" + first;
    changeDocument(connection, textDocument.uri, moved, 2);
    await card(moved, "string");
    expect((await pullDiagnostics(textDocument.uri))[0]?.range.start).toEqual(positionAt(moved, moved.indexOf("typo")));
    changeDocument(connection, textDocument.uri, first, 3);
    await card(first, "string");
    expect((await pullDiagnostics(textDocument.uri))[0]?.range).toEqual(items[0]!.range);

    // Inclusive containment matters: the client supplies no diagnostics,
    // yet a repair is available at the right boundary of the member.
    const actions = await s.action(first, first.indexOf("typo") + 4);
    expect(actions).toMatchObject([{ title: "Declare member 'typo' on First" }]);
    expect(actions![0]?.edit).toBeUndefined();
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
    const resolved = await connection.sendRequest<CodeAction>("codeAction/resolve", actions![0]);
    expect(resolved.edit?.documentChanges).toMatchObject([{
      textDocument: { uri: uri("first.ts") }, edits: [{ newText: expect.stringContaining("typo!: unknown;") }],
    }]);
    await card(first, "string");
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
  } finally {
    await s.close();
  }
}, 60_000);

test("the first refreshed Problem can serve a previously requested sibling but not an unrequested or reopened tab", async () => {
  const s = session(application());
  const { connection, uri, pullDiagnostics, snapshot } = s;
  const script = uri("first.ts");
  const original = fs.readFileSync(fileURLToPath(script), "utf8");
  const repaired = original.replace("title: string", "typo = true; title: string");
  const primary = uri("first.html"), sibling = uri("other.html");
  try {
    await s.start(first);
    openDocument(connection, script, "typescript", original);
    openDocument(connection, sibling, "html", other);
    openDocument(connection, uri("spare.html"), "html", "<p>${name}</p>");
    const initial = await pullDiagnostics(primary);
    expect(initial).toMatchObject([{ code: "missing-expression-member" }]);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
    const rows = await pullDiagnostics(sibling);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(2);
    changeDocument(connection, script, repaired, 2);
    expect(await pullDiagnostics(primary)).toEqual([]);
    // Both earlier subjects must be re-proved in the fresh app before
    // the second pull, not the entire set of documents that happen to be open.
    expect((await snapshot()).runtimeTemplateFileCount).toBe(2);
    expect(await pullDiagnostics(sibling)).toEqual(rows);

    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: sibling } });
    openDocument(connection, sibling, "html", other);
    changeDocument(connection, script, original, 3);
    expect(await pullDiagnostics(primary)).toMatchObject([{ code: initial[0]!.code, range: initial[0]!.range }]);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
    expect(await pullDiagnostics(sibling)).toEqual(rows);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(2);
  } finally {
    await s.close();
  }
}, 60_000);

test("a cold automatic registration repair is not lost without editor diagnostics", async () => {
  const html = '<input :value="title">';
  const s = session(application(html));
  try {
    await s.start(html);
    const at = html.indexOf(":value") + 1;
    const automatic = await s.action(html, at);
    expect(automatic).toMatchObject([{ title: expect.stringContaining("Register ShortHandBindingSyntax") }]);
    expect(automatic![0]?.edit).toBeUndefined();
    expect((await s.snapshot()).runtimeTemplateFileCount).toBe(1);
    const explicit = await s.action(html, at, CodeActionTriggerKind.Invoked);
    expect(explicit).toContainEqual(automatic![0]);
    const resolved = await s.connection.sendRequest<CodeAction>("codeAction/resolve", automatic![0]);
    expect(resolved.edit?.documentChanges).toMatchObject([{
      textDocument: { uri: s.uri("main.ts") },
      edits: [
        { newText: expect.stringContaining("ShortHandBindingSyntax") },
        { newText: expect.stringContaining(".register(ShortHandBindingSyntax)") },
      ],
    }]);
  } finally {
    await s.close();
  }
}, 45_000);

test("document highlights and the unresolved Quick Fix menu keep the same owners without upgrading to workspace references", async () => {
  const view = '<span>${title} / ${title} / ${typo}</span>';
  const s = session(application(view));
  const { connection, uri, pullDiagnostics, snapshot } = s;
  const textDocument = { uri: uri("first.html") };
  const script = uri("first.ts");
  const source = fs.readFileSync(fileURLToPath(script), "utf8");
  const title = positionAt(view, view.indexOf("title") + 1);
  const position = positionAt(view, view.indexOf("typo") + 1);
  const range = { start: position, end: position };
  try {
    await s.start(view);
    const diagnostics = await pullDiagnostics(textDocument.uri);
    expect(diagnostics).toMatchObject([{ code: "missing-expression-member" }]);
    const highlights = () => connection.sendRequest("textDocument/documentHighlight", { textDocument, position: title });
    const firstRanges = [view.indexOf("title"), view.lastIndexOf("title")].map(start => ({
      range: { start: positionAt(view, start), end: positionAt(view, start + 5) },
    }));
    expect(await highlights()).toMatchObject(firstRanges);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
    const offer = (triggerKind: CodeActionTriggerKind) => connection.sendRequest<CodeAction[] | null>("textDocument/codeAction", {
      textDocument, range, context: { diagnostics, triggerKind },
    });
    const invoked = await offer(CodeActionTriggerKind.Invoked);
    expect(invoked).toMatchObject([{ title: "Declare member 'typo' on First" }]);
    const firstOffer = invoked![0]!;
    expect(firstOffer.edit).toBeUndefined();
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
    expect(await offer(CodeActionTriggerKind.Automatic)).toEqual(invoked);
    const resolve = () => connection.sendRequest<CodeAction>("codeAction/resolve", firstOffer);
    expect((await resolve()).edit?.documentChanges).toMatchObject([{
      textDocument: { uri: script }, edits: [{ newText: expect.stringContaining("typo!: unknown;") }],
    }]);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);

    // Even identical origin and menu data cannot authorize an edit to a
    // target that now declares the member. Discard must restore the offer.
    openDocument(connection, script, "typescript", source.replace("title: string", "typo = true; title: string"));
    expect(await pullDiagnostics(textDocument.uri)).toEqual([]);
    const refused = await resolve();
    expect(refused.edit).toBeUndefined();
    expect(refused.command).toBeUndefined();
    expect(refused.data).toMatchObject({ semanticRuntime: { resolve: { refusal: { kind: "semanticPlanNoLongerMatches" } } } });
    expect(await offer(CodeActionTriggerKind.Automatic)).toBeNull();
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: script } });
    expect(await offer(CodeActionTriggerKind.Invoked)).toMatchObject([{ title: firstOffer.title }]);

    // Same cursor, opposite demand order. The broader question must
    // include the TS declaration; a later highlight must still exclude it.
    const all = await connection.sendRequest<readonly { uri: string }[]>("textDocument/references", {
      textDocument, position: title, context: { includeDeclaration: true },
    });
    expect(all.some(r => r.uri === script)).toBe(true);
    expect(await snapshot()).not.toHaveProperty("runtimeTemplateFileCount");
    expect(await highlights()).toMatchObject(firstRanges);
    changeDocument(connection, textDocument.uri, view.replace("typo", "title"), 2);
    expect((await resolve()).edit).toBeUndefined();
  } finally { await s.close(); }
}, 60_000);

test("opening Outline keeps a checked template without losing script bindable types or missing a silent change", async () => {
  const root = application();
  const s = session(root);
  const { connection, uri, pullDiagnostics, snapshot } = s;
  const script = uri("first.ts");
  const source = fileURLToPath(script);
  const dependency = fileURLToPath(uri("price.ts"));
  const text = fs.readFileSync(source, "utf8")
    .replace("import { customElement }", "import type { Price } from './price';\nimport { bindable, customElement }")
    .replace("title: string", "@bindable({ attribute: 'my-total' }) total!: Price; title: string");
  const replace = (type: "number" | "string") => {
    fs.writeFileSync(dependency, `export type Price = ${type};\n`);
    fs.utimesSync(dependency, 1_700_000_000, 1_700_000_000);
  };
  const symbols = () => connection.sendRequest("textDocument/documentSymbol", { textDocument: { uri: script } });
  const expected = (type: string) => [{
    name: "First", detail: "custom-element: first-card",
    children: [{ name: "total", detail: `@bindable my-total | toView | ${type}` }],
  }];
  try {
    fs.writeFileSync(source, text);
    replace("number");
    await s.start(first);
    const rows = await pullDiagnostics(uri("first.html"));
    expect(rows).toMatchObject([{ code: "missing-expression-member" }]);
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);

    // The automatic document symbol request can precede this script's
    // diagnostic pull. No file other than the original HTML needs rendering.
    openDocument(connection, script, "typescript", text);
    expect(await symbols()).toMatchObject(expected("number"));
    expect((await snapshot()).runtimeTemplateFileCount).toBe(1);
    expect(await pullDiagnostics(uri("first.html"))).toEqual(rows);

    // No watched event, same length and stamp. Do not retain earlier types.
    replace("string");
    expect(await symbols()).toMatchObject(expected("string"));
    replace("number");
    expect(await symbols()).toMatchObject(expected("number"));
  } finally { await s.close(); }
}, 60_000);
