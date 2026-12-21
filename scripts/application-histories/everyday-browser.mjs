// Opt-in: node scripts/application-histories/everyday-browser.mjs
// Run the staged applications, not a reconstruction of select coercion or routing.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { isCliEntry } from '../is-cli-entry.mjs';
import { lifecycleFixture } from './lifecycle.mjs';
import { ordersFixture } from './orders.mjs';

const origin = 'https://orders.invalid';
const first = [1, 2, 3, 4, 5];
const second = [6, 7, 8, 9, 10];
const tail = [11, 12, 13];
const overrun = [...second, ...tail];

// Expected model values and pages, not an implementation of the list's
// slice arithmetic. A ten-row list conceals the bad end index.
const orderCases = [
  // Input                                  5      10   page 2    page 3
  [{ count: 10 },                          '5',  '10', second,   []],
  [{ count: 10, binding: 'model' },         5,    10,  second,   []],
  [{},                                     '5',  '10', overrun,  tail],
  [{ binding: 'model' },                    5,    10,  second,   tail],
  [{ options: 'literal' },                 '5',  '10', overrun,  tail],
  [{ options: 'literal', binding: 'model' }, 5,    10,  second,   tail],
  [{ options: 'wrapped' },                 '5',  '10', overrun,  tail],
  [{ options: 'wrapped', binding: 'model' }, 5,    10,  second,   tail],
  [{ options: 'string' },                  '5',  '10', second,   tail],
  [{ options: 'coerce' },                  '5',  '10', second,   tail],
  // The arithmetic still works, but model.bind now writes numbers to a text preference.
  [{ options: 'coerce', binding: 'model' },  5,    10,  second,   tail],
  [{ options: 'literal', select: 'converted' }, 5, 10, second,   tail],
  [{ options: 'literal', select: 'to-view' },   5,  5, second,   tail],
  [{ binding: 'model', router: true },       5,    10,  second,   tail],
  [{ binding: 'model', router: 'disabled' }, 5,    10,  second,   tail],
];

// Subscribe after startup, before the click. A router failure can be reported
// without an unhandled page error. No router import in the plain-anchor app.
const observer = `
import { IRouterEvents } from '@aurelia/router';
const events = root.container.get(IRouterEvents);
window.visits = [];
for (const name of ['navigation-start', 'navigation-end', 'navigation-error', 'navigation-cancel']) {
  events.subscribe('au:router:' + name, event => {
    window.visits.push({ name, id: event.id, error: event.error && String(event.error) });
  });
}`;

async function visit(browser, app, modules, exercise) {
  let page;
  try {
    page = await browser.newPage({ serviceWorkers: 'block', offline: true });
    const errors = [];
    const documents = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(7500);
    const main = Object.keys(app.files).find(file => /^src\/main\.[jt]s$/.test(file));
    const routed = '@aurelia/router' in JSON.parse(app.files['package.json']).dependencies;
    const bundle = await build({
      absWorkingDir: app.root, nodePaths: [modules], bundle: true, write: false, metafile: true,
      target: 'es2022', format: 'esm', loader: { '.html': 'text' },
      stdin: {
        resolveDir: app.root,
        contents: `import './${main}';
import { CustomElement } from '@aurelia/runtime-html';
import { tasksSettled } from '@aurelia/runtime';
const root = CustomElement.for(document.getElementById('app'));
window.readSize = async () => { await tasksSettled(); return root.viewModel.pageSize; };
${routed ? observer : ''}`,
      },
    });
    const inputs = new Set(Object.keys(bundle.metafile.inputs).filter(f => f !== '<stdin>')
      .map(file => realpathSync(path.resolve(app.root, file))));
    const uses = name => inputs.has(realpathSync(path.join(modules, '@aurelia', name, 'dist/esm/index.mjs')));
    assert.ok(uses('runtime-html') && uses('runtime') && uses('template-compiler'));
    assert.equal(uses('router'), routed);
    const shell = readFileSync(path.join(app.root, 'index.html'), 'utf8');
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/' + main) {
        return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
      }
      if (route.request().resourceType() !== 'document') return route.abort();
      documents.push(url.pathname);
      return route.fulfill({ contentType: 'text/html', body: url.pathname === '/' ? shell : '<h2 id="server">Order 42</h2>' });
    });
    await page.goto(origin);
    await page.waitForFunction(() => typeof globalThis.readSize === 'function');
    assert.deepEqual(errors, []);
    const result = await exercise(page);
    return { ...result, documents, errors };
  } finally {
    try { await page?.close(); } finally { app.dispose(); }
  }
}

async function orders(page, fixed = false) {
  const read = () => page.evaluate(async () => {
    const { readSize, document } = globalThis;
    const field = await readSize();
    const option = document.querySelector('option:checked');
    return {
      field, selected: document.querySelector('select').value,
      label: option?.textContent, attribute: option?.getAttribute('model'),
      hasModel: !!option && Object.hasOwn(option, 'model'),
      ids: [...document.querySelectorAll('li')].map(row => Number(row.textContent)),
    };
  });
  const steps = [await read()];
  for (const label of fixed ? ['Ten', 'Five'] : ['10', '5']) {
    await page.locator('#per-page').selectOption({ label });
    steps.push(await read());
  }
  for (let i = 0; i < 2; i++) {
    await page.locator('#next').click();
    steps.push(await read());
  }
  const link = page.locator('#detail');
  const href = await link.getAttribute('href');
  await link.click();
  const destination = page.locator('#server, #record');
  assert.equal(await destination.textContent(), 'Order 42');
  return { steps, href, url: page.url(), destination: await destination.getAttribute('id') };
}

