import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver/node";
import { AureliaProtocolRequest, type BuildProfileResponse } from "../../src/protocol.js";
import {
  changeDocument, createFixture, fileUri, initialize, normalizedUriPath,
  openDocument, startServer, waitForDiagnostics, waitForExit,
} from "./helpers/lsp-harness.js";

const aot = [
  "import { aureliaAot as compile } from '@aurelia-ls/aot-vite';",
  "import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';",
  "export default { plugins: [compile({ provider: new SemanticAotArtifactProvider(), compilationMode: 'strict' })] };",
].join("\r\n");
const jit = "import aurelia from '@aurelia/vite-plugin'; export default { plugins: [aurelia()] };";
const main = "import Aurelia from 'aurelia'; class App {} Aurelia.app(App).start();";
const config = "vite.config.ts";

test("build profile and Problems follow the selected project, open config, undo, close and disk without executing Vite", async () => {
  const root = createFixture(Object.fromEntries(["one", "two"].flatMap(name => [
    [`${name}/package.json`, JSON.stringify({ name, private: true, dependencies: { aurelia: "2.0.0-rc.2" } })],
    [`${name}/tsconfig.json`, JSON.stringify({ compilerOptions: { types: [], module: "ESNext" }, include: ["src"] })],
    [`${name}/src/main.ts`, main],
    [`${name}/${config}`, name === "one" ? "\uFEFF" + aot : jit],
  ])));
  const { connection, child, dispose, getStderr } = startServer(root);
  const script = fileUri(root, "one/src/main.ts");
  const sibling = fileUri(root, "two/src/main.ts");
  const settings = fileUri(root, "one/" + config);
  const review = (uri: string, documentVersion = 1) =>
    connection.sendRequest<BuildProfileResponse>(AureliaProtocolRequest.BuildProfile, { uri, documentVersion });
  const selected = async (uri = script) => {
    const result = await review(uri);
    if (result.status !== "review") throw new Error(`Build review failed: ${JSON.stringify(result)}`);
    return result;
  };
  const problems = async () => (await waitForDiagnostics(connection, child, getStderr, settings, 30_000) as Diagnostic[])
    .filter(row => row.source === "aurelia" && String(row.code).startsWith("AOT_"));
  try {
    await initialize(connection, child, getStderr, root, {
      projectRootHintUris: ["one", "two"].map(name => fileUri(root, name)),
    });
    openDocument(connection, script, "typescript", main);
    openDocument(connection, sibling, "typescript", main);
    const initial = await selected();
    expect(initial.projectKey).toBe("one");
    expect(initial.profiles.map(row => row.command)).toEqual(["build", "serve"]);
    expect(initial.profiles[0]).toMatchObject({
      status: "aot", providerModule: "@aurelia-ls/aot-vite", options: { compilationMode: "strict" },
      source: { documentVersion: null, range: { start: { line: 2, character: aot.split("\r\n")[2]!.indexOf("compile") } } },
      providerImport: { range: { start: { line: 0 } } },
    });
    expect(normalizedUriPath(initial.profiles[0]!.source!.uri)).toBe(normalizedUriPath(settings));
    const other = await selected(sibling);
    expect(other.projectKey).toBe("two");
    expect(other.profiles[0]!.status).toBe("jit");

    openDocument(connection, settings, "typescript", aot);
    const conflicting = "import official from '@aurelia/vite-plugin';\r\n" + aot.replace("[compile(", "[/* 🌿 */ official(), compile(");
    changeDocument(connection, settings, conflicting, 2);
    expect(await review(settings, 1)).toEqual({ status: "stale" });
    const conflict = await selected();
    expect(conflict.profiles[0]?.status).toBe("conflict");
    expect(conflict.evidenceKey).not.toBe(initial.evidenceKey);
    const projected = conflict.profiles[0]!.diagnostics.find(row => row.code === "AOT_PROVIDER_CONFLICT")!;
    expect(projected.source?.documentVersion).toBe(2);
    const published = (await problems()).filter(row => row.code === projected.code);
    expect(published).toContainEqual(expect.objectContaining({
      severity: DiagnosticSeverity.Error, range: projected.source!.range, message: expect.stringContaining(projected.message),
    }));
    expect(new Set(published.map(row => JSON.stringify(row.range))).size).toBe(published.length);
    expect((await selected(sibling)).evidenceKey).toBe(other.evidenceKey);

    const incompatible = aot.replace("'strict'", "'hybrid', runtimeTemplates: ['src/panel.html'], runtimeConfiguration: 'require-replaceable'");
    changeDocument(connection, settings, incompatible, 3);
    const invalid = await problems();
    expect(invalid.some(row => row.code === "AOT_HYBRID_CONFIGURATION")).toBe(true);
    expect(invalid.every(row => row.code !== "AOT_PROVIDER_CONFLICT")).toBe(true);

    const marker = path.join(root, "executed.txt");
    changeDocument(connection, settings, [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(marker)}, "executed");`,
      "export default { plugins: globalThis.choosePlugins() };",
    ].join("\n"), 4);
    expect((await selected()).profiles[0]?.status).toBe("unknown");
    expect(existsSync(marker)).toBe(false);
    changeDocument(connection, settings, aot, 5);
    expect((await selected()).profiles[0]).toMatchObject({ status: "aot", source: { documentVersion: 5 } });
    expect(await problems()).toEqual([]);
    changeDocument(connection, settings, jit, 6);
    expect((await selected()).profiles[0]?.status).toBe("jit");
    await connection.sendNotification("textDocument/didClose", { textDocument: { uri: settings } });
    expect(readFileSync(path.join(root, "one", config), "utf8")).toBe("\uFEFF" + aot);
    expect((await selected()).evidenceKey).toBe(initial.evidenceKey);
    expect(await review(fileUri(path.dirname(root), "other.ts"))).toEqual({ status: "unowned" });
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
