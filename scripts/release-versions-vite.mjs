// Compare the *server*, not a build or a fake HMR API. This opt-in matrix
// installs private fixtures, starts a loopback listener and launches Chromium.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createServer as tcpServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { checkPublishedPackage, nativePlan, published } from './release-versions-matrix.mjs';
import { install, read, sha, write } from './release-hosts/install.mjs';
import { versionPackages } from './release-workspace.mjs';

const censusFile = new URL('./release-census.json', import.meta.url);
const census = read(censusFile);
nativePlan(census);
const appCompiler = '7.0.2';
const script = revision => 'export class App { draft = ""; readonly revision = ' + revision + '; }\n';
const main = "import Aurelia from 'aurelia';\nimport { App } from './app';\nvoid Aurelia.app(App).start();\n";
const html = '<output>${revision}</output><input value.bind="draft"><strong>${draft}</strong>\n';

function stage(version, vite, offline) {
  mkdirSync('src');
  write('package.json', {
    name: 'review-vite', private: true, type: 'module',
    dependencies: Object.fromEntries(versionPackages.map(name => [name, version])),
    devDependencies: { typescript: appCompiler, vite },
  });
  write('tsconfig.json', { compilerOptions: {
    noEmit: true, skipLibCheck: true, strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
  }, include: ['src'] });
  writeFileSync('index.html', '<!doctype html><meta charset="utf-8"><app></app><script type="module" src="/src/main.ts"></script>');
  writeFileSync('src/main.ts', main);
  writeFileSync('src/app.html', html);
  writeFileSync('src/app.ts', script(0));
  install(process.cwd(), offline, ['--strict-peer-deps']);
  const { packages } = read('package-lock.json');
  for (const name of versionPackages) assert.equal(packages['node_modules/' + name].version, version);
  for (const [id, entry] of Object.entries(packages)) {
    const name = id.split('node_modules/').at(-1);
    if (!name.startsWith('@aurelia/') && name !== 'aurelia') continue;
    assert.equal(entry.version, version);
    const directory = path.resolve(id);
    checkPublishedPackage(census, directory, {
      name, ...entry, esmSha256: sha(path.join(directory, 'dist/esm/index.mjs')),
    });
  }
  assert.equal(packages['node_modules/vite'].version, vite);
  assert.equal(packages['node_modules/typescript'].version, appCompiler);
  const tsc = (...args) => execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(tsc('--version').trim(), 'Version ' + appCompiler);
  assert.equal(tsc().trim(), '');
  const nested = packages['node_modules/@aurelia/vite-plugin/node_modules/vite']?.version ?? null;
  if (vite.startsWith('8.') && version !== published.rc2) assert.match(nested, /^7\./);
  else assert.equal(nested, null);
  return { lockSha256: sha('package-lock.json'), checker: appCompiler, vite, nested };
}

// #2447: observe the import initiated by conventions, not the package that
// happens to resolve from the project root. Compare its API to the native CLI.
async function observe(version) {
  const entry = name => pathToFileURL(path.resolve('node_modules/@aurelia', name, 'dist/esm/index.mjs')).href;
  const plugin = entry('vite-plugin');
  const conventions = entry('plugin-conventions');
  const calls = new Map();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if ((context.parentURL === plugin && specifier === '@aurelia/plugin-conventions') ||
          (context.parentURL === conventions && ['typescript', '@typescript/typescript6'].includes(specifier))) {
        calls.set(specifier, result.url);
      }
      return result;
    },
  });
  try {
    const { default: aurelia } = await import(plugin);
    assert.equal(calls.get('@aurelia/plugin-conventions'), conventions);
    const dep = version === published.rc2 ? '@typescript/typescript6' : 'typescript';
    assert.equal(calls.size, 2);
    const compiler = fileURLToPath(calls.get(dep));
    const api = (await import(calls.get(dep))).default.version;
    const from = path.relative(process.cwd(), realpathSync.native(compiler)).split(path.sep).join('/');
    assert.ok(from.startsWith('node_modules/'));
    const manifest = read(path.resolve(compiler, '../../package.json'));
    assert.equal(manifest.name, dep);
    assert.equal(api[0], version === published.rc2 ? '6' : '5');
    return { aurelia, compiler: { dep, from, manifest: manifest.version, api, sha256: sha(compiler) } };
  } finally { hooks.deregister(); }
}

