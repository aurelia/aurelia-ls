// RC.2 observations, not a recommendation to preserve its rejected links. Keep these
// extra actions, probes and application controls out of the benchmark's shared journey.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';
import official from '@aurelia/vite-plugin';
import { build } from 'vite';
import { ProductionBuildBatch } from '../out/build.js';
import { frameworkEsmAliases } from '../out/framework-esm.js';
import { assertAotBuildEvidence } from '../out/evidence.js';
import { assertRoutedStorefrontBuildEvidence } from '../out/routed-storefront-expectations.js';
import { StaticBuildServer } from '../out/server.js';

const packages = resolve(import.meta.dirname, '../..');
const fixture = resolve(packages, 'semantic-runtime/fixtures/pressure/app-pattern-routed-catalog-storefront');
const framework = resolve(packages, '../aurelia/packages');

test('a second evaluation of the same router loses the detail context and must not earn an AOT receipt', async t => {
  const outDir = await mkdtemp(resolve(tmpdir(), 'aot-router-identity-'));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const alias = frameworkEsmAliases('router');
  const router = alias['@aurelia/router'].replaceAll('\\', '/');
  delete alias['@aurelia/router'];
  const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
  const provider = new SemanticAotArtifactProvider();
  const receipts = [];
  const preset = aureliaAot({
    provider, conventions, runtimeConfiguration: 'require-replaceable',
    receipt: { onReceipt(receipt) { receipts.push(receipt); } },
  });
  const modules = new Map();
  const deliver = (plugins, split) => build({
    root: fixture, configFile: false, logLevel: 'silent', resolve: { alias },
    plugins: [{
      name: 'split-detail-context',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source !== '@aurelia/router') return;
        return split && importer?.endsWith('/item-detail-route.ts') ? router + '?peer' : router;
      },
      transform(code, id) {
        if (id === router || id === router + '?peer') modules.set(id, code);
      },
    }, plugins],
    build: { target: 'es2022', outDir, emptyOutDir: true },
  });
  async function visit(split) {
    const server = new StaticBuildServer(outDir);
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    try {
      await page.goto(await server.start());
      await page.waitForSelector('item-card');
      const link = page.getByRole('link', { name: 'View details' }).first();
      if (split) {
        const [error] = await Promise.all([page.waitForEvent('pageerror'), link.click()]);
        assert.match(error.message, /AUR0012:IRouteContext/u);
      } else {
        await link.click();
        assert.equal(await page.locator('.item-detail h1').textContent(), 'Title 1');
      }
    } finally {
      await page.close();
      await server.close();
    }
  }
  await deliver(official({ ...conventions, useDev: false }), true);
  assert.equal(modules.size, 2);
  assert.equal(modules.get(router), modules.get(router + '?peer'));
  await visit(true);
  await assert.rejects(deliver(preset, true), /one @aurelia\/router instance.*\?peer/u);
  assert.equal(provider.evidence(), null);
  assert.equal(receipts.length, 0);
  await deliver(preset, false);
  assert.equal(receipts.length, 1);
  await visit(false);
});

// Observe real router transitions and the same live params/data read by the template.
// In particular, a cancelled click can be followed by a *successful* restoration.
const observer = `
  constructor() {
    const router = resolve(IRouterEvents);
    const events: string[] = [];
    router.subscribe('au:router:navigation-start', e => events.push(e.trigger));
    router.subscribe('au:router:navigation-end', () => events.push('end'));
    router.subscribe('au:router:navigation-cancel', () => events.push('cancel'));
    router.subscribe('au:router:navigation-error', () => events.push('error'));
    const navigation = {
      events, tasksSettled,
      catalogLoaded: () => this.state.items.readItem('item-1') != null,
      readParams() {
        const host = document.querySelector('item-detail-route');
        if (!host) return null;
        const detail = CustomElement.for(host).viewModel as ItemDetailRoute;
        return { ...detail.routeParams };
      },
    };
    Object.assign(window, { __storefront: navigation });
  }
`;

async function stage(root, withReloadControls) {
  for (const name of ['src', 'index.html', 'package.json', 'tsconfig.json']) {
    await cp(resolve(fixture, name), resolve(root, name), { recursive: true });
  }
  const edit = async (name, change) => {
    const path = resolve(root, name);
    const before = await readFile(path, 'utf8');
    const after = change(before);
    assert.notEqual(after, before, `missing storefront test anchor in ${name}`);
    await writeFile(path, after);
  };
  await edit('tsconfig.json', source => {
    const config = JSON.parse(source);
    config.compilerOptions.paths = {
      aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
      '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
    };
    return JSON.stringify(config);
  });
  await edit('src/app.ts', source => `
    import { IRouterEvents } from '@aurelia/router';
    import { CustomElement } from 'aurelia';
    import { tasksSettled } from '@aurelia/runtime';
    ${source.replace('export class App {', 'export class App {' + observer)}
  `);
  await edit('src/routes/item-detail-route.html', source => source.replace(
    'All items</a>', 'All items</a> <a load="../items">Parent</a> <a load="/items">Root</a>',
  ));
  await edit('src/app.html', source => source.replace(
    'Featured detail</a>', 'Featured detail</a> <a load="items/item-1?ref=featured">Query only</a>',
  ));
  if (withReloadControls) {
    await edit('index.html', source => source.replace('<head>', '<head><base href="/">'));
    await edit('src/app.ts', source => source
      .replace('binding(): void', 'binding(): Promise<void>')
      .replace('void this.state.loadFeaturedItems();', 'return this.state.loadFeaturedItems();'));
  }
}

