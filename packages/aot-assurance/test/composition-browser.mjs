// Untimed RC.2 controls for two distinct AuCompose operations. Neither a successful
// JIT fallback nor a dormant, never-requested compiler payload satisfies a pair.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';
import test from 'node:test';
import official from '@aurelia/vite-plugin';
import { chromium } from 'playwright';
import { build as buildVite } from 'vite';
import { ProductionBuildBatch } from '../out/build.js';
import { assertAotBuildEvidence } from '../out/evidence.js';
import { StaticBuildServer } from '../out/server.js';

const switching = resolve(import.meta.dirname, '../fixtures/composition-switching');
const forwarding = resolve(import.meta.dirname, '../fixtures/composition-forwarding');
const build = fixtureRoot => ProductionBuildBatch.create({
  fixtureRoot, adapterSpecifier: resolve(import.meta.dirname, '../out/aot-adapter.js'),
  compilationMode: 'strict', keepOutput: false,
});
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function observe(browser, directory, journey, chunks, mutation) {
  const server = new StaticBuildServer(directory);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  const scripts = new Map();
  page.on('console', message => errors.push(`${message.type()}:${message.text()}`));
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.ok() && response.request().resourceType() === 'script') {
      scripts.set(new URL(response.url()).pathname.slice(1), response);
    }
  });
  try {
    const url = await server.start();
    if (mutation) {
      await page.route(new URL(mutation.file, url).href, route => route.fulfill({
        contentType: 'text/javascript', body: mutation.bytes,
      }));
    }
    await page.goto(url);
    assert.deepEqual(errors, []);
    const transcript = await journey(page);
    for (const file of chunks) {
      const expected = mutation?.file === file ? mutation.bytes : await readFile(resolve(directory, file));
      assert.ok(scripts.has(file), `no browser request for payload chunk ${file}`);
      assert.equal(digest(await scripts.get(file).body()), digest(expected), file);
    }
    assert.deepEqual(errors, []);
    return transcript;
  } finally {
    await page.close();
    await server.close();
  }
}

async function pair(t, fixture, names, journey) {
  const builds = await build(fixture);
  t.after(() => builds.close());
  const evidence = builds.aotEvidence;
  assertAotBuildEvidence(evidence);
  assert.equal(evidence.compilation.mode, 'strict');
  assert.equal(evidence.compilation.fallbackScope, 'none');
  assert.deepEqual(evidence.artifacts.map(row => row.definitionName).sort(), names);
  const moduleIds = new Set(evidence.artifacts.map(row => row.moduleId));
  const chunks = new Set(builds.aotReceipt.moduleGraph
    .filter(module => moduleIds.has(module.moduleId) && module.renderedLength > 0)
    .map(module => module.chunkFile));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const jit = await observe(browser, builds.jitOutDir, journey, []);
  const aot = await observe(browser, builds.aotOutDir, journey, chunks);
  assert.deepEqual(aot, jit);
  t.diagnostic(`${names.length} compiled definitions, ${chunks.size} delivered chunk(s), ${jit.length} checkpoints per lane`);
  return { builds, browser, chunks };
}

// Keep references to the original DOM objects. A disconnected node still accepts
// synthetic input/change/click events. None may reach the caller after unbinding.
async function challengeDetached(handle) {
  assert.equal(await handle.evaluate(({ input, button }) => {
    if (input.isConnected || button?.isConnected) return false;
    input.value = 'stale';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('change'));
    button?.click();
    return true;
  }), true, 'the previous editor must be disconnected');
  await handle.dispose();
}

