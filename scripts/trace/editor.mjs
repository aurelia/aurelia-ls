// Synthetic editor run only. Real keyboard input in our disposable Code
// renderer, no executeHoverProvider, server override or probing diagnostic.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bundleOptions } from "../../packages/vscode/scripts/bundle-options.mjs";
import { command, runWindow, until } from "../editor-workbench/window.mjs";
import { clientRecorder } from "./editor-hooks.mjs";

const json = file => JSON.parse(readFileSync(file, "utf8"));

async function stage({ directory, root, server, control, clientTrace }) {
  const pkg = path.join(root, "packages/vscode");
  const scratch = path.join(directory, "extension");
  const dist = path.join(scratch, "dist");
  mkdirSync(scratch);
  const copy = (from, to) => cpSync(from, to, { recursive: true, force: false, errorOnExist: true });
  for (const file of ["package.json", "language-configuration.json", "images", "syntaxes", "snippets"]) {
    copy(path.join(pkg, file), path.join(scratch, file));
  }
  copy(path.join(root, "packages/semantic-runtime/schema/aurelia.project.schema.json"),
    path.join(dist, "schemas/aurelia.project.schema.json"));
  copy(path.join(pkg, "src/schemas/aurelia.project.jsonc.schema.json"),
    path.join(dist, "schemas/aurelia.project.jsonc.schema.json"));
  copy(realpathSync(path.join(pkg, "node_modules/typescript")), path.join(dist, "node_modules/typescript"));
  copy(server ?? control, path.join(dist, "server/main.cjs"));
  const { build } = createRequire(path.join(pkg, "package.json"))("esbuild");
  const { extensionOptions, previewOptions } = bundleOptions(pkg, dist, true);
  await build({ ...previewOptions, logLevel: "silent" });
  await build({
    ...extensionOptions, logLevel: "silent",
    plugins: clientTrace ? [clientRecorder(path.join(directory, "client.json"))] : [],
  });
  return scratch;
}

// One still-focused action. Observe first visibly rendered matching DOM,
// not the provider promise and not an assertion about compositor paint.
async function hover(page, name) {
  const primary = process.platform === "darwin" ? "Meta" : "Control";
  await page.evaluate(() => {
    const capture = { keys: [] };
    window.__aureliaKeys = capture;
    function pressed(e) {
      if (!e.isTrusted || (!e.ctrlKey && !e.metaKey) || (e.code !== "KeyK" && e.code !== "KeyI")) return;
      capture.keys.push({ at: performance.now(), isK: e.code === "KeyK",
        focused: !!document.activeElement?.closest(".part.editor .monaco-editor") });
      if (e.code === "KeyI") window.removeEventListener("keydown", pressed, true);
    }
    window.addEventListener("keydown", pressed, true);
  });
  await page.keyboard.press(primary + "+k");
  await page.keyboard.press(primary + "+i");
  const visible = await page.waitForFunction(name => {
    const cards = [...document.querySelectorAll(".monaco-editor .monaco-hover")].filter(e => e.offsetWidth && e.offsetHeight);
    const matches = cards.flatMap(e => e.innerText.match(name === "tag" ? /\bProductCard\b/g : /\bcosts:\s*string\b/g) ?? []);
    if (!matches.length) return;
    return { keys: window.__aureliaKeys.keys, count: matches.length, at: performance.now() };
  }, name, { timeout: 45_000, polling: "raf" });
  const { keys, count, at } = await visible.jsonValue();
  await visible.dispose();
  assert.equal(count, 1, "Duplicate rendered hover");
  assert.deepEqual(keys.map(k => k.focused && (k.isK ? "K" : "I")), ["K", "I"], "Missing original chord");
  return { name, elapsedMs: at - keys[0].at, chordMs: keys[1].at - keys[0].at };
}

const input = page => page.locator(".quick-input-widget:visible input:visible:not([type=checkbox])").first();

