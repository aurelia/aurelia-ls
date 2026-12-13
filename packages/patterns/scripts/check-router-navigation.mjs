// Mount the catalog files as shipped. The caller supplies a trusted, isolated
// npm installation; never run code or config from an application under review.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { getAureliaPatternExample } from '../out/index.js';

const origin = 'https://patterns.test';
const detail = '/projects/release-readiness';
const company = '/companies/acme';
const nested = company + '/projects/k?tab=activity';
const cases = [
  ['relative-context-navigation', 'AccountArea', [
    ['/accounts', 'Open preferences', '/accounts/platform/preferences', 'Preferences route loaded.', { button: true }],
    ['/', 'Open preferences', '/accounts/platform/preferences', 'Preferences route loaded.', { button: true }],
    ['/accounts/platform/preferences', 'Back to accounts', '/accounts', 'Platform'],
  ]],
  ['critical-loading', 'ProjectArea', [
    ['/projects', 'Release readiness', detail, 'Smoke tests passed'],
    ['/', 'Release readiness', detail, 'Owner: Platform'],
    ['/projects', 'Accessibility pass', '/projects/accessibility-pass', 'Owner: Design systems'],
    [detail, 'All projects', '/projects', 'Accessibility pass', { direct: '/projects/missing' }],
  ]],
  ['guard-redirect', 'ProjectRoutes', [
    ['/projects', 'Release readiness', detail, 'Project release-readiness'],
    ['/', 'Release readiness', detail, 'Project release-readiness'],
    ['/projects', 'Unknown project', '/projects', 'Release readiness', { denied: '/projects/unknown-project' }],
    ['/', 'Unknown project', '/projects', 'Release readiness', { denied: '/projects/unknown-project' }],
  ]],
  ['error-fallback', 'HelpArea', [
    ['/missing', 'Return to help home', '/help', 'Help home page', { before: 'That help page is not available.' }],
    ['/help', 'Search', '/help/search', 'Search help'],
    ['/help/search', 'Help home', '/help', 'Help home page'],
  ]],
  ['route-parameters', 'AdminRoutes', [
    [nested, 'All projects', company, 'Projects for acme', { before: 'Current tab: activity' }],
    ['/companies/acme%2Fwest/projects/k', 'All projects', '/companies/acme%2Fwest', 'Projects for acme/west', { before: 'Owner: Company acme/west' }],
    [company, 'Project k', company + '/projects/k', 'Current tab: overview'],
    ['/companies/beta/projects/k', 'All projects', '/companies/beta', 'Projects for beta', { before: 'Owner: Company beta' }],
  ]],
];

async function bundle(root, id, component) {
  const pattern = getAureliaPatternExample('router.' + id);
  const files = new Map(pattern.source.files.map(file => [file.path, file.contents]));
  const require = createRequire(path.join(root, 'package.json'));
  const { preprocess } = require('@aurelia/plugin-conventions');
  const fileExists = (_, name) => files.has(path.posix.normalize(name));
  const readFile = (_, name) => files.get(path.posix.normalize(name));
  // RC.2 accepts callbacks. The candidate takes a host object instead.
  const host = Object.assign(fileExists, { fileExists, readFile });
  const entry = component.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  const result = await build({
    absWorkingDir: root, write: false, bundle: true, metafile: true, format: 'esm', target: 'es2022',
    tsconfigRaw: { compilerOptions: { experimentalDecorators: false } },
    stdin: {
      resolveDir: root,
      contents: `
        import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
        import { RouterConfiguration, IRouterEvents } from '@aurelia/router';
        import { tasksSettled } from '@aurelia/runtime';
        import { ${component} } from './${entry}';
        const app = new Aurelia().register(StandardConfiguration, RouterConfiguration);
        const bus = app.container.get(IRouterEvents);
        globalThis.events = [];
        for (const kind of ['start', 'end', 'cancel', 'error']) {
          bus.subscribe('au:router:navigation-' + kind, () => events.push(kind));
        }
        globalThis.settle = tasksSettled;
        await app.app({ host: document.body, component: ${component} }).start();
        await tasksSettled();
        globalThis.ready = true;
      `,
    },
    plugins: [{
      name: 'catalog-files',
      setup(builder) {
        builder.onResolve({ filter: /^\.\// }, args => {
          if (args.namespace !== 'catalog' && args.importer !== '<stdin>') return;
          const name = path.posix.normalize(args.path);
          return { path: files.has(name) ? name : name + '.ts', namespace: 'catalog' };
        });
        builder.onLoad({ filter: /.*/, namespace: 'catalog' }, ({ path: name }) => {
          const contents = files.get(name);
          assert.ok(contents, 'Missing pattern source: ' + name);
          const unit = { path: name, contents };
          const code = preprocess(unit, { hmr: false }, host, readFile)?.code ?? contents;
          return { contents: code, loader: 'ts', resolveDir: root };
        });
      },
    }],
  });
  const inputs = Object.keys(result.metafile.inputs);
  const routers = inputs.filter(key => key.includes('@aurelia/router/dist/'));
  assert.equal(routers.length, 1, 'Expected one installed router');
  const router = realpathSync(path.resolve(root, routers[0]));
  assert.equal(router, realpathSync(path.join(root, 'node_modules/@aurelia/router/dist/esm/index.mjs')));
  console.log(id, 'router SHA-256:', createHash('sha256').update(readFileSync(router)).digest('hex'));
  return result.outputFiles[0].text;
}

