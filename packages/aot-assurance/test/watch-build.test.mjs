import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { AOT_RECEIPT_FILE, aureliaAot } from '@aurelia-ls/aot-vite';
import { chromium } from 'playwright';
import { build } from 'vite';
import { frameworkEsmAliases, frameworkPackages as framework } from '../out/framework-esm.js';
import { StaticBuildServer } from '../out/server.js';

const alias = frameworkEsmAliases();

const main = registered => `import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { MyApp } from './my-app';
${registered ? "import { Marker } from './stamp'; import { SidePanel } from './side-panel';" : ''}
await new Aurelia().register(StandardConfiguration${registered ? ', Marker, SidePanel' : ''})
  .app({ host: document.querySelector('my-app')!, component: MyApp }).start();`;
const asset = width => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="12"></svg>`;
const sha256 = text => createHash('sha256').update(text).digest('hex');
const view = '<button stamp click.trigger="change()">${primaryLabel}</button>\n'
  + '<side-panel></side-panel><img src="./logo.svg?v=3#icon">';
const changed = '\r\n  ' + view.replace('primaryLabel', 'revisedLabel');
const panel = '<output>${sideLabel}</output>';
const source = {
  'main.ts': main(true),
  'my-app.ts': `import { customElement } from 'aurelia';
import template from './view.html';
@customElement({ name: 'my-app', template })
export class MyApp {
  primaryLabel = 'alpha'; revisedLabel = 'bravo';
  change() { this.primaryLabel += '!'; this.revisedLabel += '!'; }
}`,
  'view.html': view,
  'side-panel.ts': "export class SidePanel { sideLabel = 'stable'; otherLabel = 'updated'; }",
  'side-panel.html': panel,
  'keys.ts': "export const key = 'stamp';",
  'stamp.ts': `import { customAttribute } from 'aurelia';
