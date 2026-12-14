// Ordinary VS Code windows, not Extension Development Hosts. Run explicitly;
// see README.md for the difference from the installed extension-host suite.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { installWorkbench } from "./install.mjs";
import { runWindow } from "./window.mjs";
import { journeys } from "./journeys.mjs";

const { values } = parseArgs({ options: {
  code: { type: "string" }, vsix: { type: "string" }, only: { type: "string" },
  "extension-root": { type: "string" },
} });
assert.ok(values.code && values.vsix, "Specify --code <Code.exe> --vsix <local.vsix> [--only <journey>]");
assert.equal(process.platform, "win32", "This workbench driver uses Windows shortcuts and packaging");
const names = values.only ? [values.only] : Object.keys(journeys);
for (const name of names) assert.ok(Object.hasOwn(journeys, name), "Unknown journey: " + name);

const vscodeExecutablePath = realpathSync(values.code);
const outputRoot = mkdtempSync(path.join(tmpdir(), "aurelia-workbench-"));
console.log("Private workbench evidence:", outputRoot);
const { version, artifactSha256, verify, window } = await installWorkbench({
  vscodeExecutablePath, outputRoot, artifactPath: path.resolve(values.vsix),
  extensionRoot: values["extension-root"] && realpathSync(values["extension-root"]),
});
const receipt = {
  version, vscodeExecutablePath, extensionPath: window.extensionPath, artifactSha256,
  before: verify(), completed: [],
};
const save = () => writeFileSync(path.join(outputRoot, "result.json"), JSON.stringify(receipt, null, 2));
save();
try {
  for (const name of names) {
    console.log("Starting", version, name);
    await runWindow(window, name, journeys[name]);
    receipt.completed.push(name);
    save();
  }
} finally {
  receipt.after = verify();
  save();
}
console.log("Passed", receipt.completed.join(", "));
