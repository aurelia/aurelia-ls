import { fullEndpoint } from './release-versions-freeze.mjs';
// Isolate webpack's hot application path. No dev-server fallback reload masks an aborted update.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { published } from './release-versions-matrix.mjs';
import { toolingMatrix } from './release-versions-tooling.mjs';
import { sha, write } from './release-hosts/install.mjs';

const matrix = toolingMatrix();
const loader = '@aurelia/webpack-loader';
const tools = { webpack: '5.109.2', 'ts-loader': '9.5.4', typescript: '5.9.3' };

function stage(dir, label, version, loaderVersion) {
  // Pin the browser graph as well. In the skew control, only the loader and
  // its build-time dependencies may come from the older release.
  const runtime = matrix.census.releases[version].packages.aurelia.manifest.dependencies;
  const dependencies = { aurelia: version, ...runtime, [loader]: loaderVersion, ...tools };
  if (fullEndpoint(label)) {
    for (const name of ['aurelia', ...Object.keys(runtime), loader, '@aurelia/plugin-conventions']) {
      dependencies[name] = matrix.dependency(label, name, version);
    }
  }
  write(path.join(dir, 'package.json'), { name: 'webpack-probe', private: true, dependencies });
  const packages = matrix.install(dir, label);
  const lock = path.join(dir, 'package-lock.json');
  for (const [name, wanted] of Object.entries(dependencies)) {
    assert.equal(packages['node_modules/' + name].version, wanted.startsWith('file:') ? version : wanted);
  }
  for (const [id, entry] of Object.entries(packages)) {
    const name = id.split('node_modules/').at(-1);
    if (!name.startsWith('@aurelia/') && name !== 'aurelia') continue;
    const browserPackage = id === 'node_modules/' + name && (name === 'aurelia' || Object.hasOwn(runtime, name));
    assert.equal(entry.version, browserPackage ? version : loaderVersion);
  }
  const conventions = createRequire(path.join(dir, 'node_modules', loader, 'dist/cjs/index.cjs')).resolve('@aurelia/plugin-conventions');
  if (fullEndpoint(label)) {
    assert.equal(conventions, path.join(dir, 'node_modules/@aurelia/plugin-conventions/dist/cjs/index.cjs'));
  } else {
    assert.equal(sha(conventions), matrix.census.releases[loaderVersion].packages['@aurelia/plugin-conventions'].files['dist/cjs/index.cjs']);
  }
  write(path.join(dir, 'tsconfig.json'), { compilerOptions: { module: 'esnext', target: 'es2021', moduleResolution: 'node' } });
  writeFileSync(path.join(dir, 'app.html'), '<h1>${heading}</h1><input value.bind="query"><output>${query}</output>');
  writeFileSync(path.join(dir, 'index.ts'), `
    import Aurelia from 'aurelia';
    import { App } from './app';
    window.mounts = [];
    window.update = () => module.hot.check(true);
    window.statusOf = () => module.hot.status();
    Aurelia.app(App).start();
  `);
  return sha(lock);
}

function createCompiler(dir) {
  const webpack = createRequire(path.join(dir, 'index.ts'))('webpack');
  return webpack({
    context: dir, mode: 'development', devtool: false, entry: './index.ts',
    recordsPath: path.join(dir, 'records.json'),
    output: { path: path.join(dir, 'dist'), filename: 'main.js', publicPath: '/', chunkLoadTimeout: 15000 },
    resolve: { extensions: ['.ts', '.js'] },
    module: { rules: [
      { test: /\.ts$/, use: [{ loader: 'ts-loader', options: { transpileOnly: true } }, loader], exclude: /node_modules/ },
      { test: /\.html$/, use: loader },
    ] },
    plugins: [new webpack.HotModuleReplacementPlugin()],
  });
}

async function compile(compiler, dir, revision) {
  writeFileSync(path.join(dir, 'app.ts'), `
    export class App {
      query = '';
      get heading() { return 'edit ${revision}'; }
      constructor() {
        window.mounts.push(${revision});
        window.current = this;
      }
    }
  `);
  const stats = await new Promise((resolve, reject) => compiler.run((err, stats) => err ? reject(err) : resolve(stats)));
  assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
  const modules = [...stats.compilation.modules];
  // Prove the loader used by app.ts, and the absence of a nested RC.0 runtime in the skew control.
  const app = modules.find(m => m.resource === path.join(dir, 'app.ts'));
  assert.ok(app.loaders.some(l => l.loader === path.join(dir, 'node_modules', loader, 'dist/cjs/index.cjs')));
  const resources = modules.filter(m => m.resource).map(m => path.relative(dir, m.resource).split(path.sep).join('/'));
  assert.ok(resources.includes('node_modules/@aurelia/runtime-html/dist/esm/index.dev.mjs'));
  for (const resource of resources) {
    if (['index.ts', 'app.ts', 'app.html'].includes(resource)) continue;
    assert.match(resource, /^node_modules\/(?:aurelia|@aurelia\/[\w-]+)\/dist\/esm\/index\.dev\.mjs$/);
  }
  return stats.hash;
}