async function switchCards(page, invoiceMarker = 'Invoice') {
  const snapshots = [];
  const card = () => page.evaluateHandle(() => ({
    host: document.querySelector('section > *'),
    input: document.querySelector('#projected'),
    button: document.querySelector('#save'),
  }));
  async function check(kind, message, id, revision, saves) {
    const snapshot = await page.evaluate(() => ({
      message: document.querySelector('#message').value,
      saves: document.querySelector('#saves').textContent,
      cards: Array.from(document.querySelectorAll('section > *'), host => ({
        tag: host.localName, classes: host.className, id: host.getAttribute('id'),
        marker: host.querySelector('card-marker strong').textContent,
        text: host.querySelector('p').textContent,
        boundId: host.querySelector('em')?.textContent ?? null,
        projected: host.querySelector('#projected').value,
        action: host.querySelector('#save').textContent,
      })),
    }));
    const quote = kind === 'quote';
    assert.deepEqual(snapshot, {
      message, saves,
      cards: kind == null ? [] : [{
        tag: kind + '-card', classes: 'order', id: quote ? id : null,
        marker: quote ? 'Quote' : invoiceMarker,
        text: `${message}:${revision}`, boundId: quote ? null : id,
        projected: message, action: 'Save ' + message,
      }],
    });
    snapshots.push(snapshot);
  }
  await check('quote', 'alpha', 'first', '1/1', '');
  const first = await card();
  await page.locator('#projected').fill('bravo');
  await page.locator('#save').click();
  await page.locator('#advance').click();
  await check('quote', 'bravo', 'first', '2/2', 'bravo');
  assert.equal(await first.evaluate(({ host, input }) => {
    return host === document.querySelector('quote-card') && input === document.querySelector('#projected');
  }), true, 'model-only change reactivates the existing instance and keeps its projection');
  await page.locator('#swap').click();
  await challengeDetached(first);
  await check('invoice', 'bravo', 'first', '2/1', 'bravo');
  const invoice = await card();
  await page.locator('#host-id').fill('second');
  await page.locator('#message').fill('charlie');
  await page.locator('#save').click();
  await check('invoice', 'charlie', 'second', '2/1', 'bravo,charlie');
  await page.locator('#swap').click();
  await challengeDetached(invoice);
  await check('quote', 'charlie', 'second', '2/1', 'bravo,charlie');
  const second = await card();
  await page.locator('#toggle').click();
  await page.locator('#message').fill('delta');
  await page.locator('#advance').click();
  await page.locator('#swap').click();
  await challengeDetached(second);
  await check(null, 'delta', null, null, 'bravo,charlie');
  await page.locator('#toggle').click();
  await check('invoice', 'delta', 'second', '3/1', 'bravo,charlie');
  const last = await card();
  await page.locator('#save').click();
  await page.evaluate(() => window.stopDesk());
  await challengeDetached(last);
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('order-desk').childNodes.length, window.desk.message, window.desk.saves,
  ]), [0, 'delta', ['bravo', 'charlie', 'delta']]);
  return snapshots;
}

test('bounded named composition switches capture partitions, projections and local resource identities', async t => {
  const { builds, browser, chunks } = await pair(t, switching, [
    'card-marker', 'card-marker', 'invoice-card', 'order-desk', 'quote-card',
  ], switchCards);
  const markers = builds.aotEvidence.artifacts.filter(row => row.definitionName === 'card-marker');
  assert.deepEqual(markers.map(row => basename(row.sourceId)).sort(), ['invoice-card.ts', 'quote-card.ts']);
  // Change only the compiled invoice marker, not the uncompiled inline template
  // string retained by the decorator. The other same-named resource must stay intact.
  const invoice = markers.find(row => basename(row.sourceId) === 'invoice-card.ts');
  const file = builds.aotReceipt.moduleGraph.find(module => module.moduleId === invoice.moduleId).chunkFile;
  const bytes = await readFile(resolve(builds.aotOutDir, file));
  const anchor = 'createTextNode("Invoice")';
  const offset = bytes.indexOf(anchor);
  assert.ok(offset >= 0 && bytes.lastIndexOf(anchor) === offset, 'unique emitted invoice text node');
  const before = digest(bytes);
  bytes[offset + anchor.indexOf('I')] = 'i'.charCodeAt(0);
  await observe(browser, builds.aotOutDir, page => switchCards(page, 'invoice'), chunks, { file, bytes });
  t.diagnostic(`one served byte changed only the invoice marker: ${before} -> ${digest(bytes)}`);
});

