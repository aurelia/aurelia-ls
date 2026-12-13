/* global document, window */
// node packages/aot-assurance/scripts/check-development.mjs <external installed npm consumer>
// See aot-vite/PRIVATE-INSTALL.md. Use the root printed by probe-private-install.mjs --keep.
// Only the observer and Playwright come from this workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [, , directory, target = 'rc2'] = process.argv;
assert.ok(target === 'rc2' || target === 'post-rc2-preview');
assert.ok(directory, 'Supply a standalone installation of the private AOT packages and Aurelia RC.2');
const consumer = realpathSync(directory);
const workspace = resolve(import.meta.dirname, '../../..');
assert.ok(consumer !== workspace && !consumer.startsWith(workspace + sep));
const versions = {};
for (const name of ['vite', 'aurelia', '@aurelia/vite-plugin', '@aurelia-ls/aot', '@aurelia-ls/aot-vite']) {
  const local = realpathSync(join(consumer, 'node_modules', name));
  assert.ok(local.startsWith(consumer + sep), 'External package link: ' + name);
  versions[name] = JSON.parse(readFileSync(join(local, 'package.json'), 'utf8')).version;
}
assert.equal(versions.aurelia, '2.0.0-rc.2');
const root = mkdtempSync(join(consumer, 'development-'));
cpSync(resolve(import.meta.dirname, '../fixtures/development'), root, { recursive: true });
if (target === 'post-rc2-preview') {
  const file = join(root, 'vite.config.mjs');
  const config = readFileSync(file, 'utf8');
  assert.ok(config.includes("compilationMode: 'strict'"));
  writeFileSync(file, config.replace("compilationMode: 'strict'", "compilerTarget: 'post-rc2-preview', compilationMode: 'strict'"));
}
const vite = await import(pathToFileURL(createRequire(join(root, 'vite.config.mjs')).resolve('vite')));
const endpoint = { host: '127.0.0.1', port: 0, strictPort: true };
const view = join(root, 'src/my-app.html');
const model = join(root, 'src/my-app.ts');
const widget = join(root, 'ordinary.js');
const style = join(root, 'src/tone.css');
const original = readFileSync(view, 'utf8');
const source = readFileSync(model, 'utf8');
const malformed = original.replace('value.bind="draft"', 'value.bind="draft +"');
const hash = data => createHash('sha256').update(data).digest('hex');
const browser = await chromium.launch();
const cwd = process.cwd();
try {
  process.chdir(root);
  console.log(JSON.stringify({ root, target, versions, browser: browser.version() }));
  execFileSync(process.execPath, [join(consumer, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', root]);
  await development();
  await preview();
  await invalidFirstStart();
  await decoratedRoot();
} finally {
  process.chdir(cwd);
  await browser.close();
}

async function development() {
  const server = await vite.createServer({ server: endpoint, logLevel: 'silent' });
  const page = await browser.newPage();
  const messages = [];
  const errors = [];
  let documents = 0;
  page.on('console', message => {
    if (message.text().includes('No event modifier handler registered')) errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) documents++; });
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const event = JSON.parse(String(payload));
    messages.push(event.type === 'custom' ? event.event : event.type);
  }));
  function record(label, extra = {}) {
    assert.deepEqual(errors, [], label);
    console.log(JSON.stringify({ label, documents, events: messages.splice(0), ...extra }));
  }
  try {
    await server.listen();
    const url = server.resolvedUrls.local[0];
    assert.equal(new URL(url).pathname, '/sub/');
    const cold = await loadCompiled(page, url, 'Hello');
    await server.waitForRequestsIdle();
    await ready(page, 'Hello', 'first');
    assert.ok(messages.includes('connected'));
    record('cold', cold);

    await editState(page);
    const start = documents;
    writeFileSync(widget, readFileSync(widget, 'utf8').replace('original', 'changed'));
    await page.waitForFunction(() => document.querySelector('#independent')?.textContent === 'changed');
    assert.ok(messages.includes('update'));
    await preserved(page);
    record('ordinary-vite-hmr');

    const css = readFileSync(style, 'utf8');
    for (const color of ['rgb(45, 136, 212)', 'rgb(31, 69, 107)']) {
      writeFileSync(style, css.replace('rgb(31, 69, 107)', color));
      await page.waitForFunction(value => window.getComputedStyle(document.querySelector('#heading')).color === value, color);
      assert.equal(documents, start);
      assert.ok(messages.includes('update'));
      await preserved(page);
      record('ordinary-css-hmr', { color });
    }

    for (const heading of ['Welcome', 'Hello']) {
      writeFileSync(view, original.replace('Hello', heading));
      await page.waitForFunction(text => document.querySelector('#heading')?.textContent === text, heading);
      assert.equal(documents, start, 'Hot text edit navigated the document');
      assert.ok(messages.includes('aurelia-aot:text'));
      await preserved(page);
      const fresh = await browser.newPage();
      try {
        // A second client must get the same edited template from the server, not a stale cold module.
        const loaded = await loadCompiled(fresh, url, heading);
        await ready(fresh, heading, 'first');
        await stop(fresh);
        record('hot-' + heading, loaded);
      } finally {
        await fresh.close();
      }
    }
    await page.locator('#increment').click();
    assert.equal(await page.locator('#counter').textContent(), '2', 'Listener removed or duplicated after HMR');

    writeFileSync(view, malformed);
    const code = await errorOverlay(page);
    assert.equal(documents, start, 'A failed edit navigated away from the last working application');
    assert.equal(await page.locator('#mirror').textContent(), 'typed');
    assert.equal(await page.locator('#counter').textContent(), '2');
    record('malformed', { code });

    const moved = original.replace('Hello', '<span>Recovered</span>');
    const beforeRepair = documents;
    writeFileSync(view, moved);
    await ready(page, 'Recovered', 'first');
    assert.ok(documents > beforeRepair);
    assert.equal(await page.locator('#heading > span').count(), 1);
    record('repair-with-structural-reload');

    await editState(page);
    const beforeScript = documents;
    writeFileSync(model, source.replace("'first'", "'second'"));
    await ready(page, 'Recovered', 'second');
    assert.ok(documents > beforeScript);
    await editState(page);
    await stop(page);
    record('class-reload-and-dispose');
  } finally {
    await page.close();
    await server.close();
    assert.ok(!server.httpServer?.listening);
  }
  writeFileSync(view, original);
  writeFileSync(model, source);
}

