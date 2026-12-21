import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import {
  DefinitionRequest, ErrorCodes, HoverRequest, type CompletionList, type LocationLink,
} from "vscode-languageserver/node";
import {
  AureliaProtocolRequest, aureliaWorkspaceEditContentRevision, type FrameworkReportParams,
  type FrameworkReportResponse,
} from "../../src/protocol.js";
import {
  changeDocument, createFixture, decodeHover, fileUri, initialize, normalizedUriPath, openDocument,
  positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const rc1 = "2.0.0-rc.1";
const rc2 = "2.0.0-rc.2";
const preview = "master-af62886741";
const freeze = "freeze-5ca34bb1f0";
const frozenSource = "5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d";
const candidate = "candidate-5e3888dfe6";
const candidateSource = "5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48";
const config = '{"version":2}';
const development = JSON.stringify({ version: 2, frameworkProfile: preview });
const html = [
  '<!-- 🌿 --><let order_id.bind="message" plain-name.bind="message"></let>',
  '<p>${order_id} / ${orderId} / ${plainName}</p>',
  '<p if.bind="first">1</p><p else if.bind="second">2</p><p else>3</p>',
].join("\r\n");
const main = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({name:'app-root', template})
export class App { message = 'hello'; first = false; second = false; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
const compiler = "@aurelia/template-compiler";
const runtime = "@aurelia/runtime-html";
const nested = `node_modules/${runtime}/node_modules/${compiler}`;
function manifest(name: string, version: string, implementation?: string) {
  return JSON.stringify({
    name, version, type: "module", exports: { ".": { types: "./index.d.ts", default: implementation } },
    dependencies: name === runtime ? { [compiler]: ">=2.0.0-rc.0" } : {},
  });
}

// Simulated versions are declaration-only. A later test supplies implementation
// text separately: an arbitrary JS file must not masquerade as an RC build.
function fixture(name: string, version: string) {
  return Object.entries({
    "src/app.html": "\uFEFF" + html,
    "src/app.ts": main,
    "src/typings.d.ts": "declare module '*.html' { const value:string; export default value; }",
    "aurelia.project.json": config,
    "package.json": JSON.stringify({ name, private: true, type: "module", dependencies: { [runtime]: version } }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", types: [], strict: true, skipLibCheck: true },
      include: ["src"],
    }),
    [`node_modules/${runtime}/package.json`]: manifest(runtime, version),
    [`node_modules/${runtime}/index.d.ts`]: [
      "export declare class Aurelia { register(...args: unknown[]): this; app(input: unknown): this; start(): void; }",
      "export declare const StandardConfiguration: unknown;",
      "export declare function customElement(options: unknown): (value: any, context?: any) => void;",
    ].join("\n"),
    [`${nested}/package.json`]: manifest(compiler, version),
    [`${nested}/index.d.ts`]: "export {};",
  }).map(([file, value]) => [`${name}/${file}`, value]);
}

test("framework review follows the exact project, captured buffers and nested compiler without changing live answers", async () => {
  const root = createFixture(Object.fromEntries([...fixture("old", rc1), ...fixture("new", rc2)]));
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(root);
  const old = fileUri(root, "old/src/app.ts");
  const script = fileUri(root, "new/src/app.ts");
  const template = fileUri(root, "new/src/app.html");
  const settings = fileUri(root, "new/aurelia.project.json");
  const installed = path.join(root, "new", nested, "package.json");
  const request = (uri: string, compareTo?: string, documentVersion = 1) =>
    connection.sendRequest<FrameworkReportResponse>(AureliaProtocolRequest.FrameworkReport, { uri, documentVersion, compareTo });
  const migration = async (uri: string, compareTo?: string, documentVersion = 1) => {
    const result = await connection.sendRequest<FrameworkReportResponse>(AureliaProtocolRequest.FrameworkReport, {
      presentation: "migration", uri, documentVersion, compareTo,
    });
    if (result.status !== "assessment") throw new Error(result.status);
    return result;
  };
  const review = async (uri: string, compareTo?: FrameworkReportParams["compareTo"], version = 1) => {
    const response = await request(uri, compareTo ?? undefined, version).catch(error => {
      throw new Error(`Framework review of ${uri}@${version} against ${compareTo ?? "active"} failed: ${error}\n${getStderr().slice(-6000)}`, { cause: error });
    });
    if (response.status !== "review") throw new Error(`Framework review failed: ${JSON.stringify(response)}`);
    return response;
  };
  const close = (uri: string) => connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
  const diagnostics = async () => (await pullDiagnostics(template, 30_000))
    .map(({ code, range, message }) => ({ code, range, message }));
  const cursor = (local: string) => ({
    textDocument: { uri: template }, position: positionAt(html, html.indexOf(local + "}") + 2),
  });
  const hover = async () => decodeHover(await connection.sendRequest(HoverRequest.type, cursor("order_id")));
  const localTools = async (local: string) => {
    const position = cursor(local);
    const completions = await connection.sendRequest<CompletionList>("textDocument/completion", position);
    const links = await connection.sendRequest(DefinitionRequest.type, position) as LocationLink[];
    return {
      completions: completions.items.map(row => row.label).filter(label => label.startsWith("order")),
      definitions: links?.map(link => ({ uri: normalizedUriPath(link.targetUri), range: link.targetSelectionRange })),
    };
  };
  try {
    await initialize(connection, child, getStderr, root, {
      projectRootHintUris: ["old", "new"].map(name => fileUri(root, name)),
    });
    openDocument(connection, old, "typescript", main);
    openDocument(connection, script, "typescript", main);
    expect(await request(script, undefined, 0)).toEqual({ status: "stale" });
    expect(await request(script + "#alternate")).toEqual({ status: "unowned" });
    expect(await request("untitled:app.html")).toEqual({ status: "unowned" });
    expect(await request(fileUri(path.dirname(root), "other.ts"))).toEqual({ status: "unowned" });
    await expect(request(script, "master")).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });

    const first = await review(old, rc2);
    expect(first.projectKey).toBe("old");
    expect(first.active.profile).toBe("installed");
    expect(first.active.packages).toContainEqual(expect.objectContaining({ name: compiler, version: rc1 }));
    expect(first.active.packages.find(row => row.name === compiler)).toMatchObject({
      runtimeFile: null, build: { state: "unavailable", matches: [] },
    });
    expect(first.installed.unverified).toBeGreaterThan(0);
    // Both names use the same rule and importer. Only the underscored
    // one depends on which compiler a real build would load.
    expect(first.active.observations.find(row => row.excerpt === "order_id")?.unverifiedTarget).toBe(true);
    expect(first.active.observations.find(row => row.excerpt === "plain-name")).not.toHaveProperty("unverifiedTarget");
    expect(first.changes).toContainEqual(expect.objectContaining({
      rule: "let-underscores", before: expect.stringContaining("orderId"), after: expect.stringContaining("order_id"),
    }));
    expect(first.unchanged).toContainEqual(expect.objectContaining({ excerpt: "plain-name", value: "plainName" }));
    expect(first.targets.map(target => target.profile)).toEqual(expect.arrayContaining([
      "installed", "2.0.0-rc.0", rc1, rc2, preview, "redesign-2595",
    ]));
    expect(first.targets.filter(t => t.routerOnly).map(t => t.profile).sort())
      .toEqual(["redesign-2595", "redesign-2595-a46dfd2565"]);
    await expect(migration(old)).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    const forward = await migration(old, rc2);
    expect(forward.installed).toEqual(first.installed);
    expect(first.installed.versions).toEqual([rc1]);
    expect(forward.scope).toBe("framework");
    for (const pin of ["redesign-2595", "redesign-2595-a46dfd2565"]) {
      const rules = await migration(old, pin);
      expect(rules.scope).toBe("router-only");
      expect(rules.rows.every(row => row.area === "routing")).toBe(true);
      expect(rules.rows.some(row => row.rule === "let-underscores")).toBe(false);
    }
    expect(forward.activeKey).toBe(first.activeKey);
    expect(forward.active).not.toHaveProperty("observations");
    expect(forward.rows).toContainEqual(expect.objectContaining({
      excerpt: "order_id", status: "changed", rule: "let-underscores", area: "templates", unverifiedTarget: true,
      before: expect.stringContaining("orderId"), after: expect.stringContaining("order_id"),
      source: first.changes.find(row => row.rule === "let-underscores")?.source,
    }));
    expect(forward.rows).toContainEqual(expect.objectContaining({ excerpt: "plain-name", status: "unchanged" }));
    expect(forward.rows.find(row => row.excerpt === "plain-name")).not.toHaveProperty("unverifiedTarget");
    expect(forward.counts.changed).toBeGreaterThan(0);
    expect(forward.counts.unchanged).toBeGreaterThan(0);
    expect(JSON.stringify(forward.rows)).not.toContain("filePath");
    expect((await migration(old, rc2)).evidenceKey).toBe(forward.evidenceKey);

    const other = await review(script);
    expect(other.projectKey).toBe("new");
    expect(other.active.packages).toContainEqual(expect.objectContaining({ name: compiler, version: rc2, manifest: installed }));
    expect(other.proposed).toBeNull();
    const site = other.active.observations.find(row => row.excerpt === "order_id")!;
    expect(site).toMatchObject({
      state: "known", value: "order_id",
      source: { documentVersion: null, contentRevision: aureliaWorkspaceEditContentRevision(html),
        range: { start: positionAt(html, html.indexOf("order_id")), end: positionAt(html, html.indexOf("order_id") + 8) } },
    });
    expect(normalizedUriPath(site.source!.uri)).toBe(normalizedUriPath(template));
    openDocument(connection, template, "html", html);
    const before = await diagnostics();
    expect(before.some(row => row.range.start.line === 1 && row.range.start.character === html.split("\r\n")[1]!.indexOf("orderId"))).toBe(true);
    const ordinary = await hover();
    expect(ordinary).toContain("selected <let> rule uses 'order_id'");
    expect(ordinary).toContain("another build could use 'orderId'");
    const live = await localTools("order_id");
    expect(live.completions).toEqual(["order_id"]);
    expect(live.definitions ?? []).toEqual([]);
    const stable = await localTools("plainName");
    expect(stable.definitions).toEqual([{
      uri: normalizedUriPath(template),
      range: { start: positionAt(html, html.indexOf("plain-name")), end: positionAt(html, html.indexOf("plain-name") + 10) },
    }]);
    const hypothetical = await review(template, rc1);
    expect(hypothetical.changes.some(row => row.rule === "let-underscores")).toBe(true);
    expect(await localTools("order_id")).toEqual(live);
    const proposal = await review(template, preview);
    expect(proposal.active.profile).toBe("installed");
    expect(proposal.proposed).toMatchObject({ profile: preview, revision: expect.stringMatching(/^af62886741/) });
    expect(proposal.changes.some(row => row.rule === "linked-else")).toBe(true);
    const master = await migration(template, preview);
    expect(master.rows.some(row => row.rule === "linked-else" && row.status === "changed")).toBe(true);
    expect((await review(template, preview)).evidenceKey).toBe(proposal.evidenceKey);
    expect(await diagnostics()).toEqual(before);
    expect(await hover()).toBe(ordinary);

    openDocument(connection, settings, "jsonc", config);
    changeDocument(connection, settings, development, 2);
    const back = await review(settings, "installed", 2);
    const reverse = await migration(settings, "installed", 2);
    expect(reverse.active.profile).toBe(preview);
    expect(reverse.rows.find(row => row.rule === "linked-else")?.before)
      .toEqual(master.rows.find(row => row.rule === "linked-else")?.after);
    expect(back.active).toMatchObject({ profile: preview, revision: proposal.proposed?.revision });
    expect(back.proposed?.profile).toBe("installed");
    expect(back.configuration?.source?.documentVersion).toBe(2);
    expect(back.changes.find(row => row.rule === "linked-else")?.before)
      .toBe(proposal.changes.find(row => row.rule === "linked-else")?.after);
    expect((await review(script)).active.profile).toBe(preview);
    expect((await review(old)).active.profile).toBe("installed");
    expect(await diagnostics()).not.toEqual(before);
    changeDocument(connection, settings, '{"version":2,"frameworkProfile":"master"}', 3);
    const invalid = await review(script);
    expect(invalid.configuration?.diagnosticCount).toBeGreaterThan(0);
    expect(invalid.active.profile).toBe("installed");
    changeDocument(connection, settings, development, 4);
    await close(settings);
    expect(readFileSync(path.join(root, "new/aurelia.project.json"), "utf8")).toBe(config);
    expect((await review(template)).active.profile).toBe("installed");
    expect(await diagnostics()).toEqual(before);

    const edited = html.replace("order_id.bind", "other_key.bind");
    changeDocument(connection, template, edited, 2);
    const dirty = await review(script, rc1);
    expect(dirty.changes).toContainEqual(expect.objectContaining({
      excerpt: "other_key", source: expect.objectContaining({ documentVersion: 2 }),
    }));
    expect(dirty.changes.every(row => row.excerpt !== "order_id")).toBe(true);
    const draft = await migration(script, rc1);
    expect(draft.rows).toContainEqual(expect.objectContaining({
      excerpt: "other_key", status: "changed", source: expect.objectContaining({ documentVersion: 2 }),
    }));
    await close(template);
    expect((await review(script)).active.observations).toContainEqual(site);
    const restored = await migration(script, rc1);
    expect(restored.evidenceKey).not.toBe(draft.evidenceKey);
    expect(restored.rows.some(row => row.excerpt === "other_key")).toBe(false);
    // No watched-file notification and no authored edit. Re-read the exact nested edge, then reverse.
    writeFileSync(installed, manifest(compiler, rc1));
    const replacement = await review(script);
    const replaced = await migration(script, rc1);
    expect(replacement.installed.versions).toEqual([rc1, rc2]);
    expect(replaced.installed).toEqual(replacement.installed);
    expect(replaced.evidenceKey).not.toBe(restored.evidenceKey);
    expect(replacement.evidenceKey).not.toBe(other.evidenceKey);
    expect(replacement.active.observations).toContainEqual(expect.objectContaining({ excerpt: "order_id", value: "orderId" }));
    openDocument(connection, template, "html", html);
    expect(await localTools("orderId")).toEqual({ ...live, completions: ["orderId"] });
    expect((await diagnostics()).some(row => row.range.start.line === 1
      && row.range.start.character === html.split("\r\n")[1]!.indexOf("order_id"))).toBe(true);
    writeFileSync(installed, manifest(compiler, "9.0.0"));
    const unknown = await review(script, rc2);
    const unresolved = await migration(script, rc2);
    expect(unresolved.coverage).toBe("open");
    expect(unresolved.rows).toContainEqual(expect.objectContaining({ excerpt: "order_id", status: "unknown" }));
    expect(unknown.active.observations).toContainEqual(expect.objectContaining({ excerpt: "order_id", state: "unknown" }));
    expect(unknown.changes.every(row => row.rule !== "let-underscores")).toBe(true);
    writeFileSync(installed, manifest(compiler, rc2));
    expect(await localTools("order_id")).toEqual(live);
    await close(template);
    expect((await review(script)).active).toEqual(other.active);

    // Keep the installed version, author, source and paths constant. Changing
    // only the requesting package is significant, even with no watcher event.
    const owner = path.join(root, "new/node_modules", runtime, "package.json");
    const original = readFileSync(owner, "utf8");
    const changedRequest = JSON.parse(original);
    changedRequest.dependencies[compiler] = "https://pkg.pr.new/@aurelia/template-compiler@private-pr-identifier";
    writeFileSync(owner, JSON.stringify(changedRequest));
    const conflicted = await review(script);
    const tentative = await migration(script, rc1);
    expect(conflicted.activeKey).not.toBe(other.activeKey);
    expect(conflicted.installed).toMatchObject({ versions: [rc2], preview: true });
    expect(conflicted.coverage).toBe("open");
    expect(tentative.installed).toEqual(conflicted.installed);
    expect(conflicted.active.packages).toContainEqual(expect.objectContaining({
      name: compiler, version: rc2, requested: null, previewRequest: true,
    }));
    expect(tentative.rows).toContainEqual(expect.objectContaining({ excerpt: "order_id", status: "unknown" }));
    expect(JSON.stringify([conflicted, tentative])).not.toContain("private-pr-identifier");
    expect((await review(old)).installed.preview).toBe(false);
    writeFileSync(owner, original);
    expect((await review(script)).active).toEqual(other.active);

    // Same version and project, but now a real selected file contradicts
    // the simulated version. Neither a watcher nor a source edit is sent.
    const js = path.join(path.dirname(installed), "index.js");
    writeFileSync(js, "throw Error('do not run the compiler');");
    writeFileSync(installed, manifest(compiler, rc2, "./index.js"));
    const patched = await review(script);
    expect(patched.activeKey).not.toBe(other.activeKey);
    expect(patched.installed).toMatchObject({ versions: [rc2], conflicts: 1 });
    expect(patched.active.packages.find(row => row.name === compiler)).toMatchObject({
      runtimeFile: js, build: { state: "unrecognized", matches: [] },
    });
    expect((await migration(script, rc1)).rows).toContainEqual(expect.objectContaining({
      excerpt: "order_id", status: "unknown", rule: "let-underscores",
    }));
    rmSync(js);
    writeFileSync(installed, manifest(compiler, rc2));
    expect((await review(script)).active).toEqual(other.active);

    // A clean open/close of a BOM file must hand authority back to disk as well.
    openDocument(connection, template, "html", html);
    expect((await review(template)).active.observations).toContainEqual(expect.objectContaining({ excerpt: "order_id" }));
    await close(template);
    writeFileSync(path.join(root, "new/src/app.html"), "\uFEFF" + edited);
    const saved = await review(script, rc1);
    expect(saved.changes).toContainEqual(expect.objectContaining({
      excerpt: "other_key", source: expect.objectContaining({ documentVersion: null }),
    }));
    writeFileSync(path.join(root, "new/src/app.html"), "<p>Static text</p>");
    const empty = await migration(script, rc1);
    expect(empty).toMatchObject({ coverage: "open", counts: { changed: 0, unchanged: 0, unknown: 0 } });
    expect(empty.counts.gap).toBeGreaterThan(0);
    expect(empty.rows.every(row => row.status === "gap" && row.source == null)).toBe(true);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("hover explains only the disputed listener; a proven use can still navigate while rename is withheld", async () => {
  const model = main.replace("first = false;", "mark() {} first = false;");
  const original = '<!-- 📦 --><button click.trigger:left.stop.prevent="mark()"></button>\r\n'
    + '<button click.trigger:left+stop+prevent="mark()"></button>';
  const root = createFixture({
    ...Object.fromEntries(fixture("desk", rc2)),
    "desk/src/app.ts": model, "desk/src/app.html": original,
  });
  const { connection, child, dispose, getStderr } = startServer(root);
  const template = fileUri(root, "desk/src/app.html");
  const script = fileUri(root, "desk/src/app.ts");
  const at = (text: string, offset: number) => ({
    textDocument: { uri: template }, position: positionAt(text, offset + 1),
  });
  const start = original.indexOf("mark()");
  const uncertain = at(original, start);
  const certain = at(original, original.lastIndexOf("mark()"));
  const definition = (params: typeof certain) => connection.sendRequest(DefinitionRequest.type, params);
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: [fileUri(root, "desk")] });
    openDocument(connection, script, "typescript", model);
    openDocument(connection, template, "html", original);
    const hover = await connection.sendRequest(HoverRequest.type, uncertain);
    expect(hover).toMatchObject({
      range: { start: positionAt(original, start), end: positionAt(original, start + 4) },
      contents: { kind: "plaintext", value: expect.stringContaining("click.trigger:left.stop.prevent") },
    });
    expect(await definition(uncertain) ?? []).toEqual([]);
    expect(await definition(certain)).toMatchObject([{ targetUri: script }]);
    await expect(connection.sendRequest("textDocument/rename", { ...certain, newName: "ship" }))
      .rejects.toMatchObject({ data: {
        editBlocker: "listener-target-unverified",
        review: { documentVersion: 1, source: {
          uri: template, documentVersion: 1, contentRevision: aureliaWorkspaceEditContentRevision(original),
          range: { start: positionAt(original, start), end: positionAt(original, start + 4) },
        } },
      } });

    const repaired = original.replace("left.stop.prevent", "left+stop+prevent");
    changeDocument(connection, template, repaired, 2);
    expect(await definition(uncertain)).toMatchObject([{ targetUri: script }]);
    expect(decodeHover(await connection.sendRequest(HoverRequest.type, uncertain))).not.toContain("Cannot verify");
    changeDocument(connection, template, original, 3);
    expect(await definition(uncertain) ?? []).toEqual([]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test("full preview comparisons, active drafts and rollback keep independent ownership and edit authority", async () => {
  const model = main.replace("first = false;", "orderId = 'reserve'; spare = 2; first = false;");
  const markup = '<let order_id.bind="message" stable-name.bind="message"></let><b>${orderId} ${spare}</b>';
  const root = createFixture({
    ...Object.fromEntries([...fixture("old", rc1), ...fixture("new", rc2)]),
    "old/src/app.ts": model, "old/src/app.html": markup,
  });
  const { connection, child, pullDiagnostics, dispose, getStderr } = startServer(root);
  const script = fileUri(root, "old/src/app.ts");
  const template = fileUri(root, "old/src/app.html");
  const sibling = fileUri(root, "new/src/app.ts");
  const settings = fileUri(root, "old/aurelia.project.json");
  const draft = JSON.stringify({ version: 2, frameworkProfile: freeze });
  const read = async (uri: string, compareTo: NonNullable<FrameworkReportParams["compareTo"]>, documentVersion = 1) => {
    const result = await connection.sendRequest<FrameworkReportResponse>(AureliaProtocolRequest.FrameworkReport, {
      presentation: "migration", uri, documentVersion, compareTo,
    });
    if (result.status !== "assessment") throw new Error(result.status);
    return result;
  };
  const rename = (name: string, newName: string) => connection.sendRequest(AureliaProtocolRequest.RenameFromTypeScript, {
    uri: script, position: positionAt(model, model.indexOf(name) + 1), newName,
  });
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: ["old", "new"].map(name => fileUri(root, name)) });
    openDocument(connection, script, "typescript", model);
    openDocument(connection, template, "html", markup);
    openDocument(connection, sibling, "typescript", main);
    const before = await pullDiagnostics(template, 30_000);
    const forward = await read(template, freeze);
    expect(forward.scope).toBe("framework");
    expect(forward.active.profile).toBe("installed");
    expect(forward.proposed).toMatchObject({ profile: freeze, revision: frozenSource });
    const binding = forward.rows.find(row => row.excerpt === "order_id");
    expect(binding).toMatchObject({ status: "changed", before: expect.stringContaining("orderId"), after: expect.stringContaining("order_id") });
    const updated = await read(template, candidate);
    expect(updated.scope).toBe("framework");
    expect(updated.activeKey).toBe(forward.activeKey);
    expect(updated.evidenceKey).not.toBe(forward.evidenceKey);
    expect(updated.proposed).toMatchObject({ profile: candidate, revision: candidateSource });
    expect(updated.rows.find(row => row.excerpt === "order_id")).toMatchObject({
      status: "changed", before: expect.stringContaining("orderId"), after: expect.stringContaining("order_id"),
    });
    expect((await read(script, "redesign-2595-a46dfd2565")).scope).toBe("router-only");
    expect(await pullDiagnostics(template, 30_000)).toEqual(before);
    openDocument(connection, settings, "jsonc", config);
    changeDocument(connection, settings, draft, 2);
    const self = await read(settings, freeze, 2);
    expect(self.active).toMatchObject({ profile: freeze, revision: frozenSource });
    expect(self.configuration).toMatchObject({ applicationState: "applied", source: { documentVersion: 2 } });
    expect(self.rows.find(row => row.excerpt === "order_id")).toMatchObject({ status: "unchanged" });
    const successive = await read(settings, candidate, 2);
    expect(successive.active).toMatchObject({ profile: freeze, revision: frozenSource });
    expect(successive.proposed).toMatchObject({ profile: candidate, revision: candidateSource });
    expect((await read(sibling, freeze)).active.profile).toBe("installed");
    const reverse = await read(script, rc1);
    expect(reverse.active.profile).toBe(freeze);
    expect(reverse.rows.find(row => row.excerpt === "order_id")).toMatchObject({
      status: "changed", before: binding?.after, after: binding?.before,
    });
    // Choosing an interpretation cannot establish what an unverified compiler writes.
    const location = { textDocument: { uri: template }, position: positionAt(markup, markup.indexOf("orderId") + 1) };
    expect.soft(await connection.sendRequest(DefinitionRequest.type, location) ?? []).toEqual([]);
    await expect.soft(connection.sendRequest("textDocument/rename", { ...location, newName: "backup" }))
      .rejects.toMatchObject({ data: { editBlocker: "let-target-unverified" } });
    expect.soft(await rename("orderId", "backup")).toMatchObject({
      status: "refused", editBlocker: "let-target-unverified",
      review: { source: { uri: template, contentRevision: aureliaWorkspaceEditContentRevision(markup) } },
    });
    expect.soft(await rename("spare", "order_id")).toMatchObject({ status: "refused", editBlocker: "let-target-unverified" });
    expect(await rename("spare", "count")).toMatchObject({ status: "success" });
    changeDocument(connection, settings, JSON.stringify({ version: 2, frameworkProfile: candidate }), 3);
    const back = await read(settings, freeze, 3);
    expect(back.active).toMatchObject({ profile: candidate, revision: candidateSource });
    expect(back.proposed).toMatchObject({ profile: freeze, revision: frozenSource });
    expect((await read(sibling, candidate)).active.profile).toBe("installed");
    expect(await rename("orderId", "backup")).toMatchObject({ status: "refused", editBlocker: "let-target-unverified" });
    expect(await rename("spare", "count")).toMatchObject({ status: "success" });
    changeDocument(connection, settings, '{"version":2,"frameworkProfile":"freeze"}', 4);
    const invalid = await read(script, freeze);
    expect(invalid.active.profile).toBe("installed");
    expect(invalid.configuration?.diagnosticCount).toBeGreaterThan(0);
    changeDocument(connection, settings, draft, 5);
    expect((await read(template, rc1)).active.profile).toBe(freeze);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: settings } });
    expect((await read(template, freeze)).active.profile).toBe("installed");
    expect(readFileSync(path.join(root, "old/aurelia.project.json"), "utf8")).toBe(config);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
