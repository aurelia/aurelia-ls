/* global window, document, getComputedStyle */
// node packages/aot-assurance/scripts/check-development-bursts.mjs <external installed npm consumer>
// A Vite update can be independent for the changed file but not for the build it triggered.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [, , directory, target = 'rc2'] = process.argv;
assert.ok(directory, 'Use the external consumer from probe-private-install.mjs --keep');
assert.ok(target === 'rc2' || target === 'post-rc2-preview');
const consumer = realpathSync(directory);
const workspace = resolve(import.meta.dirname, '../../..');
assert.ok(consumer !== workspace && !consumer.startsWith(workspace + sep));
for (const name of ['vite', 'aurelia', '@aurelia/vite-plugin', '@aurelia-ls/aot', '@aurelia-ls/aot-vite']) {
  assert.ok(realpathSync(join(consumer, 'node_modules', name)).startsWith(consumer + sep), 'External package link: ' + name);
}
const root = mkdtempSync(join(consumer, 'development-burst-'));
cpSync(resolve(import.meta.dirname, '../fixtures/development'), root, { recursive: true });
const config = join(root, 'vite.config.mjs');
const read = file => readFileSync(file, 'utf8');
if (target === 'post-rc2-preview') {
  const settings = read(config);
  assert.ok(settings.includes("compilationMode: 'strict'"));
  writeFileSync(config, settings.replace("compilationMode: 'strict'", "compilerTarget: 'post-rc2-preview', compilationMode: 'strict'"));
}
const vite = await import(pathToFileURL(createRequire(config).resolve('vite')));
const view = join(root, 'src/my-app.html');
const style = join(root, 'src/tone.css');
const widget = join(root, 'ordinary.js');
const original = read(view);
const css = read(style);
const independent = read(widget);
const stock = original.replace('</h1>', '</h1><p id="stock">In stock</p>');
const reserve = stock.replace('increment()', 'count = count + 5');

const cwd = process.cwd();
const browser = await chromium.launch();
try {
  process.chdir(root);
  console.log(JSON.stringify({ root, target, browser: browser.version(), vite: vite.version }));
  await exercise();
} finally {
  process.chdir(cwd);
  await browser.close();
}

