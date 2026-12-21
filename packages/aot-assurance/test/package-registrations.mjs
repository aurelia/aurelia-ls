import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';

import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { AOT_RECEIPT_FILE, aureliaAot } from '@aurelia-ls/aot-vite';
import official from '@aurelia/vite-plugin';
import { chromium } from 'playwright';
import { build } from 'vite';
import { frameworkEsmAliases, frameworkPackages } from '../out/framework-esm.js';
import { StaticBuildServer } from '../out/server.js';
import { nextBuild } from './watch-events.mjs';

const packageName = '@release/card-kit';
const template = '<release-card></release-card><board-peer></board-peer>';
const imported = '<import from="@release/card-kit"></import>';

async function stage(t, linked = true) {
  const parent = await mkdtemp(resolve(tmpdir(), 'aot-package-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = resolve(parent, 'app');
  const locator = resolve(root, 'node_modules', packageName);
  const kit = linked ? resolve(parent, 'vendor/card-kit') : locator;
  const file = name => resolve(root, 'src', name);
  await mkdir(file('.'), { recursive: true });
  await mkdir(resolve(root, 'node_modules/@release'), { recursive: true });
  await cp(resolve(import.meta.dirname, '../../../fixtures/release-workspace/vendor/card-kit'), kit, { recursive: true });
  if (linked) await symlink(kit, locator, 'junction');
  await writeFile(resolve(root, 'package.json'), JSON.stringify({
    name: 'board', type: 'module', dependencies: { aurelia: '2.0.0-rc.2', [packageName]: '1.0.0' },
  }));
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2023', module: 'ESNext', moduleResolution: 'Bundler',
      paths: {
        aurelia: [resolve(frameworkPackages, 'aurelia/dist/types/index.d.ts')],
        '@aurelia/*': [resolve(frameworkPackages, '*/dist/types/index.d.ts')],
      },
    },
    include: ['src'],
  }));
  await writeFile(resolve(root, 'index.html'),
    '<!doctype html><board-app></board-app><script type="module" src="/src/main.ts"></script>');
  const bootstrap = [
    "import Aurelia from 'aurelia';",
    "import { BoardApp } from './board-app';",
    "import { BoardPeer } from './board-peer';",
    'await Aurelia.register(BoardPeer).app(BoardApp).start();',
    'window.ready = true;',
  ].join('\n');
  await writeFile(file('assets.d.ts'), "declare module '*.html' { const value:string; export default value; }");
  // This is a use of the same package in type space, not another registration.
  await writeFile(file('board-peer.ts'), "import { ReleaseCard } from '@release/card-kit'; export class BoardPeer { field!: ReleaseCard }");
  await writeFile(file('board-peer.html'), '<release-card></release-card>');
  const entry = resolve(kit, 'src/index.js');
  const original = await readFile(entry, 'utf8');
  const other = resolve(kit, 'src/other.js');
  await writeFile(other, original.replace('release-card', 'other-card'));
  async function author(shape) {
    const dependency = { named: 'ReleaseCard', namespace: 'kit', member: 'kit.ReleaseCard' }[shape];
    const script = shape === 'convention' || shape === 'global' ? 'export class BoardApp {}' : [
      "import { customElement } from 'aurelia';",
      "import template from './board-app.html';",
      dependency == null ? '' : `import ${shape === 'named' ? '{ ReleaseCard }' : '* as kit'} from '@release/card-kit';`,
      `@customElement({ name: 'board-app', template, dependencies: [${dependency ?? ''}] })`,
      'export class BoardApp {}',
    ].join('\n');
    await writeFile(file('main.ts'), shape === 'global'
      ? "import * as kit from '@release/card-kit';\n" + bootstrap.replace('register(BoardPeer)', 'register(BoardPeer, kit)')
      : bootstrap);
    await writeFile(file('board-app.ts'), script);
    await writeFile(file('board-app.html'), (dependency || shape === 'global' ? '' : imported) + template);
  }
  return { root, entry, kit, other, original, file, author };
}