async function exercise({ page, clientLog }, line) {
  const key = value => page.keyboard.press(value);
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const lines = page.locator(".part.editor .monaco-editor:visible .view-line");
  const picker = input(page);
  await page.mouse.move(8, 460);
  await lines.filter({ hasText: "product-card" }).first().waitFor();
  // An ordinary startup event, not an assurance of registration. Verify
  // invocations separately; never issue a replacement command on a miss.
  const limit = Date.now() + 30_000;
  while (!clientLog()?.includes("Worker transport is online")) {
    assert(Date.now() < limit, "No extension activation");
    await delay(12);
  }
  const tag = await hover(page, "tag");
  await key("Escape");
  await key(mod + "+g");
  await picker.fill(":" + line + ":11");
  await picker.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await key("s");
  await lines.filter({ hasText: "row.costs}" }).first().waitFor();
  await page.locator(".part.editor .tab.active.dirty").first().waitFor();
  await key("ArrowLeft");
  const member = await hover(page, "member");
  await key("Escape");
  await key(mod + "+z");
  await lines.filter({ hasText: "row.cost}" }).first().waitFor();
  await page.locator(".part.editor .tab.active.dirty").waitFor({ state: "hidden" });
  return [tag, member];
}

async function support(page, sampleRoot) {
  // Save only the new synthetic report to fresh private scratch. Never
  // use the clipboard or return the report's other sections to the trace.
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const target = path.join(sampleRoot, "report.json");
  assert(!existsSync(target));
  await command(page, "Aurelia: Create Support Report");
  await page.locator(".part.editor .monaco-editor:visible .view-line")
    .filter({ hasText: "aurelia-support-report/1" }).first().waitFor();
  assert.equal(await page.locator(".part.editor .tab.active.dirty").count(), 1);
  await page.keyboard.press(mod + "+s");
  const picker = input(page);
  // The dialog first appears empty, then asynchronously selects the
  // default stem. Don't race it and accidentally save inside the app.
  await until("Save As suggestion", () => picker.evaluate(el =>
    /\.json$/i.test(el.value) && el.selectionEnd > el.selectionStart));
  await picker.fill(target);
  await delay(450);
  assert.equal(path.relative(await picker.inputValue(), target), "");
  await picker.press("Enter");
  const report = await until("saved support report", () => {
    try { return json(target); } catch { return false; }
  });
  assert.equal(report.schemaVersion, "aurelia-support-report/1");
  assert.equal(report.client.sessionCount, 1);
  await page.keyboard.press(mod + "+w");
  return report.editorRequests;
}

export async function runEditor({ directory, root, server, control, code, version, clientTrace = !!server }) {
  assert(path.isAbsolute(directory) && path.isAbsolute(code) && path.isAbsolute(server ?? control));
  const extensionPath = await stage({ directory, root, server, control, clientTrace });
  const extensionsDirectory = path.join(directory, "extensions");
  mkdirSync(extensionsDirectory);
  const install = { outputRoot: directory, extensionsDirectory, vscodeExecutablePath: code,
    development: true, version, extensionPath };
  let line, actions, ledger, sample;
  await runWindow(install, "desktop", {
    settings: {
      "files.simpleDialog.enable": true, "files.hotExit": "onExitAndWindowClose", "editor.stickyScroll.enabled": false,
      "editor.hover.delay": 60000, "editor.quickSuggestions": { other: "off", comments: "off", strings: "off" },
    },
    setup({ read, write }) {
      write("app.ts", read("app.ts").replace("export class App {", 'export class App {\n  row = { cost: 5, costs: "each" };'));
      const original = read("app.html");
      line = original.slice(0, original.indexOf("</main>")).split("\n").length;
      write("app.html", original.replace("</main>", "${row.cost}\n</main>"));
      return { file: "app.html", anchor: "product-card" };
    },
    async beforeReady(ctx) {
      sample = ctx.sampleRoot;
      actions = await exercise(ctx, line);
      if (server) {
        writeFileSync(path.join(directory, "finished"), String(Date.now()), { flag: "wx" });
        await until("server trace", () => existsSync(path.join(directory, "trace.json")));
      }
      ledger = await support(ctx.page, sample);
    },
    async check() {},
  });
  return correlate(ledger, actions, chronology(sample), clientTrace ? json(path.join(directory, "client.json")) : null);
}

