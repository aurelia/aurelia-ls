import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DefinitionRequest, HoverRequest, type Position } from "vscode-languageserver/node";
import { linkedRouterReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import {
  AureliaProtocolRequest, aureliaWorkspaceEditContentRevision, type NavigationContextResponse,
} from "../../src/protocol.js";
import {
  changeDocument, decodeHover, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const definition = `import { resolve } from '@aurelia/kernel';
import { customElement } from '@aurelia/runtime-html';
import { IRouteContext, type Params, type RouteNode } from '@aurelia/router';
import template from './item.html';

@customElement({ name: 'dispatch-item', template })
export class Item {
  routeParams = resolve(IRouteContext).getRouteParameters<{ itemId: string; ref?: string }>();
  alternate = { itemId: 'unrouted' };
  history = [this.alternate];
  loadedId = '';
  nextId = '';

  loading(params: Params, next: RouteNode) {
    this.loadedId = String(params.itemId);
    this.nextId = String(next.params.itemId);
  }
}
`.replaceAll("\n", "\r\n");

const bootstrap = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { RouterConfiguration, route } from '@aurelia/router';
import template from './app.html';
import { Item } from './item';
@route({routes:[{id:'item',path:'items/:itemId',component:Item}]})
@customElement({name:'review-desk',template}) export class App {}
new Aurelia().register(StandardConfiguration, RouterConfiguration.customize({
  treatQueryAsParameters: true,
})).app({host:document.body, component:App}).start();
`;

const links = '<a load="items/42?itemId=99&ref=nav">Open</a><au-viewport></au-viewport>';
const markup = [
  '<p>📦 ¶ ${routeParams.itemId}</p>',
  '<input value.bind="routeParams.itemId">',
  '<input value.to-view="routeParams.itemId">',
  '<p>${routeParams.missing}</p>',
  '<p>${alternate.itemId}</p>',
  '<p repeat.for="routeParams of history">${routeParams.itemId}</p>',
].join("\r\n");

function at(text: string, marker: string, token: string): Position {
  const offset = text.indexOf(marker);
  expect(offset).toBeGreaterThanOrEqual(0);
  expect(marker).toContain(token);
  return positionAt(text, offset + marker.indexOf(token));
}

const span = (start: Position, token: string) => ({
  start, end: { ...start, character: start.character + token.length },
});

test("lifecycle arguments and template readers share a visit, not a value or a declaration", async () => {
  const app = linkedRouterReviewApp();
  app.save("app.ts", bootstrap);
  app.save("app.html", links);
  app.save("item.ts", definition);
  app.save("item.html", markup);
  app.save("aurelia.project.json", JSON.stringify({ version: 2, frameworkProfile: "freeze-5ca34bb1f0" }));
  const root = fileUri(app.root, "app.ts"), link = fileUri(app.root, "app.html");
  const script = fileUri(app.root, "item.ts"), template = fileUri(app.root, "item.html");
  const { connection, child, dispose, getStderr } = startServer(app.root);
  const hover = (uri: string, position: Position) => connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position });
  const inspect = (uri: string, position: Position, documentVersion = 1) =>
    connection.sendRequest<NavigationContextResponse>(AureliaProtocolRequest.NavigationContext, { uri, position, documentVersion });
  const targets = (position: Position) =>
    connection.sendRequest(DefinitionRequest.type, { textDocument: { uri: template }, position });
  const key = at(markup, "routeParams.itemId", "itemId");
  const field = at(markup, "routeParams.itemId", "routeParams");
  const input = at(links, "items/42", "items");
  const param = at(definition, "params.itemId", "itemId");
  const next = at(definition, "next.params.itemId", "itemId");
  try {
    await initialize(connection, child, getStderr, app.root);
    for (const [uri, text] of [[script, definition], [root, bootstrap], [template, markup], [link, links]] as const) {
      openDocument(connection, uri, uri.endsWith(".html") ? "html" : "typescript", text);
    }
    const original = decodeHover(await hover(link, input));
    expect(original).toContain('`loading params` → `"42"` · fresh `routeParams` → `"99"`');
    const selected = await inspect(link, input);
    if (selected.status !== "review") throw new Error(selected.status);
    expect(selected.rows[0]?.parameters?.contrast).toEqual({
      key: "itemId", hook: "loading", channel: "params", label: "routeParams", own: '"42"', fresh: '"99"',
    });
    const argument = await inspect(script, param);
    if (argument.status !== "review") throw new Error(argument.status);
    expect(argument.reader?.read).toMatchObject({
      hook: "loading", channel: "params", mergeStrategy: "local",
      method: { uri: script, range: span(at(definition, "loading(params", "params"), "params") },
    });
    expect(argument.reader?.incoming?.[0]?.read.results.find(r => r.key === "itemId")?.values)
      .toMatchObject([{ origin: "path", value: "42" }]);
    expect(decodeHover(await hover(script, param))).toContain("Own path keys take priority over query");
    expect(decodeHover(await hover(script, next))).toContain("next.params");
    expect(decodeHover(await hover(script, next))).toContain("Own path only");

    const declaration = at(definition, "<{ itemId: string;", "itemId");
    for (const point of [key, at(markup, 'value.to-view="routeParams.itemId', "itemId")]) {
      const current = await hover(template, point);
      expect(current).toMatchObject({
        range: span(point, "itemId"), aureliaBindingMarkdown: "```ts\nitemId: string\n```",
      });
      const text = decodeHover(current);
      expect(text).toContain("itemId: string");
      expect(text).toContain("A stored value can differ");
      expect(text).toContain("Inspect Routing Context");
      expect(text).not.toMatch(/42|99/u);
      expect(await targets(point)).toMatchObject([{ targetUri: script, targetSelectionRange: span(declaration, "itemId") }]);
    }
    const receiver = decodeHover(await hover(template, field));
    expect(receiver).toContain("routeParams: Readonly<");
    expect(receiver).toContain("child-first");
    expect(await targets(field)).toMatchObject([{
      targetUri: script, targetSelectionRange: span(at(definition, "routeParams =", "routeParams"), "routeParams"),
    }]);
    const reading = await inspect(template, key);
    if (reading.status !== "review") throw new Error(reading.status);
    expect(reading.reader).toMatchObject({
      key: "itemId",
      read: {
        label: "routeParams", method: { uri: script, contentRevision: aureliaWorkspaceEditContentRevision(definition) },
      },
    });
    expect(reading.reader?.incoming?.[0]?.read.results.find(r => r.key === "itemId")?.values)
      .toMatchObject([{ origin: "query", value: "99" }]);
    expect(await inspect(template, field)).toMatchObject({ reader: { key: null, read: reading.reader?.read } });

    // The default value.bind on a text input is two-way. The lexical
    // declaration is still there; a read-only helper view is not.
    const twoWay = at(markup, 'value.bind="routeParams.itemId', "itemId");
    expect(await targets(twoWay)).toMatchObject([{ targetUri: script, targetSelectionRange: span(declaration, "itemId") }]);
    for (const point of [
      twoWay, at(markup, "routeParams.itemId", "."), at(markup, "alternate.itemId", "itemId"),
      at(markup, markup.slice(markup.indexOf("of history")), "routeParams"),
      at(markup, markup.slice(markup.indexOf("of history")), "itemId"),
    ]) {
      expect(decodeHover(await hover(template, point))).not.toContain("Inspect Routing Context");
      expect(await inspect(template, point)).toMatchObject({ status: "not-at-route" });
    }
    const unknown = at(markup, "routeParams.missing", "missing");
    const warning = decodeHover(await hover(template, unknown));
    expect(warning).toMatch(/^Warning `missing-expression-member`/u);
    expect(warning).toContain("Inspect Routing Context");

    // Neither the selected hook nor the template moved. The query policy
    // changes only the fresh helper's result, not the hook's own path value.
    changeDocument(connection, root, bootstrap.replace("Parameters: true", "Parameters: false"), 2);
    const changed = await inspect(template, key);
    if (changed.status !== "review") throw new Error(changed.status);
    expect(changed.evidenceKey).not.toBe(reading.evidenceKey);
    expect(changed.reader?.incoming?.[0]?.read.results.find(r => r.key === "itemId")?.values)
      .toMatchObject([{ origin: "path", value: "42" }]);
    expect(decodeHover(await hover(link, input))).not.toContain('fresh `routeParams` → `"99"`');
    expect(decodeHover(await hover(script, param))).toContain("Own path only");
    const noContrast = await inspect(link, input);
    if (noContrast.status !== "review") throw new Error(noContrast.status);
    expect(noContrast.rows[0]?.parameters?.contrast).toBeUndefined();
    changeDocument(connection, root, bootstrap, 3);

    // Replacing the receiver with the same shape is not another helper.
    changeDocument(connection, script, definition.replace(
      "resolve(IRouteContext).getRouteParameters<{ itemId: string; ref?: string }>()", "{ itemId: 'unrouted' }",
    ), 2);
    expect(await inspect(template, key)).toMatchObject({ status: "not-at-route" });
    expect(decodeHover(await hover(template, key))).toContain("itemId: string");
    expect(decodeHover(await hover(template, key))).not.toContain("Inspect Routing Context");
    changeDocument(connection, script, definition, 3);
    expect(decodeHover(await hover(template, field))).toBe(receiver);
    expect(decodeHover(await hover(link, input))).toBe(original);
    expect(readFileSync(path.join(app.root, "item.ts"), "utf8")).toBe(definition);
    expect(readFileSync(path.join(app.root, "app.ts"), "utf8")).toBe(bootstrap);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 180_000);