async function errorOverlay(page) {
  await page.waitForFunction(() => document.querySelector('vite-error-overlay')?.shadowRoot?.textContent);
  const overlay = await page.locator('vite-error-overlay').evaluate(el => el.shadowRoot.textContent);
  assert.match(overlay, /my-app\.html/);
  const code = overlay.match(/AUR\d+/)?.[0];
  assert.ok(code, 'No Aurelia error surfaced in Vite');
  return code;
}

async function invalidFirstStart() {
  // The previous preview ran with deliberately invalid current source. No prior successful dev session here.
  const server = await vite.createServer({ server: endpoint, logLevel: 'silent' });
  const page = await browser.newPage();
  try {
    await server.listen();
    await page.goto(server.resolvedUrls.local[0]);
    const code = await errorOverlay(page);
    assert.equal(await page.locator('#heading').count(), 0, 'Invalid first boot returned stale output');
    writeFileSync(view, original.replace('Hello', 'Restarted'));
    await ready(page, 'Restarted', 'first');
    await editState(page);
    await stop(page);
    console.log(JSON.stringify({ label: 'invalid-start-and-repair', code }));
  } finally {
    await page.close();
    await server.close();
  }
}

async function decoratedRoot() {
  writeFileSync(view, original);
  writeFileSync(model, [
    "import { customElement } from 'aurelia';",
    "import template from './my-app.html';",
    "@customElement({ name: 'my-app', template })",
    source,
  ].join('\n'));
  const server = await vite.createServer({ server: endpoint, logLevel: 'silent' });
  const page = await browser.newPage();
  const hot = [];
  let documents = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) documents++; });
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const event = JSON.parse(String(payload));
    if (event.event === 'aurelia-aot:text') hot.push(event.data);
  }));
  try {
    await server.listen();
    const url = server.resolvedUrls.local[0];
    const receipt = await loadCompiled(page, url, 'Hello', true);
    await editState(page);
    const initial = documents;
    for (const text of ['One', 'Two', 'Three']) {
      writeFileSync(view, original.replace('Hello', text));
      await page.waitForFunction(value => document.querySelector('#heading')?.textContent === value, text);
      assert.equal(documents, initial);
      await preserved(page);
    }
    assert.equal(hot.length, 3);
    assert.ok(hot.every(update => Object.keys(update).sort().join() === 'fields,from,key,to'
      && /^[a-f0-9]{64}$/.test(update.key) && update.key === hot[0].key));
    // The client must check node identity, not merely the old text.
    await page.evaluate(() => {
      const heading = document.querySelector('#heading');
      heading.replaceWith(heading.cloneNode(true));
    });
    writeFileSync(view, original.replace('Hello', 'Safe restart'));
    await ready(page, 'Safe restart', 'first');
    assert.equal(documents, initial + 1);
    const ids = [...server.environments.client.moduleGraph.idToModuleMap.keys()];
    assert.equal(ids.filter(id => id.includes('aurelia-aot:development/payload/')).length, 1);
    console.log(JSON.stringify({ label: 'hot-decorator-and-stale-reload', documents, updates: hot.length, ...receipt }));
    unlinkSync(view);
    const hint = "Removed 'src/my-app.html'. Restore it or update the reference.";
    await page.waitForFunction(text =>
      document.querySelector('vite-error-overlay')?.shadowRoot?.textContent?.includes(text), hint);
    assert.equal(documents, initial + 1);
    writeFileSync(view, original);
    await ready(page, 'Hello', 'first');
    assert.ok(documents > initial + 1);
    await stop(page);
    console.log(JSON.stringify({ label: 'deleted-view-and-repair', documents, hint }));
  } finally {
    await page.close();
    await server.close();
  }
}

