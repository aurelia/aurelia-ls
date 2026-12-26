import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import {
  AureliaProtocolRequest, type RelatedFileSourcesResponse, type RelatedFilesResponse, type SourceOwnershipResponse,
} from "../../src/protocol.js";
import { copyFixtureDirectory, createFixture, fileUri, initialize, openDocument, startServer, waitForExit } from "./helpers/lsp-harness.js";

test("library ownership through a workspace link follows silent retargets, dirty inlining and rollback", async () => {
  const markup = "<span>${amount}</span>";
  const source = (name: string) => `import { customElement } from 'aurelia';
    import template from './${name}.html';
    @customElement({ name: 'stage-card', template, aliases: ['badge-card'] }) export class Card { amount = 42; }`;
  const folder = createFixture({
    "library/package.json": JSON.stringify({ name: "gallery", type: "module", dependencies: { aurelia: "^2.0.0-rc.2" } }),
    "library/tsconfig.json": JSON.stringify({ compilerOptions: { types: [], module: "ESNext" }, include: ["src"] }),
    "library/src/card.ts": source("card"),
    "library/src/card.html": markup,
    "library/src/twin.html": markup,
  });
  const root = path.join(folder, "workspace");
  fs.symlinkSync(path.join(folder, "library"), root, process.platform === "win32" ? "junction" : "dir");
  const script = fileUri(root, "src/card.ts");
  const first = fileUri(root, "src/card.html");
  const second = fileUri(root, "src/twin.html");
  const model = path.join(root, "src/card.ts");
  const save = (name: string) => {
    fs.writeFileSync(model, source(name));
    fs.utimesSync(model, 1_000_000_000, 1_000_000_000);
  };
  const { connection, child, dispose, getStderr } = startServer(root);
  const owner = (uri: string) => connection.sendRequest<SourceOwnershipResponse>(
    AureliaProtocolRequest.SourceOwnership, { uri });
  const related = (uri: string) => connection.sendRequest<RelatedFilesResponse>(
    AureliaProtocolRequest.RelatedFiles, { uri });
  const visible = (previousResultId?: string) => connection.sendRequest<RelatedFileSourcesResponse>(
    AureliaProtocolRequest.RelatedFileSources, { sourceUris: [first, second], previousResultId });
  async function check(current: string, previous: string) {
    const identity = { elementName: "stage-card", className: "Card" };
    expect(await related(current)).toEqual([{ ...identity, uri: script, role: "component-source" }]);
    expect(await related(script)).toEqual([{ ...identity, uri: current, role: "component-template" }]);
    expect(await related(previous)).toEqual([]);
    expect((await owner(current)).templateOwned).toBe(true);
    expect(await owner(previous)).toMatchObject({ templateOwned: false, owners: [{ role: "template" }] });
  }
  try {
    await initialize(connection, child, getStderr, root);
    save("card");
    openDocument(connection, first, "html", markup);
    const initial = await visible();
    expect(initial.uris).toEqual([first, script].sort());
    await check(first, second);
    expect((await visible(initial.resultId)).uris).toBeNull();
    save("twin"); // Same length and mtime, no watcher. Both HTML files remain admitted.
    const shifted = await visible(initial.resultId);
    expect(shifted.uris).toEqual([second, script].sort());
    await check(second, first);
    save("card");
    expect(await visible(shifted.resultId)).toEqual(initial);
    openDocument(connection, script, "typescript", source("card").replace("import template from './card.html';", "const template = '<p>Inline</p>';"));
    expect((await owner(first)).templateOwned).toBe(false);
    expect(await related(script)).toEqual([]);
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: script } });
    await check(first, second);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);

test("keeps both related files and template Problems when a nested module scope appears and disappears", async () => {
  const fixture = copyFixtureDirectory(path.resolve(import.meta.dirname,
    "../../../semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app"));
  const script = fileUri(fixture, "src/my-app.ts");
  const template = fileUri(fixture, "src/my-app.html");
  const marker = path.join(fixture, "src/package.json");
  const { connection, child, dispose, getStderr, pullDiagnostics } = startServer(fixture);
  const checkTemplate = async () => {
    const ownership = await connection.sendRequest<SourceOwnershipResponse>(AureliaProtocolRequest.SourceOwnership, { uri: template });
    expect(ownership.templateOwned).toBe(true);
    const related = (uri: string) => connection.sendRequest<RelatedFilesResponse>(AureliaProtocolRequest.RelatedFiles, { uri });
    expect((await related(template)).map(row => row.uri)).toEqual([script]);
    expect((await related(script)).map(row => row.uri)).toEqual([template]);
    const rows = await pullDiagnostics(template, 30_000);
    expect(rows.map(row => row.code)).toEqual(["missing-expression-member"]);
  };
  try {
    await initialize(connection, child, getStderr, fixture);
    openDocument(connection, script, "typescript", fs.readFileSync(path.join(fixture, "src/my-app.ts"), "utf8"));
    openDocument(connection, template, "html", "<h1>${missingMessage}</h1>");
    await checkTemplate();
    fs.writeFileSync(marker, '{"type":"module"}');
    const uri = fileUri(fixture, "src/package.json");
    await connection.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 1 }] });
    await checkTemplate();
    fs.unlinkSync(marker);
    await connection.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 3 }] });
    await checkTemplate();
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30_000);