import { key } from './keys';
@customAttribute(key)
export class Marker { attached() { document.title = 'active'; } }`,
  'logo.svg': asset(16),
};

async function stage(t, sharedBrowser) {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-watch-'));
  const browser = sharedBrowser ?? await chromium.launch();
  t.after(async () => {
    if (!sharedBrowser) await browser.close();
    await rm(root, { force: true, recursive: true });
  });
  await mkdir(resolve(root, 'src'));
  await writeFile(resolve(root, 'index.html'),
    '<!doctype html><title>plain</title><my-app></my-app><script type="module" src="/src/main.ts"></script>');
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true,
      paths: {
        aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
        '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
      },
    },
    include: ['src'],
  }));
  const edit = (name, value) => {
    const path = resolve(root, 'src', name);
    return value == null ? unlink(path) : writeFile(path, value);
  };
  for (const [name, text] of Object.entries(source)) await edit(name, text);
  return { root, browser, edit };
}

function preset(app, directory, { conventions, ...options } = {}) {
  const provider = new SemanticAotArtifactProvider();
  const delivered = { count: 0 };
  const plugins = aureliaAot({
    provider, runtimeConfiguration: 'require-replaceable', ...options,
    conventions: {
      include: '**/src/**/*.{ts,js,html}',
      transformStandardDecorators: true, templateAssets: { onMissing: 'error' }, ...conventions,
    },
    receipt: { onReceipt(receipt) {
      delivered.count++;
      delivered.receipt = receipt;
      delivered.evidence = provider.evidence();
    } },
  });
  return {
    provider, delivered, outDir: resolve(app.root, directory),
    run: (watch, root = app.root) => build({
      root, configFile: false, mode: 'production', logLevel: 'silent',
      plugins, resolve: { alias },
      build: { watch, outDir: resolve(root, directory), sourcemap: true, minify: true, assetsInlineLimit: 0 },
    }),
  };
}

function position(text, index) {
  assert.notEqual(index, -1);
  const lines = text.slice(0, index).split('\n');
  return [lines.length - 1, lines.at(-1).length];
}

async function inspect(app, lane, { revised = false, updated = false, registered = true, active = true, width = 16 } = {}) {
  const read = file => readFile(resolve(lane.outDir, file), 'utf8');
  const receipt = JSON.parse(await read(AOT_RECEIPT_FILE));
  assert.deepEqual(receipt, lane.delivered.receipt);
  assert.equal(receipt.graph.some(row => row.id.includes('aurelia-aot-watch-')), false);
  const evidence = lane.delivered.evidence;
  assert.equal(evidence.compilation.fallbackScope, 'none');
  const definitions = registered ? ['my-app', 'side-panel'] : ['my-app'];
  assert.deepEqual(evidence.artifacts.map(row => row.definitionName).sort(), definitions);
  // The template-value bridge has a separate receipt but re-exports its carrier's payload.
  assert.equal(receipt.artifacts.length, definitions.length + 1);
  const bridge = receipt.artifacts.find(row => row.definitionName == null);
  assert.equal(basename(bridge.sourcePath), 'view.html');
  const patch = receipt.artifacts.find(row => row.definitionName === 'my-app');
  assert.deepEqual(receipt.graph.filter(row => row.id.includes('virtual:aurelia-aot/payload/')).map(row => row.id),
    [patch.virtualId], 'only the current carrier payload may remain in the graph');
  const chunk = receipt.chunks.find(row => row.isEntry);
  assert.ok((await read('index.html')).includes(chunk.fileName), 'HTML must load the receipted entry');
  const digests = {};
  for (const artifact of evidence.artifacts) {
    const claim = receipt.artifacts.find(row => row.compilerVariantKey === artifact.compilerVariantKey);
    assert.equal(claim.digest, artifact.digest);
    assert.ok(chunk.modules.some(row => row.id === claim.virtualId && row.renderedLength > 0), claim.virtualId);
    digests[artifact.definitionName] = claim.digest;
  }
  assert.equal(receipt.graph.some(row => row.id.includes('side-panel.html')), registered);
  const code = await read(chunk.fileName);
  const encoded = await read(chunk.fileName + '.map');
  const raw = JSON.parse(encoded);
  const map = new SourceMap(raw);
  for (const [file, name] of [
    ['view.html', revised ? 'revisedLabel' : 'primaryLabel'],
    ...(registered ? [['side-panel.html', updated ? 'otherLabel' : 'sideLabel']] : []),
  ]) {
    const html = await readFile(resolve(app.root, 'src', file), 'utf8');
    const offset = code.search(new RegExp('name:\\s*["\'`]' + name + '["\'`]'));
    const origin = map.findEntry(...position(code, offset));
    assert.equal(basename(origin.originalSource), file);
    assert.equal(raw.sourcesContent[raw.sources.indexOf(origin.originalSource)], html);
    assert.deepEqual([origin.originalLine, origin.originalColumn], position(html, html.indexOf(name)));
  }
  assert.equal(raw.sources.some(file => basename(file) === 'side-panel.html'), registered);

  const server = new StaticBuildServer(lane.outDir);
  const page = await app.browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.goto(await server.start());
    assert.equal(response.status(), 200, 'the completed watch bundle must serve its index');
    assert.deepEqual(errors, []);
    const label = revised ? 'bravo' : 'alpha';
    assert.equal(await page.title(), registered && active ? 'active' : 'plain');
    assert.equal(await page.locator('side-panel').textContent(), !registered ? '' : updated ? 'updated' : 'stable');
    const button = page.locator('button');
    assert.equal(await button.textContent(), label);
    await button.click();
    assert.equal(await button.textContent(), label + '!');
    const image = await page.locator('img').evaluate(img => [img.getAttribute('src'), img.naturalWidth]);
    assert.match(image[0], /^\/assets\/logo-[\w-]+\.svg\?v=3#icon$/);
    assert.equal(image[1], width);
    assert.deepEqual(errors, []);
    return { digests, bridgeDigest: bridge.digest, code: sha256(code), map: sha256(encoded), image };
  } finally {
    await page.close();
    await server.close();
  }
}

test('one Vite preset can be reused after a different resource cohort and a failed build', async t => {
  const app = await stage(t);
  const lane = preset(app, 'dist');
  await lane.run();
  const first = await inspect(app, lane);
  await app.edit('main.ts', main(false));
  await lane.run();
  await inspect(app, lane, { registered: false });
  await app.edit('view.html', view.replace('primaryLabel', 'user.'));
  await assert.rejects(lane.run(), /view\.html/);
  assert.equal(lane.delivered.count, 2);
  assert.equal(lane.provider.evidence()?.generation ?? null, null);
  await app.edit('view.html', view);
  await app.edit('main.ts', main(true));
  await lane.run();
  assert.deepEqual(await inspect(app, lane), first);
  assert.equal(lane.delivered.count, 3);
});

