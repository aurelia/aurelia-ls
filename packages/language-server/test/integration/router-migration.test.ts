import { existsSync, linkSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DefinitionRequest, ErrorCodes, HoverRequest } from "vscode-languageserver/node";
import { declarations, links } from "../../../semantic-runtime/test/support/router-review-app.js";
import {
  AureliaProtocolRequest, aureliaWorkspaceEditContentRevision,
  type RouterMigrationParams, type RouterMigrationResponse, type RouterMigrationEditParams, type RouterMigrationEditResponse,
  type RouterProjectsResponse, type RouterMigrationSitesResponse, type FrameworkReportResponse,
} from "../../src/protocol.js";
import {
  changeDocument, createFixture, decodeHover, fileUri, initialize, normalizedUriPath,
  openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const rc = "2.0.0-rc.2";
const target = "redesign-2595";
const newer = "redesign-2595-a46dfd2565";
const freeze = "freeze-5ca34bb1f0";
const candidate = "candidate-5e3888dfe6";
const html = '<!-- 🌿 --><a load="reports">duplicate</a>\r\n' + links;
const script = declarations
  .replace("@route({routes:[", `@customElement({name:'gate-page',template:'Gate'}) export class Gate { canLoad() { return 'reports'; } }
@route({routes:[
  {path:'gate',component:Gate}, {path:'actions',component:Actions},`)
  .replace("export class App {}", `export class App {
  router = resolve(Navigation);
  one() { return this.router.load('reports'); }
  two() { return this.router.load('reports'); }
  unsure(value: string) { return this.router.load(value); }
  foreign(receiver: any) { return receiver.load('reports'); }
}`)
  .replace("new Aurelia()", `import { resolve } from '@aurelia/kernel';
import { IRouter as Navigation } from '@aurelia/router';
import { Actions } from './calls.js';
new Aurelia()`);
const alternate = script.replace("id:'reports'", "id:'records'");
const calls = `import { resolve as inject } from '@aurelia/kernel';
import { IRouter as Navigation } from '@aurelia/router';
const cache = { load(value) { return value; } };
export class Actions {
  static $au = { type: 'custom-element', name: 'action-page', template: 'Actions' };
  router = inject(Navigation);
  bare() { const r = this.router; /* 🌱 */ return r.load('reports'); }
  local() { return cache.load('reports'); }
}`;
const config = '{"version":2}';
const installed = "node_modules/@aurelia/router/package.json";
// Use the pinned bootstrap's actual runtime entries. A declaration-only
// package cannot establish an imperative receiver, and arbitrary JS under
// an RC manifest must not establish a registered release.
const packages = new URL("../../../../aurelia/packages/", import.meta.url);
function distribution(name: string, file: string) {
  return readFileSync(new URL(name + "/" + file, packages), "utf8");
}

function manifest(name: string, version: string) {
  const pkg = JSON.parse(distribution(name, "package.json")) as { version: string };
  expect(pkg.version).toBe(rc);
  return JSON.stringify({ ...pkg, version });
}

// Only mutate disposable copies, never the linked packages.
function fixture(name: string, source: string) {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name, private: true, type: "module", dependencies: { "@aurelia/router": rc, "@aurelia/runtime-html": rc } }),
    "tsconfig.json": JSON.stringify({ compilerOptions: {
      target: "ES2022", module: "ESNext", moduleResolution: "Bundler", types: [], strict: true, skipLibCheck: true, allowJs: true, checkJs: true,
    }, include: ["src"] }),
    "aurelia.project.json": config,
    "src/typings.d.ts": "declare module '*.html' { const value:string; export default value; }",
    "src/app.ts": source,
    "src/app.html": "\uFEFF" + html,
    "src/calls.js": "\uFEFF" + calls,
  };
  for (const [module, types] of Object.entries({
    router: `export declare const RouterConfiguration: { customize(config: object): object };
export declare function route(config: unknown): ClassDecorator;
export interface IRouter { load(value: unknown): Promise<boolean>; }
export declare const IRouter: import('@aurelia/kernel').InterfaceSymbol<IRouter>;`,
    "runtime-html": `export declare class Aurelia {
  register(...args: unknown[]): this;
  app(input: unknown): this;
  start(): void;
}
export declare const StandardConfiguration: object;
export declare function customElement(value: unknown): ClassDecorator;`,
    "route-recognizer": "export {};",
    kernel: "export interface InterfaceSymbol<T> { $isInterface: boolean; } export declare function resolve<T>(key: InterfaceSymbol<T>): T;",
  })) {
    const prefix = `node_modules/@aurelia/${module}`;
    files[prefix + "/package.json"] = manifest(module, rc);
    files[prefix + "/dist/types/index.d.ts"] = types;
    for (const file of ["dist/esm/index.mjs", "dist/esm/index.dev.mjs", "dist/cjs/index.cjs", "dist/cjs/index.dev.cjs"]) {
      files[prefix + "/" + file] = distribution(module, file);
    }
  }
  return Object.entries(files).map(([file, value]) => [`${name}/${file}`, value]);
}

