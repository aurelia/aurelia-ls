// Build the packages first. Only the staged manifests are changed; no install, link or publish here.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

const packages = resolve(import.meta.dirname, '../..');
const destination = resolve(process.argv[2] ?? join(packages, 'aot-vite/.release'));
const framework = '2.0.0-rc.2';
const stage = mkdtempSync(join(tmpdir(), 'aurelia-aot-pack-'));

try {
  mkdirSync(destination, { recursive: true });
  const provider = join(stage, 'aot');
  const adapter = join(stage, 'aot-vite');
  const runtime = stagePackage('semantic-runtime', join(provider, 'node_modules/@aurelia-ls/semantic-runtime'));
  stagePackage('aot', provider, {
    '@aurelia/kernel': framework,
    [runtime.name]: runtime.version,
  }, runtime);
  stagePackage('aot-vite', adapter, { '@aurelia/vite-plugin': framework });

  const result = { framework, packages: [pack(provider), pack(adapter)] };
  writeFileSync(join(destination, 'manifest.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ destination, ...result }, null, 2));
} finally {
  rmSync(stage, { recursive: true, force: true });
}

function stagePackage(folder, target, external = {}, bundled) {
  const root = join(packages, folder);
  const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const { name, version, description, type, main, types, exports, engines, peerDependencies } = source;
  for (const specifier of Object.keys(external)) {
    assert.match(source.dependencies[specifier], /^(?:link|workspace):/, `Check changed ${specifier} contract`);
  }
  // npm assumes a bundled dependency also contains its transitive dependencies.
  // The runtime here contains only our own outputs. Resolve its registry dependencies once, via the provider.
  const dependencies = { ...source.dependencies, ...external };
  for (const [specifier, range] of Object.entries(bundled?.dependencies ?? {})) {
    dependencies[specifier] ??= range;
    assert.equal(dependencies[specifier], range, `Conflicting bundled dependency: ${specifier}`);
  }
  const manifest = {
    name, version, private: true, description, type, main, types, exports, engines,
    dependencies, peerDependencies, bundledDependencies: bundled && [bundled.name],
  };
  for (const spec of Object.values({ ...manifest.dependencies, ...peerDependencies })) {
    assert.doesNotMatch(spec, /^(?:file|workspace|link):|[/\\]/, `Non-portable dependency in ${name}`);
  }
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  // Only current production sources: exclude stale tsc outputs and the browser/JIT oracles.
  for (const file of readdirSync(join(root, 'src'), { recursive: true })) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts') || file.startsWith('testing' + sep)) continue;
    const stem = join('out', file.slice(0, -3));
    mkdirSync(dirname(join(target, stem)), { recursive: true });
    copyFileSync(join(root, stem + '.d.ts'), join(target, stem + '.d.ts'));
    const code = readFileSync(join(root, stem + '.js'), 'utf8');
    writeFileSync(join(target, stem + '.js'), code.replace(/\/\/# sourceMappingURL=.+\.map\s*$/, '\n'));
  }
  return manifest;
}

function pack(cwd) {
  const [{ name, version, filename, size, bundled }] = JSON.parse(execSync('npm pack --json --ignore-scripts', {
    cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  }));
  const path = join(destination, filename);
  copyFileSync(join(cwd, filename), path, constants.COPYFILE_EXCL);
  return { name, version, filename, size, bundled, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
}