async function deliver({ root, file }, mode, {
  alias, plugin, provider = new SemanticAotArtifactProvider(), watch, outDir, onReceipt,
} = {}) {
  const conventions = { include: root.replaceAll('\\', '/') + '/src/**/*.{ts,js,html}', transformStandardDecorators: true };
  let receipt;
  const preset = mode === 'jit' ? official({ ...conventions, useDev: false }) : aureliaAot({
    provider, conventions, compilationMode: 'strict', receipt: { onReceipt(value) { receipt = value; onReceipt?.(value); } },
  });
  // The actual browser must consume compiled payloads, not repair a missed library at runtime.
  const probe = {
    name: 'observe-package-template-compilation',
    enforce: 'post',
    transform(code, id) {
      if (resolve(id) !== file('main.ts')) return;
      return `
        import { TemplateCompiler } from '@aurelia/template-compiler';
        const compile = TemplateCompiler.prototype.compile;
        window.cardCompilations = 0;
        TemplateCompiler.prototype.compile = function (def, ...args) {
          if (typeof def.template === 'string' && def.name === 'release-card') window.cardCompilations++;
          return compile.call(this, def, ...args);
        };
        ${code}
      `;
    },
  };
  const result = await build({
    root, configFile: false, mode: 'production', logLevel: 'silent', plugins: [plugin, preset, probe],
    resolve: { alias: { ...frameworkEsmAliases(), ...alias } },
    build: { target: 'es2022', minify: true, sourcemap: true, watch, outDir, emptyOutDir: true },
  });
  return watch ? result : receipt;
}

async function read(browser, root, directory = resolve(root, 'dist')) {
  const server = new StaticBuildServer(directory);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(await server.start());
    await page.waitForFunction(() => window.ready === true);
    assert.deepEqual(errors, []);
    return {
      owner: await page.locator('board-app > release-card, board-app > other-card').allTextContents(),
      peer: await page.locator('board-peer release-card').allTextContents(),
      ...await page.evaluate(() => ({
        compilations: window.cardCompilations,
        ...(window.sameCard == null ? {} : { sameCard: window.sameCard }),
      })),
    };
  } finally {
    await page.close();
    await server.close();
  }
}

test('a first registration refusal can be repaired by editing only the installed card', async t => {
  const app = await stage(t, false);
  await app.author('named');
  await writeFile(app.entry, app.original + "\nif (window.document) ReleaseCard.$au.name = 'other-card';\n");
  const provider = new SemanticAotArtifactProvider();
  const receipts = [];
  const watcher = await deliver(app, 'strict', {
    provider, watch: { buildDelay: 100 }, onReceipt: receipt => receipts.push(receipt),
  });
  try {
    const refused = await nextBuild(watcher, 'conditional registration');
    assert.equal(refused.code, 'ERROR');
    assert.match(refused.error.message, /conditional write leaves this dependency.*registration keys open/);
    assert.equal(provider.evidence(), null);
    assert.equal(receipts.length, 0);
    const retry = nextBuild(watcher, 'package-only repair');
    await writeFile(app.entry, app.original);
    const built = await retry;
    if (built.code === 'ERROR') throw built.error;
    assert.equal(receipts.length, 1);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    assert.deepEqual(await read(browser, app.root), { owner: ['Package card'], peer: [''], compilations: 0 });
  } finally {
    await watcher.close();
  }
});

test('a late edit to an installed compiler operand withdraws the watch build until recovery', async t => {
  const app = await stage(t, false);
  await app.author('named');
  const provider = new SemanticAotArtifactProvider();
  const receipts = [];
  const replacement = app.original.replace('Package card', 'Another card');
  assert.notEqual(replacement, app.original);
  let edited = false;
  const watcher = await deliver(app, 'strict', {
    provider, watch: { buildDelay: 100 }, onReceipt: receipt => receipts.push(receipt),
    plugin: {
      name: 'edit-installed-operand-after-transform',
      async renderStart() {
        if (edited) return;
        edited = true;
        await writeFile(app.entry, replacement);
      },
    },
  });
  try {
    const refused = await nextBuild(watcher, 'edit during rendering');
    assert.equal(refused.code, 'ERROR');
    assert.match(refused.error.message, /AOT input changed during compilation/);
    assert.equal(provider.evidence(), null);
    assert.equal(receipts.length, 0);
    await assert.rejects(readFile(resolve(app.root, 'dist', AOT_RECEIPT_FILE)), { code: 'ENOENT' });
    const retry = nextBuild(watcher, 'repaired package');
    await writeFile(app.entry, replacement.replace('Another card', 'Revised card'));
    const built = await retry;
    if (built.code === 'ERROR') throw built.error;
    assert.equal(receipts.length, 1);
    assert.deepEqual(JSON.parse(await readFile(resolve(app.root, 'dist', AOT_RECEIPT_FILE), 'utf8')), receipts[0]);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    assert.deepEqual(await read(browser, app.root), { owner: ['Revised card'], peer: [''], compilations: 0 });
  } finally {
    await watcher.close();
  }
});

