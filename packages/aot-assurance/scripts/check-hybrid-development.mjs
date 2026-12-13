/* global document, window, getComputedStyle */
// node packages/aot-assurance/scripts/check-hybrid-development.mjs <external installed npm consumer>
// Only the observer, copied browser fixture and Playwright come from this workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [, , directory, target = 'rc2'] = process.argv;
assert.ok(target === 'rc2' || target === 'post-rc2-preview');
assert.ok(directory, 'Supply the external consumer printed by probe-private-install.mjs --keep');
const consumer = realpathSync(directory);
const workspace = resolve(import.meta.dirname, '../../..');
assert.ok(consumer !== workspace && !consumer.startsWith(workspace + sep));
const versions = {};
for (const name of ['vite', 'typescript', 'aurelia', '@aurelia/runtime-html', '@aurelia/vite-plugin',
  '@aurelia-ls/aot', '@aurelia-ls/aot-vite']) {
  const local = realpathSync(join(consumer, 'node_modules', name));
  assert.ok(local.startsWith(consumer + sep), 'External package link: ' + name);
  versions[name] = JSON.parse(readFileSync(join(local, 'package.json'), 'utf8')).version;
}
assert.equal(versions.aurelia, '2.0.0-rc.2');

const root = mkdtempSync(join(consumer, 'hybrid-development-'));
cpSync(resolve(import.meta.dirname, '../fixtures/hybrid-runtime'), root, { recursive: true });
const config = join(root, 'vite.config.mjs');
writeFileSync(config, `
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';

export default {
  base: '/base/',
  cacheDir: '.vite-cache',
  plugins: aureliaAot({
    provider: new SemanticAotArtifactProvider(),
    compilerTarget: ${JSON.stringify(target)},
    conventions: { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true },
    compilationMode: 'hybrid',
    runtimeTemplates: ['src/runtime-panel.html'],
  }),
};
`);
const vite = await import(pathToFileURL(createRequire(config).resolve('vite')));
const css = join(root, 'src/runtime-panel.css');
const sibling = join(root, 'src/delivery-summary.ts');
const panel = join(root, 'src/runtime-panel.ts');
const browser = await chromium.launch();
const cwd = process.cwd();
try {
  process.chdir(root);
  console.log(JSON.stringify({ root, target, versions, browser: browser.version() }));
  execFileSync(process.execPath, [join(consumer, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', root]);
  await exercise();
} finally {
  process.chdir(cwd);
  await browser.close();
}

async function exercise() {
  const server = await vite.createServer({
    configLoader: 'native', logLevel: 'silent', server: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  const page = await browser.newPage();
  const messages = [];
  const errors = [];
  const scripts = [];
  let documents = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) documents++; });
  page.on('response', response => {
    if (response.request().resourceType() === 'script') scripts.push(response);
  });
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const event = JSON.parse(String(payload));
    messages.push(event.type === 'custom' ? event.event : event.type);
    if (event.type === 'error') errors.push(event.err.message);
  }));
  const report = (label, detail) => {
    assert.deepEqual(errors, [], label);
    console.log(JSON.stringify({ label, documents, events: messages.splice(0), ...detail }));
  };
  async function reload(edit) {
    scripts.length = 0;
    await Promise.all([page.waitForEvent('framenavigated', frame => frame === page.mainFrame()), edit()]);
    assert.ok(messages.includes('full-reload'));
  }
  async function activate(label, width, city = 'Oslo') {
    await page.waitForFunction(() => window.deliveryApp?.isRunning && !document.querySelector('vite-error-overlay'));
    await server.waitForRequestsIdle();
    assert.equal(new URL(page.url()).pathname, '/base/');
    assert.equal(await page.locator('#quote').count(), 0);
    assert.equal(await page.locator('#summary').textContent(), 'Destination [  Milan  ] / none');
    await page.locator('#options').click();
    await page.locator('#city').fill('  Oslo  ');
    await page.waitForFunction(([expected, border]) => {
      const quote = document.querySelector('#quote');
      return quote?.textContent === `Quote for [${expected}]` && getComputedStyle(quote).borderLeftWidth === border;
    }, [city, width]);
    await page.locator('#switch').click();
    assert.equal(await page.locator('#rate').textContent(), 'Express to ' + city);
    await page.locator('#rate').click();
    assert.equal(await page.locator('#summary').textContent(), 'Destination [  Oslo  ] / 1:express:' + city);
    report(label, { width, city });
  }
  async function delivered(cold) {
    const hash = text => createHash('sha256').update(text).digest('hex');
    const runtime = scripts.find(r => decodeURIComponent(new URL(r.url()).pathname).endsWith('/runtime-panel.$au.ts'));
    const patches = scripts.filter(r => r.url().includes('aurelia-aot') && r.url().includes('/payload/'));
    assert.ok(runtime && patches.length === 2, 'Expected one runtime template and two AOT payloads');
    // On a structural edit, unchanged modules may return 304. Only the new sibling
    // must supply fresh bytes. The cold document must supply all three.
    const template = runtime.ok() ? await runtime.text() : null;
    if (cold) assert.ok(template?.includes('Quote for') && template.includes('au-compose'));
    const payloads = await Promise.all(patches.filter(r => r.ok()).map(r => r.text()));
    if (cold) assert.equal(payloads.length, 2);
    assert.ok(payloads.every(text => text.includes('needsCompile') && text.includes('AccessScope')));
    const summary = payloads.find(text => text.includes('Destination ['));
    assert.ok(summary, 'Compiled sibling missing');
    if (!cold) assert.ok(summary.includes('aside'));
    const result = { runtimeSHA256: template == null ? undefined : hash(template), summarySHA256: hash(summary) };
    report('delivered', result);
    return result;
  }
  try {
    await server.listen();
    await page.goto(server.resolvedUrls.local[0]);
    await activate('lazy-panel', '0px');
    const cold = await delivered(true);

    await reload(() => writeFileSync(css, '#quote { border-left: 4px solid teal; }', { flag: 'wx' }));
    await activate('companion-created', '4px');
    const before = documents;
    await page.evaluate(() => {
      window.original = { model: window.deliveryApp.root.controller.viewModel, rate: document.querySelector('#rate') };
    });
    writeFileSync(css, '#quote { border-left: 9px solid navy; }');
    await page.waitForFunction(() => {
      const quote = document.querySelector('#quote');
      return !window.original || (quote && getComputedStyle(quote).borderLeftWidth === '9px');
    });
    assert.equal(documents, before, 'Ordinary CSS edit reloaded the page');
    assert.ok(messages.includes('update'));
    assert.ok(await page.evaluate(() => window.deliveryApp.root.controller.viewModel === window.original.model
      && document.querySelector('#rate') === window.original.rate));
    await page.locator('#rate').click();
    assert.equal(await page.locator('#summary').textContent(), 'Destination [  Oslo  ] / 2:express:Oslo');
    report('companion-edited', { width: '9px' });

    await reload(() => unlinkSync(css));
    await activate('companion-removed', '0px');
    const summary = readFileSync(sibling, 'utf8');
    await reload(() => writeFileSync(sibling, summary.replace('<output', '<aside><output')
      .replace('</output>', '</output></aside>')));
    await activate('sibling-replaced', '0px');
    assert.equal(await page.locator('delivery-summary aside > #summary').count(), 1);
    assert.notEqual((await delivered(false)).summarySHA256, cold.summarySHA256);

    const source = readFileSync(panel, 'utf8');
    await reload(() => writeFileSync(panel, source.replace('String(value).trim()', 'String(value).trim().toUpperCase()')));
    await activate('setter-replaced', '0px', 'OSLO');
    const stopped = await page.evaluate(async () => {
      const app = window.deliveryApp;
      const model = app.root.controller.viewModel;
      const rate = document.querySelector('#rate');
      await app.stop(true);
      app.dispose();
      rate.click();
      return { running: app.isRunning, count: model.count, remaining: document.querySelector('delivery-app').childNodes.length };
    });
    assert.deepEqual(stopped, { running: false, count: 1, remaining: 0 });
    report('disposed', stopped);
  } catch (error) {
    console.error({ documents, messages, errors, scripts: scripts.map(r => r.url()).filter(url => url.includes('/src/')) });
    throw error;
  } finally {
    await page.close();
    await server.close();
    assert.ok(!server.httpServer?.listening);
  }
}