async function probe(page, dir, loaderVersion) {
  const compiler = createCompiler(dir);
  const errors = [];
  const edits = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'http://hmr.test') return route.abort();
    if (pathname === '/') return route.fulfill({
      contentType: 'text/html', body: '<!doctype html><app></app><script src="/main.js"></script>',
    });
    const file = path.join(dir, 'dist', pathname.slice(1));
    if (/^\/main(?:\.[a-f0-9]+\.hot-update)?\.js(on)?$/.test(pathname) && existsSync(file)) return route.fulfill({ path: file });
    return route.abort();
  });
  async function check(revision, draft, status = 'idle') {
    await page.waitForFunction(draft => document.querySelector('output')?.textContent === draft, draft);
    const state = await page.evaluate(() => ({
      mounts: window.mounts, heading: document.querySelector('h1').textContent,
      input: document.querySelector('input').value, vm: window.current.query,
      output: document.querySelector('output').textContent, status: window.statusOf(),
    }));
    assert.deepEqual(state, {
      mounts: [0, 1, 2].slice(0, revision + 1), heading: 'edit ' + revision,
      input: draft, vm: draft, output: draft, status,
    });
    return state;
  }
  try {
    const initialHash = await compile(compiler, dir, 0);
    await page.goto('http://hmr.test/');
    edits.push({ hash: initialHash, ...await check(0, '') });
    for (const i of [1, 2]) {
      const draft = 'draft ' + i;
      await page.fill('input', draft);
      await check(i - 1, draft);
      const hash = await compile(compiler, dir, i);
      const result = await page.evaluate(async () => {
        try { return await window.update(); } catch (e) { return e.message; }
      });
      const abort = i === 2 && loaderVersion === published.rc0;
      if (abort) assert.match(result, /^Aborted because \.\/app\.ts is not accepted\b/);
      else assert.deepEqual(result, ['./app.ts']);
      edits.push({ hash, result, ...await check(abort ? 1 : i, draft, abort ? 'abort' : 'idle') });
    }
    assert.deepEqual(errors, []);
    return edits;
  } finally {
    await new Promise((res, rej) => compiler.close(e => e ? rej(e) : res()));
  }
}

process.env.NODE_ENV = 'development';
const base = realpathSync.native(tmpdir());
assert.notEqual(path.parse(base).root, base);
const relative = path.relative(realpathSync.native(new URL('../', matrix.censusFile)), base);
assert.ok(path.isAbsolute(relative) || relative.split(path.sep)[0] === '..', 'Use a temporary directory outside the checkout');
const root = mkdtempSync(path.join(base, 'aurelia-rc-webpack-'));
console.error(root);
const browser = await chromium.launch();
const receipt = { node: process.version, browser: browser.version(), tools, script: sha(import.meta.filename), ...matrix.identity, rows: {} };
try {
  for (const [label, version] of Object.entries({ ...matrix.versions, skew: published.rc2 })) {
    const loaderVersion = label === 'skew' ? published.rc0 : version;
    const dir = path.join(root, label);
    mkdirSync(dir);
    const lockSha256 = stage(dir, label, version, loaderVersion);
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      const edits = await probe(page, dir, loaderVersion);
      assert.equal(sha(path.join(dir, 'package-lock.json')), lockSha256);
      const loaded = {};
      if (fullEndpoint(label)) {
        const require = createRequire(path.join(dir, 'index.ts'));
        for (const file of ['webpack-loader/dist/cjs/index.cjs',
          'plugin-conventions/dist/cjs/index.cjs', 'plugin-conventions/dist/cjs/node.cjs']) {
          const entry = path.join(dir, 'node_modules/@aurelia', file);
          assert.ok(require.cache[entry]?.loaded, 'Expected a loaded CJS build module: ' + file);
          loaded[file] = sha(entry);
        }
      }
      receipt.rows[label] = { version, loaderVersion, lockSha256, edits, loaded };
      write(path.join(root, 'result.json'), receipt);
    } finally { await page.close(); }
  }
  console.log(JSON.stringify(receipt, null, 2));
} finally { await browser.close(); }