async function loadCompiled(page, url, heading, decorated = false) {
  const assets = [];
  page.on('response', r => {
    if (r.url().includes('aurelia-aot') && r.request().resourceType() === 'script') assets.push(r);
  });
  await page.goto(url);
  await ready(page, heading, 'first');
  const template = assets.find(r => decorated
    ? r.url().includes('aurelia-aot:development/payload/')
    : new URL(r.url()).pathname.endsWith('/my-app.html'));
  const config = assets.find(r => r.url().includes('configuration'));
  assert.ok(template && config, 'Missing AOT template or runtime configuration responses');
  const code = await template.text();
  assert.ok(code.includes('needsCompile') && code.includes('AccessScope') && code.includes(heading));
  const runtime = await config.text();
  assert.match(runtime, /AOT expression parser has no precompiled/);
  return { templateSHA256: hash(code), runtimeSHA256: hash(runtime) };
}

async function ready(page, heading, draft) {
  await page.waitForFunction(([expected, initial]) => window.live
    && document.querySelector('#heading')?.textContent === expected
    && document.querySelector('#mirror')?.textContent === initial
    && !document.querySelector('vite-error-overlay'), [heading, draft]);
  assert.equal(await page.locator('#counter').textContent(), '0');
  assert.equal(await page.locator('#draft').inputValue(), draft);
}

async function editState(page) {
  await page.locator('#increment').click();
  await page.locator('#draft').fill('typed');
  await page.waitForFunction(() => document.querySelector('#mirror')?.textContent === 'typed');
  await page.evaluate(() => {
    const input = document.querySelector('#draft');
    input.setSelectionRange(1, 4);
    window.original = { input, model: window.live.model };
  });
  await preserved(page);
}

async function preserved(page) {
  const state = await page.evaluate(() => {
    const input = document.querySelector('#draft');
    const model = window.live.model;
    return {
      instance: model === window.original.model, mounts: model.mounts, unmounts: model.unmounts,
      input: input === window.original.input, focused: document.activeElement === input,
      selection: [input.selectionStart, input.selectionEnd], draft: input.value,
      mirror: document.querySelector('#mirror').textContent, counter: document.querySelector('#counter').textContent,
    };
  });
  assert.deepEqual(state, {
    instance: true, mounts: 1, unmounts: 0, input: true, focused: true,
    selection: [1, 4], draft: 'typed', mirror: 'typed', counter: '1',
  });
}

async function stop(page) {
  const result = await page.evaluate(async () => {
    const model = window.live.model;
    const button = document.querySelector('#increment');
    const count = model.count;
    await window.live.stop();
    button.click();
    return { mounts: model.mounts, unmounts: model.unmounts, staleClicks: model.count - count,
      remaining: document.querySelector('my-app').childNodes.length };
  });
  assert.deepEqual(result, { mounts: 1, unmounts: 1, staleClicks: 0, remaining: 0 });
}

async function preview() {
  const build = await vite.build({ mode: 'production', logLevel: 'silent' });
  const entry = build.output.find(chunk => chunk.type === 'chunk' && chunk.isEntry);
  const bytes = readFileSync(join(root, 'dist', entry.fileName));
  assert.ok(bytes.includes('AOT expression parser has no precompiled'));
  writeFileSync(view, malformed);
  const server = await vite.preview({ preview: endpoint, logLevel: 'silent' });
  const page = await browser.newPage();
  try {
    const url = server.resolvedUrls.local[0];
    const script = page.waitForResponse(new URL(entry.fileName, url).href);
    await page.goto(url);
    await ready(page, 'Hello', 'first');
    const servedSHA256 = hash(await (await script).body());
    assert.equal(servedSHA256, hash(bytes));
    await editState(page);
    await stop(page);
    assert.ok(!existsSync(join(root, 'unexpected-preview-analysis')));
    console.log(JSON.stringify({ label: 'static-preview-invalid-source', servedSHA256 }));
  } finally {
    await page.close();
    await server.close();
    assert.ok(!server.httpServer.listening);
  }
}