async function exercise(browser, code, [start, label, destination, text, { button, before, denied, direct } = {}]) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  let documents = 0;
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/entry.js') return route.fulfill({ contentType: 'text/javascript', body: code });
    if (request.resourceType() !== 'document') return route.abort();
    documents++;
    return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><base href="/"><script type="module" src="/entry.js"></script><body></body>' });
  });

  async function check(url, expected) {
    await page.evaluate(() => globalThis.settle());
    assert.deepEqual(faults, []);
    assert.equal(page.url(), origin + url);
    if (expected) assert.ok((await page.locator('body').innerText()).includes(expected), expected);
  }
  async function entry(url, expectedUrl, expected) {
    await page.goto(origin + url);
    assert.ok(await page.evaluate(() => globalThis.ready), 'Startup: ' + faults.join('; '));
    await check(expectedUrl, expected);
  }

  try {
    await entry(start, start, before);
    const source = await page.locator('body').innerText();
    const target = page.getByRole(button ? 'button' : 'link', { name: label, exact: true }).first();
    const href = button ? null : await target.evaluate(link => link.href);
    const count = documents;
    await page.evaluate(() => globalThis.events.length = 0);
    await target.click();
    await page.waitForFunction(() => globalThis.events?.some(key => key === 'end' || key === 'error'));
    const events = await page.evaluate(() => globalThis.events);
    console.log(start, label, 'href:', href, 'click:', page.url(), events);
    assert.ok(!events.includes('error'));
    assert.equal(documents, count, 'Click should be handled by the router');
    await check(destination, text);
    if (!button) assert.equal(href, origin + (denied ?? destination));
    if (denied) assert.ok(events.includes('cancel'));
    if (start !== destination) {
      await page.evaluate(() => globalThis.events.length = 0);
      await page.goBack();
      await page.waitForFunction(() => globalThis.events.includes('end'));
      await check(start, source);
    }
    await entry(denied ?? destination, destination, text);
    await page.reload();
    await check(destination, text);
    if (direct) await entry(direct, destination, text);
  } finally {
    await page.close();
  }
}

const roots = process.argv.slice(2).filter(arg => arg !== '--');
assert.ok(roots.length, 'Pass a prepared npm fixture root with Aurelia and plugin-conventions installed.');
const browser = await chromium.launch();
try {
  for (const root of roots) {
    let count = 0;
    for (const [id, component, trials] of cases) {
      const code = await bundle(path.resolve(root), id, component);
      for (const trial of trials) {
        try {
          await exercise(browser, code, trial);
          count++;
        } catch (error) {
          console.error(id, trial[0], trial[1], error.message);
          process.exitCode = 1;
        }
      }
    }
    console.log(count, 'mounted journeys passed for', root);
  }
} finally {
  await browser.close();
}