// Real files and the real transform. Only the *id spelling* changes. A
// root-relative exclude needs an unanchored include to be tested on its own.
async function filter(aurelia, version) {
  if (process.platform !== 'win32') return { skipped: process.platform };
  const id = path.resolve('src/app.ts').replaceAll('\\', '/');
  const opposite = (id[0].toLowerCase() === id[0] ? id[0].toUpperCase() : id[0].toLowerCase()) + id.slice(1);
  assert.notEqual(id, opposite);
  assert.equal(realpathSync.native(id), realpathSync.native(opposite));
  async function transform(file, options = {}) {
    const resource = aurelia({ hmr: false, ...options }).find(p => p.name === 'au2');
    resource.configResolved({ command: 'build', mode: 'production' });
    const output = await resource.transform(script(0), file);
    if (!output) return false;
    assert.match(output.code, /from ['"]\.\/app\.\$au\.ts['"]/);
    return true;
  }
  const broad = { include: '**/*.ts' };
  const except = { ...broad, exclude: 'src/app.ts' };
  const included = [await transform(id), await transform(opposite)];
  const broadMatches = [await transform(id, broad), await transform(opposite, broad)];
  const afterExclusion = [await transform(id, except), await transform(opposite, except)];
  assert.deepEqual(included, [true, version === published.rc2]);
  assert.deepEqual(broadMatches, [true, true]);
  assert.deepEqual(afterExclusion, [false, version !== published.rc2]);
  return { included, broadMatches, afterExclusion };
}

// #2378: expect two *observed* WS updates and two rendered revisions.
// A reloaded document is distinct from a successful in-place hot update.
async function edits(page, frames, version) {
  const wait = (selector, text) => page.waitForFunction(([selector, text]) =>
    document.querySelector(selector)?.textContent === text, [selector, text]);
  await wait('output', '0');
  await page.evaluate(() => { window.initialDocument = true; });
  const result = [];
  for (const revision of [1, 2]) {
    const draft = 'pending ' + revision;
    await page.fill('input', draft);
    await wait('strong', draft);
    writeFileSync('src/app.ts', script(revision));
    await wait('output', String(revision));
    const state = await page.evaluate(() => ({
      revision: document.querySelector('output').textContent,
      draft: document.querySelector('input').value,
      echo: document.querySelector('strong').textContent,
      reloaded: window.initialDocument !== true,
    }));
    const reloaded = version === published.rc0 && revision === 2;
    const retained = reloaded ? '' : draft;
    assert.deepEqual(state, { revision: String(revision), draft: retained, echo: retained, reloaded });
    result.push(state);
  }
  assert.deepEqual(frames.filter(f => f.type === 'update').map(f => f.updates), [['/src/app.ts'], ['/src/app.ts']]);
  assert.equal(frames.filter(f => f.type === 'full-reload').length, version === published.rc0 ? 1 : 0);
  return result;
}

// Vite uses 5173 for port zero. Ask the OS for an available loopback port.
async function availablePort() {
  const socket = tcpServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  socket.close();
  await once(socket, 'close');
  return port;
}

async function serve(browser, aurelia, version, { esbuild, options, raw }) {
  writeFileSync('src/app.ts', script(0));
  const { createServer } = await import(pathToFileURL(path.resolve('node_modules/vite/dist/node/index.js')));
  const server = await createServer({
    configFile: false, logLevel: 'silent', plugins: [aurelia(options)], esbuild,
    server: {
      host: '127.0.0.1', port: await availablePort(),
      // Avoid merging two adjacent writes under Windows watcher throttling.
      watch: { awaitWriteFinish: { stabilityThreshold: 220, pollInterval: 50 } },
    },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(20000);
  const frames = [];
  const errors = [];
  page.on('pageerror', e => errors.push({ name: e.name, message: e.message }));
  page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
    const frame = JSON.parse(String(payload));
    frames.push({ type: frame.type, updates: frame.updates?.map(u => u.path) });
  }));
  try {
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const app = page.waitForResponse(response => response.url() === origin + '/src/app.ts');
    // #2449: even without an authored decorator, the plugin introduces one.
    // A parse error is evidence only if it points to that exact served line.
    const session = await page.context().newCDPSession(page);
    const faults = [];
    session.on('Runtime.exceptionThrown', ({ exceptionDetails: e }) => faults.push(e));
    await session.send('Runtime.enable');
    await page.goto(origin);
    const served = await (await app).text();
    const decorator = /@customElement\(__au2ViewDef\)/;
    if (raw) {
      assert.deepEqual(errors.map(e => e.name), ['SyntaxError']);
      assert.equal(faults.length, 1);
      assert.equal(faults[0].url, origin + '/src/app.ts');
      const line = served.split('\n')[faults[0].lineNumber];
      assert.match(line, decorator);
      assert.equal(await page.locator('output').count(), 0);
      return { raw: line.trim(), error: errors[0] };
    }
    assert.doesNotMatch(served, decorator);
    const applied = await edits(page, frames, version);
    assert.deepEqual(errors, []);
    return { applied, frames };
  } catch (error) {
    console.error({ frames, errors });
    throw error;
  } finally {
    await page.close();
    await server.close();
  }
}

const cwd = process.cwd();
const base = realpathSync.native(tmpdir());
const repo = realpathSync.native(fileURLToPath(new URL('../', censusFile)));
const relative = path.relative(repo, base);
assert.notEqual(path.parse(base).root, base);
assert.ok(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep));
const root = mkdtempSync(path.join(base, 'aurelia-rc-tooling-'));
console.error(root);
const browser = await chromium.launch();
const receipt = {
  node: process.version, browser: browser.version(), platform: process.platform, root: path.basename(root),
  script: sha(import.meta.filename), census: sha(censusFile), rows: {},
};
try {
  for (const vite of ['7.3.8', '8.2.2']) {
    const seven = vite.startsWith('7.');
    for (const [label, version] of Object.entries(published)) {
      const id = label + '-' + vite;
      const dir = path.join(root, id);
      mkdirSync(dir);
      process.chdir(dir);
      const installInfo = stage(version, vite, process.argv.includes('--offline'));
      const { aurelia, compiler } = await observe(version);
      const drive = await filter(aurelia, version);
      const check = config => serve(browser, aurelia, version, config);
      const cases = { defaults: await check({ raw: seven || version !== published.rc2 }) };
      // The upstream Vite 7 HMR example explicitly sets esbuild.target.
      if (seven) cases.esbuildTarget = await check({ esbuild: { target: 'es2022' } });
      if (version === published.rc2) {
        cases.toggle = await check({ options: { transformStandardDecorators: seven }, raw: !seven });
      }
      assert.equal(sha('package-lock.json'), installInfo.lockSha256);
      receipt.rows[id] = { version, ...installInfo, compiler, drive, cases };
      console.error(id, Object.keys(cases));
    }
  }
  write(path.join(root, 'result.json'), receipt);
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  process.chdir(cwd);
  await browser.close();
}
