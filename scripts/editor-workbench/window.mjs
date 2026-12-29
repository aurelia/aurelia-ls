import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { editorProfileArguments } from "../../packages/vscode/scripts/editor-profile.mjs";
import {
  prepareWorkspaceDependencies, readClientLogEvidence,
} from "../../packages/vscode/scripts/collect-extension-host-tails.mjs";

const fixture = fileURLToPath(new URL(
  "../../packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/", import.meta.url,
));
const settings = {
  "telemetry.telemetryLevel": "off", "update.mode": "none", "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false, "extensions.ignoreRecommendations": true,
  "typescript.disableAutomaticTypeAcquisition": true, "workbench.startupEditor": "none",
  "git.enabled": false, "files.autoSave": "off", "editor.formatOnSave": false,
  "editor.minimap.enabled": false, "workbench.secondarySideBar.defaultVisibility": "hidden",
  "window.dialogStyle": "custom", "chat.disableAIFeatures": true,
};

export async function until(description, read) {
  const end = Date.now() + 45_000;
  do {
    const value = await read();
    if (value) return value;
    await delay(120);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + description);
}

export async function command(page, name) {
  await page.keyboard.press("F1");
  const input = page.locator(".quick-input-widget input:visible").first();
  await input.fill(">" + name);
  await page.locator(".quick-input-widget:visible").getByText(name, { exact: true }).first().waitFor();
  await input.press("Enter");
}

// A preparation warning (or a previous attempt) can still be visible on
// submit. A refusal must identify the name we actually asked to use.
export function renameRefusal(page, proposed) {
  return page.locator(".notifications-toasts")
    .getByText(/Cannot rename |No rename to |Aurelia rename blocked to /u)
    .filter({ hasText: "“" + proposed + "”" }).first();
}

export async function saveAll(page) {
  await page.keyboard.press("Control+k");
  await page.keyboard.press("s");
  await page.locator(".tabs-container .tab.dirty").first().waitFor({ state: "hidden" });
}

// Undo can restore a closed file's buffer before the workbench adds its
// editor to Save All. Waiting for the first dirty tab can miss other files.
// Check the targets of the current step, not the whole fixture.
export async function saveRename({ page, read }, expected, label) {
  const targets = Object.entries(expected);
  const dirty = page.locator(".tabs-container .tab.dirty");
  for (const [file, text] of targets) {
    await until(`${label}: ${file} saved or ready to save`, async () =>
      read(file) === text || await dirty.filter({ hasText: file }).count());
  }
  await saveAll(page);
  await until(label + ": exact files", () => targets.every(([file, text]) => read(file) === text));
}

// Only the new process's own private data directory / captured stderr can
// supply the ephemeral endpoint. Never attach to a user's existing session.
function endpoint(data, log) {
  const file = path.join(data, "DevToolsActivePort");
  const port = existsSync(file) ? readFileSync(file, "utf8").split("\n")[0]
    : readFileSync(log, "utf8").match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/u)?.[1];
  return port && Number(port) > 0 && "http://127.0.0.1:" + Number(port);
}

