// Ordinary VS Code windows, not Extension Development Hosts. Run explicitly;
// see README.md for the difference from the installed extension-host suite.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { inspectVsixBuffer } from "../../packages/vscode/scripts/vsix-artifact.mjs";
import {
  buildInstallInvocation, discoverInstalledProduct, installedPackageManifestProfile,
  runChildProcess, verifyInstalledInventory,
} from "../../packages/vscode/scripts/verify-installed-vsix.mjs";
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

const vscodeExecutablePath = path.resolve(values.code);
const artifactPath = path.resolve(values.vsix);
const inspection = await inspectVsixBuffer(readFileSync(artifactPath), {
  extensionRoot: values["extension-root"] && path.resolve(values["extension-root"]),
});
const electron = createRequire(new URL("../../packages/vscode/package.json", import.meta.url))("@vscode/test-electron");
const outputRoot = mkdtempSync(path.join(tmpdir(), "aurelia-workbench-"));
console.log("Private workbench evidence:", outputRoot);
const extensionsDirectory = path.join(outputRoot, "extensions");
const layout = { extensionsDirectory, userDataDirectory: path.join(outputRoot, "installer") };
for (const dir of Object.values(layout)) mkdirSync(dir);
const invocation = buildInstallInvocation({ electron, vscodeExecutablePath, artifactPath, layout });
const installWindow = { startedEpochMilliseconds: Date.now() };
const result = await runChildProcess(invocation);
installWindow.completedEpochMilliseconds = Date.now();
assert.equal(result.exitCode, 0, String(result.stderr));
const product = discoverInstalledProduct(extensionsDirectory, inspection.identity);

// Windows builds keep the application resources either next to Code.exe
// or one level below it in a revision-named directory.
const bin = path.dirname(vscodeExecutablePath);
const builds = [bin, ...readdirSync(bin).filter(s => /^[a-f0-9]{10}$/iu.test(s)).map(s => path.join(bin, s))];
const versions = builds.flatMap(dir => {
  try {
    return [JSON.parse(readFileSync(path.join(dir, "resources/app/package.json"), "utf8")).version];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
});
assert.equal(versions.length, 1, "Use a single extracted VS Code archive");
const [version] = versions;
const profile = version === "1.91.0" ? installedPackageManifestProfile.Minimum191 : installedPackageManifestProfile.Current;
const verify = () => verifyInstalledInventory(inspection, product.extensionPath, installWindow, version, profile);
const receipt = {
  version, vscodeExecutablePath, extensionPath: product.extensionPath, artifactSha256: inspection.artifactSha256,
  before: verify(), completed: [],
};
const save = () => writeFileSync(path.join(outputRoot, "result.json"), JSON.stringify(receipt, null, 2));
save();
try {
  for (const name of names) {
    console.log("Starting", version, name);
    await runWindow({ outputRoot, extensionsDirectory, vscodeExecutablePath, extensionPath: product.extensionPath },
      name, journeys[name]);
    receipt.completed.push(name);
    save();
  }
} finally {
  receipt.after = verify();
  save();
}
console.log("Passed", receipt.completed.join(", "));