async function exercise() {
  let pending;
  // Make both bytes visible to the first compile without relying on OS delivery order.
  // Both edits are real writes. No simulated callbacks, page reloads or client messages.
  const server = await vite.createServer({
    server: { host: '127.0.0.1', port: 0, strictPort: true }, logLevel: 'silent',
    plugins: [{
      name: 'save-template-with-sibling',
      hotUpdate: {
        order: 'pre',
        handler({ file }) {
          if (this.environment.name !== 'client' || !pending) return;
          if (resolve(file) === pending.first && !pending.written) {
            pending.written = true;
            writeFileSync(view, pending.html);
          } else if (pending.written && resolve(file) === view) {
            pending.observed.resolve();
          }
        },
      },
    }],
  });
  const errors = [];
  const page = await browser.newPage();
  let documents = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) documents++; });
  const messages = [];
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const event = JSON.parse(String(payload));
    messages.push(event.event ?? (event.type === 'full-reload' ? 'reload:' + event.path : event.type));
  }));
  function record(label, detail) {
    assert.deepEqual(errors, [], label);
    console.log(JSON.stringify({ label, documents, events: messages.splice(0), ...detail }));
  }
  async function ready(client) {
    await client.waitForFunction(() => window.live && !document.querySelector('vite-error-overlay'));
    await server.waitForRequestsIdle();
  }
  async function interact(client) {
    const count = async () => Number(await client.locator('#counter').textContent());
    const before = await count();
    await client.locator('#increment').click();
    return {
      heading: await client.locator('#heading').textContent(),
      stock: await client.locator('#stock').allTextContents(),
      increment: (await count()) - before,
      color: await client.locator('#heading').evaluate(el => getComputedStyle(el).color),
      widget: await client.locator('#independent').textContent(),
    };
  }
  async function burst(first, value, html) {
    const observed = Promise.withResolvers();
    const timer = setTimeout(() => observed.reject(new Error('Both saves must reach Vite')), 30_000);
    pending = { first, html, written: false, observed };
    try {
      writeFileSync(first, value);
      await observed.promise;
    } finally {
      pending = undefined;
      clearTimeout(timer);
    }
  }
  async function compare(label, expected) {
    const fresh = await browser.newPage();
    fresh.on('pageerror', error => errors.push(error.message));
    try {
      await fresh.goto(page.url());
      await ready(fresh);
      await ready(page);
      const cold = await interact(fresh);
      const mounted = await interact(page);
      record(label, { cold, mounted });
      assert.deepEqual(cold, expected, 'Unexpected cold behavior: ' + label);
      assert.deepEqual(mounted, expected, 'Mounted client missed a saved change: ' + label);
    } finally {
      await fresh.close();
    }
  }

  try {
    await server.listen();
    const url = server.resolvedUrls.local[0];
    const compiled = page.waitForResponse(r => r.url().includes('aurelia-aot') && new URL(r.url()).pathname.endsWith('/my-app.html'));
    await page.goto(url);
    await ready(page);
    const code = await (await compiled).text();
    assert.ok(code.includes('needsCompile') && code.includes('AccessScope'));
    const start = documents;
    await page.locator('#draft').fill('typed');
    await page.locator('#increment').click();
    writeFileSync(widget, independent.replace('original', 'changed'));
    await page.waitForFunction(() => document.querySelector('#independent').textContent === 'changed');
    writeFileSync(view, original.replace('Hello', 'Welcome'));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'Welcome');
    assert.equal(documents, start);
    assert.ok(messages.includes('aurelia-aot:text') && messages.includes('update'));
    assert.equal(await page.locator('#mirror').textContent(), 'typed');
    assert.equal(await page.locator('#counter').textContent(), '1');
    record('independent-then-hot');

    const color = 'rgb(99, 69, 107)';
    await burst(style, css.replace('rgb(31, 69, 107)', color), stock);
    await page.waitForFunction(expected => window.live && getComputedStyle(document.querySelector('#heading')).color === expected, color);
    const expected = { heading: 'Hello', stock: ['In stock'], increment: 1, widget: 'changed', color };
    await compare('style-and-structural-edit', expected);

    // All Aurelia text and DOM structure stay the same. Only an action exposes a stale handler.
    await burst(widget, independent, reserve);
    await page.waitForFunction(() => window.live && document.querySelector('#independent').textContent === 'original');
    await compare('widget-and-listener-edit', { ...expected, increment: 5, widget: 'original' });

    const active = documents;
    const counter = await page.locator('#counter').textContent();
    await burst(style, css, reserve.replace('value.bind="draft"', 'value.bind="draft +"'));
    await page.waitForFunction(() => document.querySelector('vite-error-overlay')?.shadowRoot?.textContent?.includes('my-app.html'));
    assert.equal(active, documents);
    assert.equal(await page.locator('#counter').textContent(), counter);
    record('bad-burst-keeps-app');

    // Let the new tab miss the module-error broadcasts while the first tab
    // remains connected. Its Vite client must still learn about the failure.
    const late = await browser.newPage();
    const release = Promise.withResolvers();
    try {
      await late.route('**/@vite/client', async route => {
        await release.promise;
        await route.continue();
      });
      const failed = late.waitForResponse(r => r.url().endsWith('/src/main.ts') && r.status() === 500);
      await late.goto(url, { waitUntil: 'commit' });
      await failed;
      await server.waitForRequestsIdle();
      release.resolve();
      await late.waitForFunction(() => document.querySelector('vite-error-overlay')?.shadowRoot?.textContent?.includes('my-app.html'));
      assert.equal(await late.locator('#heading').count(), 0);
      record('late-client-has-diagnostic');

      await burst(widget, independent.replace('original', 'restored'), original);
      for (const client of [page, late]) {
        await client.waitForFunction(() => window.live && document.querySelector('#independent').textContent === 'restored'
          && !document.querySelector('vite-error-overlay'));
      }
      const repaired = { ...expected, stock: [], color: 'rgb(31, 69, 107)', widget: 'restored' };
      assert.deepEqual(await interact(late), repaired);
      await compare('repair-and-undo', repaired);
    } finally {
      release.resolve();
      await late.close();
    }
  } finally {
    await page.close();
    await server.close();
  }
}
