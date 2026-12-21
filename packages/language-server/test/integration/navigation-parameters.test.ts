import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { HoverRequest, type Position } from "vscode-languageserver/node";
import { linkedRouterReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import {
  AureliaProtocolRequest, aureliaWorkspaceEditContentRevision,
  type NavigationContextResponse, type ReviewLocation,
} from "../../src/protocol.js";
import {
  changeDocument, decodeHover, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration, IRouteContext } from '@aurelia/router';
import { resolve } from '@aurelia/kernel';
import template from './app.html';

@customElement({ name: 'invoice-view', template: 'Invoice' }) class Invoice {
  current = resolve(IRouteContext).getRouteParameters<{ id: string }>();
  billing = resolve(IRouteContext).getRouteParameters<{ id: string }, 'parent-first'>({
    mergeStrategy: 'parent-first',
  });
  line = this.current.id;
  account = this.billing.id;
  other = { getRouteParameters() { return { id: 'outside' }; } };
  outside = this.other.getRouteParameters().id;
}
@route({ routes: [{ id: 'invoice', path: 'invoices/:id', component: Invoice }] })
@customElement({ name: 'client-view', template: '<au-viewport></au-viewport>' }) class Client {}
@route({ routes: [{ id: 'client', path: 'clients/:id', component: Client }] })
@customElement({ name: 'billing-app', template }) export class App {}
new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host: document.body, component: App }).start();`.replaceAll("\n", "\r\n");

const body = [
  '<!-- 📦 --><a load="clients/C1/invoices/I1?tag=a&amp;tag=b">One</a>',
  '<a load="clients/C2/invoices/I1">Two</a>',
  '<au-viewport></au-viewport>',
].join("\r\n");

function at(text: string, marker: string, token: string): Position {
  const offset = text.indexOf(marker);
  expect(offset).toBeGreaterThanOrEqual(0);
  expect(marker).toContain(token);
  return positionAt(text, offset + marker.indexOf(token));
}

function target(location: ReviewLocation | null | undefined, uri: string, text: string, version: number | null) {
  expect(location).toMatchObject({ uri, contentRevision: aureliaWorkspaceEditContentRevision(text), documentVersion: version });
  if (!location?.range) throw new Error("Missing exact location");
  return location.range.start;
}

test("a parameter reader and its incoming links round-trip with independent editor revisions", async () => {
  const app = linkedRouterReviewApp();
  app.save("app.ts", script);
  app.save("app.html", body);
  const ts = fileUri(app.root, "app.ts"), html = fileUri(app.root, "app.html");
  const { connection, child, dispose, getStderr } = startServer(app.root);
  const hover = (uri: string, position: Position) => connection.sendRequest(HoverRequest.type, { textDocument: { uri }, position });
  const inspect = (uri: string, position: Position, documentVersion = 1) =>
    connection.sendRequest<NavigationContextResponse>(AureliaProtocolRequest.NavigationContext, { uri, position, documentVersion });
  const first = at(body, "clients/C1", "clients");
  const member = at(script, "this.billing.id", "id");
  try {
    await initialize(connection, child, getStderr, app.root);
    openDocument(connection, ts, "typescript", script);
    openDocument(connection, html, "html", body);
    const link = decodeHover(await hover(html, first));
    expect(link).toContain("`current` → `\"I1\"` · `billing` → `\"C1\"`");
    expect(link).toContain("Active: RC.2");
    const plan = await inspect(html, first);
    if (plan.status !== "review") throw new Error(plan.status);
    expect(plan.lookupCoverage).toBe("complete");
    const reads = plan.rows[0]!.parameters!.reads;
    expect(reads.map(read => read.label).sort()).toEqual(["billing", "current"]);
    const billing = reads.find(read => read.label === "billing")!;
    const method = target(billing.method, ts, script, 1);
    expect(method).toEqual(at(script, "billing = resolve(IRouteContext).getRouteParameters", "getRouteParameters"));
    expect(billing.method?.range?.end).toEqual({ ...method, character: method.character + "getRouteParameters".length });

    const call = await inspect(ts, method);
    if (call.status !== "review") throw new Error(call.status);
    expect(call.selection).toEqual(billing.method);
    expect(call.reader?.key).toBeNull();
    expect(call.reader?.read.mergeStrategy).toBe("parent-first");
    expect(call.reader?.incoming).toHaveLength(2);
    expect(call.reader?.incoming?.map(input => input.read.results.find(item => item.key === "id")?.values?.[0]?.value))
      .toEqual(["C1", "C2"]);
    const example = call.reader!.incoming![0]!;
    expect(example.source).toEqual(plan.source);
    expect(example.read.method).toEqual(billing.method);
    expect(target(example.selection, html, body, 1)).toEqual(first);
    expect(await inspect(html, example.selection!.range!.start)).toEqual(plan);
    expect(JSON.stringify(call.reader)).not.toContain("filePath");
    const field = await hover(ts, member);
    expect(field?.range?.start).toEqual(member);
    expect(decodeHover(field)).toContain("`billing.id` · parent-first");
    expect(decodeHover(field)).toContain("`clients/:id` and `invoices/:id`");
    expect(decodeHover(field)).not.toMatch(/C1|C2|I1/u);
    const selected = await inspect(ts, member);
    if (selected.status !== "review") throw new Error(selected.status);
    expect(selected.reader).toMatchObject({ key: "id", read: { method: billing.method } });
    for (const point of [billing.method!.range!.end, at(script, "<{ id: string }>", "id"),
      at(script, "mergeStrategy:", "mergeStrategy"), at(script, "this.other.getRouteParameters", "getRouteParameters")]) {
      expect(await hover(ts, point)).toBeNull();
      expect(await inspect(ts, point)).toMatchObject({ status: "not-at-route" });
    }

    // Same child, edited parent, no script change. The old review must
    // expire even though the script version and selection are untouched.
    const edited = body.replace("C1", "C9");
    changeDocument(connection, html, edited, 2);
    const fresh = await inspect(ts, member);
    if (fresh.status !== "review") throw new Error(fresh.status);
    expect(fresh.evidenceKey).not.toBe(selected.evidenceKey);
    const changed = fresh.reader!.incoming![0]!;
    expect(target(changed.selection, html, edited, 2)).toEqual(first);
    expect(changed.read.results.find(item => item.key === "id")?.values?.[0]?.value).toBe("C9");
    expect(await inspect(html, first)).toEqual({ status: "stale" });
    expect(decodeHover(await hover(html, first))).toContain("`current` → `\"I1\"` · `billing` → `\"C9\"`");
    // Now change only the runtime option, not the generic argument.
    const draft = script.replace("mergeStrategy: 'parent-first'", "mergeStrategy: 'child-first'");
    changeDocument(connection, ts, draft, 2);
    expect(decodeHover(await hover(ts, member))).toContain("`billing.id` · child-first");
    expect(decodeHover(await hover(html, first))).not.toContain("`billing` → `\"C9\"`");
    const changedMethod = await inspect(ts, method, 2);
    if (changedMethod.status !== "review") throw new Error(changedMethod.status);
    expect(changedMethod.reader?.incoming?.[0]?.read.results.find(item => item.key === "id")?.values?.[0]?.value).toBe("I1");
    changeDocument(connection, ts, script, 3);
    changeDocument(connection, html, body, 3);
    expect(decodeHover(await hover(html, first))).toEqual(link);
    expect(await hover(ts, member)).toEqual(field);
    expect(readFileSync(path.join(app.root, "app.html"), "utf8")).toBe(body);
    expect(readFileSync(path.join(app.root, "app.ts"), "utf8")).toBe(script);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 180_000);