export async function runWindow(install, name, journey) {
  const { outputRoot, extensionsDirectory, vscodeExecutablePath, extensionPath } = install;
  const sampleRoot = path.join(outputRoot, name);
  const workspaceRoot = path.join(sampleRoot, "app");
  const userDataDirectory = path.join(sampleRoot, "profile");
  const workspace = { outputRoot, sampleRoot, workspaceRoot, userDataDirectory };
  mkdirSync(sampleRoot);
  mkdirSync(workspaceRoot);
  const stage = name => {
    const root = path.join(workspaceRoot, name);
    if (name) mkdirSync(root);
    for (const file of ["package.json", "tsconfig.json", "src"]) {
      cpSync(path.join(fixture, file), path.join(root, file), { recursive: true });
    }
    if (name) {
      const file = path.join(root, "package.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), name }));
    }
    prepareWorkspaceDependencies({ ...workspace, workspaceRoot: root });
    const read = rel => readFileSync(path.join(root, "src", rel), "utf8");
    const write = (rel, text) => writeFileSync(path.join(root, "src", rel), text);
    return { root, read, write, ...journey.setup({ read, write, name }) };
  };
  const { root, file, anchor, offset = 1, read, write } = stage(journey.nested ? "north" : "");
  const sibling = journey.nested ? stage("south") : null;
  const start = read(file);
  const index = start.indexOf(anchor);
  assert.notEqual(index, -1, "Missing cursor anchor: " + anchor);
  const prefix = start.slice(0, index + offset).split("\n");
  const at = path.join(root, "src", file) + ":" + prefix.length + ":" + (prefix.at(-1).length + 1);
  mkdirSync(path.join(userDataDirectory, "User"), { recursive: true });
  writeFileSync(path.join(userDataDirectory, "User/settings.json"), JSON.stringify({ ...settings, ...journey.settings }, null, 2));
  const args = [
    workspaceRoot, "--goto", at, "--headless", "--new-window", "--disable-gpu",
    "--skip-welcome", "--skip-release-notes", "--disable-telemetry", "--disable-workspace-trust",
    ...(journey.traceExtension ? ["--log", journey.traceExtension + ":trace"] : []),
    ...(install.development ? ["--extensionDevelopmentPath=" + extensionPath,
      "--disable-background-networking", "--proxy-server=http://127.0.0.1:9", "--log=trace"] : []),
    ...editorProfileArguments(userDataDirectory, extensionsDirectory, install.version),
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
  ];
  const env = { ...process.env, AURELIA_LS_FORCE_IPC_TRANSPORT: "0" };
  if (install.development) {
    for (const key of Object.keys(env)) {
      if (/^(VSCODE_|AURELIA_LS_|NODE_OPTIONS|ELECTRON_RUN_AS_NODE)/i.test(key)) delete env[key];
    }
    Object.assign(env, { HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost" });
    for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR"]) {
      env[key] = path.join(sampleRoot, key.toLowerCase());
      mkdirSync(env[key], { recursive: true });
    }
  }
  for (const key of ["ELECTRON_RUN_AS_NODE", "VSCODE_IPC_HOOK_CLI", "VSCODE_CWD", "VSCODE_NLS_CONFIG", "AURELIA_LS_SERVER_PATH"]) {
    delete env[key];
  }
  const log = path.join(sampleRoot, "code.log");
  const fd = openSync(log, "wx");
  const child = spawn(vscodeExecutablePath, args, { cwd: workspaceRoot, env, windowsHide: true, stdio: ["ignore", fd, fd] });
  const exited = new Promise(resolve => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  let browser, page;
  const snap = async label => {
    const base = path.join(sampleRoot, label);
    writeFileSync(base + ".txt", await page.locator("body").innerText());
    await page.screenshot({ path: base + ".png" });
  };
  try {
    const port = await until("local workbench", () => {
      assert.equal(child.exitCode, null, "Workbench exited before startup: " + log);
      return endpoint(userDataDirectory, log);
    });
    browser = await chromium.connectOverCDP(port, { timeout: 15_000 });
    page = await until("renderer", () => browser.contexts().flatMap(c => c.pages())
      .find(p => p.url().includes("workbench")));
    page.setDefaultTimeout(30_000);
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.locator(".monaco-editor .view-lines .view-line").first().waitFor();
    // A trace of an original gesture must start before the usual readiness
    // and screenshot barriers. Still verify the activated server afterwards.
    const clientLog = () => readClientLogEvidence(workspace).raw;
    if (journey.beforeReady) await journey.beforeReady({ page, read, clientLog, sampleRoot });
    const server = path.join(extensionPath, "dist/server/main.cjs");
    const active = () => readClientLogEvidence(workspace).raw?.includes("[features] activating: rename.tsPropagate");
    await until("server from the installed extension", () =>
      readClientLogEvidence(workspace).raw?.toLowerCase().includes(server.toLowerCase()));
    if (!journey.onOpen) await until("Aurelia rename registration", active);
    if (!journey.beforeReady) await snap("start");
    if (journey.onOpen) writeFileSync(path.join(sampleRoot, "phase.txt"),
      active() ? "normal registration already logged" : "before normal registration log");
    const changeActivation = mode => {
      const config = path.join(workspaceRoot, ".vscode");
      mkdirSync(config, { recursive: true });
      writeFileSync(path.join(config, "settings.json"), JSON.stringify({ "aurelia.activationMode": mode }));
    };
    await journey.check({ page, read, write, snap, sibling, changeActivation, clientLog: () => readClientLogEvidence(workspace).raw });
  } catch (error) {
    if (page) await snap("failed").catch(() => undefined);
    throw error;
  } finally {
    if (browser) {
      try {
        const session = await browser.newBrowserCDPSession();
        await session.send("Browser.close");
      } catch { /* The renderer can disconnect during shutdown. */ }
      await browser.close().catch(() => undefined);
    }
    await Promise.race([exited, delay(6_000, undefined, { ref: false })]);
    if (child.exitCode == null && child.signalCode == null) child.kill();
    closeSync(fd);
  }
  const logs = readClientLogEvidence(workspace);
  assert.deepEqual(logs.validationIssues, []);
}
