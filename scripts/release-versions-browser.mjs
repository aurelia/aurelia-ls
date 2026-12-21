import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { activeControls, assertRuns, checkVersionPackage, nativeMatrix, published, revisions } from './release-versions-matrix.mjs';
import { frozenOwner, fullEndpoint, toolsEndpoint } from './release-versions-freeze.mjs';
import { checkShift, editShift, reviewStops, stageDispatch } from './release-versions-dispatch.mjs';

const controls = fileURLToPath(new URL('../fixtures/release-versions/controls/', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const origin = 'https://version-review.test';

function localTool(app, name) {
  const file = createRequire(path.join(app.root, 'package.json')).resolve(name);
  const relative = path.relative(app.workspace, realpathSync(file));
  assert.ok(!path.isAbsolute(relative) && !relative.startsWith('..'), 'External build dependency: ' + file);
  return file;
}

function sourceDigest(root, isControl, dispatch) {
  const files = ['index.html', ...readdirSync(path.join(root, 'src')).map(file => 'src/' + file)];
  if (dispatch) files.push('package.json', ...readdirSync(path.join(root, 'vendor/shift')).map(file => 'vendor/shift/' + file));
  else if (!isControl) files.push('tsconfig.json', 'vite.config.ts');
  return digest(JSON.stringify(files.sort().map(file => [file, digest(readFileSync(path.join(root, file)))])));
}

async function bundle(app, { mode, dispatch } = {}) {
  const { root, workspace } = app;
  const { build } = await import(pathToFileURL(localTool(app, 'vite')));
  const prior = process.cwd();
  const scratch = mode && mkdtempSync(path.join(root, 'native-'));
  try {
    const cwd = dispatch?.root ?? scratch ?? root;
    process.chdir(cwd);
    const config = {};
    if (scratch) cpSync(controls, scratch, { recursive: true });
    if (scratch || dispatch) {
      const { default: aurelia } = await import(pathToFileURL(path.join(workspace, app.direct['@aurelia/vite-plugin'], 'dist/esm/index.mjs')));
      config.configFile = false;
      config.plugins = [aurelia(mode === 'excluded' ? { exclude: '**/src/*.ts' } :
        mode === 'disabled' ? { enableConventions: false } : {})];
    }
    const sourceSha256 = sourceDigest(cwd, scratch, dispatch);
    const { output } = await build({ ...config, mode: 'production', logLevel: 'error', build: { write: false, target: 'es2022' } });
    assert.equal(sourceDigest(cwd, scratch, dispatch), sourceSha256);
    const chunks = output.filter(file => file.type === 'chunk');
    const modules = chunks.flatMap(chunk => Object.keys(chunk.modules)).filter(id =>
      /\/node_modules\/(?:@aurelia\/[^/]+|aurelia)\/dist\//.test(id));
    const closure = modules.map(id => {
      const file = realpathSync(id);
      const relative = path.relative(workspace, file).split(path.sep).join('/');
      const record = app.packages[relative.split('/dist/')[0]];
      assert.ok(record, 'Unexpected package: ' + id);
      assert.equal(digest(readFileSync(file)), record.esmSha256, id);
      return relative;
    });
    const runtime = app.direct['@aurelia/runtime-html'];
    const dependencies = app.packages[runtime].dependencies;
    const required = [runtime, dependencies['@aurelia/template-compiler'], dependencies['@aurelia/expression-parser']];
    if (!dispatch) required.push(app.direct['@aurelia/router']);
    for (const id of required) {
      assert.ok(closure.includes(id + '/dist/esm/index.mjs'), id);
    }
    // A package can be installed and even directly resolvable without being the loaded compiler.
    const direct = app.direct['@aurelia/template-compiler'];
    if (direct !== dependencies['@aurelia/template-compiler']) {
      assert.ok(!closure.includes(direct + '/dist/esm/index.mjs'), direct);
    }
    const entry = chunks.find(chunk => chunk.isEntry);
    const assets = Object.fromEntries(output.map(file => [file.fileName, digest(file.source ?? file.code)]));
    const proof = { sourceSha256, closure, entrySha256: digest(entry.code), assets };
    if (dispatch) {
      const editors = chunks.filter(chunk => Object.keys(chunk.modules).some(id => path.normalize(id) === dispatch.entry));
      assert.equal(editors.length, 1, 'The same physical shift module must occur in exactly one chunk');
      if (dispatch.onDemand) {
        assert.ok(editors[0].isDynamicEntry);
        assert.equal(path.normalize(editors[0].facadeModuleId), dispatch.entry);
        proof.lazy = editors[0].fileName;
      } else {
        assert.ok(editors[0].isEntry);
      }
    }
    return { output, proof };
  } finally {
    process.chdir(prior);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

async function visit(browser, output, read, expectedFailure = false, address = '/') {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  const blocked = [];
  const served = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      const html = request.resourceType() === 'document';
      const file = output.find(f => f.fileName === (html ? 'index.html' : url.pathname.slice(1)));
      if (url.origin !== origin || !file) {
        blocked.push(request.url());
        return route.abort();
      }
      served.push(file.fileName);
      return route.fulfill({ contentType: html ? 'text/html' : 'text/javascript', body: file.source ?? file.code });
    });
    const failure = expectedFailure && page.waitForEvent('pageerror');
    await page.goto(origin + address);
    if (failure) {
      const error = await failure;
      assert.equal(error.message, 'AUR0016:InterfaceSymbol<INode>');
      assert.deepEqual(blocked, []);
      assert.deepEqual(errors, [error.message]);
      assert.equal(await page.locator('review-app').innerHTML(), '');
      return { startupError: error.message };
    }
    const result = await read(page, served);
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
    return result;
  } catch (error) {
    // A real page error can otherwise be hidden by a later locator timeout.
    if (errors.length || blocked.length) {
      throw new Error('Browser errors: ' + JSON.stringify({ errors, blocked }), { cause: error });
    }
    throw error;
  } finally {
    await page.close();
  }
}

async function native(browser, app, mode) {
  const { output, proof } = await bundle(app, { mode });
  const results = { proof };
  const names = mode === 'active' ? activeControls : ['conventions'];
  for (const name of names) {
    results[name] = await visit(browser, output, page => page.evaluate(test => globalThis.probe(test), name));
  }
  return results;
}

async function dispatchHistory(browser, app, label) {
  const dispatch = stageDispatch(app.root);
  const history = {};
  try {
    for (const phase of ['original', 'tracking', 'explicit', 'restored']) {
      dispatch.save(phase === 'restored' ? 'original' : phase);
      const { output, proof } = await bundle(app, { dispatch });
      const observed = await visit(browser, output, async (page, served) => {
        assert.ok(!served.includes(proof.lazy));
        const result = await editShift(page);
        assert.equal(served.filter(file => file === proof.lazy).length, 1);
        return result;
      });
      history[phase] = { proof, ...observed };
      if (phase === 'restored') assert.deepEqual(history.restored, history.original);
      else checkShift(label, phase, observed);
    }
    // Neither removing the readonly declaration nor changing the import
    // spelling should change the actual JS or the behavior in this app.
    for (const mode of ['linked', 'mutable', 'relative']) {
      dispatch.start(mode === 'relative' ? 'relative' : 'linked');
      dispatch.save(mode === 'mutable' ? 'mutable' : 'original');
      const { output, proof } = await bundle(app, { dispatch });
      const observed = await visit(browser, output, page => editShift(page, dispatch.onDemand));
      checkShift(label, 'original', observed);
      history[mode] = { proof, ...observed };
    }
    for (const control of [history.mutable, history.relative]) {
      assert.notEqual(history.linked.proof.sourceSha256, control.proof.sourceSha256);
      assert.deepEqual(history.linked.proof.assets, control.proof.assets);
    }
    return history;
  } finally {
    dispatch.dispose();
  }
}

async function itineraryHistory(browser, app, label) {
  const dispatch = stageDispatch(app.root);
  const history = {};
  try {
    dispatch.start('linked');
    for (const phase of ['itinerary', 'continuous', 'restored']) {
      dispatch.save(phase === 'restored' ? 'itinerary' : phase);
      const { output, proof } = await bundle(app, { dispatch });
      const states = await visit(browser, output, page => reviewStops(page, {
        frozen: fullEndpoint(label), continuous: phase === 'continuous',
      }));
      history[phase] = { proof, states };
    }
    assert.deepEqual(history.restored, history.itinerary);
    return history;
  } finally {
    dispatch.dispose();
  }
}

function verifyNative(label, { active, disabled, excluded }) {
  const legacy = label === 'rc0' || label === 'rc1' || label === 'shadow';
  // The actual proposal archive is based on master. This does not imply a
  // router-only LS comparison should also switch unrelated compiler behavior.
  const post = label === 'master' || label === 'redesign' || label === 'corrected' || fullEndpoint(label);
  const steps = (...values) => ({ steps: values, calls: 0 });
  const inert = { names: ['static-card'], text: ['Peer'], title: 'Controls' };
  assert.deepEqual(disabled.conventions, inert);
  assert.deepEqual(excluded.conventions, inert);
  assert.deepEqual(active.conventions, {
    names: legacy ? ['plain-card', 'static-card'] : ['plain-card', 'static-card', 'instance-card', 'string-card'],
    text: legacy ? ['Plain', 'Static', 'Peer'] : ['Plain', 'Static', 'Instance', 'String', 'Peer'],
    title: post || toolsEndpoint(label) ? 'Controls' : 'Stamped',
  });
  assert.equal(active.route, legacy ? null : 'plain-child');
  assert.deepEqual(active.lazy.steps, [['home', post ? 0 : 1], ['admin', 1]]);
  assert.deepEqual(active.compose, ['ok', label === 'rc0' ? 'async' : null, 'yes']);
  assert.deepEqual(active.invalid, label === 'rc0' ? ['ok', 'invalid', null] : { startError: 'AUR0809:invalid' });
  assert.deepEqual(active.reserved, legacy ? steps('0') : { startError: 'AUR0177:{ name: $index } of rows' });
  assert.deepEqual(active.compact, steps(post ? 'a:1a:1' : 'outer:fallbacka:1'));
  assert.deepEqual(active.simple, steps('first', 'last', 'last', 'first'));
  assert.deepEqual(active.linked, post ? steps('first', 'middle', 'last', 'first') : { startError: 'AUR0810:' });
  assert.deepEqual(active.bareNew, post ? steps('root:item') : { startError: 'AUR0167:${format(new Item)}' });
  assert.deepEqual(active.explicitNew, steps('root:item'));
  assert.deepEqual(active.parser, post ? [[2, 1], [2, 2]] : [[2, null], [2, null]]);
  assert.deepEqual(active.ancestor, post ? steps('none|none') : { startError: 'AUR0199:label' });
  assert.deepEqual(active.present, steps('root:inner'));
  assert.deepEqual(active.text.steps, [['A & start', 'T start', 'start'], ['A & edit!', 'T edit', 'edit']]);
  const ordinary = [30, null, null];
  const content = [11, 'textContent', true];
  assert.deepEqual(active.text.ops, post ? [content, content, ordinary] : Array(4).fill(ordinary));
  if (!Object.hasOwn(revisions, label)) {
    // RC.2 detaches the count observer (#2439) but misses the first change
    // back to the count it cached before detachment. Not a stale app model.
    const first = { rc0: '2/2/2', rc1: '2/2/2', rc2: '3/3/3', shadow: '2/2/2', freezeTools: '3/3/3', freeze: '2/2/2', candidateTools: '3/3/3', candidate: '2/2/2' }[label];
    assert.deepEqual(active.counts, [
      [2, 2, 2, '2/2/2', '2'], [2, 2, 2, null, '2'], [3, 3, 3, null, '3'],
      [3, 3, 3, '3/3/3', '3'], [2, 2, 2, first, '2'], [1, 1, 1, '1/1/1', '1'],
    ]);
  }
  assert.deepEqual(active.array, steps(['a', 'a'], ['a,b', 'a,b'], ['a,b', 'a,b'], [post ? 'a,b,c' : 'a,b', 'a,b,c']));
}

async function routed(browser, app, label, edit, issued) {
  const legacy = label === 'rc0' || label === 'rc1' || label === 'shadow';
  const redesign = label === 'redesign' || label === 'corrected' || fullEndpoint(label);
  const { output, proof } = await bundle(app);
  const rendered = await visit(browser, output, async page => {
    await page.locator('home-route').waitFor();
    const snapshot = () => page.evaluate(() => [
      globalThis.document.querySelector('#names').textContent,
      globalThis.document.querySelector('#row').textContent,
      globalThis.document.querySelector('#owner').textContent,
      globalThis.document.querySelector('#edit').value,
    ]);
    const panel = [await page.locator('#panel').textContent(), await page.title()];
    const stamp = edit === 'export' || edit === 'repair' || !(label === 'master' || redesign || toolsEndpoint(label));
    assert.deepEqual(panel, ['Review', stamp ? 'Stamped' : 'Release review']);
    const states = [await snapshot()];
    await page.locator('#edit').fill('typed');
    await page.locator('#edit').blur();
    states.push(await snapshot());
    await page.locator('#change').click();
    states.push(await snapshot());
    const names = value => edit === 'typo' ? '||' + value : legacy ? '|' + value + '|' + value : value + '||' + value;
    assert.deepEqual(states, [
      [names('start'), legacy ? 'outer' : 'inner', 'outer|inner', legacy ? 'outer' : 'inner'],
      [names('start'), legacy ? 'typed' : 'inner', legacy ? 'typed|inner' : 'outer|inner', 'typed'],
      [names('edited'), legacy ? 'typed' : 'updated', legacy ? 'typed|updated' : 'outer|updated', legacy ? 'typed' : 'updated'],
    ]);
    const links = {};
    for (const name of ['Bare', 'Explicit', 'Path']) {
      if (name !== 'Bare') await page.goto(origin);
      const link = page.getByText(name, { exact: true });
      const href = await link.getAttribute('href');
      if (edit === 'rename' && redesign && name === 'Explicit') {
        assert.equal(href, null);
        links[name] = { href };
        continue;
      }
      const pathLink = name === 'Path' || edit === 'repair';
      const address = pathLink || (redesign && name === 'Explicit') ? '/archive' : '/reports';
      const report = !pathLink && (edit === 'rename' || (redesign && name === 'Bare'));
      assert.equal(new URL(href, origin).href, origin + address);
      await link.click();
      await page.locator('au-viewport ' + (report ? 'report-route' : 'archive-route')).waitFor();
      const click = [new URL(page.url()).pathname, await page.locator('au-viewport').textContent()];
      assert.deepEqual(click, report ? ['/reports', 'Report'] : ['/archive', 'Archive']);
      links[name] = { href: address, click };
    }
    return { panel, states, links };
  }, label === 'skew');
  if (edit === 'repair') {
    const cold = address => visit(browser, output, async page => {
      await page.locator('au-viewport > *').first().waitFor();
      return [new URL(page.url()).pathname, await page.locator('au-viewport').textContent()];
    }, false, address);
    rendered.direct = await cold(rendered.links.Bare.href);
    // Editing the *new* link cannot change an already copied address.
    rendered.bookmark = { issued, arrival: await cold(issued) };
  }
  return { proof, ...rendered };
}

async function revise(file, before, after, run) {
  const source = readFileSync(file, 'utf8');
  assert.equal(source.split(before).length, 2);
  try {
    writeFileSync(file, source.replace(before, after));
    return await run();
  } finally {
    writeFileSync(file, source);
  }
}

// With useHref disabled the browser takes the click on both proposal revisions.
// The difference is the attribute it follows: a hash route or a document request.
async function disabledHref(browser, app, corrected) {
  const src = path.join(app.root, 'src');
  const registration = 'RouterConfiguration.customize({ useHref: false, useUrlFragmentHash: true })';
  const links = [
    '<a id="raw" href="reports">Relative</a>',
    '<a id="object" href.bind="{ component: \'reports\' }">Object</a>',
    '<a id="load" load="reports">Load</a>',
    '<au-viewport></au-viewport>',
  ].join('\n');
  const { output, proof } = await revise(path.join(src, 'main.ts'), 'RouterConfiguration)',
    registration + ')', () => revise(path.join(src, 'app.html'), '<au-viewport></au-viewport>', links, () => bundle(app)));
  const effects = await visit(browser, output, async page => {
    await page.locator('home-route').waitFor();
    const raw = page.locator('#raw');
    const href = await raw.getAttribute('href');
    const object = await page.locator('#object').getAttribute('href');
    const load = await page.locator('#load').getAttribute('href');
    assert.ok(href && object && load);
    if (corrected) {
      assert.equal(href, 'reports');
      assert.equal(object, '[object Object]');
    } else {
      assert.equal(new URL(href, origin).href, origin + '/#/reports');
      assert.equal(new URL(object, origin).href, origin + '/#/archive');
    }
    assert.equal(new URL(load, origin).href, origin + '/#/reports');
    const documents = [];
    page.on('request', request => {
      if (request.resourceType() === 'document') documents.push(new URL(request.url()).pathname);
    });
    await raw.click();
    await page.locator('au-viewport report-route').waitFor();
    assert.deepEqual(documents, corrected ? ['/reports'] : []);
    return { href, object, load, documents };
  });
  return { proof, ...effects };
}

// The build-side plugin and its private conventions compiler do not appear
// in the browser module list. Observe the actual resolution on the first
// build of each fresh installation; never force the expected package to load.
async function observeBuild(app, run, freeze) {
  const plugin = app.direct['@aurelia/vite-plugin'];
  const conventions = app.packages[plugin].dependencies['@aurelia/plugin-conventions'];
  const target = id => pathToFileURL(path.join(app.workspace, id, 'dist/esm/index.mjs')).href;
  const importer = target(plugin);
  const expected = new Map([['@aurelia/plugin-conventions', target(conventions)]]);
  const hashes = new Map([[importer, app.packages[plugin].esmSha256],
    [target(conventions), app.packages[conventions].esmSha256]]);
  if (freeze) {
    const file = 'dist/esm/node.mjs';
    const url = pathToFileURL(path.join(app.workspace, conventions, file)).href;
    expected.set('@aurelia/plugin-conventions/node', url);
    hashes.set(url, freeze.packages['@aurelia/plugin-conventions'].files[file]);
  }
  const resolutions = new Map();
  const loaded = new Map();
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (context.parentURL === importer && specifier.startsWith('@aurelia/plugin-conventions')) {
        assert.equal(result.url, expected.get(specifier), specifier);
        resolutions.set(specifier, result.url);
      }
      return result;
    },
    load(url, context, next) {
      const result = next(url, context);
      if (hashes.has(url)) loaded.set(url, digest(result.source));
      return result;
    },
  });
  try {
    const result = await run();
    assert.deepEqual(resolutions, expected, 'Unexpected Vite conventions owner');
    assert.deepEqual(loaded, hashes, 'Missing or changed Vite build input');
    const imports = Object.fromEntries([...resolutions].map(([key, url]) => [key, loaded.get(url)]));
    return { result, build: { plugin, conventions, imports } };
  } finally {
    hook.deregister();
  }
}