test('a linked resource can move and recover without a source edit on the old package', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const app = await stage(t);
  await app.author('named');
  const locator = resolve(app.root, 'node_modules', packageName);
  const replacement = resolve(app.root, '../alternate');
  const cold = resolve(app.root, '../jit');
  await cp(app.kit, replacement, { recursive: true });
  await writeFile(resolve(replacement, 'src/index.js'), app.original.replace('Package card', 'Another card'));
  const provider = new SemanticAotArtifactProvider();
  const receipts = [];
  const watcher = await deliver(app, 'strict', {
    provider, watch: { buildDelay: 100 }, onReceipt: receipt => receipts.push(receipt),
  });
  const expected = (title, compilations) => ({ owner: [title], peer: [''], compilations });
  async function verify(title, entry) {
    const receipt = receipts.at(-1);
    assert.deepEqual(JSON.parse(await readFile(resolve(app.root, 'dist', AOT_RECEIPT_FILE), 'utf8')), receipt);
    const cards = receipt.artifacts.filter(a => a.definitionName === 'release-card');
    assert.deepEqual(cards.map(a => resolve(a.sourcePath)), [entry]);
    assert.equal(provider.evidence().compilation.fallbackScope, 'none');
    assert.deepEqual(await read(browser, app.root), expected(title, 0));
  }
  try {
    const start = await nextBuild(watcher, 'initial kit');
    if (start.code === 'ERROR') throw start.error;
    await verify('Package card', app.entry);
    const changed = nextBuild(watcher, 'link retarget');
    await unlink(locator);
    await symlink(replacement, locator, 'junction');
    const result = await changed;
    // Vite can retain the old package resolution. A success must then
    // prove the new graph; otherwise withdraw, never publish the old graph.
    if (result.code === 'ERROR') {
      assert.match(result.error.message, /Cannot verify resource '@release\/card-kit'/);
      assert.equal(provider.evidence(), null);
      assert.equal(receipts.length, 1);
    } else await verify('Another card', resolve(replacement, 'src/index.js'));
    await deliver(app, 'jit', { outDir: cold });
    assert.deepEqual(await read(browser, app.root, cold), expected('Another card', 1));
    const count = receipts.length;
    const removed = nextBuild(watcher, 'unlink kit');
    await unlink(locator);
    const absent = await removed;
    assert.equal(absent.code, 'ERROR');
    assert.match(absent.error.message, /board-app\.html.*Resource dependency entry did not close/);
    assert.equal(provider.evidence(), null);
    assert.equal(receipts.length, count);
    const repaired = nextBuild(watcher, 'restore original kit');
    await symlink(app.kit, locator, 'junction');
    const restored = await repaired;
    if (restored.code === 'ERROR') throw restored.error;
    assert.equal(receipts.length, count + 1);
    await verify('Package card', app.entry);
  } finally {
    await watcher.close();
  }
});

test('one package source cannot supply two live constructor identities through alternate path spellings', async t => {
  const app = await stage(t, false);
  await app.author('named');
  const owner = (await readFile(app.file('board-app.ts'), 'utf8'))
    .replace('class BoardApp {}', 'class BoardApp { static card = ReleaseCard; }');
  await writeFile(app.file('board-app.ts'), owner);
  await writeFile(app.file('board-peer.ts'), owner.replaceAll('board-app', 'board-peer').replace('BoardApp', 'BoardPeer'));
  await writeFile(app.file('main.ts'), '\nwindow.sameCard = BoardApp.card === BoardPeer.card;', { flag: 'a' });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const file = app.entry.replaceAll('\\', '/');
  const alias = file.replace('/index.js', '/./index.js');
  let split = true;
  const plugin = {
    name: 'alternate-package-id',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === packageName) return split && importer?.endsWith('/board-peer.ts') ? file : alias;
    },
  };
  await deliver(app, 'jit', { plugin });
  const observed = await read(browser, app.root);
  assert.deepEqual(observed.owner, ['Package card']);
  assert.deepEqual(observed.peer, ['Package card']);
  assert.equal(observed.sameCard, false, 'identical text does not establish a shared class');
  await assert.rejects(deliver(app, 'strict', { plugin }), /compiled package resource.*two modules/u);
  split = false;
  await deliver(app, 'strict', { plugin });
  assert.deepEqual(await read(browser, app.root), {
    owner: ['Package card'], peer: ['Package card'], compilations: 0, sameCard: true,
  });
});