// Let Vite/Rolldown discover the change. No synthetic plugin hooks, manual invalidation, or server restarts.
function nextBuild(watcher, label) {
  return new Promise((resolveBuild, reject) => {
    let result;
    const timer = setTimeout(() => {
      watcher.off('event', listen);
      reject(new Error(`No watch build completed for ${label}`));
    }, 45_000);
    function listen(event) {
      if (event.code === 'BUNDLE_END' || event.code === 'ERROR') result = event;
      if (event.code !== 'END' || result == null) return;
      clearTimeout(timer);
      watcher.off('event', listen);
      resolveBuild(result);
    }
    watcher.on('event', listen);
  });
}

test('an earlier extension candidate invalidates a selected name import and its removal repairs the same watcher', async t => {
  const app = await stage(t);
  const lane = preset(app, 'dist');
  const watcher = await lane.run({});
  try {
    const initial = await nextBuild(watcher, 'initial keys.ts');
    if (initial.code === 'ERROR') throw initial.error;
    const first = await inspect(app, lane);
    const competing = nextBuild(watcher, 'create earlier keys.js');
    await app.edit('keys.js', "export const key='stomp';");
    const rejected = await competing;
    assert.equal(rejected.code, 'ERROR');
    assert.match(rejected.error.message, /Cannot verify resource '\.\/keys'.*keys\.ts.*keys\.js/);
    assert.equal(lane.provider.evidence(), null);
    assert.equal(lane.delivered.count, 1);
    const repair = nextBuild(watcher, 'remove competing keys.js');
    await app.edit('keys.js', null);
    const repaired = await repair;
    if (repaired.code === 'ERROR') throw repaired.error;
    assert.deepEqual(await inspect(app, lane), first);
    assert.equal(lane.delivered.count, 2);
  } finally {
    await watcher.close();
  }
});

test('one Vite watcher follows template and registration inputs, repairs failures, and matches cold output', async t => {
  const app = await stage(t);
  const lane = preset(app, 'dist');
  const watcher = await lane.run({});
  const revision = {};

  async function cycle(file, content, diagnostic) {
    const count = lane.delivered.count;
    const outcome = nextBuild(watcher, file);
    const [result] = await Promise.all([outcome, app.edit(file, content)]);
    if (diagnostic) {
      // Only a real Vite ERROR qualifies. A missing watch dependency or a timeout is not a refusal.
      assert.equal(result.code, 'ERROR', file);
      assert.match(result.error.message, diagnostic);
      assert.equal(lane.delivered.count, count, 'a refusal must not publish a success receipt');
      assert.equal(lane.provider.evidence()?.generation ?? null, null);
    } else {
      if (result.code === 'ERROR') throw result.error;
      assert.equal(lane.delivered.count, count + 1, file);
    }
  }
  async function rebuild(file, content, changes) {
    await cycle(file, content);
    Object.assign(revision, changes);
    return inspect(app, lane, revision);
  }

  let first;
  let metadataEdit;
  try {
    const initial = await nextBuild(watcher, 'initial compilation');
    if (initial.code === 'ERROR') throw initial.error;
    first = await inspect(app, lane);
    const other = await stage(t, app.browser);
    await other.edit('view.html', changed);
    await assert.rejects(async () => {
      const competing = await lane.run({}, other.root);
      await competing.close();
    }, /fresh aureliaAot/);
    assert.equal(lane.delivered.count, 1);
    // The failed second root must not replace the first root's official conventions filter.
    const bridge = await rebuild('view.html', changed, { revised: true });
    assert.notEqual(bridge.digests['my-app'], first.digests['my-app']);
    assert.notEqual(bridge.bridgeDigest, first.bridgeDigest);
    assert.equal(bridge.digests['side-panel'], first.digests['side-panel']);
    const paired = await rebuild('side-panel.html', panel.replace('sideLabel', 'otherLabel'), { updated: true });
    assert.notEqual(paired.digests['side-panel'], first.digests['side-panel']);
    assert.equal(paired.digests['my-app'], bridge.digests['my-app']);

    // Neither template nor the attribute declaration changes: the selected name comes from a third module.
    metadataEdit = await rebuild('keys.ts', "export const key = 'stomp';", { active: false });
    assert.notEqual(metadataEdit.digests['my-app'], paired.digests['my-app']);
    assert.deepEqual(await rebuild('keys.ts', source['keys.ts'], { active: true }), paired);
    await rebuild('main.ts', main(false), { registered: false });
    assert.deepEqual(await rebuild('main.ts', main(true), { registered: true }), paired);

    const resized = await rebuild('logo.svg', asset(24), { width: 24 });
    assert.notEqual(resized.image[0], paired.image[0]);
    await cycle('logo.svg', null, /logo\.svg/);
    assert.deepEqual(await rebuild('logo.svg', asset(16), { width: 16 }), paired);
    await cycle('view.html', view.replace('primaryLabel', 'user.'), /view\.html/);
    await rebuild('view.html', view, { revised: false });
    assert.deepEqual(await rebuild('side-panel.html', panel, { updated: false }), first);
  } finally {
    await watcher.close();
  }

  // Compare both the recovered graph and the changed graph against clean, independent provider instances.
  const cold = preset(app, 'fresh');
  await cold.run();
  assert.deepEqual(await inspect(app, cold), first);
  await app.edit('view.html', changed);
  await app.edit('side-panel.html', panel.replace('sideLabel', 'otherLabel'));
  await app.edit('keys.ts', "export const key = 'stomp';");
  const edited = preset(app, 'fresh');
  await edited.run();
  assert.deepEqual(await inspect(app, edited, { revised: true, updated: true, active: false }), metadataEdit);
});