const list = '/#/items@main';
const detail = '/#/items/item-1@main';
const query = detail + '?ref=featured';
const listed = ['item-list-route', 'Featured items', null, null];
const opened = ['item-detail-route', 'Title 1', { itemId: 'item-1' }, 'catalog'];
const featured = ['item-detail-route', 'Title 1', { itemId: 'item-1', ref: 'featured' }, 'featured'];
const absent = [null, null, null, null];
const accepted = ['api', 'end'];
const traversed = ['hashchange', 'end'];
const restored = ['api', 'cancel', 'api', 'end'];
const rejected = ['api', 'cancel'];

async function exercise(browser, directory, withReloadControls) {
  const server = new StaticBuildServer(directory);
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  const transcript = [];
  const scripts = new Set();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => errors.push(`${message.type()}:${message.text()}`));
  page.on('response', response => {
    if (response.ok() && response.request().resourceType() === 'script') {
      scripts.add(new URL(response.url()).pathname.slice(1));
    }
  });
  try {
    const origin = await server.start();
    const enter = path => async () => {
      // Force a new document, not another same-page hash transition.
      await page.goto('about:blank');
      await page.goto(origin + path);
    };
    const click = (name, href) => async () => {
      const link = page.getByRole('link', { name, exact: true }).first();
      assert.equal(await link.evaluate(a => a.href), origin + href, name);
      await link.click();
    };
    const check = async (label, action, url, route, events = accepted, unknown) => {
      await Promise.all([unknown ? page.waitForEvent('pageerror') : undefined, action()]);
      await page.waitForFunction(count =>
        window.__storefront?.events.length >= count && window.__storefront.catalogLoaded(), events.length);
      const observation = await page.evaluate(async () => {
        const probe = window.__storefront;
        await probe.tasksSettled();
        const text = selector => document.querySelector(selector)?.textContent?.trim() ?? null;
        return {
          url: location.pathname + location.search + location.hash,
          route: [
            document.querySelector('au-viewport')?.firstElementChild?.localName ?? null,
            text('item-list-route h2, .item-detail h1') ?? text('.item-detail > p'),
            probe.readParams(),
            text('.item-detail dd:last-of-type'),
          ],
          events: probe.events.splice(0),
        };
      });
      assert.deepEqual(observation, { url, route, events }, label);
      assert.deepEqual(errors.map(message => message.split(':', 2).join(':')),
        unknown ? [`AUR3401:${unknown}`] : [], label);
      transcript.push({ label, ...observation, errors: errors.splice(0) });
    };

    await check('initial', enter('/'), list, listed);
    if (!withReloadControls) {
      await check('card', click('View details', '/#/items/item-1'), detail, opened);
      const leaf = '/#/items/item-1/items';
      await check('leaf', click('All items', leaf), detail, opened, restored, 'items');
      await check('reload restored detail', () => page.reload(), detail + detail,
        ['item-detail-route', 'Loading Item item-1...', opened[2], null]);
      await check('copied leaf', enter(leaf), leaf, absent, rejected, 'items');
      await check('return to shell', enter('/'), list, listed);
      await check('fragment', click('Featured detail', '/#/details'), list, listed, restored, 'details');
      await check('reload restored list', () => page.reload(), list + list, listed);
      await check('copied fragment', enter('/#/details'), '/#/details', absent, rejected, 'details');
      await check('reset', enter('/'), list, listed);
      await check('open', click('View details', '/#/items/item-1'), detail, opened);
      await check('parent', click('Parent', '/#/items'), list, listed);
      await check('back', () => page.goBack(), detail, opened, traversed);
      await check('forward', () => page.goForward(), list, listed, traversed);
      await check('reopen', click('View details', '/#/items/item-1'), detail, opened);
      await check('root', click('Root', '/#/items'), list, listed);
    }
    await check('query', click('Query only', '/#/items/item-1?ref=featured'), query, featured);
    // The original app has no explicit base, and does not await its catalog before
    // binding detail. Assert both failures after the data really has arrived.
    await check('reload', () => page.reload(), withReloadControls ? query : query + query,
      withReloadControls ? featured : ['item-detail-route', 'Loading Item item-1...', featured[2], null]);
    return { transcript, scripts };
  } finally {
    await page.close();
    await server.close();
  }
}

for (const withReloadControls of [false, true]) {
  test(`RC.2 storefront navigation: ${withReloadControls ? 'explicit base + awaited data' : 'original bootstrap'}`, async t => {
    const router = JSON.parse(await readFile(resolve(framework, 'router/package.json'), 'utf8'));
    assert.equal(router.version, '2.0.0-rc.2', 'use separate expectations for a new router');
    const root = await mkdtemp(resolve(tmpdir(), 'aot-storefront-routes-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await stage(root, withReloadControls);
    const builds = await ProductionBuildBatch.create({
      fixtureRoot: root,
      adapterSpecifier: resolve(import.meta.dirname, '../out/aot-adapter.js'),
      keepOutput: false,
      compilationMode: 'strict',
    });
    t.after(() => builds.close());
    assertAotBuildEvidence(builds.aotEvidence);
    assertRoutedStorefrontBuildEvidence(builds.aotEvidence);
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const jit = await exercise(browser, builds.jitOutDir, withReloadControls);
    const aot = await exercise(browser, builds.aotOutDir, withReloadControls);
    assert.deepEqual(aot.transcript, jit.transcript);
    for (const artifact of builds.aotEvidence.artifacts) {
      const payload = builds.aotReceipt.moduleGraph.find(module => module.moduleId === artifact.moduleId);
      assert.ok(payload?.renderedLength > 0 && aot.scripts.has(payload.chunkFile), artifact.definitionName);
    }
  });
}