async function delivery(page) {
  assert.deepEqual(await page.evaluate(() => globalThis.visits), []);
  await page.locator('#first').click();
  // An error can be followed by cancellation and a successful recovery
  // navigation back to the list. That isn't a successful delivery.
  await page.waitForFunction(() => globalThis.visits.length >= 2);
  const visits = await page.evaluate(() => globalThis.visits);
  assert.equal(visits[0].name, 'navigation-start');
  assert.ok(Number.isInteger(visits[0].id));
  assert.equal(visits[1].id, visits[0].id);
  const save = page.locator('#save');
  if (visits[1].name === 'navigation-end') await save.click();
  const result = await page.evaluate(() => ({
    loaded: globalThis.document.querySelector('#loaded')?.textContent,
    ready: globalThis.document.querySelector('#ready')?.textContent,
    storage: { ...globalThis.localStorage },
  }));
  return { ...result, visits, url: page.url(), buttons: await save.count() };
}

export async function replayEveryday({
  modules = path.resolve('aurelia/node_modules'), version = '2.0.0-rc.2', profile, language = 'ts',
} = {}) {
  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    for (const [input, five, ten, pageTwo, pageThree] of orderCases) {
      const observed = await visit(browser, ordersFixture({ ...input, version, profile, language }), modules, orders);
      results.push({ input, observed });
      const { steps, errors, documents, destination, href, url } = observed;
      assert.deepEqual(errors, []);
      assert.deepEqual(steps.map(s => s.selected), ['5', '10', '5', '5', '5']);
      assert.deepEqual(steps.map(s => s.field), [five, ten, five, five, five], JSON.stringify(input));
      assert.deepEqual(steps.map(s => s.ids), [
        first, input.select === 'to-view' ? first : [...first, ...second], first, pageTwo, pageThree,
      ], JSON.stringify(input));
      // Same address, same heading. Who delivered the record?
      assert.equal(new URL(href, origin).href, origin + '/orders/42');
      assert.equal(url, origin + '/orders/42');
      assert.equal(destination, input.router === true ? 'record' : 'server');
      assert.deepEqual(documents, input.router === true ? ['/'] : ['/', '/orders/42']);
    }
    // Plain model="5" does not create the model property used by the select
    // observer. Distinct labels expose its fallback to the option text.
    for (const [binding, fields, pageTwo] of [
      ['bare', ['Ten', 'Five'], []],
      ['value', ['10', '5'], overrun],
      ['model', [10, 5], second],
    ]) {
      const input = { options: 'fixed', binding };
      const observed = await visit(browser, ordersFixture({ ...input, version, profile, language }), modules, page => orders(page, true));
      results.push({ input, observed });
      assert.deepEqual(observed.errors, []);
      const steps = observed.steps.slice(1, 3);
      assert.deepEqual(steps.map(s => s.label), ['Ten', 'Five']);
      assert.deepEqual(steps.map(s => s.field), fields, binding);
      assert.equal(steps[1].attribute, binding === 'bare' ? '5' : null);
      assert.equal(steps[1].hasModel, binding === 'model');
      assert.deepEqual(observed.steps[3].ids, pageTwo);
      assert.equal(observed.destination, 'server');
    }
    for (const loaded of ['collision', 'field', 'method']) {
      const observed = await visit(browser, lifecycleFixture({ loaded, version, profile, language }), modules, delivery);
      results.push({ input: { loaded }, observed });
      assert.deepEqual(observed.documents, ['/']);
      const visitResult = observed.visits[1];
      if (loaded === 'collision') {
        assert.equal(visitResult.name, 'navigation-error');
        assert.match(visitResult.error, /loaded is not a function/);
        for (const message of observed.errors) assert.match(message, /loaded is not a function/);
        assert.equal(observed.url, origin + '/');
        assert.equal(observed.loaded, undefined);
        assert.equal(observed.buttons, 0);
        assert.deepEqual(observed.storage, {});
      } else {
        assert.equal(visitResult.name, 'navigation-end');
        assert.deepEqual(observed.errors, []);
        assert.equal(observed.url, origin + '/items/42?itemId=99&ref=nav#details');
        assert.equal(observed.buttons, 1);
        assert.equal(observed.loaded, '42');
        assert.equal(observed.ready, loaded === 'method' ? 'true' : undefined);
        assert.deepEqual(observed.storage, { 'record:42': '42' });
      }
    }
    return { chromium: browser.version(), results };
  } finally {
    await browser.close();
  }
}

if (isCliEntry(import.meta)) console.log(JSON.stringify(await replayEveryday(), null, 2));
