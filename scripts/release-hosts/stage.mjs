import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { stageRoutedReleaseWorkspace, versionPackages } from '../release-workspace.mjs';
import { checkPublishedPackage } from '../release-versions-matrix.mjs';
import { checkCensus } from '../release-versions-targets.mjs';
import { install, read, sha, write } from './install.mjs';

export function stage(typeScriptVersion, templateImport = false) {
  assert.ok(['5.9.3', '6.0.3'].includes(typeScriptVersion));
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia boards-')));
  const roots = stageRoutedReleaseWorkspace(root, { typeScriptVersion });
  if (templateImport) {
    const view = path.join(roots.alphaRoot, 'src/app.html');
    const script = readFileSync(path.join(roots.betaRoot, 'src/main.ts'), 'utf8');
    assert.ok(!script.includes('ReleaseCard'));
    writeFileSync(path.join(roots.alphaRoot, 'src/main.ts'), script);
    writeFileSync(view, '<import from="@release/card-kit"></import>\n' + readFileSync(view, 'utf8'));
  }
  return { root, ...roots, typeScriptVersion, templateImport };
}

export function installApps(roots, offline) {
  install(roots.root, offline);
  return inspectApps(roots);
}

export function inspectApps({ root, alphaRoot, betaRoot, libraryRoot, typeScriptVersion }) {
  const census = read(new URL('../release-census.json', import.meta.url));
  checkCensus(census);
  const lock = path.join(root, 'package-lock.json');
  const entries = read(lock).packages;
  const packages = {};
  for (const [label, app] of Object.entries({ alpha: alphaRoot, beta: betaRoot })) {
    const resolve = createRequire(path.join(app, 'src/main.ts')).resolve;
    const compiler = realpathSync(resolve('typescript/package.json'));
    assert.equal(read(compiler).version, typeScriptVersion);
    const version = label === 'alpha' ? '2.0.0-rc.1' : '2.0.0-rc.2';
    const selected = {};
    for (const name of versionPackages) {
      const file = realpathSync(resolve(name));
      const folder = path.resolve(path.dirname(file), '../..');
      const key = path.relative(root, folder).split(path.sep).join('/');
      const pkg = read(path.join(folder, 'package.json'));
      assert.equal(pkg.name, name);
      assert.equal(pkg.version, version);
      assert.equal(entries[key]?.version, version);
      assert.ok(!entries[key].link);
      const { integrity, resolved } = entries[key];
      const esm = sha(path.join(folder, pkg.module));
      checkPublishedPackage(census, folder, { name, version, integrity, resolved, esmSha256: esm });
      selected[name] = { key, version, integrity, esm };
    }
    for (const [owner, dependency] of [['router', 'route-recognizer'], ['router', 'runtime-html'],
      ['runtime-html', 'template-compiler'], ['vite-plugin', 'plugin-conventions']]) {
      const importer = createRequire(resolve('@aurelia/' + owner));
      const specifier = '@aurelia/' + dependency;
      assert.equal(realpathSync(importer.resolve(specifier)), realpathSync(resolve(specifier)));
    }
    packages[label] = { compiler, selected, source: sha(path.join(app, 'src/app.html')) };
  }
  assert.equal(realpathSync(path.join(root, 'node_modules/@release/card-kit')), libraryRoot);
  return { lock: sha(lock), packages };
}

if (existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    typescript: { type: 'string', default: '5.9.3' }, offline: { type: 'boolean' }, 'template-import': { type: 'boolean' },
  } });
  const app = stage(values.typescript, values['template-import']);
  const receipt = path.join(path.dirname(app.root), path.basename(app.root) + '.json');
  write(receipt, { ...app, ...installApps(app, values.offline) });
  console.log(JSON.stringify({ ...app, receipt }));
}