test('JIT and strict AOT agree on package namespaces, named classes and default HTML values', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const linked = await stage(t);
  for (const shape of ['namespace', 'member', 'named', 'value', 'convention', 'global']) {
    const app = shape === 'convention' ? await stage(t, false) : linked;
    await app.author(shape);
    const active = shape !== 'value';
    const expected = { owner: [active ? 'Package card' : ''], peer: [shape === 'global' ? 'Package card' : ''] };
    await deliver(app, 'jit');
    assert.deepEqual(await read(browser, app.root), { ...expected, compilations: active ? 1 : 0 }, 'JIT ' + shape);
    const receipt = await deliver(app, 'strict');
    assert.deepEqual(await read(browser, app.root), { ...expected, compilations: 0 }, 'strict ' + shape);
    const cards = receipt.artifacts.filter(a => a.definitionName === 'release-card');
    assert.deepEqual(cards.map(a => resolve(a.sourcePath)), active ? [app.entry] : []);
  }
});

test('an alternate package entry cannot silently supply an already compiled template', async t => {
  const app = await stage(t);
  const alias = { [packageName]: app.other };
  for (const shape of ['namespace', 'member', 'convention', 'global']) {
    await app.author(shape);
    await assert.rejects(deliver(app, 'strict', { alias }), /Cannot verify resource '@release\/card-kit'/u);
  }

  // There is no declaration to bridge now; the source itself is the package entry.
  const manifest = resolve(app.kit, 'package.json');
  const pkg = JSON.parse(await readFile(manifest, 'utf8'));
  delete pkg.exports['.'].types;
  await writeFile(manifest, JSON.stringify(pkg));
  await rm(resolve(app.kit, 'src/index.d.ts'));
  await app.author('namespace');
  await assert.rejects(deliver(app, 'strict', { alias }), /Cannot verify resource '@release\/card-kit'/u);
});

test('a late import rewrite or replacement source fails after package resolution succeeded', async t => {
  const app = await stage(t);
  const drift = {
    name: 'replace-consumer-import',
    enforce: 'post',
    transform(code, id) {
      if (id.endsWith('/board-app.html?aurelia-aot') || id.endsWith('/board-app.ts')) {
        // Retain the old module in importedIds. Graph membership alone is not binding identity.
        if (code.includes(packageName)) return code.replaceAll(packageName, app.other.replaceAll('\\', '/'))
          + '\nimport "@release/card-kit";';
      }
    },
  };
  for (const shape of ['namespace', 'convention']) {
    await app.author(shape);
    await assert.rejects(deliver(app, 'strict', { plugin: drift }), /emitted binding of a package resource changed/u);
  }
  const replaceSource = {
    name: 'replace-module-content',
    enforce: 'pre',
    load(id) { if (resolve(id) === app.entry) return app.original.replace('release-card', 'other-card'); },
  };
  await assert.rejects(deliver(app, 'strict', { plugin: replaceSource }), /differs from the admitted AOT build input/u);
});

test('a live sibling import does not stand in for the selected registration binding', async t => {
  const app = await stage(t, false);
  await app.author('named');
  await writeFile(app.entry, app.original + "\nexport const info = 'card kit';");
  const carrier = app.file('board-app.ts');
  await writeFile(carrier, (await readFile(carrier, 'utf8'))
    .replace('{ ReleaseCard }', '{ ReleaseCard, info }') + '\ndocument.title = info;');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await deliver(app, 'strict');
  assert.deepEqual((await read(browser, app.root)).owner, ['Package card']);
  const plugin = {
    name: 'retain-info-only',
    enforce: 'post',
    transform(code, id) {
      if (resolve(id) === carrier) {
        return "import { ReleaseCard as Alternate } from " + JSON.stringify(app.other.replaceAll('\\', '/')) + ";\n"
          + code.replace(/ReleaseCard\s*,/u, '').replaceAll('ReleaseCard', 'Alternate');
      }
    },
  };
  await deliver(app, 'jit', { plugin });
  assert.deepEqual((await read(browser, app.root)).owner, ['']);
  await assert.rejects(deliver(app, 'strict', { plugin }), /emitted binding of a package resource changed/u);
});