async function editThroughShell(page, hostClass = '') {
  const snapshots = [];
  const input = page.locator('input-shell input');
  const editor = () => page.evaluateHandle(() => ({ input: document.querySelector('input-shell input') }));
  async function check(message, edits, visible = true) {
    const snapshot = await page.evaluate(() => ({
      message: document.querySelector('#message').value,
      formatted: document.querySelector('#formatted').textContent,
      edits: document.querySelector('#edits').textContent,
      shells: Array.from(document.querySelectorAll('input-shell'), host => {
        const field = host.querySelector('input');
        return {
          caption: host.querySelector('span').textContent, hostTitle: host.title, hostClass: host.className,
          value: field.value, title: field.title, placeholder: field.placeholder, fieldClass: field.className,
        };
      }),
    }));
    assert.deepEqual(snapshot, {
      message, formatted: 'caller:' + message, edits,
      shells: visible ? [{
        caption: message, hostTitle: '', hostClass, value: message, title: 'shell:' + message,
        placeholder: 'Name', fieldClass: '',
      }] : [],
    });
    snapshots.push(snapshot);
  }
  await check('alpha', '');
  const first = await editor();
  await input.fill('bravo');
  await check('bravo', '');
  await input.blur();
  await check('bravo', 'bravo');
  await page.locator('#toggle').click();
  await page.locator('#message').fill('charlie');
  await challengeDetached(first);
  await check('charlie', 'bravo', false);
  await page.locator('#toggle').click();
  await check('charlie', 'bravo');
  const last = await editor();
  await input.fill('delta');
  await input.blur();
  await check('delta', 'bravo,delta');
  await page.evaluate(() => window.stopEditor());
  await challengeDetached(last);
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('name-editor').childNodes.length, window.editor.message, window.editor.edits,
  ]), [0, 'delta', ['bravo', 'delta']]);
  return snapshots;
}

test('composed capture forwards writeback and events to the caller but resolves the native binding converter at the shell', async t => {
  await pair(t, forwarding, ['input-shell', 'name-editor'], editThroughShell);
});

async function stage(t, fixture, sources = 'src') {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-composition-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['index.html', 'tsconfig.json', sources]) {
    await cp(resolve(fixture, name), resolve(root, name), { recursive: true });
  }
  const config = resolve(root, 'tsconfig.json');
  const options = JSON.parse(await readFile(config, 'utf8'));
  options.compilerOptions.paths = {
    '@aurelia/*': [resolve(import.meta.dirname, '../../../aurelia/packages/*/dist/types/index.d.ts')],
  };
  await writeFile(config, JSON.stringify(options));
  async function edit(name, oldText, newText) {
    const file = resolve(root, 'src', name);
    const before = await readFile(file, 'utf8');
    assert.ok(before.includes(oldText), name);
    await writeFile(file, before.replace(oldText, () => newText));
  }
  return { root, edit };
}

async function expectRefusal(root, reason) {
  await assert.rejects(build(root).then(batch => batch.close()), error => {
    assert.match(error.message, /runtime-template-compilation-required/);
    assert.match(error.message, reason);
    return true;
  });
}

async function predicateFixture(t, mutable) {
  const { root, edit } = await stage(t, forwarding);
  await edit('name-editor.html', 'component="input-shell"', 'component="input-shell" class="hosted"');
  if (mutable) {
    // Both mounts start with the same authored attributes, but the second
    // capture sends the class to the input and the placeholder to the host.
    await edit('input-shell.ts', '@customElement({', "let skip = 'class';\n@customElement({");
    await edit('input-shell.ts', 'class InputShell {', "class InputShell {\n  attached() { skip = 'placeholder'; }");
  }
  await edit('input-shell.ts', 'capture: true', `capture: (name: string) => name !== ${mutable ? 'skip' : "'class'"}`);
  return root;
}

test('stable capture predicate keeps the excluded class on the composed host', async t => {
  const root = await predicateFixture(t, false);
  await pair(t, root, ['input-shell', 'name-editor'], page => editThroughShell(page, 'hosted'));
});

test('strict composition refuses a mutable capture predicate', async t => {
  await expectRefusal(await predicateFixture(t, true), /AuCompose capture predicate.*not proven stable/);
});

const refusals = [
  [switching, 'order-desk.html', "'invoice-card'", 'hostId', /AuCompose component binding.*literal resource names/],
  [switching, 'order-desk.html', "'invoice-card'", "'missing-card'", /AuCompose component name 'missing-card'.*visible custom-element/],
  [forwarding, 'input-shell.ts', '<input ...$attrs>', '<input ...$attrs><input ...$attrs>',
    /Retained AuCompose attributes require one \.\.\.\$attrs site on a native element/],
];
for (const [fixture, name, oldText, newText, reason] of refusals) {
  test('strict composition refuses ' + newText, async t => {
    const { root, edit } = await stage(t, fixture);
    await edit(name, oldText, newText);
    await expectRefusal(root, reason);
  });
}

