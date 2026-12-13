// Native input attributes belong to the receiving template, not the capture declaration.
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { ProductionBuildBatch } from '../out/build.js';
import { assertAotBuildEvidence } from '../out/evidence.js';
import { StaticBuildServer } from '../out/server.js';

async function stage(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-spread-inputs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(resolve(import.meta.dirname, '../fixtures/composition-forwarding'), root, { recursive: true });
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2023', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true,
      paths: { '@aurelia/*': [resolve(import.meta.dirname, '../../../aurelia/packages/*/dist/types/index.d.ts')] },
    },
    include: ['src'],
  }));
  await writeFile(resolve(root, 'src/input-shell.ts'), `
    import { customElement } from '@aurelia/runtime-html';
    @customElement({ name: 'check-shell', capture: true, template: '<input type="checkbox" ...$attrs>' })
    export class CheckShell {}
    @customElement({ name: 'radio-shell', capture: true, template: '<input type="radio" ...$attrs>' })
    export class RadioShell {}
    @customElement({ name: 'text-shell', capture: true, template: '<input type="text" ...$attrs>' })
    export class TextShell {}
  `);
  await writeFile(resolve(root, 'src/name-editor.ts'), `
    import { customElement } from '@aurelia/runtime-html';
    import { CheckShell, RadioShell, TextShell } from './input-shell.js';
    import template from './name-editor.html';
    @customElement({ name: 'name-editor', template, dependencies: [CheckShell, RadioShell, TextShell] })
    export class NameEditor {
      enabled = false; direct = false; selected = ''; token = 'option'; checkToken = 'check'; text = 'alpha';
    }
  `);
  await writeFile(resolve(root, 'src/name-editor.html'), `
    <au-compose component="check-shell" value.bind="checkToken" checked.bind="enabled"></au-compose>
    <au-compose component="radio-shell" value.bind="token" checked.bind="selected"></au-compose>
    <au-compose component="text-shell" value.bind="text"></au-compose>
    <check-shell checked.bind="direct"></check-shell>
  `);
  return root;
}

async function observe(browser, directory) {
  const server = new StaticBuildServer(directory);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(await server.start());
    assert.deepEqual(errors, []);
    const snapshot = () => page.evaluate(() => {
      const { enabled, direct, selected, token, text } = window.editor;
      return { enabled, direct, selected, token, text };
    });
    const initial = await snapshot();
    const checks = page.locator('check-shell input');
    await checks.first().click();
    await checks.last().click();
    await page.locator('radio-shell input').click();
    await page.locator('text-shell input').fill('bravo');
    const after = await snapshot();
    // Unlike the text input, checkbox/radio value.bind is one-way. Force a native
    // value edit independently of checked.bind and observe the caller, not only the DOM.
    const tokens = await page.evaluate(() => {
      for (const selector of ['check-shell input', 'radio-shell input']) {
        const input = document.querySelector(selector);
        input.value = 'dom-only';
        input.dispatchEvent(new Event('input'));
      }
      return [window.editor.checkToken, window.editor.token];
    });
    await page.evaluate(() => window.stopEditor());
    assert.deepEqual(errors, []);
    return { initial, after, tokens };
  } finally { await page.close(); await server.close(); }
}

test('ordinary and composed input spreads use the receiving type for checked and value writeback', async t => {
  const batch = await ProductionBuildBatch.create({
    fixtureRoot: await stage(t), adapterSpecifier: resolve(import.meta.dirname, '../out/aot-adapter.js'),
    compilationMode: 'strict', keepOutput: false,
  });
  t.after(() => batch.close());
  assertAotBuildEvidence(batch.aotEvidence);
  assert.equal(batch.aotEvidence.compilation.fallbackScope, 'none');
  assert.deepEqual(batch.aotEvidence.artifacts.map(row => row.definitionName).sort(),
    ['check-shell', 'name-editor', 'radio-shell', 'text-shell']);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const jit = await observe(browser, batch.jitOutDir);
  const aot = await observe(browser, batch.aotOutDir);
  t.diagnostic(JSON.stringify({ jit, aot }));
  assert.deepEqual(jit, {
    initial: { enabled: false, direct: false, selected: '', token: 'option', text: 'alpha' },
    after: { enabled: true, direct: true, selected: 'option', token: 'option', text: 'bravo' },
    tokens: ['check', 'option'],
  });
  assert.deepEqual(aot, jit);
});

test('a descendant named append cannot shadow form construction before later siblings', async t => {
  const fixtureRoot = await stage(t);
  await writeFile(resolve(fixtureRoot, 'src/name-editor.html'),
    '<form><fieldset><input name="append" value.bind="text"></fieldset>tail <strong>${text}</strong><!--end--></form>');
  const batch = await ProductionBuildBatch.create({
    fixtureRoot, adapterSpecifier: resolve(import.meta.dirname, '../out/aot-adapter.js'),
    compilationMode: 'strict', keepOutput: false,
  });
  t.after(() => batch.close());
  assertAotBuildEvidence(batch.aotEvidence);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const dir of [batch.jitOutDir, batch.aotOutDir]) {
    const server = new StaticBuildServer(dir);
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(await server.start());
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => document.querySelector('form').append === document.querySelector('input')), true);
      assert.equal(await page.locator('form').textContent(), 'tail alpha');
      await page.locator('input').fill('bravo');
      assert.equal(await page.locator('form').textContent(), 'tail bravo');
      await page.evaluate(() => window.stopEditor());
      assert.deepEqual(errors, []);
    } finally { await page.close(); await server.close(); }
  }
});
