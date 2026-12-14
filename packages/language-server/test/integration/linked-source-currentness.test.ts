import { mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { DefinitionRequest, type LocationLink } from "vscode-languageserver/node";
import {
  changeDocument, createFixture, fileUri, initialize, normalizedUriPath, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const text = "<main>${state.required}</main>";
const missing = "export interface AppState { present: string; }\n";
const repaired = "export interface AppState { present: string; required: string; }\n";
const packageName = "@shared/state";

function application(name: string, resolution: string) {
  return Object.entries({
    "package.json": JSON.stringify({ name, private: true, type: "module", dependencies: {
      aurelia: "2.0.0-rc.2", [packageName]: "1.0.0",
    } }),
    "tsconfig.json": JSON.stringify({ compilerOptions: {
      target: "ES2022", module: "ESNext", moduleResolution: "Bundler", types: [], strict: true, skipLibCheck: true,
      preserveSymlinks: resolution === "preserved locator",
      paths: resolution === "paths mapping" ? { [packageName]: ["./node_modules/@shared/state/index.d.ts"] } : undefined,
    }, include: ["src"] }),
    "src/main.ts": "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();",
    "src/app.ts": [
      "import { customElement } from 'aurelia'; import template from './app.html';",
      "import type { AppState } from '@shared/state';",
      "@customElement({ name: 'app-root', template }) export class App { state!: AppState; }",
    ].join("\n"),
    "src/typings.d.ts": "declare module '*.html' { const value: string; export default value; }",
    "src/app.html": text,
    ["../state-" + name + "/package.json"]: JSON.stringify({ name: packageName, version: "1.0.0", types: "index.d.ts" }),
    ["../state-" + name + "/index.d.ts"]: missing,
  }).map(([file, value]) => [path.join(name, file), value]);
}

test.each(["real path", "preserved locator", "paths mapping"])(
  "feeds only the current importing apps without transferring a dirty buffer after retargeting: %s",
  checkLinkedInput,
  120_000,
);

async function checkLinkedInput(resolution: string) {
  const root = createFixture(Object.fromEntries([...application("north", resolution), ...application("south", resolution)]));
  const link = (app: string, dependency: string) => {
    const locator = path.join(root, app, "node_modules", packageName);
    mkdirSync(path.dirname(locator), { recursive: true });
    symlinkSync(path.join(root, "state-" + dependency), locator, process.platform === "win32" ? "junction" : "dir");
    return locator;
  };
  const north = fileUri(root, "north/src/app.html");
  const south = fileUri(root, "south/src/app.html");
  const locator = link("north", "north");
  link("south", "south");
  const logical = fileUri(locator, "index.d.ts");
  const physical = path.join(root, "state-north", "index.d.ts");
  const { connection, child, dispose, getStderr } = startServer(root);
  const pull = async (uri: string, previousResultId?: string) =>
    connection.sendRequest<{ kind: "full" | "unchanged"; resultId: string; items?: { message: string }[] }>(
      "textDocument/diagnostic", { textDocument: { uri }, previousResultId });
  const check = async (uri: string, hasIssue: boolean, previous?: string) => {
    const report = await pull(uri, previous);
    expect(report.kind).toBe("full");
    expect(report.items!.some(item => item.message.includes("required"))).toBe(hasIssue);
    return report.resultId;
  };
  const close = () => connection.sendNotification("textDocument/didClose", { textDocument: { uri: logical } });
  try {
    await initialize(connection, child, getStderr, root, {
      projectRootHintUris: ["north", "south"].map(name => fileUri(root, name)),
    });
    openDocument(connection, north, "html", text);
    openDocument(connection, south, "html", text);
    const before = await check(north, true);
    await check(south, true);
    openDocument(connection, logical, "typescript", missing);
    changeDocument(connection, logical, repaired, 2);
    const clean = await check(north, false, before);
    const definitions = await connection.sendRequest(DefinitionRequest.type, {
      textDocument: { uri: north }, position: positionAt(text, text.indexOf("required") + 2),
    }) as LocationLink[];
    expect(definitions).toHaveLength(1);
    expect(normalizedUriPath(definitions[0]!.targetUri)).toBe(normalizedUriPath(logical));
    expect(definitions[0]!.targetSelectionRange).toEqual({
      start: positionAt(repaired, repaired.indexOf("required")),
      end: positionAt(repaired, repaired.indexOf("required") + "required".length),
    });
    expect(await pull(north, clean)).toMatchObject({ kind: "unchanged" });
    await check(south, true);
    expect(readFileSync(physical, "utf8")).toBe(missing);
    await close();
    const reverted = await check(north, true, clean);
    openDocument(connection, logical, "typescript", repaired);
    const again = await check(north, false, reverted);
    // Retarget without a watcher notification. The original buffer is not an edit to state-south.
    unlinkSync(locator);
    link("north", "south");
    await check(north, true, again);
    await check(south, true);
    await close();
    openDocument(connection, logical, "typescript", repaired);
    await check(north, false);
    await check(south, false);
    await close();
    await check(north, true);
    await check(south, true);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}