async function nestedFixture(t, source) {
  const { root } = await stage(t, forwarding, 'src/main.ts');
  await writeFile(resolve(root, 'src/name-editor.ts'), `import { customElement } from '@aurelia/runtime-html';\n${source}`);
  return root;
}

// The strict build used to succeed but fail in the browser's recursive
// SpreadBinding.create call. Run JIT separately: a refused batch has no output.
async function expectRecursiveRefusal(t, source, journey, reason) {
  const root = await nestedFixture(t, source);
  // The competing lane's compiled framework is not application input.
  const outDir = await mkdtemp(resolve(tmpdir(), 'aot-composition-jit-'));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildVite({
    root, configFile: false, mode: 'production', logLevel: 'silent',
    plugins: [official({ include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true })],
    resolve: { alias: {
      '@aurelia/runtime-html': resolve(import.meta.dirname, '../../../aurelia/packages/runtime-html/dist/esm/index.mjs'),
    } },
    build: { outDir, minify: false },
  });
  const browser = await chromium.launch();
  try { await observe(browser, outDir, journey, []); }
  finally { await browser.close(); }
  await expectRefusal(root, reason);
}

const nestedCards = `
@customElement({ name: 'card-a', template: '<p>A</p>' }) class CardA {}
@customElement({ name: 'card-b', template: '<p>B</p>' }) class CardB {}
@customElement({ name: 'inner-el', dependencies: [CardA, CardB], template:
  \`<button id="switch" click.trigger="flag = !flag">Switch</button>
   <au-compose component.bind="flag ? 'card-a' : 'card-b'" ...$attrs></au-compose>\`
}) class Inner { flag = true; }
@customElement({ name: 'outer-el', capture: true, dependencies: [Inner], template: '<inner-el></inner-el>' })
class Outer {}
@customElement({ name: 'name-editor', dependencies: [Outer], template: '<outer-el title="hello"></outer-el>' })
export class NameEditor {}`;

async function checkNestedCards(page, title) {
  const snapshots = [];
  for (const name of ['a', 'b', 'a']) {
    if (snapshots.length) await page.locator('#switch').click();
    const snapshot = await page.evaluate(() => Array.from(
      document.querySelectorAll('outer-el > inner-el > :is(card-a, card-b)'),
      card => [card.localName, card.textContent, card.title],
    ));
    assert.deepEqual(snapshot, [['card-' + name, name.toUpperCase(), title]]);
    snapshots.push(snapshot);
  }
  await page.evaluate(() => window.stopEditor());
  assert.equal(await page.locator('name-editor').evaluate(host => host.childNodes.length), 0);
  return snapshots;
}

test('composition refuses an ancestor spread that JIT forwards to either card', async t => {
  await expectRecursiveRefusal(t, nestedCards, page => checkNestedCards(page, 'hello'), /AuCompose.*\.\.\.\$attrs.*ancestor/);
});

test('an explicit composition title does not consume an unrelated ancestor capture', async t => {
  const root = await nestedFixture(t, nestedCards.replace('...$attrs', 'title="direct"'));
  await pair(t, root, ['card-a', 'card-b', 'inner-el', 'name-editor', 'outer-el'], page => checkNestedCards(page, 'direct'));
});

test('composition refuses recursive recapture that JIT forwards through the second shell', async t => {
  await expectRecursiveRefusal(t, `
@customElement({ name: 'my-input', capture: true, template: '<input ...$attrs>' }) class MyInput {}
@customElement({ name: 'field', dependencies: [MyInput], capture: true, template: '<my-input ...$attrs></my-input>' })
class Field {}
@customElement({ name: 'name-editor', dependencies: [Field], template:
  \`<au-compose component.bind="flag ? 'field' : 'field'" value.bind="message"></au-compose>
   <output textcontent.bind="message"></output>\`
}) export class NameEditor { flag = true; message = 'alpha'; }`, async page => {
    const input = page.locator('field > my-input > input');
    assert.equal(await input.inputValue(), 'alpha');
    await input.fill('bravo');
    assert.equal(await page.locator('output').textContent(), 'bravo');
    await page.evaluate(() => window.stopEditor());
    assert.equal(await page.locator('name-editor').evaluate(host => host.childNodes.length), 0);
  }, /AuCompose.*\.\.\.\$attrs.*recaptured/);
});