test('a resource inside a package uses the same name producer in the evaluator and Vite', async t => {
  const app = await stage(t, false);
  await app.author('named');
  await writeFile(app.file('board-app.html'), '<release-card></release-card><other-card></other-card>');
  const manifest = resolve(app.kit, 'package.json');
  const pkg = JSON.parse(await readFile(manifest, 'utf8'));
  const ids = resolve(app.kit, 'src/ids.js');
  const alt = resolve(app.kit, 'src/alt.js');
  await writeFile(ids, "export const key='release-card';");
  await writeFile(alt, "export const key='other-card';");
  await writeFile(app.entry, "import { key } from './ids.js';\n" + app.original.replace("'release-card'", 'key'));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const mode of ['jit', 'strict']) {
    await deliver(app, mode);
    assert.deepEqual((await read(browser, app.root)).owner, ['Package card', '']);
  }
  for (const browserMap of [false, true]) {
    if (browserMap) await writeFile(manifest, JSON.stringify({ ...pkg, browser: { './src/ids.js': './src/alt.js' } }));
    const alias = browserMap ? {} : { './ids.js': alt };
    await deliver(app, 'jit', { alias });
    assert.deepEqual((await read(browser, app.root)).owner, ['', 'Package card']);
    await assert.rejects(deliver(app, 'strict', { alias }), /Cannot verify resource '\.\/ids\.js'.*index\.js.*ids\.js.*alt\.js/u);
  }
});

test('a barrel cannot authorize its leaf and a no-op registration cannot conceal a replacement', async t => {
  const app = await stage(t);
  await app.author('namespace');
  const leaf = resolve(app.kit, 'src/card.js');
  await writeFile(leaf, app.original);
  await writeFile(app.entry, "export { ReleaseCard } from './card.js';");
  await assert.rejects(deliver(app, 'strict', { alias: { [packageName]: app.other } }), /Cannot verify/u);
  await writeFile(app.entry, app.original + '\nexport function register() {}');
  for (const shape of ['namespace', 'global']) {
    await app.author(shape);
    await assert.rejects(deliver(app, 'strict', { alias: { [packageName]: leaf } }), /Cannot verify/u);
  }
});

test('a declaration, partial inventory or register override cannot authorize a whole HTML import', async t => {
  const app = await stage(t);
  await app.author('convention');
  const manifest = resolve(app.kit, 'package.json');
  const pkg = JSON.parse(await readFile(manifest, 'utf8'));
  const original = pkg.exports['.'].import;
  pkg.exports['.'].import = './src/other.js';
  await writeFile(manifest, JSON.stringify(pkg));
  const refusal = /dependency '@release\/card-kit' without one whole resource module/u;
  await assert.rejects(deliver(app, 'strict'), refusal);
  pkg.exports['.'].import = original;
  await writeFile(manifest, JSON.stringify(pkg));
  for (const extra of ['export function register() {}', 'export const mixed = { register() {} };']) {
    await writeFile(app.entry, app.original + '\n' + extra);
    await assert.rejects(deliver(app, 'strict'), refusal);
  }
  await writeFile(app.entry, app.original);
  const receipt = await deliver(app, 'strict');
  assert.ok(receipt.artifacts.some(a => a.definitionName === 'release-card'));
});

test('a conditional package mutation cannot authorize fixed hydration instructions', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const app = await stage(t);
  await writeFile(app.entry, app.original + "\nif (window.document) ReleaseCard.$au.name = 'other-card';\n");
  for (const shape of ['namespace', 'member', 'named', 'convention', 'global']) {
    await app.author(shape);
    await writeFile(app.file('board-app.html'),
      (shape === 'convention' ? imported : '') + '<release-card></release-card><other-card></other-card>');
    await deliver(app, 'jit');
    assert.deepEqual((await read(browser, app.root)).owner, ['', 'Package card'], shape);
    const refusal = shape === 'global' ? /resource key for 'ReleaseCard'.*registration-key-open/u
      : shape === 'convention' ? /dependency '@release\/card-kit' without one whole resource module/u
      : /conditional write leaves this dependency.*registration keys open.*hook-open/u;
    await assert.rejects(deliver(app, 'strict'), refusal, shape);
  }

  // An unrelated conditional write is not evidence that the resource key can change.
  await writeFile(app.entry, app.original + "\nif (window.document) ReleaseCard.other = 'unrelated';\n");
  await app.author('global');
  await deliver(app, 'strict');
  assert.deepEqual((await read(browser, app.root)).owner, ['Package card']);
});