test("router rule comparisons retain deferred route factories even when no navigation sites exist", async () => {
  const lazy = "() => import('./later')";
  const code = declarations.replace("component:Archive", "component:" + lazy);
  const files = Object.fromEntries(fixture("app", code));
  delete files["app/src/calls.js"];
  files["app/src/app.html"] = "<au-viewport></au-viewport>";
  files["app/src/later.ts"] = "throw Error('do not run'); export class Later {}";
  const root = createFixture(files);
  const { connection, child, dispose, getStderr } = startServer(root);
  const uri = fileUri(root, "app/src/app.ts");
  const rules = async (compareTo: string, documentVersion = 1) => {
    const result = await connection.sendRequest<FrameworkReportResponse>(AureliaProtocolRequest.FrameworkReport, {
      uri, documentVersion, compareTo, presentation: "migration",
    });
    if (result.status !== "assessment") throw new Error(result.status);
    return result;
  };
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: [fileUri(root, "app")] });
    openDocument(connection, uri, "typescript", code);
    const keys = new Set<string>();
    for (const pin of [target, newer]) {
      const inventory = await connection.sendRequest<RouterMigrationSitesResponse>(AureliaProtocolRequest.RouterMigrationSites,
        { uri, documentVersion: 1, target: pin });
      if (inventory.status !== "review") throw new Error(inventory.status);
      expect(inventory.totals).toMatchObject({ sites: 0, rows: 0 });
      const result = await rules(pin);
      expect(result.scope).toBe("router-only");
      expect(result.proposed).toMatchObject({ profile: pin, revision: inventory.targetRevision });
      expect(result.rows.every(row => row.area === "routing")).toBe(true);
      expect(result.rows.find(row => row.rule === "router.lazy-factory")).toMatchObject({
        status: "changed", excerpt: lazy, before: expect.stringContaining("during route table setup"),
        after: expect.stringContaining("deferred until"), source: { uri, documentVersion: 1, range: {
          start: positionAt(code, code.indexOf(lazy)), end: positionAt(code, code.indexOf(lazy) + lazy.length),
        } },
      });
      keys.add(result.evidenceKey);
    }
    expect(keys.size).toBe(2);
    // Change only the selected implementation. The replacement must
    // neither run nor borrow the unchanged manifest's release identity.
    const entry = "dist/esm/index.mjs";
    const router = path.join(root, "app", path.dirname(installed), entry);
    writeFileSync(router, "import { writeFileSync } from 'node:fs'; writeFileSync('executed.txt', 'dependency ran');");
    const unrecognized = await rules(newer);
    expect(keys.has(unrecognized.evidenceKey)).toBe(false);
    expect(unrecognized.rows.some(row => row.rule === "router.lazy-factory" && row.status === "changed")).toBe(false);
    expect(unrecognized.coverage).toBe("open");
    writeFileSync(router, distribution("router", entry));
    expect((await rules(newer)).rows.some(row => row.rule === "router.lazy-factory" && row.status === "changed")).toBe(true);
    changeDocument(connection, uri, declarations, 2);
    const current = await rules(newer, 2);
    expect(keys.has(current.evidenceKey)).toBe(false);
    expect(current.rows.some(row => row.rule === "router.lazy-factory" && row.status === "changed")).toBe(false);
    expect(existsSync(path.join(root, "executed.txt"))).toBe(false);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("discovers trusted sibling anchors and binds a multi-page site index to the same placement and edit proofs", async () => {
  const files = Object.fromEntries([...fixture("one", script), ...fixture("two", alternate)]);
  delete files["two/aurelia.project.json"];
  const links = Array.from({ length: 60 }, (_, i) => `<a load="reports">#${i + 1}</a>`).join("\r\n") + "\n" + html;
  files["one/src/app.html"] = "\uFEFF" + links;
  const root = createFixture(files);
  const { connection, child, dispose, getStderr } = startServer(root);
  const origin = fileUri(root, "one/aurelia.project.json");
  const params = { uri: origin, documentVersion: 1, target: newer };
  const projects = () => connection.sendRequest<RouterProjectsResponse>(AureliaProtocolRequest.RouterProjects, {});
  const sites = (options = {}) => connection.sendRequest<RouterMigrationSitesResponse>(
    AureliaProtocolRequest.RouterMigrationSites, { ...params, ...options });
  const flat = (options = {}) => connection.sendRequest<RouterMigrationResponse>(
    AureliaProtocolRequest.RouterMigration, { ...params, ...options });
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: ["one", "two"].map(name => fileUri(root, name)) });
    openDocument(connection, origin, "jsonc", config);
    const catalog = await projects();
    expect(catalog.projects.map(row => row.projectKey).sort()).toEqual(["one", "two"]);
    expect(catalog.projects.find(row => row.projectKey === "one")?.anchor).toMatchObject({ uri: origin, documentVersion: 1 });
    const other = catalog.projects.find(row => row.projectKey === "two")!;
    expect(other.anchor, JSON.stringify(other)).not.toBeNull();
    const sibling = other.anchor!.uri;
    expect(normalizedUriPath(sibling)).toMatch(/two[\\/]src[\\/]/u);
    await expect(connection.sendRequest(AureliaProtocolRequest.RouterProjects, { uri: sibling }))
      .rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    for (const invalid of [{ projectKey: "two" }, { rowId: "foreign" }, { source: { filePath: "foreign" } }, { target: "ga" }]) {
      await expect(sites(invalid)).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    }

    const first = await sites();
    if (first.status !== "review") throw new Error(first.status);
    expect(first.rows.length).toBeLessThanOrEqual(50);
    expect(first.rows.length).toBeGreaterThan(0);
    expect(first.page.totalRows).toBe(first.totals.sites);
    expect(first.totals.sites).toBeGreaterThan(60);
    const { reviewKey } = first;
    const rows = [...first.rows];
    let cursor = first.page.nextCursor;
    expect(cursor).toBeTruthy();
    expect(await flat({ reviewKey, page: { cursor } })).toEqual({ status: "stale" });
    while (cursor) {
      const next = await sites({ reviewKey, page: { cursor } });
      if (next.status !== "review") throw new Error(next.status);
      expect(next.reviewKey).toBe(reviewKey);
      expect(next.rows.length).toBeGreaterThan(0);
      rows.push(...next.rows);
      expect(rows.length).toBeLessThanOrEqual(first.totals.sites);
      cursor = next.page.nextCursor;
    }
    expect(new Set(rows.map(row => row.siteId)).size).toBe(first.totals.sites);
    const duplicates = rows.filter(row => row.kind === "template" && row.text === 'load="reports"');
    expect(duplicates).toHaveLength(62);
    expect(new Set(duplicates.map(row => row.source?.range?.start.line)).size).toBe(62);
    expect(JSON.stringify(rows)).not.toContain("filePath");
    const { siteId, rowId } = duplicates[55]!;
    const detail = await flat({ reviewKey, siteId });
    expect(detail).toMatchObject({ status: "review", reviewKey, rows: [{ id: rowId, siteId }] });
    if (detail.status !== "review") throw new Error(detail.status);
    const check = { reviewKey, siteId, previousEvidenceKeys: [detail.evidenceKey] };
    expect(await flat(check)).toEqual({ status: "unchanged", evidenceKeys: [detail.evidenceKey], nextCursor: null });
    expect(await flat({ ...check, siteId: duplicates[56]!.siteId })).toEqual({ status: "stale" });
    await expect(sites(check)).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    const proposal = await connection.sendRequest<RouterMigrationEditResponse>(AureliaProtocolRequest.RouterMigrationEdit,
      { ...params, siteId, reviewKey, revision: first.revision });
    expect(proposal).toMatchObject({ status: "proposed", source: duplicates[55]!.source });
    expect(await sites({ reviewKey, target })).toEqual({ status: "stale" });
    const historical = await sites({ target });
    expect(historical).toMatchObject({ status: "review", target, targetRevision: expect.stringMatching(/^1f1641b78b/u) });

    const body = readFileSync(new URL(sibling), "utf8").replace(/^\uFEFF/u, "");
    openDocument(connection, sibling, sibling.endsWith(".html") ? "html" : "typescript", body);
    expect((await projects()).projects.find(row => row.projectKey === "two")?.key).not.toBe(other.key);
    expect(await sites({ uri: sibling, reviewKey })).toEqual({ status: "stale" });
    expect(await sites({ uri: sibling })).toMatchObject({ status: "review", projectKey: "two" });
    writeFileSync(path.join(root, "one/src/app.ts"), alternate);
    expect(await flat(check)).toEqual({ status: "stale" });
    expect(await sites({ reviewKey, page: { cursor: first.page.nextCursor } })).toEqual({ status: "stale" });
    expect(await flat({ reviewKey, siteId })).toEqual({ status: "stale" });
    expect(existsSync(path.join(root, "executed.txt"))).toBe(false);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test("replaying a preview edit requires the exact target and all current package inputs", async () => {
  const root = createFixture(Object.fromEntries(fixture("one", script)));
  const { connection, child, dispose, getStderr } = startServer(root);
  const uri = fileUri(root, "one/src/app.html");
  const settings = fileUri(root, "one/aurelia.project.json");
  async function capture(pin: typeof freeze | typeof candidate | typeof newer) {
    const inventory = await connection.sendRequest<RouterMigrationResponse>(AureliaProtocolRequest.RouterMigration, {
      uri, documentVersion: 1, target: pin, page: { size: 50 },
    });
    if (inventory.status !== "review") throw new Error(inventory.status);
    const rows = inventory.rows.filter(row => row.text === 'load="reports"');
    expect(rows).toHaveLength(2);
    expect(inventory.target).toBe(pin);
    return {
      uri, documentVersion: 1, target: pin,
      siteId: rows[0]!.siteId, revision: inventory.revision, reviewKey: inventory.reviewKey,
    };
  }
  const change = (params: RouterMigrationEditParams) =>
    connection.sendRequest<RouterMigrationEditResponse>(AureliaProtocolRequest.RouterMigrationEdit, params);
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: [fileUri(root, "one")] });
    openDocument(connection, uri, "html", html);
    const before = await capture(newer);
    const request = await capture(freeze);
    expect(request.reviewKey).not.toBe(before.reviewKey);
    expect(await change({ ...before, target: freeze })).toEqual({ status: "stale" });
    expect(await change({ ...request, target: newer })).toEqual({ status: "stale" });
    const proposal = await change(request);
    if (proposal.status !== "proposed") throw new Error(JSON.stringify(proposal));
    expect(proposal.targetRevision).toBe("5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d");
    expect(proposal).toMatchObject({
      target: freeze, newText: 'load="route: reports"',
      placements: [{ after: { destination: { component: "Report" } }, editedAfter: { destination: { component: "Archive" } } }],
    });
    const sibling = path.join(root, "one/node_modules/@aurelia/router/dist/esm/index.dev.mjs");
    expect(proposal.packageInputs?.map(file => path.normalize(file))).toContain(sibling);
    const prior = await change(before);
    if (prior.status !== "proposed") throw new Error(JSON.stringify(prior));
    expect(prior.newText).toBe(proposal.newText);
    expect(prior.proposalId).not.toBe(proposal.proposalId);
    expect(await change({ ...request, planKey: prior.planKey })).toEqual({ status: "stale" });
    const replay = { ...request, planKey: proposal.planKey };
    expect(await change(replay)).toEqual(proposal);
    const next = await capture(candidate);
    expect(next.reviewKey).not.toBe(request.reviewKey);
    expect(await change({ ...replay, target: candidate })).toEqual({ status: "stale" });
    expect(await change({ ...next, planKey: proposal.planKey })).toEqual({ status: "stale" });
    const updated = await change(next);
    if (updated.status !== "proposed") throw new Error(JSON.stringify(updated));
    expect(updated).toMatchObject({
      target: candidate, targetRevision: "5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48", newText: 'load="route: reports"',
      placements: [{ after: { destination: { component: "Report" } }, editedAfter: { destination: { component: "Archive" } } }],
    });
    expect(updated.proposalId).not.toBe(proposal.proposalId);
    expect(updated.packageInputs?.map(file => path.normalize(file))).toContain(sibling);
    expect(await change({ ...request, planKey: updated.planKey })).toEqual({ status: "stale" });
    const updatedReplay = { ...next, planKey: updated.planKey };
    expect(await change(updatedReplay)).toEqual(updated);
    const contents = readFileSync(sibling);
    writeFileSync(sibling, Buffer.concat([contents, Buffer.from("\n/* replaced */")]));
    expect(await change(replay)).toEqual({ status: "stale" });
    expect(await change(updatedReplay)).toEqual({ status: "stale" });
    expect((await change(await capture(candidate))).status).toBe("refused");
    expect((await change(await capture(freeze))).status).toBe("refused");
    writeFileSync(sibling, contents);
    expect((await change(await capture(freeze))).status).toBe("proposed");
    openDocument(connection, settings, "jsonc", JSON.stringify({ version: 2, frameworkProfile: freeze }));
    expect(await change(replay)).toEqual({ status: "stale" });
    expect((await change(await capture(candidate))).status).toBe("refused");
    expect((await change(await capture(freeze))).status).toBe("refused");
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: settings } });
    expect((await change(await capture(freeze))).status).toBe("proposed");
    expect((await change(await capture(candidate))).status).toBe("proposed");
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("proposes only a selected router site and rechecks untouched inputs before authorizing that exact edit", async () => {
  const root = createFixture(Object.fromEntries([...fixture("one", script), ...fixture("two", alternate)]));
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(root);
  const settings = fileUri(root, "one/aurelia.project.json");
  const template = fileUri(root, "one/src/app.html");
  const sibling = fileUri(root, "two/src/app.html");
  const owner = fileUri(root, "one/src/app.ts");
  const load = (uri = settings, documentVersion = 1) =>
    connection.sendRequest<RouterMigrationResponse>(AureliaProtocolRequest.RouterMigration, {
      uri, documentVersion, target: newer, page: { size: 50 },
    });
  const request = (params: unknown) =>
    connection.sendRequest<RouterMigrationEditResponse>(AureliaProtocolRequest.RouterMigrationEdit, params);
  const select = async (uri = settings, documentVersion = 1) => {
    const inventory = await load(uri, documentVersion);
    if (inventory.status !== "review") throw new Error(inventory.status);
    const selectSite = (siteId: string): RouterMigrationEditParams => ({
      uri, documentVersion, target: newer, reviewKey: inventory.reviewKey, revision: inventory.revision, siteId,
    });
    const duplicate = inventory.rows.filter(row => row.text === 'load="reports"');
    expect(duplicate).toHaveLength(2);
    return { selectSite, rows: inventory.rows, first: selectSite(duplicate[0]!.siteId), second: selectSite(duplicate[1]!.siteId) };
  };
  const proposal = async (params: RouterMigrationEditParams) => {
    const result = await request(params);
    if (result.status !== "proposed") throw new Error(JSON.stringify(result) + "\n" + getStderr().slice(-800));
    return result;
  };
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: ["one", "two"].map(name => fileUri(root, name)) });
    openDocument(connection, settings, "jsonc", config);
    openDocument(connection, sibling, "html", html);
    const sites = await select();
    const plan = await proposal(sites.first);
    expect(plan.placements[0]?.after).toMatchObject({
      previousHref: { component: "Report", declaration: null },
      previousAddress: { component: "Archive", declaration: null },
    });
    expect(JSON.stringify(plan.placements)).not.toContain("filePath");
    const replay = { ...sites.first, planKey: plan.planKey };
    expect(await request(replay)).toEqual(plan);
    expect(plan).toMatchObject({
      oldText: 'load="reports"', newText: 'load="route: reports"',
      source: { uri: template, documentVersion: null, range: { start: positionAt(html, html.indexOf("load=")) } },
      workspaceEdit: {
        documentChanges: [{ textDocument: { uri: template, version: null },
          edits: [{ range: plan.source.range, newText: plan.newText }] }],
        aureliaWorkspaceEditTransaction: { documents: [{
          uri: template, version: null, contentRevision: aureliaWorkspaceEditContentRevision("\uFEFF" + html),
        }] },
      },
      placements: [{ before: { destination: { component: "Archive" } },
        after: { destination: { component: "Report" } }, editedAfter: { destination: { component: "Archive" } } }],
    });
    expect(JSON.stringify(plan)).not.toContain("filePath");
    const stale = { status: "stale" };
    for (const invalid of [{ target }, { target: undefined }, { siteId: "" }, { revision: "" }, { planKey: null },
      { reviewKey: "" }, { status: "changed" }, { projectKey: "two" }, { oldText: "reports" }, { newText: "foreign" }]) {
      await expect(request({ ...sites.first, ...invalid })).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    }
    expect(await request({ ...replay, uri: sibling })).toEqual(stale);
    expect(await request({ ...replay, siteId: sites.second.siteId })).toEqual(stale);
    const other = await proposal(sites.second);
    expect(other.planKey).not.toBe(replay.planKey);
    expect(other.source.range?.start.line).toBe(1);
    const foreign = sites.rows.find(row => row.status === "not-ours")!;
    const refusal = await request(sites.selectSite(foreign.siteId));
    expect(refusal.status).toBe("refused");
    expect(refusal).not.toHaveProperty("workspaceEdit");
    expect(readFileSync(path.join(root, "one/src/app.html"), "utf8")).toBe("\uFEFF" + html);

    const duplicatePath = path.join(root, "another-name");
    linkSync(path.join(root, "one/src/app.html"), duplicatePath);
    const linked = await request(sites.first);
    expect(linked).toMatchObject({
      status: "refused", reason: expect.stringMatching(/hard links/u), preserves: [], tradeoffs: [],
      placements: [{ editedAfter: null, editedBefore: null, editedLegacy: null }],
    });
    expect(linked).not.toHaveProperty("workspaceEdit");
    expect(await request(replay)).toEqual(stale);
    unlinkSync(duplicatePath);
    const js = fileUri(root, "one/src/calls.js");
    const action = sites.rows.find(row => row.status === "changed" && row.source?.uri === js)!;
    const call = await proposal(sites.selectSite(action.siteId));
    expect(call).toMatchObject({
      oldText: "'reports'", newText: "{ component: 'reports' }",
      source: { uri: js, documentVersion: null, range: { start: positionAt(calls, calls.indexOf("'reports'")) } },
    });

    // Neither of these saved dependency changes is delivered through didChangeWatchedFiles.
    const routes = path.join(root, "one/src/app.ts");
    writeFileSync(routes, alternate);
    expect(await request(replay)).toEqual(stale);
    writeFileSync(routes, script);
    const restored = await select();
    const again = await proposal(restored.first);
    const manifestFile = path.join(root, "one", installed);
    writeFileSync(manifestFile, manifest("router", "9.0.0"));
    expect(await request({ ...restored.first, planKey: again.planKey })).toEqual(stale);
    writeFileSync(manifestFile, manifest("router", rc));

    changeDocument(connection, settings, '{"version":2,"frameworkProfile":"master"}', 2);
    const invalid = await select(settings, 2);
    expect(await request(invalid.first)).toMatchObject({
      status: "refused", reason: expect.stringContaining("aurelia.project.json"),
    });
    changeDocument(connection, settings, config, 3);
    openDocument(connection, template, "html", html);
    const dirty = "<!-- 🌿 live -->" + html;
    changeDocument(connection, template, dirty, 2);
    const buffer = await select(template, 2);
    const live = await proposal(buffer.first);
    expect(live.source).toMatchObject({ documentVersion: 2, range: { start: positionAt(dirty, dirty.indexOf("load=")) } });
    const current = { ...buffer.first, planKey: live.planKey };
    expect(await request(current)).toEqual(live);
    openDocument(connection, owner, "typescript", script);
    changeDocument(connection, owner, script.replace(",RouterConfiguration)", ")"), 2);
    expect(await request(current)).toEqual(stale);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: owner } });
    const recovered = await select(template, 2);
    const recoveredPlan = await proposal(recovered.first);
    expect(recoveredPlan.newText).toBe(plan.newText);
    changeDocument(connection, template, dirty.replace(live.oldText, live.newText), 3);
    expect(await request({ ...recovered.first, planKey: recoveredPlan.planKey })).toEqual(stale);
    const fresh = await load(template, 3);
    if (fresh.status !== "review") throw new Error(fresh.status);
    expect(fresh.rows.filter(row => row.text === live.oldText)).toHaveLength(1);
    expect(await pullDiagnostics(template, 30_000)).toEqual([]);
    expect(existsSync(path.join(root, "executed.txt"))).toBe(false);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test("router migration pages follow the selected app, closed JS and TS sites, dirty buffers and dependency-only replacements", async () => {
  const root = createFixture(Object.fromEntries([...fixture("one", script), ...fixture("two", alternate)]));
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(root);
  const template = fileUri(root, "one/src/app.html");
  const other = fileUri(root, "two/src/app.html");
  const app = fileUri(root, "one/src/app.ts");
  const js = fileUri(root, "one/src/calls.js");
  const settings = fileUri(root, "one/aurelia.project.json");
  const send = (params: unknown) =>
    connection.sendRequest<RouterMigrationResponse>(AureliaProtocolRequest.RouterMigration, params);
  const request = (options: Partial<RouterMigrationParams> = {}) =>
    send({ uri: template, documentVersion: 1, target, ...options });
  const review = async (options: Partial<RouterMigrationParams> = {}) => {
    const response = await request(options);
    if (response.status !== "review") throw new Error(`${JSON.stringify(options)} → ${response.status}\n${getStderr().slice(-2000)}`);
    return response;
  };
  const close = (uri: string) => connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
  const cursor = { textDocument: { uri: template }, position: positionAt(html, html.indexOf("reports") + 2) };
  const ordinary = async () => ({
    hover: decodeHover(await connection.sendRequest(HoverRequest.type, cursor)),
    definition: await connection.sendRequest(DefinitionRequest.type, cursor),
    problems: await pullDiagnostics(template, 30_000),
  });
  const stale = { status: "stale" };
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: ["one", "two"].map(name => fileUri(root, name)) });
    openDocument(connection, template, "html", html);
    openDocument(connection, other, "html", html);
    const before = await ordinary();
    expect(before.hover).toContain("`reports` → `Archive` · Active: RC.2");
    expect(before.hover).toContain("matched by ID");
    expect(before.definition).toHaveLength(1);
    expect(before.problems).toEqual([]);
    await expect(send({ uri: template, documentVersion: 1 })).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    for (const invalid of [{ target: "master-af62886741" }, { kind: "call" }, { status: "safe" },
      { page: { size: -1 } }, { page: { cursor: "x".repeat(513) } }, { rowId: "x".repeat(129) }]) {
      await expect(send({ uri: template, documentVersion: 1, target, ...invalid })).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    }
    expect(await request({ documentVersion: 0 })).toEqual(stale);
    expect(await request({ uri: fileUri(path.dirname(root), "other.ts") })).toEqual({ status: "unowned" });

    const all = await review();
    expect(all).toMatchObject({ projectKey: "one", activeProfile: "installed", target, targetRevision: expect.stringMatching(/^1f1641b78b/) });
    expect(all.page.exhausted).toBe(true);
    expect(all.totals).toEqual(all.selected);
    expect(all.pageCounts).toEqual(all.totals);
    expect(all.manualChecks.length).toBeGreaterThan(0);
    expect(all.rows.every(row => !row.source || normalizedUriPath(row.source.uri).includes("one"))).toBe(true);
    const { rows, reviewKey } = all;
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
    const repeated = rows.filter(row => row.kind === "template" && row.before?.destination?.component === "Archive"
      && row.after?.destination?.component === "Report");
    expect(repeated, JSON.stringify(rows.map(item => [item.kind, item.text, item.status, item.reason]))).toHaveLength(2);
    expect(repeated.map(row => row.source?.range?.start.line)).toEqual([0, 1]);
    expect(repeated[0]).toMatchObject({ status: "changed", installedVersion: rc, activeProfile: rc,
      source: { documentVersion: 1 }, before: { href: "/reports" }, after: { href: "/reports" } });
    const firstLink = repeated[0]!;
    expect(firstLink.before).toMatchObject({ href: "/reports", address: "/archive" });
    expect(firstLink.before).not.toHaveProperty("previousAddress");
    expect(firstLink.after).toMatchObject({
      previousHref: { component: "Report", declaration: { uri: app } },
      previousAddress: { component: "Archive", declaration: { uri: app } },
    });
    expect(firstLink.after?.saved).toEqual(firstLink.after?.previousHref);
    expect(firstLink.legacy?.previousHref?.component).toBe("Archive");
    expect(firstLink.after?.previousHref?.declaration?.range).not.toEqual(firstLink.after?.previousAddress?.declaration?.range);
    expect(JSON.stringify(all)).not.toContain("filePath");
    expect(rows.some(row => row.kind === "guard" && row.operation === "canLoad")).toBe(true);
    expect(rows.some(row => row.status === "gap")).toBe(true);
    expect(rows.some(row => row.status === "unknown")).toBe(true);
    expect(rows.some(row => row.status === "not-ours")).toBe(true);
    expect(rows.some(row => row.status === "unchanged")).toBe(true);
    const changes = await review({ status: "changed", kind: "imperative", reviewKey });
    expect(changes.totals).toEqual(all.totals);
    expect(changes.coverage).toBe("open");
    expect(changes.rows.filter(row => row.source && normalizedUriPath(row.source.uri) === normalizedUriPath(app))).toHaveLength(2);
    const call = changes.rows.find(row => row.source && normalizedUriPath(row.source.uri) === normalizedUriPath(js))!;
    const start = calls.indexOf("'reports'");
    expect(call).toMatchObject({
      text: "'reports'", source: { documentVersion: null, contentRevision: aureliaWorkspaceEditContentRevision(calls),
        range: { start: positionAt(calls, start), end: positionAt(calls, start + 9) } },
      before: { destination: { component: "Archive" } }, after: { destination: { component: "Report" } },
    });
    expect((await review({ rowId: call.id, reviewKey })).rows).toEqual([call]);
    expect((await review({ currentFile: true, reviewKey })).rows.every(row => row.kind === "template")).toBe(true);
    const first = await review({ page: { size: 1 }, reviewKey });
    expect(first.rows).toEqual(rows.slice(0, 1));
    expect((await review({ page: { size: 0 } })).rows).toEqual([]);
    expect((await review({ page: { size: 500 } })).page.size).toBeLessThanOrEqual(50);
    const page = { size: 2, cursor: first.page.nextCursor };
    expect(page.cursor).toBeTruthy();
    expect((await review({ page, reviewKey })).rows).toEqual(rows.slice(1, 3));
    expect(await request({ page, status: "changed" })).toEqual(stale);
    expect(await request({ page, uri: other })).toEqual(stale);
    expect(await request({ uri: other, rowId: call.id })).toEqual(stale);
    const updated = await review({ target: newer });
    expect(updated.targetRevision).toMatch(/^a46dfd2565/);
    expect(updated.reviewKey).not.toBe(reviewKey);
    expect(await request({ target: newer, reviewKey })).toEqual(stale);
    expect(await request({ target: newer, page })).toEqual(stale);
    expect(await request({ target: newer, rowId: call.id })).toEqual(stale);
    expect(updated.rows.some(row => row.kind === "imperative" && row.status === "changed")).toBe(true);
    const sibling = await review({ uri: other });
    expect(sibling.projectKey).toBe("two");
    expect((await review({ reviewKey })).evidenceKey).toBe(all.evidenceKey);
    expect(await ordinary()).toEqual(before);

    // Registration and route changes outside the selected page, without watcher notifications.
    const route = path.join(root, "one/src/app.ts");
    writeFileSync(route, alternate);
    expect(await request({ page })).toEqual(stale);
    expect(await request({ reviewKey })).toEqual(stale);
    expect(await request({ rowId: call.id })).toEqual(stale);
    const moved = await review();
    expect(moved.rows.some(row => row.before?.destination?.component === "Archive" && row.after?.destination?.component === "Report")).toBe(false);
    expect((await review({ uri: other })).rows).toEqual(sibling.rows);
    writeFileSync(route, script);
    const restored = await review();
    expect(restored.rows).toEqual(rows);
    writeFileSync(path.join(root, "one", installed), manifest("router", "9.0.0"));
    expect(await request({ reviewKey: restored.reviewKey })).toEqual(stale);
    const unverified = await review();
    expect(unverified.totals.unknown + unverified.totals.gap).toBeGreaterThan(0);
    expect(unverified.totals.changed).toBe(0);
    writeFileSync(path.join(root, "one", installed), manifest("router", rc));

    openDocument(connection, app, "typescript", script);
    const opened = await review({ uri: app });
    changeDocument(connection, app, script.replace(",RouterConfiguration)", ")"), 2);
    expect(await request({ reviewKey: opened.reviewKey, uri: app, documentVersion: 2 })).toEqual(stale);
    expect((await review()).totals.changed).toBe(0);
    await close(app);

    openDocument(connection, js, "javascript", calls);
    const warm = await review();
    changeDocument(connection, js, calls.replace("r.load('reports')", "r.load('archive')"), 2);
    expect(await request({ reviewKey: warm.reviewKey })).toEqual(stale);
    const dirty = await review({ uri: js, documentVersion: 2, currentFile: true });
    expect(dirty.rows.some(row => row.status === "unchanged" && row.source?.documentVersion === 2)).toBe(true);
    await close(js);
    expect((await review()).rows).toEqual(rows);

    openDocument(connection, settings, "jsonc", config);
    changeDocument(connection, settings, JSON.stringify({ version: 2, frameworkProfile: target }), 2);
    const already = await review({ uri: settings, documentVersion: 2 });
    expect(already.activeProfile).toBe(target);
    expect(already.coverage).toBe("open");
    expect(already.manualChecks.join(" ")).toContain("already active");
    await close(settings);
    expect((await review()).rows).toEqual(rows);
    expect(await ordinary()).toEqual(before);

    // Same captured disabled href; only the corrected pin preserves the literal attribute.
    openDocument(connection, app, "typescript", script);
    changeDocument(connection, app, script.replace(",RouterConfiguration)",
      ",RouterConfiguration.customize({useHref:false,basePath:'/app/',useUrlFragmentHash:true}))"), 2);
    changeDocument(connection, template, '<a href="reports">native</a>\n' + html, 2);
    const disabled = { documentVersion: 2, kind: "template" as const };
    const historical = await review(disabled);
    const corrected = await review({ ...disabled, target: newer });
    const href = (result: typeof corrected) => result.rows.find(row => row.source?.range?.start.line === 0);
    expect(href(historical)).toMatchObject({ status: "unchanged", after: { href: "/app/#/reports", destination: null } });
    expect(href(corrected)).toMatchObject({
      status: "changed", before: { href: "/app/#/reports" }, after: { href: "reports", destination: null },
    });
    expect(corrected.rows.some(row => row.before?.destination?.component === "Archive"
      && row.after?.destination?.component === "Report")).toBe(true);
    expect(readFileSync(path.join(root, "one/src/calls.js"), "utf8")).toBe("\uFEFF" + calls);
    expect(existsSync(path.join(root, "executed.txt"))).toBe(false);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
