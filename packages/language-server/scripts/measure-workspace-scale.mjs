#!/usr/bin/env node
/**
 * Measure useful editor answers, not just how quickly requests settle.
 * Compare the same workspace across builds or vary --siblings while
 * keeping the target app fixed. No npm install or network access.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import { createMessageConnection, PortMessageReader, PortMessageWriter } from "vscode-jsonrpc/node";

import { isCliEntry } from "../../../scripts/is-cli-entry.mjs";
import { createProtocolServerTransport, protocolClientConnectionOptions } from "./measure-protocol-responsiveness.mjs";

const view = "apps/window/src/app.html";
const model = "apps/window/src/model.ts";
const prices = "apps/window/node_modules/@example/prices";
const original = "export const amount: number = 4;";
const changed = "export const amount: string='4';";
const markup = '<ticket-counter count.bind="total"></ticket-counter>\n<span>${offer?.status}</span>';

function populate(root, siblings, components) {
  let files = 0;
  function put(relative, value) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { flag: "wx" });
    files++;
  }
  put("package.json", { name: "example-window", private: true, type: "module", workspaces: ["apps/*", "packages/*"] });
  put("base.json", { compilerOptions: {
    target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, noEmit: true, skipLibCheck: true,
  } });
  function project(dir, name) {
    put(`${dir}/package.json`, { name, private: true, type: "module", dependencies: { aurelia: "^2.0.0-rc.2" } });
    put(`${dir}/tsconfig.json`, { extends: "../../base.json", include: ["src"] });
  }
  project("apps/window", "collection-window");
  put("apps/window/src/main.ts", "import Aurelia from 'aurelia';\nimport { AppRoot } from './app';\nAurelia.app(AppRoot).start();");
  put("apps/window/src/app.ts", [
    "import { customElement } from 'aurelia';",
    "import template from './app.html';",
    "import { TicketCounter } from './counter';",
    "import { amount } from './model';",
    "import type { Pricing } from '@example/prices';",
    "import { GuestKit } from './pending-registration';",
    "@customElement({ name: 'ticket-app', template, dependencies: [TicketCounter, GuestKit] })",
    "export class AppRoot { total = amount; offer?: Pricing; }",
  ].join("\n"));
  put("apps/window/src/counter.ts", [
    "import { customElement, bindable } from 'aurelia';",
    "@customElement({ name: 'ticket-counter', template: '<output>${count}</output>' })",
    "export class TicketCounter { @bindable count = 0; }",
  ].join("\n"));
  put(view, markup);
  put(`${prices}/package.json`, { name: "@example/prices", types: "index.d.ts" });
  put(model, original);
  fs.utimesSync(path.join(root, model), 1_000_000_000, 1_000_000_000);

  for (let i = 0; i < siblings; i++) {
    const dir = `packages/exhibit-${i}`;
    project(dir, `@example/exhibit-${i}`);
    const exports = [];
    for (let j = 0; j < components; j++) {
      exports.push(`export * from './tile-${j}';`);
      put(`${dir}/src/tile-${j}.ts`, [
        "import { customElement, bindable } from 'aurelia';",
        `import template from './tile-${j}.html';`,
        `import type { Extra } from './extra-${j}';`,
        `@customElement({ name: 'exhibit-${i}-${j}', template })`,
        `export class Tile${j} { @bindable amount = 0; extra?: Extra; }`,
      ].join("\n"));
      put(`${dir}/src/tile-${j}.html`, "<div>${amount}</div>");
      put(`${dir}/src/tile-${j}.css`, ".tile {color: navy}");
      put(`${dir}/assets/tile-${j}.svg`, "<svg/>");
    }
    put(`${dir}/src/index.ts`, exports.join("\n"));
    put(`${dir}/dist/pulse.js`, "export const unused = 0;");
  }
  return files;
}

function total(calls) {
  return Object.values(calls ?? {}).reduce((sum, n) => sum + n, 0);
}

async function journey(root, connection, control, rows, siblings) {
  const uri = file => pathToFileURL(path.join(root, file)).href;
  const textDocument = { uri: uri(view) };
  const ask = (method, params) => connection.sendRequest(method, params);
  const notify = (method, params) => connection.sendNotification(method, params);
  async function sample() {
    const reply = once(control, "message");
    control.postMessage("take");
    return (await reply)[0];
  }
  async function measure(phase, request) {
    const start = performance.now();
    const result = await request();
    const milliseconds = Math.round(performance.now() - start);
    const { calls, distinct } = await sample();
    const reads = Object.values(calls).reduce((sum, group) => sum + total(group), 0);
    rows.push({ phase, reads, siblings: total(calls.siblings), distinct, milliseconds, calls });
    return result;
  }

  connection.listen();
  await ask("initialize", { processId: process.pid, rootUri: uri(""), capabilities: { textDocument: { diagnostic: {} } } });
  await notify("initialized", {});
  await sample(); // Exclude the module loader and initialization handshake.
  const admission = await measure("workspace", () => ask("aurelia/workspaceStatus", {
    projectAnalysisScope: "first-aurelia", nativeProjectConfigurationUris: [],
  }));
  assert(admission.projectAnalysisCounts.some(row =>
    ["app-world", "resource-library-authoring"].includes(row.analysisKind) && row.count === 1));
  const inventory = await measure("inventory", () => ask("aurelia/resourceInventory", { projectSelection: "default-app" }));
  const [project] = inventory.projects;
  assert.equal(inventory.projects.length, 1);
  assert.equal(project.status, "ready");
  assert.equal(project.answer.coverage, "open", "unresolved GuestKit should leave inventory open");
  assert(project.resources.some(row => row.kind === "custom-element" && row.name === "ticket-counter"));

  await notify("textDocument/didOpen", { textDocument: { ...textDocument, version: 1, languageId: "html", text: markup } });
  const point = (line, character) => ({ textDocument, position: { line, character } });
  const range = (line, start, end) => ({ start: { line, character: start }, end: { line, character: end } });
  const diagnostics = () => ask("textDocument/diagnostic", { textDocument, identifier: "aurelia" });
  const markers = report => {
    assert.equal(report.kind, "full");
    return report.items.map(({ code, range }) => ({ code, range }));
  };
  assert.deepEqual(markers(await measure("diagnostics", diagnostics)), []);
  async function hover(phase, line, start, end, expected) {
    const result = await measure(phase, () => ask("textDocument/hover", point(line, start + 1)));
    assert(result?.contents.value.includes(expected), `${phase}: expected ${expected}`);
    assert.deepEqual(result.range, range(line, start, end), phase);
    return result;
  }
  const member = phase => hover(phase, 0, 28, 33, "total: number");
  const tag = await hover("tag", 0, 1, 15, "TicketCounter");
  await hover("bindable", 0, 16, 21, "count: number");
  const first = await member("member");
  assert.deepEqual(await member("warm"), first);
  const ownership = await measure("ownership", () => ask("aurelia/sourceOwnership", textDocument));
  assert.equal(ownership.templateOwned, true);
  assert.equal(ownership.owners.length, 1);
  const related = await measure("related", () => ask("aurelia/getRelatedFileSources", { sourceUris: [textDocument.uri] }));
  assert.deepEqual([...related.uris].sort(), [uri(view), uri("apps/window/src/app.ts")].sort());
  const highlights = await measure("highlight", () => ask("textDocument/documentHighlight", point(0, 2)));
  assert.deepEqual(highlights.map(row => row.range), [tag.range, range(0, 37, 51)]);
  assert.deepEqual(await member("after-highlight"), first);

  // Count each edit's scheduled refresh in the edit phase, never the next hover.
  async function change(phase, version, text) {
    return measure(phase, async () => {
      const refreshed = Promise.withResolvers();
      const subscription = connection.onNotification("aurelia/analysisChanged", refreshed.resolve);
      try {
        await notify("textDocument/didChange", { textDocument: { ...textDocument, version }, contentChanges: [{ text }] });
        await refreshed.promise;
        return diagnostics();
      } finally {
        subscription.dispose();
      }
    });
  }
  assert.deepEqual(markers(await change("draft", 2, markup.replace("total", "totall"))), [
    { code: "missing-expression-member", range: range(0, 28, 34) },
  ]);
  assert.deepEqual(markers(await change("undo", 3, markup)), []);
  assert.deepEqual(await member("restored"), first);

  // Neither change has a watcher event. Metadata alone cannot validate a retained answer.
  const file = path.join(root, model);
  const initial = fs.statSync(file);
  fs.writeFileSync(file, changed);
  fs.utimesSync(file, initial.atime, initial.mtime);
  const next = fs.statSync(file);
  assert.equal(next.size, initial.size);
  assert.equal(next.mtimeMs, initial.mtimeMs);
  await hover("closed-change", 0, 28, 33, "total: string");
  fs.writeFileSync(file, original);
  fs.utimesSync(file, initial.atime, initial.mtime);
  assert.deepEqual(await member("closed-revert"), first);
  const missing = await measure("missing-import", () => ask("textDocument/hover", point(1, 16)));
  assert(!missing?.contents.value.includes("status: string"));
  // Change a resolution miss outside authored membership. No source added
  // under src/ and no watcher notification to trigger a broad rebuild.
  const declaration = path.join(root, prices, "index.d.ts");
  fs.writeFileSync(declaration, "export interface Pricing { status: string; }", { flag: "wx" });
  await hover("new-import", 1, 15, 21, "status: string");
  fs.unlinkSync(declaration);
  assert.deepEqual(await measure("removed-import", () => ask("textDocument/hover", point(1, 16))), missing);

  // Only after the editor journey: a full membership check must not warm
  // unrelated projects for the narrow reads we are trying to measure.
  const status = await measure("census", () => ask("aurelia/workspaceStatus", {}));
  assert.equal(status.projectAnalysisScope, undefined);
  assert.equal(status.projectAnalysisCounts.find(row => row.analysisKind === "app-world")?.count, 1);
  assert.equal(status.projectAnalysisCounts.find(row => row.analysisKind === "resource-library-authoring")?.count ?? 0, siblings);
  await ask("shutdown", null);
  await notify("exit");
  return admission.projectAnalysisScope ?? "census";
}

export async function measureWorkspaceScale({ siblings = 12, components = 12 } = {}) {
  assert(Number.isSafeInteger(siblings) && siblings >= 0, "Expected a non-negative sibling count.");
  assert(Number.isSafeInteger(components) && components >= 1, "Expected a positive component count.");
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "aurelia-scale-"));
  const { port1, port2 } = new MessageChannel();
  let transport, connection;
  try {
    const files = populate(root, siblings, components);
    const entry = process.env.AURELIA_LS_TEST_SERVER
      ? path.resolve(process.env.AURELIA_LS_TEST_SERVER)
      : fileURLToPath(new URL("../out/main.js", import.meta.url));
    const worker = new Worker(new URL("./workspace-scale-worker.mjs", import.meta.url), {
      workerData: { root, entry, control: port2 }, transferList: [port2],
    });
    const unexpectedExit = once(worker, "exit").then(([code]) => {
      throw new Error(`Worker exited during workspace measurement (code ${code}).`);
    });
    transport = createProtocolServerTransport({
      transport: "worker", workspaceRoot: root,
      adapters: {
        startWorker: () => worker,
        createPortReader: port => new PortMessageReader(port),
        createPortWriter: port => new PortMessageWriter(port),
      },
    });
    connection = createMessageConnection(transport.reader, transport.writer, undefined, protocolClientConnectionOptions("worker"));
    const rows = [];
    const admission = await Promise.race([journey(root, connection, port1, rows, siblings), unexpectedExit]);
    return {
      schema: "aurelia-ls/workspace-scale/1", node: process.version, platform: process.platform,
      serverEntrySha256: createHash("sha256").update(fs.readFileSync(entry)).digest("hex"),
      siblings, components, files, admission, rows,
    };
  } finally {
    connection?.dispose();
    port1.close();
    port2.close();
    await transport?.terminate();
    fs.rmSync(root, { force: true, recursive: true });
  }
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const [arg, inline] = args[i].split(/=(.*)/u);
    if (Object.hasOwn(options, arg.slice(2))) throw new Error(`Duplicate argument '${arg}'`);
    if (arg === "--json" && inline == null) {
      options.json = true;
      continue;
    }
    if (arg !== "--siblings" && arg !== "--components") throw new Error(`Unknown argument '${arg}'`);
    const value = inline ?? args[++i];
    if (!/^\d+$/u.test(value)) throw new Error(`Invalid count for ${arg}`);
    options[arg.slice(2)] = Number(value);
  }
  return options;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = await measureWorkspaceScale(args);
  if (args.json) return console.log(JSON.stringify(report, null, 2));
  console.log(`Generated ${report.files} files. One app, ${report.siblings} sibling libraries × ${report.components} components.`);
  console.log(`Initial workspace scope: ${report.admission}.`);
  console.table(report.rows, ["phase", "reads", "siblings", "distinct", "milliseconds"]);
}

if (isCliEntry(import.meta)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
