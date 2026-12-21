import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expectedArchiveEntries, inspectVsixBuffer } from "../../packages/vscode/scripts/vsix-artifact.mjs";
import {
  archivedInventoryVerifier, buildInstallInvocation, discoverInstalledProduct, installedPackageManifestProfile,
  runChildProcess, verifyInstalledInventory,
} from "../../packages/vscode/scripts/verify-installed-vsix.mjs";

function inspectLocalBuild(bytes, extensionRoot) {
  if (!extensionRoot) return inspectVsixBuffer(bytes);
  // --extension-root may belong to a different worktree. Check the bundled
  // TypeScript against that checkout, not the one running the UI driver.
  const repoRoot = path.resolve(extensionRoot, "../..");
  assert.notEqual(repoRoot, path.parse(repoRoot).root, "Expected a checkout, not a drive root");
  assert.equal(extensionRoot, path.join(repoRoot, "packages", "vscode"),
    "Pass the building checkout's packages/vscode directory");
  const expectedEntries = expectedArchiveEntries(extensionRoot, { repoRoot });
  return inspectVsixBuffer(bytes, { extensionRoot, repoRoot, expectedEntries });
}

export async function installWorkbench({ vscodeExecutablePath, outputRoot, artifactPath, extensionRoot, reference }) {
  const bytes = readFileSync(artifactPath);
  const inspection = reference ?? await inspectLocalBuild(bytes, extensionRoot);
  const check = reference
    ? await archivedInventoryVerifier(reference, bytes)
    : (...args) => verifyInstalledInventory(inspection, ...args);
  assert.equal(inspection.identity.id.toLowerCase(), "aureliaeffect.aurelia-2");
  const artifactSha256 = reference ? reference.artifact.sha256 : inspection.artifactSha256;
  const electron = createRequire(new URL("../../packages/vscode/package.json", import.meta.url))("@vscode/test-electron");
  const extensionsDirectory = path.join(outputRoot, "extensions");
  const layout = { extensionsDirectory, userDataDirectory: path.join(outputRoot, "installer") };
  for (const dir of Object.values(layout)) mkdirSync(dir);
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
  const invocation = buildInstallInvocation({ electron, vscodeExecutablePath, resolvedVersion: version, artifactPath, layout });
  const installWindow = { startedEpochMilliseconds: Date.now() };
  const result = await runChildProcess(invocation);
  installWindow.completedEpochMilliseconds = Date.now();
  assert.equal(result.exitCode, 0, String(result.stderr));
  const product = discoverInstalledProduct(extensionsDirectory, inspection.identity);
  const profile = version === "1.91.0" ? installedPackageManifestProfile.Minimum191 : installedPackageManifestProfile.Current;
  const extensionPath = product.extensionPath;
  const verify = () => check(extensionPath, installWindow, version, profile);
  return { version, artifactSha256, verify, window: { outputRoot, extensionsDirectory, vscodeExecutablePath, extensionPath, version } };
}
