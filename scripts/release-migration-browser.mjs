// Native oracle: only the driver and bundler come from this repository.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { verifyMigration } from './release-migration-check.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const origin = 'https://navigation.test';

async function bundle({ root, workspace, packages, examples }, scenario, legacy = false) {
  const control = fileURLToPath(new URL('../fixtures/release-migration/pressure.ts', import.meta.url));
  const source = scenario ? 'const scenario = ' + JSON.stringify(scenario) + ';\n' +
    (legacy ? "import { LegacyUrlSyntax as compatibility } from '@aurelia/router';\n" : 'const compatibility = null;\n') +
    readFileSync(control, 'utf8') : legacy
      ? "import { LegacyUrlSyntax } from '@aurelia/router';\n" + readFileSync(path.join(root, 'src/main.ts'), 'utf8')
        .replace('StandardConfiguration, RouterConfiguration);', 'StandardConfiguration, RouterConfiguration, LegacyUrlSyntax);')
      : null;
  const result = await build({
    absWorkingDir: root, bundle: true, write: false, metafile: true,
    plugins: examples ? [{
      name: 'fixture-only-control',
      setup(builder) {
        builder.onLoad({ filter: /\.(ts|js|html)$/ }, args => {
          if (!examples.has(args.path)) return;
          return { contents: examples.get(args.path), loader: args.path.endsWith('.html') ? 'text' : path.extname(args.path).slice(1) };
        });
      },
    }] : [],
    ...(source ? { stdin: { contents: source, resolveDir: scenario ? root : path.join(root, 'src'), loader: 'ts' } }
      : { entryPoints: ['src/main.ts'] }),
    format: 'esm', target: 'es2022', loader: { '.html': 'text' },
    banner: { js: 'globalThis.faults = []; globalThis.addEventListener("unhandledrejection", e => globalThis.faults.push(String(e.reason)));' },
  });
  const inputs = {}, closure = {};
  for (const id of Object.keys(result.metafile.inputs)) {
    if (id === '<stdin>') { inputs[id] = digest(source); continue; }
    const file = realpathSync(path.resolve(root, id));
    const hash = digest(examples?.get(file) ?? readFileSync(file));
    if (id.startsWith('src/')) inputs[id] = hash;
    else {
      const key = path.relative(workspace, file).split(path.sep).join('/').split('/dist/')[0];
      assert.equal(packages[key]?.esmSha256, hash, file);
      closure[key] = hash;
    }
  }
  for (const name of ['router', 'route-recognizer', 'runtime-html', 'kernel']) {
    assert.equal(Object.keys(closure).filter(key => key.endsWith('/@aurelia/' + name)).length, 1, name);
  }
  const code = result.outputFiles[0].text;
  return { code, proof: { inputs, closure, entry: digest(code) } };
}

async function reader(browser, code) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  let documents = 0;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/entry.js') return route.fulfill({ contentType: 'text/javascript', body: code });
    if (request.resourceType() !== 'document') return route.abort();
    documents++;
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><base href="/"><script type="module" src="/entry.js"></script><body></body>' });
  });
  const state = async () => {
    const snapshot = await page.evaluate(async () => {
      await globalThis.tasksSettled();
      const views = Array.from(globalThis.document.querySelectorAll('au-viewport > *'), el => el.localName);
      const item = globalThis.document.querySelector('item-page')?.textContent;
      return {
        url: globalThis.location.pathname + globalThis.location.search + globalThis.location.hash, views, item, events: globalThis.events,
        startup: globalThis.startup, faults: globalThis.faults, title: globalThis.document.title, calls: globalThis.calls?.(),
        objectAttribute: globalThis.document.getElementById('object')?.getAttribute('href'),
      };
    });
    if (errors.length) snapshot.errors = errors.slice();
    return snapshot;
  };
  const enter = async url => {
    errors.length = 0;
    if (url === null) await page.reload();
    else {
      await page.goto('about:blank');
      await page.goto(origin + url);
    }
    await page.waitForFunction(() => globalThis.root != null || globalThis.startup != null);
    return state();
  };
  async function trial({ start = '/', owner, method, args = [], link, client, destination }) {
    const before = await enter(start);
    const row = { start, owner, method, args, link, client, destination, before };
    if (before.startup || (!link && !method)) return row;
    await page.evaluate(() => { globalThis.events.length = 0; });
    if (link) {
      if (destination) await page.evaluate(async value => {
        globalThis.root.destination = value;
        await globalThis.tasksSettled();
      }, destination);
      const anchor = page.locator('#' + link);
      const value = await anchor.getAttribute('href');
      row.attribute = value;
      if (value != null) assert.equal(new URL(value, page.url()).origin, origin);
      row.href = value == null ? null : new URL(value, page.url()).href.slice(origin.length);
      if (value == null) return row;
      const count = documents;
      await anchor.click();
      await page.waitForFunction(() => globalThis.startup || (globalThis.root &&
        (globalThis.events.some(e => e !== 'start') || globalThis.faults.length > 0)));
      // Rejected links can emit a late pageerror after cancellation and
      // recovery. Observe it before the next document takes ownership.
      await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
      row.documentNavigation = documents !== count;
    } else {
      row.result = await page.evaluate(async ({ owner, method, args, client }) => {
        const model = owner == null ? globalThis.root : globalThis.model(owner);
        if (client) args = [client === 'router' ? globalThis.root.router : { load: value => 'local:' + value }];
        let result;
        try {
          result = model[method](...args);
        } catch (error) {
          return { kind: 'threw', error: String(error) };
        }
        if (typeof result?.then !== 'function') return { kind: 'returned', value: result };
        try {
          return { kind: 'fulfilled', value: await result };
        } catch (error) {
          return { kind: 'rejected', error: String(error) };
        }
      }, { owner, method, args, client });
    }
    row.after = await state();
    if (row.after.events.includes('end')) row.reload = await enter(null);
    if (row.href != null) row.copied = await enter(row.href);
    return row;
  }
  return { trial, enter, close: () => page.close() };
}