function chronology(sample) {
  const dir = path.join(sample, "profile/logs");
  const files = readdirSync(dir, { recursive: true });
  const stamps = (name, pattern) => {
    const matches = files.filter(p => path.basename(p) === name);
    assert.equal(matches.length, 1, "Ambiguous editor log");
    const lines = readFileSync(path.join(dir, matches[0]), "utf8").split(/\r?\n/);
    return lines.filter(line => pattern.test(line)).map(line => {
      const stamp = Date.parse(line.slice(0, 23).replace(" ", "T"));
      assert(Number.isFinite(stamp), "Unrecognized editor log clock");
      return stamp;
    });
  };
  const resolved = stamps("Aurelia LS (Client).log", /resolved server module:/);
  assert.equal(resolved.length, 1);
  return {
    resolved: resolved[0],
    invoked: stamps("exthost.log", /\[AureliaEffect\.aurelia-2\] INVOKE provider .*provideHover/i),
    commands: stamps("renderer.log", /CommandService#executeCommand editor\.action\.showHover/),
  };
}

// Two disjoint, focused action windows. No joining by "nearest request".
// Ambiguity, evicted history, cancelled provider or retry collisions fail.
export function correlate(ledger, actions, chronology, diagnostic = null) {
  const { recent, omittedReads } = ledger;
  assert.equal(omittedReads, 0, "Editor ledger was truncated");
  assert.deepEqual(actions.map(a => a.name), ["tag", "member"]);
  const { commands, invoked, resolved } = chronology;
  assert.equal(commands.length, actions.length);
  assert.equal(invoked.length, actions.length);
  assert([resolved, ...commands, ...invoked].every(Number.isFinite));
  assert(recent.every((r, i) => Number.isSafeInteger(r.logicalRequest) && r.logicalRequest > 0
    && (!i || recent[i - 1].logicalRequest < r.logicalRequest)), "Ambiguous logical requests");
  const workers = new Set(recent.flatMap(r => r.attempts.map(a => a.workerInstance)).filter(id => id != null));
  assert.equal(workers.size, 1, "Multiple or missing Workers");
  const [worker] = workers;
  assert(Number.isSafeInteger(worker) && worker > 0);
  if (diagnostic) {
    assert.equal(diagnostic.dropped, 0);
    assert.equal(recent.length, diagnostic.reads.length);
    const ids = new Set();
    for (const [i, row] of recent.entries()) {
      const observed = diagnostic.reads[i];
      assert.equal(row.logicalRequest, observed.logicalRequest);
      assert.equal(row.attempts.length, observed.attempts.length);
      for (const [j, attempt] of row.attempts.entries()) {
        const { worker: instance, id } = observed.attempts[j];
        assert.equal(attempt.workerInstance ?? null, instance ?? null);
        if (instance == null) continue;
        assert(Number.isSafeInteger(id) && id >= 0 && !ids.has(id), "Ambiguous Worker id");
        ids.add(id);
      }
    }
  }
  const providers = recent.filter(r => r.method === "textDocument/hover");
  assert.equal(providers.length, actions.length, "Unpaired hover calls");
  const gestures = actions.map(({ name, elapsedMs, chordMs }, i) => {
    assert(commands[i] <= invoked[i] && (i === actions.length - 1 || invoked[i] < commands[i + 1]));
    const r = providers[i];
    assert.equal(r.origin, "provider");
    assert.equal(r.outcome, "returned");
    assert.equal(r.omittedAttempts, 0);
    assert([r.elapsedMs, elapsedMs, chordMs].every(n => Number.isFinite(n) && n >= 0));
    assert(r.attempts.length && r.attempts.every(a => a.workerInstance === worker));
    assert.equal(r.attempts.at(-1).rpcOutcome, "resolved");
    assert(r.elapsedMs <= elapsedMs + 1 && elapsedMs >= chordMs && chordMs >= 0);
    return { name, logicalRequest: r.logicalRequest, elapsedMs, chordMs,
      dispatchToProviderMs: invoked[i] - commands[i], beforeClient: invoked[i] < resolved };
  });
  return { recent, omittedReads, worker, gestures, ...(diagnostic && { diagnostic }) };
}
