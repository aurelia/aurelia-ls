import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';

import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot, formatAotBuildDecision } from '@aurelia-ls/aot-vite';
import official from '@aurelia/vite-plugin';
import { chromium } from 'playwright';
import { build } from 'vite';
import { frameworkEsmAliases, frameworkPackages as framework } from '../out/framework-esm.js';
import { StaticBuildServer } from '../out/server.js';

const fixture = resolve(import.meta.dirname, '../fixtures/hybrid-runtime');
const panel = 'src/runtime-panel.html';
const setterDeclaration = '@bindable({ set: (value: unknown) => String(value).trim() })';
const hosts = ['delivery-app', 'delivery-summary'];
const all = [...hosts, 'runtime-panel'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function stage(root) {
  for (const name of ['src', 'index.html']) {
    await cp(resolve(fixture, name), resolve(root, name), { recursive: true });
  }
  const config = JSON.parse(await readFile(resolve(fixture, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.paths = {
    aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
    '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
  };
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify(config));
}

// Count completed string compilations in the real framework, not the provider's predictions.
// Inject after analysis: the app itself must not request a compiler just to observe it.
function compilerProbe(root) {
  return {
    name: 'hybrid-browser-compiler-probe',
    enforce: 'post',
    transform(code, id) {
      if (resolve(id) !== resolve(root, 'src/main.ts')) return;
      return `
        import { TemplateCompiler } from '@aurelia/template-compiler';
        const compile = TemplateCompiler.prototype.compile;
        window.compilations = [];
        TemplateCompiler.prototype.compile = function (def, ...args) {
          const result = compile.call(this, def, ...args);
          if (typeof def.template === 'string') {
            window.compilations.push(def.template.includes('id="rate"') ? 'rate' : def.name);
          }
          return result;
        };
      ` + code;
    },
  };
}

async function deliver(root, mode, { runtimeConfiguration = 'preserve', afterOpen, beforeLoader, extraConventions } = {}) {
  let receipt;
  let decision;
  const provider = new SemanticAotArtifactProvider();
  let advisories;
  const conventions = {
    include: root.replaceAll('\\', '/') + '/src/**/*.{ts,js,html}',
    transformStandardDecorators: true,
    ...extraConventions,
  };
  const plugins = mode === 'jit' ? official({ ...conventions, useDev: false }) : aureliaAot({
    provider: {
      async openBuild(request) {
        const session = await provider.openBuild(request);
        advisories = session.advisories;
        await afterOpen?.();
        return session;
      },
    },
    conventions, compilationMode: mode, runtimeConfiguration,
    ...(mode === 'hybrid' ? { runtimeTemplates: [panel] } : {}),
    receipt: { fileName: false, onReceipt(value, report) { receipt = value; decision = report; } },
  });
  const outDir = resolve(root, 'dist');
  const { output } = await build({
    root, configFile: false, mode: 'production', logLevel: 'silent',
    plugins: [beforeLoader, plugins, compilerProbe(root)],
    resolve: {
      alias: frameworkEsmAliases(),
    },
    build: { outDir, minify: true },
  });
  const entry = output.find(asset => asset.type === 'chunk' && asset.isEntry);
  assert.ok(!output.some(asset => asset.fileName === 'aurelia-aot-receipt.json'));
  return { root, mode, outDir, entry: entry.fileName, receipt, decision, evidence: provider.evidence(), advisories };
}

function assertDelivery({ root, mode, entry, evidence, receipt, decision, advisories }, scope, compiled, bridges = []) {
  const { compilation } = decision;
  assert.equal(decision.requested.compilationMode, mode);
  assert.equal(compilation.generation, evidence.generation);
  assert.equal(compilation.fallbackScope, scope);
  assert.equal(compilation.runtimeConfiguration, 'preserve');
  assert.deepEqual(decision.advisories, advisories);
  assert.deepEqual(compilation.resources.filter(r => r.disposition === 'compile').map(r => r.definitionName).sort(), compiled);
  const report = formatAotBuildDecision(decision);
  assert.match(report, /Vite output hook only/);
  for (const resource of compilation.resources) {
    if (resource.disposition === 'compile' || resource.definitionName === 'runtime-panel') {
      assert.equal(resource.output, 'retained');
      assert.deepEqual(resource.chunks, [entry]);
    } else {
      // Application-wide JIT includes inline templates with no individual loader module.
      assert.equal(scope, 'application');
      assert.equal(resource.output, 'unobserved');
      assert.equal(resource.moduleId, null);
    }
  }
  for (const preserved of evidence.compilation.preserved) {
    assert.ok(compilation.resources.some(r => r.definitionName === preserved.resourceName
      && r.disposition === preserved.disposition && r.sourcePath === preserved.source.path));
  }
  assert.equal(evidence.compilation.mode, mode);
  assert.equal(evidence.compilation.fallbackScope, scope);
  assert.equal(evidence.runtimeConfiguration.mode, 'preserve');
  assert.equal(evidence.runtimeConfiguration.occurrences.length, 1);
  assert.equal(evidence.runtimeConfiguration.occurrences[0].disposition, 'preserved');
  assert.deepEqual(evidence.runtimeConfiguration.modules, []);
  assert.deepEqual((receipt.runtimeTemplates ?? []).map(path => resolve(path)),
    scope === 'none' ? [] : [resolve(root, panel)]);
  const preserved = evidence.compilation.preserved;
  if (scope === 'template') {
    assert.deepEqual(preserved.map(r => [r.resourceName, r.disposition]), [['runtime-panel', 'explicit-runtime']]);
    assert.deepEqual(advisories.map(a => a.code), ['AOT_TEMPLATE_JIT_PRESERVED']);
  } else if (scope === 'application') {
    assert.deepEqual(preserved.map(r => r.resourceName).sort(), all);
    assert.ok(preserved.some(r => r.resourceName === 'delivery-app' && r.disposition === 'unsupported-hook'));
    assert.deepEqual(advisories.map(a => a.code), ['AOT_APPLICATION_JIT_FALLBACK']);
  } else {
    assert.deepEqual(preserved, []);
    assert.deepEqual(advisories, []);
  }
  assert.deepEqual(evidence.artifacts.map(a => a.definitionName).sort(), compiled);
  assert.deepEqual(receipt.artifacts.filter(a => a.definitionName != null).map(a => a.definitionName).sort(), compiled);
  assert.deepEqual(receipt.artifacts.filter(a => a.definitionName == null).map(a => resolve(a.sourcePath)),
    bridges.map(path => resolve(root, path)));
  const modules = receipt.chunks.find(chunk => chunk.fileName === entry).modules;
  assert.equal(modules.some(m => m.id.endsWith('/runtime-panel.$au.ts') && m.renderedLength > 0),
    !compiled.includes('runtime-panel'), 'official convention loader');
  for (const artifact of evidence.artifacts) {
    assert.equal(artifact.needsCompile, false);
    const claim = receipt.artifacts.find(a => a.compilerVariantKey === artifact.compilerVariantKey);
    assert.equal(claim.digest, artifact.digest);
    assert.ok(modules.some(m => m.id === claim.virtualId && m.renderedLength > 0), artifact.definitionName);
  }
}

async function observe(browser, { entry, outDir, mode }, { prefix = 'Destination', setter = true, shadow = false } = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const server = new StaticBuildServer(outDir);
  const errors = [];
  const transcript = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => errors.push(message.text()));
  try {
    const origin = await server.start();
    const [response] = await Promise.all([
      page.waitForResponse(origin + '/' + entry),
      page.goto(origin),
    ]);
    assert.equal(response.status(), 200);
    const digest = sha(await response.body());
    assert.equal(digest, sha(await readFile(resolve(outDir, entry))));
    assert.deepEqual(errors, []);
    await page.waitForFunction(() => window.deliveryApp?.isRunning);
    assert.equal(await page.locator('delivery-summary').getAttribute('data-width'), mode === 'compatible' ? '0' : null);
    const expectedCompilations = mode === 'jit' || mode === 'compatible' ? [...hosts] : [];
    async function check(label, city, selection, service) {
      const observed = await page.evaluate(() => {
        const panel = document.querySelector('runtime-panel');
        const view = panel?.shadowRoot ?? document;
        return {
          summary: document.getElementById('summary').textContent,
          quote: view.getElementById('quote')?.textContent ?? null,
          rate: view.getElementById('rate')?.textContent ?? null,
          hostValue: panel?.value ?? null,
          shadow: panel?.shadowRoot?.mode ?? null,
          light: panel?.querySelector('#light')?.textContent ?? null,
        };
      });
      const value = setter ? city.trim() : city;
      assert.deepEqual(observed, {
        summary: `${prefix} [${city}] / ${selection}`,
        quote: service ? `Quote for [${value}]` : null,
        rate: service ? `${service} to ${value}` : null,
        hostValue: null,
        shadow: shadow && service ? 'open' : null,
        light: shadow && service ? 'light' : null,
      }, label);
      assert.deepEqual(await page.evaluate(() => window.compilations), expectedCompilations, label);
      transcript.push(observed);
    }

    const milan = '  Milan  ';
    const oslo = '  Oslo  ';
    const selection = 'express:' + (setter ? oslo.trim() : oslo);
    await check('before activation', milan, 'none');
    await page.locator('#options').click();
    if (mode !== 'strict') expectedCompilations.push('runtime-panel');
    expectedCompilations.push('rate');
    await check('lazy panel', milan, 'none', 'Standard');
    await page.locator('#city').fill(oslo);
    await check('host update', oslo, 'none', 'Standard');
    const previous = await page.locator('#rate').elementHandle();
    await page.locator('#switch').click();
    expectedCompilations.push('rate');
    await previous.evaluate(button => button.click());
    await check('replaced rate has no listener', oslo, 'none', 'Express');
    await page.locator('#rate').click();
    await check('callback', oslo, '1:' + selection, 'Express');
    await page.locator('#options').click();
    await check('hide', oslo, '1:' + selection);
    await page.locator('#options').click();
    expectedCompilations.push('rate');
    await check('show cached panel', oslo, '1:' + selection, 'Express');
    await page.evaluate(() => window.deliveryApp.stop());
    assert.equal(await page.locator('delivery-app').textContent(), '');
    await page.evaluate(() => window.deliveryApp.start());
    expectedCompilations.push('rate');
    await check('restart', oslo, '1:' + selection, 'Express');
    await page.locator('#rate').click();
    await check('single listener after restart', oslo, '2:' + selection, 'Express');
    await page.evaluate(async () => {
      await window.deliveryApp.stop(true);
      window.deliveryApp.dispose();
    });
    assert.equal(await page.locator('delivery-app').textContent(), '');
    assert.deepEqual(errors, []);
    return { transcript, digest };
  } finally {
    await page.close();
    await server.close();
  }
}

async function setup(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'hybrid-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await stage(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return { root, browser };
}

test('one explicit runtime panel keeps its setter and dynamic templates, not an app-wide JIT fallback', async t => {
  const { root, browser } = await setup(t);
  const jit = await observe(browser, await deliver(root, 'jit'));
  for (const mode of ['strict', 'compatible']) {
    await assert.rejects(deliver(root, mode), /runtime-panel\.html[\s\S]*executable setter/u);
  }
  await assert.rejects(deliver(root, 'strict', { runtimeConfiguration: 'require-replaceable' }),
    /AuCompose.*runtime-template-compilation-required/u);
  const html = await readFile(resolve(root, panel), 'utf8');
  const stale = /runtime-panel\.html.*differs from the admitted AOT build input/u;
  const edit = () => writeFile(resolve(root, panel), html.replace('Quote for', 'Edited after analysis'));
  await assert.rejects(deliver(root, 'hybrid', { afterOpen: edit }), stale);
  await writeFile(resolve(root, panel), html);

  // An edit between resolution and the official loader can disappear before generateBundle.
  // Restore at the first transform if load succeeds: an end-of-build check alone would miss it.
  let challenged = false;
  await assert.rejects(deliver(root, 'hybrid', {
    beforeLoader: {
      name: 'edit-runtime-panel-during-load',
      enforce: 'pre',
      async load(id) {
        if (!id.endsWith('/runtime-panel.$au.ts')) return;
        challenged = true;
        await edit();
      },
      async transform(_code, id) {
        if (id.endsWith('/runtime-panel.$au.ts')) await writeFile(resolve(root, panel), html);
      },
    },
  }), stale);
  assert.ok(challenged, 'did not exercise the official virtual module load');
  await writeFile(resolve(root, panel), html.replace('template.bind="markup"', 'template.bind="markup +"'));
  await assert.rejects(deliver(root, 'hybrid'), /runtime-panel\.html[\s\S]*AUR0155/u);
  await writeFile(resolve(root, panel), html);
  const hybrid = await deliver(root, 'hybrid');
  assertDelivery(hybrid, 'template', hosts);
  const mixed = await observe(browser, hybrid);
  assert.deepEqual(mixed.transcript, jit.transcript);
  assert.notEqual(mixed.digest, jit.digest);

  // Change a single byte after Vite, only in the emitted DOM operation. The original
  // decorator template can still contain the same text and must not be changed.
  const entry = resolve(hybrid.outDir, hybrid.entry);
  const code = await readFile(entry, 'utf8');
  const operations = [...code.matchAll(/\.append\(\s*["'`]Destination \[/gu)];
  assert.equal(operations.length, 1);
  const offset = operations[0].index + operations[0][0].indexOf('Destination');
  await writeFile(entry, code.slice(0, offset) + 'X' + code.slice(offset + 1));
  const mutated = await observe(browser, hybrid, { prefix: 'Xestination' });
  assert.notEqual(mutated.digest, mixed.digest);
  t.diagnostic(`Chromium ${browser.version()}, served SHA-256: JIT ${jit.digest}, hybrid ${mixed.digest}, mutated ${mutated.digest}`);

  // Removing just the executable setter lets strict compile all three definitions. The
  // dynamic markup still runs through the retained compiler, and input is no longer trimmed.
  const source = resolve(root, 'src/runtime-panel.ts');
  const original = await readFile(source, 'utf8');
  await writeFile(source, original.replace(setterDeclaration, '@bindable'));
  const strict = await deliver(root, 'strict');
  assertDelivery(strict, 'none', all);
  const neighbor = build => build.evidence.artifacts.find(a => a.definitionName === 'delivery-summary').digest;
  assert.equal(neighbor(strict), neighbor(hybrid));
  const plain = await observe(browser, strict, { setter: false });

  // An unsupported hook cannot be hidden behind another definition's local opt-in.
  await writeFile(source, original);
  const sibling = resolve(root, 'src/delivery-summary.ts');
  const summary = await readFile(sibling, 'utf8');
  await writeFile(sibling, summary.replace('class DeliverySummary {', `class DeliverySummary {
    static processContent(node: HTMLElement) {
      node.setAttribute('data-width', String(node.getBoundingClientRect().width));
    }`));
  await assert.rejects(deliver(root, 'hybrid'), /processContent|getBoundingClientRect|process-content/u);
  // The request is deliberately different from the effective setup on application fallback.
  const compatible = await deliver(root, 'compatible', { runtimeConfiguration: 'require-replaceable' });
  assertDelivery(compatible, 'application', []);
  assert.equal(compatible.decision.requested.runtimeConfiguration, 'require-replaceable');
  const fallback = await observe(browser, compatible);
  assert.deepEqual(fallback.transcript, jit.transcript);
  t.diagnostic(`served SHA-256: strict without setter ${plain.digest}, compatible with hook ${fallback.digest}`);
});

test('hybrid refuses convention metadata that changes the compiled caller', async t => {
  const { root, browser } = await setup(t);
  const source = resolve(root, 'src/runtime-panel.ts');
  const original = await readFile(source, 'utf8');
  const html = await readFile(resolve(root, panel), 'utf8');
  // The official loader exports this bindable. Missing it while compiling the parent
  // silently writes to the DOM host instead of the component's value.
  await writeFile(source, original.replace(setterDeclaration + ' ', ''));
  await writeFile(resolve(root, panel), '<bindable name="value"></bindable>' + html);
  await observe(browser, await deliver(root, 'jit'), { setter: false });
  await assert.rejects(deliver(root, 'hybrid'), /Hybrid compilation.*bindable.*compiled callers/iu);

  // Keep the setter and change only how the conventions plugin treats light children.
  // A shadow root alone is not proof: the compiled parent could already have removed them.
  await writeFile(source, original);
  await writeFile(resolve(root, panel), html);
  const app = resolve(root, 'src/main.ts');
  const main = await readFile(app, 'utf8');
  await writeFile(app, main.replace('</runtime-panel>', '<b id="light">light</b></runtime-panel>'));
  const enabled = { extraConventions: { defaultShadowOptions: { mode: 'open' } } };
  await observe(browser, await deliver(root, 'jit', enabled), { shadow: true });
  await assert.rejects(deliver(root, 'hybrid', enabled), /defaultShadowOptions/u);
  const disabled = { extraConventions: { defaultShadowOptions: undefined } };
  const jit = await observe(browser, await deliver(root, 'jit', disabled));
  const hybrid = await deliver(root, 'hybrid', disabled);
  assertDelivery(hybrid, 'template', hosts);
  assert.deepEqual((await observe(browser, hybrid)).transcript, jit.transcript);
});

test('a hybrid runtime import cannot reuse an AOT template value as a registerable HTML definition or text', async t => {
  const { root, browser } = await setup(t);
  const note = 'src/shipping-note.html';
  await writeFile(resolve(root, note), '<strong class="shipping-note">Collection only</strong>');
  await writeFile(resolve(root, 'src/globals.d.ts'), [
    "declare module '*.html' { const template: string; export default template; }",
    "declare module '*.html?raw' { const text: string; export default text; }",
  ].join('\n'));
  const summary = resolve(root, 'src/delivery-summary.ts');
  const source = await readFile(summary, 'utf8');
  await writeFile(summary, "import template from './shipping-note.html';\n"
    + source.replace(/template: [^\n]+,/u, 'template,'));
  const html = await readFile(resolve(root, panel), 'utf8');
  await writeFile(resolve(root, panel),
    '<import from="./shipping-note.html"></import><shipping-note></shipping-note>' + html);

  async function checkNote(delivery, usage) {
    const server = new StaticBuildServer(delivery.outDir);
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(await server.start());
      await page.locator('#options').click();
      assert.equal(await page.locator('delivery-summary .shipping-note').textContent(), 'Collection only');
      assert.deepEqual(await page.locator('runtime-panel shipping-note .shipping-note').allTextContents(),
        usage === 'resource' ? ['Collection only'] : []);
      assert.deepEqual(await page.locator('runtime-panel #copied').allTextContents(),
        usage === 'text' ? ['<strong class="shipping-note">Changed</strong>'] : []);
      assert.equal(await page.locator('#quote').textContent(), 'Quote for [Milan]');
      await page.evaluate(async () => {
        await window.deliveryApp.stop(true);
        window.deliveryApp.dispose();
      });
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await server.close();
    }
  }

  await checkNote(await deliver(root, 'jit'), 'resource');
  await assert.rejects(deliver(root, 'hybrid'), /requires a registerable HTML definition/u);

  // The official loader's default export is text. Loading the AOT bridge here would
  // silently pass a DOM template to the runtime component and fail at first activation.
  const component = resolve(root, 'src/runtime-panel.ts');
  const original = await readFile(component, 'utf8');
  const consumer = "import raw from './shipping-note.html';\n"
    + original.replace('class RuntimePanel {', "class RuntimePanel { copied = raw.replace('Collection only', 'Changed');");
  await writeFile(component, consumer);
  await writeFile(resolve(root, panel), '<output id="copied" textcontent.bind="copied"></output>' + html);
  await checkNote(await deliver(root, 'jit'), 'text');
  await assert.rejects(deliver(root, 'hybrid'), /template value belongs to/u);

  // The suggested fix must work with the same HTML and the same two consumers.
  await writeFile(component, consumer.replace('./shipping-note.html', './shipping-note.html?raw'));
  await checkNote(await deliver(root, 'jit'), 'text');
  const hybrid = await deliver(root, 'hybrid');
  assertDelivery(hybrid, 'template', hosts, [note]);
  await checkNote(hybrid, 'text');
});
