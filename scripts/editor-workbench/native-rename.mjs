// Opt-in: provide both archives. Don't download or install extensions on the user's profile.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildInstallInvocation, runChildProcess } from "../../packages/vscode/scripts/verify-installed-vsix.mjs";
import { installWorkbench } from "./install.mjs";
import { f2 } from "./journeys.mjs";
import { renameRefusal, runWindow, saveAll, until } from "./window.mjs";

const { values } = parseArgs({ options: {
  code: { type: "string" }, vsix: { type: "string" }, "native-vsix": { type: "string" },
  "extension-root": { type: "string" },
} });
assert.equal(process.platform, "win32");
assert(values.code && values.vsix && values["native-vsix"], "Pass --code, --vsix and --native-vsix");
const vscodeExecutablePath = realpathSync(values.code);
const outputRoot = mkdtempSync(path.join(tmpdir(), "aurelia-native-rename-"));
console.log("Native rename evidence:", outputRoot);
const nativeBytes = readFileSync(values["native-vsix"]);
const nativeSha256 = createHash("sha256").update(nativeBytes).digest("hex");
// Pin the provider too: a run with just VS Code's built-in TypeScript can't exercise this conflict.
assert.equal(nativeSha256, "9d1e72f3927e03e0ec74740cad1a8986f9a73f35e9a6b460ab5bbd820343ebc0",
  "Expected the TypeScriptTeam.native-preview 1.0.2 Windows x64 archive");
const { window, version, artifactSha256, verify } = await installWorkbench({
  vscodeExecutablePath, outputRoot, artifactPath: realpathSync(values.vsix),
  extensionRoot: values["extension-root"] && realpathSync(values["extension-root"]),
});
const artifactPath = path.join(outputRoot, "typescript-native.vsix");
writeFileSync(artifactPath, nativeBytes);
const electron = createRequire(new URL("../../packages/vscode/package.json", import.meta.url))("@vscode/test-electron");
const layout = { extensionsDirectory: window.extensionsDirectory, userDataDirectory: path.join(outputRoot, "installer") };
const result = await runChildProcess(buildInstallInvocation({ electron, vscodeExecutablePath, resolvedVersion: version, artifactPath, layout }));
assert.equal(result.exitCode, 0, String(result.stderr));

const receipt = { version, artifactSha256, nativeSha256, before: verify() };
const name = "typescript-native";
function trace() {
  const root = path.join(outputRoot, name, "profile/logs");
  const logs = readdirSync(root, { recursive: true }).filter(file => path.basename(file) === "TypeScript 7.log");
  return logs.map(file => readFileSync(path.join(root, file), "utf8")).join("\n");
}

async function check({ page, read, snap }) {
  const script = read("app.ts");
  const template = read("app.html");
  // Open the template first: the native provider can register last and take
  // precedence on script F2 even when the member also occurs in the template.
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+i");
  await page.locator(".monaco-hover:visible").getByText(/greeting/u).first().waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("F12");
  await until("Aurelia definition", async () => (await page.title()).startsWith("app.ts"));
  await until("native language server", () => trace().includes('"version": "7.0.2"'));
  const resolved = trace().match(/Resolved to (.+)/u)?.[1];
  assert(resolved, "No native TypeScript executable");
  const server = path.join(layout.extensionsDirectory, "typescriptteam.native-preview-1.0.2",
    "node_modules/@typescript/typescript-win32-x64/lib/tsc.exe");
  assert.equal(realpathSync(resolved).toLowerCase(), realpathSync(server).toLowerCase());
  receipt.nativeServer = server;

  await f2(page, "greeting", "item");
  const blocked = renameRefusal(page, "item");
  await until("refusal or partial rename", async () => await blocked.isVisible() || await page.locator(".tab.dirty").count());
  await snap("refused");
  assert(await blocked.isVisible(), "Expected an explicit refusal of repeat-local capture");
  assert.match(await blocked.innerText(), /Cannot rename “greeting” to “item”: name conflict\./u);
  assert.equal(await page.locator(".tab.dirty").count(), 0);
  assert.equal(read("app.ts"), script);
  assert.equal(read("app.html"), template);

  // VS Code can persist a refactoring before the next renderer observation.
  // Assert the result, not a transient dirty tab.
  const persist = async (label, expectedScript, expectedTemplate) => {
    const saved = () => read("app.ts") === expectedScript && read("app.html") === expectedTemplate;
    await until(label + " applied", async () => saved() || await page.locator(".tab.dirty").count());
    await saveAll(page);
    await until(label + " exact files", saved);
    await snap(label);
  };
  await f2(page, "greeting", "salute");
  await persist("saved", script.replaceAll("greeting", "salute"), template.replaceAll("greeting", "salute"));
  await page.keyboard.press("Control+z");
  await persist("undo", script, template);

  const line = script.slice(0, script.indexOf("const localValue")).split("\n").length;
  await page.keyboard.press("Control+g");
  const input = page.locator(".quick-input-widget input:visible:not([type=checkbox])").first();
  await input.fill(":" + line + ":8");
  await input.press("Enter");
  await input.waitFor({ state: "hidden" });
  await f2(page, "localValue", "renamedLocal");
  await persist("local", script.replaceAll("localValue", "renamedLocal"), template);
  await until("native local rename", () => trace().split(/\r?\n(?=\d{4}-\d\d-\d\d )/u).some(entry =>
    entry.includes("Sending request 'textDocument/rename - ") && entry.includes('"newName": "renamedLocal"')));
}

try {
  await runWindow(window, name, {
    traceExtension: "typescriptteam.native-preview",
    settings: { "js/ts.experimental.useTsgo": true, "js/ts.trace.server": "verbose", "js/ts.contentMappers.enabled": false },
    setup({ read, write }) {
      write("app.ts", read("app.ts").replace("export class App {",
        "export class App {\n  greeting = 'Hello';\n  items = ['hello'];")
        + "\nvoid new App().greeting;\nconst localValue = 1;\nvoid localValue;\n");
      write("app.html", read("app.html").replace("<main>",
        '<main>\n  <span repeat.for="item of items">${greeting}</span>'));
      return { file: "app.html", anchor: "greeting" };
    },
    check,
  });
  receipt.passed = true;
} finally {
  receipt.after = verify();
  assert.deepEqual(receipt.after, receipt.before);
  writeFileSync(path.join(outputRoot, "result.json"), JSON.stringify(receipt, null, 2));
}
console.log("Native F2, refusal, undo and ordinary local rename passed.");