function* journeys() {
  for (const link of ['bare', 'copy', 'explicit', 'stable', 'address', 'alias', 'item', 'pending']) yield { link };
  for (const method of ['bare', 'repeat', 'explicit', 'stable', 'alias', 'item', 'missingParam', 'pathAsId',
    'missingId', 'missingPath', 'child', 'generator', 'namedGenerator', 'invalidGenerator', 'guard', 'deny']) yield { method };
  for (const method of ['query', 'fragment', 'active', 'namedActive']) yield { start: '/archive', method };
  for (const value of ['reports', 'archive']) yield { method: 'dynamic', args: [value] };
  yield { link: 'pending', destination: 'archive' };
  for (const client of ['router', 'local']) {
    yield { method: 'ambiguous', client };
    yield { start: '/actions', owner: 'action-page', method: 'maybe', client };
  }
  for (const value of ['reports', 'archive']) yield { start: '/actions', owner: 'action-page', method: 'dynamic', args: [value] };
  for (const method of ['bare', 'object', 'route', 'path', 'conflict', 'active', 'generated', 'cached', 'selected']) {
    yield { start: '/actions', owner: 'action-page', method };
  }
  for (const start of ['/north/new', '/south/new']) {
    for (const method of ['bare', 'sibling', 'named', 'rooted', 'override', 'reset', 'generated', 'relative', 'absolute', 'active', 'parent']) {
      yield { start, owner: 'leaf-page', method };
    }
    for (const link of ['child', 'parent', 'from-root', 'by-name', 'leaf-href', 'local']) yield { start, link };
  }
  yield { start: '/north/new', owner: 'north-layout', method: 'bare' };
  yield { start: '/north/local' };
  for (const method of ['missing', 'identity']) yield { start: '/lost', owner: 'lost-layout', method };
}

const cases = {
  named: [
    { link: 'suffix' }, { link: 'address' }, { link: 'plain' }, { method: 'suffix' },
    { method: 'grammar' }, { method: 'activeSuffix', start: '/items/42' },
    { start: '/items/42@main' }, { start: '/items/42%40main' },
  ],
  chain: [{ link: 'explicit' }, { link: 'bare' }, { start: '/archive' }, { start: '/reports' }],
  duplicate: [{ method: 'bare' }, { method: 'explicit' }, { method: 'stable' }, { method: 'namedGenerator' }],
  selection: [{ method: 'choose' }, { method: 'loadBest' }, { method: 'guard' }, { method: 'lazy' }],
  siblings: [{ method: 'siblings' }, { method: 'parallel' }],
  native: [{ link: 'raw' }, { link: 'managed' }],
  'eager-context': [{}],
};

async function measure(browser, app, requests, scenario, legacy, historical) {
  const { code, proof } = await bundle(app, scenario, legacy);
  const driver = await reader(browser, code);
  const rows = [], inbound = {};
  try {
    for (const request of requests) rows.push(await driver.trial(request));
    // A previous release can have produced addresses the new app never emits.
    // Replay both the old rendered link and the old committed URL as cold entries.
    if (historical) {
      const addresses = new Set(historical.rows.flatMap(row => [row.href, row.after?.url]));
      for (const url of addresses) if (url) inbound[url] = await driver.enter(url);
    }
  } catch (error) {
    console.error(app.root, scenario, legacy, requests[rows.length]);
    throw error;
  } finally {
    await driver.close();
  }
  return { proof, rows, inbound };
}

// Only pre-authored controls. No selection text from the migration API is
// ever compiled, executed or written to an app file.
export function measureExample(browser, app, example, requests, { legacy, historical } = {}) {
  const files = Array.isArray(example) ? example : [example];
  const examples = new Map(files.map(({ file, text }) => [file, text]));
  assert.equal(examples.size, files.length, 'Duplicate control for the same file');
  return measure(browser, { ...app, examples }, requests, null, legacy, historical);
}

async function pressure(browser, app, run, historical) {
  run.controls = {};
  for (const [scenario, requests] of Object.entries(cases)) {
    for (const legacy of historical ? [false, true] : [false]) {
      const name = scenario + (legacy ? '-legacy' : '');
      run.controls[name] = await measure(browser, app, requests, scenario, legacy, historical?.controls[scenario]);
    }
  }
}

export async function qualify(apps, base) {
  const browser = await chromium.launch();
  const evidence = { browser: browser.version(), runs: {} };
  const save = () => writeFileSync(path.join(base, 'browser.json'), JSON.stringify(evidence, null, 2));
  try {
    for (const label of ['rc2', 'master', 'redesign', 'corrected', 'rc1']) {
      const app = apps[label];
      if (!app) continue;
      console.log('Checking migration fixture:', label);
      const run = evidence.runs[label] = { revision: app.revision };
      const historical = label === 'redesign' || label === 'corrected' ? evidence.runs.rc2 : null;
      try {
        Object.assign(run, await measure(browser, app, [...journeys()], null, false, historical));
        if (historical) run.legacy = await measure(browser, app, [...journeys()], null, true, historical);
        await pressure(browser, app, run, historical);
      } finally {
        save();
      }
    }
    verifyMigration(evidence);
    evidence.verified = true;
    save();
  } finally {
    await browser.close();
  }
}