function verifyInstall(label, app, plan) {
  assert.equal(app.revision, fullEndpoint(label) ? plan.pin.rev : revisions[label] ?? null, label);
  if (published[label] || fullEndpoint(label) || toolsEndpoint(label)) {
    assert.equal(app.version, published[label] ?? published.rc2, label);
    assert.deepEqual(new Set(Object.values(app.packages).map(pkg => pkg.version)), new Set([app.version]), label);
  }
  assert.equal(digest(readFileSync(path.join(app.workspace, 'package-lock.json'))), app.lockSha256);
  for (const [id, pkg] of Object.entries(app.packages)) {
    const dir = path.join(app.workspace, id);
    checkVersionPackage(plan, label, dir, pkg);
  }
}

export async function verifyVersions(apps, receipt, plan, identity) {
  assertRuns(plan, apps);
  const browser = await chromium.launch();
  const results = { ...identity, browser: browser.version(), runs: {}, verified: false };
  let routedSource, controlSource, dispatchSources, itinerarySources;
  try {
    for (const [label, app] of Object.entries(apps)) {
      console.log('Chromium:', label);
      const row = results.runs[label] = { revision: app.revision };
      verifyInstall(label, app, plan);
      if (published[label] || fullEndpoint(label)) {
        const tsc = localTool(app, 'typescript/bin/tsc');
        execFileSync(process.execPath, [tsc, '--noEmit'], { cwd: app.root, windowsHide: true, stdio: 'inherit' });
        row.typecheck = { version: createRequire(tsc)('typescript/package.json').version, exit: 0 };
      }
      const tools = frozenOwner(label, '@aurelia/vite-plugin') ? plan.pin : null;
      const { result, build } = await observeBuild(app, () => routed(browser, app, label), tools);
      row.build = build;
      row.routed = result;
      routedSource ??= row.routed.proof.sourceSha256;
      assert.equal(row.routed.proof.sourceSha256, routedSource);
      if (label === 'skew') continue;
      for (const mode of ['active', 'excluded', 'disabled']) {
        row[mode] = await native(browser, app, mode);
        controlSource ??= row[mode].proof.sourceSha256;
        assert.equal(row[mode].proof.sourceSha256, controlSource);
      }
      verifyNative(label, row);
      if (plan.pin && (published[label] || fullEndpoint(label) || toolsEndpoint(label))) {
        row.stops = await itineraryHistory(browser, app, label);
        const sources = Object.values(row.stops).map(phase => phase.proof.sourceSha256);
        itinerarySources ??= sources;
        assert.deepEqual(sources, itinerarySources);
      }
      if (published[label] || fullEndpoint(label)) {
        row.dispatch = await dispatchHistory(browser, app, label);
        const sources = Object.values(row.dispatch).map(phase => phase.proof.sourceSha256);
        dispatchSources ??= sources;
        assert.deepEqual(sources, dispatchSources);
      }
      const src = path.join(app.root, 'src');
      if (label === 'rc2') {
        row.typo = await revise(path.join(src, 'app.html'), 'review_name.bind="message"', 'review_name.bind="messgae"', async () => {
          const typo = await routed(browser, app, label, 'typo');
          row.sibling = await routed(browser, apps.rc1, 'rc1');
          assert.deepEqual(row.sibling, results.runs.rc1.routed);
          return typo;
        });
      }
      if (label === 'master' || fullEndpoint(label)) {
        row.export = await revise(path.join(src, 'review-panel.ts'), 'class StampCustomAttribute', 'export class StampCustomAttribute',
          () => routed(browser, app, label, 'export'));
      }
      if (label === 'redesign' || label === 'corrected' || fullEndpoint(label)) {
        row.disabledHref = await disabledHref(browser, app, label !== 'redesign');
      }
      if (label === 'rc2' || label === 'redesign' || label === 'corrected' || fullEndpoint(label)) {
        row.rename = await revise(path.join(src, 'app.ts'), "id: 'reports'", "id: 'records'",
          () => routed(browser, app, label, 'rename'));
      }
      if (plan.pin && [plan.local, plan.local + 'Tools', 'rc2'].includes(label)) {
        // The user wants Archive. Keep the same repaired application usable
        // on the frozen install, a tooling-only switch and a real RC.2 fallback.
        const html = path.join(src, 'app.html');
        row.repair = await revise(path.join(src, 'review-panel.ts'), 'class StampCustomAttribute', 'export class StampCustomAttribute',
          () => revise(html, 'load="reports"', 'load="archive"',
            () => revise(html, 'load="route: reports"', 'load="archive"',
              () => routed(browser, app, label, 'repair', results.runs.rc2.routed.links.Bare.href))));
      }
      if (row.typo || row.rename || row.export || row.repair) {
        row.restored = await routed(browser, app, label);
        assert.deepEqual(row.restored, row.routed);
      }
    }
    for (const [label, app] of Object.entries(apps)) verifyInstall(label, app, plan);
    results.matrix = nativeMatrix(plan, results.runs);
    results.verified = true;
  } finally {
    await browser.close();
    writeFileSync(receipt, JSON.stringify(results, null, 2) + '\n');
  }
}