test('a first watch failure can be repaired by creating the missing asset outside src', async t => {
  const app = await stage(t);
  await app.edit('view.html', view.replace('./logo.svg', '../media/nested/logo.svg'));
  const lane = preset(app, 'dist');
  const watcher = await lane.run({});
  let attempts = 0;
  watcher.on('event', event => { if (event.code === 'BUNDLE_START') attempts++; });
  try {
    const first = await nextBuild(watcher, 'initial refusal');
    assert.equal(first.code, 'ERROR');
    assert.match(first.error.message, /media[/\\]nested[/\\]logo\.svg/);
    assert.equal(lane.delivered.count, 0);
    assert.equal(lane.provider.evidence(), null);
    // Neither a new parent nor an unrelated sibling should spend a generation.
    const directory = resolve(app.root, 'media/nested');
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, 'other.svg'), asset(8));
    await delay(350);
    assert.equal(attempts, 1);
    // No previous successful dependency graph can supply this edge.
    const [repaired] = await Promise.all([
      nextBuild(watcher, 'missing template asset'),
      writeFile(resolve(directory, 'logo.svg'), asset(32)),
    ]);
    if (repaired.code === 'ERROR') throw repaired.error;
    assert.equal(lane.delivered.count, 1);
    await inspect(app, lane, { width: 32 });
  } finally {
    await watcher.close();
  }
  assert.equal(lane.provider.evidence()?.generation ?? null, null);
});

test('a runtime HTML companion style can be added, superseded and removed without touching the template', async t => {
  const app = await stage(t);
  await app.edit('view.html', '<side-panel></side-panel>');
  const lane = preset(app, 'dist', {
    compilationMode: 'hybrid', runtimeTemplates: ['src/side-panel.html'], runtimeConfiguration: 'preserve',
    conventions: { templateAssets: false, cssExtensions: ['.pcss'] },
  });
  const server = new StaticBuildServer(lane.outDir);
  const url = await server.start();
  const page = await app.browser.newPage();
  const watcher = await lane.run({});
  async function check(expected, file, value) {
    const outcome = nextBuild(watcher, file ?? 'initial runtime template');
    if (file != null) await app.edit(file, value == null ? null : `output { --check-fresh: ${value}; }`);
    const result = await outcome;
    if (result.code === 'ERROR') throw result.error;
    const { receipt, evidence } = lane.delivered;
    assert.deepEqual(evidence.artifacts.map(row => row.definitionName), ['my-app']);
    assert.deepEqual(receipt.runtimeTemplates.map(file => basename(file)), ['side-panel.html']);
    assert.equal((await page.goto(url)).status(), 200);
    const style = await page.locator('output').evaluate(element =>
      getComputedStyle(element).getPropertyValue('--check-fresh').trim());
    assert.equal(style, expected);
  }
  try {
    await check('');
    await check('custom', 'side-panel.pcss', 'custom');
    await check('plain', 'side-panel.css', 'plain');
    await check('module', 'side-panel.module.css', 'module');
    await check('plain', 'side-panel.module.css', null);
    await check('custom', 'side-panel.css', null);
    await check('', 'side-panel.pcss', null);
  } finally {
    await watcher.close();
    await page.close();
    await server.close();
  }
});
