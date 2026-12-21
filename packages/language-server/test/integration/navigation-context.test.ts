import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DefinitionRequest, ErrorCodes, HoverRequest } from "vscode-languageserver/node";
import { linkedRouterReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import {
  AureliaProtocolRequest, aureliaWorkspaceEditContentRevision,
  type NavigationContextResponse,
} from "../../src/protocol.js";
import {
  changeDocument, decodeHover, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import { Users } from './pages';
@customElement({ name: 'company-directory', template: 'Directory' }) class Directory {}
@route({ routes: [
  { path: 'users', component: Users },
  { path: 'admins', component: Directory },
] })
@customElement({ name: 'portal-app', template: '<au-viewport></au-viewport>' }) export class App {}
new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host: document.body, component: App }).start();`;

const pages = `import { customElement } from '@aurelia/runtime-html';
import { resolve } from '@aurelia/kernel';
import { IRouter, IContextRouter, route } from '@aurelia/router';
import template from './members.html';
@customElement({ name: 'team-admins', template: 'Admins' }) class Admins {}
@customElement({ name: 'team-members', template }) class Members {
  router = resolve(IRouter);
  local = resolve(IContextRouter);
  other = { load() {} };
  directory() { return this.router.load('admins'); }
  missing() { return this.local.load('admins'); }
  notRouter() { return this.other.load('admins'); }
}
@route({ routes: [
  { path: 'members', component: Members },
  { id: 'admins', path: 'admins', component: Admins },
] })
@customElement({ name: 'team-users', template: '<au-viewport></au-viewport>' }) export class Users {}`.replaceAll("\n", "\r\n");

const html = [
  '<!-- 📦 --><a load="../admins">Sibling</a>',
  '<a load="admins">Missing</a>',
  '<a load="route: admins">By ID</a>',
].join("\r\n");

test.each(["ts", "js"])("hover, definition and inspection use the same live routing inputs (%s)", async ext => {
  const app = linkedRouterReviewApp();
  const file = "pages." + ext;
  app.save("tsconfig.json", JSON.stringify({ compilerOptions: {
    target: "ES2022", module: "ESNext", moduleResolution: "Bundler", types: [], allowJs: true, noEmit: true,
  } }));
  app.save("app.ts", script);
  app.save(file, pages);
  app.save("members.html", html);
  app.save("aurelia.project.json", JSON.stringify({ version: 2, frameworkProfile: "freeze-5ca34bb1f0" }));
  const { connection, child, dispose, getStderr } = startServer(app.root);
  const template = fileUri(app.root, "members.html");
  const source = fileUri(app.root, file);
  const cursor = (uri: string, text: string, marker: string, target: string) => {
    const start = text.indexOf(target, text.indexOf(marker));
    expect(start).toBeGreaterThan(-1);
    return { textDocument: { uri }, position: positionAt(text, start + 1) };
  };
  const sibling = cursor(template, html, "../admins", "admins");
  const missing = cursor(template, html, 'load="admins"', "admins");
  const id = cursor(template, html, "route: admins", "admins");
  const root = cursor(source, pages, "router.load", "admins");
  const local = cursor(source, pages, "local.load", "admins");
  const other = cursor(source, pages, "other.load", "admins");
  const hover = async (at: typeof root) => connection.sendRequest(HoverRequest.type, at);
  const definition = async (at: typeof root) => connection.sendRequest(DefinitionRequest.type, at);
  const review = (at: typeof root, documentVersion = 1) => connection.sendRequest<NavigationContextResponse>(
    AureliaProtocolRequest.NavigationContext, { uri: at.textDocument.uri, documentVersion, position: at.position });
  try {
    await initialize(connection, child, getStderr, app.root);
    openDocument(connection, source, ext === "ts" ? "typescript" : "javascript", pages);
    openDocument(connection, template, "html", html);
    const result = await review(root);
    expect(result).toMatchObject({
      status: "review", uri: source, documentVersion: 1, text: "'admins'",
      rows: [{ owner: "Members", receiver: "IRouter", start: { component: "App" },
        outcome: { destination: { component: "Directory" } } }],
    });
    const target = pages.indexOf("'admins'");
    const range = { start: positionAt(pages, target), end: positionAt(pages, target + 8) };
    const call = await hover(root);
    expect(call?.range).toEqual(range);
    expect(decodeHover(call)).toContain("Directory");
    expect(decodeHover(call)).not.toMatch(/href/iu);
    expect(decodeHover(await hover(local))).toContain("AUR3401");
    expect(await review(local)).toMatchObject({ rows: [{ receiver: "IContextRouter", status: "failure" }] });
    for (const point of [other, cursor(source, pages, "router.load", "load"), { ...root, position: range.end }]) {
      expect(await hover(point)).toBeNull();
      expect(await review(point)).toMatchObject({ status: "not-at-route" });
    }
    await expect(connection.sendRequest(AureliaProtocolRequest.NavigationContext, {
      uri: source, position: root.position, documentVersion: 1, target: "redesign-2595",
    })).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    expect(await review({ ...root, position: { line: 999, character: 0 } })).toEqual({ status: "stale" });

    const first = await review(id);
    if (first.status !== "review") throw new Error(first.status);
    expect(first.rows).toMatchObject([{ start: { component: "Members" }, matched: { component: "Users" },
      ancestor: true, outcome: { destination: { component: "Admins" } } }]);
    const old = await hover(id);
    expect(decodeHover(old)).toMatch(/ID search starts in .Members.; ID found in .Users./u);
    const missed = decodeHover(await hover(missing));
    expect(missed).toContain("Path starts in `Members`");
    expect(missed).toContain("Error `AUR3401`: No fallback here. A leading ../ starts lookup in Users.");
    expect(missed).not.toContain("Check the starting context");
    expect(await definition(missing)).toBeNull();
    const [label, address] = ["../admins", "/users/admins"];
    const site = html.indexOf(label);
    const pathStart = pages.lastIndexOf("'admins'");
    const declaration = { start: positionAt(pages, pathStart), end: positionAt(pages, pathStart + 8) };
    expect(await review(sibling)).toMatchObject({ rows: [{
      status: "planned", start: { component: "Users" },
      outcome: { href: address, destination: { declaration: { uri: source, range: declaration,
        contentRevision: aureliaWorkspaceEditContentRevision(pages) } } },
    }] });
    expect(await definition(sibling)).toMatchObject([{ targetUri: source, targetSelectionRange: declaration }]);
    // The existing declaration mapper handles the name. The prefix used to
    // have no F12 answer even when lookup was uniquely resolved.
    const prefix = { ...sibling, position: positionAt(html, site + 1) };
    expect(await definition(prefix)).toMatchObject([{
      targetUri: source, targetSelectionRange: declaration,
      originSelectionRange: { start: positionAt(html, site), end: positionAt(html, site + label.length) },
    }]);

    // The local path still exists but no longer supplies this ID. The
    // application's implicit ID now wins; it is not the local sibling.
    changeDocument(connection, source, pages.replace("id: 'admins'", "id: 'staff-admins'"), 2);
    expect(await review(root)).toEqual({ status: "stale" });
    expect(await review(id)).toMatchObject({
      status: "review", evidenceKey: expect.not.stringMatching(first.evidenceKey),
      rows: [{ status: "planned", matched: { component: "App" }, outcome: { destination: { component: "Directory" } } }],
    });
    expect(decodeHover(await hover(id))).toContain("ID found in `App`");
    // Removing only the implicit root ID takes away the last ID match.
    // The template and both identically spelled paths remain untouched.
    app.save("app.ts", script.replace("path: 'admins'", "id: 'directory', path: 'admins'"));
    expect(await review(id)).toMatchObject({ rows: [{ status: "failure", failureCode: "AUR3405" }] });
    expect(await definition(id)).toBeNull();
    expect(decodeHover(await hover(id))).not.toContain("Dynamic route target");
    expect(decodeHover(await hover(sibling))).toContain(address);
    expect(await definition(sibling)).toMatchObject([{ targetUri: source }]);
    expect(await definition(prefix)).toMatchObject([{ targetUri: source }]);
    app.save("app.ts", script);
    changeDocument(connection, source, pages, 3);
    expect(await hover(id)).toEqual(old);
    expect(readFileSync(path.join(app.root, file), "utf8")).toBe(pages);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: template } });
    expect(await review(id)).toEqual({ status: "stale" });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    app.dispose();
  }
}, 120_000);
