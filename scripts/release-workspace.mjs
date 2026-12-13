import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspaceFixture = fileURLToPath(new URL('../fixtures/release-workspace/', import.meta.url));
const conventionFixture = fileURLToPath(new URL(
  '../packages/semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url,
));
const versionFixture = fileURLToPath(new URL('../fixtures/release-versions/app/', import.meta.url));

// Pin the entire closure per app. Pinning only the umbrella can split even one
// RC into several copies of the kernel when npm hoists a different sibling.
export const versionPackages = [
  'aurelia',
  ...[
    'kernel', 'metadata', 'platform', 'platform-browser', 'runtime', 'runtime-html',
    'expression-parser', 'template-compiler', 'fetch-client', 'router', 'route-recognizer',
    'vite-plugin', 'plugin-conventions',
  ].map(name => '@aurelia/' + name),
];

/** Stage the same authored files for the installed editor and MCP clients. Callers supply dependencies. */
export function stageReleaseWorkspace(workspaceRoot, { typeScriptVersion } = {}) {
  const conventionRoot = path.join(workspaceRoot, 'apps/convention');
  const inlineRoot = path.join(workspaceRoot, 'apps/inline');
  const libraryRoot = path.join(workspaceRoot, 'vendor/card-kit');
  const copy = { recursive: true, filter: file => path.basename(file) !== 'node_modules' };
  cpSync(workspaceFixture, workspaceRoot, copy);
  for (const entry of ['package.json', 'tsconfig.json', 'vite.config.ts', 'src']) {
    cpSync(path.join(conventionFixture, entry), path.join(conventionRoot, entry), copy);
  }
  if (typeScriptVersion != null) {
    const manifestPath = path.join(conventionRoot, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const inlineManifest = JSON.parse(readFileSync(path.join(inlineRoot, 'package.json'), 'utf8'));
    manifest.dependencies.aurelia = inlineManifest.dependencies.aurelia;
    manifest.devDependencies['@aurelia/vite-plugin'] = inlineManifest.dependencies.aurelia;
    manifest.devDependencies.typescript = typeScriptVersion;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  return { conventionRoot, inlineRoot, libraryRoot };
}

/** Separate, opt-in routed fixture. Callers install in an empty external directory. */
export function stageVersionApp(root, { version, overrides = {}, typeScriptVersion = '5.9.3' }) {
  const dependencies = Object.fromEntries(versionPackages.map(name => [name, overrides[name] ?? version]));
  cpSync(versionFixture, root, { recursive: true, filter: file => path.basename(file) !== 'node_modules' });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'review-' + path.basename(root),
    private: true,
    type: 'module',
    dependencies,
    devDependencies: { typescript: typeScriptVersion, vite: '7.3.8' },
  }, null, 2) + '\n');
  return root;
}

export function stageVersionWorkspace(root, {
  alpha = { version: '2.0.0-rc.1' },
  beta = { version: '2.0.0-rc.2' },
} = {}) {
  const alphaRoot = stageVersionApp(path.join(root, 'apps/alpha'), alpha);
  const betaRoot = stageVersionApp(path.join(root, 'apps/beta'), beta);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'release-versions', private: true, workspaces: ['apps/*'],
  }, null, 2) + '\n');
  return { alphaRoot, betaRoot };
}
